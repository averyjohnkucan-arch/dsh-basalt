import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BasaltService } from "../lib/service.js";
import { engineVersion } from "../lib/runtime.js";
import { execute } from "../lib/process.js";
import { temporary, modelFile } from "./helpers.js";

test("activation, discovery, import, save and restart persist profiles without starting a process", async (t) => {
  const root = await temporary(t);
  let spawns = 0,
    changes = 0;
  const service = new BasaltService(
    { dataDir: join(root, "state") },
    () => changes++,
    {
      async prepareRuntime() {
        throw new Error("Prepare fixture failed");
      },
      spawn() {
        spawns++;
        throw new Error("Must not start");
      },
    },
  );
  await service.init();
  const path = await modelFile(join(root, "test.basalt"));
  const p = await service.action("import", { path });
  assert.equal((await service.action("import", { path })).id, p.id);
  assert.equal((await service.action("scan", { path: root })).models.length, 1);
  await service.action("save", {
    profile: { ...p, name: "Saved model", context: 32768 },
  });
  const reload = new BasaltService({ dataDir: service.root });
  await reload.init();
  assert.equal(reload.profile(p.id).name, "Saved model");
  assert.equal(spawns, 0);
  assert.ok(changes > 0);
  await assert.rejects(service.acquire(p.id), /Prepare/);
  await service.action("remove", { id: p.id });
  assert.equal(service.profiles.length, 9);
  await service.dispose();
  await reload.dispose();
});
test("GPU admission is FIFO, cancellation releases the queue, and active work prevents model removal", async (t) => {
  const root = await temporary(t),
    service = new BasaltService({ dataDir: root });
  await service.init();
  const state = { active: 0 };
  service.startServer = async () => state;
  service.ensureReady = async () => ({ ready: true });
  service.profiles = [{ id: "a", name: "A", gpu: "0" }];
  const first = await service.acquire("a");
  const abort = new AbortController();
  const cancelled = service.acquire("a", abort.signal);
  abort.abort(new Error("User cancelled"));
  await assert.rejects(cancelled, /cancelled/);
  await assert.rejects(service.action("remove", { id: "a" }), /active/);
  let admitted = false;
  const third = service.acquire("a").then((x) => {
    admitted = true;
    return x;
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(admitted, false);
  first.release();
  first.release();
  const next = await third;
  assert.equal(state.active, 1);
  next.release();
  assert.equal(service.answering, 0);
  assert.equal(state.active, 0);
  await service.dispose();
});
test("shared scheduler lease covers the whole request and is released after failure", async (t) => {
  const root = await temporary(t),
    service = new BasaltService({ dataDir: root });
  await service.init();
  service.ensureReady = async () => ({ ready: true });
  service.profiles = [{ id: "a", name: "A", gpu: "0" }];
  let releases = 0;
  service.scheduler = {
    acquire: async (driver) => {
      assert.equal(driver.key, "basalt:a");
      return {
        state: { active: 0 },
        release() {
          releases++;
        },
      };
    },
    unload: async () => {},
  };
  const lease = await service.acquire("a");
  assert.equal(releases, 0);
  lease.release();
  assert.equal(releases, 1);
  service.scheduler.acquire = async () => {
    throw new Error("Load failure");
  };
  await assert.rejects(service.acquire("a"), /Load failure/);
  assert.equal(service.answering, 0);
  await service.dispose();
});
test("setup is explicit, reports failure and never falls through to GPU loading", async (t) => {
  const root = await temporary(t);
  let prepared = 0;
  const service = new BasaltService({ dataDir: root }, () => {}, {
    prepareRuntime: async () => {
      prepared++;
      throw new Error("Download failed");
    },
  });
  await service.init();
  assert.equal(prepared, 0);
  await service.action("setup");
  await service.jobPromise;
  assert.equal(prepared, 1);
  assert.equal(service.job.status, "failed");
  assert.match(service.job.error, /Download failed/);
  assert.equal(service.servers.size, 0);
  await service.dispose();
});

test("stopAll continues unloading remaining profiles when one fails and dispose detaches exit hook", async (t) => {
  const root = await temporary(t);
  const beforeListeners = process.listenerCount("exit");
  const service = new BasaltService({ dataDir: root });
  assert.equal(process.listenerCount("exit"), beforeListeners + 1);
  const seen = [];
  service.profiles = [{ id: "a" }, { id: "b" }, { id: "c" }];
  service.unload = async (id) => {
    seen.push(id);
    if (id === "a") throw new Error("a stuck");
  };
  await assert.rejects(service.stopAll(), /a stuck/);
  assert.deepEqual(seen.sort(), ["a", "b", "c"]);
  service.unload = async () => {};
  await service.dispose();
  assert.equal(process.listenerCount("exit"), beforeListeners);
});

test("unload still runs stopLocal when scheduler.unload rejects", async (t) => {
  const root = await temporary(t);
  const service = new BasaltService({ dataDir: root });
  let localStopped = false;
  service.scheduler = {
    unload: async () => {
      throw new Error("scheduler down");
    },
  };
  service.stopLocal = async () => {
    localStopped = true;
  };
  await assert.rejects(service.unload("a"), /scheduler down/);
  assert.equal(localStopped, true);
  await service.dispose();
});

test("execute escalates SIGKILL to surviving group worker when leader exits early on SIGTERM", async () => {
  if (process.platform === "win32") return;
  const script = `
    const { spawn } = require("node:child_process");
    const child = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"], { stdio: "ignore" });
    console.log(child.pid);
    process.on("SIGTERM", () => process.exit(0));
    setInterval(() => {}, 1000);
  `;
  let workerPid = 0;
  const ac = new AbortController();
  const promise = execute(process.execPath, ["-e", script], {
    signal: ac.signal,
    timeout: 0,
    onData: (chunk) => {
      const m = String(chunk).match(/\d+/);
      if (m && !workerPid) {
        workerPid = Number(m[0]);
        ac.abort();
      }
    },
  });
  await assert.rejects(promise, /Cancelled/);
  assert.ok(workerPid > 0);
  const deadline = Date.now() + 4000;
  let alive = true;
  while (Date.now() < deadline) {
    try {
      process.kill(workerPid, 0);
      await new Promise((r) => setTimeout(r, 100));
    } catch (e) {
      if (e.code === "ESRCH") {
        alive = false;
        break;
      }
      throw e;
    }
  }
  assert.equal(alive, false, "surviving group worker should be SIGKILLed");
});

test("qwen4exp multi-slot admits concurrent same-cvec requests and isolates mixed steering", async (t) => {
  const root = await temporary(t);
  const service = new BasaltService({ dataDir: root });
  await service.init();
  const state = { active: 0 };
  service.startServer = async () => state;
  service.ensureReady = async () => ({ ready: true });
  service.profiles = [
    {
      id: "q4",
      name: "Q4",
      gpu: "0",
      maxRunning: 4,
      model: { architecture: "qwen4exp" },
    },
    {
      id: "q2",
      name: "Q2",
      gpu: "0",
      maxRunning: 2,
      model: { architecture: "qwen4exp" },
    },
    {
      id: "q2-nd",
      name: "Q2 NeutralDecode",
      gpu: "0",
      maxRunning: 2,
      model: { architecture: "qwen4exp" },
      engineOptions: { "cvec-decode-only": true },
    },
  ];

  // 1) 4 concurrent leases admitted on qwen4exp maxRunning=4; 5th queues until one releases.
  const four = await Promise.all([
    service.acquire("q4"),
    service.acquire("q4"),
    service.acquire("q4"),
    service.acquire("q4"),
  ]);
  assert.equal(state.active, 1);
  let fifthAdmitted = false;
  const fifthPromise = service.acquire("q4").then((lease) => {
    fifthAdmitted = true;
    return lease;
  });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(fifthAdmitted, false);
  four[0].release();
  const fifth = await fifthPromise;
  assert.equal(fifthAdmitted, true);
  for (const l of four.slice(1)) l.release();
  fifth.release();
  assert.equal(service.answering, 0);
  assert.equal(state.active, 0);

  // 2) Concurrent same-steering requests run in parallel; mixed steering queues cleanly.
  const [n1, n2] = await Promise.all([
    service.acquire("q2", undefined, undefined, { steered: false }),
    service.acquire("q2", undefined, undefined, { steered: false }),
  ]);
  let steeredAdmitted = false;
  const steeredPromise = service
    .acquire("q2", undefined, undefined, { steered: true })
    .then((lease) => {
      steeredAdmitted = true;
      return lease;
    });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(steeredAdmitted, false);
  n1.release();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(steeredAdmitted, false);
  n2.release();
  const s1 = await steeredPromise;
  assert.equal(steeredAdmitted, true);
  s1.release();
  assert.equal(service.answering, 0);

  // 3) cvec-decode-only on qwen4exp stays exclusive even if maxRunning > 1.
  const nd1 = await service.acquire("q2-nd");
  let nd2Admitted = false;
  const nd2Promise = service.acquire("q2-nd").then((lease) => {
    nd2Admitted = true;
    return lease;
  });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(nd2Admitted, false);
  nd1.release();
  const nd2 = await nd2Promise;
  assert.equal(nd2Admitted, true);
  nd2.release();
  await service.dispose();
});
test("auto-migrates historical 0.11.0-dsh.1214.1 runtimeDir while preserving custom parent dir", async (t) => {
  const root = await temporary(t);
  const stateDir = join(root, "state");
  const customOldDir = join(root, "external", "runtime", "v0.11.0-dsh.1214.1");
  await mkdir(stateDir, { recursive: true });
  await mkdir(customOldDir, { recursive: true });
  await writeFile(
    join(customOldDir, "dsh-engine.json"),
    JSON.stringify({
      version: "0.11.0-dsh.1214.1",
      nativeSha256:
        "1b726793226fe7db5e9d8f99bab3e889dba21da9881f79a782a26559e0ae3b8b",
    }),
  );
  await writeFile(
    join(stateDir, "settings.json"),
    JSON.stringify({ runtimeDir: customOldDir }),
  );
  const service = new BasaltService({ dataDir: stateDir });
  await service.init();
  assert.equal(
    service.settings.runtimeDir,
    join(root, "external", "runtime", "v" + engineVersion),
  );
  await service.dispose();

  // Unknown custom receipt must not be overwritten.
  const stateDir2 = join(root, "state2");
  const customBuildDir = join(root, "my-custom-basalt");
  await mkdir(stateDir2, { recursive: true });
  await mkdir(customBuildDir, { recursive: true });
  await writeFile(
    join(customBuildDir, "dsh-engine.json"),
    JSON.stringify({ version: "0.11.0-dsh.1214.1", nativeSha256: "deadbeef" }),
  );
  await writeFile(
    join(stateDir2, "settings.json"),
    JSON.stringify({ runtimeDir: customBuildDir }),
  );
  const service2 = new BasaltService({ dataDir: stateDir2 });
  await service2.init();
  assert.equal(service2.settings.runtimeDir, customBuildDir);
  await service2.dispose();
});
test("auto-migrates historical 0.11.0-dsh.1214.2 runtimeDir while preserving custom parent dir", async (t) => {
  const root = await temporary(t);
  const stateDir = join(root, "state");
  const customOldDir = join(root, "external", "runtime", "v0.11.0-dsh.1214.2");
  await mkdir(stateDir, { recursive: true });
  await mkdir(customOldDir, { recursive: true });
  await writeFile(
    join(customOldDir, "dsh-engine.json"),
    JSON.stringify({
      version: "0.11.0-dsh.1214.2",
      nativeSha256:
        "75891c1e62be058cdfbd208603aa4f55081aa22c452a17e674fcd297a9ca1d19",
    }),
  );
  await writeFile(
    join(stateDir, "settings.json"),
    JSON.stringify({ runtimeDir: customOldDir }),
  );
  const service = new BasaltService({ dataDir: stateDir });
  await service.init();
  assert.equal(
    service.settings.runtimeDir,
    join(root, "external", "runtime", "v" + engineVersion),
  );
  await service.dispose();
});
test("auto-migrates historical 0.11.0-dsh.1214.4 runtimeDir while preserving custom parent dir", async (t) => {
  const root = await temporary(t);
  const stateDir = join(root, "state");
  const customOldDir = join(root, "external", "runtime", "v0.11.0-dsh.1214.4");
  await mkdir(stateDir, { recursive: true });
  await mkdir(customOldDir, { recursive: true });
  await writeFile(
    join(customOldDir, "dsh-engine.json"),
    JSON.stringify({
      version: "0.11.0-dsh.1214.4",
      nativeSha256:
        "a8e88565484e2bd43b016cdec8c93851d9565610fa3752d9aaccdc474c77939e",
    }),
  );
  await writeFile(
    join(stateDir, "settings.json"),
    JSON.stringify({ runtimeDir: customOldDir }),
  );
  const service = new BasaltService({ dataDir: stateDir });
  await service.init();
  assert.equal(
    service.settings.runtimeDir,
    join(root, "external", "runtime", "v" + engineVersion),
  );
  await service.dispose();
});
