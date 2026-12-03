# Basalt for DeepSeek Harness

Requires DeepSeek Harness 0.2.2-rc.4 and Node.js 24.9 or newer. In **Plugins → Add plugin**, paste `https://github.com/averyjohnkucan-arch/dsh-basalt` and enable it.

## Move or back up a saved profile

1. Save your settings, then choose **Export config** on the model. When the file check finishes, choose **Download config JSON**.
2. On the destination computer, open **Import config**, choose the JSON and enter the folder containing your model weights. Choose **Find files and import profile**.
3. Select the imported profile in chat. Import creates a separate saved profile and uses size and full-file MD5 to match existing weights. The JSON contains settings and file identities. Keep the weight files separately.

GPU device numbers, ports, runtime paths and credentials are local to the destination.

Run [Basalt](https://github.com/jesdga95/basalt) models from DSH's model picker. Basalt targets NVIDIA Blackwell GPUs (sm_120). This is a separate provider from Strata, with separate settings, model profiles, processes and conversation caches.

## Install

For the original RC4 installation, install the release archive in DSH’s plugin manager. It contains the compiled engine, both vectors, and the built settings interface. SHA-256 `2adff815ef87988d4e0f555aacd627050ba33dc6b71bb4639706099a30616628`. [Download dsh-basalt 0.2.0 for RC4](https://github.com/averyjohnkucan-arch/dsh-basalt/releases/download/v0.2.0/dsh-basalt-0.2.0.tgz)

Requires DSH **0.2.2-rc.4**, Node **24.9+**, Linux x64 with AVX2, Python **3.12+**, an NVIDIA Blackwell GPU and NVIDIA driver **580.95.05+**. Managed engine preparation installs Basalt **0.5.5**, its pinned Python dependencies, and private NVIDIA CUDA 13 runtime/cuBLAS libraries. It does not change system CUDA or another provider's environment. Allow at least 1.5 GiB free during setup, plus model storage.

1. Open **Settings → Models → Basalt → Engine and CPU settings**.
2. Click **Prepare engine**. This downloads and verifies the pinned release and creates its Python environment. It starts no model and uses no GPU inference.
3. Inspect an existing `.basalt` file/folder and click **Add model**, or list and download an official model pack.
4. Set the context size, native KV format and GPU device numbers. Enable image input if the pack contains a projector.
5. Select the saved Basalt model in chat. It loads on the first request. **Load on GPU** is also available explicitly in settings.

Enabling the plugin, opening settings, listing models and inspecting packs never starts a GPU engine. Model downloads can be very large. The downloader checks available disk space, pins the Hugging Face commit, verifies the published size and SHA-256, and imports only a completed file. Cancellation discards the partial download.

## Models and settings

| Model               | Maximum context offered | Native KV choices      | Default thinking |
| ------------------- | ----------------------: | ---------------------- | ---------------- |
| Qwen3.8-Flash-Next  |                 262,144 | fp16, int8, q4_0, k8v4 | Medium           |
| DeepSeek-V4.1-Flash 1017 |          1,048,576 | fp8, fp16              | Medium           |
| Qwen3.8-27B         |                 262,144 | fp16, int8             | Medium           |

These are model limits, not a promise that the chosen context fits your available memory. Reduce context or choose an appropriate KV format when necessary. Dense Qwen3.8-27B uses one GPU; the MoE models can use explicit peer GPU numbers.

- **Cores kept free:** limits the entire server/engine/helper process tree with Linux affinity. Keeping 2 free out of 24 logical CPUs permits 22. This is an upper bound; Basalt's native expert pool may use fewer workers. Saving settings unloads this provider's idle models; the next load uses the new limit. Settings cannot interrupt an active Basalt answer.
- **Output:** no fixed 32K plugin cap. DSH's requested limit is forwarded, and Basalt clamps it to remaining context with `fit-max-tokens`. Answer token reserve defaults to 0, disabling Basalt's automatic answer-room restriction. An explicit DSH request limit still applies.
- **Conversation cache:** native Basalt cache, isolated per saved profile. Disk budget defaults to 16 GiB and RAM parking to 0. This is a maximum budget, not a reservation. Clearing a cache unloads its idle model first. Removing a profile leaves its model file untouched.
- **GPU scheduling:** integrates with `dsh-model-scheduler` when present. Admission lasts through the streamed answer; model switches wait. Without it, Basalt serializes its own requests. Unload other GPU providers before using the independent queue.

Profile edits, cache clearing, runtime setup and removal refuse to interrupt an active Basalt request. Unload and shutdown target only process groups started by this plugin. The engine listens on loopback with a generated API key; management actions use DSH's authenticated Connection route.

## Reasoning defaults

In the chat composer, select a Basalt model, then open its reasoning menu. Matching profiles get these defaults on registration and when an older saved profile is reopened. The plugin checks the original checkpoint name and dimensions in the pack header. Renaming a profile keeps its settings.

| Menu choice | Native reasoning | Checkpoint vector |
| --- | --- | --- |
| Off | Thinking disabled | Off |
| Low | Low | Off |
| Medium (default) | Model default | Off |
| High | xhigh | Off |
| Uncensored | Identical to Medium | On |

For DeepSeek 1017, Low, Medium and High correspond to 50, 75 and 100 on its native scale. Medium and Uncensored use the same messages and the same reasoning effort. The provider sets the vector flag on every request, so switching back to Medium turns it off in the loaded engine.

- Both Qwen NVFP4 and NVFP4/Q8 packs use the original Qwen3.8 Flash Next direction at scale 1.0 on layers 4–44. [Pinned Qwen vector](https://github.com/averyjohnkucan-arch/dsh-strata/blob/3c11b90bcce34feb777a7be5a2271495a9504e65/vendor/gyro-l-control/data/experimental-speed-projection/Qwen3.8-Flash-Next-experimental-speed-projection.gguf)
- DeepSeek V4.1 Flash 1017, including the GSQ-RCO IQ2_XXS pack, uses its own direction at scale 1.0 on layers 1–32. Each of the four residual streams is projected after the layer’s feed-forward update. [Pinned DeepSeek vector and method](https://huggingface.co/cjxzdzh/DeepSeek-V4.1-Flash-1017-refusal-direction-dsv41-cvec/tree/b5bebf266173778e5990e3839818e6b5fac04a39)

The Linux x64 package includes both checksum-verified vectors and the patched Blackwell executable. To rebuild it, check out the exact Basalt revision in `engine.json`, apply `patches/basalt-0.5.5-dsh.patch`, and follow upstream’s CUDA build instructions for `sm_120a`. When packaging a build made with Conda, remove the toolchain RPATH before recording the native SHA-256. The installer verifies both the official release archive and the replacement executable. [Basalt 0.5.5](https://github.com/jesdga95/basalt/releases/tag/v0.5.5)

## Differences from Strata

Basalt reads native **`.basalt` v2 packs**, which combine weights, tokenizer, draft model and optional vision projector. A Strata GGUF profile cannot be reused directly. Import or download a Basalt pack instead; this plugin never converts, renames or deletes Strata's weights.

The plugin uses Basalt's native v2 configuration, model loading status, effort controls and conversation cache. Strata's old tuning scripts, engine flags, separate projector/MTP setup and checkpoint RPCs are not carried over. Basalt selects its own native execution defaults. No GPU autotuning or benchmark runs happen during setup.

Windows, Flash-Next context extension with YaRN, arbitrary engine flags, video/PDF chat attachments and Strata's experimental projection mode are not exposed by this release.

## Development and verification

```sh
npm ci
npm run build
npm test
```

Set `BASALT_SOURCE` to an upstream Basalt v0.5.5 checkout and `BASALT_PYTHON` to Python with its `requirements.txt` installed to run the native mock-server integration test. CI does this automatically. The integration starts Basalt's Python **mock** engine, checks authenticated model readiness, sends a DSH request and verifies owned-process cleanup. It never loads weights or creates a CUDA inference context.

This release has CPU, mock-server, DSH adapter and UI build validation. **Real GPU inference has not been tested.** The initial preparation deliberately leaves ongoing inference in other providers untouched. No performance claims are made.

Engine preparation is also available without DSH:

```sh
python3 scripts/prepare-engine.py /absolute/path/to/new/runtime
# Optional: --archive /path/to/basalt-v0.5.5-linux-x64.tar.gz
```

The runtime folder must be new. The installer refuses an existing destination. Source release URL and SHA-256 are recorded in `engine.json`; model weights are not included.

## License

MIT. DSH integration utilities adapted from `dsh-strata` retain its license. Basalt and its bundled upstream code have their own MIT and third-party notices. NVIDIA runtime wheels retain NVIDIA's licenses. Model licenses remain those of their respective model cards.
