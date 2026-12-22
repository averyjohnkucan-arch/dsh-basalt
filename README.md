# Basalt for DeepSeek Harness

## Managed engine

This build includes the 0.10.0-dsh.1214.6 runtime from the fork's v0.10.0 line, with the [four-slot policy](docs/DEEPSEEK-FOUR.md) and [prefix handling](docs/DEEPSEEK-PREFILL.md). The [bundled patch](patches/basalt-1214-dsh.patch) adds DeepSeek checkpoint reuse, neutral-prefill decode steering across slots (`Uncensored` & `Uncensored Max`), and Qwen4 zero-overhead steering. The profile export records the earlier runtime used to measure the picker names.

Installing this GitHub revision includes the compressed Linux x64 SM120 engine and Python server built on [the Basalt fork](https://github.com/averyjohnkucan-arch/basalt/commit/9ba1492d33b956cc3b0a94734d432fb05721a1c2). The first managed launch automatically verifies and extracts both archives and installs Python and CUDA dependencies into an isolated environment. Use Python 3.12 with venv support. Model weights are separate. Explicit custom runtimes remain user-managed.

Run `python3 scripts/release-assets.py` to verify the bundled files. Source builds replay the bundled patches against the base revision in `engine.json` and check the resulting commit. See [NVIDIA Qwen4 CPU placement, stream delivery and steering](docs/NVIDIA-QWEN4.md).

## Tuned DSH Basalt model profile packages (`.zip`)

Each Basalt profile is exported as a self-contained `.zip` package under [`profiles/`](profiles/README.md) containing the DSH-importable portable JSON manifest (verified pack sizes & MD5s), a model-specific `README.md` with warm 5% & 95% benchmarks and flag explanations, the resolved `engine-launch.json`, and optional ThinkPad P16 Gen 3 shared-TDP + live NVMe APST + kernel VM tuning scripts (`os-tuning/`). Unzip a package and use **DSH → Basalt → Import config** to import its `.json`.

| Model Profile | Context | KV | CPU Set | Package |
| :--- | ---: | :---: | :---: | :--- |
| **2 Slot - DeepSeek V4.1 Flash 1214 · Quant · 96 GiB** | 1,048,576 | FP8 | `0,8-23` (`16E+1P`) | [`deepseek-v41-flash-1214-quant-96g.zip`](profiles/deepseek-v41-flash-1214-quant-96g.zip) |
| **DeepSeek V4.1 Flash 1214 · Quant · 80 GiB** | 1,048,576 | FP8 | `0,8-23` (`16E+1P`) | [`deepseek-v41-flash-1214-quant-80g.zip`](profiles/deepseek-v41-flash-1214-quant-80g.zip) |
| **DeepSeek V4.1 Flash 1214 · Quant · 64 GiB** | 1,048,576 | FP8 | `0,8-23` (`16E+1P`) | [`deepseek-v41-flash-1214-quant-64g.zip`](profiles/deepseek-v41-flash-1214-quant-64g.zip) |
| **DeepSeek V4.1 Flash 1214 · Quant · 48 GiB** | 1,048,576 | FP8 | `0,8-23` (`16E+1P`) | [`deepseek-v41-flash-1214-quant-48g.zip`](profiles/deepseek-v41-flash-1214-quant-48g.zip) |
| **DeepSeek V4.1 Flash 1214 · Quant · 32 GiB** | 1,048,576 | FP8 | `0,8-23` (`16E+1P`) | [`deepseek-v41-flash-1214-quant-32g.zip`](profiles/deepseek-v41-flash-1214-quant-32g.zip) |
| **DeepSeek V4.1 Flash 1214 · Full · 96 GiB** | 1,048,576 | FP8 | `0,8-23` (`16E+1P`) | [`deepseek-v41-flash-1214-full-96g.zip`](profiles/deepseek-v41-flash-1214-full-96g.zip) |
| **DeepSeek V4.1 Flash 1214 · Full · 80 GiB** | 1,048,576 | FP8 | `0,8-23` (`16E+1P`) | [`deepseek-v41-flash-1214-full-80g.zip`](profiles/deepseek-v41-flash-1214-full-80g.zip) |
| **Qwen 3.8 Flash Next · Hybrid** | 262,144 | FP16 | `8-23` (`15E+1E`) | [`qwen38-flash-next-hybrid-fp16.zip`](profiles/qwen38-flash-next-hybrid-fp16.zip) |
| **2x - Qwen 3.8 Flash Next · GPTQ** | 262,144 | INT8 | `8-23` (`15E+1E`) | [`qwen38-flash-next-gptq-int8.zip`](profiles/qwen38-flash-next-gptq-int8.zip) |
| **4x - NVIDIA Qwen4 35B A3B · NVFP4** | 1,048,576 | NVFP4 | `0-8` (`8P+1E`) | [`nvidia-qwen4-35b-a3b-nvfp4.zip`](profiles/nvidia-qwen4-35b-a3b-nvfp4.zip) |
| **NVIDIA Qwen4 35B A3B · INT8 KV** | 1,048,576 | INT8 | `0-8` (`8P+1E`) | [`nvidia-qwen4-35b-a3b-int8-kv.zip`](profiles/nvidia-qwen4-35b-a3b-int8-kv.zip) |
| **NeutralDecode · NVIDIA Qwen4 35B A3B** | 1,048,576 | NVFP4 | `0-8` (`8P+1E`) | [`neutraldecode-nvidia-qwen4-35b-a3b-nvfp4.zip`](profiles/neutraldecode-nvidia-qwen4-35b-a3b-nvfp4.zip) |

See [`profiles/README.md`](profiles/README.md) for the full benchmark comparison, hardware shared-TDP analysis, and storage findings.

## Choose a model from the installation defaults

A fresh installation has nine profiles. DeepSeek V4.1 Flash 1017 defaults to **96 GiB**. Choose **64**, **48** or **32 GiB** to leave more system RAM free. These are expert weight budgets. Allow additional RAM for the rest of the process. All four tiers share one model pack. Their `p/d` labels show short-prompt processing and generation rates in tokens per second. See [choosing a profile](docs/PLUGIN.md) for test conditions.

The other entries are two Flash Next profiles and three Qwen4 35B A3B profiles. The [portable JSON files](model-restore/profiles) cover DeepSeek 96 GiB, both Flash Next packs and both Qwen4 NVFP4 choices. The plugin also supplies the smaller DeepSeek tiers and the Qwen4 Q8 entry.

- [Install, verify or roll back](docs/OPERATIONS.md)
- [Engine changes and runtime layout](docs/ENGINE.md)
- [Historical audit record](docs/AUDIT.md)
- [Changelog](docs/CHANGELOG.md)

## Qwen4 in the composer

Select **Qwen4-35B-A3B · NVFP4 · INT8 KV · DFlash2 K7** or **Qwen4-35B-A3B · NVFP4 · NVFP4 KV · DFlash2 K7** in the DSH model picker. INT8 is the default cache format for the Qwen4 NVFP4 pack. Both entries use the [Basalt maintainer’s original checkpoint](https://huggingface.co/jesdga/Qwen4-35B-A3B-Basalt), resident vision, and a 1,048,576-token context with the KV cache held on the GPU by default. Both entries need a single execution slot.

| Target KV | Cold prefill, tok/s | Decode, tok/s | Peak host PSS, GiB | Peak GPU, GiB |
| --- | ---: | ---: | ---: | ---: |
| INT8 | 3,806.0 | 77.3 | 21.24 | 23.00 |
| NVFP4 | 3,161.5 | 123.9 | 21.06 | 23.00 |

Each historical timing used 943,718 uncached input tokens and 1,024 generated tokens on the RTX PRO 5000 Blackwell Laptop GPU. Medium uses the neutral prompt. Uncensored uses the Medium prompt and sampler with the [published rank-two refusal edit](https://huggingface.co/OpenUncensored/Qwen4-35B-A3B-Uncensored). Off uses the non-thinking sampler from [Qwen’s model card](https://huggingface.co/Qwen/Qwen4-35B-A3B/blob/849378c8db0d4537b7c6731738147378729d8920/README.md).

## Install and restore

Use DeepSeek Harness **`>=0.2.2-rc.4 <0.2.3-0`, `>=0.3.0-rc.1 <0.3.1-0`, or `>=0.3.0 <1.0.0-0`** (pair matching `@deepseek-ai/dsh-llm` and `@deepseek-ai/dsh-llm-pi-ai` versions), Node **24.9+**, Linux x86-64 with AVX2, curl, taskset, a Blackwell sm_120 GPU, an NVIDIA driver compatible with CUDA 13, and Python **3.12** with `venv` and `pip`. The packaged binary needs glibc 2.38 or newer and a system `libstdc++.so.6` that provides `GLIBCXX_3.4.32` and `CXXABI_1.3.15`. The plugin installs its own CUDA runtime. [Harness release](https://www.npmjs.com/package/@deepseek-ai/dsh/v/0.2.2-rc.4) · [Basalt build details](docs/ENGINE.md)

1. Point `DSH_BASALT_MODEL_DIR` at the model drive **before starting Harness**. This is the parent of the manifest's relative paths. The three DeepSeek and Flash Next packs also need temporary disk space if you restore them from source. Keep the model drive mounted whenever you run the provider.
2. Install the local package with `dsh plugin --profile web add /path/to/dsh-basalt-0.5.12-rc.12.tgz`. Enable the plugin in the profile. The archive contains the merged native engine and the matching server and data files.
3. Open the composer and select a Basalt model. A fresh registry shows all nine profiles. The first chat prepares the pinned engine, acquires that model's files, verifies their hashes and loads the model. Opening the picker is offline. On a fresh empty drive this can take hours.

For an unattended restore of the complete set, run the installed command with the same DSH home and model root as the web profile.

```sh
export DSH_HOME="${DSH_HOME:-$HOME/.dsh}"
export DSH_BASALT_MODEL_DIR=/path/to/Models
node "$DSH_HOME/profiles/web/node_modules/dsh-basalt/scripts/restore-instance.mjs" \
  --all --model-dir "$DSH_BASALT_MODEL_DIR"
```

The three Qwen4 preset IDs are `qwen4-35b-a3b-nvfp4-int8-kv`, `qwen4-35b-a3b-nvfp4` and `qwen4-35b-a3b-q8-k-xl`. For the three DeepSeek and Flash Next packs, replace `--all` with `--model qwen-nvfp4-gptq`, `--model qwen-nvfp4-q8-hybrid` or `--model deepseek-gsq-rco-iq2xxs`. Use `--model deepseek-gsq-rco-iq2xxs-vision` for registered image-capable tiers. Each selector prepares its own shared pack once per distinct path. If all four tiers use vision, only the vision selector matches them. For a fresh vision installation, [prepare the vision pack first](model-restore/README.md#deepseek-1017-with-image-input). For the DeepSeek and Flash Next packs, the same command accepts `--source /path/to/backup/Models` for a verified offline copy, `--mirror https://...` for an exact-byte HTTPS mirror, and `--input-dir /path/to/staging` to move the source download cache. Use `--data-dir` if your DSH configuration overrides the Basalt data folder. [Restore manifest and converter](model-restore/README.md)

| Preset | Context | KV | Pack bytes |
| --- | ---: | --- | ---: |
| Qwen Flash Next NVFP4 GPTQ | 262,144 | INT8 | 131,040,247,545 |
| Qwen Flash Next NVFP4/Q8 hybrid | 262,144 | FP16 | 173,811,662,611 |
| DeepSeek Flash 1017 GSQ-RCO IQ2_XXS | 1,048,576 | FP8 | 257,274,786,862 |
| DeepSeek Flash 1017 with vision (optional) | 1,048,576 | FP8 | 258,254,157,063 |

DeepSeek also needs its separate **110,595,290,816-byte Engram** and small expert ranking file. The pack contains a sparse placeholder for the external table. The loader validates the table layout before inference. The three DeepSeek and Flash Next packs and their side files together use about **524 GiB** on a sparse-capable filesystem, plus staging when rebuilding from public inputs. The selectors retain the original UUIDs, including the hybrid `67a78e05-eb06-49a6-bb3a-204a4fec0f6d`. The supplied default patch selects DeepSeek 96 GiB for new sessions. Explicit Harness settings and existing sessions may select another profile.

The provider preserves saved settings where compatible. The restore command adds missing preset IDs. Follow the [upgrade procedure](docs/OPERATIONS.md) to replace a previously edited preset.

The settings in **Settings → Models → Basalt** let you add custom v2 packs, import or export an individual profile, change its GPU or KV format, reserve CPU cores and manage caches. Fresh profiles reserve up to two logical CPUs for other work. The optional shared DSH model scheduler covers the loaded model and its active stream.

## Reasoning on Qwen3.8 Flash Next and DeepSeek 1017

In the chat composer, select a Basalt model, then open its reasoning menu. Matching profiles get these defaults on registration and when an older saved profile is reopened. The plugin checks the original checkpoint name and dimensions in the pack header. Renaming a profile keeps its settings.

| Menu choice | Native reasoning | Checkpoint vector |
| --- | --- | --- |
| Off | Thinking disabled | Off |
| Low | Low | Off |
| Medium (default) | Model default | Off |
| High | xhigh | Off |
| Uncensored | Identical to Medium | On |
| Uncensored High | Identical to High (`xhigh` max) | On |

For DeepSeek 1017, Low, Medium and High correspond to 50, 75 and 100 on its native scale. Medium and Uncensored use the same messages and the same reasoning effort. The provider sets the vector flag on every request, so switching back to Medium turns it off in the loaded engine.

- The Qwen3.8 Flash Next NVFP4 and NVFP4/Q8 packs use `flash-next-decode-direction.gguf` in per-layer `project` mode at scale 1.0 across layers 4–44.
- DeepSeek V4.1 Flash 1017, including the GSQ-RCO IQ2_XXS pack, uses its own direction at scale 1.0 on layers 1–32. Each of the four residual streams is projected after the layer’s feed-forward update. [Pinned DeepSeek vector and method](https://huggingface.co/cjxzdzh/DeepSeek-V4.1-Flash-1017-refusal-direction-dsv41-cvec/tree/b5bebf266173778e5990e3839818e6b5fac04a39)

## Move or back up a saved profile

1. Save your settings, then choose **Export config** on the model. When the file check finishes, choose **Download config JSON**.
2. On the destination computer, open **Import config**, choose the JSON and enter the folder containing your model weights. Choose **Find files and import profile**.
3. Select the imported profile in chat. Import creates a separate saved profile and uses size and full-file MD5 to match existing weights. The JSON contains settings and file identities. Keep the weight files separately. Check explicit CPU masks and hybrid placement before using them on another computer. The importer retains supported tuning while leaving runtime paths and GPU device selection local.

GPU device numbers, ports, runtime paths and credentials are local to the destination.

Run [Basalt](https://github.com/jesdga95/basalt) models from DSH's model picker. Basalt targets NVIDIA Blackwell GPUs (sm_120). This is a separate provider from Strata, with separate settings, model profiles, processes and conversation caches.

## Maintenance

The local candidate pins the upstream revision, patch set, server archive, DSH native binary, both direction files and the original model fingerprints. See the handoff for the release checks, platform details, recovery steps and upgrade procedure. [Maintainer handoff](HANDOFF.md) · [Engine manifest](engine.json) · [Historical RC4 inspection](ENGINE-INSPECTION.md)

The original RC4 instance is recoverable using the published **0.2.0 release archive**. Its SHA-256 is `2adff815ef87988d4e0f555aacd627050ba33dc6b71bb4639706099a30616628`. [Historical RC4 archive](https://github.com/averyjohnkucan-arch/dsh-basalt/releases/download/v0.2.0/dsh-basalt-0.2.0.tgz)

## Licenses

The provider is MIT-licensed. The native engine and converter carry their upstream notices. CUDA runtime wheels and model downloads retain their publishers’ licenses. [Provider license](LICENSE) · [Native notices](native/THIRD_PARTY_LICENSES) · [Model sources](model-restore/manifest.json)
