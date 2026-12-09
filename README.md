# Basalt for DeepSeek Harness

Basalt adds Qwen4-35B-A3B, Qwen 3.8 Flash Next, and DeepSeek V4.1 Flash to the Harness model picker. The merged Basalt 0.7.2 engine serves DeepSeek V4.1 Flash and Qwen 3.8 Flash Next. Qwen4-35B-A3B runs on the Qwen4 engine that the plugin manages. Profiles carry their own KV type, memory budgets, draft window, and reasoning controls.


## Documentation

- [Engine](docs/ENGINE.md): source, patches, build, runtime layout, hashes, limits.
- [Plugin](docs/PLUGIN.md): install, profiles, fields, caches, scheduler, troubleshooting.
- [Operations](docs/OPERATIONS.md): verify, install, update, rollback, diagnosis.
- [Audit record](docs/AUDIT.md): six audit passes and the fixes they produced.
- [Changelog](docs/CHANGELOG.md).

## Production picker exports

Five of the six Basalt entries from the installed DSH model picker have a portable JSON. The Q8 entry restores through the plugin seed, not a portable file. Each profile includes its stable picker ID, saved settings, file roles and pinned sources. [Production profiles](model-restore/profiles)

## Qwen4 in the composer

Select **Qwen4-35B-A3B · NVFP4 · INT8 KV · DFlash2 K7** or **Qwen4-35B-A3B · NVFP4 · NVFP4 KV · DFlash2 K7** in the DSH model picker. INT8 is the default. Both entries use the [Basalt maintainer’s original checkpoint](https://huggingface.co/jesdga/Qwen4-35B-A3B-Basalt), resident vision, and a 1,048,576-token context with KV streamed from pinned RAM. Both entries need a single execution slot.

| Target KV | Cold prefill, tok/s | Decode, tok/s | Peak host PSS, GiB | Peak GPU, GiB |
| --- | ---: | ---: | ---: | ---: |
| INT8 | 3,806.0 | 77.3 | 21.24 | 23.00 |
| NVFP4 | 3,161.5 | 123.9 | 21.06 | 23.00 |

Each timing used 943,718 uncached input tokens and 1,024 generated tokens on the RTX PRO 5000 Blackwell Laptop GPU. Each picker entry selects the same native binary and settings that produced its measurement. Medium uses the neutral prompt. Uncensored uses the Medium prompt and sampler with the [published rank-two refusal edit](https://huggingface.co/OpenUncensored/Qwen4-35B-A3B-Uncensored). Off uses the non-thinking sampler from [Qwen’s model card](https://huggingface.co/Qwen/Qwen4-35B-A3B/blob/849378c8db0d4537b7c6731738147378729d8920/README.md).


## Install and restore

Use DeepSeek Harness **0.2.2-rc.4 or rc.5**, Node **24.9+**, Linux x86-64 with AVX2, a Blackwell sm_120 GPU, an NVIDIA driver compatible with CUDA 13, and Python **3.12** with `venv` and `pip`. The plugin installs its own CUDA runtime. [Harness release](https://www.npmjs.com/package/@deepseek-ai/dsh/v/0.2.2-rc.5) · [Basalt 0.7.2 engine fork](https://github.com/averyjohnkucan-arch/basalt/releases/tag/v0.7.2-merged)

1. Point `DSH_BASALT_MODEL_DIR` at the model drive **before starting Harness**. This is the parent of the manifest's relative paths. The three older presets also need temporary disk space if you restore them from source. Keep the model drive mounted whenever you run the provider.
2. In **Plugins → Add plugin**, paste `https://github.com/averyjohnkucan-arch/dsh-basalt#v0.5.10` and enable the plugin. The release also includes an installable archive with the native binary. [Versioned release](https://github.com/averyjohnkucan-arch/dsh-basalt/releases/tag/v0.5.10)
3. Open the composer and select a Basalt model. All six presets appear immediately. The first chat prepares the pinned engine, acquires that model's files, verifies their hashes and loads the model. Opening the picker is offline. On a fresh empty drive this can take hours.

For an unattended restore of the complete set, run the installed command with the same DSH home and model root as the web profile.

```sh
export DSH_HOME="${DSH_HOME:-$HOME/.dsh}"
export DSH_BASALT_MODEL_DIR=/path/to/Models
node "$DSH_HOME/profiles/web/node_modules/dsh-basalt/scripts/restore-instance.mjs" \
  --all --model-dir "$DSH_BASALT_MODEL_DIR"
```

The three Qwen4 preset IDs are `qwen4-35b-a3b-nvfp4-int8-kv`, `qwen4-35b-a3b-nvfp4` and `qwen4-35b-a3b-q8-k-xl`. For the three older presets, replace `--all` with `--model qwen-nvfp4-gptq`, `--model qwen-nvfp4-q8-hybrid` or `--model deepseek-gsq-rco-iq2xxs`. The same command accepts `--source /path/to/backup/Models` for a verified offline copy, `--mirror https://...` for an exact-byte HTTPS mirror, and `--input-dir /path/to/staging` to move the source download cache. Use `--data-dir` if your DSH configuration overrides the Basalt data folder. [Restore manifest and converter](model-restore/README.md)

| Preset | Context | KV | Pack bytes |
| --- | ---: | --- | ---: |
| Qwen Flash Next NVFP4 GPTQ | 262,144 | INT8 | 131,040,247,545 |
| Qwen Flash Next NVFP4/Q8 hybrid | 262,144 | FP16 | 173,811,662,611 |
| DeepSeek Flash 1017 GSQ-RCO IQ2_XXS | 1,048,576 | FP8 | 257,274,786,862 |

DeepSeek also needs its separate **110,595,290,816-byte Engram** and small expert ranking file. The pack contains a sparse placeholder for the external table. The loader validates the table layout before inference. The three older packs and their side files together use about **524 GiB** on a sparse-capable filesystem, plus staging when rebuilding from public inputs. The selectors retain the original UUIDs, including the hybrid `67a78e05-eb06-49a6-bb3a-204a4fec0f6d`. The whole-instance restore preserves the composer's last model selection. For a standalone restored web profile, run `dsh web --patch "$DSH_HOME/profiles/web/node_modules/dsh-basalt/instance-default.patch.yml"` to select the same hybrid in new sessions.

Existing profiles keep their paths and edits. The CLI adds missing original presets on explicit restore. The other settings in **Settings → Models → Basalt** let you add custom v2 packs, import or export an individual profile, change its GPU or KV format, reserve CPU cores and manage caches. Fresh profiles reserve up to two logical CPUs for other work. The optional shared DSH model scheduler covers the loaded model and its active stream.

## Reasoning on Qwen3.8 Flash Next and DeepSeek 1017

In the chat composer, select a Basalt model, then open its reasoning menu. Matching profiles get these defaults on registration and when an older saved profile is reopened. The plugin checks the original checkpoint name and dimensions in the pack header. Renaming a profile keeps its settings.

| Menu choice | Native reasoning | Checkpoint vector |
| --- | --- | --- |
| Off | Thinking disabled | Off |
| Low | Low | Off |
| Medium (default) | Model default | Off |
| High | xhigh | Off |
| Uncensored | Identical to Medium | On |

For DeepSeek 1017, Low, Medium and High correspond to 50, 75 and 100 on its native scale. Medium and Uncensored use the same messages and the same reasoning effort. The provider sets the vector flag on every request, so switching back to Medium turns it off in the loaded engine.

- The Qwen3.8 Flash Next NVFP4 and NVFP4/Q8 packs use their original direction at scale 1.0 on layers 4–44. [Pinned Qwen3.8 vector](https://github.com/averyjohnkucan-arch/dsh-strata/blob/3c11b90bcce34feb777a7be5a2271495a9504e65/vendor/gyro-l-control/data/experimental-speed-projection/Qwen3.8-Flash-Next-experimental-speed-projection.gguf)
- DeepSeek V4.1 Flash 1017, including the GSQ-RCO IQ2_XXS pack, uses its own direction at scale 1.0 on layers 1–32. Each of the four residual streams is projected after the layer’s feed-forward update. [Pinned DeepSeek vector and method](https://huggingface.co/cjxzdzh/DeepSeek-V4.1-Flash-1017-refusal-direction-dsv41-cvec/tree/b5bebf266173778e5990e3839818e6b5fac04a39)


## Move or back up a saved profile

1. Save your settings, then choose **Export config** on the model. When the file check finishes, choose **Download config JSON**.
2. On the destination computer, open **Import config**, choose the JSON and enter the folder containing your model weights. Choose **Find files and import profile**.
3. Select the imported profile in chat. Import creates a separate saved profile and uses size and full-file MD5 to match existing weights. The JSON contains settings and file identities. Keep the weight files separately.

GPU device numbers, ports, runtime paths and credentials are local to the destination.

Run [Basalt](https://github.com/jesdga95/basalt) models from DSH's model picker. Basalt targets NVIDIA Blackwell GPUs (sm_120). This is a separate provider from Strata, with separate settings, model profiles, processes and conversation caches.

## Maintenance

The tagged release pins the upstream revision, official archive, DSH native binary, both direction files and the original model fingerprints. See the handoff for the release checks, platform details, recovery steps and upgrade procedure. [Maintainer handoff](HANDOFF.md) · [Engine manifest](engine.json) · [Historical RC4 inspection](ENGINE-INSPECTION.md)

The original RC4 instance is recoverable using the published **0.2.0 release archive**. Its SHA-256 is `2adff815ef87988d4e0f555aacd627050ba33dc6b71bb4639706099a30616628`. [Historical RC4 archive](https://github.com/averyjohnkucan-arch/dsh-basalt/releases/download/v0.2.0/dsh-basalt-0.2.0.tgz)

## Licenses

The provider is MIT-licensed. The native engine and converter carry their upstream notices. CUDA runtime wheels and model downloads retain their publishers’ licenses. [Provider license](LICENSE) · [Native notices](native/THIRD_PARTY_LICENSES) · [Model sources](model-restore/manifest.json)
