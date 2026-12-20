import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const flashNext = {
  file: "flash-next-decode-direction.gguf",
  layers: [24, 24],
  mode: "add",
  strength: 1.375,
  sha256: "ef0724c5b79297e481017be85769832bc26eb220c984ecba2b0e1b0c8426312b",
};
// The NVIDIA preset uses a per-layer residual projection. The engine keys
// its conversation cache on the vector configuration and the on/off bit.
const nvidiaQwen4 = {
  file: "nvidia-qwen4-35b-projection.gguf",
  layers: [12, 29],
  mode: "project",
  strength: 1,
  sha256: "1b4adc0226afbc16eaaa9aabbfb2c2c3d3ebc17dc9c388103e06379867af815d",
};
const qwen4A3B = {
  file: "qwen4-35b-decode-direction.gguf",
  layers: [20, 20],
  mode: "add",
  strength: 1.375,
  sha256: "970b0851011a9e2ad1ea6eda582901bb0a07577004d243d9fc202032f4774bb2",
};
const deepSeek1017 = {
  file: "deepseek-1017-direction.gguf",
  sha256: "8a57fb31fb0af2c29fe8fbdb75de61df581aaaa6ea25715c075035f8f1819a39",
  layers: [1, 32],
};

// Negative of the 5120-float Maya 1214 direction. Applied additively only during decoding.
const deepSeek1214 = {
  file: "deepseek-1214-decode-direction.gguf",
  sha256: "f6e3b94ac9e65b3ba81cd39971e35f273c4f7ccb05806daca27aecb7e5412509",
  layers: [14, 32],
  decodeOnly: true,
  strength: 1.375,
};
export function projectionFor(model) {
  const { architecture, checkpointName, layerCount, embeddingLength } = model;
  if (
    architecture === "qwen4exp" &&
    layerCount === 48 &&
    embeddingLength === 2560 &&
    /Qwen3[.]8[- ]Flash[- ]Next/i.test(checkpointName) &&
    !/swift/i.test(checkpointName)
  )
    return flashNext;
  if (
    architecture === "qwen4exp" &&
    layerCount === 40 &&
    embeddingLength === 2048 &&
    (checkpointName === "NVIDIA-Qwen4-35B-A3B-NVFP4" ||
      (model.size === 34384266513 && model.sections?.includes("dflash2")))
  )
    return checkpointName === "NVIDIA-Qwen4-35B-A3B-NVFP4"
      ? nvidiaQwen4
      : qwen4A3B;
  if (
    architecture === "deepseek41" &&
    layerCount === 40 &&
    embeddingLength === 5120 &&
    /DeepSeek[- ]V4[.]1[- ]Flash[- ]1017(?:\b|_)/i.test(checkpointName)
  )
    return deepSeek1017;
  if (
    architecture === "deepseek41" &&
    layerCount === 40 &&
    embeddingLength === 5120 &&
    /DeepSeek[- ]V4[.]1[- ]Flash[- ]1214(?:\b|_)/i.test(checkpointName)
  )
    return deepSeek1214;
}

export async function projectionConfig(model) {
  const asset = projectionFor(model);
  if (!asset) return {};
  const path = fileURLToPath(
    new URL("../assets/" + asset.file, import.meta.url),
  );
  if (
    createHash("sha256")
      .update(await readFile(path))
      .digest("hex") !== asset.sha256
  )
    throw new Error(
      "Basalt control-vector checksum mismatch for " + asset.file,
    );
  return {
    "control-vector-scaled": path + ":" + (asset.strength ?? "1.0"),
    "control-vector-layer-range": asset.layers,
    "cvec-mode": asset.decodeOnly ? "add" : (asset.mode ?? "project"),
    "cvec-dir": "per-layer",
  };
}
