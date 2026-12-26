import { defaultNvfp4Kv } from "../qwen4/lib/config.js";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { serverConfig, validateProfile } from "../lib/models.js";
import { BasaltService } from "../lib/service.js";
import {
  defaultProfiles,
  presetId,
  presetOptions,
  presetRoot,
} from "../lib/presets.js";
import { thinkingInfo } from "../lib/thinking.js";
import { engineVersion, memoryOptions } from "../lib/runtime.js";
import { temporary } from "./helpers.js";

test("offline composer profiles retain portable IDs, settings and checkpoint controls", async (t) => {
  const root = await temporary(t);
  const models = join(root, "drive");
  const svc = new BasaltService({ dataDir: root, modelDir: models });
  await svc.init();
  assert.deepEqual(
    svc.profiles.map((p) => [p.id, p.kv]),
    [
      ["2533a9dc-b99e-4e74-8dac-8601b3d642fc", "fp8"],
      ["29bb043a-6fc0-4804-9cbb-cc12ad662dea", "fp8"],
      ["deepseek-v41-flash-1017-iq2-xxs-48g", "fp8"],
      ["deepseek-v41-flash-1017-iq2-xxs-32g", "fp8"],
      ["e0fe13e1-e446-4e80-9406-c28be4beebdf", "int8"],
      ["67a78e05-eb06-49a6-bb3a-204a4fec0f6d", "fp16"],
      ["qwen4-35b-a3b-nvfp4-" + defaultNvfp4Kv + "-kv", defaultNvfp4Kv],
      ["qwen4-35b-a3b-nvfp4", "nvfp4"],
      ["qwen4-35b-a3b-q8-k-xl", "fp16"],
    ],
  );
  for (const p of svc.profiles) {
    assert.equal(presetRoot(p, "/unused"), models);
    assert.equal(thinkingInfo(p).defaultEffort, "medium");
    const streamedFp16 = p.model.architecture === "qwen4exp" && p.kv === "fp16";
    assert.deepEqual(
      thinkingInfo(p).efforts.map((e) => e.id),
      [
        "off",
        "low",
        "medium",
        p.model.weights ? "xhigh" : "high",
        ...(streamedFp16 ? [] : ["uncensored", "uncensored-high"]),
      ],
    );
  }
  const ds = svc.profiles[0];
  assert.equal(presetOptions(svc.profiles[4], models)["kv-resident"], 20480);
  assert.equal(presetOptions(svc.profiles[5], models)["kv-resident"], 65536);
  assert.ok(
    presetOptions(ds, models)["deepseek-engram-gguf"].startsWith(models + "/"),
  );
  assert.equal(presetId(ds.model), "deepseek-gsq-rco-iq2xxs");
  const measured = presetOptions(ds, models, 22);
  const tiers = svc.profiles.filter(
    (p) => p.model.architecture === "deepseek41",
  );
  assert.deepEqual(
    tiers.map((p) => p.residentBudgetGiB),
    [96, 64, 48, 32],
  );
  for (const invalid of [-1, 1025, NaN, Infinity, "96", 96.3])
    assert.throws(() => validateProfile({ ...ds, residentBudgetGiB: invalid }));
  for (const p of tiers) {
    assert.ok(p.name.includes(p.residentBudgetGiB + " GiB · p"));
    const opts = presetOptions(p, models, 22);
    assert.equal(opts["resident-budget-gib"], p.residentBudgetGiB);
    const config = serverConfig(p, 12345, models, opts).models[0];
    assert.equal(config["resident-budget-gib"], p.residentBudgetGiB);
    assert.equal(config["vram-reserve-mib"], undefined);
    assert.equal(config.spec, 0);
    assert.equal(config["pool-workers"], 21);
    assert.equal(config["max-context"], 1048576);
    assert.equal(config.kv, "fp8");
  }
  const configFor = (p, cap) =>
    serverConfig(
      p,
      12345,
      models,
      presetOptions(p, models, 22),
      cap ? { "resident-budget-gib": cap } : {},
    ).models[0]["resident-budget-gib"];
  assert.equal(configFor({ ...ds, residentBudgetGiB: 0 }), undefined);
  assert.equal(configFor({ ...ds, residentBudgetGiB: 0 }, 22), 22);
  assert.equal(configFor(ds, 80), 80);
  assert.equal(configFor(ds, 110), 96);
  assert.equal(configFor(svc.profiles[5], 110), 92);
  assert.equal(configFor(svc.profiles[5], 42), 42);
  assert.equal(measured.spec, 0);
  assert.equal(measured["resident-budget-gib"], 96);
  assert.equal(measured["pool-workers"], 21);
  assert.equal(presetOptions(ds, models, 8)["pool-workers"], 7);
  assert.equal(presetOptions(svc.profiles[4], models, 22)["pool-workers"], 14);
  // The original Flash Next runtime used 96. Its successor scales this down
  // on slower links unless the provider passes the original value explicitly.
  for (const profile of svc.profiles.slice(4, 6)) {
    assert.equal(presetOptions(profile, models, 22)["adapt-swaps"], 96);
  }
  await svc.store.write("profiles", []);
  const reload = new BasaltService({ dataDir: root });
  await reload.init();
  assert.deepEqual(reload.profiles, []);
  await reload.restorePresets();
  assert.deepEqual(reload.profiles, defaultProfiles(models));
  await Promise.all([svc.dispose(), reload.dispose()]);
});

test("managed historical engines upgrade side by side", async (t) => {
  const root = await temporary(t);
  const old = join(root, "external/runtime");
  await mkdir(old, { recursive: true });
  const receipt = JSON.stringify({
    version: "0.5.5",
    nativeSha256:
      "baa96702f7b458727a2b5cf600b8f52b0dd97a1aa0826760371edc871af0c2e3",
  });
  await writeFile(join(old, "dsh-engine.json"), receipt);
  await writeFile(
    join(root, "settings.json"),
    JSON.stringify({ runtimeDir: old, python: "python3.12", coresKeptFree: 0 }),
  );
  const svc = new BasaltService({ dataDir: root });
  await svc.init();
  assert.equal(
    svc.settings.runtimeDir,
    join(root, "runtime/v" + engineVersion),
  );
  assert.equal(await readFile(join(old, "dsh-engine.json"), "utf8"), receipt);
  await svc.dispose();
});

test("first request prepares the selected model before claiming the GPU", async (t) => {
  const root = await temporary(t),
    calls = [];
  const svc = new BasaltService({ dataDir: root }, () => {}, {
    runtimeStatus: async () => ({ ready: false }),
    prepareRuntime: async () => {
      calls.push("engine");
      return { ready: true };
    },
    ensurePreset: async (p) => {
      calls.push(presetId(p.model));
    },
  });
  await svc.init();
  assert.deepEqual(calls, []);
  svc.scheduler = {
    unload: async () => {},
    acquire: async () => {
      calls.push("gpu");
      return { state: { active: 0 }, release() {} };
    },
  };
  const lease = await svc.acquire(svc.profiles[5].id);
  assert.deepEqual(calls, ["engine", "qwen-nvfp4-q8-hybrid", "gpu"]);
  lease.release();
  await svc.dispose();
});

test("choosing the model drive after enabling the plugin rebinds only managed paths", async (t) => {
  const root = await temporary(t);
  const first = new BasaltService({ dataDir: root });
  await first.init();
  first.profiles[0].model.path = join(root, "imported", "my.basalt");
  await first.store.write("profiles", first.profiles);
  const drive = join(root, "new-disk");
  const next = new BasaltService({ dataDir: root, modelDir: drive });
  await next.init();
  assert.equal(next.profiles[0].model.path, first.profiles[0].model.path);
  assert.equal(
    next.profiles[5].model.path,
    defaultProfiles(drive)[5].model.path,
  );
  const reboot = new BasaltService({ dataDir: root });
  await reboot.init();
  assert.equal(reboot.modelRoot, drive);
  await Promise.all([first.dispose(), next.dispose(), reboot.dispose()]);
});

test("the expert memory budget respects service limits and supports disk-backed runs", () => {
  const gib = 1024 ** 3;
  assert.deepEqual(memoryOptions("deepseek41", "", 72 * gib, 120 * gib), {
    "resident-budget-gib": 24,
    "ple-io": "direct",
  });
  assert.deepEqual(memoryOptions("qwen4exp", "12", 0, 120 * gib), {
    "resident-budget-gib": 12,
    "ple-io": "direct",
  });
  assert.deepEqual(memoryOptions("qwen35", "", 0, 120 * gib), {});
  assert.throws(
    () => memoryOptions("qwen4exp", "-5", 0, 120 * gib),
    /positive/,
  );
});

test("unprepared managed runtime migrates, external paths without receipts stay intact", async (t) => {
  for (const managed of [true, false]) {
    const root = await temporary(t);
    const runtimeDir = join(
      root,
      managed ? "runtime/v0.7.2" : "external/v0.7.2",
    );
    await writeFile(
      join(root, "settings.json"),
      JSON.stringify({ runtimeDir, coresKeptFree: 0 }),
    );
    const svc = new BasaltService({ dataDir: root });
    await svc.init();
    assert.equal(
      svc.settings.runtimeDir,
      managed ? join(root, "runtime/v" + engineVersion) : runtimeDir,
    );
    await svc.dispose();
  }
});

test("incompatible Flash-Next KV choices are excluded and stale registrations can still load", async (t) => {
  const root = await temporary(t);
  const profiles = defaultProfiles(root);
  for (const [index, kv] of [
    [4, "q4_0"],
    [5, "k8v4"],
  ]) {
    profiles[index].kv = kv;
    assert.throws(() => validateProfile(profiles[index]), /Unsupported KV/);
  }
  await writeFile(join(root, "profiles.json"), JSON.stringify(profiles));
  const svc = new BasaltService({ dataDir: root });
  await svc.init();
  assert.deepEqual(
    svc.profiles.slice(4, 6).map((p) => p.kv),
    ["int8", "int8"],
  );
  await svc.dispose();
});

test("malformed receipts only redirect the managed historical path", async (t) => {
  for (const [receipt, managed] of [
    ["{", true],
    ["null", true],
    ["[]", true],
    ["bad", false],
  ]) {
    const root = await temporary(t);
    const runtimeDir = join(
      root,
      managed ? "runtime/v0.7.2" : "external/v0.7.2",
    );
    await mkdir(runtimeDir, { recursive: true });
    await writeFile(join(runtimeDir, "dsh-engine.json"), receipt);
    await writeFile(
      join(root, "settings.json"),
      JSON.stringify({ runtimeDir, coresKeptFree: 0 }),
    );
    const svc = new BasaltService({ dataDir: root });
    await svc.init();
    assert.equal(
      svc.settings.runtimeDir,
      managed ? join(root, "runtime/v" + engineVersion) : runtimeDir,
    );
    assert.equal(
      await readFile(join(runtimeDir, "dsh-engine.json"), "utf8"),
      receipt,
    );
    await svc.dispose();
  }
});

test("hybrid presets retain 92 GiB on import, save and reload, including legacy generated zeros", async (t) => {
  const { newProfile } = await import("../lib/models.js");
  for (const original of [undefined, 0, 92]) {
    const root = await temporary(t);
    const profiles = defaultProfiles(root);
    const hybrid = profiles[5];
    assert.equal(newProfile(hybrid.model).residentBudgetGiB, 92);
    hybrid.residentBudgetGiB = original;
    profiles[0].residentBudgetGiB = 0;
    await writeFile(join(root, "profiles.json"), JSON.stringify(profiles));
    const svc = new BasaltService({ dataDir: root });
    await svc.init();
    const budget = (p) =>
      serverConfig(p, 12345, root, presetOptions(p, root, 22)).models[0][
        "resident-budget-gib"
      ];
    assert.equal(budget(svc.profile(hybrid.id)), 92);
    assert.equal(budget(svc.profiles[0]), undefined);
    await svc.action("save", { profile: { id: hybrid.id, name: "Renamed" } });
    await svc.dispose();
    const next = new BasaltService({ dataDir: root });
    await next.init();
    assert.equal(next.profile(hybrid.id).name, "Renamed");
    assert.equal(budget(next.profile(hybrid.id)), 92);
    await next.action("save", {
      profile: { id: hybrid.id, residentBudgetGiB: 0 },
    });
    await next.dispose();
    const explicit = new BasaltService({ dataDir: root });
    await explicit.init();
    assert.equal(budget(explicit.profile(hybrid.id)), undefined);
    await explicit.dispose();
  }
});

test("k8v4 remains selectable only when Flash-Next KV is not streamed", async (t) => {
  const root = await temporary(t);
  const profiles = defaultProfiles(root);
  const custom = structuredClone(profiles[4]);
  custom.id = "custom-nonstreamed";
  custom.model.size++;
  custom.kvResident = 0;
  custom.kv = "k8v4";
  assert.equal(validateProfile(custom).kv, "k8v4");
  assert.throws(
    () => validateProfile({ ...custom, kvResident: 20480 }),
    /Unsupported KV/,
  );
  profiles.push(custom);
  await writeFile(join(root, "profiles.json"), JSON.stringify(profiles));
  const svc = new BasaltService({ dataDir: root });
  await svc.init();
  await svc.action("save", { profile: { id: custom.id, name: "Renamed" } });
  assert.equal(svc.profile(custom.id).kv, "k8v4");
  const state = await svc.state();
  assert.ok(
    state.profiles.find((p) => p.id === custom.id).kvChoices.includes("k8v4"),
  );
  for (const p of state.profiles.slice(4, 6))
    assert.deepEqual(p.kvChoices, ["fp16", "int8"]);
  await svc.dispose();
});

test("legacy Hybrid settings are migrated when metadata becomes available before preset verification", async (t) => {
  for (const offline of [false, true]) {
    const root = await temporary(t);
    const profile = defaultProfiles(root)[5];
    const checkpoint = structuredClone(profile.model);
    delete profile.model.checkpointName;
    delete profile.model.layerCount;
    profile.residentBudgetGiB = 0;
    profile.kv = "k8v4";
    await writeFile(join(root, "profiles.json"), JSON.stringify([profile]));
    let mounted = !offline;
    let verified = false;
    const deps = {
      inspectModel: async () => {
        if (!mounted) throw Error("not mounted");
        return checkpoint;
      },
      runtimeStatus: async () => ({ ready: true }),
      ensurePreset: async (p) => {
        assert.equal(presetId(p.model), "qwen-nvfp4-q8-hybrid");
        assert.equal(p.kv, "int8");
        assert.equal(presetOptions(p, root)["resident-budget-gib"], 92);
        verified = true;
      },
    };
    let svc = new BasaltService({ dataDir: root }, () => {}, deps);
    await svc.init();
    if (offline) {
      await svc.dispose();
      svc = new BasaltService({ dataDir: root }, () => {}, deps);
      await svc.init();
      mounted = true;
    }
    await svc.ensureReady(svc.profile(profile.id));
    assert.equal(verified, true);
    const saved = JSON.parse(
      await readFile(join(root, "profiles.json"), "utf8"),
    ).find((p) => p.id === profile.id);
    assert.equal(saved.kv, "int8");
    assert.equal(saved.model.checkpointName, checkpoint.checkpointName);
    assert.equal(presetOptions(saved, root)["resident-budget-gib"], 92);
    await svc.dispose();
  }
});

test("legacy picker rates stay tied to their measured binary and complete quick count", async () => {
  const read = async (name) =>
    JSON.parse(await readFile(new URL(name, import.meta.url), "utf8"));
  const [engine, run] = await Promise.all([
    read("../engine.json"),
    read("../docs/deepseek-counts.json"),
  ]);
  assert.equal(run.nativeRevision, engine.pickerBaseline.nativeRevision);
  assert.notEqual(run.nativeRevision, engine.nativeRevision);
  assert.equal(run.nativeSha256, engine.pickerBaseline.nativeSha256);
  assert.notEqual(run.nativeSha256, engine.nativeSha256);
  assert.deepEqual(
    [run.promptTokens, run.reusedTokens, run.generatedTokens],
    [26, 0, 1000],
  );
  const tiers = defaultProfiles("/models").filter(
    (p) => p.model.architecture === "deepseek41",
  );
  assert.equal(run.measurements.length, tiers.length);
  for (const [index, tier] of tiers.entries()) {
    const m = run.measurements[index];
    const p = ((1000 * run.promptTokens) / m.prefillMs).toFixed(1);
    const d = ((1000 * run.generatedTokens) / m.decodeMs).toFixed(1);
    assert.equal(m.label, `p${p}/d${d}`);
    assert.equal(tier.residentBudgetGiB, m.expertBudgetGiB);
    assert.ok(tier.name.endsWith(`${m.expertBudgetGiB} GiB · ${m.label}`));
    assert.ok(
      m.expertGiB <= m.expertBudgetGiB && m.expertGiB > m.expertBudgetGiB - 1,
    );
  }
});

test("legacy canonical profiles restore before inspection and imported locations stay independent", async (t) => {
  const root = await temporary(t),
    models = join(root, "models");
  const p = defaultProfiles(models)[5],
    model = structuredClone(p.model);
  delete p.model.checkpointName;
  await writeFile(join(root, "profiles.json"), JSON.stringify([p]));
  let ready = false,
    calls = 0;
  const svc = new BasaltService({ dataDir: root, modelDir: models }, () => {}, {
    inspectModel: async (path) => {
      if (!ready) throw Object.assign(Error("offline"), { code: "ENOENT" });
      assert.equal(path, model.path);
      return model;
    },
    ensurePreset: async (template) => {
      assert.equal(presetId(template.model), "qwen-nvfp4-q8-hybrid");
      calls++;
      ready = true;
    },
    runtimeStatus: async () => ({ ready: true }),
  });
  await svc.init();
  await svc.ensureReady(svc.profile(p.id));
  assert.equal(calls, 1);
  ready = false;
  delete svc.profile(p.id).model.checkpointName;
  svc.profile(p.id).model.path = join(root, "external");
  await assert.rejects(svc.ensureReady(svc.profile(p.id)), /offline/);
  assert.equal(calls, 1);
  await svc.dispose();
});

test("legacy NVFP4 root relocation resolves former layout before rebinding", async (t) => {
  const root = await temporary(t),
    oldDrive = join(root, "old"),
    newDrive = join(root, "new");
  const profile = defaultProfiles(oldDrive)[6];
  profile.model.path = profile.model.path.replace(
    "/basalt/jesdga/",
    "/basalt/",
  );
  profile.model.size = 45371275429;
  await writeFile(join(root, "profiles.json"), JSON.stringify([profile]));
  await writeFile(
    join(root, "settings.json"),
    JSON.stringify({
      modelDir: oldDrive,
      qwenModelRoot: oldDrive,
      coresKeptFree: 9999,
    }),
  );
  const svc = new BasaltService({ dataDir: root, modelDir: newDrive });
  await svc.init();
  assert.deepEqual(
    svc.profile(profile.id).model,
    defaultProfiles(newDrive)[6].model,
  );
  assert.equal((await svc.state()).cpuBudget.limit, 1);
  await assert.rejects(
    svc.action("settings", { coresKeptFree: 9999 }),
    /Cores kept free/,
  );
  await svc.dispose();
});

test("legacy portable model cards identify their measured runtime and preserve expert settings", async () => {
  const read = async (name) =>
    JSON.parse(await readFile(new URL(name, import.meta.url), "utf8"));
  const [engine, manifest] = await Promise.all([
    read("../engine.json"),
    read("../model-restore/manifest.json"),
  ]);
  for (const key of [
    ...Object.keys(manifest.models),
    "qwen4-int8-kv",
    "qwen4-nvfp4-kv",
  ]) {
    const { picker, settings } = await read(
      `../model-restore/profiles/${key}.json`,
    );
    assert.equal(settings.diskCacheQueueMiB, 16384);
    for (const field of [
      "sourceRevision",
      "nativeRevision",
      "patchSha256",
      "nativeSha256",
      "nativeArchiveSha256",
      "sha256",
    ]) {
      assert.equal(
        picker.nativeRuntime[field],
        engine.pickerBaseline[field],
        `${key} ${field}`,
      );
    }
    if (key.startsWith("qwen-nvfp4-")) {
      assert.deepEqual(
        picker.deployment.nativeOptions,
        manifest.models[key].runtime.engineOptions,
      );
    }
    if (key.startsWith("qwen4-")) {
      assert.equal(picker.deployment.hostKvBytes, 0);
      assert.equal(picker.deployment.nativeOptions["qwen-kv-gpu-percent"], 100);
      assert.equal(picker.deployment.nativeOptions.drafter, "dflash2");
      assert.match(picker.measured.executableSha256, /^[0-9a-f]{64}$/);
      assert.notEqual(picker.measured.executableSha256, engine.nativeSha256);
    }
  }
});
