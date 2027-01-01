import { ContinuationPart, inspectSections } from "./pack.js";
import { validateCpuSet } from "./cpu-set.js";
import { turnEffortConfig } from "./qwen4-effort.js";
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
import { adaptedAlias } from "./projection.js";
import { existsSync } from "node:fs";
import { open, readdir, realpath, stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { basename, extname, isAbsolute, join, resolve } from "node:path";

export function canonicalArchitecture(arch) {
  return arch === "glm5next" ? "glm5-next" : arch;
}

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
  qwen35: { name: "Qwen3.8-27B", context: 262144, kv: ["fp16", "int8", "nvfp4"] },
  museglimmer: {
    name: "Muse-Glimmer-1.5-30B",
    context: 1048576,
    kv: ["int8", "nvfp4", "fp8", "fp16"],
  },
  mistral5: {
    name: "Mistral-5-Nano",
    context: 1048576,
    kv: ["fp8", "int8"],
  },
  "glm5-next": {
    name: "GLM-5.3-Flash",
    context: 1048576,
    kv: ["fp8", "fp8-idx4", "f32"],
  },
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
    const { sections, meta, info, packSize } = await inspectSections(
      path,
      file,
      header,
      size,
    );
    const architecture = canonicalArchitecture(
      meta.gguf_kv?.["general.architecture"] ?? meta.arch,
    );
    if (!Object.hasOwn(architectures, architecture))
      throw new Error("Unsupported Basalt architecture: " + architecture);
    return {
      path,
      size: packSize,
      ...info,
      ...(Array.isArray(meta.required_engine_features) &&
      meta.required_engine_features.length
        ? {
            requiredEngineFeatures: meta.required_engine_features.filter(
              (x) => typeof x === "string",
            ),
          }
        : {}),
      architecture,
      checkpointName: meta.gguf_kv?.["general.name"] || meta.name || "",
      layerCount: meta.gguf_kv?.[architecture + ".block_count"] ?? null,
      embeddingLength:
        meta.gguf_kv?.[architecture + ".embedding_length"] ?? null,
      name:
        meta.name ||
        meta.gguf_kv?.["general.name"] ||
        basename(path, ".basalt"),
      vision:
        sections.has("vision/mmproj") ||
        Boolean(meta.gguf_kv?.[architecture + ".vision.block_count"]),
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
          if (!(error instanceof ContinuationPart))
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

export function nvidia35(m) {
  return (
    m?.architecture === "qwen4exp" &&
    m.layerCount === 40 &&
    m.embeddingLength === 2048 &&
    (m.checkpointName === "NVIDIA-Qwen4-35B-A3B-NVFP4" ||
      (m.size === 34384266513 && m.sections?.includes("dflash2")))
  );
}
export function newProfile(model) {
  if (isQwen4(model)) {
    const base = qwenProfiles("/").find(
      (p) => p.model.weights === model.weights,
    );
    return validateProfile({ ...base, id: randomUUID(), model });
  }
  const arch = canonicalArchitecture(model.architecture);
  const deepseekVision = presetId(model) === deepseekVisionId;
  const museglimmer = arch === "museglimmer";
  const mistral5 = arch === "mistral5";
  return {
    id: randomUUID(),
    name: model.name,
    model: arch !== model.architecture ? { ...model, architecture: arch } : model,
    context: nvidia35(model)
      ? 1048576
      : architectures[arch].context,
    kv:
      arch === "deepseek41" || mistral5
        ? "fp8"
        : museglimmer
          ? "nvfp4"
          : "fp16",
    gpu: "0",
    vision:
      deepseekVision ||
      ((museglimmer || mistral5) && Boolean(model.vision)) ||
      (arch === "deepseek41" &&
        model.formatVersion === 3 &&
        model.vision),
    diskCacheMiB: 16384,
    diskCacheQueueMiB: defaultDiskCacheQueueMiB,
    ramCacheMiB: 0,
    vramReserveMiB: museglimmer || mistral5 ? 512 : 700,
    answerRoom: 0,
    residentBudgetGiB: presetRuntime({ model })["resident-budget-gib"] ?? 0,
    ramReserveMiB: 2048,
    specWindow: deepseekVision ? 6 : mistral5 ? 4 : 0,
    drafter: undefined,
    draftExperts: deepseekVision ? 32 : 0,
    maxRunning: 0,
    kvResident: 0,
    expertProfile: undefined,
  };
}

export function kvChoices(p) {
  const arch = canonicalArchitecture(p.model.architecture);
  const formats = nvidia35(p.model)
    ? ["int8", "nvfp4", "fp16"]
    : architectures[arch].kv;
  return arch === "qwen4exp" &&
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

const scriptFilterChoices = ["off", "auto", "ban-cjk", "ban-latin"];

export function validateEngineOptions(options = {}, architecture, context) {
  architecture = canonicalArchitecture(architecture);
  if (!options || Array.isArray(options) || typeof options !== "object")
    throw new Error("Invalid native engine options");
  const common = {
    spec: (value) =>
      Number.isInteger(value) &&
      value >= 0 &&
      value <= (architecture === "glm5-next" ? 2 : architecture === "mistral5" ? 32 : ["qwen35", "museglimmer"].includes(architecture) ? 16 : 8),
    "script-filter": (value) => scriptFilterChoices.includes(value),
  };
  const cpu = {
    "resident-budget-gib": (value) =>
      typeof value === "number" &&
      Number.isFinite(value) &&
      value > 0 &&
      value <= 1048576,
    "expert-profile": (value) =>
      typeof value === "string" &&
      value.length <= 4096 &&
      !value.includes("\0") &&
      isAbsolute(value),
    "pool-workers": (value) =>
      Number.isInteger(value) && value >= 1 && value <= 256,
  };
  const flash = {
    "cvec-decode-only": (value) => typeof value === "boolean",
    "ple-io": (value) => ["ram", "direct"].includes(value),
    "adapt-swaps": (value) =>
      Number.isInteger(value) && value >= 0 && value <= 96,
    "pool-affinity": (value) => ["auto", "all", "p-cores"].includes(value),
    "prefill-cpu-share": (value) =>
      typeof value === "number" &&
      Number.isFinite(value) &&
      value >= 0 &&
      value <= 1,
    prefill: (value) =>
      ["auto", "auto:8192", "auto:16384", "auto:32768"].includes(value) ||
      (Number.isInteger(value) && value >= 256 && value <= 32768),
    "kv-resident": (value) =>
      Number.isInteger(value) &&
      (value === 0 || value >= 20480) &&
      value <= context,
  };
  const deepseek = {
    "cvec-decode-only": (value) => typeof value === "boolean",
    "kv-pool": (value) => value === true,
    "deepseek-engram-gguf": (value) =>
      typeof value === "string" &&
      value.length <= 4096 &&
      !value.includes("\0") &&
      isAbsolute(value),
    "draft-experts": (value) => [0, 32, 64, 96, 128].includes(value),
  };
  const dense = {
    "kv-resident": (value) =>
      Number.isInteger(value) &&
      (value === 0 || value >= 1024) &&
      value <= context,
  };
  const museglimmer = {
    "kv-resident": (value) =>
      value === "auto" || value === "host" || value === 0,
    "kv-pool": (value) =>
      value === true ||
      value === "on" ||
      value === "full" ||
      (Number.isInteger(value) && value >= 1024),
  };
  const mistral5 = {
    "kv-resident": (value) =>
      value === "auto" || value === "host" || value === 0,
    "kv-pool": (value) => value === true || value === "on",
    "expert-cache": (value) =>
      Number.isInteger(value) && value >= 0 && value <= 512,
    "pool-affinity": (value) => ["auto", "all", "p-cores"].includes(value),
  };
  const glm5next = {
    "expert-cache": (value) =>
      Number.isInteger(value) && value >= 0 && value <= 512,
    "pool-affinity": (value) => ["auto", "all", "p-cores"].includes(value),
    "stall-seconds": (value) =>
      Number.isInteger(value) && value >= 0 && value <= 3600,
  };
  const rules =
    architecture === qwenArchitecture
      ? { "script-filter": common["script-filter"] }
      : {
          ...common,
          ...(["qwen35", "museglimmer"].includes(architecture) ? {} : cpu),
          ...(architecture === "qwen4exp"
            ? flash
            : architecture === "deepseek41"
              ? deepseek
              : architecture === "museglimmer"
                ? museglimmer
                : architecture === "mistral5"
                  ? mistral5
                  : architecture === "glm5-next"
                    ? glm5next
                    : dense),
        };
  for (const [name, value] of Object.entries(options))
    if (!Object.hasOwn(rules, name) || !rules[name](value))
      throw new Error("Unsupported native engine option: " + name);
  return options;
}

export function validateProfile(p, { allowOffline = false } = {}) {
  if (p.diskCacheQueueMiB === undefined)
    p = { ...p, diskCacheQueueMiB: defaultDiskCacheQueueMiB };
  if (p.ramReserveMiB === undefined) p = { ...p, ramReserveMiB: 2048 };
  if (p.specWindow === undefined) p = { ...p, specWindow: 0 };
  if (p.draftExperts === undefined) p = { ...p, draftExperts: 0 };
  if (p.maxRunning === undefined) p = { ...p, maxRunning: 0 };
  if (p.kvResident === undefined) p = { ...p, kvResident: 0 };
  const arch = canonicalArchitecture(p.model?.architecture);
  if (p.model && p.model.architecture !== arch)
    p = { ...p, model: { ...p.model, architecture: arch } };
  const cap = nvidia35(p.model)
    ? { name: "Qwen4 35B", context: 1048576 }
    : architectures[arch];
  if (!cap || typeof p.id !== "string" || !/^[a-zA-Z0-9-]{1,64}$/.test(p.id))
    throw new Error("Invalid saved model");
  if (typeof p.name !== "string" || !p.name.trim() || p.name.length > 160)
    throw new Error("Model name must contain 1–160 characters");
  validateCpuSet(p.cpuSet);
  if (
    p.defaultEffort !== undefined &&
    !["off", "low", "medium", "high", "xhigh", "max"].includes(p.defaultEffort)
  )
    throw new Error("Unsupported default reasoning effort");
  if (p.loraAdapter !== undefined && p.loraAdapter !== null) {
    if (
      typeof p.loraAdapter !== "object" ||
      Array.isArray(p.loraAdapter) ||
      typeof p.loraAdapter.file !== "string" ||
      !isAbsolute(p.loraAdapter.file) ||
      p.loraAdapter.file.includes("\0") ||
      p.loraAdapter.file.length > 4096
    )
      throw new Error("Invalid loraAdapter configuration");
    if (
      p.loraAdapter.scale !== undefined &&
      (typeof p.loraAdapter.scale !== "number" ||
        !Number.isFinite(p.loraAdapter.scale) ||
        p.loraAdapter.scale <= 0 ||
        p.loraAdapter.scale > 10)
    )
      throw new Error("Invalid loraAdapter scale");
    if (
      p.loraAdapter.mode !== undefined &&
      !["add", "project"].includes(p.loraAdapter.mode)
    )
      throw new Error("Invalid loraAdapter mode");
    if (!allowOffline && !existsSync(p.loraAdapter.file))
      throw new Error("loraAdapter file does not exist: " + p.loraAdapter.file);
    if (p.model.architecture === "qwen4exp") {
      if (p.kv === "k8v4")
        throw new Error("loraAdapter is not supported with k8v4 KV on qwen4exp");
      const kvRes = Number(
        p.kvResident || p.engineOptions?.["kv-resident"] || 0,
      );
      if (p.kv === "fp16" && kvRes > 0)
        throw new Error(
          "loraAdapter is not supported with streamed fp16 KV on qwen4exp; use int8 KV",
        );
    }
  }
  if (
    p.runtimeDir !== undefined &&
    (typeof p.runtimeDir !== "string" ||
      !isAbsolute(p.runtimeDir) ||
      p.runtimeDir.includes("\0") ||
      p.runtimeDir.length > 4096)
  )
    throw new Error("Invalid profile runtime folder");
  validateEngineOptions(p.engineOptions, p.model.architecture, p.context);
  if (p.model.formatVersion === 3 && p.engineOptions?.["deepseek-engram-gguf"])
    throw new Error("A native v3 pack must use its own Engram table");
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
  if (p.drafter !== undefined && p.model.architecture === "museglimmer")
    throw new Error("drafter is only supported on qwen4exp packs");
  if (p.draftExperts && p.model.architecture === "museglimmer")
    throw new Error("draftExperts is not supported on museglimmer packs");
  if (p.kvResident && p.model.architecture === "museglimmer")
    throw new Error("museglimmer kv-resident must be 0, 'auto', or 'host'");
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
      ["deepseek41", "glm5-next"].includes(p.model.architecture) ? 0 : 256,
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
  if (!allowOffline) {
    if (
      p.engineOptions?.["cvec-decode-only"] === true &&
      p.model.architecture === "qwen4exp" &&
      p.maxRunning > 1
    )
      throw new Error("cvec-decode-only on Qwen4 requires maxRunning <= 1");
    if (
      p.engineOptions?.["cvec-decode-only"] === true &&
      p.model.architecture === "deepseek41" &&
      p.maxRunning > 1 &&
      p.maxRunning !== 2 &&
      p.maxRunning !== 4
    )
      throw new Error(
        "cvec-decode-only on DeepSeek requires maxRunning 1, 2 or 4",
      );
  }
  return p;
}

export function serverConfig(p, port, cacheDir, projection = {}, memory = {}) {
  validateProfile(p);
  const adapter = projection.adapter;
  const projected = { ...projection, ...p.engineOptions, ...memory };
  delete projected.adapter;
  delete projected["cvec-decode-only"];
  delete projected["control-vector"];
  delete projected["control-vector-scaled"];
  delete projected["control-vector-layer-range"];
  delete projected["cvec-mode"];
  delete projected["cvec-dir"];
  // Resolve the saved override (0 = auto) or preset first, then apply the host cap.
  const requested =
    p.engineOptions?.["resident-budget-gib"] ??
    p.residentBudgetGiB ??
    projection["resident-budget-gib"];
  const cap = memory["resident-budget-gib"];
  if (requested || cap)
    projected["resident-budget-gib"] = Math.min(
      requested || Infinity,
      cap || Infinity,
    );
  else delete projected["resident-budget-gib"];
  delete projected["qwen-kv-gpu-percent"];
  // DeepSeek vision can explicitly disable DSpark. Flash Next's historical
  // zero instead inherits the checkpoint's MTP window.
  if (presetId(p.model) === deepseekVisionId) {
    if (p.specWindow === 0 && p.engineOptions?.spec === undefined)
      projected.spec = 0;
    if (p.draftExperts === 0) delete projected["draft-experts"];
  }
  const baseEntry = {
    ...projected,
    "script-filter": p.engineOptions?.["script-filter"] ?? "auto",
    ...turnEffortConfig(p.model),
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
    ...(p.maxRunning && canonicalArchitecture(p.model.architecture) !== "glm5-next"
      ? { "max-running": p.maxRunning }
      : {}),
    ...(p.kvResident ? { "kv-resident": p.kvResident } : {}),
    ...(p.expertProfile ? { "expert-profile": p.expertProfile } : {}),
    ...(p.specWindow && p.engineOptions?.spec === undefined
      ? { spec: p.specWindow }
      : {}),
    ...(p.drafter ? { drafter: p.drafter } : {}),
    ...(p.draftExperts ? { "draft-experts": p.draftExperts } : {}),
    "ram-reserve-mib": p.ramReserveMiB ?? 2048,
  };
  const profileAdapter = p.loraAdapter
    ? {
        file: p.loraAdapter.file,
        scale: p.loraAdapter.scale ?? 1.0,
        ...(p.loraAdapter.layers ? { layers: p.loraAdapter.layers } : {}),
        ...(p.loraAdapter.mode ? { mode: p.loraAdapter.mode } : {}),
      }
    : adapter;
  const models = [baseEntry];
  if (profileAdapter) {
    models.push({
      alias: adaptedAlias(p.id),
      base: p.id,
      "fit-max-tokens": true,
      "answer-room": p.answerRoom,
      adapter: profileAdapter,
    });
  }
  return {
    version: 2,
    models,
    server: { host: "127.0.0.1", port },
  };
}
