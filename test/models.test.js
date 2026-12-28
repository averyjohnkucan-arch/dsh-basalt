import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { open, symlink, writeFile } from "node:fs/promises";
import {
  inspectModel,
  newProfile,
  scanModels,
  serverConfig,
  validateProfile,
} from "../lib/models.js";
import { thinkingInfo, thinkingPayload } from "../lib/thinking.js";
import { temporary, modelFile } from "./helpers.js";

test("native v2 header + metadata inspection handles every supported architecture", async (t) => {
  const root = await temporary(t);
  for (const arch of ["qwen4exp", "deepseek41", "qwen35"]) {
    const path = await modelFile(join(root, arch + ".basalt"), arch, {
      vision: true,
    });
    const model = await inspectModel(path),
      p = newProfile(model);
    assert.equal(model.architecture, arch);
    assert.equal(model.vision, true);
    assert.equal(p.context, arch === "deepseek41" ? 1048576 : 262144);
    assert.equal(validateProfile(p), p);
    const cfg = serverConfig(p, 18081, join(root, "cache"));
    assert.equal(cfg.version, 2);
    assert.equal(p.diskCacheQueueMiB, 16384);
    assert.equal(cfg.models[0]["conversation-cache-disk-queue-mib"], 16384);
    assert.equal(cfg.models[0].alias, p.id);
    assert.equal(cfg.models[0]["answer-room"], 0);
    assert.equal(cfg.models[0]["fit-max-tokens"], true);
    assert.equal(cfg.models[0]["script-filter"], "auto");
    assert.equal(cfg.server.host, "127.0.0.1");
  }
});

test("script-filter defaults to auto, accepts valid modes, and rejects invalid values", async (t) => {
  const root = await temporary(t);
  const model = await inspectModel(
    await modelFile(join(root, "sf.basalt"), "qwen4exp", { vision: true }),
  );
  const p = newProfile(model);
  assert.equal(serverConfig(p, 18081, root).models[0]["script-filter"], "auto");
  for (const mode of ["off", "auto", "ban-cjk", "ban-latin"]) {
    p.engineOptions = { "script-filter": mode };
    assert.equal(validateProfile(p), p);
    assert.equal(serverConfig(p, 18081, root).models[0]["script-filter"], mode);
  }
  p.engineOptions = { "script-filter": "bogus" };
  assert.throws(() => validateProfile(p), /native engine option/);
});

test("tuned native options preserve values and reject flags belonging to another model or service", async (t) => {
  const root = await temporary(t);
  const model = await inspectModel(
    await modelFile(join(root, "tuned.basalt"), "qwen4exp", {
      requiredEngineFeatures: ["mixed-nvfp4-q8", "fp8-ple"],
    }),
  );
  assert.deepEqual(model.requiredEngineFeatures, ["mixed-nvfp4-q8", "fp8-ple"]);
  const p = newProfile(model);
  p.engineOptions = {
    spec: 8,
    "pool-workers": 14,
    "pool-affinity": "auto",
    "resident-budget-gib": 96,
    "expert-profile": join(root, "ranking.prof"),
    "kv-resident": 65536,
    "prefill-cpu-share": 0.6,
    "adapt-swaps": 16,
  };
  const entry = serverConfig(p, 18081, root).models[0];
  for (const [key, value] of Object.entries(p.engineOptions))
    assert.equal(entry[key], value);
  for (const options of [
    { model: "/tmp/other" },
    { host: "0.0.0.0" },
    { "prefill-cpu-share": NaN },
    { "adapt-swaps": -1 },
    { "adapt-swaps": 1.5 },
    { "adapt-swaps": 97 },
    { "adapt-swaps": Infinity },
    { spec: 17 },
    { spec: 9 },
    { "kv-resident": 999999 },
    { "kv-resident": 1024 },
    { "pcie-frac": 0.25 },
    { "resident-budget-gib": 0 },
    { "resident-budget-gib": Infinity },
    { "expert-profile": "relative.prof" },
    { "expert-profile": "/bad\0profile" },
  ]) {
    p.engineOptions = options;
    assert.throws(() => validateProfile(p), /native engine option/);
  }
  for (const swaps of [0, 16, 32, 96]) {
    p.engineOptions = { "adapt-swaps": swaps };
    assert.equal(serverConfig(p, 18081, root).models[0]["adapt-swaps"], swaps);
  }
  p.engineOptions = {};
  p.defaultEffort = "off";
  assert.equal(validateProfile(p).defaultEffort, "off");
  p.defaultEffort = "invented";
  assert.throws(() => validateProfile(p), /default reasoning/);
  p.model.architecture = "deepseek41";
  delete p.defaultEffort;
  p.kv = "fp8";
  p.engineOptions = { "draft-experts": 64, "pool-workers": 12, spec: 6 };
  assert.equal(validateProfile(p), p);
  p.engineOptions = { prefill: "auto" };
  assert.throws(() => validateProfile(p), /native engine option/);
  p.model.architecture = "qwen35";
  p.kv = "int8";
  for (const resident of [0, 8192, 16384, 65536]) {
    p.engineOptions = { "kv-resident": resident, spec: 8 };
    assert.equal(
      serverConfig(p, 18081, root).models[0]["kv-resident"],
      resident,
    );
  }
  for (const options of [
    { "kv-resident": -1 },
    { "kv-resident": 512 },
    { "kv-resident": p.context + 1 },
    { prefill: 2048 },
    { "pool-workers": 14 },
    { "adapt-swaps": 16 },
  ]) {
    p.engineOptions = options;
    assert.throws(() => validateProfile(p), /native engine option/);
  }
});
test("rejects old packs, truncation, corrupted metadata, unknown architectures and invalid section offsets", async (t) => {
  const root = await temporary(t);
  await assert.rejects(
    inspectModel(
      await modelFile(join(root, "old.basalt"), "qwen4exp", { version: 1 }),
    ),
    /v2/,
  );
  await assert.rejects(
    inspectModel(await modelFile(join(root, "bad-arch.basalt"), "unknown")),
    /architecture/,
  );
  const path = await modelFile(join(root, "bad.basalt"));
  const f = await open(path, "r+");
  await f.write(Buffer.from("X"), 0, 1, 2097152);
  await f.close();
  await assert.rejects(inspectModel(path), /checksum/);
  await writeFile(join(root, "short.basalt"), "BASALTMF");
  await assert.rejects(inspectModel(join(root, "short.basalt")), /header/);
});
test("recursive inventory separates bad packs and avoids directory symlink cycles", async (t) => {
  const root = await temporary(t);
  await modelFile(join(root, "good.basalt"));
  await writeFile(join(root, "bad.basalt"), "bad");
  await symlink(root, join(root, "cycle"));
  const scan = await scanModels(root);
  assert.equal(scan.models.length, 1);
  assert.equal(scan.errors.length, 1);
  await assert.rejects(scanModels(root, { limit: 1 }), /limit/);
});
test("model-specific KV, context, GPU and image validation", async (t) => {
  const root = await temporary(t);
  const p = newProfile(
    await inspectModel(await modelFile(join(root, "q.basalt"))),
  );
  for (const patch of [
    { context: 1048576 },
    { kv: "fp8" },
    { gpu: "auto" },
    { gpu: "0,0" },
    { vision: true },
    { diskCacheMiB: -1 },
    { diskCacheQueueMiB: -1 },
    { diskCacheQueueMiB: 1048577 },
    { diskCacheQueueMiB: 1024.5 },
    { diskCacheQueueMiB: "1024" },
    { diskCacheQueueMiB: null },
    { answerRoom: NaN },
    { id: "../escape" },
  ])
    assert.throws(() => validateProfile({ ...p, ...patch }));
  for (const architecture of ["deepseek41", "qwen4exp"]) {
    const legacy = {
      ...p,
      model: { ...p.model, architecture },
      gpu: "0,1",
      kv: "fp16",
    };
    assert.equal(validateProfile(legacy, { allowOffline: true }), legacy);
    assert.throws(() => validateProfile(legacy), /one GPU/);
    assert.throws(() => serverConfig(legacy, 18081, root), /one GPU/);
    assert.equal(validateProfile({ ...legacy, gpu: "1" }).gpu, "1");
  }
  const dense = {
    ...p,
    model: { ...p.model, architecture: "qwen35" },
    gpu: "0,1",
  };
  assert.throws(() => validateProfile(dense), /one GPU/);
});
test("Qwen defaults to Medium, all models expose Off, and native effort payloads contain no prompt text", () => {
  for (const arch of ["qwen4exp", "qwen35", "deepseek41"]) {
    const p = { model: { architecture: arch } },
      info = thinkingInfo(p);
    assert.equal(info.defaultEffort, arch === "deepseek41" ? "high" : "medium");
    assert.ok(info.efforts.some((e) => e.id === "off"));
    assert.equal(thinkingPayload(p, "off").enable_thinking, false);
    assert.equal(
      thinkingPayload(p, "off").chat_template_kwargs.enable_thinking,
      false,
    );
    assert.equal(thinkingPayload(p).reasoning_effort, info.defaultEffort);
    assert.equal("messages" in thinkingPayload(p), false);
    assert.throws(() => thinkingPayload(p, "invented"), /Unsupported/);
    p.defaultEffort = "off";
    assert.equal(
      thinkingInfo(p).defaultEffort,
      arch === "deepseek41" ? "off" : "medium",
    );
    assert.equal(thinkingPayload(p).enable_thinking, arch !== "deepseek41");
  }
});

test("matched checkpoints have persistent defaults, and a different DeepSeek revision never receives the 1017 vector", async () => {
  const { projectionConfig } = await import("../lib/projection.js");
  const models = [
    {
      architecture: "qwen4exp",
      checkpointName: "Qwen3.8-Flash-Next-NVFP4-GPTQ",
      layerCount: 48,
      embeddingLength: 2560,
    },
    {
      architecture: "deepseek41",
      checkpointName: "DeepSeek-V4.1-Flash-1017 GSQ-RCO IQ2_XXS",
      layerCount: 40,
      embeddingLength: 5120,
    },
  ];
  for (const model of models) {
    const p = { model };
    assert.deepEqual(
      thinkingInfo(p).efforts.map((x) => x.id),
      ["off", "low", "medium", "high", "uncensored", "uncensored-high"],
    );
    assert.equal(thinkingInfo(p).defaultEffort, "medium");
    assert.deepEqual(thinkingPayload(p, "uncensored"), thinkingPayload(p));
    assert.deepEqual(thinkingPayload(p, "uncensored-high"), {
      reasoning_effort: "xhigh",
      enable_thinking: true,
    });
    assert.equal(thinkingPayload(p, "high").reasoning_effort, "xhigh");
    if (model.architecture === "deepseek41") {
      const config = await projectionConfig(model);
      assert.deepEqual(config.adapter.layers, [1, 32]);
      assert.equal(config.adapter.mode, "project");
    } else {
      const { projectionFor } = await import("../lib/projection.js");
      const asset = projectionFor(model);
      assert.equal(asset.kind, "lora");
      assert.equal(asset.mode, undefined);
      assert.equal(asset.layers, undefined);
      assert.equal(asset.strength, 1);
      assert.equal(asset.requiredFeature, "lora-ple-value");
      assert.match(asset.file, /^qwen3\.8-flash-next-orcarouter-r1\.gguf$/);
    }
    const incompatible = { model: { ...model, embeddingLength: 1 } };
    assert.throws(
      () => thinkingPayload(incompatible, "uncensored"),
      /Unsupported/,
    );
  }
  assert.deepEqual(
    await projectionConfig({
      ...models[1],
      checkpointName: "DeepSeek-V4.1-Flash-0910",
    }),
    {},
  );
});

test("a Basalt pack renamed to .gguf gives a remedy before the server starts", async (t) => {
  const root = await temporary(t);
  const path = await modelFile(join(root, "renamed.gguf"), "qwen4exp");
  await assert.rejects(inspectModel(path), /Rename.*\.basalt/);
});

test("ensureAdapterFile downloads remote LoRA atomically and verifies SHA-256", async (t) => {
  const { createHash } = await import("node:crypto");
  const { ensureAdapterFile } = await import("../lib/projection.js");
  const root = await temporary(t);
  const payload = Buffer.from("GGUF-fake-lora-payload");
  const sha256 = createHash("sha256").update(payload).digest("hex");
  let calls = 0;
  const fetcher = async () => {
    calls++;
    return new Response(payload, { status: 200 });
  };
  const asset = {
    kind: "lora",
    file: "test-lora.gguf",
    url: "https://example.com/test-lora.gguf",
    size: payload.length,
    sha256,
  };
  const p1 = await ensureAdapterFile(asset, root, { fetcher });
  const p2 = await ensureAdapterFile(asset, root, { fetcher });
  assert.equal(p1, p2);
  assert.equal(calls, 1);
  await assert.rejects(
    ensureAdapterFile(
      { ...asset, url: "http://example.com/insecure.gguf" },
      root,
      { fetcher },
    ),
    /Refusing non-HTTPS/,
  );
  await assert.rejects(
    ensureAdapterFile(
      { ...asset, file: "bad.gguf", sha256: "0".repeat(64) },
      root,
      { fetcher },
    ),
    /SHA-256 mismatch/,
  );
});

test("1214 steering is explicitly off for every ordinary effort", async () => {
  const model = {
    architecture: "deepseek41",
    checkpointName: "DeepSeek-V4.1-Flash-1214",
    layerCount: 40,
    embeddingLength: 5120,
  };
  const profile = { model };
  assert.equal(thinkingInfo(profile).defaultEffort, "high");
  assert.deepEqual(
    thinkingInfo(profile).efforts.map((e) => e.id),
    ["off", "low", "medium", "high", "max", "uncensored", "uncensored-max"],
  );
  const description = (maxRunning) =>
    thinkingInfo({ model, maxRunning }).efforts.find(
      (e) => e.id === "uncensored",
    ).description;
  assert.match(description(1), /OpenUncensored LoRA/);
  assert.match(description(4), /OpenUncensored LoRA/);
  const neutralEfforts = thinkingInfo({
    model,
    engineOptions: { "cvec-decode-only": true },
  }).efforts;
  assert.match(
    neutralEfforts.find((e) => e.id === "uncensored").description,
    /OpenUncensored LoRA.*mode-keyed cache/,
  );
  assert.match(
    neutralEfforts.find((e) => e.id === "uncensored-max").description,
    /OpenUncensored LoRA.*mode-keyed cache/,
  );
  for (const effort of ["off", "low", "medium", "high", "max"]) {
    assert.equal(
      thinkingPayload(profile, effort).experimental_speed_projection,
      undefined,
    );
  }
  assert.deepEqual(thinkingPayload(profile, "uncensored"), {
    reasoning_effort: "high",
    enable_thinking: true,
  });
  assert.deepEqual(thinkingPayload(profile, "uncensored-max"), {
    reasoning_effort: "max",
    enable_thinking: true,
  });
  assert.deepEqual(thinkingPayload(profile, "off").chat_template_kwargs, {
    enable_thinking: false,
  });
  assert.equal(
    thinkingPayload(profile, "high").experimental_speed_projection,
    undefined,
  );
});
