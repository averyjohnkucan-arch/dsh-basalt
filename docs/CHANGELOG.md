# Changelog

## Unreleased

- Set a disk write queue limit per model profile. New and existing profiles default to 16 GiB unless a limit is already saved. RAM and disk cache sizes stay unchanged.
- Recognize the optional DeepSeek 1017 vision pack. Import with image input and K5 drafting enabled, retain the external Engram and expert rankings, and keep text-only installations working.

## 0.5.12-rc.1

- Use the same native runtime for all three model families. Preserve the original Qwen4 model files, cache formats, draft modes and placement settings.
- Rebase the merged engine features onto Basalt 0.7.3. Restore GPU transfers from completed RAM hits for compact single-card DeepSeek IQ tiers with SSD spill.
- Add 96, 64, 48 and 32 GiB DeepSeek profiles with measured short-count prompt and generation rates. Default new installations to 96 GiB. Respect CPU reservations, service quotas and existing profile choices.
- Restore mixed NVFP4/Q8 support for Flash Next. Preserve the hybrid memory budget when editing or reconnecting a drive.
- Verify server files, runtime revisions and bundled archives. Support Harness 0.3.0-rc.1 alongside 0.2.2-rc.4 and 0.2.2-rc.5.

## 0.5.11

- Map the NVFP4 target-KV Qwen4 profile to its bare preset id; add a regression test covering all three ids.

## 0.5.10

- Distinguish Qwen4 NVFP4 and NVFP4-KV preset ids so restore and smoke commands address the intended profile.
- Rebuild Qwen4 staging links on every load, so a moved model root does not leave stale links.

## 0.5.9

- Update the client bundle version, restore-profile pluginRelease fields and docs to the shipped version.
- Tag and release match this tree.

## 0.5.8

- Republish with the final audit fixes: Qwen4 runtime pins in restore profiles, two-runtime scope in docs, historical inspection section, pluginRelease metadata.
- Tag and release match this tree.

## 0.5.7

- Normalize profiles created by import and download with the new memory and draft fields.
- Dedupe saved profiles on every startup and persist the result.
- Refresh the pinned package tarball and its lockfile integrity.
- Update tests, README links, HANDOFF versions, and package metadata.

## 0.5.6

- Publish the merged engine as runtime 0.7.2 with a matching base archive.
- Add the Q8 base profile and stop the migration from deleting it.
- Include the MTP draft file and DFlash2 weights in portable Qwen4 exports.
- Replace a stale runtime at the same version instead of failing.
- Read the F8 PLE table scale; add the per-session control vector flag.
- Cache verified binary hashes by inode, size, and mtime.

## 0.5.5

- Add the DeepSeek control vector for the merged engine (5,120-wide kernel).
- Add external Engram loading for DeepSeek packs.
- Expose `specWindow` and `draftExperts` for DSpark profiles.
- Ship DeepSeek profiles with DSpark K5 and K6 windows.

## 0.5.4

- Merge the engine fork: upstream 0a603b5 plus the VNNI dispatch, DeepSeek patches, and Flash Next PLE support.
- Install the merged binary as the plugin runtime.
- Move the profile store to 8 GiB RAM and 32 GiB disk conversation caches.

## 0.5.3

- Serve Qwen4 on the merged engine with one execution slot, KV streaming, and the expert profile.
- Set Qwen4 profiles to the full 1M context with DFlash2.

## 0.5.2

- Add profile fields for execution slots, KV streaming, and the expert placement file.
- Drop the fork-only `qwen-kv-gpu-percent` option from generated configs.

## 0.5.1

- Add DSpark window and expert-count fields to the profile schema.

## 0.5.0

- Point the plugin at the merged runtime.
- Refresh the bundled native binary and manifests.
