# Audit record

Six read-only audit passes covered the engine fork, the runtime, the plugin, the profile store, and the published artifacts. Each pass produced a defect list; the fixes below carry the evidence that closed them.

## Round 1

**F8_E4M3 PLE rows ignored the table scale.** The pack stores one E4M3 code per value and a scale in metadata. The decoder wrote raw codes, which put Flash Next embeddings about 5,000 times off. Fixed in `ngram.cpp`; Flash Next answers with coherent text after the change.

**DeepSeek control vector could not turn off.** The call site passed an `int*` flag where the API expected `bool`, so the value converted to `true`. Calls also ran without a guard, which touched an empty vector. `cvec_apply` gained a per-call `on_override`, and the call sites pass the card flag.

**Prompt dump ran without a switch.** The runtime wrote every request body to `/tmp`. The dump now requires `DSH_PROMPT_DUMP` or a gate file, and the gate is off by default.

**Runtime status trusted the receipt.** A stale receipt passed the check. `runtimeStatus` now hashes `bin/basalt` and compares it with the receipt and the manifest, with a cache keyed on inode, size, and mtime.

**Profile validation missed new fields.** `draftExperts`, `drafter`, and `expertProfile` accepted invalid values. Validation now restricts the expert count to 0, 32, 64, 96, or 128, the drafter to `dflash2` or `mtp`, and requires the expert profile file to exist.

## Round 2

**F8 branch broke every other PLE format.** The round-1 edit used a second `if` instead of continuing the `else if` ladder, so Q8_0 packs failed with a self-contradictory message. The ladder is one chain again, and the Qwen4 NVFP4 pack loads.

**Q8 base profile was deleted at startup.** A migration step removed the Q8 profile on every launch. Migration version 5 adds the profile and keeps it.

**Portable export dropped drafters.** Q8 exports listed the model, the shard, and the projector. The MTP draft file and the DFlash2 weights now travel with the profile, and import accepts the optional roles.

**Stale runtime could not be replaced.** The installer refused a second runtime at the same version. It now renames the old directory aside and continues.

**Runtime and base archive disagreed.** The manifest claimed engine 0.6.2 while the binary was 0.7.2. The release now publishes a 0.7.2 runtime archive, and the manifest, receipt, and runtime directory all say 0.7.2.

## Rounds 3 and 4

**Archive digest was truncated.** The manifest held 16 hex characters, so a fresh prepare failed the full-digest check. The manifest now carries the full 64-character digest, and the runtime asset matches it.

**Portable roles failed validation.** The exporter emitted `draft` and `dflash2`, and the role whitelist rejected both. The whitelist accepts them, and a Q8 export to import round trip completes.

**The pinned plugin tarball and lockfile were stale.** The profile pointed at an old 0.4.1 package with an old integrity hash, so a reinstall would have restored the previous engine. The tarball now holds 0.5.7, and the DSH profile lockfile records the matching sha512.

**Restore metadata drifted.** Profile restore files carried version 0.6.2 next to 0.7.2 hashes. The three merged-engine profiles report 0.7.2; the two Qwen4 profiles pin the Qwen4 runtime they start.

**Tests encoded old counts.** The Qwen4 suite expected two profiles and a runtime path of `v0.6.2`. Tests now expect the Q8 profile and the 0.7.2 path.

## Rounds 5 and 6

**New profiles were not normalized.** `newProfile` omitted four fields that validation injects, so profiles created through import or download were written without defaults. The fields now live in `newProfile`.

**Dedupe ran only inside a migration gate.** A store already at migration version 5 with duplicate ids kept them. Dedupe now runs on every startup and persists removals.

**Documentation and package metadata lagged.** README links, HANDOFF versions, and `package-lock.json` named 0.4.1 while the package shipped 0.5.7. All now match.

## Verification

- Affected Node test suites pass: models, presets, qwen4, service, config transfer.
- Engine reuse on a direct two-turn request: 2,428 of 2,441 tokens.
- DeepSeek count-to-1000 with DSpark K6: 48 tok/s engine decode.
- Qwen4 at 1M context with DFlash2: 85 of 87 drafts accepted on a 100-token count.
- Flash Next: loads with the scaled FP8 PLE and answers arithmetic.
- Runtime status at 0.7.2 returns ready with matching hashes.

## Open items

The DSH-level prompt cache still needs two captured request bodies. Engine reuse works in isolation. The dump gate exists for that test and stays off until someone enables it.

A full network prepare was not run end to end; the archive layout, digest, and native overlay were checked by inspection.

Reboot persistence of the NVIDIA modules for kernel 7.0.0-48 was not exercised.
