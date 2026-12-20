import { uiBatches } from "../lib/ui-batches.js";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
const text = (text, index = 0) => ({ type: "text-delta", index, text });
const reason = (text) => ({ type: "reasoning-delta", index: 0, text });
async function* replay(events) {
  yield* events;
}
test("merge adjacent text by type and index, keep tool boundaries and final events", async () => {
  const tool = { type: "tool-call-delta", index: 2, argumentsDelta: "{" };
  const done = { type: "finish", usage: { outputTokens: 9 } };
  const extra = { ...text("k"), extra: true };
  const first = { type: "block-start", index: 0, blockType: "reasoning" };
  const stream = [
    first,
    reason("x"),
    reason("y"),
    reason("z"),
    text("a"),
    text("b"),
    text("c"),
    text("d", 1),
    text("e", 1),
    tool,
    text("f"),
    text("g"),
    extra,
    done,
  ];
  const orig = structuredClone(stream);
  const out = await Array.fromAsync(uiBatches(replay(stream)));
  assert.deepEqual(out, [
    first,
    reason("x"),
    reason("yz"),
    text("a"),
    text("bc"),
    text("d", 1),
    text("e", 1),
    tool,
    text("f"),
    text("g"),
    extra,
    done,
  ]);
  assert.deepEqual(stream, orig);
});
test("post first delta immediately and flush on a quiet stream", async () => {
  let release;
  const wait = new Promise((ok) => {
    release = ok;
  });
  async function* stream() {
    yield text("a");
    yield text("b");
    await wait;
    yield text("c");
  }
  const gen = uiBatches(stream(), 5);
  assert.equal((await gen.next()).value.text, "a");
  const next = await Promise.race([gen.next(), sleep(200).then(() => null)]);
  release();
  assert.equal(next?.value?.text, "b");
  assert.deepEqual(await Array.fromAsync(gen), [text("c")]);
});
test("flush before a producer error", async () => {
  async function* stream() {
    yield text("a");
    yield text("b");
    throw Error("broken");
  }
  const out = [];
  await assert.rejects(async () => {
    for await (const event of uiBatches(stream())) out.push(event);
  }, /broken/);
  assert.deepEqual(out, [text("a"), text("b")]);
});
test("release the source if downstream cancels", async () => {
  let closed = false;
  async function* stream() {
    try {
      yield text("a");
      yield text("b");
    } finally {
      closed = true;
    }
  }
  for await (const e of uiBatches(stream())) break;
  assert(closed);
});
test("no delta text lost", async () => {
  const stream = Array.from({ length: 12000 }, (_, i) =>
    text(String(i) + "⭐"),
  );
  const out = await Array.fromAsync(uiBatches(replay(stream)));
  assert.equal(
    out.map((x) => x.text).join(""),
    stream.map((x) => x.text).join(""),
  );
});
