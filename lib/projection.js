import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { presetRuntime } from "./presets.js";

const flashNext = {
  file: "flash-next-decode-direction.gguf",
  layers: [4, 44],
  mode: "project",
  strength: 1,
  sha256: "ef0724c5b79297e481017be85769832bc26eb220c984ecba2b0e1b0c8426312b",
};
// The NVIDIA preset uses a per-layer residual projection (lilcheaty layers 12-29 at scale 1.0).
// Profiles with cvec-decode-only: true keep neutral prefill; others use mode-keyed caches.
const nvidiaQwen4 = {
  file: "qwen4-35b-lilcheaty-projection.gguf",
  layers: [12, 29],
  mode: "project",
  strength: 1,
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
// Applied during both prompt reading and generation (layers 4-36 at scale 1.0) with mode-keyed caches.
// Profiles with cvec-decode-only: true keep neutral prefill instead.
const deepSeek1214 = {
  file: "deepseek-1214-openuncensored-projection.gguf",
  sha256: "9ff825bcf8bc03ed7010808be9b1224078ebf81edafefc27d40465fbaf77692a",
  layers: [4, 36],
  mode: "project",
  strength: 1,
  nativeEffortMenu: true,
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

export function steeredAlias(id) {
  return id + ":steered";
}

export function supportsAdapter(profile) {
  const model = profile?.model ?? profile;
  if (!projectionFor(model)) return false;
  // Upstream qwen4exp refuses --adapter when KV has no batch kernels (k8v4, or streamed fp16).
  if (model.architecture === "qwen4exp") {
    if (profile?.kv === "k8v4") return false;
    const kvResident = Number(
      profile?.kvResident ||
        profile?.engineOptions?.["kv-resident"] ||
        (profile?.model ? presetRuntime(profile)["kv-resident"] : 0) ||
        0,
    );
    if (profile?.kv === "fp16" && kvResident > 0) return false;
  }
  return true;
}

export async function projectionConfig(model, profile) {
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
  const decodeOnly = Boolean(
    asset.decodeOnly || profile?.engineOptions?.["cvec-decode-only"],
  );
  return {
    adapter: {
      file: path,
      scale: asset.strength ?? 1.0,
      layers: asset.layers,
      mode: asset.mode ?? (decodeOnly ? "add" : "project"),
      ...(decodeOnly ? { "decode-only": true } : {}),
    },
  };
}
