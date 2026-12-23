import { setTimeout as delay } from "node:timers/promises";

// DSH may ask for another title on every turn, even for a named chat.
// Let the title deadline expire if the device never becomes idle.
async function waitForQuiet(service, signal) {
  for (;;) {
    const tail = service.requestTail;
    await delay(1000, undefined, { signal });
    if (
      !service.answering &&
      !service.busy() &&
      !service.mutating &&
      service.requestTail === tail
    )
      return;
  }
}

// The shared GPU scheduler owns one residency lease. Each foreground request
// gets its own signal and releases only its slot, including on cancellation.
export async function acquirePair(
  service,
  id,
  signal,
  load,
  title = false,
  limit = 2,
  key = id,
) {
  signal = AbortSignal.any([signal, service.shutdown.signal]);
  signal.throwIfAborted();
  if (title) await waitForQuiet(service, signal);
  signal.throwIfAborted();
  let group = service.openPair;
  if (
    !group ||
    group.key !== key ||
    group.controller.signal.aborted ||
    group.lease?.signal.aborted
  ) {
    const controller = new AbortController();
    group = { id, key, controller, active: 0, queue: [] };
    service.openPair = group;
    group.promise = load(
      AbortSignal.any([controller.signal, service.shutdown.signal]),
    );
    group.promise.then(
      (lease) => {
        group.lease = lease;
      },
      () => {},
    );
  }
  return new Promise((resolve, reject) => {
    let admitted = false,
      done = false;
    const release = () => {
      if (done) return;
      done = true;
      signal.removeEventListener("abort", cancel);
      if (admitted) group.active--;
      else {
        const pos = group.queue.indexOf(admit);
        if (pos >= 0) group.queue.splice(pos, 1);
      }
      if (group.queue.length && group.active < limit) group.queue.shift()();
      if (group.active === 0 && group.queue.length === 0) {
        if (service.openPair === group) service.openPair = null;
        if (group.lease) group.lease.release();
        else {
          group.controller.abort();
          group.promise.then(
            (lease) => lease.release(),
            () => {},
          );
        }
      }
    };
    const cancel = () => {
      release();
      reject(signal.reason);
    };
    const admit = () => {
      admitted = true;
      group.active++;
      group.promise.then(
        (lease) => {
          if (done) return;
          signal.removeEventListener("abort", cancel);
          if (lease.signal.aborted) {
            release();
            reject(lease.signal.reason);
            return;
          }
          resolve({
            state: lease.state,
            signal: AbortSignal.any([signal, lease.signal]),
            release,
          });
        },
        (err) => {
          release();
          reject(err);
        },
      );
    };
    signal.addEventListener("abort", cancel, { once: true });
    if (group.active < limit) admit();
    else group.queue.push(admit);
  });
}
