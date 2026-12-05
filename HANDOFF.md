# Releasing and restoring this Basalt provider

Version 0.4.0 supports DSH 0.2.2-rc.4 and rc.5. The original three model registrations use Basalt 0.6.2 at `9085245e027788e0a08a1d9465d73150b994c2d6`. The three Qwen4-35B-A3B registrations use the maintainer’s Qwen4 implementation at `0a603b553c8f9531212be52755cb6df5def20c33` with the patch in `qwen4/engine`. They read the original Unsloth split GGUF and jesdga NVFP4 pack on the model drive. The NVFP4-weight entries offer independent NVFP4 and INT8 target-cache profiles with DFlash2 K7. The UD-Q8_K_XL entry uses FP16 target KV. The install archive includes both native runtimes. [Installation](README.md#install-and-restore) · [Historical RC4 release](https://github.com/averyjohnkucan-arch/dsh-basalt/releases/tag/v0.2.0)

## What needs to survive a wipe

The release contains the provider, web client, the patched engine, checkpoint directions, the CPU converter and the layouts needed to reproduce the original files. The source-only install fetches the same patched engine from the release. The upstream runtime, wheels and source model weights come from their pinned publishers.

All three whole-file model hashes were computed from the registered instance. The frozen CPU converter reproduced all 44 original payload sections from the pinned inputs. The DeepSeek layout additionally recreates a deliberately sparse Engram extent. The conversion audit streamed the sections through a verifier. A complete rebuild into a second empty model drive was not performed. The acquisition code validates the finished file against the whole-file hash before publishing it. [Acquisition verification](model-restore/release-verification.json) · [Input and conversion receipts](model-restore/INTEGRATION.md)

For an independently restorable copy that also works when a model publisher is offline, run the copy command on a separate sparse-capable drive and keep that drive through the wipe. Exact pack recovery uses about 524 GiB including the external Engram. Source reconstruction uses about 462 GiB of distinct input weights and also needs temporary room for the current conversion and its finished pack. [Backup and restore commands](model-restore/README.md)

| Pack | SHA-256 |
| --- | --- |
| DeepSeek GSQ-RCO IQ2_XXS | `078b192e7a157b718e86b744b53cfc7a009a3c502d263745eddbd10e4b1f371e` |
| Qwen NVFP4 GPTQ | `07a52a044fde8ab8d40100c8924f426aadbfdfb6c87f37a12eedfdc1a35562fd` |
| Qwen NVFP4/Q8 hybrid | `d26d53ae1c12b8267289ab775918b49b6a7a8342e8a496a9b502312ec4a7c36a` |

The default data location is `$DSH_HOME/dsh-basalt`. `DSH_BASALT_HOME` or the plugin's `dataDir` can override it. Set `DSH_BASALT_MODEL_DIR` before enabling the plugin or pass `--model-dir` to the restore command. This is the parent of the paths in the acquisition manifest. A changed model root moves the references for managed presets and preserves separately imported paths. Restart a running Harness profile after an external CLI restore so it rereads the registry.

The model registry keeps its original UUIDs. Use the shipped `instance-default.patch.yml` or restore the outer Harness preference `basalt/67a78e05-eb06-49a6-bb3a-204a4fec0f6d` to select the hybrid in the composer. Keep credentials in the private instance restore or reauthorize the corresponding providers. Basalt itself generates its loopback key each time the provider starts.

## Verification and upgrades

```sh
npm ci
npm run build
npm run check
BASALT_SOURCE=/path/to/basalt-0.6.2 BASALT_PYTHON=/path/to/runtime/.venv/bin/python npm test
python3.12 -m unittest discover -s model-restore -p test_acquisition.py
node scripts/restore-instance.mjs --all --model-dir /path/to/Models
DSH_BASALT_RESIDENT_GIB=12 node scripts/smoke-gpu.mjs --model qwen-nvfp4-q8-hybrid
```

The GPU smoke uses the registered DSH adapter, checks native vector layers and compares first-token probabilities on Medium, Uncensored and Medium again on the same worker. It also checks that the DeepSeek process opens the external Engram. Run one model at a time on a shared GPU. `DSH_BASALT_RESIDENT_GIB` caps the in-RAM expert cache and chooses disk-backed side tables. Under a smaller host cgroup, the plugin applies a conservative default cache limit. The saved context windows and GPU outputs stay at their configured values.

To rebuild on Linux x86-64, install a CUDA 13 development toolchain with Blackwell support, a compatible C++ compiler, CMake, Ninja, Git, Node.js, patchelf and gzip. Run `scripts/build-native.sh /new/build/directory`. The script checks out the pinned upstream commit, applies the tagged patch and builds the native engine and CUDA projection test. Run `build/cvec_parity` from that new directory with CUDA libraries on the loader path. The release fingerprint records the particular Linux build. A changed compiler or source revision requires new digests and new release assets.

Keep new releases immutable. Update the dependency pins and lockfile, inventory changes in native option parsing and request-cache identity, and confirm the two Qwen layouts, DeepSeek's external table and all three direction switches on hardware. Prepare the official runtime with the new engine and run the test suite, then install the packaged result in a fresh DSH Web profile and verify the composer catalog and a real session. Attach the installable plugin archive and the compressed native executable named by `engine.json` to the same GitHub tag. Re-download each asset after publishing and compare its digest.

## Recorded RC5 run

On December 3, 2026, the RC5 catalog exposed all five reasoning levels, with Medium as the default for all three original IDs. A fresh DSH Web session selected the original Qwen hybrid UUID with Uncensored and returned **5** to the addition prompt. Every pack produced a real streamed counting answer. The device held the external DeepSeek Engram open, and all three profiles passed repeated native projection checks on the Blackwell laptop GPU with a 12 GiB expert cache. The session used a locally packaged source install. Verification from the published RC5 tag remains pending. [Test receipts](verification/rc5.json)

## Code map

| Concern | Location |
| --- | --- |
| Original registrations and profile geometry | `assets/profiles.json`, `lib/presets.js` |
| Source inputs, layouts, conversion and crash recovery | `model-restore/manifest.json`, `model-restore/ensure.py`, `model-restore/rebuild.py` |
| First-use restore, file identity caching and scheduler admission | `scripts/ensure-preset.py`, `lib/service.js` |
| Current upstream and replacement executable digests | `engine.json`, `scripts/prepare-engine.py` |
| Composer options and the native request | `lib/thinking.js`, `lib/adapter.js`, `lib/projection.js` |
| CUDA changes and separate DeepSeek Engram reader | `patches/basalt-0.6.2-dsh.patch` |
