import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { open, unlink } from "node:fs/promises";
import { temporary, modelFile } from "./helpers.js";
import {
  inspectModel,
  scanModels,
  newProfile,
  serverConfig,
} from "../lib/models.js";
import { exportConfig, importConfig } from "../lib/config-transfer.js";
import { projectionConfig } from "../lib/projection.js";
import { presetId } from "../lib/presets.js";
const sha = (b) => createHash("sha256").update(b).digest();
async function fixture(root) {
  const paths = [1, 2].map((i) => join(root, "full-0" + i + ".basalt"));
  const meta = Buffer.from(
    JSON.stringify({
      name: "DeepSeek-V4.1-Flash-1214",
      gguf_kv: {
        "general.architecture": "deepseek41",
        "general.name": "DeepSeek-V4.1-Flash-1214",
        "deepseek41.block_count": 40,
        "deepseek41.embedding_length": 5120,
      },
    }),
  );
  const list = [
    ["experts", 0, 2097152, Buffer.from("experts")],
    ["vision/mmproj", 1, 2097152, Buffer.from("vision")],
    ["meta", 1, 4194304, meta],
  ];
  const id = createHash("sha256");
  const entries = list.map(([name, index, offset, data]) => {
    const b = Buffer.alloc(128);
    b.write(name);
    b.writeBigUInt64LE(BigInt(offset), 64);
    b.writeBigUInt64LE(BigInt(data.length), 72);
    sha(data).copy(b, 80);
    b[112] = index;
    id.update(name)
      .update(Buffer.from([0, index]))
      .update(b.subarray(64, 112));
    return b;
  });
  const digest = id.digest(),
    sizes = [2097159, 4194304 + meta.length];
  for (const i of [0, 1]) {
    const head = Buffer.alloc(65536);
    head.write("BASALTMF");
    head.writeUInt32LE(3, 8);
    head.writeUInt32LE(3 - i, 12);
    head.writeBigUInt64LE(BigInt(sizes[i]), 16);
    head[24] = i;
    head[25] = 1;
    digest.copy(head, 32);
    Buffer.concat(entries.slice(i)).copy(head, 64);
    if (!i) {
      head.writeBigUInt64LE(BigInt(sizes[1]), 448);
      digest.copy(head, 456);
    }
    const f = await open(paths[i], "wx");
    try {
      await f.write(head);
      for (const [, k, offset, b] of list)
        if (k === i) await f.write(b, 0, b.length, offset);
    } finally {
      await f.close();
    }
  }
  return paths;
}
test("a v3 checkpoint imports once with its own vision and both portable files", async (t) => {
  const root = await temporary(t),
    [a, b] = await fixture(root);
  const { models, errors } = await scanModels(root);
  assert.equal(models.length, 1);
  assert.deepEqual(errors, []);
  const m = models[0];
  assert.equal(m.path, a);
  assert.equal(m.parts[1].path, b);
  assert.equal(m.size, m.parts[0].size + m.parts[1].size);
  const p = newProfile(m);
  assert.equal(p.context, 1048576);
  assert.equal(presetId(m), undefined);
  const direction = await projectionConfig(m);
  assert.equal(direction.adapter.mode, undefined);
  assert.equal(direction.adapter["decode-only"], undefined);
  assert.equal(direction.adapter.layers, undefined);
  assert.equal(direction.adapter.scale, 1);
  assert.match(
    direction.adapter.file,
    /deepseek-1214-openuncensored-lora[.]gguf$/,
  );
  const withDecodeFlag = await projectionConfig(m, {
    engineOptions: { "cvec-decode-only": true },
  });
  assert.equal(withDecodeFlag.adapter["decode-only"], undefined);
  assert.equal(withDecodeFlag.adapter.mode, undefined);
  const config = serverConfig({ ...p, residentBudgetGiB: 96 }, 17001, root)
    .models[0];
  assert.equal(config.vision, "dynamic");
  assert.equal(config["resident-budget-gib"], 96);
  assert.equal(config["deepseek-engram-gguf"], undefined);
  const signal = new AbortController().signal,
    transfer = await exportConfig(p, signal, () => {});
  assert.deepEqual(
    transfer.files.map((f) => f.role),
    ["model", "part"],
  );
  assert.equal(
    (await importConfig(transfer, root, signal, () => {})).model.packId,
    m.packId,
  );
  await assert.rejects(inspectModel(b), /part 1/);
  const h = await open(b, "r+");
  await h.write(Buffer.alloc(32), 0, 32, 32);
  await h.close();
  await assert.rejects(inspectModel(a), /mismatched/);
  await unlink(b);
  await assert.rejects(inspectModel(a), /ENOENT/);
});
test("one-file v3 still loads and rejects a corrupt metadata digest", async (t) => {
  const path = await modelFile(
    join(await temporary(t), "one.basalt"),
    "deepseek41",
    { version: 3 },
  );
  assert.equal((await inspectModel(path)).formatVersion, 3);
  const h = await open(path, "r+");
  await h.write(Buffer.alloc(32), 0, 32, 144);
  await h.close();
  await assert.rejects(inspectModel(path), /checksum/);
});
test("the split runtime ships a reproducible patch with a separate identity", async () => {
  const { readFile } = await import("node:fs/promises");
  const m = JSON.parse(
    await readFile(new URL("../engine.json", import.meta.url)),
  );
  assert.ok(
    m.features.includes("model-v3") && m.features.includes("split-pack"),
  );
  const patch = await readFile(new URL("../" + m.patch, import.meta.url));
  assert.equal(sha(patch).toString("hex"), m.patchSha256);
  const messages = [
    ...patch
      .toString()
      .matchAll(/^From ([0-9a-f]{40}) Mon Sep 17 00:00:00 2001$/gm),
  ];
  assert.ok(messages.length > 0);
  assert.equal(messages.at(-1)[1], m.nativeRevision);
  assert.notEqual(m.sourceRevision, m.pickerBaseline.sourceRevision);
});
