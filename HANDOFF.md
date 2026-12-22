# Releasing and restoring this Basalt provider

Version 0.5.12-rc.7 supports DSH `>=0.2.2-rc.4 <0.2.3-0`, `>=0.3.0-rc.1 <0.3.1-0`, and `>=0.3.0 <1.0.0-0`. All profiles use the merged Basalt 0.10.0-dsh.1214.5 engine. See [engine.json](engine.json) for the exact revision and [engine notes](docs/ENGINE.md) for the changes. The three Qwen4-35B-A3B profiles acquire model files through their own setup script. Two profiles share the NVFP4 pack and one uses Q8. [Installation](README.md#install-and-restore)

## What needs to survive a wipe

The release contains the provider, web client, the patched engine, checkpoint directions, the CPU converter and the layouts needed to reproduce the original files. Install this local candidate from its complete archive. A source checkout also needs the two native assets built with scripts/build-native.sh. Python wheels and model weights come from their pinned publishers.

All three whole-file model hashes were computed from the registered instance. The frozen CPU converter reproduced all 44 original payload sections from the pinned inputs. The DeepSeek layout additionally recreates a deliberately sparse Engram extent. The conversion audit streamed the sections through a verifier. A complete rebuild into a second empty model drive was not performed. The acquisition code validates the finished file against the whole-file hash before publishing it. [Input and conversion receipts](model-restore/INTEGRATION.md)

For an independently restorable copy that also works when a model publisher is offline, run the copy command on a separate sparse-capable drive and keep that drive through the wipe. Recovery of the three DeepSeek and Flash Next packs uses about 524 GiB including the external Engram. Allow additional space for Qwen4. Source reconstruction uses about 462 GiB of distinct input weights and also needs temporary room for the current conversion and its finished pack. [Backup and restore commands](model-restore/README.md)

| Pack | SHA-256 |
| --- | --- |
| DeepSeek GSQ-RCO IQ2_XXS | `078b192e7a157b718e86b744b53cfc7a009a3c502d263745eddbd10e4b1f371e` |
| Qwen NVFP4 GPTQ | `07a52a044fde8ab8d40100c8924f426aadbfdfb6c87f37a12eedfdc1a35562fd` |
| Qwen NVFP4/Q8 hybrid | `d26d53ae1c12b8267289ab775918b49b6a7a8342e8a496a9b502312ec4a7c36a` |

The default data location is `$DSH_HOME/dsh-basalt`. `DSH_BASALT_HOME` or the plugin's `dataDir` can override it. Set `DSH_BASALT_MODEL_DIR` before enabling the plugin or pass `--model-dir` to the restore command. This is the parent of the paths in the acquisition manifest. A changed model root moves the references for managed presets and preserves separately imported paths. Restart a running Harness profile after an external CLI restore so it rereads the registry.

The 96 and 64 GiB DeepSeek tiers retain their picker UUIDs. The 48 and 32 GiB entries have their own permanent IDs. The fresh default is `basalt/2533a9dc-b99e-4e74-8dac-8601b3d642fc` (96 GiB).

## Verify the provider and assemble a release

Run these checks in the provider checkout. Use the patched engine checkout and the interpreter from a prepared runtime for the mock server test.

```sh
npm ci
npm run build
npm run check
BASALT_SOURCE=/path/to/patched-basalt BASALT_PYTHON=/path/to/runtime/.venv/bin/python npm test
python3.12 -m unittest discover -s model-restore -p test_acquisition.py
```

Source CI verifies the patch series and provider. To reproduce a package from a clean checkout, supply the complete archive from the same release.

```sh
python3.12 scripts/release-assets.py --from-package /path/to/dsh-basalt-0.5.12-rc.7.tgz
npm pack
sha256sum dsh-basalt-0.5.12-rc.7.tgz
```

The staging command verifies and extracts the two native archives. The npm prepack hook verifies their hashes, the extracted executable hash and the patch digest. Preserve the checksum with the release. See [Operations](docs/OPERATIONS.md) for installation and recovery.

For a new native build use `bash scripts/build-native.sh /new/build/directory` on Linux x86-64 with the CUDA 13 development toolchain, a compatible compiler, Python 3.12, CMake, Ninja, Git, Node.js and patchelf. The script reconstructs the pinned engine and writes archives under the new directory's `native` folder. Review the source revision, patch, native hashes, licenses and model restore metadata together before copying the matching archives to the provider's `native` directory. A new build can have different fingerprints.

## Hardware checks

Use a separate Harness home and registry with a prepared runtime. Test installation in each supported Harness release. Check all nine picker IDs, the default model, real chat, tool use and switching models. Test upgrade and rollback on a copy of a saved registry.

Run `node scripts/smoke-gpu.mjs --data-dir /path/to/test-data --model 2533a9dc-b99e-4e74-8dac-8601b3d642fc` for the 96 GiB tier. Select by profile ID for one tier or use `--model deepseek-gsq-rco-iq2xxs` for the text pack. Use `--model deepseek-gsq-rco-iq2xxs-vision` for the registered vision tiers. Each selector matches its own pack only. The script streams an adapter response. For DeepSeek and Flash Next it also compares first-token probabilities as the projection switches on and off. For DeepSeek it checks that the worker opened the external Engram. Qwen4 profiles receive the adapter stream check.

Publish the complete verified plugin archive and checksum together after approval. Re-download the published archive and verify the checksum against the original.

## Historical RC5 run

On December 3, 2026, the RC5 catalog exposed all five reasoning levels, with Medium as the default for all three original IDs. A fresh DSH Web session selected the original Qwen hybrid UUID with Uncensored and returned **5** to the addition prompt. Every pack produced a real streamed counting answer. The device held the external DeepSeek Engram open, and all three profiles passed repeated native projection checks on the Blackwell laptop GPU with a 12 GiB expert cache. The session used a locally packaged source install. Verification from the published RC5 tag remains pending.

## Code map

| Concern | Location |
| --- | --- |
| Original registrations and profile geometry | `assets/profiles.json`, `lib/presets.js` |
| Source inputs, layouts, conversion and crash recovery | `model-restore/manifest.json`, `model-restore/ensure.py`, `model-restore/rebuild.py` |
| First-use restore, file identity caching and scheduler admission | `scripts/ensure-preset.py`, `lib/service.js` |
| Current upstream and replacement executable digests | `engine.json`, `scripts/prepare-engine.py` |
| Composer options and the native request | `lib/thinking.js`, `lib/adapter.js`, `lib/projection.js` |
| Fork tree at `27fab8d14f0c` (carries the 0.6.2-era DSH patch and later fixes) | `engine.json` `mergedFrom` |
