import { isQwen4, qwenFileEntries, qwenImported } from "./qwen4.js";
import { exportManifest, locateFiles, validateManifest } from "./portable.js";
import { inspectModel, newProfile, validateProfile } from "./models.js";

const fields = [
  "context",
  "gpuKvPercent",
  "draftMode",
  "kv",
  "vision",
  "diskCacheMiB",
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
  "expertProfile",
];
const settings = (p) =>
  Object.fromEntries(
    fields.filter((k) => Object.hasOwn(p, k)).map((k) => [k, p[k]]),
  );

export function exportConfig(profile, signal, report) {
  return exportManifest(
    "basalt",
    profile.name,
    {
      ...settings(profile),
      ...(isQwen4(profile.model)
        ? { qwen4Weights: profile.model.weights }
        : {}),
    },
    isQwen4(profile.model)
      ? qwenFileEntries(
          profile.model,
          profile.vision,
          profile.draftMode ?? "auto",
        )
      : [{ role: "model", path: profile.model.path }],
    { signal, report },
  );
}

export async function importConfig(config, root, signal, report) {
  const manifest = validateManifest(config, "basalt");
  const qwen = manifest.settings.qwen4Weights;
  if (
    !qwen &&
    (manifest.files.length !== 1 || manifest.files[0].role !== "model")
  )
    throw Error("A Basalt config must identify exactly one model pack.");
  const matches = await locateFiles(manifest, root, { signal, report });
  const model = qwen
    ? qwenImported(
        qwen,
        matches,
        manifest.settings.vision,
        manifest.settings.draftMode,
      )
    : await inspectModel(matches[0].path);
  signal.throwIfAborted();
  return validateProfile({
    ...newProfile(model),
    ...settings(manifest.settings),
    name: manifest.name,
  });
}
