import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { BasaltAdapter } from "../lib/adapter.js";

test("real DSH adapter preserves messages, streams tools + reasoning, honors output limits and authenticates", async (t) => {
  const captured = [];
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const bytes of req) body += bytes;
    captured.push({ body: JSON.parse(body), auth: req.headers.authorization });
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const base = {
      id: "fixture",
      object: "chat.completion.chunk",
      created: 1,
      model: "q",
    };
    const emit = (delta, reason = null) =>
      res.write(
        "data: " +
          JSON.stringify({
            ...base,
            choices: [{ index: 0, delta, finish_reason: reason }],
          }) +
          "\n\n",
      );
    emit({ role: "assistant", reasoning_content: "Let me check." });
    emit({ content: "OK" });
    emit({
      tool_calls: [
        {
          index: 0,
          id: "call_1",
          type: "function",
          function: { name: "lookup", arguments: '{"query":"hello"}' },
        },
      ],
    });
    emit({}, "tool_calls");
    res.end("data: [DONE]\n\n");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const profile = {
    id: "q",
    name: "Test Qwen",
    context: 32768,
    vision: false,
    model: {
      architecture: "qwen4exp",
      checkpointName: "Qwen3.8-Flash-Next",
      layerCount: 48,
      embeddingLength: 2560,
    },
  };
  let releases = 0;
  const service = {
    profiles: [profile],
    profile: () => profile,
    apiKey: "test-private-key",
    shutdown: new AbortController(),
    acquire: async () => ({
      state: { port: server.address().port },
      release() {
        releases++;
      },
    }),
  };
  const adapter = new BasaltAdapter({ get: () => undefined }, service);
  const call = await adapter.prepareCall("basalt", "q");
  assert.equal(call.model.reasoning.defaultEffort, "medium");
  const messages = [
      { role: "user", content: [{ type: "text", text: "Say OK" }] },
    ],
    original = structuredClone(messages);
  for (const effort of [
    undefined,
    "off",
    "low",
    "medium",
    "high",
    "uncensored",
    "uncensored-high",
    "medium",
  ]) {
    const chunks = [];
    for await (const chunk of call.stream({
      provider: "basalt",
      model: "q",
      messages,
      system: "Original instructions",
      maxTokens: 47,
      reasoningEffort: effort,
      tools: [
        {
          name: "lookup",
          description: "Look up an item",
          inputSchema: {
            type: "object",
            properties: { query: { type: "string" } },
          },
        },
      ],
    }))
      chunks.push(chunk);
    const { body, auth } = captured.at(-1);
    assert.equal(auth, "Bearer test-private-key");
    assert.equal(
      body.reasoning_effort,
      {
        off: "none",
        high: "xhigh",
        uncensored: "medium",
        "uncensored-high": "xhigh",
      }[effort] ??
        effort ??
        "medium",
    );
    assert.equal(body.experimental_speed_projection, undefined);
    assert.equal(
      body.model,
      effort === "uncensored" || effort === "uncensored-high"
        ? "q:steered"
        : "q",
    );
    assert.equal(body.max_completion_tokens ?? body.max_tokens, 47);
    assert.deepEqual(
      body.messages.filter((m) => m.role === "system"),
      [{ role: "system", content: "Original instructions" }],
    );
    assert.ok(
      body.messages.some((m) => JSON.stringify(m.content).includes("Say OK")),
    );
    assert.ok(chunks.some((c) => c.type === "text-delta" && c.text === "OK"));
    assert.ok(
      chunks.some((c) => c.type === "finish" && c.reason.kind === "tool-calls"),
    );
    if (effort === "off")
      assert.equal(body.chat_template_kwargs.enable_thinking, false);
  }
  assert.deepEqual(messages, original);
  assert.equal(releases, 8);

  // Exercise the real DSH image conversion into OpenAI content blocks.
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  const attachment = {
    attachmentId: "picture",
    mediaType: "image/png",
    width: 1,
    height: 1,
    bytes: png.length,
  };
  const store = {
    imageHostPath: () => undefined,
    readImageRequest: async (ref) => ({ ...ref, data: png }),
  };
  const vision = {
    ...profile,
    id: "ds",
    name: "DeepSeek",
    vision: true,
    model: {
      architecture: "deepseek41",
      checkpointName: "DeepSeek-V4.1-Flash-1017",
      layerCount: 40,
      embeddingLength: 5120,
      vision: true,
    },
  };
  const imageAdapter = new BasaltAdapter(
    { get: (key) => (key === "attachments" ? store : undefined) },
    { ...service, profile: () => vision },
  );
  await Array.fromAsync(
    imageAdapter.stream({
      provider: "basalt",
      model: vision.id,
      system: "Read the picture.",
      messages: [
        {
          role: "user",
          content: [
            { type: "image", attachment },
            { type: "text", text: "What is visible?" },
          ],
        },
      ],
      reasoningEffort: "off",
      maxTokens: 16,
    }),
  );
  const user = captured.at(-1).body.messages.find((m) => m.role === "user");
  assert.equal(
    user.content.find((c) => c.type === "image_url").image_url.url,
    "data:image/png;base64," + png.toString("base64"),
  );
  assert.equal(releases, 9);
});

test("failed/aborted streams always release GPU admission", async () => {
  const p = {
    id: "q",
    name: "Q",
    context: 32768,
    model: { architecture: "qwen35" },
  };
  let releases = 0;
  const shutdown = new AbortController();
  const service = {
    profiles: [p],
    profile: () => p,
    apiKey: "key",
    shutdown,
    acquire: async () => ({
      state: { port: 1 },
      signal: AbortSignal.abort(new Error("Aborted")),
      release() {
        releases++;
      },
    }),
  };
  const adapter = new BasaltAdapter({ get: () => undefined }, service);
  const call = await adapter.prepareCall("basalt", "q");
  try {
    for await (const _ of call.stream({
      provider: "basalt",
      model: "q",
      messages: [],
    }))
      void _;
  } catch {}
  assert.equal(releases, 1);
});

test("first request applies the mode for a newly identified checkpoint and releases on error", async () => {
  let p = { id: "offline", model: { architecture: "qwen4exp" } },
    released = 0,
    wire,
    wireModel;
  const service = {
    profile: () => p,
    shutdown: new AbortController(),
    acquire: async () => {
      p = {
        ...p,
        model: {
          architecture: "qwen4exp",
          checkpointName: "Qwen3.8-Flash-Next",
          layerCount: 48,
          embeddingLength: 2560,
        },
      };
      return {
        state: {},
        release() {
          released++;
        },
      };
    },
  };
  const adapter = new BasaltAdapter({}, service);
  adapter.delegate = (
    _provider,
    _profile,
    _state,
    payload,
    _effort,
    model,
  ) => ({
    resolveModel: async () => ({}),
    prepareCall: async () => ({
      async *stream() {
        wire = payload;
        wireModel = model;
        yield { type: "finish" };
      },
    }),
  });
  const call = await adapter.prepareCall("basalt", p.id);
  await Array.fromAsync(call.stream({ reasoningEffort: "medium" }));
  assert.equal(wire.experimental_speed_projection, undefined);
  assert.equal(wireModel, "offline");
  await assert.rejects(
    Array.fromAsync(call.stream({ reasoningEffort: "invalid" })),
  );
  assert.equal(released, 2);
});

test("DeepSeek reconnected before model resolution or during acquisition preserves the advertised reasoning level", async () => {
  for (const online of [false, true]) {
    const pack = {
      architecture: "deepseek41",
      size: 97,
      path: "/mounted/pack.basalt",
    };
    const full = {
      ...pack,
      checkpointName: "DeepSeek-V4.1-Flash-1017",
      layerCount: 40,
      embeddingLength: 5120,
    };
    const p = { id: "old", model: pack };
    let wire;
    const service = {
      profiles: [p],
      profile: () => p,
      shutdown: new AbortController(),
      inspectModel: async () => {
        if (!online) throw Object.assign(Error("offline"), { code: "ENOENT" });
        return full;
      },
      acquire: async () => {
        p.model = full;
        return { state: {}, release() {} };
      },
    };
    const adapter = new BasaltAdapter({}, service);
    adapter.delegate = (_provider, _profile, _state, payload) => ({
      resolveModel: async () => ({}),
      prepareCall: async () => ({
        async *stream() {
          wire = payload;
          yield { type: "finish" };
        },
      }),
    });
    const call = await adapter.prepareCall("basalt", p.id);
    assert.equal(p.model, pack);
    const info = call.model.reasoning;
    assert.equal(info.defaultEffort, online ? "medium" : "high");
    assert.equal(
      info.efforts.some((e) => e.id === "medium"),
      true,
    );
    // Harness fills in the advertised default before entering the stream.
    await Array.fromAsync(call.stream({ reasoningEffort: info.defaultEffort }));
    assert.equal(wire.reasoning_effort, online ? "medium" : "high");
    await Array.fromAsync(
      call.stream({ reasoningEffort: online ? "high" : "max" }),
    );
    assert.equal(wire.reasoning_effort, "xhigh");
    const next = await adapter.prepareCall("basalt", p.id);
    assert.equal(next.model.reasoning.defaultEffort, "medium");
    await Array.fromAsync(next.stream({ reasoningEffort: "high" }));
    assert.equal(wire.reasoning_effort, "xhigh");
  }
});

test("DeepSeek 1214 adapter routes Uncensored and Uncensored Max to the :steered alias with native efforts", async () => {
  const p = {
    id: "ds1214",
    model: {
      architecture: "deepseek41",
      checkpointName: "DeepSeek-V4.1-Flash-1214",
      layerCount: 40,
      embeddingLength: 5120,
    },
  };
  const seen = [];
  const service = {
    profiles: [p],
    profile: () => p,
    shutdown: new AbortController(),
    acquire: async () => ({ state: {}, release() {} }),
  };
  const adapter = new BasaltAdapter({}, service);
  adapter.delegate = (
    _provider,
    _profile,
    _state,
    payload,
    _effort,
    model,
  ) => ({
    resolveModel: async () => ({}),
    prepareCall: async () => ({
      async *stream(opts) {
        seen.push({
          model,
          wire: payload.reasoning_effort,
          pi: opts.reasoningEffort,
          proj: payload.experimental_speed_projection,
        });
        yield { type: "finish" };
      },
    }),
  });
  const call = await adapter.prepareCall("basalt", p.id);
  assert.equal(call.model.reasoning.defaultEffort, "high");
  await Array.fromAsync(call.stream({ reasoningEffort: "uncensored" }));
  await Array.fromAsync(call.stream({ reasoningEffort: "uncensored-max" }));
  await Array.fromAsync(call.stream({ reasoningEffort: "max" }));
  assert.deepEqual(seen, [
    { model: "ds1214:steered", wire: "high", pi: "high", proj: undefined },
    { model: "ds1214:steered", wire: "max", pi: "xhigh", proj: undefined },
    { model: "ds1214", wire: "max", pi: "xhigh", proj: undefined },
  ]);
});
