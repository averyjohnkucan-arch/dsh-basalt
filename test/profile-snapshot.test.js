import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { importedProfile } from "../lib/config-transfer.js";
import { validateManifest } from "../lib/portable.js";
import { validateProfile } from "../lib/models.js";

const base = new URL("../profiles/dsh-basalt/", import.meta.url);
async function load(path) {
  return JSON.parse(await readFile(new URL(path, base), "utf8"));
}

test("every saved profile has a portable counterpart with the same pack and tuning", async () => {
  const profiles = await load("profiles.json");
  const launches = await load("engine-settings.json");
  const files = await readdir(new URL("portable/", base));
  assert.equal(profiles.length, 12);
  const nvidia = profiles.filter((p) =>
    p.id.startsWith("qwen4-35b-a3b-nvidia-blackwell"),
  );
  assert.deepEqual(
    nvidia.map((p) => p.kv),
    ["nvfp4", "int8"],
  );
  assert.deepEqual(nvidia[1], {
    ...nvidia[0],
    id: nvidia[0].id + "-int8-kv",
    name: nvidia[1].name,
    kv: "int8",
  });
  for (const profile of nvidia) {
    assert.equal(profile.vision, true);
    assert.equal(profile.engineOptions["qwen-vision-resident"], undefined);
    assert.equal(profile.vramReserveMiB, 512);
  }
  assert(!profiles.some((p) => p.id === "qwen4-35b-a3b-basalt-e986"));
  assert.equal(files.length, profiles.length);
  assert.deepEqual(
    launches.profiles.map((p) => p.id),
    profiles.map((p) => p.id),
  );
  const remaining = new Map(profiles.map((p) => [p.name, p]));
  const paths = new Map();
  for (const filename of files) {
    const c = validateManifest(await load("portable/" + filename), "basalt");
    const profile = remaining.get(c.name);
    assert.ok(profile, filename);
    remaining.delete(c.name);
    const model = structuredClone(profile.model);
    const entries = model.parts ?? [model];
    assert.deepEqual(
      c.files.map((f) => [f.role, f.name, f.size]),
      entries.map((f, i) => [i ? "part" : "model", basename(f.path), f.size]),
    );
    for (const [i, f] of entries.entries()) {
      assert.ok(f.path.startsWith("@MODELS@/"));
      const md5 = c.files[i].md5;
      assert.equal(paths.get(f.path) ?? md5, md5);
      paths.set(f.path, md5);
      f.path = resolve("models", f.path.slice("@MODELS@/".length));
    }
    model.path = entries[0].path;
    const actual = importedProfile(model, c);
    const expected = validateProfile({ ...profile, model });
    for (const [key, value] of Object.entries(expected)) {
      if (key !== "id")
        assert.deepEqual(actual[key], value, filename + " " + key);
    }
    assert.notEqual(actual.id, profile.id);
    assert.equal(actual.runtimeDir, undefined);
    assert.equal(actual.expertProfile, undefined);
  }
  assert.equal(remaining.size, 0);
  assert.equal(paths.size, 6);

  // Verify engine-settings.json matches engine.json, package.json, per-id cache dirs, and tail-role-token.
  const engine = JSON.parse(
    await readFile(new URL("../engine.json", import.meta.url), "utf8"),
  );
  const pkg = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8"),
  );
  assert.equal(launches.providerVersion, pkg.version);
  assert.equal(launches.version, engine.version);
  assert.equal(launches.nativeRevision, engine.nativeRevision);
  assert.equal(launches.nativeSha256, engine.nativeSha256);
  assert.equal(launches.runtimeArchiveSha256, engine.sha256);
  for (const entry of launches.profiles) {
    assert.equal(
      entry.model["conversation-cache-dir"],
      `@STATE@/cache/${entry.id}`,
      entry.id,
    );
    if (entry.id.startsWith("deepseek-"))
      assert.equal(entry.model["tail-role-token"], 128799, entry.id);
    else if (entry.id.includes("nvidia-blackwell"))
      assert.equal(entry.model["tail-role-token"], 8678, entry.id);
    else assert.equal(entry.model["tail-role-token"], undefined, entry.id);
  }
});
