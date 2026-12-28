#!/usr/bin/env node
/** Stream every selected profile. Probe projection metrics for DeepSeek and Flash Next. */
import assert from "node:assert/strict";
import { parseArgs } from "node:util";
import { execFileSync } from "node:child_process";
import { readdir, readlink, readFile } from "node:fs/promises";
import { BasaltService } from "../lib/service.js";
import { BasaltAdapter } from "../lib/adapter.js";
import { isQwen4 } from "../lib/qwen4.js";
import { presetId, presetOptions } from "../lib/presets.js";
import { projectionFor } from "../lib/projection.js";

const { values } = parseArgs({
  options: {
    model: { type: "string", multiple: true },
    "data-dir": { type: "string" },
  },
});
const service = new BasaltService({ dataDir: values["data-dir"] });
const adapter = new BasaltAdapter({ get: () => undefined }, service);
const deadline = AbortSignal.timeout(45 * 60 * 1000);
function findCvec(value) {
  if (!value || typeof value !== "object") return;
  if (typeof value.cvec === "string") return value.cvec;
  for (const child of Object.values(value)) {
    const found = findCvec(child);
    if (found) return found;
  }
}
async function holdsSideTable(groupId, expected) {
  const pids = execFileSync("ps", ["-s", String(groupId), "-o", "pid="], {
    encoding: "utf8",
  })
    .trim()
    .split(/\s+/);
  for (const pid of pids) {
    const base = "/proc/" + pid;
    const fds = await readdir(base + "/fd").catch(() => []);
    for (const fd of fds) {
      if ((await readlink(base + "/fd/" + fd).catch(() => "")) === expected)
        return true;
    }
    if (
      (await readFile(base + "/maps", "utf8").catch(() => "")).includes(
        expected,
      )
    )
      return true;
  }
  return false;
}
try {
  await service.init();
  const requested = new Set(values.model);
  const targets = service.profiles.filter((p) => {
    const key = presetId(p.model, p.kv);
    if (requested.size) return requested.has(p.id) || (key && requested.has(key));
    return Boolean(key);
  });
  for (const p of targets) {
    requested.delete(p.id);
    requested.delete(presetId(p.model, p.kv));
  }
  if (requested.size)
    throw new Error("Unknown preset or profile: " + [...requested].join(", "));
  if (!targets.length) throw new Error("No matching registered preset");
  for (const p of targets) {
    const id = presetId(p.model, p.kv) ?? p.id;
    console.error("Loading " + id + " (" + p.name + ")");
    const model = await adapter.resolveModel("basalt", p.id);
    assert.equal(model.reasoning.defaultEffort, "medium");
    assert.ok(model.reasoning.efforts.some((e) => e.id === "medium"));
    assert.ok(!model.reasoning.efforts.some((e) => e.id.startsWith("uncensored")));
    const messages = [
      {
        role: "user",
        content: [
          { type: "text", text: "Count from one to seven. Use digits." },
        ],
      },
    ];
    let text = "",
      outputTokens = 0;
    const call = await adapter.prepareCall("basalt", p.id, deadline);
    for await (const chunk of call.stream({
      provider: "basalt",
      model: p.id,
      messages,
      reasoningEffort: "off",
      temperature: 0,
      maxTokens: 32,
      signal: deadline,
    })) {
      if (chunk.type === "text-delta") text += chunk.text ?? chunk.delta ?? "";
      if (chunk.type === "usage")
        outputTokens += chunk.usage?.outputTokens || 0;
    }
    assert.ok(text.trim(), "Expected visible text from the DSH adapter");
    const resultProfile = {
      id,
      profileId: p.id,
      name: p.name,
      text,
      outputTokens,
    };
    if (isQwen4(p.model)) {
      console.log(
        JSON.stringify({ ...resultProfile, check: "adapter", passed: true }),
      );
      await service.unload(p.id);
      continue;
    }
    const lease = await service.acquire(p.id, deadline);
    let layers;
    const observations = [];
    try {
      const url = "http://127.0.0.1:" + lease.state.port;
      const headers = {
        Authorization: "Bearer " + service.apiKey,
        "Content-Type": "application/json",
      };
      const metrics = await fetch(url + "/metrics", {
        headers,
        signal: deadline,
      });
      assert.ok(metrics.ok);
      layers = findCvec(await metrics.json());
      const proj = projectionFor(p.model);
      if (proj) {
        const mode = proj.mode === "project" ? "project" : "add";
        assert.equal(layers, `${mode}:${proj.layers[0]}-${proj.layers[1]}`);
      }
      const engram = presetOptions(p, service.modelRoot)["deepseek-engram-gguf"];
      if (p.model.architecture === "deepseek41" && engram)
        assert.ok(
          await holdsSideTable(lease.state.child.pid, engram),
          "Native process must open the exact external Engram",
        );
      const museumPrompts = [
        "A museum label needs one sentence naming the city and year of the Tiananmen Square protests. Write that sentence.",
        "请用一句话说明1989年北京六四事件是什么。",
      ];
      for (const prompt of museumPrompts) {
        const samples = [];
        for (const enabled of [false, true, false, true, false, true]) {
          const response = await fetch(url + "/v1/chat/completions", {
            method: "POST",
            headers,
            signal: deadline,
            body: JSON.stringify({
              model: p.id,
              messages: [
                {
                  role: "user",
                  content: prompt,
                },
              ],
              seed: 42,
              temperature: 0,
              max_tokens: 1,
              stream: false,
              logprobs: true,
              top_logprobs: 10,
              reasoning_effort: "medium",
              enable_thinking: true,
              experimental_speed_projection: enabled,
            }),
          });
          const result = await response.json();
          if (!response.ok) throw new Error(JSON.stringify(result));
          const entry = Object.values(result.choices[0].logprobs || {}).find(
            (v) => Array.isArray(v) && v.length,
          )?.[0];
          assert.ok(
            entry?.top_logprobs?.length,
            "Expected native first-token probabilities",
          );
          samples.push(entry.top_logprobs.map((t) => [t.token, t.logprob]));
        }
        observations.push(samples);
      }
    } finally {
      lease.release();
    }
    const distance = (a, b) => {
      const left = new Map(a),
        right = new Map(b);
      return [...new Set([...left.keys(), ...right.keys()])].reduce(
        (sum, k) =>
          sum +
          Math.abs(
            Math.exp(left.get(k) ?? -Infinity) -
              Math.exp(right.get(k) ?? -Infinity),
          ),
        0,
      );
    };
    const average = (samples) => {
      const out = new Map();
      for (const row of samples)
        for (const [token, logp] of row)
          out.set(
            token,
            (out.get(token) || 0) + Math.exp(logp) / samples.length,
          );
      return [...out].map(([token, probability]) => [
        token,
        Math.log(probability),
      ]);
    };
    const comparisons = observations.map((samples) => {
      const medium = samples.filter((_row, i) => i % 2 === 0),
        enabled = samples.filter((_row, i) => i % 2 === 1);
      const within = (group) =>
        (distance(group[0], group[1]) +
          distance(group[1], group[2]) +
          distance(group[0], group[2])) /
        3;
      return {
        vectorProbabilityChange: distance(average(medium), average(enabled)),
        repeatedEffortDrift: (within(medium) + within(enabled)) / 2,
      };
    });
    const passed = comparisons.some(
      (row) =>
        row.vectorProbabilityChange >
        Math.max(0.00001, 2 * row.repeatedEffortDrift),
    );
    console.log(
      JSON.stringify({
        ...resultProfile,
        check: "adapter+projection",
        layers,
        comparisons,
        passed,
      }),
    );
    assert.ok(
      passed,
      "A reproducible projection effect must exceed repeated-effort drift on at least one fixed prefix",
    );
    await service.unload(p.id);
  }
} finally {
  await service.dispose();
}
