import { defaultNvfp4Kv } from "../qwen4/lib/config.js";
import test from "node:test";
import assert from "node:assert/strict";
import { BasaltService } from "../lib/service.js";
import { temporary } from "./helpers.js";
import { thinkingInfo } from "../lib/thinking.js";
import { sampling } from "../qwen4/lib/reasoning.js";
import {
  basaltProfileAtResidency,
  checkpointKv,
  fixedCacheProfile,
} from "../qwen4/lib/config.js";
import {
  migrateNvfp4Pack,
  qwenFileEntries,
  qwenPresetId,
  qwenProfiles,
} from "../lib/qwen4.js";
import { validateProfile } from "../lib/models.js";

test("Qwen4 migration preserves user profiles and removals on restart", async (t) => {
  const root = await temporary(t);
  const old = new BasaltService({ dataDir: root });
  await old.init();
  const before = old.profiles.slice(0, 3);
  before[0].name = "My existing model";
  await old.store.write("profiles", before);
  const settings = { ...old.settings };
  delete settings.qwen4PresetsVersion;
  await old.store.write("settings", settings);
  await old.dispose();
  const upgraded = new BasaltService({ dataDir: root });
  await upgraded.init();
  assert.deepEqual(upgraded.profiles.slice(0, 3), before);
  const qwen = upgraded.profiles.filter((p) => p.model.weights);
  assert.equal(qwen.length, 3);
  for (const p of qwen) {
    assert.equal(p.context, 1048576);
    const preset = qwenProfiles(upgraded.qwenModelRoot).find(
      (entry) => entry.id === p.id,
    );
    assert.equal(p.gpuKvPercent, preset.gpuKvPercent);
    assert.equal(
      p.kv,
      p.model.weights === "q8"
        ? "fp16"
        : p.id.endsWith("-kv")
          ? defaultNvfp4Kv
          : "nvfp4",
    );
    assert.equal(thinkingInfo(p).defaultEffort, "medium");
  }
  await upgraded.action("remove", { id: qwen[0].id });
  await upgraded.dispose();
  const reboot = new BasaltService({ dataDir: root });
  await reboot.init();
  assert.equal(reboot.profiles.length, 5);
  await reboot.dispose();
});

test("both model choices use the shared GPU lease and originals-only setup", async (t) => {
  const root = await temporary(t),
    calls = [];
  let exit;
  const proc = {
    exit: new Promise((done) => {
      exit = done;
    }),
  };
  const service = new BasaltService({ dataDir: root }, () => {}, {
    runtimeStatus: async () => {
      throw Error("wrong engine");
    },
    ensurePreset: async () => {
      throw Error("wrong model restorer");
    },
    qwenRuntime: (p) => ({
      append() {},
      prepare: async () => calls.push("prepare " + p.id),
      start: async () => ({ proc, port: 1111, apiKey: "private-fixture" }),
      dispose: async () => {
        exit();
        calls.push("stop " + p.id);
      },
    }),
  });
  await service.init();
  const q = service.profiles.find(
    (p) => p.model.weights === "nvfp4" && p.kv === "int8",
  );
  const nv = service.profiles.find(
    (p) => p.model.weights === "nvfp4" && p.kv === "nvfp4",
  );
  const a = await service.acquire(q.id);
  assert.equal(a.state.apiKey, "private-fixture");
  a.release();
  const b = await service.acquire(nv.id);
  b.release();
  await service.dispose();
  assert.ok(calls.indexOf("stop " + q.id) < calls.indexOf("stop " + nv.id));
  assert.equal(qwenFileEntries(q.model, true).length, 1);
  assert.equal(qwenFileEntries(nv.model, true).length, 1);
  assert.deepEqual(
    qwenFileEntries(nv.model, true, "dflash2").map((f) => f.role),
    ["model"],
  );
});

test("Qwen4 cache placement and per-turn samplers", () => {
  const [p] = qwenProfiles("/models");
  for (const registration of qwenProfiles("/models")) {
    for (const percent of [50, 80, 100]) {
      const expected = checkpointKv(registration.model.weights);
      assert.equal(
        validateProfile({ ...registration, kv: "k8v4", gpuKvPercent: percent })
          .kv,
        expected,
      );
      for (const mode of ["auto", "off", "mtp3", "dflash2"]) {
        const old = {
          engine: "basalt",
          options: { kv: "int8", spec: 0 },
          byGpuKvPercent: { [percent]: { kv: "q4_0", spec: 3 } },
        };
        const resolved = fixedCacheProfile(
          basaltProfileAtResidency(old, percent, mode),
          registration.model.weights,
        );
        assert.equal(resolved.options.kv, expected);
        assert.equal(resolved.options["qwen-kv-gpu-percent"], percent);
      }
    }
  }
  for (const v of [50, 80, 100])
    assert.equal(validateProfile({ ...p, gpuKvPercent: v }).gpuKvPercent, v);
  assert.throws(() => validateProfile({ ...p, gpuKvPercent: 75 }));
  assert.throws(() => validateProfile({ ...p, draftMode: "unknown" }));
  const preset = {
    engine: "basalt",
    options: { kv: "k8v4", spec: 0 },
    byGpuKvPercent: { 100: { kv: "int8", spec: 3, drafter: "mtp" } },
  };
  assert.equal(basaltProfileAtResidency(preset, 100).options.kv, "int8");
  const block = basaltProfileAtResidency(preset, 50, "dflash2");
  assert.equal(block.options.spec, 8);
  assert.equal(block.options["suffix-draft"], 0);
  const single = basaltProfileAtResidency(block, 50, "off");
  assert.equal(single.options.spec, 0);
  assert.equal(single.options.drafter, undefined);
  const mtp = basaltProfileAtResidency(block, 50, "mtp3");
  assert.equal(mtp.options.spec, 3);
  assert.equal(mtp.options.drafter, "mtp");
  assert.equal(mtp.options["suffix-draft"], undefined);
  const medium = sampling(
    { chat_template_kwargs: { thinking: false } },
    "medium",
    "basalt",
  );
  const unc = sampling({}, "uncensored", "basalt");
  assert.deepEqual({ ...medium, experimental_speed_projection: true }, unc);
  const off = sampling({}, "off", "basalt");
  assert.deepEqual(
    [
      off.temperature,
      off.top_p,
      off.top_k,
      off.min_p,
      off.presence_penalty,
      off.repetition_penalty,
    ],
    [0.7, 0.8, 20, 0, 1.5, 1],
  );
});

test("the maintainer download replaces the canonical old pack for both KV choices", () => {
  const profiles = qwenProfiles("/models").filter(
    (p) => p.model.weights === "nvfp4",
  );
  assert.equal(profiles.length, 2);
  for (const expected of profiles) {
    const old = structuredClone(expected);
    old.name = "My Qwen4";
    old.model.path = old.model.path.replace("/basalt/jesdga/", "/basalt/");
    old.model.size = 45371275429;
    const custom = structuredClone(old);
    custom.model.path = "/models/custom/Qwen4-35B-A3B-NVFP4.basalt";
    assert.equal(migrateNvfp4Pack(custom), false);
    assert.equal(migrateNvfp4Pack(old), true);
    assert.equal(migrateNvfp4Pack(old), false);
    assert.equal(old.name, "My Qwen4");
    assert.deepEqual(old.model, expected.model);
    assert.equal(old.model.size, 46176601478);
    assert.deepEqual(
      qwenFileEntries(old.model, true).map((f) => f.role),
      ["model"],
    );
    const medium = sampling({}, "medium", "basalt");
    const enabled = sampling({}, "uncensored", "basalt");
    assert.deepEqual(
      { ...enabled, experimental_speed_projection: false },
      medium,
    );
    assert.equal(enabled.experimental_speed_projection, true);
  }
});

test("the release removes the retired seeded Q8 picker entry on upgrade and restore", async (t) => {
  const root = await temporary(t);
  const service = new BasaltService({ dataDir: root });
  await service.init();
  const wanted = service.profiles.map((p) => p.id);
  const old = {
    ...service.profiles.at(-1),
    id: "qwen4-35b-a3b-q8-k-xl",
    kv: "fp16",
  };
  old.model = { ...old.model, weights: "q8" };
  await service.store.write("profiles", [...service.profiles, old]);
  await service.store.write("settings", {
    ...service.settings,
    qwen4PresetsVersion: 3,
  });
  await service.dispose();
  const updated = new BasaltService({ dataDir: root });
  await updated.init();
  assert.deepEqual(
    updated.profiles.map((p) => p.id),
    wanted,
  );
  await updated.restorePresets();
  assert.deepEqual(
    updated.profiles.map((p) => p.id),
    wanted,
  );
  await updated.dispose();
});

test("Qwen4 preset ids match profile ids for every target KV", () => {
  for (const profile of qwenProfiles("/models"))
    assert.equal(qwenPresetId(profile.model, profile.kv), profile.id);
});

test("Q8 uses a split 1M FP16 cache by default and preserves custom placement", async (t) => {
  const root = await temporary(t);
  const first = new BasaltService({ dataDir: root });
  await first.init();
  const q8 = first.profiles.find((p) => p.model.weights === "q8");
  assert.equal(q8.gpuKvPercent, 50);
  assert.equal(q8.kv, "fp16");
  assert.equal(q8.context, 1048576);
  assert.equal(q8.draftMode, "dflash2");
  const state = await first.state();
  assert.deepEqual(
    state.profiles.find((p) => p.id === q8.id).unavailableOnBlackwellLaptop24,
    [100],
  );
  await first.action("save", { profile: { id: q8.id, gpuKvPercent: 100 } });
  await first.dispose();
  const next = new BasaltService({ dataDir: root });
  await next.init();
  assert.equal(next.profile(q8.id).gpuKvPercent, 100);
  await next.action("remove", { id: q8.id });
  await next.restorePresets();
  assert.equal(next.profile(q8.id).gpuKvPercent, 50);
  await next.dispose();
});
