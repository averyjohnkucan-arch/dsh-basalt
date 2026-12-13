import test from "node:test";
import { withWriteQueue } from "../lib/conversation-cache.js";
import assert from "node:assert/strict";
import { join } from "node:path";
import { defaultProfiles, presetOptions } from "../lib/presets.js";
import { serverConfig } from "../lib/models.js";
import { isQwen4, qwenRuntime } from "../lib/qwen4.js";
import { BasaltService } from "../lib/service.js";
import { temporary } from "./helpers.js";

test("all presets keep the write queue separate from disk and RAM cache sizes", async (t) => {
  const root = await temporary(t);
  const service = { root, qwenModelRoot: root, settings: {} };
  for (const preset of defaultProfiles(root)) {
    assert.equal(preset.diskCacheQueueMiB, 16384);
    for (const [diskCacheMiB, diskCacheQueueMiB, expected] of [
      [32768, undefined, 16384],
      [32768, 0, 0],
      [32768, 7168, 7168],
      [0, 7168, undefined],
    ]) {
      const p = {
        ...preset,
        diskCacheMiB,
        diskCacheQueueMiB,
        ramCacheMiB: 512,
      };
      let options;
      if (isQwen4(p.model)) {
        const runtime = await qwenRuntime(p, service);
        options = runtime.config.profile.options;
        await runtime.dispose();
      } else {
        options = serverConfig(p, 18081, root, presetOptions(p, root))
          .models[0];
      }
      assert.equal(
        options["conversation-cache-disk-queue-mib"],
        expected,
        p.id,
      );
      assert.equal(options["conversation-cache-disk-mib"], diskCacheMiB);
      assert.equal(options["conversation-cache-mib"], 512);
      assert.equal(options.kv, preset.kv);
    }
  }
});

test("queue limits survive migration, partial saves, preset restoration and restart", async (t) => {
  const dataDir = await temporary(t);
  const config = { dataDir, modelDir: join(dataDir, "models") };
  const svc = new BasaltService(config);
  const profiles = defaultProfiles(config.modelDir);
  for (const p of profiles) delete p.diskCacheQueueMiB;
  profiles[0].diskCacheMiB = 81920;
  profiles[0].diskCacheQueueMiB = 0;
  profiles.at(-1).diskCacheQueueMiB = 32768;
  await svc.store.write("profiles", profiles);
  await svc.init();
  t.after(() => svc.dispose());
  const expected = profiles.map((p) => ({ diskCacheQueueMiB: 16384, ...p }));
  assert.deepEqual(svc.profiles, expected);
  assert.deepEqual(await svc.store.read("profiles"), expected);

  const { id } = profiles[1];
  await assert.rejects(
    svc.action("save", { profile: { id, diskCacheQueueMiB: -1 } }),
    /diskCacheQueueMiB/,
  );
  await svc.action("save", { profile: { id, diskCacheQueueMiB: 4096 } });
  await svc.action("save", { profile: { id, diskCacheMiB: 32768 } });
  await svc.action("remove", { id: profiles[2].id });
  await svc.restorePresets();
  const next = new BasaltService(config);
  await next.init();
  t.after(() => next.dispose());
  assert.equal(next.profile(id).diskCacheQueueMiB, 4096);
  assert.equal(next.profile(profiles[0].id).diskCacheQueueMiB, 0);
  assert.equal(next.profile(profiles[2].id).diskCacheQueueMiB, 16384);
  assert.equal(next.profile(profiles.at(-1).id).diskCacheQueueMiB, 32768);
});

test("custom benchmark settings inherit only the queue for enabled disk caches", () => {
  const saved = { diskCacheQueueMiB: 8192, diskCacheMiB: 1024 };
  const queue = "conversation-cache-disk-queue-mib";
  const options = { "conversation-cache-disk-mib": 32768, kv: "int8" };
  assert.deepEqual(withWriteQueue(options, saved), {
    ...options,
    [queue]: 8192,
  });
  assert.equal(withWriteQueue(options, {})[queue], 16384);
  assert.equal(withWriteQueue({ ...options, [queue]: 0 }, saved)[queue], 0);
  assert.deepEqual(withWriteQueue({}, saved), {});
  assert.equal(queue in options, false);
});

test("benchmark queue inheritance respects Basalt's native key spellings", () => {
  const disk = " --CONVERSATION_CACHE_DISK_MIB ";
  const explicit = "conversation_cache_disk_queue_mib";
  const queue = "conversation-cache-disk-queue-mib";
  const saved = { diskCacheQueueMiB: 8192 };
  const enabled = { [disk]: 32768 };
  assert.equal(withWriteQueue(enabled, saved)[queue], 8192);
  const own = { "conversation-cache-disk-mib": 32768, [explicit]: 0 };
  assert.deepEqual(withWriteQueue(own, saved), own);
  const disabled = { ...enabled, "conversation-cache-disk-mib": 0 };
  assert.deepEqual(withWriteQueue(disabled, saved), disabled);
});

test("custom cache keys use the native parser's whitespace rules", () => {
  const saved = { diskCacheQueueMiB: 8192 };
  const queue = "conversation-cache-disk-queue-mib";
  for (const space of [
    "\u0085",
    "\u001c",
    "\u001d",
    "\u001e",
    "\u001f",
    "\u2003",
  ]) {
    const enabled = { [space + "conversation-cache-disk-mib"]: 32768 };
    assert.equal(withWriteQueue(enabled, saved)[queue], 8192);
    const own = { "conversation-cache-disk-mib": 32768, [queue + space]: 0 };
    assert.deepEqual(withWriteQueue(own, saved), own);
  }
});
