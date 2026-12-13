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

export function presetId(model, kv) {
  if (isQwen4(model)) return qwenPresetId(model, kv);
  const template = profiles.find(
    ({ model: saved }) =>
      saved.size === model.size &&
      saved.architecture === model.architecture &&
      saved.checkpointName === model.checkpointName &&
      saved.layerCount === model.layerCount &&
      saved.embeddingLength === model.embeddingLength,
  );
  return template && basename(template.model.path, ".basalt");
}

export function presetRuntime(profile) {
  const key = presetId(profile.model, profile.kv);
  return manifest.models[key]?.runtime.engineOptions ?? {};
}

export function defaultProfiles(root, qwenRoot = root) {
  const [deepseek, ...flash] = structuredClone(profiles);
  const smaller = [
    ["29bb043a-6fc0-4804-9cbb-cc12ad662dea", 64, "p22.8/d40.6"],
    ["deepseek-v41-flash-1017-iq2-xxs-48g", 48, "p16.4/d37.0"],
    ["deepseek-v41-flash-1017-iq2-xxs-32g", 32, "p12.4/d33.1"],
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
  if (key === "deepseek-gsq-rco-iq2xxs") {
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
