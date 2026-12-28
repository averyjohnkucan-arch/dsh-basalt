import {
  conversationCacheOptions,
  defaultDiskCacheQueueMiB,
} from "./conversation-cache.js";
import { lstat, mkdir, realpath, symlink, unlink } from "node:fs/promises";
import { existsSync, lstatSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { Runtime } from "../qwen4/lib/runtime.js";
import {
  basaltProfileAtResidency,
  checkpointKv,
  defaultNvfp4Kv,
  nvfp4Preset,
  manifest,
  presets,
  nativeContext,
} from "../qwen4/lib/config.js";
export { checkpointKv };
import { cpuLaunch, tunedCpuSet } from "./cpu-set.js";

export const qwenArchitecture = "qwen4-35b-a3b";
const weights = manifest.files.filter((f) => f.kind === "weight");
const variants = {
  q8: {
    id: "qwen4-35b-a3b-q8-k-xl",
    title: "UD-Q8_K_XL",
    directory: "unsloth",
    file: weights[0],
    size: weights.reduce((sum, f) => sum + f.bytes, 0),
    preset: "basaltQ8",
  },
  nvfp4: {
    id: "qwen4-35b-a3b-nvfp4",
    title: "NVFP4",
    directory: manifest.basaltNvfp4.localDirectory,
    file: manifest.basaltNvfp4,
    size: manifest.basaltNvfp4.bytes,
    preset: "nvfp4",
  },
};

export function isQwen4(model) {
  return (
    model?.architecture === qwenArchitecture &&
    Object.hasOwn(variants, model.weights)
  );
}

export function requireQwenKv(kv) {
  if (kv === "fp8")
    throw Error(
      "Qwen4 FP8 cache is unavailable in this engine. Choose INT8, NVFP4 or FP16 in the profile and save it.",
    );
}

export function qwenTargetKv(profile) {
  const weights = profile.model.weights;
  const requested =
    weights === "nvfp4" && ["fp8", "int8", "nvfp4", "fp16"].includes(profile.kv)
      ? profile.kv
      : undefined;
  return checkpointKv(weights, requested);
}

export function qwenRoot(root, explicit) {
  const raid = "/mnt/media/AI/Models";
  return explicit || !existsSync(raid) ? root : raid;
}

function descriptor(key, path) {
  const v = variants[key];
  return {
    path,
    size: v.size,
    architecture: qwenArchitecture,
    weights: key,
    checkpointName: "Qwen4-35B-A3B",
    layerCount: 40,
    embeddingLength: 2048,
    name: "Qwen4-35B-A3B · " + v.title,
    vision: true,
  };
}

export function qwenFile(path, size) {
  for (const [key, v] of Object.entries(variants))
    if (basename(path) === basename(v.file.path) && size === v.file.bytes)
      return descriptor(key, path);
}

export function qwenProfiles(root) {
  const variant = variants.nvfp4;
  const model = descriptor(
    "nvfp4",
    join(root, "Qwen4-35B-A3B", variant.directory, variant.file.path),
  );
  const nvfp4Profiles = [defaultNvfp4Kv, "nvfp4"].map((kv) => {
    const options = basaltProfileAtResidency(presets[nvfp4Preset(kv)]).options;
    return {
      id: kv === "nvfp4" ? variant.id : variant.id + "-" + kv + "-kv",
      name: model.name + " · " + kv.toUpperCase() + " KV · DFlash2 K7",
      model: { ...model },
      context: nativeContext,
      kv,
      gpu: "0",
      vision: true,
      gpuKvPercent: options["qwen-kv-gpu-percent"],
      draftMode: "dflash2",
      diskCacheMiB: 32768,
      diskCacheQueueMiB: defaultDiskCacheQueueMiB,
      ramCacheMiB: 8192,
      vramReserveMiB: options["vram-reserve-mib"] ?? 700,
      answerRoom: 0,
      maxRunning: 1,
    };
  });
  if (!variants.q8) return nvfp4Profiles;
  const q8 = variants.q8;
  const q8model = descriptor(
    "q8",
    join(root, "Qwen4-35B-A3B", q8.directory, q8.file.path),
  );
  return [
    ...nvfp4Profiles,
    {
      id: q8.id,
      name: q8model.name + " · FP16 KV · DFlash2 K7",
      model: { ...q8model },
      context: nativeContext,
      kv: "fp16",
      gpu: "0",
      vision: true,
      gpuKvPercent: presets[q8.preset].options["qwen-kv-gpu-percent"],
      draftMode: "dflash2",
      diskCacheMiB: 32768,
      diskCacheQueueMiB: defaultDiskCacheQueueMiB,
      ramCacheMiB: 8192,
      vramReserveMiB: 700,
      answerRoom: 0,
      maxRunning: 1,
    },
  ];
}

export function qwenPresetId(model, kv) {
  if (!isQwen4(model)) return undefined;
  return model.weights === "nvfp4"
    ? kv === "nvfp4"
      ? variants.nvfp4.id
      : variants.nvfp4.id + "-" + (kv ?? defaultNvfp4Kv) + "-kv"
    : variants.q8.id;
}

export function qwenUnavailableOnLaptop(model, kv) {
  return (
    presets[
      model.weights === "nvfp4"
        ? nvfp4Preset(kv)
        : variants[model.weights].preset
    ].unavailableOnBlackwellLaptop24 ?? []
  );
}

export function migrateNvfp4Pack(profile) {
  if (
    !isQwen4(profile.model) ||
    profile.model.weights !== "nvfp4" ||
    profile.model.size !== 45371275429
  )
    return false;
  const previous = profile.model.path;
  const suffix = join("Qwen4-35B-A3B", "basalt", manifest.basaltNvfp4.path);
  if (!previous.endsWith("/" + suffix)) return false;
  profile.model = descriptor(
    "nvfp4",
    join(dirname(previous), "jesdga", manifest.basaltNvfp4.path),
  );
  return true;
}

export function qwenModelRoot(model) {
  const v = variants[model.weights];
  const path = resolve(model.path);
  const suffix = join("Qwen4-35B-A3B", v.directory, v.file.path);
  if (path.endsWith("/" + suffix))
    return path.slice(0, -suffix.length - 1) || "/";
}

function portableParts(key, vision, draftMode = "auto") {
  if (key === "nvfp4") return [["model", manifest.basaltNvfp4]];
  const parts = [
    ["model", weights[0]],
    ["model-shard", weights[1]],
    ...(vision
      ? [["projector", manifest.files.find((f) => f.kind === "vision")]]
      : []),
  ];
  // The Q8 Basalt Auto preset does not draft. Explicit MTP uses the native
  // sections of the NVFP4 pack, while DFlash2 uses its own side table.
  if (draftMode === "dflash2")
    parts.push(["dflash2", manifest.dflash2.basalt.files[0]]);
  if (["mtp3", "mtp8"].includes(draftMode))
    parts.push(["mtp-pack", manifest.basaltNvfp4]);
  return parts;
}

export function qwenFileEntries(model, vision, draftMode = "auto") {
  const named = model.sourceFiles || {};
  return portableParts(model.weights, vision, draftMode).map(([role, file]) => {
    let path = model.path;
    if (role === "model-shard") path = join(dirname(path), basename(file.path));
    if (role === "projector")
      path = join(
        basename(dirname(path)) === "UD-Q8_K_XL"
          ? dirname(dirname(path))
          : dirname(path),
        file.path,
      );
    if (role === "dflash2" || role === "mtp-pack") {
      const base =
        basename(dirname(path)) === "UD-Q8_K_XL"
          ? dirname(dirname(dirname(path)))
          : dirname(path);
      path = join(
        base,
        role === "dflash2" ? "basalt" : variants.nvfp4.directory,
        file.path,
      );
    }
    return { role, path: named[role] ?? path, relative: file.path };
  });
}

export function qwenRequiredFiles(key, files) {
  // Early Q8 exports included a standalone draft that this engine never reads.
  return key === "q8" ? files.filter((item) => item.role !== "draft") : files;
}

export function qwenImported(key, files, vision, draftMode = "auto") {
  if (!Object.hasOwn(variants, key))
    throw Error("Unknown Qwen4 checkpoint in the portable config");
  const parts = portableParts(key, vision, draftMode);
  const optional = new Set(["mtp-pack", "dflash2"]);
  files = qwenRequiredFiles(key, files);
  if (files.some((item) => !parts.some(([role]) => role === item.role)))
    throw Error("Unknown Qwen4 file role");
  for (const [role, file] of parts) {
    const match = files.find((item) => item.role === role);
    if (match && match.size === file.bytes) continue;
    if (optional.has(role) && !match) continue;
    throw Error("Wrong size or missing Qwen4 " + role);
  }
  const named = Object.fromEntries(files.map((f) => [f.role, f.path]));
  return { ...descriptor(key, named.model), sourceFiles: named };
}

async function linkOriginal(src, dest) {
  if (resolve(src) === resolve(dest)) return;
  await mkdir(dirname(dest), { recursive: true, mode: 0o700 });
  const original = await realpath(src);
  const existing = await lstat(dest).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (existing) {
    if ((await realpath(dest).catch(() => undefined)) === original) return;
    if (!existing.isSymbolicLink())
      throw Error(
        "A locally acquired Qwen4 file occupies the imported link path: " +
          dest,
      );
    await unlink(dest);
  }
  await symlink(original, dest);
}

function privateDownload(path) {
  // A prior import may have left links to another drive. Only regular
  // files here are downloads owned by setup and eligible for reuse.
  return lstatSync(path, { throwIfNoEntry: false })?.isFile();
}

function qwenPaths(profile, service) {
  const { model } = profile;
  const q8 = model.weights === "q8";
  const shared = join(service.qwenModelRoot, "Qwen4-35B-A3B");
  const root = qwenModelRoot(model);
  const base = root ? join(root, "Qwen4-35B-A3B") : shared;
  const companionDir =
    q8 && profile.draftMode === "dflash2" ? "basalt" : variants.nvfp4.directory;
  const stageRoot = join(service.root, "qwen4-links", profile.id);
  const stage = q8 ? join(stageRoot, "current") : stageRoot;
  const layout = (modelDir, nvfp4Dir) => ({
    modelDir,
    nvfp4Dir,
    destination: ({ role, relative }) =>
      join(
        !q8 || role === "dflash2" || role === "mtp-pack" ? nvfp4Dir : modelDir,
        relative,
      ),
  });
  const direct = layout(
    q8 ? dirname(dirname(model.path)) : join(base, "unsloth"),
    q8 ? join(base, companionDir) : dirname(model.path),
  );
  const local = layout(
    join(stage, "unsloth"),
    join(stage, q8 ? companionDir : "basalt"),
  );
  // Version 0.5.11 placed companion downloads under the staged Q8 folder.
  const prior = join(stageRoot, "unsloth");
  const legacy = layout(prior, join(prior, "basalt"));
  const library = layout(join(shared, "unsloth"), join(shared, companionDir));

  // All roles are pinned by the model manifest. The installer verifies each
  // file before use, including images or drafts enabled after the import.
  const files = qwenFileEntries(model, profile.vision, profile.draftMode);
  const parts = files.map((part) => {
    if (existsSync(part.path)) return part;
    for (const folder of q8 ? [local, legacy] : [local]) {
      const path = folder.destination(part);
      if (privateDownload(path)) return { ...part, path };
    }
    const path = library.destination(part);
    return existsSync(path) ? { ...part, path } : part;
  });
  const staged = parts.some(
    (part) => resolve(part.path) !== direct.destination(part),
  );
  if (!staged) return { parts, staged, ...direct };

  // A remounted drive can restore a second copy alongside a renamed shard.
  // Keep the private download in place so setup can verify it again.
  return {
    staged,
    ...local,
    parts: parts.map((part) => {
      const path = local.destination(part);
      return privateDownload(path) ? { ...part, path } : part;
    }),
  };
}

export function qwenExportEntries(profile, service) {
  requireQwenKv(profile.kv);
  return service
    ? qwenPaths(profile, service).parts
    : qwenFileEntries(profile.model, profile.vision, profile.draftMode);
}

export async function qwenRuntime(profile, service) {
  requireQwenKv(profile.kv);
  const { model } = profile;
  const q8 = model.weights === "q8";
  const { parts, staged, destination, modelDir, nvfp4Dir } = qwenPaths(
    profile,
    service,
  );
  if (staged) {
    for (const part of parts)
      if (existsSync(part.path))
        await linkOriginal(part.path, destination(part));
  }
  const kv = qwenTargetKv(profile);
  const preset = q8 ? "basaltQ8" : nvfp4Preset(kv);
  const percent =
    profile.gpuKvPercent ??
    presets[preset].options["qwen-kv-gpu-percent"] ??
    50;
  const selected = basaltProfileAtResidency(
    presets[preset],
    percent,
    profile.draftMode,
  );
  const runtime = new Runtime(
    {
      preset: "basaltQ8",
      weights: model.weights,
      targetKv: kv,
      gpu: Number(profile.gpu),
      gpuKvPercent: percent,
      modelDir,
      nvfp4Dir,
      context: profile.context,
      vision: profile.vision,
      dataDir: process.env.DSH_QWEN4_HOME,
      python: service.settings.python,
    },
    {
      alias: profile.id,
      // Use the same verified executable and Python environment as the other packs.
      prepareEngine: (options) => service.ensureEngine(options),
      benchmarkGpuKvFraction: percent / 100,
      wrapLaunch: (bin, args) =>
        cpuLaunch(
          bin,
          args,
          tunedCpuSet(
            selected.cpuAffinity || "",
            service.settings.coresKeptFree,
          ),
        ),
    },
  );
  runtime.config.profile = {
    ...selected,
    options: {
      ...selected.options,
      "script-filter": profile.engineOptions?.["script-filter"] ?? "auto",
      kv,
      "vram-reserve-mib":
        profile.vramReserveMiB ===
        (presets[preset].options["vram-reserve-mib"] ?? 700)
          ? selected.options["vram-reserve-mib"]
          : profile.vramReserveMiB,
      "fit-max-tokens": true,
      "answer-room": profile.answerRoom,
      ...conversationCacheOptions(profile),
      ...(profile.diskCacheMiB || profile.ramCacheMiB
        ? { "conversation-cache-dir": join(service.root, "cache", profile.id) }
        : {}),
    },
  };
  return runtime;
}
