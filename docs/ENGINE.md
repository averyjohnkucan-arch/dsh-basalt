# Engine

The merged Basalt 0.7.3 runtime in dsh-basalt 0.5.12-rc.1 serves DeepSeek V4.1 Flash, Qwen 3.8 Flash Next and Qwen4-35B-A3B.

## Source and verification

| Item | Value |
| --- | --- |
| [Upstream](https://github.com/jesdga95/basalt/commit/e26fa1a5c0d0be8f45979a79dd5426b8b32ccedc) | `e26fa1a5c0d0be8f45979a79dd5426b8b32ccedc` (0.7.3) |
| [Merged features](https://github.com/averyjohnkucan-arch/basalt/commit/27fab8d14f0c8385fac9de6776d10aca430fbd84) | `27fab8d14f0c8385fac9de6776d10aca430fbd84` |
| Local source after [applying the patch](../patches/basalt-0.7.3-dsh.patch) | [`nativeRevision`](../engine.json) |
| Package checksums | [engine.json](../engine.json) |

## DeepSeek tiers

The installer and the runtime verify the SHA-256 digests of all four bundled Qwen and DeepSeek expert rankings. If a ranking is missing or damaged, prepare the runtime again to restore it from the release archive.

On one card with compact IQ1_M, IQ2_XXS or IQ2_XS experts, the GPU can fetch ready pinned expert data over PCIe while the CPU waits for file-backed experts. An SSD read reserves space in pinned RAM before the data arrives. The transfer queue excludes that space until the read completes. Frozen tiers, other architectures and the adaptive policy for fully resident models retain their upstream behavior.

The four DeepSeek profiles share one external Engram table, one pack and one ranking file. Each uses plain decoding, FP8 KV, 1,048,576 tokens of context and up to 21 CPU workers. Their expert budgets are 96, 64, 48 and 32 GiB. Available CPU time and affinity can reduce the worker count. The service memory limit can lower effective residency. See [profile selection](PLUGIN.md) for the meaning of the measured rates.

## Other merged features

### Q8_0 AVX-VNNI-INT8 dispatch

The CPU probes for the AVX-VNNI-INT8 instruction set before selecting the Q8_0 dot-product table. AVX-512 takes priority and AVX2 is the fallback. Compact IQ experts use their own native IQ paths.

### DeepSeek control vector

`src/models/deepseek41/{session_step.cpp,session_batch.cpp,prefill.cpp}` apply a residual control vector on layers 1 through 32. The kernel lives in `src/kernels/cuda/cvec.cu`. Each projection spans 5,120 embedding values. DeepSeek uses a per-session enable flag. Flash Next uses a shared switch. The provider sends the selected mode with each request. Switching modes changes the cache identity.

### DeepSeek external Engram

`--deepseek-engram-gguf` loads a side Engram table in place of the copy inside the pack. The shipped split DeepSeek pack contains a sparse placeholder. It requires the matching external file. The loader compares row counts at layer boundaries. Changing the table changes the conversation cache identity.

### Flash Next hybrid experts

The hybrid pack combines NVFP4 and Q8 projections. The CPU and CUDA paths use the corresponding mixed layout for expert weights and their scales. The two shipped Flash Next profiles use streamed KV. K8V4 is available only with an unstreamed cache.

### F8_E4M3 per-layer token embeddings

Qwen3.8 Flash Next packs store the PLE table as one E4M3 byte per value plus a scale in metadata (`basalt.ple.scale`, mirrored as `strata.ple.scale`). `PleTable::open` reads the scale for F8 packs and `decode` multiplies each code by it. Missing or invalid scale rejects the pack at load with a clear message.

### Qwen4

Qwen4 model preparation verifies its original files, including the expert ranking, and uses the same managed Python and native executable as the other models. The Qwen4 adapter keeps the saved cache format, placement, vision and draft settings. At launch it checks the physical allocation reported by the engine. The original MTP text vocabulary is bundled with the adapter. The DFlash2 draft is embedded in the NVFP4 pack and separate for Q8.

## Build and install

Run `bash scripts/build-native.sh /new/build/directory`. The candidate uses CUDA 13.1, GCC 14.4, CMake 4.5 and Ninja on Linux x86-64, with all models and sm_120a enabled. The script checks the revision and patch digest, builds the executable, removes its development library search path and prepares the local archives. A different native build requires updated fingerprints.

The package contains `native/basalt.gz` and `native/runtime.tar.gz`. The installer verifies both and the uncompressed binary. It provisions a Python 3.12 environment under `runtime/v0.7.3` with the pinned CUDA 13 runtime and cuBLAS. Old managed versions stay available for rollback. At launch the provider checks the runtime receipt, native hash, required server files and CUDA libraries. Qwen4 keeps its own setup state. The provider starts its server from the shared runtime.

## Limits

**DeepSeek control vector toggles invalidate the prompt cache.** The vector changes hidden states before attention, so cached K/V from the other mode cannot serve the request.

**Qwen4 needs one execution slot.** The per-turn writer edit and the KV pool assume a single slot. Profiles set `maxRunning: 1`. Two slots cost two KV pools and break the writer edit.

**Qwen4 at 1M context leaves little room.** GPU memory use depends on the weight format and chosen KV residency. Check availability before increasing residency on a laptop GPU.

**DSpark depends on acceptance.** The measured plain-decode configuration disables the drafter. Existing saved profiles may specify a nonzero window.
