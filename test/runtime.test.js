import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile, rm } from "node:fs/promises";
import { join, dirname } from "node:path";
import { runtimeStatus } from "../lib/runtime.js";
import manifest from "../engine.json" with { type: "json" };
import { temporary } from "./helpers.js";

test("an incomplete server fails readiness before launching a model", async (t) => {
  const root = await temporary(t);
  const put = async (file, text = "fixture") => {
    const path = join(root, file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text, { mode: 0o755 });
  };
  await Promise.all(
    ["bin/basalt", ".venv/bin/python", ...manifest.requiredRuntimeFiles].map(
      (file) => put(file),
    ),
  );
  for (const file of [
    "serve/server.py",
    "serve/engine/process.py",
    "data/flags.toml",
    ...Object.keys(manifest.runtimeFileHashes),
  ]) {
    await rm(join(root, file));
    const status = await runtimeStatus(root);
    assert.equal(status.ready, false);
    assert.ok(status.error.includes(file), status.error);
    await put(file);
  }
  const profile = "data/profiles/qwen4exp-40x256.prof";
  assert.ok(manifest.requiredRuntimeFiles.includes(profile));
  assert.match(
    (await runtimeStatus(root)).error,
    /Incorrect runtime file checksum: data\/profiles/,
  );
  await put("serve/server.py", "");
  assert.match((await runtimeStatus(root)).error, /Incomplete runtime file/);
});
