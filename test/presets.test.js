import { defaultNvfp4Kv } from "../qwen4/lib/config.js";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { BasaltService } from "../lib/service.js";
import {
  defaultProfiles,
  presetId,
  presetOptions,
  presetRoot,
} from "../lib/presets.js";
import { thinkingInfo } from "../lib/thinking.js";
import { memoryOptions } from "../lib/runtime.js";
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
    assert.deepEqual(
      thinkingInfo(p).efforts.map((e) => e.id),
      [
        "off",
        "low",
        "medium",
        p.model.weights ? "xhigh" : "high",
        "uncensored",
      ],
    );
  }
  const ds = svc.profiles[0];
  assert.equal(presetOptions(svc.profiles[1], models)["kv-resident"], 20480);
  assert.equal(presetOptions(svc.profiles[2], models)["kv-resident"], 65536);
  assert.ok(
    presetOptions(ds, models)["deepseek-engram-gguf"].startsWith(models + "/"),
  );
  assert.equal(presetId(ds.model), "deepseek-gsq-rco-iq2xxs");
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
  assert.equal(svc.settings.runtimeDir, join(root, "runtime/v0.6.2"));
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
  const lease = await svc.acquire(svc.profiles[2].id);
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
    next.profiles[2].model.path,
    defaultProfiles(drive)[2].model.path,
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
