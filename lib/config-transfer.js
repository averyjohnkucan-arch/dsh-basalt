import {
  isQwen4,
  qwenExportEntries,
  qwenRequiredFiles,
  qwenImported,
  requireQwenKv,
} from "./qwen4.js";
import { exportManifest, locateFiles, validateManifest } from "./portable.js";
import {
  inspectModel,
  newProfile,
  normalizeFlashProfile,
  validateProfile,
} from "./models.js";

const fields = [
  "context",
  "gpuKvPercent",
  "draftMode",
  "kv",
  "vision",
  "diskCacheMiB",
  "diskCacheQueueMiB",
  "ramCacheMiB",
  "vramReserveMiB",
  "answerRoom",
  "residentBudgetGiB",
  "ramReserveMiB",
  "specWindow",
  "drafter",
  "draftExperts",
  "maxRunning",
  "kvResident",
  "cpuSet",
  "defaultEffort",
  "hybridCpuPlacement",
  "qwenHybridPlacement",
];
// Transfer numeric and enumerated tuning only. Model and ranking files travel
// by content identity. Runtime paths and arbitrary launch options stay local.
const engineFields = [
  "pool-workers",
  "pool-affinity",
  "kv-pool",
  "ple-io",
  "prefill",
  "prefill-cpu-share",
  "adapt-swaps",
  "spec",
  "cvec-decode-only",
  "draft-experts",
  "resident-budget-gib",
  "kv-resident",
  "script-filter",
];

function settings(p) {
  const copy = Object.fromEntries(
    fields.filter((k) => Object.hasOwn(p, k)).map((k) => [k, p[k]]),
  );
  for (const key of ["hybridCpuPlacement", "qwenHybridPlacement"]) {
    if (Object.hasOwn(copy, key) && !["fixed", "movable"].includes(copy[key]))
      throw new Error("Invalid hybrid CPU placement");
  }
  if (p.engineOptions) {
    const options = Object.fromEntries(
      engineFields
        .filter((k) => Object.hasOwn(p.engineOptions, k))
        .map((k) => [k, p.engineOptions[k]]),
    );
    if (Object.keys(options).length) copy.engineOptions = options;
  }
  return copy;
}

// A caller exporting several profiles of one checkpoint can share verified
// digests for this run. The cache key includes file identity, size and times.
export function exportConfig(profile, signal, report, service, cache) {
  return exportManifest(
    "basalt",
    profile.name,
    {
      ...settings(profile),
      profileBudgetsVersion: 1,
      ...(isQwen4(profile.model)
        ? { qwen4Weights: profile.model.weights }
        : {}),
    },
    isQwen4(profile.model)
      ? qwenExportEntries(profile, service)
      : [
          { role: "model", path: profile.model.path },
          ...(profile.model.parts
            ?.slice(1)
            .map(({ path }) => ({ role: "part", path })) ?? []),
          ...(profile.expertProfile
            ? [{ role: "expert-profile", path: profile.expertProfile }]
            : []),
        ],
    { signal, report, cache },
  );
}

export async function importConfig(config, root, signal, report) {
  const manifest = validateManifest(config, "basalt");
  const qwen = manifest.settings.qwen4Weights;
  if (
    !qwen &&
    (manifest.files.filter((f) => f.role === "model").length !== 1 ||
      manifest.files.filter((f) => f.role === "expert-profile").length > 1 ||
      manifest.files.some(
        (f) => !["model", "part", "expert-profile"].includes(f.role),
      ))
  )
    throw Error("A Basalt config must identify exactly one model pack.");
  if (qwen) {
    manifest.files = qwenRequiredFiles(qwen, manifest.files);
    requireQwenKv(manifest.settings.kv);
  }
  const matches = await locateFiles(manifest, root, { signal, report });
  const model = qwen
    ? qwenImported(
        qwen,
        matches,
        manifest.settings.vision,
        manifest.settings.draftMode,
      )
    : await inspectModel(matches.find((f) => f.role === "model").path);
  signal.throwIfAborted();
  if (!qwen) {
    const expected = model.parts?.slice(1) ?? [];
    const found = matches.filter((f) => f.role === "part");
    if (
      expected.length !== found.length ||
      expected.some((p, i) => p.path !== found[i].path)
    )
      throw Error(
        "Basalt split pack files must match the config and stay together.",
      );
  }
  const ranking = matches.find((f) => f.role === "expert-profile");
  if (!qwen && manifest.settings.expertProfile && !ranking)
    throw new Error(
      "This older config references a local expert ranking file. Export it again with its file identity.",
    );
  return importedProfile(model, manifest, qwen ? undefined : ranking?.path);
}

export function importedProfile(model, manifest, expertProfile) {
  const profile = {
    ...newProfile(model),
    ...settings(manifest.settings),
    name: manifest.name,
    ...(expertProfile ? { expertProfile } : {}),
  };
  normalizeFlashProfile(profile, !manifest.settings.profileBudgetsVersion);
  return validateProfile(profile);
}
