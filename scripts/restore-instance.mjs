#!/usr/bin/env node
import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { BasaltService } from "../lib/service.js";
import { presetId } from "../lib/presets.js";

const { values } = parseArgs({
  options: {
    all: { type: "boolean" },
    model: { type: "string", multiple: true },
    "data-dir": { type: "string" },
    "model-dir": { type: "string" },
    "input-dir": { type: "string" },
    source: { type: "string" },
    mirror: { type: "string" },
    verify: { type: "boolean" },
    help: { type: "boolean" },
  },
});
if (values.help) {
  console.log(
    "node scripts/restore-instance.mjs [--all | --model PRESET] [--data-dir PATH] [--model-dir PATH] [--input-dir PATH | --source PATH | --mirror HTTPS_URL] [--verify]",
  );
  process.exit(0);
}
if (
  (values.all && values.model) ||
  [values.source, values.mirror, values["input-dir"]].filter(Boolean).length > 1
)
  throw new Error(
    "Select either all or individual models, and use one acquisition source.",
  );
for (const [option, variable] of Object.entries({
  source: "DSH_BASALT_MODEL_SOURCE",
  "input-dir": "DSH_BASALT_INPUT_DIR",
  mirror: "DSH_BASALT_MODEL_MIRROR",
}))
  if (values[option])
    process.env[variable] =
      option === "mirror" ? values[option] : resolve(values[option]);
const service = new BasaltService({
  dataDir: values["data-dir"],
  modelDir: values["model-dir"],
});
for (const event of ["SIGINT", "SIGTERM"])
  process.once(event, () =>
    service.shutdown.abort(new Error("Restore interrupted")),
  );
try {
  await service.init();
  const { defaultProfiles } = await import("../lib/presets.js");
  const presets = defaultProfiles(service.modelRoot);
  const names = presets.map((p) => presetId(p.model, p.kv));
  for (const key of values.model || [])
    if (!names.includes(key)) throw new Error("Unknown preset: " + key);
  await service.restorePresets();
  const prepared = new Set();
  for (const item of presets) {
    const key = presetId(item.model, item.kv);
    if (values.model && !values.model.includes(key)) continue;
    const profile = service.profile(item.id);
    const source = JSON.stringify([key, profile.model.path]);
    if (!prepared.has(source)) {
      await service.ensureReady(profile, {
        verify: values.verify,
        onData: (data) => process.stderr.write(data),
      });
      prepared.add(source);
    }
    console.log(
      JSON.stringify({
        preset: key,
        id: item.id,
        path: profile.model.path,
        ready: true,
      }),
    );
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await service.dispose();
}
