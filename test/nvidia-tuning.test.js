import { test } from "node:test";
import assert from "node:assert/strict";
import { projectionConfig, projectionFor } from "../lib/projection.js";
import { thinkingInfo, thinkingPayload } from "../lib/thinking.js";
import { newProfile, serverConfig } from "../lib/models.js";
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
    assert.equal(body.experimental_speed_projection, effort === "uncensored");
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
});
test("NVIDIA vector is a checked per-layer projection in both phases", async () => {
  const conf = await projectionConfig(nvidia);
  assert.equal(conf["cvec-mode"], "project");
  assert.equal(conf["cvec-dir"], "per-layer");
  assert.deepEqual(conf["control-vector-layer-range"], [12, 29]);
  assert.match(
    conf["control-vector-scaled"],
    /nvidia-qwen4-35b-projection\.gguf:1$/,
  );
  const p = { model: nvidia };
  assert.match(
    thinkingInfo(p).efforts.find((x) => x.id === "uncensored").description,
    /cached/,
  );
  for (const mode of [
    "medium",
    "uncensored",
    "high",
    "off",
    "low",
    "uncensored",
    "medium",
  ]) {
    const body = thinkingPayload(p, mode);
    assert.equal(body.experimental_speed_projection, mode === "uncensored");
    if (mode === "uncensored") assert.equal(body.reasoning_effort, "medium");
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
