import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Context } from "@deepseek-ai/cordis";
import * as plugin from "../index.js";
import { attachWebRoute } from "../lib/http.js";
import { temporary } from "./helpers.js";

test("native Cordis activates and disposes adapter + authenticated management registration without inference", async (t) => {
  const ctx = new Context(),
    root = await temporary(t);
  let adapter,
    route,
    removed = 0;
  ctx.provide("llm", {
    registerAdapter(ids, value) {
      assert.deepEqual(ids, ["basalt"]);
      adapter = value;
      const dispose = () => {
        removed++;
      };
      dispose.replace = () => {};
      return dispose;
    },
  });
  ctx.provide("connection", {
    fetch: {
      register(value) {
        route = value;
        return () => {
          removed++;
        };
      },
    },
  });
  await ctx.plugin(plugin, { dataDir: root });
  assert.deepEqual(plugin.inject, ["llm"]);
  assert.equal((await adapter.listModels("basalt")).length, 9);
  assert.equal(route.path, "/api/dsh-basalt");
  assert.equal(route.requestBody, "buffered");
  const response = await route.fetch(
    new Request("http://localhost/api/dsh-basalt", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: '{"action":"state"}',
    }),
  );
  const state = (await response.json()).result;
  assert.equal(state.profiles.length, 9);
  assert.deepEqual(state.logs, []);
  await ctx.fiber.dispose();
  assert.equal(removed, 2);
});

test("RC4 exposes model management controls only to the signed-in owner", () => {
  let fillIndex;
  attachWebRoute(
    {
      get: () => ({ register: () => () => {} }),
      on: (name, fn) => {
        assert.equal(name, "webserver/index-inject");
        fillIndex = fn;
      },
      effect: (fn) => fn(),
    },
    {},
  );
  for (const peer of [undefined, { principal: { kind: "guest" } }]) {
    const rows = [];
    fillIndex(rows, peer);
    assert.equal(rows.length, 0);
  }
  const ownerRows = [];
  fillIndex(ownerRows, { principal: { kind: "owner" } });
  assert.equal(ownerRows[0].value.path, "/plugins/dsh-basalt/action");
  assert.match(ownerRows[0].value.token, /^[0-9a-f]{64}$/);
});

test("DSH engine and peer semver ranges accept 0.2.2-rc.4+, 0.3.0-rc.*, 0.3.x and reject 1.0.0-rc.1", () => {
  const pkg = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  );
  const expected =
    ">=0.2.2-rc.4 <0.2.3-0 || >=0.3.0-rc.1 <0.3.1-0 || >=0.3.0 <1.0.0";
  assert.equal(pkg.engines.dsh, expected);
  assert.equal(pkg.peerDependencies["@deepseek-ai/dsh-llm"], expected);
  assert.equal(pkg.peerDependencies["@deepseek-ai/dsh-llm-pi-ai"], expected);

  // Validate exact npm semver comparator semantics (prerelease tuple matching).
  const parse = (v) => {
    const [core, pre] = v.split("-");
    const [maj, min, pat] = core.split(".").map(Number);
    const preParts = pre
      ? pre.split(".").map((x) => (/^\d+$/.test(x) ? Number(x) : x))
      : null;
    return { maj, min, pat, pre: preParts };
  };
  const cmpPre = (a, b) => {
    if (!a && !b) return 0;
    if (!a) return 1;
    if (!b) return -1;
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      if (i >= a.length) return -1;
      if (i >= b.length) return 1;
      if (a[i] === b[i]) continue;
      if (typeof a[i] === "number" && typeof b[i] === "number")
        return a[i] - b[i];
      if (typeof a[i] === "number") return -1;
      if (typeof b[i] === "number") return 1;
      return a[i] < b[i] ? -1 : 1;
    }
    return 0;
  };
  const cmp = (a, b) =>
    a.maj - b.maj || a.min - b.min || a.pat - b.pat || cmpPre(a.pre, b.pre);
  const satisfies = (version, range) => {
    const v = parse(version);
    return range.split("||").some((clause) => {
      const comps = clause
        .trim()
        .split(/\s+/)
        .map((tok) => {
          const m = tok.match(/^(>=|<)(.+)$/);
          return { op: m[1], ver: parse(m[2]) };
        });
      if (
        v.pre &&
        !comps.some(
          (c) =>
            c.ver.pre &&
            c.ver.maj === v.maj &&
            c.ver.min === v.min &&
            c.ver.pat === v.pat,
        )
      )
        return false;
      return comps.every((c) =>
        c.op === ">=" ? cmp(v, c.ver) >= 0 : cmp(v, c.ver) < 0,
      );
    });
  };
  for (const ok of [
    "0.2.2-rc.4",
    "0.2.2-rc.5",
    "0.2.2",
    "0.3.0-rc.1",
    "0.3.0-rc.4",
    "0.3.0-rc.9",
    "0.3.0",
    "0.3.1",
    "0.4.0",
  ])
    assert.equal(satisfies(ok, expected), true, ok);
  for (const bad of ["0.2.2-rc.3", "1.0.0-rc.1", "1.0.0"])
    assert.equal(satisfies(bad, expected), false, bad);
});
