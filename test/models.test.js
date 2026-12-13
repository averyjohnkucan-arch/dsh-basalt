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
    assert.equal(cfg.server.host, "127.0.0.1");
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
      ["off", "low", "medium", "high", "uncensored"],
    );
    assert.equal(thinkingInfo(p).defaultEffort, "medium");
    assert.deepEqual(thinkingPayload(p, "uncensored"), {
      ...thinkingPayload(p),
      experimental_speed_projection: true,
    });
    assert.equal(thinkingPayload(p, "high").reasoning_effort, "xhigh");
    const config = await projectionConfig(model);
    assert.deepEqual(
      config["control-vector-layer-range"],
      model.architecture === "deepseek41" ? [1, 32] : [4, 44],
    );
    assert.equal(config["cvec-mode"], "project");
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
