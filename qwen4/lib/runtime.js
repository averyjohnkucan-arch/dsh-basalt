import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { delimiter, join, relative } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import {
  launchArgs,
  checkpointKv,
  engineRelease,
  manifest,
  modelId,
  modelName,
  nvfp4ModelId,
  nvfp4Name,
  settings,
  setupScript,
} from './config.js';

import { contextBuffers, contextMemory, fullyGpuBacked, requestedKvFraction } from './context.js';
import { basaltCommand, basaltContext, basaltLoadLog } from './basalt.js';
import { cpuLaunch, reservedCpuSet } from './cpu-set.js';

async function unusedPort() {
  const socket = createServer();
  await new Promise((resolve, reject) =>
    socket.once('error', reject).listen(0, '127.0.0.1', resolve),
  );
  const port = socket.address().port;
  await new Promise((resolve, reject) =>
    socket.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}

function childProcess(command, args, env, onLog) {
  const child = spawn(command, args, {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  let closed = false;
  const exit = new Promise((resolve) => {
    child.once('error', (error) => {
      onLog(error.message);
      resolve({ error });
    });
    child.once('close', (code, signal) => resolve({ code, signal }));
  }).then((result) => {
    closed = true;
    return result;
  });
  child.stdout.on('data', onLog);
  child.stderr.on('data', onLog);
  function kill(signal) {
    if (!child.pid) return;
    if (closed && signal !== 'SIGKILL') return;
    try {
      process.kill(-child.pid, signal);
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  }
  function groupAlive() {
    if (process.platform === 'win32' || !child.pid) return false;
    try {
      process.kill(-child.pid, 0);
      return true;
    } catch (error) {
      return error.code !== 'ESRCH';
    }
  }
  return {
    child,
    exit,
    kill,
    get closed() {
      return closed;
    },
    async stop() {
      const deadline = Date.now() + 7000;
      kill('SIGTERM');
      const timer = setTimeout(() => {
        try {
          kill('SIGKILL');
        } catch {
          /* Avoid uncaught exception from escalation timer. */
        }
      }, 7000);
      timer.unref();
      try {
        await exit;
        while (groupAlive() && Date.now() < deadline) await delay(50);
        if (groupAlive()) kill('SIGKILL');
        for (let i = 0; i < 40 && groupAlive(); i++) await delay(50);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

function waitForPreparation(task, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    task
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', abort));
  });
}

// DSH without a model scheduler still has one physical GPU shared by these two checkpoints.
export class LocalGpuScheduler {
  tail = Promise.resolve();
  owner;
  async lock(signal) {
    const previous = this.tail;
    let unlock;
    this.tail = new Promise((resolve) => { unlock = resolve; });
    try {
      if (signal) await waitForPreparation(previous, signal);
      else await previous;
      return unlock;
    } catch (error) {
      previous.finally(unlock);
      throw error;
    }
  }
  async acquire(driver, signal) {
    const release = await this.lock(signal);
    try {
      if (this.owner && this.owner.key !== driver.key) {
        await this.owner.unload();
        this.owner = undefined;
      }
      const state = await driver.load(signal);
      this.owner = driver;
      return { state, signal, release };
    } catch (error) {
      release();
      throw error;
    }
  }
  async unload(key) {
    const release = await this.lock();
    try {
      if (this.owner?.key === key) {
        await this.owner.unload();
        this.owner = undefined;
      }
    } finally { release(); }
  }
}

export class Runtime {
  constructor(config = {}, { benchmarkGpuKvFraction, alias, wrapLaunch, prepareEngine } = {}) {
    this.config = settings(config);
    this.python = config.python || 'python3';
    this.alias = alias;
    this.prepareEngine = prepareEngine;
    this.wrapLaunch = wrapLaunch;
    this.benchmarkGpuKvFraction = benchmarkGpuKvFraction ?? requestedKvFraction(this.config.profile);
    if (!['auto', 0.5, 0.8, 1].includes(this.benchmarkGpuKvFraction))
      throw Error('Select automatic allocation or 50%, 80% or 100% GPU KV.');
    this.shutdown = new AbortController();
    this.log = '';
    this.phase = 'Idle';
    this.active = 0;
    this.ready = false;
    this.tasks = new Set();
  }
  get modelId() {
    if (this.alias) return this.alias;
    if (this.config.weights !== 'nvfp4') return modelId;
    return nvfp4ModelId(this.config.targetKv);
  }
  get modelName() {
    if (this.config.weights !== 'nvfp4') return modelName;
    return nvfp4Name + ' · ' + this.config.targetKv.toUpperCase() + ' KV';
  }
  snapshot() {
    const { models, profile, preset, context, vision } = this.config;
    return {
      phase: this.phase,
      engine: this.managed?.version ?? engineRelease(profile).tag,
      preset,
      context,
      targetKv: checkpointKv(this.config.weights, this.config.targetKv),
      vision,
      models: this.config.weights === 'nvfp4' ? this.config.nvModels : models,
      active: this.active,
      log: this.log.slice(-1600),
    };
  }
  append = (chunk) => {
    this.log = (this.log + String(chunk)).slice(-10000);
  };
  job(command, args, env, onLog = this.append) {
    this.shutdown.signal.throwIfAborted();
    const proc = childProcess(command, args, env, onLog);
    this.tasks.add(proc);
    proc.exit.then(() => this.tasks.delete(proc));
    return proc;
  }
  async prepare({ verify = false } = {}) {
    if (this.ready && !verify) return;
    if (this.preparing) return this.preparing;
    const { state, models, profile, vision } = this.config;
    const args = [
      fileURLToPath(setupScript),
      '--state-dir',
      state,
      '--model-dir',
      models,
      '--engine',
      profile.engine,
    ];
    if (this.prepareEngine) args.push('--only', 'model');
    else if (profile.runtimeVariant && engineRelease(profile) !== manifest.engines[profile.engine])
      args.push('--basalt-runtime', profile.runtimeVariant);
    if (profile.engine === 'basalt')
      args.push('--weights', this.config.weights, '--nvfp4-dir', this.config.nvModels);
    if (profile.draft) args.push('--draft');
    if (this.config.weights === 'q8' && profile.engine === 'basalt' && profile.options?.drafter === 'mtp')
      args.push('--companion-mtp');
    if (verify) args.push('--verify');
    if (profile.drafter === 'dflash2' || profile.options?.drafter === 'dflash2') args.push('--dflash2');
    if (vision) args.push('--vision');
    this.phase = 'Preparing files';
    this.preparing = (async () => {
      if (this.prepareEngine) {
        this.managed = await this.prepareEngine({ signal: this.shutdown.signal, onData: this.append });
        args.push('--managed-root', this.managed.root);
      }
      const result = await this.job(this.managed ? join(this.managed.root, '.venv/bin/python') : this.python, args, process.env).exit;
      if (result.code !== 0)
        throw Error('Qwen4 setup failed. ' + this.log.slice(-1400));
      this.ready = true;
      this.phase = 'Ready';
    })()
      .catch((error) => {
        this.phase = 'Setup failed';
        throw error;
      })
      .finally(() => {
        this.preparing = undefined;
      });
    return this.preparing;
  }
  driver() {
    const c = this.config;
    return {
      key: 'qwen4:' + this.modelId,
      name: this.modelName,
      gpu: c.gpu,
      priority: 'interactive',
      fingerprint: JSON.stringify([c.models, c.profile, c.context, c.vision]),
      load: (signal) => this.start(signal),
      unload: () => this.stop(),
      busy: () => this.active > 0 || Boolean(this.starting),
    };
  }
  async acquire(signal) {
    const combined = signal
      ? AbortSignal.any([signal, this.shutdown.signal])
      : this.shutdown.signal;
    combined.throwIfAborted();
    await waitForPreparation(this.prepare(), combined);
    combined.throwIfAborted();
    const lease = this.scheduler
      ? await this.scheduler.acquire(this.driver(), combined)
      : { state: await this.start(combined), signal: combined, release() {} };
    this.active++;
    let released = false;
    return {
      state: lease.state,
      signal: lease.signal,
      release: () => {
        if (!released) {
          released = true;
          this.active--;
          lease.release();
        }
      },
    };
  }
  async start(signal = this.shutdown.signal) {
    if (this.stopping) await this.stopping;
    signal.throwIfAborted();
    if (this.server && !this.server.proc.closed) return this.server;
    if (!this.starting)
      this.starting = this.launch(signal).finally(() => {
        this.starting = undefined;
      });
    return this.starting;
  }
  async launch(signal) {
    await this.prepare();
    const c = this.config;
    const root = this.managed?.root ?? join(
      c.state,
      'engines',
      engineRelease(c.profile).tag,
    );
    const runtime = this.managed ? {
      binary: 'bin/basalt',
      python: '.venv/bin/python',
      libraries: this.managed.libraryDirs.map((path) => relative(root, path)),
    } : JSON.parse(
      await readFile(join(root, 'runtime.json'), 'utf8'),
    );
    const env = {
      ...process.env,
      CUDA_VISIBLE_DEVICES: String(c.gpu),
      LD_LIBRARY_PATH: [
        ...runtime.libraries.map((p) => join(root, p)),
        process.env.LD_LIBRARY_PATH,
      ]
        .filter(Boolean)
        .join(delimiter),
    };
    const port = await unusedPort();
    const apiKey = randomBytes(32).toString('hex');
    await mkdir(c.state, { recursive: true, mode: 0o700 });
    const session = await mkdtemp(join(c.state, 'session-'));
    const keyFile = join(session, 'api-key');
    const basalt = c.profile.engine === 'basalt';
    let proc;
    try {
      await writeFile(keyFile, apiKey + '\n', { mode: 0o600 });
      this.phase = 'Loading model';
      const launch = basalt
        ? await basaltCommand(c, root, runtime, session, port, this.modelId)
        : { binary: join(root, runtime.binary), args: launchArgs(c, port, keyFile) };
      let partialLine = '';
      const buffers = [];
      const onLog = (chunk) => {
        this.append(chunk);
        if (basalt) return;
        const lines = (partialLine + String(chunk)).split('\n');
        partialLine = lines.pop();
        buffers.push(...contextBuffers(lines));
      };
      const command = this.wrapLaunch?.(launch.binary, launch.args) ??
        (c.profile.coresKeptFree || c.profile.cpuAffinity ? cpuLaunch(launch.binary, launch.args, reservedCpuSet(c.profile.cpuAffinity || '', c.profile.coresKeptFree)) : undefined);
      proc = this.job(command?.executable ?? launch.binary, command?.args ?? launch.args, { ...env, ...launch.env }, onLog);
      const timeout = AbortSignal.any([
        signal,
        this.shutdown.signal,
        AbortSignal.timeout(600000),
      ]);
      for (;;) {
        timeout.throwIfAborted();
        if (proc.closed)
          throw Error(
            'Engine exited while loading. ' + (this.log + (basalt ? await basaltLoadLog(session) : '')).slice(-2300),
          );
        let response;
        try {
          response = await fetch(`http://127.0.0.1:${port}/health`, {
            headers: { Authorization: 'Bearer ' + apiKey },
            signal: AbortSignal.any([timeout, AbortSignal.timeout(2000)]),
          });
        } catch {
          timeout.throwIfAborted();
        }
        if (response?.ok) {
          const health = await response.json();
          if (health.status === 'ok' && (!basalt || health.loaded === true)) break;
        }
        await delay(250, undefined, { signal: timeout });
      }
      const headers = { Authorization: 'Bearer ' + apiKey };
      const propsResponse = await fetch(`http://127.0.0.1:${port}/props`, {
        headers,
        signal: timeout,
      });
      if (!propsResponse.ok)
        throw Error('Could not verify the native context allocation.');
      const props = await propsResponse.json();
      let allocatedContext = props.default_generation_settings?.n_ctx;
      if (!Number.isInteger(allocatedContext)) {
        const response = await fetch(`http://127.0.0.1:${port}/slots`, {
          headers,
          signal: timeout,
        });
        if (response.ok) allocatedContext = (await response.json())[0]?.n_ctx;
      }
      if (allocatedContext !== c.context)
        throw Error(
          `Native server allocated ${allocatedContext} tokens, requested ${c.context}.`,
        );
      let contextPlacement;
      if (basalt) {
        const log = await basaltLoadLog(session);
        this.append(log);
        const options = c.profile.options ?? {};
        const fraction = options['qwen-kv-gpu-percent'] / 100 || this.benchmarkGpuKvFraction;
        contextPlacement = basaltContext(log, c.context, fraction,
          c.vision && options['qwen-vision-resident'],
          options['qwen-gpu-index'] && fraction < 1 && options.kv === 'k8v4' && c.context === 1048576,
          options.spec > 1 ? (options.drafter ?? 'mtp') : undefined, checkpointKv(c.weights, c.targetKv));
      } else {
        const memory = contextMemory(buffers);
        if (this.benchmarkGpuKvFraction === 'auto') {
          if (memory.gpuKvFraction === null || memory.gpuKvMiB <= 0)
            throw Error('llama.cpp auto-fit did not report a GPU KV allocation.');
        } else if (this.benchmarkGpuKvFraction < 1) {
          if (memory.gpuKvFraction === null || Math.abs(memory.gpuKvFraction - this.benchmarkGpuKvFraction) > 0.001)
            throw Error('The GPU KV allocation differs from the requested fraction ' + this.benchmarkGpuKvFraction + '. Native allocations: ' + JSON.stringify(buffers));
        } else if (!fullyGpuBacked(buffers)) {
          throw Error('The full context must be GPU backed. Native KV/RS allocations: ' + JSON.stringify(buffers));
        }
        contextPlacement = { cells: allocatedContext, buffers, ...memory };
      }
      const state = { proc, port, apiKey, allocatedContext, contextPlacement, engine: c.profile.engine, modelId: this.modelId };
      this.server = state;
      this.phase = 'Running';
      proc.exit
        .then(async () => {
          if (this.server === state) {
            this.server = undefined;
            this.phase = 'Ready';
          }
          await rm(session, { recursive: true, force: true });
        })
        .catch((error) => this.append(error.message));
      return state;
    } catch (error) {
      if (proc) await proc.stop();
      await rm(session, { recursive: true, force: true });
      this.ready = false;
      this.phase = 'Load failed';
      throw error;
    }
  }
  async stop() {
    if (this.stopping) return this.stopping;
    this.stopping = (async () => {
      if (this.starting) await this.starting.catch(() => {});
      if (this.active) throw Error('Qwen4 is answering a request.');
      if (this.server) await this.server.proc.stop();
    })().finally(() => {
      this.stopping = undefined;
    });
    return this.stopping;
  }
  async dispose() {
    this.shutdown.abort();
    await Promise.all([...this.tasks].map((proc) => proc.stop()));
    await Promise.allSettled([this.preparing, this.starting, this.stopping]);
  }
}
