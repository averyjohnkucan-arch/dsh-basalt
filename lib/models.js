import {
  conversationCacheOptions,
  defaultDiskCacheQueueMiB,
} from "./conversation-cache.js";
import {
  qwenTargetKv,
  requireQwenKv,
  isQwen4,
  qwenArchitecture,
  qwenFile,
  qwenProfiles,
} from "./qwen4.js";
import { deepseekVisionId, presetId, presetRuntime } from "./presets.js";
import { existsSync } from "node:fs";
import { open, readdir, realpath, stat } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { basename, extname, join, resolve } from "node:path";

export const architectures = {
  [qwenArchitecture]: {
    name: "Qwen4-35B-A3B",
    context: 1048576,
    kv: ["int8", "nvfp4", "fp16"],
  },
  qwen4exp: {
    name: "Qwen3.8-Flash-Next",
    context: 262144,
    kv: ["fp16", "int8", "k8v4"],
  },
  deepseek41: {
    name: "DeepSeek-V4.1-Flash",
    context: 1048576,
    kv: ["fp8", "fp16"],
  },
  qwen35: { name: "Qwen3.8-27B", context: 262144, kv: ["fp16", "int8"] },
};

/** Inspect only the header and metadata; importing a pack never loads weights or starts CUDA. */
export async function inspectModel(path) {
  path = await realpath(path);
  const file = await open(path, "r");
  try {
    const size = (await file.stat()).size;
    const qwen = qwenFile(path, size);
    if (qwen) {
      const magic = Buffer.alloc(8);
      await file.read(magic, 0, 8, 0);
      const expected = qwen.weights === "q8" ? "GGUF" : "BASALTMF";
      if (magic.toString("ascii", 0, expected.length) !== expected)
        throw Error("Invalid Qwen4 checkpoint header");
      return qwen;
    }
    const header = Buffer.alloc(65536);
    if (
      (await file.read(header, 0, header.length, 0)).bytesRead !==
        header.length ||
      header.subarray(0, 8).toString() !== "BASALTMF"
    )
      throw new Error("Invalid Basalt file header");
    // The native server reserves .gguf for the raw checkpoint loader.
    if (path.endsWith(".gguf"))
      throw new Error(
        "This is a Basalt pack. Rename it with a .basalt extension before importing.",
      );
    if (header.readUInt32LE(8) !== 2)
      throw new Error(
        "Basalt requires model format v2; convert older packs with the upstream migration tool",
      );
    if (header.readBigUInt64LE(16) !== BigInt(size))
      throw new Error("Truncated Basalt model file");
    const count = header.readUInt32LE(12);
    if (!count || count > 511) throw new Error("Invalid Basalt section count");
    const sections = new Map();
    for (let i = 0; i < count; i++) {
      const at = 64 + i * 128;
      const name = header
        .subarray(at, at + 64)
        .toString()
        .replace(/\0.*$/s, "");
      const offset = header.readBigUInt64LE(at + 64),
        bytes = header.readBigUInt64LE(at + 72);
      if (
        !name ||
        sections.has(name) ||
        offset < 65536n ||
        offset % 2097152n ||
        offset + bytes > BigInt(size)
      )
        throw new Error("Invalid Basalt section table");
      sections.set(name, {
        offset: Number(offset),
        bytes: Number(bytes),
        hash: header.subarray(at + 80, at + 112),
      });
    }
    const sorted = [...sections.values()].sort((a, b) => a.offset - b.offset);
    for (let i = 1; i < sorted.length; i++)
      if (sorted[i].offset < sorted[i - 1].offset + sorted[i - 1].bytes)
        throw new Error("Overlapping Basalt sections");
    const entry = sections.get("meta");
    if (!entry || entry.bytes > 64 * 1024 * 1024)
      throw new Error("Missing or oversized Basalt metadata");
    const bytes = Buffer.alloc(entry.bytes);
    if (
      (await file.read(bytes, 0, bytes.length, entry.offset)).bytesRead !==
      bytes.length
    )
      throw new Error("Truncated metadata");
    if (!createHash("sha256").update(bytes).digest().equals(entry.hash))
      throw new Error("Basalt metadata checksum mismatch");
    const meta = JSON.parse(bytes.toString("utf8"));
    const architecture = meta.gguf_kv?.["general.architecture"];
    if (!Object.hasOwn(architectures, architecture))
      throw new Error("Unsupported Basalt architecture: " + architecture);
    return {
      path,
      size,
      architecture,
      checkpointName: meta.gguf_kv?.["general.name"] || meta.name || "",
      layerCount: meta.gguf_kv?.[architecture + ".block_count"] ?? null,
      embeddingLength:
        meta.gguf_kv?.[architecture + ".embedding_length"] ?? null,
      name:
        meta.name ||
        meta.gguf_kv?.["general.name"] ||
        basename(path, ".basalt"),
      vision: sections.has("vision/mmproj"),
      sections: [...sections.keys()],
    };
  } finally {
    await file.close();
  }
}

export async function scanModels(root, { limit = 5000, signal } = {}) {
  const models = [],
    errors = [],
    seen = new Set();
  let visited = 0;
  async function walk(path, depth) {
    signal?.throwIfAborted();
    if (depth > 32 || ++visited > limit)
      throw new Error("Model scan limit reached; select a narrower folder");
    const canonical = await realpath(path);
    if (seen.has(canonical)) return;
    seen.add(canonical);
    const info = await stat(canonical);
    if (!info.isDirectory()) {
      if (
        extname(canonical).toLowerCase() === ".basalt" ||
        qwenFile(canonical, info.size)
      ) {
        try {
          models.push(await inspectModel(canonical));
        } catch (error) {
          errors.push({ path: canonical, error: error.message });
        }
      }
      return;
    }
    for (const entry of await readdir(canonical, { withFileTypes: true })) {
      if (
        entry.name.startsWith(".") ||
        (!entry.isDirectory() && !entry.isFile())
      )
        continue;
      await walk(join(canonical, entry.name), depth + 1);
    }
  }
  await walk(resolve(root), 0);
  return { models, errors };
}

export function newProfile(model) {
  if (isQwen4(model)) {
    const base = qwenProfiles("/").find(
      (p) => p.model.weights === model.weights,
    );
    return validateProfile({ ...base, id: randomUUID(), model });
  }
  const deepseekVision = presetId(model) === deepseekVisionId;
  return {
    id: randomUUID(),
    name: model.name,
    model,
    context: architectures[model.architecture].context,
    kv: model.architecture === "deepseek41" ? "fp8" : "fp16",
    gpu: "0",
    vision: deepseekVision,
    diskCacheMiB: 16384,
    diskCacheQueueMiB: defaultDiskCacheQueueMiB,
    ramCacheMiB: 0,
    vramReserveMiB: 700,
    answerRoom: 0,
    residentBudgetGiB: presetRuntime({ model })["resident-budget-gib"] ?? 0,
    ramReserveMiB: 2048,
    specWindow: deepseekVision ? 6 : 0,
    drafter: undefined,
    draftExperts: deepseekVision ? 32 : 0,
    maxRunning: 0,
    kvResident: 0,
    expertProfile: undefined,
  };
}

export function kvChoices(p) {
  const formats = architectures[p.model.architecture].kv;
  return p.model.architecture === "qwen4exp" &&
    (p.kvResident || presetRuntime(p)["kv-resident"])
    ? formats.filter((kv) => kv !== "k8v4")
    : formats;
}

export function needsMetadata(model) {
  return (
    !isQwen4(model) &&
    (model.checkpointName === undefined ||
      model.layerCount === undefined ||
      model.embeddingLength === undefined)
  );
}

export function normalizeFlashProfile(profile, legacyBudget) {
  if (profile.model.architecture !== "qwen4exp") return false;
  let changed = false;
  // Old saves used 0 when an inherited budget was missing. For an offline
  // pack, leave it unset so the matching preset can supply it on first use.
  if (legacyBudget && profile.residentBudgetGiB === 0) {
    const inherited = presetRuntime(profile)["resident-budget-gib"];
    if (inherited || needsMetadata(profile.model)) {
      profile.residentBudgetGiB = inherited;
      changed = true;
    }
  }
  if (
    ["q4_0", "k8v4"].includes(profile.kv) &&
    !kvChoices(profile).includes(profile.kv)
  ) {
    profile.kv = "int8";
    changed = true;
  }
  return changed;
}

// The provider does not select a peer, split or pool topology for the user.
// Preserve old device lists on startup so they can be edited before setup.
export function requireSingleGpu(gpu) {
  if (typeof gpu !== "string" || !/^\d+$/.test(gpu))
    throw Error(
      "Choose one GPU by device number, for example 0, and save the profile.",
    );
}

export function validateProfile(p, { allowOffline = false } = {}) {
  if (p.diskCacheQueueMiB === undefined)
    p = { ...p, diskCacheQueueMiB: defaultDiskCacheQueueMiB };
  if (p.ramReserveMiB === undefined) p = { ...p, ramReserveMiB: 2048 };
  if (p.specWindow === undefined) p = { ...p, specWindow: 0 };
  if (p.draftExperts === undefined) p = { ...p, draftExperts: 0 };
  if (p.maxRunning === undefined) p = { ...p, maxRunning: 0 };
  if (p.kvResident === undefined) p = { ...p, kvResident: 0 };
  const cap = architectures[p.model?.architecture];
  if (!cap || typeof p.id !== "string" || !/^[a-zA-Z0-9-]{1,64}$/.test(p.id))
    throw new Error("Invalid saved model");
  if (typeof p.name !== "string" || !p.name.trim() || p.name.length > 160)
    throw new Error("Model name must contain 1–160 characters");
  if (typeof p.model.path !== "string") throw new Error("Missing model path");
  if (
    !Number.isInteger(p.context) ||
    p.context < 1024 ||
    p.context > cap.context
  )
    throw new Error("Context must be 1024–" + cap.context);
  if (isQwen4(p.model) && ![50, 80, 100].includes(p.gpuKvPercent ?? 50))
    throw Error("GPU KV residency must be 50%, 80% or 100%");
  if (
    isQwen4(p.model) &&
    !["auto", "off", "mtp3", "mtp8", "dflash2"].includes(p.draftMode ?? "auto")
  )
    throw Error("Unknown Qwen4 draft mode");
  // Keep an old profile editable without silently changing its cache precision.
  const legacyFp8 =
    allowOffline &&
    isQwen4(p.model) &&
    p.kv === "fp8" &&
    p.model.weights === "nvfp4";
  if (isQwen4(p.model) && !legacyFp8) requireQwenKv(p.kv);
  if (isQwen4(p.model)) p = { ...p, kv: qwenTargetKv(p) };
  if (!legacyFp8 && !kvChoices(p).includes(p.kv))
    throw new Error("Unsupported KV format for " + cap.name);
  const savedDeviceList =
    allowOffline &&
    ["deepseek41", "qwen4exp"].includes(p.model.architecture) &&
    typeof p.gpu === "string" &&
    /^\d+(?:,\d+)+$/.test(p.gpu) &&
    new Set(p.gpu.split(",")).size === p.gpu.split(",").length;
  if (!savedDeviceList) requireSingleGpu(p.gpu);
  if (typeof p.vision !== "boolean" || (p.vision && !p.model.vision))
    throw new Error("This pack has no vision projector");
  if (
    p.draftExperts &&
    (p.draftExperts < 32 || p.draftExperts > 128 || p.draftExperts % 32 !== 0)
  )
    throw new Error("draftExperts must be 0 or 32, 64, 96 or 128");
  if (p.drafter !== undefined && !["dflash2", "mtp"].includes(p.drafter))
    throw new Error("drafter must be dflash2 or mtp");
  if (
    p.expertProfile &&
    (typeof p.expertProfile !== "string" ||
      (!allowOffline && !existsSync(p.expertProfile)))
  )
    throw new Error("expertProfile does not exist: " + p.expertProfile);
  for (const [key, min, max] of [
    ...(p.residentBudgetGiB === undefined
      ? []
      : [["residentBudgetGiB", 0, 1024]]),
    ["diskCacheMiB", 0, 1048576],
    ["diskCacheQueueMiB", 0, 1048576],
    ["ramCacheMiB", 0, 1048576],
    [
      "vramReserveMiB",
      p.model.architecture === "deepseek41" ? 0 : 256,
      1048576,
    ],
    ["answerRoom", 0, 1048576],
    ["ramReserveMiB", 512, 65536],
    ["specWindow", 0, 64],
    ["draftExperts", 0, 128],
    ["maxRunning", 0, 64],
    ["kvResident", 0, 1048576],
  ])
    if (!Number.isInteger(p[key]) || p[key] < min || p[key] > max)
      throw new Error("Invalid " + key);
  return p;
}

export function serverConfig(p, port, cacheDir, projection = {}, memory = {}) {
  validateProfile(p);
  const projected = { ...projection, ...memory };
  // Resolve the saved override (0 = auto) or preset first, then apply the host cap.
  const requested = p.residentBudgetGiB ?? projection["resident-budget-gib"];
  const cap = memory["resident-budget-gib"];
  if (requested || cap)
    projected["resident-budget-gib"] = Math.min(
      requested || Infinity,
      cap || Infinity,
    );
  else delete projected["resident-budget-gib"];
  delete projected["qwen-kv-gpu-percent"];
  // Zero is an explicit choice to disable preset speculation or return to
  // automatic draft placement. Never resurrect these via manifest defaults.
  if (Object.hasOwn(projected, "spec"))
    projected.spec = p.specWindow ?? projected.spec;
  if (p.draftExperts === 0) delete projected["draft-experts"];
  return {
    version: 2,
    models: [
      {
        ...projected,
        model: p.model.path,
        alias: p.id,
        gpu: p.gpu,
        kv: p.kv,
        "max-context": p.context,
        vision: p.vision ? "dynamic" : "off",
        "fit-max-tokens": true,
        "answer-room": p.answerRoom,
        ...conversationCacheOptions(p),
        "conversation-cache-dir": cacheDir,
        ...(p.vramReserveMiB ? { "vram-reserve-mib": p.vramReserveMiB } : {}),
        ...(p.maxRunning ? { "max-running": p.maxRunning } : {}),
        ...(p.kvResident ? { "kv-resident": p.kvResident } : {}),
        ...(p.expertProfile ? { "expert-profile": p.expertProfile } : {}),
        ...(p.specWindow ? { spec: p.specWindow } : {}),
        ...(p.drafter ? { drafter: p.drafter } : {}),
        ...(p.draftExperts ? { "draft-experts": p.draftExperts } : {}),
        "ram-reserve-mib": p.ramReserveMiB ?? 2048,
      },
    ],
    server: { host: "127.0.0.1", port },
  };
}
