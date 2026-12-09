# Engine

The plugin runs two Basalt runtimes. The merged runtime comes from fork revision `27fab8d14f0c`, which builds on upstream `0a603b5` plus the patches below. The Qwen4 runtime comes from `0a603b5` with its own patch set. This page records the source, the patches, the build, and the operating limits.

## Source

| Item | Value |
| --- | --- |
| Upstream | `github.com/jesdga95/basalt` |
| Base commit | `0a603b553c8f9531212be52755cb6df5def20c33` |
| Fork | `github.com/averyjohnkucan-arch/basalt` |
| Fork revision | `27fab8d14f0c` (tag `v0.7.2-merged`) |
| Engine version string | `0.7.2` |

The base commit carries Qwen4 support: the NVFP4 pack loader, the MTP and DFlash2 drafters, vision, and the per-request writer edit. The fork adds the patches below and publishes one tree. The fork repository holds no upstream history because the release step builds a fresh tree from the base; use the base commit for upstream comparisons.

## Patches

### Q8_0 AVX-VNNI-INT8 dispatch

`src/kernels/cpu/ggml/ggml_cpu_dispatch.cpp` selects a Q8_0 dot-product table for CPUs with AVX-VNNI-INT8. `CMakeLists.txt` builds a third `ggml_dots_avxvnniint8` object with `__AVXVNNIINT8__=1`. The engine probes the CPU at runtime and falls back to AVX2 when the instruction is absent.

DeepSeek experts run IQ2 quantized weights against Q8_0 activations on the CPU. The dispatch lifts warm decode in the tests from about 26 tok/s to 33 tok/s on this machine.

### DeepSeek control vector

`src/models/deepseek41/{session.cpp,prefill.cpp}` apply a residual control vector on layers 1 through 32. The kernel lives in `src/models/qwen4exp/kernels/cvec.cu`. Two changes make it work for DeepSeek:

1. `MAXK` rises from 16 to 20. DeepSeek embeddings are 5,120 wide; 256 threads times 20 values covers that width.
2. `cvec_apply` accepts a per-call `const int* on_override`. DeepSeek keeps one enable flag per card and passes that pointer. The previous code called `cvec_set_enabled(bool)` with an `int*`, which converted to `true` and left the vector on.

The vector file ships in the plugin at `assets/deepseek-1017-direction.gguf`. Requests switch it with `cvec: 0` or `cvec: 1`.

A toggle changes the K/V values for every layer the vector touches, so the conversation cache keys the vector state. Counting on reuse across a toggle will fail.

### DeepSeek external Engram

`--deepseek-engram-gguf` loads a side Engram table in place of the copy inside the pack. The port adds `engram_external.hpp`, the load options, the CLI switch, and the adapter wiring. The pack still works without the flag; it uses the embedded table.

### F8_E4M3 per-layer token embeddings

Qwen3.8 Flash Next packs store the PLE table as one E4M3 byte per value plus a scale in metadata (`basalt.ple.scale`, mirrored as `strata.ple.scale`). `PleTable::open` reads the scale for F8 packs and `decode` multiplies each code by it. Missing or invalid scale rejects the pack at load with a clear message.

The format chain keeps Q8_0, Q5_0, Q5_1, BF16, IQ4_NL, and EXL3 packs working. A regression in the first patch release turned the F8 branch into a separate `if` and broke every other PLE format; the audit caught it and the chain now reads as one `else if` ladder.

### Writer edit and KV streaming

These live in the base engine and need no patch. The Qwen4 profile sets `drafter: dflash2`, and the engine selects the published writer edit per request. `--kv-resident` streams KV cells from pinned RAM, which is how a 1M context fits a 24 GB card.

## Build

The build uses CUDA 13.1, GCC 14.4, CMake 4.5, and Ninja. The commands below reproduce the release binary.

```bash
cmake -S . -B build -G Ninja \
  -DCMAKE_BUILD_TYPE=Release \
  -DBASALT_MODELS=all \
  -DCMAKE_CUDA_ARCHITECTURES=120a \
  -DBUILD_TESTING=OFF
cmake --build build --target basalt -j 20
```

`bin/basalt` is the artifact. The release also publishes a runtime archive built from the same tree: `serve/`, `tools/`, `data/`, `docs/`, and `requirements.txt`, with a placeholder `bin/basalt` that the installer replaces with the native binary.

## Runtime layout

The plugin installs one runtime directory per engine version.

```
runtime/v0.7.2/
  bin/basalt            native binary, sha256 b403c459…
  serve/                Python server, 0.7 request protocol
  tools/                model conversion and inspection helpers
  data/                 profiles and draft vocabularies
  .venv/                Python 3.12 with CUDA 13 runtime wheels
  dsh-engine.json       receipt: version, hashes, libraryDirs
```

The plugin starts `serve.server` with `--engine-bin bin/basalt` and a generated config. The receipt and the plugin manifest must agree on version and `nativeSha256`. The installer also checks `nativeArchiveSha256`. `runtimeStatus()` checks the receipt version, hashes the binary on disk, and verifies the library directories.

## Published artifacts

| Artifact | Hash |
| --- | --- |
| `bin/basalt` | `b403c459bf59dcb860935823f71df843417702608a07fbc3da99bff350891790` |
| native gz `basalt-0.7.2-merged-linux-sm120.gz` | `2358df9e2ab3678875479fcfb746e5b1f17d669c00d4cb6c15b61324487bf215` |
| runtime tar `basalt-v0.7.2-merged-linux-x64.tar.gz` | `062f285b674a1b4b89689795b201c6d5eeabe34c0a978a58b4cc9653056c5a56` |

The manifest pins the full 64-character archive digest. A shortened pin fails the installer check.

## Scope

The merged runtime serves DeepSeek V4.1 Flash and Qwen 3.8 Flash Next. Qwen4 profiles run on the separate Qwen4 runtime that the plugin installs under `~/.dsh/dsh-qwen4/engines`.

## Limits

**DeepSeek control vector toggles invalidate the prompt cache.** The vector changes hidden states before attention, so cached K/V from the other mode cannot serve the request.

**Qwen4 needs one execution slot.** The per-turn writer edit and the KV pool assume a single slot. Profiles set `maxRunning: 1`. Two slots cost two KV pools and break the writer edit.

**Qwen4 at 1M context leaves little room.** The profile uses INT8 KV and `maxRunning: 1`. The engine sizes the pool for the full context, which fits this card with the experts placed as the profile specifies. Shorter contexts free memory for experts.

**DSpark windows trade throughput against acceptance.** K6 gives the best counting speed on this machine. Prose accepts fewer drafts, so the gain shrinks. K8 exists as a separate profile for experimentation.
