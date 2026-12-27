import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { temporary } from "./helpers.js";
import {
  architectures,
  inspectModel,
  kvChoices,
  newProfile,
  serverConfig,
  validateEngineOptions,
  validateProfile,
} from "../lib/models.js";
import { thinkingInfo, thinkingPayload } from "../lib/thinking.js";
import { arrangePrefix } from "../lib/prompt-prefix.js";
import { listPacks, repositories } from "../lib/downloads.js";
import { BasaltService } from "../lib/service.js";
import { BasaltAdapter } from "../lib/adapter.js";
import { exportConfig, importConfig } from "../lib/config-transfer.js";

async function museGlimmerPack(path, { visionBlocks = 50 } = {}) {
  const ggufKv = {
    "general.architecture": "museglimmer",
    "general.name": "Muse-Glimmer-1.5-30B-NVFP4",
    "museglimmer.block_count": 52,
    "museglimmer.embedding_length": 6656,
    ...(visionBlocks ? { "museglimmer.vision.block_count": visionBlocks } : {}),
  };
  const metaBytes = Buffer.from(
    JSON.stringify({
      name: "Muse-Glimmer-1.5-30B-NVFP4",
      gguf_kv: ggufKv,
      required_engine_features: [],
    }),
  );
  const entries = [
    ["meta", metaBytes],
    ["gguf", Buffer.from("gguf fixture")],
  ];
  const header = Buffer.alloc(65536);
  header.write("BASALTMF");
  header.writeUInt32LE(3, 8);
  header.writeUInt32LE(entries.length, 12);
  const f = await open(path, "w");
  let end = 0;
  for (let i = 0; i < entries.length; i++) {
    const [name, bytes] = entries[i];
    const offset = (i + 1) * 2097152;
    const at = 64 + i * 128;
    header.write(name, at);
    header.writeBigUInt64LE(BigInt(offset), at + 64);
    header.writeBigUInt64LE(BigInt(bytes.length), at + 72);
    createHash("sha256")
      .update(bytes)
      .digest()
      .copy(header, at + 80);
    await f.write(bytes, 0, bytes.length, offset);
    end = offset + bytes.length;
  }
  header.writeBigUInt64LE(BigInt(end), 16);
  await f.write(header, 0, header.length, 0);
  await f.close();
  return path;
}

test("inspectModel detects museglimmer metadata and in-GGUF vision tower", async (t) => {
  const dir = await temporary(t);
  const withVision = await inspectModel(
    await museGlimmerPack(join(dir, "glimmer.basalt"), { visionBlocks: 50 }),
  );
  assert.equal(withVision.architecture, "museglimmer");
  assert.equal(withVision.layerCount, 52);
  assert.equal(withVision.embeddingLength, 6656);
  assert.equal(withVision.vision, true);
  assert.equal(withVision.formatVersion, 3);

  const textOnly = await inspectModel(
    await museGlimmerPack(join(dir, "glimmer-text.basalt"), {
      visionBlocks: 0,
    }),
  );
  assert.equal(textOnly.vision, false);
});

test("museglimmer profile defaults, validation, engine options and serverConfig", async (t) => {
  const dir = await temporary(t);
  const model = await inspectModel(
    await museGlimmerPack(join(dir, "glimmer.basalt")),
  );
  assert.deepEqual(architectures.museglimmer.kv, [
    "int8",
    "nvfp4",
    "fp8",
    "fp16",
  ]);
  const profile = newProfile(model);
  assert.equal(profile.context, 1048576);
  assert.equal(profile.kv, "nvfp4");
  assert.equal(profile.vision, true);
  assert.equal(profile.vramReserveMiB, 512);
  assert.equal(profile.drafter, undefined);
  assert.deepEqual(kvChoices(profile), ["int8", "nvfp4", "fp8", "fp16"]);

  validateEngineOptions(
    { spec: 16, "kv-resident": "auto", "kv-pool": "on" },
    "museglimmer",
    262144,
  );
  validateEngineOptions({ "kv-resident": "host" }, "museglimmer", 262144);
  assert.throws(
    () => validateEngineOptions({ spec: 17 }, "museglimmer", 262144),
    /Unsupported native engine option: spec/,
  );
  assert.throws(
    () => validateEngineOptions({ "pool-workers": 8 }, "museglimmer", 262144),
    /Unsupported native engine option: pool-workers/,
  );
  assert.throws(
    () => validateEngineOptions({ "kv-resident": 4096 }, "museglimmer", 262144),
    /Unsupported native engine option: kv-resident/,
  );
  assert.throws(
    () => validateProfile({ ...profile, drafter: "dflash2" }),
    /drafter is only supported on qwen4exp packs/,
  );
  assert.throws(
    () => validateProfile({ ...profile, draftExperts: 32 }),
    /draftExperts is not supported on museglimmer packs/,
  );
  assert.throws(
    () => validateProfile({ ...profile, kvResident: 4096 }),
    /museglimmer kv-resident must be 0, 'auto', or 'host'/,
  );

  const eightSlot = validateProfile({
    ...profile,
    maxRunning: 8,
    specWindow: 16,
    engineOptions: { "kv-resident": "auto" },
  });
  const cfg = serverConfig(eightSlot, 18294, join(dir, "cache"));
  const entry = cfg.models[0];
  assert.equal(entry.kv, "nvfp4");
  assert.equal(entry["max-context"], 1048576);
  assert.equal(entry["max-running"], 8);
  assert.equal(entry.spec, 16);
  assert.equal(entry.vision, "dynamic");
  assert.equal(entry["kv-resident"], "auto");
  assert.equal(entry.drafter, undefined);
});

test("museglimmer exposes native low/medium/high/xhigh reasoning efforts and maps fallbacks", () => {
  const profile = {
    model: { architecture: "museglimmer" },
    defaultEffort: "medium",
  };
  const info = thinkingInfo(profile);
  assert.equal(info.defaultEffort, "medium");
  assert.deepEqual(
    info.efforts.map((e) => e.id),
    ["low", "medium", "high", "xhigh"],
  );
  assert.deepEqual(thinkingPayload(profile, "low"), {
    reasoning_effort: "low",
    enable_thinking: true,
  });
  assert.deepEqual(thinkingPayload(profile, "xhigh"), {
    reasoning_effort: "xhigh",
    enable_thinking: true,
  });
  assert.deepEqual(thinkingPayload(profile, "max"), {
    reasoning_effort: "xhigh",
    enable_thinking: true,
  });
  assert.deepEqual(thinkingPayload(profile, "off"), {
    reasoning_effort: "low",
    enable_thinking: true,
  });
  assert.deepEqual(thinkingPayload(profile, "none"), {
    reasoning_effort: "low",
    enable_thinking: true,
  });
  assert.throws(
    () => thinkingPayload(profile, "bogus"),
    /Unsupported Basalt reasoning effort/,
  );
});

test("arrangePrefix supports museglimmer stable prefix caching", () => {
  const profile = { model: { architecture: "museglimmer" } };
  const input = {
    purpose: "chat",
    messages: [
      { role: "system", content: [{ type: "text", text: "Base prompt" }] },
      {
        role: "user",
        source: { kind: "user" },
        content: [{ type: "text", text: "Hello" }],
      },
      {
        role: "user",
        source: { kind: "runtime-context", form: "snapshot" },
        content: [{ type: "text", text: "OS: Linux" }],
      },
      {
        role: "user",
        source: { kind: "time-context", form: "snapshot" },
        content: [
          {
            type: "text",
            text: "Time sampled while preparing turn 1, step 1: 2026-12-27T02:00:00-08:00[America/Los_Angeles]\nBrowser time zone for this request: America/Los_Angeles. Interpret otherwise-unqualified dates and times in this zone.\nElapsed since the preceding model-visible message: unavailable.",
          },
        ],
      },
    ],
  };
  const arranged = arrangePrefix(profile, input);
  assert.equal(arranged.messages[1].role, "system");
  assert.match(arranged.messages[1].content[0].text, /OS: Linux/);
  assert.equal(
    arranged.messages[2].content[0].text,
    "Current time: 2026-12-27T02:00:00-08:00[America/Los_Angeles]",
  );
  assert.equal(arranged.messages[3].content[0].text, "Hello");
});

test("downloads catalog accepts jesdga/Muse-Glimmer-1.5-Basalt", async () => {
  assert.ok(repositories.includes("jesdga/Muse-Glimmer-1.5-Basalt"));
  const sha =
    "81e22de281e86879333edc91f5a0b1c9e0bbd98c58f9a6da013921260cab385e";
  const rev = "cc9927ff66a17699b784c3840ca2537e61a841d3";
  const packs = await listPacks("jesdga/Muse-Glimmer-1.5-Basalt", {
    fetcher: async () => ({
      ok: true,
      async json() {
        return {
          sha: rev,
          siblings: [
            {
              rfilename: "Muse-Glimmer-1.5-30B-NVFP4.basalt",
              size: 19310663680,
              lfs: { sha256: sha, size: 19310663680 },
            },
          ],
        };
      },
    }),
  });
  assert.equal(packs.length, 1);
  assert.equal(packs[0].sha256, sha);
});

test("museglimmer 8x shares one scheduler lease concurrently and releases cleanly", async (t) => {
  const dir = await temporary(t);
  const service = new BasaltService({ dataDir: dir }, () => {}, {
    runtimeStatus: async (root) => ({
      ready: true,
      version: "0.11.0-dsh.1214.5",
      root,
      libraryDirs: [],
      features: ["model-v3"],
    }),
  });
  t.after(() => service.dispose());
  await service.init();
  const model = await inspectModel(
    await museGlimmerPack(join(dir, "glimmer.basalt")),
  );
  const profile = validateProfile({
    ...newProfile(model),
    id: "glimmer-8x",
    maxRunning: 8,
    specWindow: 16,
  });
  service.profiles = [profile];

  let schedulerAcquires = 0;
  let schedulerReleases = 0;
  const fakeState = { port: 18294, active: 0, ready: true, logs: "" };
  service.startServer = async () => fakeState;
  service.scheduler = {
    async acquire(driver, signal) {
      schedulerAcquires++;
      const state = await driver.load(signal);
      return {
        state,
        signal,
        release() {
          schedulerReleases++;
        },
      };
    },
    async unload() {},
  };

  // Admit 8 concurrent requests + 1 queued 9th request.
  const leases = await Promise.all(
    Array.from({ length: 8 }, () => service.acquire("glimmer-8x")),
  );
  assert.equal(schedulerAcquires, 1);
  assert.equal(schedulerReleases, 0);

  let ninthAdmitted = false;
  const ninthPromise = service.acquire("glimmer-8x").then((lease) => {
    ninthAdmitted = true;
    return lease;
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(ninthAdmitted, false);

  // Releasing one slot admits the 9th without reacquiring the GPU lease.
  leases[0].release();
  const ninth = await ninthPromise;
  assert.equal(ninthAdmitted, true);
  assert.equal(schedulerAcquires, 1);
  assert.equal(schedulerReleases, 0);

  for (let i = 1; i < leases.length; i++) leases[i].release();
  assert.equal(schedulerReleases, 0);
  ninth.release();
  assert.equal(schedulerReleases, 1);

  // Cancellation of a queued request and session-title deferral under load.
  const active = await Promise.all(
    Array.from({ length: 8 }, () => service.acquire("glimmer-8x")),
  );
  try {
    assert.equal(schedulerAcquires, 2);
    const queuedAbort = new AbortController();
    const queuedReq = service.acquire("glimmer-8x", queuedAbort.signal);
    queuedAbort.abort(new Error("cancelled queued"));
    await assert.rejects(queuedReq, /cancelled queued/);

    const titleAbort = new AbortController();
    const titleReq = service.acquire(
      "glimmer-8x",
      titleAbort.signal,
      "session-title",
    );
    titleAbort.abort(new Error("cancelled title"));
    await assert.rejects(titleReq, (err) => {
      assert.equal(err?.name, "AbortError");
      assert.equal(err?.cause?.message, "cancelled title");
      return true;
    });
  } finally {
    for (const l of active) l.release();
  }
  assert.equal(schedulerReleases, 2);
});

test("museglimmer exportConfig/importConfig round-trip, save preservation, and BasaltAdapter.resolveModel", async (t) => {
  const dir = await temporary(t);
  const packPath = await museGlimmerPack(join(dir, "glimmer.basalt"));
  const model = await inspectModel(packPath);
  const profile = validateProfile({
    ...newProfile(model),
    id: "glimmer-8x",
    name: "8x - Muse Glimmer 1.5 30B NVFP4",
    maxRunning: 8,
    specWindow: 16,
    defaultEffort: "high",
    engineOptions: { "kv-resident": "auto", "kv-pool": "on", spec: 16 },
  });

  const signal = new AbortController().signal;
  const exported = await exportConfig(profile, signal);
  const imported = await importConfig(exported, dir, signal);
  assert.equal(imported.model.architecture, "museglimmer");
  assert.equal(imported.maxRunning, 8);
  assert.equal(imported.specWindow, 16);
  assert.equal(imported.kv, "nvfp4");
  assert.equal(imported.vision, true);
  assert.equal(imported.defaultEffort, "high");
  assert.deepEqual(imported.engineOptions, {
    "kv-resident": "auto",
    "kv-pool": "on",
    spec: 16,
  });

  const service = new BasaltService({ dataDir: dir });
  t.after(() => service.dispose());
  await service.init();
  service.profiles = [profile];
  await service.action("save", {
    profile: { ...profile, name: "8x - Muse Glimmer Updated" },
  });
  assert.equal(service.profile("glimmer-8x").maxRunning, 8);
  assert.deepEqual(service.profile("glimmer-8x").engineOptions, {
    "kv-resident": "auto",
    "kv-pool": "on",
    spec: 16,
  });

  const adapter = new BasaltAdapter({ get: () => undefined }, service);
  const listed = await adapter.listModels("basalt");
  assert.deepEqual(listed[0].inputModalities, ["text", "image"]);
  const resolved = await adapter.resolveModel("basalt", "glimmer-8x");
  assert.equal(resolved.reasoning.defaultEffort, "high");
  assert.deepEqual(
    resolved.reasoning.efforts.map((e) => e.id),
    ["low", "medium", "high", "xhigh"],
  );
  assert.equal(resolved.context.contextWindow, 1048576);
  assert.deepEqual(resolved.inputModalities, ["text", "image"]);
});
