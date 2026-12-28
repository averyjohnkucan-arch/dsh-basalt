import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, rename, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { presetRuntime } from "./presets.js";

const flashNext = {
  kind: "lora",
  label: "OrcaRouter r1 LoRA",
  file: "qwen3.8-flash-next-orcarouter-r1.gguf",
  url: "https://huggingface.co/loraforge/qwen3.8-flash-next-orcarouter-r1/resolve/aaf4dc994fce1cd3774cb722c5ff75789a17f830/adapter.gguf",
  size: 317904704,
  strength: 1,
  sha256: "c2dcfe8e714b7e222b6f5c0405ee0c3124811d49119ac837e48a06b1101e01f7",
  requiredFeature: "lora-ple-value",
};
const nvidiaQwen4 = {
  kind: "lora",
  label: "Heretic v3 LoRA",
  file: "Qwen4-35B-A3B-Uncensored-Heretic-v3-LoRA.gguf",
  url: "https://huggingface.co/OS-Software/Qwen4-35B-A3B-Uncensored-Heretic-v3-GGUF/resolve/a31d2884817f3a887bf3df014d9ac4106a287b18/lora/Qwen4-35B-A3B-Uncensored-Heretic-v3-LoRA.gguf",
  size: 199645536,
  strength: 1,
  sha256: "35a5ae686ce240d640224303de36ca54d1343358c65aa39574553d4e518a1c7c",
  requiredFeature: "lora-rank-512",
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

// Native output-projection rank-2 LoRA converted from OpenUncensored DeepSeek-V4.1-Flash-1214 edit.safetensors.
const deepSeek1214 = {
  kind: "lora",
  label: "OpenUncensored LoRA",
  file: "deepseek-1214-openuncensored-lora.gguf",
  sha256: "ec1044253dae2f1b2c514670ecdfe9033b17b8c512f077b03c6b36580d6f424f",
  strength: 1,
  nativeEffortMenu: true,
};

const hashCache = new Map();

async function fileSha256(path) {
  const info = await stat(path, { bigint: true });
  const key = [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(
    ":",
  );
  const cached = hashCache.get(path);
  if (cached && cached.key === key) return cached.hash;
  const hash = await new Promise((resolve, reject) => {
    const digest = createHash("sha256");
    createReadStream(path)
      .on("data", (chunk) => digest.update(chunk))
      .on("end", () => resolve(digest.digest("hex")))
      .on("error", reject);
  });
  hashCache.set(path, { key, hash });
  return hash;
}

export function defaultAdapterDir() {
  return join(homedir(), ".dsh", "dsh-basalt", "adapters");
}

export async function ensureAdapterFile(
  asset,
  adapterDir = defaultAdapterDir(),
  { signal, fetcher = fetch } = {},
) {
  if (!asset.url) {
    const path = fileURLToPath(
      new URL("../assets/" + asset.file, import.meta.url),
    );
    if ((await fileSha256(path)) !== asset.sha256)
      throw new Error("Basalt adapter checksum mismatch for " + asset.file);
    return path;
  }
  if (!asset.url.startsWith("https://"))
    throw new Error("Refusing non-HTTPS adapter URL for " + asset.file);
  const target = join(adapterDir, asset.file);
  try {
    const info = await stat(target);
    if (
      info.isFile() &&
      (!asset.size || info.size === asset.size) &&
      (await fileSha256(target)) === asset.sha256
    )
      return target;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  await mkdir(adapterDir, { recursive: true, mode: 0o700 });
  const temporary = join(adapterDir, "." + randomUUID() + ".partial");
  const out = await open(temporary, "wx", 0o600);
  try {
    const response = await fetcher(asset.url, { signal });
    if (!response.ok || !response.body)
      throw new Error(
        "Adapter download failed for " + asset.file + ": " + response.status,
      );
    const hash = createHash("sha256");
    let written = 0;
    for await (const chunk of response.body) {
      signal?.throwIfAborted();
      written += chunk.length;
      if (asset.size && written > asset.size)
        throw new Error(
          "Downloaded adapter exceeds expected size for " + asset.file,
        );
      hash.update(chunk);
      let offset = 0;
      while (offset < chunk.length)
        offset += (await out.write(chunk, offset, chunk.length - offset))
          .bytesWritten;
    }
    if (
      (asset.size && written !== asset.size) ||
      hash.digest("hex") !== asset.sha256
    )
      throw new Error(
        "Downloaded adapter size or SHA-256 mismatch for " + asset.file,
      );
    await out.sync();
    await out.close();
    await rename(temporary, target);
    hashCache.delete(target);
    return target;
  } finally {
    await out.close().catch(() => {});
    await rm(temporary, { force: true });
  }
}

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

export function adaptedAlias(id) {
  return id + ":adapted";
}

export function steeredAlias(id) {
  return adaptedAlias(id);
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

export async function projectionConfig(
  model,
  profile,
  { adapterDir, signal, fetcher } = {},
) {
  const asset = projectionFor(model);
  if (!asset) return {};
  const path = await ensureAdapterFile(asset, adapterDir, { signal, fetcher });
  if (asset.kind === "lora") {
    return {
      adapter: {
        file: path,
        scale: asset.strength ?? 1.0,
        ...(asset.layers ? { layers: asset.layers } : {}),
      },
    };
  }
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
