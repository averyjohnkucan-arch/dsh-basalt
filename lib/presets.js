import { isQwen4, qwenModelRoot, qwenPresetId, qwenProfiles } from "./qwen4.js";
import { readFile } from "node:fs/promises";
import { basename, join, resolve, sep } from "node:path";
import { execute } from "./process.js";
import { packageRoot, runtimePaths } from "./runtime.js";

const profiles = JSON.parse(
  await readFile(new URL("../assets/profiles.json", import.meta.url), "utf8"),
);
const manifest = JSON.parse(
  await readFile(
    new URL("../model-restore/manifest.json", import.meta.url),
    "utf8",
  ),
);

export const deepseekVisionId = "deepseek-gsq-rco-iq2xxs-vision";
const textId = "deepseek-gsq-rco-iq2xxs";

export function presetId(model, kv) {
  if (isQwen4(model)) return qwenPresetId(model, kv);
  for (const { model: saved } of profiles) {
    if (
      saved.architecture !== model.architecture ||
      saved.checkpointName !== model.checkpointName ||
      saved.layerCount !== model.layerCount ||
      saved.embeddingLength !== model.embeddingLength
    )
      continue;
    const key = basename(saved.path, ".basalt");
    if (saved.size === model.size) return key;
    // A projector changes the pack identity. Verify against its own pinned
    // bytes while retaining the external Engram and expert ranking.
    if (
      key === textId &&
      model.vision &&
      model.size === manifest.artifacts[deepseekVisionId].size
    )
      return deepseekVisionId;
  }
}

export function presetRuntime(profile) {
  const key = presetId(profile.model, profile.kv);
  return manifest.models[key]?.runtime.engineOptions ?? {};
}

export function defaultProfiles(root, qwenRoot = root) {
  const [deepseek, ...flash] = structuredClone(profiles);
  const smaller = [
    ["29bb043a-6fc0-4804-9cbb-cc12ad662dea", 64, "p22.7/d41.2"],
    ["deepseek-v41-flash-1017-iq2-xxs-48g", 48, "p16.5/d37.6"],
    ["deepseek-v41-flash-1017-iq2-xxs-32g", 32, "p12.6/d33.9"],
  ].map(([id, residentBudgetGiB, speed]) => ({
    ...structuredClone(deepseek),
    id,
    residentBudgetGiB,
    name: deepseek.name.replace(
      /\d+ GiB · .*$/,
      `${residentBudgetGiB} GiB · ${speed}`,
    ),
  }));
  return [deepseek, ...smaller, ...flash]
    .map((profile) => {
      const key = presetId(profile.model, profile.kv);
      profile.model.path = join(root, manifest.artifacts[key].path);
      return profile;
    })
    .concat(qwenProfiles(qwenRoot));
}

// Restore by stable picker identity. KV edits do not change Qwen's preset
// and a legacy pack may need its original template to repair missing metadata.
// Only the separate DeepSeek vision artifact has its own restore identity.
export function restoreTargets(root, profiles) {
  const targets = new Map(
    defaultProfiles(root).map((p) => [p.id, presetId(p.model, p.kv)]),
  );
  for (const profile of profiles) {
    if (presetId(profile.model, profile.kv) === deepseekVisionId)
      targets.set(profile.id, deepseekVisionId);
  }
  return [...targets].map(([id, key]) => ({ id, key }));
}

export function managedPackPath(root, template, saved) {
  if (
    template.model.architecture === "deepseek41" &&
    presetId(saved.model) === deepseekVisionId
  )
    return join(root, manifest.artifacts[deepseekVisionId].path);
  return template.model.path;
}

export function presetRoot(profile, fallback) {
  const key = presetId(profile.model, profile.kv);
  if (isQwen4(profile.model)) return qwenModelRoot(profile.model) ?? fallback;
  const path = resolve(profile.model.path);
  const suffix = sep + manifest.artifacts[key].path;
  return path.endsWith(suffix)
    ? path.slice(0, -suffix.length) || sep
    : fallback;
}

export function presetOptions(profile, modelRoot, cores = Infinity) {
  const key = presetId(profile.model, profile.kv);
  const native = manifest.models[key]?.runtime.engineOptions;
  if (!native) return {};
  const options = { ...native };
  if (profile.residentBudgetGiB === 0) delete options["resident-budget-gib"];
  else if (profile.residentBudgetGiB)
    options["resident-budget-gib"] = profile.residentBudgetGiB;
  if (native["pool-workers"])
    options["pool-workers"] = Math.min(
      native["pool-workers"],
      Math.max(1, cores - 1),
    );
  if (key === textId || key === deepseekVisionId) {
    const root = presetRoot(profile, modelRoot);
    options["deepseek-engram-gguf"] = join(
      root,
      manifest.artifacts.engram.path,
    );
    options["expert-profile"] = join(
      root,
      manifest.artifacts["deepseek-ranking"].path,
    );
  }
  return options;
}

export async function ensurePreset(
  profile,
  service,
  { signal, onData, verify = false } = {},
) {
  const id = presetId(profile.model);
  if (!id) return;
  const root = presetRoot(profile, service.modelRoot);
  const python = runtimePaths(service.settings.runtimeDir).python;
  const args = [
    join(packageRoot, "scripts/ensure-preset.py"),
    "--preset",
    id,
    "--root",
    root,
    "--state",
    service.root,
    "--pack",
    profile.model.path,
  ];
  if (verify) args.push("--verify");
  // A first-time source restore can run for hours. Cancellation still stops the whole group.
  await execute(python, args, { signal, onData, timeout: 0 });
}
