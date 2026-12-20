# NVIDIA Qwen4 35B A3B on DSH

This local build keeps the NVIDIA NVFP4 target, NVFP4 KV, 1,048,576-token allocation, vision and DFlash2 K7. It enables sleeping CUDA waits on single-GPU Qwen4 A3B serving. The saved NVIDIA profile on this 8P + 16E laptop places eight engine workers on CPUs 0–7 and the host thread on CPU 8. The original 16E worker layout remains supported. Check the local topology before importing either CPU mask.

For this checkpoint only, the plugin sends the first text or reasoning delta immediately and groups adjacent deltas for up to 36 ms. It sends tools, block boundaries and finish events separately. This reduces DSH WebSocket traffic. It does not modify Chrome or change the gateway heartbeat timeout.

## Per-chat projection and cache

Medium and Uncensored use the same underlying reasoning effort. Only Uncensored enables a per-layer residual projection, at scale 1 on layers 12 through 29 inclusive. The switch affects prompt reading and generation. It changes probabilities and does not guarantee any particular output. No LoRA or weight edit is involved.

Basalt includes the vector configuration in the disk cache identity and distinguishes the on/off state when matching prefixes. The first request in a different mode may need a full prefill. Each mode can be restored later if its entry is still available and the prompt prefix matches. The existing RAM and disk budgets are shared across entries. A change of model, engine cache format, vector or cache directory can also make earlier entries ineligible.

To verify, send the same long prompt in Medium and Uncensored. Repeat each request, unload cleanly and reopen the same profile. In the engine log, look for the projection mode, layer range and reads from disk for both variants. Compare cached token counts with the prompt length. Never infer a cache hit from how long an answer took.

## Attribution

The NVIDIA vector comes from [Cudecnik, Qwen4-35B-A3B steering matrix](https://huggingface.co/Cudecnik/Qwen4-35B-A3B-steering-matrix/tree/671ab98d43978f1dc621cb91310d75de6c75a3d2/vectors/qwen4-35b-a3b/refusal), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The original file is `refusal-projection.unit.gguf` with SHA-256 `8ad44757d0af45c66f5cf76a94a5b6784e086c151b9f62c04171220e26e6f516`. This package uses a new name and a Basalt-compatible GGUF header with the qwen4exp model hint. All 18 FP32 direction tensors are unchanged. The packaged checksum is `1b4adc0226afbc16eaaa9aabbfb2c2c3d3ebc17dc9c388103e06379867af815d`.
