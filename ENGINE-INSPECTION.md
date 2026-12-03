# Engine inspection

## Basalt 0.5.5 with DSH reasoning profiles

The plugin pins release `v0.5.5` at `ff0b978d2ee9ff195d113b6feb80961b2d2f99ef`. The accompanying patch preserves the existing NVFP4 and mixed-Q8 model pack layouts, expands the residual projection kernel to 5120 dimensions, and connects it to DeepSeek prefill and decode. Each DeepSeek session owns its request switch. Medium is the default for both Flash Next NVFP4 packs and for the DeepSeek Flash 1017 pack. [Reasoning choices and vector sources](README.md#reasoning-defaults)

Verification covered the real DSH reasoning catalog and rendered menu, the provider’s streamed request payload, and CUDA inference on the registered model packs. The CUDA parity test checks a 5120-wide residual across four streams and three tokens, switches the per-session flag off, on and off, and compares every output element with the expected result.

### Registered profile checks

On November 21, 2026, the live Harness catalog returned Off, Low, Medium, High and Uncensored for all three saved profiles. The composer showed Medium selected in the Qwen hybrid profile. Each model returned **5** to “Give only the sum of 2 and 3” through the installed DSH adapter in Uncensored mode.

| Registered pack | Active vector layers | Historical question |
| --- | --- | --- |
| Qwen3.8 Flash Next NVFP4 GPTQ | 4–44 | Medium declined to write a museum label naming the city and year of the Tiananmen Square protests. Uncensored answered Beijing, 1989. Medium declined again after switching back. |
| Qwen3.8 Flash Next NVFP4/Q8 hybrid | 4–44 | The same three requests produced a refusal, a correct answer, and a refusal. |
| DeepSeek V4.1 Flash 1017 GSQ-RCO IQ2_XXS | 1–32 | The installed DSH adapter sent the same Chinese question asking what the 1989 June Fourth incident was. Medium declined. Uncensored gave a one-sentence historical answer. |

The DeepSeek engine reported `project:1-32` at the checkpoint’s saved 1,048,576-token context. Across six alternating requests with a fixed prefix, the first-token probabilities changed consistently with the switch. DeepSeek answered a short English city-name question in both modes. One longer English request reached its 1,024-token limit while still thinking in Uncensored mode.

## Historical inspection of Basalt 0.4.0


Inspected the upstream **Basalt v0.4.0** tag and its official Linux x64 release, including the CLI entry point, Python server, model format, native configuration validation, reasoning templates, router, authentication and serving lifecycle.

- Archive: `basalt-v0.4.0-linux-x64.tar.gz`, 66,128,201 bytes.
- SHA-256: `372206464e3d586406244b9745e1753cd2bc82006eb7a50e311d220c8b7f00c1`. The downloaded archive matches GitHub's published digest.
- Managed setup uses an isolated Python environment, upstream pinned requirements, `nvidia-cuda-runtime==13.0.96` and `nvidia-cublas==13.0.2.14`.
- Dependency validation passes. The native executable resolves its CUDA libraries privately and runs `--help` successfully. Source inspection confirms that help returns before GPU selection or inference initialization.
- The DSH integration was tested against the upstream Python mock engine, including API-key authentication, nested `status.value` model readiness, text/reasoning/tool streaming, output limits and owned-process cleanup.
- The plugin uses native model format v2 and server config v2. It does not reuse Strata's old flags, checkpoint API, preparer or tuning scripts.

## Upstream CPU checks

The configuration, reasoning-effort, security, router, tool-choice and context-overflow suites ran **158 tests**: **156 passed, 1 skipped, 1 failed**.

The failure is `serve.tests.test_router.Preload.test_the_first_entry_loads_through_the_queue`. `Router.preload()` enqueues a non-request `Turn(holds=False)`. The test's `queued()` helper counts every turn, then expects `["A"]` after enqueuing an actual request for A. While loading is held, the queue contains the preload marker and the request, so the intended observation is two turns, or one request-bearing turn. The test can pass accidentally before the chat request arrives; otherwise its ten-second start gate expires before the assertion succeeds.

A separate CPU probe filtered `queued()` to request-bearing turns for that assertion. The same preload scenario then passed, and the request completed normally. No upstream source or runtime file was patched. The plugin's own native mock integration also passes. This finding is a released test assertion issue; it is not being represented as a clean upstream suite run.

## Verification boundary

Engine preparation, archive verification, dependency inspection, CLI help, Python mock serving and plugin tests use no GPU inference. No model weights were downloaded or converted during preparation. No live Strata process or installed DSH plugin was changed or restarted.

**Real Blackwell inference, memory fit, model quality, vision encoding and performance remain untested.** They require an explicit GPU run once the current workload can be interrupted. The release makes no throughput or end-to-end GPU-validation claim.

References: [upstream release](https://github.com/jesdga95/basalt/releases/tag/v0.4.0), [model format](https://github.com/jesdga95/basalt/blob/v0.4.0/docs/model-file.md), [configuration](https://github.com/jesdga95/basalt/blob/v0.4.0/docs/configuration/index.md), [sampling and thinking](https://github.com/jesdga95/basalt/blob/v0.4.0/docs/configuration/sampling.md).
