# DeepSeek V4.1 Flash 1214 integration candidate

This branch is for testing. The upstream snapshot at `59787d920957dfb0882f0c6d98cec6ee2b62dfc5` includes v3 split packs. Its CMake version still prints 0.7.3. The suffix in engine.json gives this build a separate install directory. A stock 0.7.3 release cannot load these files.

The merge retains the earlier CPU and mixed-weight optimizations, bounded expert controls, external 1017 Engram handling and sampling overrides. The measured 1017 profile labels and model cards refer to the previous native binary pinned under `pickerBaseline`. They are historical measurements. No rate or quality result for 1214 is claimed.

## Test setup

Build with the release toolchain using `scripts/build-native.sh NEW_DIRECTORY`. The script applies the checksummed patch on the pinned upstream source. Stage the resulting runtime.tar.gz and basalt.gz in native/ and check them with `python3 scripts/release-assets.py` before packaging. Native artifacts are distributed separately from Git source. A local rebuild with a different toolchain may have different hashes.

Download both files from [the maintainer](https://huggingface.co/jesdga/DeepSeek-V4.1-Flash-1214-Basalt) into the same directory. Verify both checksums, then import the file ending in -01.basalt into a separate test instance. The importer reads the metadata from its owning part and checks the part count, identity, sizes, aligned ranges, and metadata digest. The pack supplies its own Engram, projector, and drafter. Do not reuse a 1017 profile for this checkpoint.

Compare native defaults and dynamic vision on a free GPU before selecting resident memory and reserve settings. Cache hits, startup, prompt processing, and token generation must be measured separately. A full-window claim requires an actual long input. The candidate is pending an isolated GPU run and completion of the weights.
