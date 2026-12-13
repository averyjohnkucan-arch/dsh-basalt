import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { BasaltAdapter } from "../lib/adapter.js";
import { newProfile, serverConfig, validateProfile } from "../lib/models.js";
import {
  deepseekVisionId,
  defaultProfiles,
  presetId,
  presetOptions,
  presetRoot,
} from "../lib/presets.js";

test("DeepSeek vision uses its own verified pack and preserves the four text tiers' runtime options", async () => {
  const root = "/models";
  const manifest = JSON.parse(
    await readFile(new URL("../model-restore/manifest.json", import.meta.url)),
  );
  const entry = manifest.artifacts[deepseekVisionId];
  const profiles = defaultProfiles(root).filter(
    (p) => p.model.architecture === "deepseek41",
  );
  assert.equal(profiles.length, 4);
  for (const profile of profiles) {
    const original = presetOptions(profile, root, 22);
    assert.equal(profile.vision, false);
    const model = {
      ...profile.model,
      vision: true,
      size: entry.size,
      path: join(root, entry.path),
      sections: [...profile.model.sections, "vision/mmproj"],
    };
    assert.equal(presetId(model), deepseekVisionId);
    assert.equal(presetId({ ...model, vision: false }), undefined);
    assert.equal(presetId({ ...model, size: model.size + 1 }), undefined);
    const imported = newProfile(model);
    assert.equal(imported.vision, true);
    assert.equal(imported.specWindow, 6);
    const p = validateProfile({
      ...profile,
      model,
      vision: true,
      specWindow: 6,
      draftExperts: 32,
    });
    assert.equal(presetRoot(p, "/other"), root);
    const opts = presetOptions(p, "/other", 22);
    assert.deepEqual(opts, original);
    const config = serverConfig(p, 4010, "cache", opts).models[0];
    assert.equal(config.vision, "dynamic");
    assert.equal(config.spec, 6);
    assert.equal(config["draft-experts"], 32);
    assert.equal(config["resident-budget-gib"], profile.residentBudgetGiB);
    const adapter = new BasaltAdapter({}, { profiles: [p, profile] });
    assert.deepEqual(
      (await adapter.listModels("basalt")).map((m) => m.inputModalities),
      [["text", "image"], ["text"]],
    );
    assert.equal(
      serverConfig({ ...p, vision: false }, 4010, "cache", opts).models[0]
        .vision,
      "off",
    );
  }
});
