import test from "node:test";
import { importedProfile } from "../lib/config-transfer.js";
import { defaultProfiles, presetOptions } from "../lib/presets.js";
import assert from "node:assert/strict";
import { mkdir, rename, open } from "node:fs/promises";
import { join } from "node:path";
import { BasaltService } from "../lib/service.js";
import { temporary, modelFile } from "./helpers.js";
import { validateManifest } from "../lib/portable.js";

test("portable configs retain the separate Qwen4 sidecars", () => {
  const roles = [
    "model",
    "model-shard",
    "expert-profile",
    "draft-model",
    "projector",
  ];
  const config = {
    format: "dsh-local-model",
    version: 1,
    engine: "basalt",
    name: "Qwen4",
    settings: {},
    files: roles.map((role, i) => ({
      id: String(i),
      role,
      name: role + ".bin",
      size: 1,
      md5: "0".repeat(32),
    })),
  };
  assert.deepEqual(
    validateManifest(config, "basalt").files.map((f) => f.role),
    roles,
  );
});

test("portable Basalt config verifies the entire pack and creates an independent saved profile", async (t) => {
  const root = await temporary(t),
    weights = join(root, "weights");
  await mkdir(weights);
  const s = new BasaltService({ dataDir: root });
  await s.init();
  t.after(() => s.dispose());
  const path = await modelFile(join(weights, "old.basalt"), "qwen4exp", {
    vision: true,
  });
  const p = await s.action("import", { path });
  await s.action("save", {
    profile: {
      ...p,
      name: "My model",
      diskCacheQueueMiB: 6144,
      vision: true,
      kv: "int8",
      context: 32768,
    },
  });
  async function job(action, payload) {
    await s.action(action, payload);
    await s.jobPromise;
    return s.job;
  }
  const exported = await job("export-config", { id: p.id });
  assert.equal(exported.status, "complete", exported.error);
  const config = exported.result;
  assert.equal(config.settings.profileBudgetsVersion, 1);
  assert.equal(config.settings.diskCacheQueueMiB, 6144);
  assert.equal(
    importedProfile(p.model, {
      name: "Effort test",
      settings: { defaultEffort: "high" },
    }).defaultEffort,
    "high",
  );
  assert.ok(!JSON.stringify(config).includes(root));
  assert.equal(config.files.length, 1);
  config.settings.gpu = "7";
  config.settings.id = p.id;
  const moved = join(weights, "renamed.data");
  await rename(path, moved);
  const imported = await job("import-config", { config, root: weights });
  assert.equal(imported.status, "complete", imported.error);
  const original = s.profile(p.id),
    q = s.profiles.at(-1);
  assert.equal(original.id, p.id);
  assert.notEqual(original.id, q.id);
  assert.equal(q.name, "My model");
  assert.equal(q.model.path, moved);
  assert.equal(q.gpu, "0");
  assert.equal(q.vision, true);
  assert.equal(q.kv, "int8");
  assert.equal(q.context, 32768);
  assert.equal(q.diskCacheQueueMiB, 6144);
  const restarted = new BasaltService({ dataDir: root });
  await restarted.init();
  assert.deepEqual(
    JSON.parse(JSON.stringify(restarted.profile(q.id))),
    JSON.parse(JSON.stringify(q)),
  );
  await restarted.dispose();
  const file = await open(moved, "r+");
  try {
    await file.write(Buffer.from("X"), 0, 1, 1800);
  } finally {
    await file.close();
  }
  const beforeFailure = s.profiles.length;
  const bad = await job("import-config", { config, root: weights });
  assert.equal(bad.status, "failed");
  assert.match(bad.error, /No exact size and MD5 match/);
  assert.equal(s.profiles.length, beforeFailure);
});

test("portable import applies the saved-profile migration without overriding modern auto", () => {
  const hybrid = defaultProfiles("/models").find(
    (p) => p.id === "67a78e05-eb06-49a6-bb3a-204a4fec0f6d",
  );
  for (const kv of ["q4_0", "k8v4", "fp16"]) {
    const settings = { kv, residentBudgetGiB: 0 };
    const legacy = importedProfile(hybrid.model, {
      name: "Old preset",
      settings,
    });
    assert.equal(legacy.diskCacheQueueMiB, 16384);
    assert.equal(legacy.kv, kv === "fp16" ? "fp16" : "int8");
    assert.equal(presetOptions(legacy, "/models")["resident-budget-gib"], 92);
  }
  const modern = importedProfile(hybrid.model, {
    name: "Auto",
    settings: { profileBudgetsVersion: 1, kv: "fp16", residentBudgetGiB: 0 },
  });
  assert.equal(
    presetOptions(modern, "/models")["resident-budget-gib"],
    undefined,
  );
});

test("expert rankings move by verified file identity and an offline drive does not block startup", async (t) => {
  const root = await temporary(t);
  const weights = join(root, "weights");
  await mkdir(weights);
  const { writeFile } = await import("node:fs/promises");
  const { exportConfig, importConfig } =
    await import("../lib/config-transfer.js");
  const source = await modelFile(join(weights, "pack.basalt"));
  const svc = new BasaltService({ dataDir: root });
  await svc.init();
  const p = await svc.action("import", { path: source });
  const ranking = join(weights, "ranking.bin");
  await writeFile(ranking, "test ranking");
  await svc.action("save", { profile: { id: p.id, expertProfile: ranking } });
  const signal = new AbortController().signal;
  const manifest = await exportConfig(svc.profile(p.id), signal);
  await svc.dispose();
  assert.equal(manifest.settings.expertProfile, undefined);
  assert.deepEqual(
    manifest.files.map((f) => f.role),
    ["model", "expert-profile"],
  );
  const renamed = join(weights, "relocated.bin");
  await rename(ranking, renamed);
  const next = new BasaltService({ dataDir: root });
  await next.init();
  assert.equal(next.profile(p.id).expertProfile, ranking);
  await next.dispose();
  const imported = await importConfig(manifest, weights, signal);
  assert.equal(imported.expertProfile, renamed);
});

test("portable 1214 tuning round-trips without local paths or arbitrary engine flags", async () => {
  const { exportConfig } = await import("../lib/config-transfer.js");
  const p = {
    id: "deepseek-v41-flash-1214-96g-18w",
    name: "DeepSeek V4.1 Flash 1214 - Quant - 96 GiB",
    model: {
      path: new URL("helpers.js", import.meta.url).pathname,
      size: 259957052610,
      formatVersion: 3,
      architecture: "deepseek41",
      checkpointName: "DeepSeek-V4.1-Flash-1214",
      layerCount: 40,
      embeddingLength: 5120,
      name: "DeepSeek-V4.1-Flash-1214 UD-IQ1_M",
      vision: true,
    },
    context: 1048576,
    kv: "fp8",
    gpu: "0",
    vision: true,
    diskCacheMiB: 13312,
    diskCacheQueueMiB: 16384,
    ramCacheMiB: 0,
    vramReserveMiB: 0,
    answerRoom: 0,
    ramReserveMiB: 2048,
    specWindow: 6,
    draftExperts: 32,
    residentBudgetGiB: 96,
  };
  const profile = {
    ...p,
    cpuSet: "0,8-23",
    hybridCpuPlacement: "fixed",
    maxRunning: 2,
    engineOptions: {
      "pool-workers": 16,
      "kv-pool": true,
      "deepseek-engram-gguf": "/local/data.gguf",
    },
    runtimeDir: "/local/runtime",
  };
  const cache = new Map();
  const manifest = await exportConfig(
    profile,
    undefined,
    undefined,
    undefined,
    cache,
  );
  assert.equal(cache.size, 1);
  assert.ok(!JSON.stringify(manifest).includes("/local/"));
  manifest.settings.engineOptions["expert-profile"] = "/local/ranking";
  manifest.settings.engineOptions["log"] = "/tmp/untrusted";
  manifest.settings.runtimeDir = "/local/override";
  const q = importedProfile(p.model, manifest);
  assert.equal(q.cpuSet, "0,8-23");
  assert.equal(q.hybridCpuPlacement, "fixed");
  assert.equal(q.maxRunning, 2);
  assert.equal(q.runtimeDir, undefined);
  assert.deepEqual(q.engineOptions, { "pool-workers": 16, "kv-pool": true });
  manifest.settings.engineOptions["pool-workers"] = 10000;
  assert.throws(
    () => importedProfile(p.model, manifest),
    /Unsupported native engine option/,
  );
  manifest.settings.hybridCpuPlacement = "unrecognized";
  assert.throws(
    () => importedProfile(p.model, manifest),
    /Invalid hybrid CPU placement/,
  );
});
