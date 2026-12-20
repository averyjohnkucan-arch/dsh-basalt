// Preserve block boundaries and first-token latency even when a local model
// delivers many hundreds of tiny messages per second.
export async function* uiBatches(events, delay = 36) {
  const it = events[Symbol.asyncIterator]();
  const tick = Symbol("flush");
  let read,
    timer,
    deadline,
    buffered,
    previous,
    done = false;
  function flush() {
    clearTimeout(timer);
    deadline = undefined;
    const result = buffered;
    buffered = undefined;
    return result;
  }
  try {
    while (true) {
      read ??= it.next();
      let next;
      try {
        next = await (deadline ? Promise.race([read, deadline]) : read);
      } catch (error) {
        if (buffered) yield flush();
        throw error;
      }
      if (next === tick) {
        yield flush();
        continue;
      }
      read = undefined;
      if (next.done) {
        done = true;
        if (buffered) yield flush();
        return;
      }
      const e = next.value;
      const mergeable =
        (e.type === "text-delta" || e.type === "reasoning-delta") &&
        typeof e.text === "string" &&
        Number.isInteger(e.index) &&
        Object.keys(e).length === 3;
      if (
        !mergeable ||
        e.type !== previous?.type ||
        e.index !== previous?.index
      ) {
        if (buffered) yield flush();
        previous = mergeable ? e : undefined;
        yield e;
        continue;
      }
      if (!buffered) {
        buffered = { ...e };
        deadline = new Promise((resolve) => {
          timer = setTimeout(resolve, delay, tick);
        });
      } else {
        buffered.text += e.text;
      }
      if (buffered.text.length >= 4096) yield flush();
    }
  } finally {
    clearTimeout(timer);
    if (!done) await it.return?.();
  }
}
