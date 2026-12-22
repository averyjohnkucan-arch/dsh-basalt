# NVIDIA Qwen4 35B A3B on DSH

This local build keeps the NVIDIA NVFP4 target, NVFP4 KV, 1,048,576-token allocation, vision and DFlash2 K7. It enables sleeping CUDA waits on single-GPU Qwen4 A3B serving. The saved NVIDIA profile on this 8P + 16E laptop places eight engine workers on CPUs 0–7 and the host thread on CPU 8. The original 16E worker layout remains supported. Check the local topology before importing either CPU mask.

For this checkpoint only, the plugin sends the first text or reasoning delta immediately and groups adjacent deltas for up to 36 ms. It sends tools, block boundaries and finish events separately. This reduces DSH WebSocket traffic. It does not modify Chrome or change the gateway heartbeat timeout.

## Per-reply effort and shared history

On both NVFP4 KV and INT8 KV, the DSH adapter sends one temporary system turn immediately before the assistant reply, after any user messages and tool results. It contains only Qwen4's standard effort sentence. Off, Low, Medium and High select Qwen4's native off, low, high and xhigh respectively. Off still closes the thinking block. The temporary turn never enters the saved DSH history.

The default Qwen4 encoder puts this sentence before the tools and system prompt. Even one different early token can make the rest of the conversation ineligible for reuse. The adapter uses `chat_template_kwargs.dsh_neutral` to suppress that opening sentence, keeps the existing roles as Basalt normally interprets them, and appends a fixed instruction for this reply only. The server config sets `tail-role-token` to 8678, the token for `system` after `<|im_start|>` in this NVIDIA pack. This makes Basalt checkpoint the history immediately before the temporary turn. Keep both settings together. Check the tokenizer again before applying this to another checkpoint.

Expect one fresh prefill when moving from an older prompt layout. After that, ordinary effort changes can share the same history. New messages, changes to tools or earlier history, and cache eviction can still require reading tokens. This is a DSH adapter behavior. A direct API client using the unmodified model template still receives the original leading instruction.

To verify, use the same history and tools in Off and Medium, then append an answer, a follow-up and a tool result while changing effort again. Compare `timings.cache_n` to `usage.prompt_tokens`. In the isolated 38,707-token Off to Medium test, both KV formats reused 38,690 tokens. The follow-up and tool-result requests read 44 and 50 new tokens respectively. These counts depend on the test text and tokenizer.

## Per-chat projection and cache

Medium and Uncensored use the same underlying reasoning effort. Only Uncensored enables a per-layer residual projection at scale 1.5 on layers 8 through 34 inclusive. On profiles with `cvec-decode-only: true` (such as `NeutralDecode`), prompt prefill stays 100% neutral and cache reuse stays 99.1–99.9% across Medium ↔ Uncensored and cross-chat toggles. Without `cvec-decode-only`, the projection applies during both prompt reading and generation with mode-separated caches (switching back to Medium still reuses ~99.1% of the untouched neutral cache). No LoRA or weight edit is involved.

Basalt includes the vector configuration in the disk cache identity and distinguishes the on/off state when matching prefixes. The first request in a different mode may need a full prefill. Each mode can be restored later if its entry is still available and the prompt prefix matches. The existing RAM and disk budgets are shared across entries. A change of model, engine cache format, vector or cache directory can also make earlier entries ineligible.

To verify, send the same long prompt in Medium and Uncensored. Repeat each request, unload cleanly and reopen the same profile. In the engine log, look for the projection mode, layer range and reads from disk for both variants. Compare cached token counts with the prompt length. Never infer a cache hit from how long an answer took.

## Attribution

The NVIDIA projection vector comes from [lilcheaty, Qwen4-35B-A3B refusal projection GGUF](https://huggingface.co/lilcheaty/Qwen4-35B-A3B-refusal-projection-gguf), licensed under [Apache 2.0](https://www.apache.org/licenses/LICENSE-2.0) (`Qwen4-35B-A3B-experimental-speed-projection.gguf`, packaged unchanged as `assets/qwen4-35b-lilcheaty-projection.gguf` with SHA-256 `c457b10f1e9996c04fde29cdb7aef5f7d63ab0920785f89b6958f5bb8c0704de`). The previous [Cudecnik steering matrix](https://huggingface.co/Cudecnik/Qwen4-35B-A3B-steering-matrix/tree/671ab98d43978f1dc621cb91310d75de6c75a3d2/vectors/qwen4-35b-a3b/refusal) asset (`nvidia-qwen4-35b-projection.gguf`, CC BY 4.0) remains in `assets/` for backwards compatibility.
