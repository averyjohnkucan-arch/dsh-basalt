import { test } from "node:test";
import assert from "node:assert/strict";
import { projectionConfig, projectionFor } from "../lib/projection.js";
import { thinkingInfo, thinkingPayload } from "../lib/thinking.js";
import { newProfile, serverConfig, validateProfile } from "../lib/models.js";
import { arrangePrefix } from "../lib/prompt-prefix.js";
import { withTurnEffort } from "../lib/qwen4-effort.js";
const nvidia = {
  architecture: "qwen4exp",
  layerCount: 40,
  embeddingLength: 2048,
  checkpointName: "NVIDIA-Qwen4-35B-A3B-NVFP4",
};
test("NVIDIA Qwen4 uses native position-0 effort without trailing system turns", () => {
  const model = { ...nvidia, path: "/model.basalt", name: "NVIDIA" };
  const profile = newProfile(model);
  for (const kv of ["nvfp4", "int8"]) {
    const config = serverConfig({ ...profile, kv }, 3181, "/cache");
    assert.equal(config.models[0]["tail-role-token"], undefined);
  }
  const dsConfig = serverConfig(
    newProfile({
      architecture: "deepseek41",
      checkpointName: "DeepSeek-V4.1-Flash-1214",
      path: "/ds.basalt",
      name: "DeepSeek",
    }),
    3181,
    "/cache",
  );
  assert.equal(dsConfig.models[0]["tail-role-token"], undefined);

  const messages = [
    { role: "system", content: "Initial instructions" },
    { role: "user", content: "Question" },
    { role: "assistant", content: "", tool_calls: [{ id: "c1" }] },
    { role: "tool", tool_call_id: "c1", content: "Result" },
  ];
  const original = structuredClone(messages);
  for (const [effort, expectedEffort] of Object.entries({
    off: "none",
    low: "low",
    medium: "medium",
    high: "xhigh",
    uncensored: "medium",
    "uncensored-high": "xhigh",
  })) {
    const options = thinkingPayload(profile, effort);
    const input = {
      messages,
      ...options,
      chat_template_kwargs: {
        preserve_thinking: true,
        ...options.chat_template_kwargs,
      },
    };
    const body = withTurnEffort(model, input);
    assert.equal(body, input);
    assert.deepEqual(body.messages, original);
    assert.equal(body.reasoning_effort, expectedEffort);
    assert.equal(body.chat_template_kwargs.dsh_neutral, undefined);
    assert.equal(body.chat_template_kwargs.preserve_thinking, true);
    assert.equal(body.enable_thinking, effort !== "off");
    if (effort === "off")
      assert.equal(body.chat_template_kwargs.enable_thinking, false);
    assert.equal(body.experimental_speed_projection, undefined);
  }
  assert.deepEqual(messages, original);
});

test("Qwen 3.8 Flash Next exposes Uncensored High (xhigh) without trailing turns", () => {
  const flashNext = {
    architecture: "qwen4exp",
    checkpointName: "Qwen3.8-Flash-Next-NVFP4-GPTQ",
    layerCount: 48,
    embeddingLength: 2560,
    path: "/flash-next.basalt",
    name: "Qwen 3.8 Flash Next",
  };
  const profile = newProfile(flashNext);
  assert.equal(
    serverConfig(profile, 3181, "/cache").models[0]["tail-role-token"],
    undefined,
  );
  assert.ok(
    thinkingInfo(profile).efforts.some((e) => e.id === "uncensored-high"),
  );
  const uncHigh = thinkingPayload(profile, "uncensored-high");
  assert.equal(uncHigh.reasoning_effort, "xhigh");
  assert.equal(uncHigh.enable_thinking, true);
  assert.equal(uncHigh.experimental_speed_projection, undefined);
  const body = { messages: [{ role: "user", content: "Hi" }], ...uncHigh };
  assert.equal(withTurnEffort(flashNext, body), body);
  // Streamed fp16 KV on qwen4exp omits the :steered adapter entry and uncensored efforts.
  const hybrid = { ...profile, kv: "fp16", kvResident: 20480 };
  assert.equal(
    thinkingInfo(hybrid).efforts.some((e) => e.id === "uncensored"),
    false,
  );
  const hybridCfg = serverConfig(hybrid, 3181, "/cache", {
    adapter: { file: "/vec.gguf", scale: 1, layers: [4, 44], mode: "project" },
  });
  assert.equal(hybridCfg.models.length, 1);
  // k8v4 KV on qwen4exp also lacks batch kernels and omits the :steered adapter entry.
  const k8v4 = { ...profile, kv: "k8v4", kvResident: 0 };
  assert.equal(
    thinkingInfo(k8v4).efforts.some((e) => e.id === "uncensored"),
    false,
  );
  const k8v4Cfg = serverConfig(k8v4, 3181, "/cache", {
    adapter: { file: "/vec.gguf", scale: 1, layers: [4, 44], mode: "project" },
  });
  assert.equal(k8v4Cfg.models.length, 1);
  const residentCfg = serverConfig(
    { ...profile, kv: "int8", kvResident: 0 },
    3181,
    "/cache",
    {
      adapter: {
        file: "/vec.gguf",
        scale: 1,
        layers: [4, 44],
        mode: "project",
      },
    },
  );
  assert.equal(residentCfg.models.length, 2);
  assert.equal(residentCfg.models[1].alias, profile.id + ":steered");
  assert.equal(residentCfg.models[1].base, profile.id);
  assert.equal(residentCfg.models[1]["fit-max-tokens"], true);
  assert.equal(residentCfg.models[1]["answer-room"], 0);
});

test("arrangePrefix promotes stable DSH snapshots ahead of the first user turn on NVIDIA Qwen4", () => {
  const profile = { model: nvidia };
  const stamp =
    "Time sampled while preparing turn 1, step 1: 2026-12-19T23:00:00-08:00[America/Los_Angeles]\nBrowser time zone for this request: America/Los_Angeles. Interpret otherwise-unqualified dates and times in this zone.\nElapsed since the preceding model-visible message: unavailable.";
  const options = {
    purpose: "chat",
    messages: [
      {
        role: "user",
        source: { kind: "user" },
        content: [{ type: "text", text: "Hello" }],
      },
      {
        role: "user",
        source: { kind: "runtime-context", form: "snapshot" },
        content: [{ type: "text", text: "os=linux" }],
      },
      {
        role: "user",
        source: { kind: "skill-catalog", form: "catalog" },
        content: [{ type: "text", text: "skills=[]" }],
      },
      {
        role: "user",
        source: { kind: "time-context", form: "snapshot" },
        content: [{ type: "text", text: stamp }],
      },
    ],
  };
  const arranged = arrangePrefix(profile, options);
  assert.deepEqual(
    arranged.messages.map((m) => m.role),
    ["system", "user", "user"],
  );
  assert.match(arranged.messages[0].content[0].text, /"runtime":"os=linux"/);
  assert.equal(
    arranged.messages[1].content[0].text,
    "Current time: 2026-12-19T23:00:00-08:00[America/Los_Angeles]",
  );
  assert.equal(arranged.messages[2].content[0].text, "Hello");
  const titleOptions = { ...options, purpose: "title" };
  assert.equal(arrangePrefix(profile, titleOptions), titleOptions);
});
test("NVIDIA checkpoint uses Heretic v3 LoRA without control-vector mode or decode-only", async () => {
  const asset = projectionFor(nvidia);
  assert.equal(asset.kind, "lora");
  assert.equal(asset.mode, undefined);
  assert.equal(asset.layers, undefined);
  assert.equal(asset.strength, 1);
  assert.equal(asset.requiredFeature, "lora-rank-512");
  assert.match(asset.file, /^Qwen4-35B-A3B-Uncensored-Heretic-v3-LoRA\.gguf$/);
  const p = { model: nvidia };
  assert.match(
    thinkingInfo(p).efforts.find((x) => x.id === "uncensored").description,
    /Heretic v3 LoRA.*cached/,
  );
  for (const mode of [
    "medium",
    "uncensored",
    "uncensored-high",
    "high",
    "off",
    "low",
    "uncensored",
    "medium",
  ]) {
    const body = thinkingPayload(p, mode);
    assert.equal(body.experimental_speed_projection, undefined);
    if (mode === "uncensored") assert.equal(body.reasoning_effort, "medium");
    if (mode === "uncensored-high")
      assert.equal(body.reasoning_effort, "xhigh");
  }
});
test("preserve older packs and do not apply NVIDIA direction to an unknown checkpoint", () => {
  const old = {
    ...nvidia,
    checkpointName: "Qwen4-35B-A3B",
    size: 34384266513,
    sections: ["dflash2"],
  };
  assert.equal(projectionFor(old).mode, "add");
  assert.equal(projectionFor(old).strength, 1.375);
  assert.equal(
    projectionFor({ ...nvidia, checkpointName: "Unrecognized" }),
    undefined,
  );
});

test("validateProfile enforces cvec-decode-only concurrency limits", () => {
  const qwen = newProfile({ ...nvidia, path: "/model.basalt", name: "NVIDIA" });
  assert.doesNotThrow(() =>
    validateProfile({
      ...qwen,
      maxRunning: 1,
      engineOptions: { "cvec-decode-only": true },
    }),
  );
  assert.throws(
    () =>
      validateProfile({
        ...qwen,
        maxRunning: 2,
        engineOptions: { "cvec-decode-only": true },
      }),
    /cvec-decode-only on Qwen4 requires maxRunning <= 1/,
  );
  // Legacy saved profiles remain loadable/editable offline on upgrade.
  assert.doesNotThrow(() =>
    validateProfile(
      {
        ...qwen,
        maxRunning: 2,
        engineOptions: { "cvec-decode-only": true },
      },
      { allowOffline: true },
    ),
  );
  // Unsupported architectures reject cvec-decode-only.
  const qwen35 = newProfile({
    architecture: "qwen35",
    path: "/q35.basalt",
    name: "Qwen35",
  });
  assert.throws(
    () =>
      validateProfile({
        ...qwen35,
        engineOptions: { "cvec-decode-only": true },
      }),
    /Unsupported native engine option: cvec-decode-only/,
  );
  const ds = newProfile({
    architecture: "deepseek41",
    path: "/ds.basalt",
    name: "DeepSeek",
  });
  for (const maxRunning of [1, 2, 4]) {
    assert.doesNotThrow(() =>
      validateProfile({
        ...ds,
        maxRunning,
        engineOptions: { "cvec-decode-only": true },
      }),
    );
  }
  for (const maxRunning of [3, 5]) {
    assert.throws(
      () =>
        validateProfile({
          ...ds,
          maxRunning,
          engineOptions: { "cvec-decode-only": true },
        }),
      /cvec-decode-only on DeepSeek requires maxRunning 1, 2 or 4/,
    );
  }
});
