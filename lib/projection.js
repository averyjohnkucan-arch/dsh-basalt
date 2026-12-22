import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const flashNext = {
  file: "flash-next-decode-direction.gguf",
  layers: [4, 44],
  mode: "project",
  strength: 1,
  sha256: "ef0724c5b79297e481017be85769832bc26eb220c984ecba2b0e1b0c8426312b",
};
// The NVIDIA preset uses a per-layer residual projection (lilcheaty layers 8-34).
// Profiles with cvec-decode-only: true keep neutral prefill; others use mode-keyed caches.
const nvidiaQwen4 = {
  file: "qwen4-35b-lilcheaty-projection.gguf",
  layers: [8, 34],
  mode: "project",
  strength: 1.5,
  sha256: "c457b10f1e9996c04fde29cdb7aef5f7d63ab0920785f89b6958f5bb8c0704de",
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

// Primary per-layer refusal projection basis extracted from OpenUncensored DeepSeek-V4.1-Flash-1214.
// Applied via decode-only projection (cvec-decode-only: true) so prefill stays 100% neutral.
const deepSeek1214 = {
  file: "deepseek-1214-openuncensored-projection.gguf",
  sha256: "9ff825bcf8bc03ed7010808be9b1224078ebf81edafefc27d40465fbaf77692a",
  layers: [4, 36],
  mode: "project",
  decodeOnly: true,
  strength: 1.25,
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
    "cvec-mode": asset.mode ?? (asset.decodeOnly ? "add" : "project"),
    "cvec-dir": "per-layer",
    ...(asset.decodeOnly ? { "cvec-decode-only": true } : {}),
  };
}
