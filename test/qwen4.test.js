import { defaultNvfp4Kv, manifest } from "../qwen4/lib/config.js";
import test from "node:test";
import { join, dirname } from "node:path";
import {
  mkdir,
  symlink,
  writeFile,
  readFile,
  realpath,
} from "node:fs/promises";
import assert from "node:assert/strict";
import { BasaltService } from "../lib/service.js";
import { temporary } from "./helpers.js";
import { thinkingInfo } from "../lib/thinking.js";
import { sampling } from "../qwen4/lib/reasoning.js";
import {
  basaltProfileAtResidency,
  checkpointKv,
  fixedCacheProfile,
} from "../qwen4/lib/config.js";
import {
  migrateNvfp4Pack,
  qwenFileEntries,
  qwenExportEntries,
  qwenPresetId,
  qwenProfiles,
  qwenRuntime,
  qwenImported,
} from "../lib/qwen4.js";
import { validateProfile } from "../lib/models.js";

test("Qwen4 migration preserves user profiles and removals on restart", async (t) => {
  const root = await temporary(t);
  const old = new BasaltService({ dataDir: root });
  await old.init();
  const before = old.profiles.slice(0, 3);
  before[0].name = "My existing model";
  await old.store.write("profiles", before);
  const settings = { ...old.settings };
  delete settings.qwen4PresetsVersion;
  await old.store.write("settings", settings);
  await old.dispose();
  const upgraded = new BasaltService({ dataDir: root });
  await upgraded.init();
  assert.deepEqual(upgraded.profiles.slice(0, 3), before);
  const qwen = upgraded.profiles.filter((p) => p.model.weights);
  assert.equal(qwen.length, 3);
  for (const p of qwen) {
    assert.equal(p.context, 1048576);
    const preset = qwenProfiles(upgraded.qwenModelRoot).find(
      (entry) => entry.id === p.id,
    );
    assert.equal(p.gpuKvPercent, preset.gpuKvPercent);
    assert.equal(
      p.kv,
      p.model.weights === "q8"
        ? "fp16"
        : p.id.endsWith("-kv")
          ? defaultNvfp4Kv
          : "nvfp4",
    );
    assert.equal(thinkingInfo(p).defaultEffort, "medium");
  }
  await upgraded.action("remove", { id: qwen[0].id });
  await upgraded.dispose();
  const reboot = new BasaltService({ dataDir: root });
  await reboot.init();
  assert.equal(reboot.profiles.length, 5);
  await reboot.dispose();
});

test("both model choices use the shared GPU lease and originals-only setup", async (t) => {
  const root = await temporary(t),
    calls = [];
  let exit;
  const proc = {
    exit: new Promise((done) => {
      exit = done;
    }),
  };
  const service = new BasaltService({ dataDir: root }, () => {}, {
    runtimeStatus: async () => {
      throw Error("wrong engine");
    },
    ensurePreset: async () => {
      throw Error("wrong model restorer");
    },
    qwenRuntime: (p) => ({
      append() {},
      prepare: async () => calls.push("prepare " + p.id),
      start: async () => ({ proc, port: 1111, apiKey: "private-fixture" }),
      dispose: async () => {
        exit();
        calls.push("stop " + p.id);
      },
    }),
  });
  await service.init();
  const q = service.profiles.find(
    (p) => p.model.weights === "nvfp4" && p.kv === "int8",
  );
  const nv = service.profiles.find(
    (p) => p.model.weights === "nvfp4" && p.kv === "nvfp4",
  );
  const a = await service.acquire(q.id);
  assert.equal(a.state.apiKey, "private-fixture");
  a.release();
  const b = await service.acquire(nv.id);
  b.release();
  await service.dispose();
  assert.ok(calls.indexOf("stop " + q.id) < calls.indexOf("stop " + nv.id));
  assert.equal(qwenFileEntries(q.model, true).length, 1);
  assert.equal(qwenFileEntries(nv.model, true).length, 1);
  assert.deepEqual(
    qwenFileEntries(nv.model, true, "dflash2").map((f) => f.role),
    ["model"],
  );
});

test("Qwen4 cache placement and per-turn samplers", () => {
  const [p] = qwenProfiles("/models");
  for (const registration of qwenProfiles("/models")) {
    for (const percent of [50, 80, 100]) {
      const expected = checkpointKv(registration.model.weights);
      assert.equal(
        validateProfile({ ...registration, kv: "k8v4", gpuKvPercent: percent })
          .kv,
        expected,
      );
      for (const mode of ["auto", "off", "mtp3", "dflash2"]) {
        const old = {
          engine: "basalt",
          options: { kv: "int8", spec: 0 },
          byGpuKvPercent: { [percent]: { kv: "q4_0", spec: 3 } },
        };
        const resolved = fixedCacheProfile(
          basaltProfileAtResidency(old, percent, mode),
          registration.model.weights,
        );
        assert.equal(resolved.options.kv, expected);
        assert.equal(resolved.options["qwen-kv-gpu-percent"], percent);
      }
    }
  }
  for (const v of [50, 80, 100])
    assert.equal(validateProfile({ ...p, gpuKvPercent: v }).gpuKvPercent, v);
  assert.throws(() => validateProfile({ ...p, gpuKvPercent: 75 }));
  assert.throws(() => validateProfile({ ...p, draftMode: "unknown" }));
  const preset = {
    engine: "basalt",
    options: { kv: "k8v4", spec: 0 },
    byGpuKvPercent: { 100: { kv: "int8", spec: 3, drafter: "mtp" } },
  };
  assert.equal(basaltProfileAtResidency(preset, 100).options.kv, "int8");
  const block = basaltProfileAtResidency(preset, 50, "dflash2");
  assert.equal(block.options.spec, 8);
  assert.equal(block.options["suffix-draft"], 0);
  const single = basaltProfileAtResidency(block, 50, "off");
  assert.equal(single.options.spec, 0);
  assert.equal(single.options.drafter, undefined);
  const mtp = basaltProfileAtResidency(block, 50, "mtp3");
  assert.equal(mtp.options.spec, 3);
  assert.equal(mtp.options.drafter, "mtp");
  assert.equal(mtp.options["suffix-draft"], undefined);
  const medium = sampling(
    { chat_template_kwargs: { thinking: false } },
    "medium",
    "basalt",
  );
  const unc = sampling({}, "uncensored", "basalt");
  assert.deepEqual({ ...medium, experimental_speed_projection: true }, unc);
  const uncHigh = sampling({}, "uncensored-high", "basalt");
  assert.equal(uncHigh.chat_template_kwargs.reasoning_effort, "xhigh");
  assert.equal(uncHigh.chat_template_kwargs.dsh_neutral, false);
  assert.equal(uncHigh.experimental_speed_projection, true);
  const uncHighLlama = sampling({}, "uncensored-high");
  assert.equal(uncHighLlama.chat_template_kwargs.reasoning_effort, "xhigh");
  assert.deepEqual(uncHighLlama.lora, [{ id: 0, scale: 1 }]);
  const off = sampling({}, "off", "basalt");
  assert.deepEqual(
    [
      off.temperature,
      off.top_p,
      off.top_k,
      off.min_p,
      off.presence_penalty,
      off.repetition_penalty,
    ],
    [0.7, 0.8, 20, 0, 1.5, 1],
  );
});

test("the maintainer download replaces the canonical old pack for both KV choices", () => {
  const profiles = qwenProfiles("/models").filter(
    (p) => p.model.weights === "nvfp4",
  );
  assert.equal(profiles.length, 2);
  for (const expected of profiles) {
    const old = structuredClone(expected);
    old.name = "My Qwen4";
    old.model.path = old.model.path.replace("/basalt/jesdga/", "/basalt/");
    old.model.size = 45371275429;
    const custom = structuredClone(old);
    custom.model.path = "/models/custom/Qwen4-35B-A3B-NVFP4.basalt";
    assert.equal(migrateNvfp4Pack(custom), false);
    assert.equal(migrateNvfp4Pack(old), true);
    assert.equal(migrateNvfp4Pack(old), false);
    assert.equal(old.name, "My Qwen4");
    assert.deepEqual(old.model, expected.model);
    assert.equal(old.model.size, 46176601478);
    assert.deepEqual(
      qwenFileEntries(old.model, true).map((f) => f.role),
      ["model"],
    );
    const medium = sampling({}, "medium", "basalt");
    const enabled = sampling({}, "uncensored", "basalt");
    assert.deepEqual(
      { ...enabled, experimental_speed_projection: false },
      medium,
    );
    assert.equal(enabled.experimental_speed_projection, true);
  }
});

test("the release removes the retired seeded Q8 picker entry on upgrade and restore", async (t) => {
  const root = await temporary(t);
  const service = new BasaltService({ dataDir: root });
  await service.init();
  const wanted = service.profiles.map((p) => p.id);
  const old = {
    ...service.profiles.at(-1),
    id: "qwen4-35b-a3b-q8-k-xl",
    kv: "fp16",
  };
  old.model = { ...old.model, weights: "q8" };
  await service.store.write("profiles", [...service.profiles, old]);
  await service.store.write("settings", {
    ...service.settings,
    qwen4PresetsVersion: 3,
  });
  await service.dispose();
  const updated = new BasaltService({ dataDir: root });
  await updated.init();
  assert.deepEqual(
    updated.profiles.map((p) => p.id),
    wanted,
  );
  await updated.restorePresets();
  assert.deepEqual(
    updated.profiles.map((p) => p.id),
    wanted,
  );
  await updated.dispose();
});

test("Qwen4 preset ids match profile ids for every target KV", () => {
  for (const profile of qwenProfiles("/models"))
    assert.equal(qwenPresetId(profile.model, profile.kv), profile.id);
});

test("Q8 retains its original all-GPU 1M FP16 cache and reports known capacity limits", async (t) => {
  const root = await temporary(t);
  const first = new BasaltService({ dataDir: root });
  await first.init();
  const q8 = first.profiles.find((p) => p.model.weights === "q8");
  assert.equal(q8.gpuKvPercent, 100);
  assert.equal(q8.kv, "fp16");
  assert.equal(q8.context, 1048576);
  assert.equal(q8.draftMode, "dflash2");
  const state = await first.state();
  assert.deepEqual(
    state.profiles.find((p) => p.id === q8.id).unavailableOnBlackwellLaptop24,
    [100],
  );
  await first.action("save", { profile: { id: q8.id, gpuKvPercent: 80 } });
  await first.dispose();
  const next = new BasaltService({ dataDir: root });
  await next.init();
  assert.equal(next.profile(q8.id).gpuKvPercent, 80);
  await next.action("remove", { id: q8.id });
  await next.restorePresets();
  assert.equal(next.profile(q8.id).gpuKvPercent, 100);
  await next.dispose();
});

test("Q8 first preparation and reopening keep the canonical assets and imported companions", async (t) => {
  for (const imported of [false, true]) {
    const root = await temporary(t);
    const profile = qwenProfiles(root).find((p) => p.model.weights === "q8");
    const parts = qwenFileEntries(profile.model, profile.vision, "dflash2");
    const service = {
      root,
      qwenModelRoot: root,
      settings: { coresKeptFree: 0, python: "python3.12" },
    };
    if (imported) {
      const source = join(root, "my-pack");
      await writeFile(source, "user weights");
      profile.model.path = source;
      profile.model.sourceFiles = { model: source };
    }
    const first = await qwenRuntime(profile, service);
    assert.equal(first.python, "python3.12");
    const home = imported
      ? join(root, "qwen4-links", profile.id, "current")
      : join(root, "Qwen4-35B-A3B");
    assert.equal(first.config.models, join(home, "unsloth"));
    assert.equal(first.config.nvModels, join(home, "basalt"));
    const config = join(first.config.nvModels, "DFlash2", "config.json");
    const dst = parts.map((p) =>
      join(
        p.role === "dflash2" ? first.config.nvModels : first.config.models,
        p.relative,
      ),
    );
    if (!imported)
      assert.deepEqual(
        dst,
        parts.map((p) => p.path),
      );
    for (const f of [...dst, config]) {
      if (imported && f === dst[0]) continue;
      await mkdir(dirname(f), { recursive: true });
      await writeFile(f, "downloaded");
    }
    await first.dispose();
    const next = await qwenRuntime(profile, service);
    assert.equal(next.config.nvModels, first.config.nvModels);
    for (const f of [...dst, config]) {
      if (imported && f === dst[0])
        assert.equal(await realpath(f), profile.model.path);
      else assert.equal(await readFile(f, "utf8"), "downloaded");
    }
    await next.dispose();
  }
});

test("Q8 Auto has no draft file and explicit MTP uses the NVFP4 companion", () => {
  const profile = qwenProfiles("/models").find((p) => p.model.weights === "q8");
  for (const mode of ["auto", "off", "mtp3", "mtp8", "dflash2"]) {
    const files = qwenFileEntries(profile.model, false, mode);
    assert.deepEqual(
      files.map((f) => f.role),
      [
        "model",
        "model-shard",
        ...(mode === "dflash2"
          ? ["dflash2"]
          : mode.startsWith("mtp")
            ? ["mtp-pack"]
            : []),
      ],
    );
    if (mode.startsWith("mtp"))
      assert.equal(files[2].path, qwenProfiles("/models")[0].model.path);
  }
  const legacy = qwenFileEntries(profile.model, false, "auto").map((f) => ({
    ...f,
    size: manifest.files.find((entry) => entry.path === f.relative).bytes,
  }));
  const model = qwenImported(
    "q8",
    [...legacy, { role: "draft", path: "ignored" }],
    false,
    "auto",
  );
  assert.equal(model.sourceFiles.draft, undefined);
});

test("registered Qwen profiles use the shared engine installer and preserve the original model settings", async (t) => {
  const root = await temporary(t);
  const { basaltCommand, basaltLoadLog } =
    await import("../qwen4/lib/basalt.js");
  const engine = join(root, "engine"),
    svc = {
      root,
      qwenModelRoot: root,
      settings: { coresKeptFree: 0, python: "python3.12" },
      ensureEngine: async () => ({
        ready: true,
        root: engine,
        libraryDirs: [],
        version: "0.7.3",
      }),
    };
  for (const p of qwenProfiles(root)) {
    const r = await qwenRuntime(p, svc);
    const session = join(root, p.id);
    let setup;
    r.job = (bin, args) => {
      setup = { bin, args };
      return { exit: Promise.resolve({ code: 0 }) };
    };
    await r.prepare();
    assert.equal(setup.bin, join(engine, ".venv/bin/python"));
    assert.equal(setup.args[setup.args.indexOf("--only") + 1], "model");
    assert.equal(setup.args[setup.args.indexOf("--managed-root") + 1], engine);
    assert.equal(setup.args.includes("--basalt-runtime"), false);
    const launch = await basaltCommand(
      r.config,
      engine,
      { binary: "bin/basalt", python: ".venv/bin/python" },
      session,
      3193,
      p.id,
    );
    const {
      models: [model],
    } = JSON.parse(await readFile(join(session, "config.json"), "utf8"));
    assert.equal(model.kv, p.kv);
    assert.equal(model["max-context"], p.context);
    assert.equal(model["qwen-kv-gpu-percent"], p.gpuKvPercent);
    assert.equal(model["preallocate-kv"], true);
    assert.equal(model["conversation-cache-disk-queue-mib"], 16384);
    assert.equal(model.drafter, "dflash2");
    assert.equal(model.spec, 8);
    assert.equal(launch.env.HOME, session);
    assert.ok(launch.args.includes(join(engine, "bin/basalt")));
    const folder = join(session, ".cache", "basalt", "model123");
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "engine.log"), "model ready");
    assert.equal(await basaltLoadLog(session), "model ready");
    await r.dispose();
  }
});

test("export includes the companions acquired after importing renamed Q8 shards", async (t) => {
  const { exportConfig, importConfig } =
    await import("../lib/config-transfer.js");
  const root = await temporary(t);
  const service = {
    root,
    qwenModelRoot: root,
    settings: { coresKeptFree: 0, python: "python3.12" },
  };
  const profile = qwenProfiles(root).find((p) => p.model.weights === "q8");
  const src = {
    model: join(root, "first.bin"),
    "model-shard": join(root, "second.bin"),
  };
  for (const [role, path] of Object.entries(src)) await writeFile(path, role);
  profile.model.path = src.model;
  profile.model.sourceFiles = src;
  profile.vision = true;
  const signal = new AbortController().signal;
  for (const draftMode of ["mtp8", "dflash2"]) {
    profile.draftMode = draftMode;
    const runtime = await qwenRuntime(profile, service);
    const parts = qwenFileEntries(profile.model, true, draftMode);
    for (const entry of parts.filter((p) => !src[p.role])) {
      const dest = join(
        entry.role === "projector"
          ? runtime.config.models
          : runtime.config.nvModels,
        entry.relative,
      );
      await mkdir(dirname(dest), { recursive: true });
      await writeFile(dest, entry.role);
    }
    await runtime.dispose();
    // A drive remount can make a second copy visible beside the renamed shards.
    // The private copy must remain usable for both setup and export.
    for (const part of parts.filter((p) => !src[p.role])) {
      await mkdir(dirname(part.path), { recursive: true });
      await writeFile(part.path, part.role);
    }
    const reopened = await qwenRuntime(profile, service);
    for (const part of qwenExportEntries(profile, service).filter(
      (p) => !src[p.role],
    )) {
      const folder =
        part.role === "projector"
          ? reopened.config.models
          : reopened.config.nvModels;
      assert.equal(part.path, join(folder, part.relative));
      assert.equal(await realpath(part.path), part.path);
    }
    await reopened.dispose();
    const manifest = await exportConfig(profile, signal, undefined, service);
    assert.deepEqual(
      manifest.files.map((f) => f.role),
      parts.map((p) => p.role),
    );
    assert.deepEqual(
      manifest.files.map((f) => f.size),
      parts.map((p) => p.role.length),
    );
    manifest.files.push({
      role: "draft",
      name: "obsolete.gguf",
      size: 997,
      id: "990",
      md5: "0".repeat(32),
    });
    // The tiny stand-ins reach checkpoint validation without requiring the retired draft.
    await assert.rejects(
      importConfig(manifest, root, signal),
      /Wrong size or missing Qwen4 model/,
    );
  }
});

test("legacy Qwen4 FP8 stays editable and never silently loads another precision", async (t) => {
  const { kvChoices } = await import("../lib/models.js");
  const root = await temporary(t);
  const service = new BasaltService({ dataDir: root });
  await service.init();
  const p = service.profiles.find((p) => p.model.weights === "nvfp4");
  p.kv = "fp8";
  await service.store.write("profiles", service.profiles);
  await service.dispose();
  const next = new BasaltService({ dataDir: root });
  await next.init();
  t.after(() => next.dispose());
  const old = next.profile(p.id);
  const { exportConfig } = await import("../lib/config-transfer.js");
  assert.throws(() => exportConfig(old), /Qwen4 FP8 cache is unavailable/);
  assert.equal(old.kv, "fp8");
  assert.deepEqual(kvChoices(old), ["int8", "nvfp4", "fp16"]);
  assert.throws(() => validateProfile(old), /Qwen4 FP8 cache is unavailable/);
  await assert.rejects(
    qwenRuntime(old, next),
    /Qwen4 FP8 cache is unavailable/,
  );
  assert.equal(
    next.profiles.find((p) => p.model.architecture === "deepseek41").kv,
    "fp8",
  );
  await next.action("save", { profile: { id: p.id, kv: "int8" } });
  assert.equal(next.profile(p.id).kv, "int8");
});

test("0.5.11 Q8 downloads survive offline upgrade, export and a later explicit import", async (t) => {
  for (const mode of ["dflash2", "mtp3"]) {
    const root = await temporary(t);
    const profile = qwenProfiles(root).find((p) => p.model.weights === "q8");
    profile.draftMode = mode;
    profile.vision = true;
    const service = {
      root,
      qwenModelRoot: root,
      settings: { coresKeptFree: 0 },
    };
    const prev = join(root, "qwen4-links", profile.id, "unsloth");
    const files = qwenFileEntries(profile.model, true, mode);
    const saved = files.map(({ role, relative }) =>
      join(
        prev,
        ["dflash2", "mtp-pack"].includes(role) ? "basalt" : "",
        relative,
      ),
    );
    for (const path of saved) {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, "original");
    }
    assert.deepEqual(
      qwenExportEntries(profile, service).map((p) => p.path),
      saved,
    );
    const runtime = await qwenRuntime(profile, service);
    const links = files.map(({ relative }, i) =>
      join(
        i === files.length - 1
          ? runtime.config.nvModels
          : runtime.config.models,
        relative,
      ),
    );
    assert.deepEqual(
      await Promise.all(links.map((path) => realpath(path))),
      saved,
    );
    await runtime.dispose();
    await mkdir(dirname(profile.model.path), { recursive: true });
    await writeFile(profile.model.path, "new");
    const next = await qwenRuntime(profile, service);
    assert.equal(await realpath(links[0]), profile.model.path);
    assert.equal(await readFile(saved[0], "utf8"), "original");
    assert.equal(
      qwenExportEntries(profile, service)[0].path,
      profile.model.path,
    );
    await next.dispose();
  }
});

test("Q8 upgrade ignores links to unrelated previous imports", async (t) => {
  const root = await temporary(t);
  const profile = qwenProfiles(root).find((p) => p.model.weights === "q8");
  const file = qwenFileEntries(profile.model, true)[0];
  const prior = join(root, "qwen4-links", profile.id, "unsloth", file.relative);
  await mkdir(dirname(prior), { recursive: true });
  await writeFile(join(root, "old"), "old weights");
  await symlink(join(root, "old"), prior);
  assert.equal(
    qwenExportEntries(profile, { root, qwenModelRoot: root })[0].path,
    file.path,
  );
});

test("renamed Q8 imports find installed companions after switching draft mode", async (t) => {
  const root = await temporary(t);
  const service = { root, qwenModelRoot: root, settings: { coresKeptFree: 0 } };
  const profile = qwenProfiles(root).find((p) => p.model.weights === "q8");
  const model = { ...profile.model };
  profile.model.path = join(root, "renamed.gguf");
  await writeFile(profile.model.path, "weights");
  const projector = qwenFileEntries(model, true, "off").find(
    (p) => p.role === "projector",
  );
  await mkdir(dirname(projector.path), { recursive: true });
  await writeFile(projector.path, "installed projector");
  profile.vision = true;
  for (const mode of ["mtp8", "dflash2"]) {
    profile.draftMode = mode;
    const companion = qwenFileEntries(model, true, mode).at(-1);
    await mkdir(dirname(companion.path), { recursive: true });
    await writeFile(companion.path, "installed");
    const runtime = await qwenRuntime(profile, service);
    assert.equal(
      await realpath(join(runtime.config.models, projector.relative)),
      projector.path,
    );
    assert.equal(
      await realpath(join(runtime.config.nvModels, companion.relative)),
      companion.path,
    );
    assert.equal(
      qwenExportEntries(profile, service).at(-1).path,
      companion.path,
    );
    await runtime.dispose();
  }
});

test("all pinned Qwen files are reused from the shared library when an import is incomplete", async (t) => {
  const root = await temporary(t);
  const service = {
    root,
    qwenModelRoot: join(root, "library"),
    settings: { coresKeptFree: 0 },
  };
  for (const location of ["renamed", "relocated"]) {
    for (const preset of qwenProfiles(service.qwenModelRoot)) {
      const profile = qwenProfiles(join(root, "drive")).find(
        (p) => p.id === preset.id,
      );
      profile.id += location;
      if (location === "renamed")
        profile.model.path = join(root, "renamed.bin");
      for (const mode of ["off", "mtp8", "dflash2"]) {
        profile.draftMode = mode;
        profile.vision = true;
        const shared = qwenFileEntries(preset.model, true, mode);
        for (const { path, role } of shared) {
          await mkdir(dirname(path), { recursive: true });
          await writeFile(path, role);
        }
        const expected = shared.map((f) => f.path);
        assert.deepEqual(
          qwenExportEntries(profile, service).map((f) => f.path),
          expected,
        );
        const runtime = await qwenRuntime(profile, service);
        for (const part of shared) {
          const nv =
            profile.model.weights === "nvfp4" ||
            ["mtp-pack", "dflash2"].includes(part.role);
          const path = join(
            nv ? runtime.config.nvModels : runtime.config.models,
            part.relative,
          );
          assert.equal(await realpath(path), part.path);
        }
        await runtime.dispose();
        if (profile.model.weights === "nvfp4") break;
      }
    }
  }
});
