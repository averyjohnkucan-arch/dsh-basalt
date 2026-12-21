# DeepSeek 1214 warm new-chat latency in DSH

Local handoff, 2026-12-19. Basalt provider 0.5.12-rc.2-prefix.1. Applies to both quantized and native DeepSeek 1214 chat profiles. Only the 96 GiB IQ1_M profile was timed.

## Parallel DeepSeek chats

Starting with engine 0.7.3-dsh.1214.6, a second DeepSeek slot can copy a matching checkpoint from another active or idle slot. The engine copies complete compressed GPU rows, mounts the saved rolling attention and partial compressor state, and restores the matching token history for Engram. Subsequent writes stay in the receiving slot. This uses the existing KV pool.

Starting with engine 0.10.0-dsh.1214.2, four-slot DeepSeek 1214 profiles also share neutral prompt prefixes across Off, Low, High, Max and Uncensored. Prefill always runs neutrally, Uncensored applies its additive vector during decode only (including mixed concurrent batches), and each steered slot rewinds to its neutral prompt checkpoint when its turn finishes. To check parallel reuse, wait for the first chat to begin generating, then start a new chat on the same loaded profile with the same workspace, tools and system instructions. Look for the engine log entries containing “DSH decode vector: neutral prefill enabled” and “gave back”, and compare reused tokens with the prompt length. The timestamp, new request and reply header still need prefill. A simultaneous cold start before the first checkpoint exists, a different profile, an evicted checkpoint or a changed prefix can still require a full read.

## Why a greeting took seconds

Basalt can restore the model state for an identical sequence of tokens. In this configuration its shared root checkpoint ends immediately before the first user turn. DSH used to send the greeting first, then the runtime snapshot, skill catalog and clock. Even when the snapshot and catalog were identical, they came after the checkpoint. Their model state depended on the greeting. A new chat had to process all 577 remaining tokens. A 95.6% hit rate hid that cost.

The adapter now sends the stable system prompt, tools and snapshot data before the first user turn. A compact timestamp with the browser time zone follows, then the actual user message. The timestamp stays fresh. Putting it in the shared prefix would cause that prefix to change between chats. A new chat can now reuse the work through the catalog. The total prompt grew slightly because the metadata is encoded and labeled.

## Where to look

- Provider entry point in lib/adapter.js calls arrangePrefix in lib/prompt-prefix.js just before streaming. Basalt's root_boundary is in src/program/serve/prompt_parts.hpp and is called from request_prefill.cpp.
- The change affects the outgoing request. Stored DSH events still show the original order. Check engine reuse counters or the serialized request roles before diagnosing a regression.
- Only recognized first-turn DSH metadata qualifies. Runtime and skill text is JSON-encoded and labeled untrusted reference data in the system prefix. That label cannot guarantee isolation. Never promote user text, attachments, retrieval results or tool output. Preserve the user role and later turns. Unexpected forms or clock formats bypass the optimization. Check these guards after DSH updates. Qwen4 chat profiles also use this prefix arrangement (with `withTurnEffort` preserving contiguous leading system turns), while non-chat purposes bypass it.
- A different tool list, workspace snapshot, catalog, system prompt or model can require a fresh checkpoint. Cold model loading, cache eviction, queuing and reasoning before visible text can all add delay.

## Evidence and regression check

Use one loaded model, one chat at a time, the same workspace, tools and reasoning setting. Prime once, then start two distinct new sessions with different greetings and timestamps. Look in ~/.cache/basalt/*/engine.log for the line reporting prompt tokens, reused tokens, tokens read and milliseconds. Measure the first streamed delta and the first visible text separately. Do not log private prompts.

| Observation | Reused | Read | Engine prefill | First delta | Visible text |
| --- | ---: | ---: | ---: | ---: | ---: |
| Original warm DSH greeting | 12,435 | 577 | 6.429 s | unmeasured here | 7.97 s from turn start |
| New replay, cold prefix, model loaded | 0 | 13,085 | 23.972 s | 24.63 s | 27.14 s |
| New warm replay, Hello | 13,053 | 32 | 1.302 s | 1.38 s | 2.55 s |
| New warm replay, Good morning | 13,053 | 33 | 1.200 s | 1.26 s | 2.56 s |

The replay used the saved DSH system prompt and 42 tool definitions with high reasoning. Replay timings start at adapter dispatch and exclude the browser and earlier harness work. The old 6.429 s was engine prefill, not measured first-token latency. Compare engine prefill across rows. The warm Hello replay read 94.5% fewer tokens and spent about 80% less time in prefill. These are individual observations, not a latency guarantee.
