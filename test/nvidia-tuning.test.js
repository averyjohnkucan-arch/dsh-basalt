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
test("NVIDIA effort belongs to the next reply, outside both KV checkpoints", () => {
  const model = { ...nvidia, path: "/model.basalt", name: "NVIDIA" };
  const profile = newProfile(model);
  for (const kv of ["nvfp4", "int8"]) {
    const config = serverConfig({ ...profile, kv }, 3181, "/cache");
    assert.equal(config.models[0]["tail-role-token"], 8678);
  }
  const messages = [
    { role: "system", content: "Initial instructions" },
    { role: "user", content: "Question" },
    { role: "assistant", content: "", tool_calls: [{ id: "c1" }] },
    { role: "tool", tool_call_id: "c1", content: "Result" },
  ];
  const original = structuredClone(messages);
  for (const [effort, level] of Object.entries({
    off: "off",
    low: "low",
    medium: "high",
    high: "xhigh",
    uncensored: "high",
    "uncensored-high": "xhigh",
  })) {
    const options = thinkingPayload(profile, effort);
    const body = withTurnEffort(model, {
      messages,
      ...options,
      chat_template_kwargs: {
        preserve_thinking: true,
        ...options.chat_template_kwargs,
      },
    });
    assert.deepEqual(body.messages.slice(0, -1), original);
    assert.deepEqual(body.messages.at(-1), {
      role: "system",
      content: "Reasoning effort is set to " + level + ".",
    });
    assert.equal(body.chat_template_kwargs.dsh_neutral, true);
    assert.equal(body.chat_template_kwargs.preserve_thinking, true);
    assert.equal(body.enable_thinking, effort !== "off");
    if (effort === "off")
      assert.equal(body.chat_template_kwargs.enable_thinking, false);
    assert.equal(
      body.experimental_speed_projection,
      effort === "uncensored" || effort === "uncensored-high",
    );
  }
  assert.deepEqual(messages, original);
});

test("only the constant effort gets a new system role and other checkpoints are unchanged", () => {
  const body = {
    messages: ["system", "user", "system", "developer"].map((role) => ({
      role,
      content: "data",
    })),
    reasoning_effort: "low",
  };
  const result = withTurnEffort(nvidia, body);
  assert.deepEqual(
    result.messages.map((m) => m.role),
    ["system", "user", "user", "user", "system"],
  );
  assert.throws(
    () => withTurnEffort(nvidia, { ...body, reasoning_effort: "injected" }),
    /Unsupported/,
  );
  const old = {
    ...nvidia,
    checkpointName: "Qwen4-35B-A3B",
    size: 34384266513,
    sections: ["dflash2"],
    name: "Older",
    path: "/older.basalt",
  };
  assert.equal(withTurnEffort(old, body), body);
  assert.equal(
    serverConfig(newProfile(old), 3181, "/cache").models[0]["tail-role-token"],
    undefined,
  );
  assert.equal(withTurnEffort({ architecture: "deepseek41" }, body), body);

  // Leading contiguous system turns (e.g. arrangePrefix snapshots) stay system;
  // late system/developer turns and any non-initial developer turn become user.
  const leadingSystem = withTurnEffort(nvidia, {
    messages: [
      { role: "system", content: "base" },
      { role: "system", content: "snapshot" },
      { role: "user", content: "Current time: 2026-12-19T23:00:00Z" },
      { role: "user", content: "Hello" },
      { role: "system", content: "late-sys" },
      { role: "developer", content: "late-dev" },
    ],
    reasoning_effort: "high",
  });
  assert.deepEqual(
    leadingSystem.messages.map((m) => m.role),
    ["system", "system", "user", "user", "user", "user", "system"],
  );
  const leadingDev = withTurnEffort(nvidia, {
    messages: [
      { role: "system", content: "base" },
      { role: "developer", content: "dev" },
      { role: "user", content: "Hello" },
    ],
    reasoning_effort: "high",
  });
  assert.deepEqual(
    leadingDev.messages.map((m) => m.role),
    ["system", "user", "user", "system"],
  );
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
test("NVIDIA vector is a checked per-layer projection in both phases", async () => {
  const conf = await projectionConfig(nvidia);
  assert.equal(conf["cvec-mode"], "project");
  assert.equal(conf["cvec-dir"], "per-layer");
  assert.deepEqual(conf["control-vector-layer-range"], [8, 34]);
  assert.match(
    conf["control-vector-scaled"],
    /qwen4-35b-lilcheaty-projection\.gguf:1\.5$/,
  );
  const p = { model: nvidia };
  assert.match(
    thinkingInfo(p).efforts.find((x) => x.id === "uncensored").description,
    /cached/,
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
    assert.equal(
      body.experimental_speed_projection,
      mode === "uncensored" || mode === "uncensored-high",
    );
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
