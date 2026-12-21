import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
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

test("DSH engine and peer semver ranges accept 0.2.2-rc.4+, 0.3.0-rc.*, 0.3.x and reject 1.0.0-rc.1 in both modes", () => {
  const pkg = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  );
  const expected =
    ">=0.2.2-rc.4 <0.2.3-0 || >=0.3.0-rc.1 <0.3.1-0 || >=0.3.0 <1.0.0-0";
  assert.equal(pkg.engines.dsh, expected);
  assert.equal(pkg.peerDependencies["@deepseek-ai/dsh-llm"], expected);
  assert.equal(pkg.peerDependencies["@deepseek-ai/dsh-llm-pi-ai"], expected);

  const require = createRequire(import.meta.url);
  const semver = require(
    join(
      dirname(realpathSync(process.execPath)),
      "../lib/node_modules/npm/node_modules/semver",
    ),
  );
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
  ]) {
    assert.equal(semver.satisfies(ok, expected), true, ok);
    assert.equal(
      semver.satisfies(ok, expected, { includePrerelease: true }),
      true,
      ok + " (includePrerelease)",
    );
  }
  for (const bad of [
    "0.2.2-rc.3",
    "0.2.3-rc.1",
    "0.3.0-rc.0",
    "1.0.0-rc.1",
    "1.0.0",
  ]) {
    assert.equal(semver.satisfies(bad, expected), false, bad);
    assert.equal(
      semver.satisfies(bad, expected, { includePrerelease: true }),
      false,
      bad + " (includePrerelease)",
    );
  }
});
