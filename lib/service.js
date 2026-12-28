import { acquirePair } from "./dual-lease.js";
import { placementFor, bindWorkers } from "./hybrid-cpu.js";
import {
  qwenTargetKv,
  migrateNvfp4Pack,
  isQwen4,
  qwenProfiles,
  qwenRoot,
  qwenRuntime,
  qwenUnavailableOnLaptop,
} from "./qwen4.js";
import { exportConfig, importConfig } from "./config-transfer.js";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { access, mkdir, readFile, rm } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { defaultDiskCacheQueueMiB } from "./conversation-cache.js";
import { Store } from "./store.js";
import {
  projectionConfig,
  projectionFor,
  supportsAdapter,
} from "./projection.js";
import {
  defaultProfiles,
  ensurePreset,
  managedPackPath,
  presetOptions,
} from "./presets.js";
import {
  cpuBudget,
  cpuLaunch,
  reservedCpuSet,
  workerCapacity,
} from "./cpu-set.js";
import {
  inspectModel,
  newProfile,
  scanModels,
  serverConfig,
  kvChoices,
  needsMetadata,
  normalizeFlashProfile,
  validateProfile,
  requireSingleGpu,
} from "./models.js";
import {
  memoryOptions,
  prepareRuntime,
  runtimePaths,
  runtimeStatus,
  engineVersion,
} from "./runtime.js";
import { signalGroup, terminate } from "./process.js";
import { listPacks, downloadPack } from "./downloads.js";
import { describeNativeVideo } from "./video.js";

export class BasaltService {
  constructor(config = {}, changed = () => {}, dependencies = {}) {
    this.onProcessExit = () => {
      for (const state of this.servers.values()) {
        try {
          signalGroup(state.child, "SIGKILL");
        } catch {
          /* Best-effort cleanup on host exit. */
        }
      }
      for (const qwen of this.qwenRuntimes.values()) {
        for (const proc of qwen.tasks || []) {
          try {
            proc.kill?.("SIGKILL");
          } catch {
            /* Best-effort cleanup on host exit. */
          }
        }
      }
    };
    process.once("exit", this.onProcessExit);
    this.root = resolve(
      config.dataDir ||
        process.env.DSH_BASALT_HOME ||
        join(process.env.DSH_HOME || join(homedir(), ".dsh"), "dsh-basalt"),
    );
    this.explicitModelRoot = !!config.modelDir;
    this.modelRoot = resolve(
      config.modelDir ||
        process.env.DSH_BASALT_MODEL_DIR ||
        join(this.root, "models"),
    );
    this.store = new Store(this.root);
    this.changed = changed;
    this.shutdown = new AbortController();
    this.requestTail = Promise.resolve();
    this.loadTail = Promise.resolve();
    this.servers = new Map();
    this.qwenRuntimes = new Map();
    this.makeQwenRuntime = dependencies.qwenRuntime || qwenRuntime;
    this.answering = 0;
    this.apiKey = randomBytes(32).toString("hex");
    this.spawn = dependencies.spawn || spawn;
    this.fetch = dependencies.fetch || fetch;
    this.prepareRuntime = dependencies.prepareRuntime || prepareRuntime;
    this.runtimeStatus = dependencies.runtimeStatus || runtimeStatus;
    this.ensurePreset = dependencies.ensurePreset || ensurePreset;
    this.inspectModel = dependencies.inspectModel || inspectModel;
    this.hasFfmpegLibs = dependencies.hasFfmpegLibs;
  }
  modelCapabilities(id) {
    const p = this.profiles.find((x) => x.id === id);
    if (!p) return undefined;
    return {
      provider: "basalt",
      model: id,
      vision: Boolean(p.vision),
      nativeVideo: describeNativeVideo(p, {
        state: this.servers.get(id),
        hasFfmpegLibs: this.hasFfmpegLibs,
      }),
    };
  }
  async init() {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const managed = join(this.root, "runtime", "v" + engineVersion);
    this.settings = await this.store.read("settings", null);
    if (!this.settings) {
      this.settings = {
        runtimeDir: managed,
        coresKeptFree: Math.min(2, cpuBudget(0).available - 1),
        python: await defaultPython(),
        modelDir: this.modelRoot,
      };
      await this.store.write("settings", this.settings);
    } else {
      if (
        this.settings.modelDir &&
        !process.env.DSH_BASALT_MODEL_DIR &&
        !this.explicitModelRoot
      )
        this.modelRoot = this.settings.modelDir;
      // Receipts identify plugin-built historical versions even on an external drive.
      const receipt =
        this.settings.runtimeDir &&
        (await readFile(
          join(this.settings.runtimeDir, "dsh-engine.json"),
          "utf8",
        ).catch((err) => {
          if (err.code !== "ENOENT") throw err;
        }));
      let saved;
      try {
        const parsed = JSON.parse(receipt || "null");
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
          saved = parsed;
      } catch {
        // A partial install has no usable receipt. The setup path can repair it.
      }
      if (
        (!saved &&
          this.settings.runtimeDir === join(this.root, "runtime", "v0.7.2")) ||
        (saved?.version === "0.7.2" &&
          saved.nativeSha256 ===
            "b403c459bf59dcb860935823f71df843417702608a07fbc3da99bff350891790") ||
        (saved?.version === "0.5.5" &&
          saved.nativeSha256 ===
            "baa96702f7b458727a2b5cf600b8f52b0dd97a1aa0826760371edc871af0c2e3") ||
        (saved?.version === "0.11.0-dsh.1214.1" &&
          saved.nativeSha256 ===
            "1b726793226fe7db5e9d8f99bab3e889dba21da9881f79a782a26559e0ae3b8b") ||
        (saved?.version === "0.11.0-dsh.1214.2" &&
          saved.nativeSha256 ===
            "75891c1e62be058cdfbd208603aa4f55081aa22c452a17e674fcd297a9ca1d19") ||
        (saved?.version === "0.11.0-dsh.1214.3" &&
          saved.nativeSha256 ===
            "ffd3415f266f4c362c58c771a45f53076034e7ef660f82550c71b2ab910d74e8") ||
        (saved?.version === "0.11.0-dsh.1214.4" &&
          saved.nativeSha256 ===
            "a8e88565484e2bd43b016cdec8c93851d9565610fa3752d9aaccdc474c77939e")
      ) {
        const nextRuntimeDir =
          saved?.version &&
          this.settings.runtimeDir &&
          basename(this.settings.runtimeDir) === "v" + saved.version
            ? join(dirname(this.settings.runtimeDir), "v" + engineVersion)
            : managed;
        this.settings = { ...this.settings, runtimeDir: nextRuntimeDir };
        await this.store.write("settings", this.settings);
      }
    }
    const explicit = this.explicitModelRoot || process.env.DSH_BASALT_MODEL_DIR;
    const previousQwenRoot =
      this.settings.qwenModelRoot ||
      qwenRoot(
        this.settings.modelDir || this.modelRoot,
        this.settings.modelDir &&
          resolve(this.settings.modelDir) !== join(this.root, "models"),
      );
    this.qwenModelRoot = explicit ? this.modelRoot : previousQwenRoot;
    this.profiles = await this.store.read("profiles", null);
    if (this.profiles === null) {
      this.profiles = defaultProfiles(this.modelRoot, this.qwenModelRoot);
      await this.store.write("profiles", this.profiles);
    }
    const previousRoot = this.settings.modelDir || join(this.root, "models");
    let metadataUpdated = false;
    if ((this.settings.qwen4PresetsVersion ?? 0) < 3) {
      const added = qwenProfiles(this.qwenModelRoot).filter(
        (p) =>
          (!this.settings.qwen4PresetsVersion ||
            (p.model.weights === "nvfp4" && p.kv !== "nvfp4")) &&
          !this.profiles.some((v) => v.id === p.id),
      );
      this.profiles.push(...added);
      metadataUpdated = added.length > 0;
    }
    {
      const beforeDedupe = this.profiles.length;
      const seen = new Set();
      this.profiles = this.profiles.filter((p) => {
        if (seen.has(p.id)) return false;
        seen.add(p.id);
        return true;
      });
      metadataUpdated ||= this.profiles.length !== beforeDedupe;
    }
    if ((this.settings.qwen4PresetsVersion ?? 0) < 5) {
      const added = qwenProfiles(this.qwenModelRoot).filter(
        (p) =>
          p.model.weights === "q8" && !this.profiles.some((v) => v.id === p.id),
      );
      this.profiles.push(...added);
      metadataUpdated ||= added.length > 0;
    }
    for (const profile of this.profiles)
      if (migrateNvfp4Pack(profile)) metadataUpdated = true;
    if (
      resolve(previousRoot) !== this.modelRoot ||
      previousQwenRoot !== this.qwenModelRoot
    ) {
      const old = defaultProfiles(previousRoot, previousQwenRoot);
      const replacements = defaultProfiles(this.modelRoot, this.qwenModelRoot);
      for (const [index, template] of old.entries()) {
        const saved = this.profiles.find((p) => p.id === template.id);
        if (
          saved &&
          saved.model.path === managedPackPath(previousRoot, template, saved)
        ) {
          saved.model.path = managedPackPath(
            this.modelRoot,
            replacements[index],
            saved,
          );
          metadataUpdated = true;
        }
      }
    }
    for (const profile of this.profiles) {
      if (profile.diskCacheQueueMiB === undefined) {
        profile.diskCacheQueueMiB = defaultDiskCacheQueueMiB;
        metadataUpdated = true;
      }
      if (isQwen4(profile.model) && profile.kv !== qwenTargetKv(profile)) {
        profile.kv = qwenTargetKv(profile);
        metadataUpdated = true;
      }
      if (needsMetadata(profile.model)) {
        // The model drive may be offline at startup. Retry before model preparation.
        const current = await this.inspectModel(profile.model.path).catch(
          () => undefined,
        );
        if (
          current &&
          current.architecture === profile.model.architecture &&
          current.size === profile.model.size
        ) {
          profile.model = current;
          metadataUpdated = true;
        }
      }
      if (normalizeFlashProfile(profile, !this.settings.profileBudgetsVersion))
        metadataUpdated = true;
      validateProfile(profile, { allowOffline: true });
    }
    if (metadataUpdated) await this.store.write("profiles", this.profiles);
    if (
      this.settings.modelDir !== this.modelRoot ||
      this.settings.qwenModelRoot !== this.qwenModelRoot ||
      (this.settings.qwen4PresetsVersion ?? 0) < 5 ||
      !this.settings.profileBudgetsVersion
    ) {
      this.settings = {
        ...this.settings,
        modelDir: this.modelRoot,
        qwen4PresetsVersion: 5,
        profileBudgetsVersion: 1,
        qwenModelRoot: this.qwenModelRoot,
      };
      await this.store.write("settings", this.settings);
    }
    const available = cpuBudget(0).available;
    if (
      Number.isInteger(this.settings.coresKeptFree) &&
      this.settings.coresKeptFree >= available
    )
      this.settings.coresKeptFree = available - 1;
    cpuBudget(this.settings.coresKeptFree);
  }
  profile(id) {
    const profile = this.profiles.find((p) => p.id === id);
    if (!profile) throw new Error("Saved Basalt model not found");
    return profile;
  }
  async ensureEngine({ signal = this.shutdown.signal, onData } = {}) {
    signal.throwIfAborted();
    let status = await this.runtimeStatus(this.settings.runtimeDir);
    if (!status.ready) {
      status = await this.prepareRuntime(this.settings.runtimeDir, {
        python: this.settings.python,
        signal,
        onData,
      });
      if (!status.ready) throw new Error(status.error);
    }
    signal.throwIfAborted();
    return status;
  }
  async ensureReady(
    profile,
    { signal = this.shutdown.signal, onData, verify = false } = {},
  ) {
    signal.throwIfAborted();
    requireSingleGpu(profile.gpu);
    if (isQwen4(profile.model)) {
      let runtime = this.qwenRuntimes.get(profile.id);
      if (!runtime) {
        runtime = await this.makeQwenRuntime(profile, this);
        this.qwenRuntimes.set(profile.id, runtime);
      }
      const append = runtime.append;
      if (onData)
        runtime.append = (data) => {
          append(data);
          onData(data);
        };
      const cancel = () => {
        void runtime.dispose();
      };
      signal.addEventListener("abort", cancel, { once: true });
      try {
        await runtime.prepare({ verify });
        signal.throwIfAborted();
        return { qwenRuntime: runtime, ready: true };
      } catch (error) {
        this.qwenRuntimes.delete(profile.id);
        await runtime.dispose();
        throw error;
      } finally {
        signal.removeEventListener("abort", cancel);
        runtime.append = append;
      }
    }
    const status = profile.runtimeDir
      ? await this.runtimeStatus(profile.runtimeDir)
      : await this.ensureEngine({ signal, onData });
    if (!status.ready)
      throw new Error(status.error || "Saved runtime unavailable");
    if (
      profile.engineOptions?.["deepseek-engram-gguf"] &&
      !status.features?.includes("deepseek-external-engram")
    )
      throw new Error("This profile needs the external-Engram runtime");
    let restored = false;
    if (needsMetadata(profile.model)) {
      const current = await this.inspectModel(profile.model.path).catch(
        async (err) => {
          if (err.code !== "ENOENT") throw err;
          // Rebuild only a managed, canonical pack. Never replace an imported file.
          const template = defaultProfiles(
            this.modelRoot,
            this.qwenModelRoot,
          ).find(
            (p) =>
              p.id === profile.id &&
              p.model.path === profile.model.path &&
              p.model.architecture === profile.model.architecture &&
              p.model.size === profile.model.size,
          );
          if (!template) throw err;
          await this.ensurePreset(template, this, { signal, onData, verify });
          restored = true;
          return this.inspectModel(profile.model.path);
        },
      );
      if (
        current.architecture !== profile.model.architecture ||
        current.size !== profile.model.size
      )
        throw new Error(
          "Model pack changed; remove its profile and import it again",
        );
      const upgraded = { ...profile, model: current };
      normalizeFlashProfile(upgraded, false);
      validateProfile(upgraded);
      await this.store.write(
        "profiles",
        this.profiles.map((p) => (p.id === profile.id ? upgraded : p)),
      );
      Object.assign(profile, upgraded);
      this.changed();
    }
    if (!restored)
      await this.ensurePreset(profile, this, { signal, onData, verify });
    return status;
  }
  async restorePresets() {
    const added = defaultProfiles(this.modelRoot, this.qwenModelRoot).filter(
      (p) => !this.profiles.some((existing) => existing.id === p.id),
    );
    if (!added.length) return;
    const all = [...this.profiles, ...added];
    await this.store.write("profiles", all);
    this.profiles = all;
    this.changed();
  }
  async state() {
    return {
      profiles: this.profiles.map((p) => ({
        ...p,
        kvChoices: kvChoices(p),
        ...(isQwen4(p.model)
          ? {
              unavailableOnBlackwellLaptop24: qwenUnavailableOnLaptop(
                p.model,
                p.kv,
              ),
            }
          : {}),
        running: !!this.servers.get(p.id)?.ready,
        active: this.servers.get(p.id)?.active || 0,
      })),
      settings: this.settings,
      cpuBudget: cpuBudget(this.settings.coresKeptFree),
      runtime: await this.runtimeStatus(this.settings.runtimeDir),
      architectures: (await import("./models.js")).architectures,
      job: this.job && { ...this.job },
      sharedScheduler: !!this.scheduler,
      logs: [...this.servers].map(([id, s]) => ({ id, text: s.logs })),
    };
  }
  busy() {
    return this.job?.status === "running";
  }
  assertIdle() {
    this.shutdown.signal.throwIfAborted();
    if (this.answering || this.busy())
      throw new Error("Wait for the active request or setup to finish");
  }
  async action(action, payload = {}) {
    if (action === "state") return this.state();
    if (action === "catalog")
      return listPacks(payload.repo, { signal: this.shutdown.signal });
    if (action === "cancel-job") {
      this.jobController?.abort(new Error("Cancelled by user"));
      await this.jobPromise;
      return { ok: true };
    }
    if (action === "start") {
      const lease = await this.acquire(payload.id);
      lease.release();
      return { ready: true };
    }
    // Serialize management writes; generation rejects while a management action is changing files.
    if (this.mutating)
      throw new Error("Another Basalt setting is being applied");
    this.assertIdle();
    this.mutating = true;
    try {
      if (action === "export-config" || action === "import-config") {
        const job = (this.job = {
          kind: action,
          status: "running",
          log: "Checking model files…",
          error: "",
        });
        this.jobController = new AbortController();
        const signal = AbortSignal.any([
          this.shutdown.signal,
          this.jobController.signal,
        ]);
        const report = (message) => {
          job.log = message;
        };
        this.jobPromise = (async () => {
          if (action === "export-config") {
            job.result = await exportConfig(
              this.profile(payload.id),
              signal,
              report,
              this,
            );
          } else {
            const profile = await importConfig(
              payload.config,
              payload.root,
              signal,
              report,
            );
            const profiles = [...this.profiles, profile];
            await this.store.write("profiles", profiles);
            this.profiles = profiles;
            this.changed();
          }
          job.status = "complete";
          job.log =
            action === "export-config"
              ? "Config ready to download."
              : "Profile imported.";
        })().catch((error) => {
          job.status = signal.aborted ? "cancelled" : "failed";
          job.error = error.message;
        });
      } else if (action === "settings") {
        cpuBudget(payload.coresKeptFree);
        const settings = {
          ...this.settings,
          coresKeptFree: payload.coresKeptFree,
        };
        if (payload.runtimeDir !== undefined) {
          if (
            typeof payload.runtimeDir !== "string" ||
            !payload.runtimeDir.trim()
          )
            throw new Error("Runtime folder is required");
          settings.runtimeDir = resolve(payload.runtimeDir);
        }
        if (payload.python !== undefined) {
          if (typeof payload.python !== "string" || !payload.python.trim())
            throw new Error("Python executable is required");
          settings.python = payload.python;
        }
        await this.stopAll();
        await this.store.write("settings", settings);
        this.settings = settings;
      } else if (action === "setup") {
        await this.stopAll();
        const job = (this.job = { status: "running", log: "", error: "" });
        this.jobController = new AbortController();
        this.jobPromise = this.prepareRuntime(this.settings.runtimeDir, {
          python: this.settings.python,
          signal: AbortSignal.any([
            this.shutdown.signal,
            this.jobController.signal,
          ]),
          onData: (data) => {
            job.log = (job.log + data).slice(-16000);
          },
        })
          .then((result) => {
            if (!result.ready) throw new Error(result.error);
            job.status = "complete";
          })
          .catch((error) => {
            job.status = "failed";
            job.error = error.message;
          });
      } else if (action === "download") {
        // Re-read the pinned upstream identity, rather than trusting a browser-supplied digest.
        const pack = (
          await listPacks(payload.repo, { signal: this.shutdown.signal })
        ).find((p) => p.file === payload.file);
        if (!pack) throw new Error("This official model pack was not found");
        const job = (this.job = {
          status: "running",
          log: "Downloading " + pack.file,
          error: "",
        });
        this.jobController = new AbortController();
        this.jobPromise = downloadPack(pack, join(this.root, "models"), {
          signal: AbortSignal.any([
            this.shutdown.signal,
            this.jobController.signal,
          ]),
          onProgress: (progress) => {
            job.progress = progress;
          },
        })
          .then(async (path) => {
            const model = await inspectModel(path);
            const profile = newProfile(model);
            const profiles = [...this.profiles, profile];
            await this.store.write("profiles", profiles);
            this.profiles = profiles;
            job.status = "complete";
            this.changed();
          })
          .catch((error) => {
            job.status = "failed";
            job.error = error.message;
          });
      } else if (action === "scan") {
        return await scanModels(payload.path, { signal: this.shutdown.signal });
      } else if (action === "import") {
        const model = await inspectModel(payload.path);
        const existing = this.profiles.find((p) => p.model.path === model.path);
        if (existing) return existing;
        const profile = newProfile(model);
        const profiles = [...this.profiles, profile];
        await this.store.write("profiles", profiles);
        this.profiles = profiles;
        return profile;
      } else if (action === "save") {
        const old = this.profile(payload.profile?.id);
        const keys = [
          "name",
          "context",
          "kv",
          "gpu",
          "vision",
          "diskCacheMiB",
          "diskCacheQueueMiB",
          "ramCacheMiB",
          "vramReserveMiB",
          ...(isQwen4(old.model) ? ["gpuKvPercent", "draftMode"] : []),
          "answerRoom",
          "residentBudgetGiB",
          "ramReserveMiB",
          "specWindow",
          "drafter",
          "draftExperts",
          "maxRunning",
          "kvResident",
          "expertProfile",
          "engineOptions",
          "cpuSet",
        ];
        const profile = validateProfile({
          ...old,
          ...Object.fromEntries(
            keys.map((k) => [k, payload.profile[k] ?? old[k]]),
          ),
        });
        await this.unload(old.id);
        const profiles = this.profiles.map((p) =>
          p.id === profile.id ? profile : p,
        );
        await this.store.write("profiles", profiles);
        this.profiles = profiles;
      } else if (action === "remove") {
        this.profile(payload.id);
        await this.unload(payload.id);
        const profiles = this.profiles.filter((p) => p.id !== payload.id);
        await this.store.write("profiles", profiles);
        this.profiles = profiles;
      } else if (action === "stop") {
        await this.unload(payload.id);
      } else if (action === "purge-cache") {
        this.profile(payload.id);
        await this.unload(payload.id);
        await rm(join(this.root, "cache", payload.id), {
          recursive: true,
          force: true,
        });
      } else throw new Error("Unknown Basalt action");
      return { ok: true };
    } finally {
      this.mutating = false;
      this.changed();
    }
  }
  driver(id, prepared) {
    const p = this.profile(id);
    return {
      key: "basalt:" + id,
      name: p.name,
      gpu: p.gpu,
      fingerprint: JSON.stringify([p, this.settings]),
      load: (signal) => this.startServer(id, signal, prepared),
      unload: () => this.stopLocal(id, { force: true }),
      busy: () => !!this.servers.get(id)?.active,
    };
  }
  async acquire(
    id,
    signal = this.shutdown.signal,
    purpose,
    { steered = false } = {},
  ) {
    const p = this.profiles.find((item) => item.id === id);
    const deepseekMulti =
      [2, 4].includes(p?.maxRunning) &&
      p.model?.architecture === "deepseek41" &&
      p.engineOptions?.["kv-pool"] === true;
    const qwenMulti =
      Number.isInteger(p?.maxRunning) &&
      p.maxRunning >= 2 &&
      p.model?.architecture === "qwen4exp" &&
      p.engineOptions?.["cvec-decode-only"] !== true;
    const museglimmerMulti =
      Number.isInteger(p?.maxRunning) &&
      p.maxRunning >= 2 &&
      p.model?.architecture === "museglimmer";
    if (deepseekMulti || qwenMulti || museglimmerMulti) {
      const key = qwenMulti ? `${id}:cvec=${steered ? 1 : 0}` : id;
      return acquirePair(
        this,
        id,
        signal,
        (s) => this.acquireExclusive(id, s),
        purpose === "session-title",
        p.maxRunning,
        key,
      );
    }
    this.openPair = null;
    return this.acquireExclusive(id, signal);
  }
  async acquireExclusive(id, signal) {
    if (this.busy() || this.mutating)
      throw new Error("Wait for Basalt setup or settings to finish");
    const previous = this.requestTail;
    let finish, admission, abort;
    const turn = new Promise((resolve) => {
      finish = resolve;
    });
    this.requestTail = previous.then(() => turn);
    this.answering++;
    const cancelled = new Promise((_, reject) => {
      abort = () => reject(signal.reason || new Error("Cancelled"));
      signal.addEventListener("abort", abort, { once: true });
    });
    try {
      signal.throwIfAborted();
      await Promise.race([previous, cancelled]);
      signal.throwIfAborted();
      const loading = this.loadTail.then(async () => {
        signal.throwIfAborted();
        const prepared = await this.ensureReady(this.profile(id), { signal });
        admission = this.scheduler
          ? await this.scheduler.acquire(this.driver(id, prepared), signal)
          : {
              state: await this.startServer(id, signal, prepared),
              signal,
              release() {},
            };
        return admission.state;
      });
      this.loadTail = loading.then(
        () => {},
        () => {},
      );
      const state = await loading;
      state.active++;
      let released = false;
      return {
        state,
        signal: admission.signal || signal,
        release: () => {
          if (released) return;
          released = true;
          state.active--;
          this.answering--;
          try {
            admission.release();
          } finally {
            finish();
          }
        },
      };
    } catch (error) {
      this.answering--;
      try {
        admission?.release();
      } finally {
        finish();
      }
      throw error;
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }
  async startServer(id, signal, prepared) {
    signal.throwIfAborted();
    if (this.servers.get(id)?.ready) return this.servers.get(id);
    for (const other of this.servers.keys())
      if (other !== id) await this.stopLocal(other);
    const p = this.profile(id);
    const status = prepared || (await this.ensureReady(p, { signal }));
    if (status.qwenRuntime) {
      const qwen = status.qwenRuntime;
      const loaded = await qwen.start(signal);
      const state = {
        port: loaded.port,
        apiKey: loaded.apiKey,
        active: 0,
        ready: true,
        get logs() {
          return qwen.log;
        },
      };
      this.servers.set(id, state);
      loaded.proc.exit.then(() => {
        state.ready = false;
      });
      return state;
    }
    const current = await this.inspectModel(p.model.path);
    if (
      current.architecture !== p.model.architecture ||
      current.size !== p.model.size ||
      (p.model.packId && current.packId !== p.model.packId)
    )
      throw new Error(
        "Model pack changed; remove its profile and import it again",
      );
    const needed = new Set(current.requiredEngineFeatures || []);
    const proj = projectionFor(current);
    const useAdapter = supportsAdapter({ ...p, model: current });
    if (useAdapter && proj?.requiredFeature) needed.add(proj.requiredFeature);
    if (
      useAdapter &&
      current.architecture === "deepseek41" &&
      proj?.kind !== "lora" &&
      (proj?.decodeOnly || p.engineOptions?.["cvec-decode-only"] === true)
    )
      needed.add("deepseek-neutral-prefill");
    if (current.formatVersion === 3) needed.add("model-v3");
    if (current.parts) needed.add("split-pack");
    const missing = [...needed].filter(
      (key) => !status.features?.includes(key),
    );
    if (missing.length)
      throw new Error(
        "This pack needs the custom Basalt runtime (" +
          missing.join(", ") +
          ")",
      );
    const port = await freePort();
    const cache = join(this.root, "cache", id);
    await mkdir(cache, { recursive: true, mode: 0o700 });
    const config = new Store(join(this.root, "configs"));
    const memory = memoryOptions(p.model.architecture);
    const server = serverConfig(
      p,
      port,
      cache,
      {
        ...presetOptions(
          p,
          this.modelRoot,
          workerCapacity(this.settings.coresKeptFree),
        ),
        ...(useAdapter
          ? await projectionConfig(current, p, {
              adapterDir: join(this.root, "adapters"),
              signal,
            })
          : {}),
      },
      memory,
    );
    const entry = server.models[0];
    if (entry["pool-workers"])
      entry["pool-workers"] = Math.min(
        entry["pool-workers"],
        Math.max(1, workerCapacity(this.settings.coresKeptFree) - 1),
      );
    await config.write(id, server);
    const runtime = runtimePaths(p.runtimeDir || this.settings.runtimeDir);
    const command = cpuLaunch(
      runtime.executable,
      [
        "serve",
        "--python",
        runtime.python,
        "--config",
        join(this.root, "configs", id + ".json"),
        "--api-key",
        this.apiKey,
      ],
      placementFor(p, this.settings.coresKeptFree).mask,
    );
    const child = this.spawn(command.executable, command.args, {
      cwd: runtime.root,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        DSH_DEEPSEEK_KV_2G:
          p.model?.architecture === "deepseek41" &&
          p.maxRunning === 4 &&
          p.engineOptions?.["kv-pool"] === true
            ? "1"
            : "0",
        LD_LIBRARY_PATH: [
          ...(status.libraryDirs || []),
          process.env.LD_LIBRARY_PATH || "",
        ]
          .filter(Boolean)
          .join(":"),
      },
    });
    const state = { child, port, active: 0, ready: false, logs: "" };
    this.servers.set(id, state);
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (data) => {
        state.logs = (state.logs + data.toString()).slice(-16000);
      });
    child.on("error", (error) => {
      state.error = error;
    });
    child.on("exit", () => {
      state.ready = false;
      state.exited = true;
    });
    const headers = { Authorization: "Bearer " + this.apiKey };
    try {
      const deadline = Date.now() + 30 * 60 * 1000;
      while (Date.now() < deadline) {
        signal.throwIfAborted();
        if (state.error || state.exited || child.exitCode !== null)
          throw (
            state.error ||
            new Error("Basalt exited while loading: " + state.logs.slice(-4000))
          );
        try {
          const response = await this.fetch(
            `http://127.0.0.1:${port}/v1/models`,
            {
              headers,
              signal: AbortSignal.any([signal, AbortSignal.timeout(1500)]),
            },
          );
          if (
            response.ok &&
            (await response.json()).data?.some(
              (m) => m.id === id && m.status?.value === "loaded",
            )
          ) {
            if (placementFor(p, this.settings.coresKeptFree).fixed) {
              try {
                await bindWorkers(runtime.python, child, p.cpuSet);
              } catch (err) {
                state.error = err;
                throw err;
              }
            }
            try {
              const propsRes = await this.fetch(
                `http://127.0.0.1:${port}/props`,
                {
                  headers,
                  signal: AbortSignal.any([signal, AbortSignal.timeout(1500)]),
                },
              );
              if (propsRes.ok) {
                const props = await propsRes.json();
                if (typeof props?.modalities?.video === "boolean") {
                  state.videoSupported = props.modalities.video;
                }
                if (Array.isArray(props?.basalt?.capabilities)) {
                  state.capabilities = props.basalt.capabilities;
                }
              }
            } catch {
              // Non-fatal: older runtimes or busy servers fall back to static detection.
            }
            state.ready = true;
            return state;
          }
        } catch (error) {
          if (signal.aborted) throw error;
        }
        await delay(250, undefined, { signal });
      }
      throw new Error(
        "Basalt did not finish loading within 30 minutes: " +
          state.logs.slice(-4000),
      );
    } catch (error) {
      await this.stopLocal(id);
      throw error;
    }
  }
  async unload(id) {
    let schedulerError;
    if (this.scheduler) {
      try {
        await this.scheduler.unload("basalt:" + id);
      } catch (error) {
        schedulerError = error;
      }
    }
    try {
      await this.stopLocal(id);
    } catch (localError) {
      if (schedulerError)
        throw new AggregateError(
          [schedulerError, localError],
          "Basalt unload failed",
        );
      throw localError;
    }
    if (schedulerError) throw schedulerError;
  }
  async stopLocal(id, { force = false } = {}) {
    const state = this.servers.get(id);
    if (!state && !this.qwenRuntimes.has(id)) return;
    if (state?.active && !force)
      throw new Error("This Basalt model is answering");
    const qwen = this.qwenRuntimes.get(id);
    if (qwen) {
      await qwen.dispose();
      this.qwenRuntimes.delete(id);
    } else if (state) await terminate(state.child);
    this.servers.delete(id);
  }
  async stopAll() {
    const ids = new Set([
      ...(this.profiles || []).map((p) => p.id),
      ...this.servers.keys(),
      ...this.qwenRuntimes.keys(),
    ]);
    const results = await Promise.allSettled(
      [...ids].map((id) => this.unload(id)),
    );
    const failures = results
      .filter((r) => r.status === "rejected")
      .map((r) => r.reason);
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1)
      throw new AggregateError(
        failures,
        "One or more Basalt engines did not stop",
      );
  }
  async dispose() {
    try {
      this.shutdown.abort(new Error("Basalt plugin disposed"));
      await Promise.all([this.requestTail, this.loadTail, this.jobPromise]);
      await this.stopAll();
    } finally {
      if (this.servers.size === 0 && this.qwenRuntimes.size === 0)
        process.off("exit", this.onProcessExit);
    }
  }
}

async function defaultPython() {
  if (process.env.DSH_BASALT_PYTHON) return process.env.DSH_BASALT_PYTHON;
  for (const dir of (process.env.PATH || "").split(delimiter).filter(Boolean)) {
    try {
      await access(join(dir, "python3.12"), constants.X_OK);
      return "python3.12";
    } catch {
      /* Continue searching PATH. */
    }
  }
  return "python3";
}

export async function freePort() {
  const socket = createServer();
  await new Promise((resolve, reject) => {
    socket.once("error", reject);
    socket.listen(0, "127.0.0.1", resolve);
  });
  const port = socket.address().port;
  await new Promise((resolve, reject) =>
    socket.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}
