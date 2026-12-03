import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const flashNext = {
  file: "flash-next-direction.gguf",
  sha256: "ef0724c5b79297e481017be85769832bc26eb220c984ecba2b0e1b0c8426312b",
  layers: [4, 44],
};
const deepSeek1017 = {
  file: "deepseek-1017-direction.gguf",
  sha256: "8a57fb31fb0af2c29fe8fbdb75de61df581aaaa6ea25715c075035f8f1819a39",
  layers: [1, 32],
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
    architecture === "deepseek41" &&
    layerCount === 40 &&
    embeddingLength === 5120 &&
    /DeepSeek[- ]V4[.]1[- ]Flash[- ]1017(?:\b|_)/i.test(checkpointName)
  )
    return deepSeek1017;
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
    "control-vector-scaled": path + ":1.0",
    "control-vector-layer-range": asset.layers,
    "cvec-mode": "project",
    "cvec-dir": "per-layer",
  };
}
