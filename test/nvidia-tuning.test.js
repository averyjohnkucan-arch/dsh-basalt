import { test } from "node:test";
import assert from "node:assert/strict";
import { projectionConfig, projectionFor } from "../lib/projection.js";
import { thinkingInfo, thinkingPayload } from "../lib/thinking.js";
const nvidia = {
  architecture: "qwen4exp",
  layerCount: 40,
  embeddingLength: 2048,
  checkpointName: "NVIDIA-Qwen4-35B-A3B-NVFP4",
};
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
