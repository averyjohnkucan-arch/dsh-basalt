# Plugin

`dsh-basalt` registers Basalt engines with DeepSeek Harness. It manages the runtime, stores profiles, and hands each model to the shared GPU scheduler.

## Install

1. Open **Plugins** in DSH and add `https://github.com/averyjohnkucan-arch/dsh-basalt#v0.5.10`.
2. Enable the plugin. The first model load installs the runtime into the plugin data directory.
3. Open **Settings, Models** and pick **Basalt**. The saved profiles appear in the model picker.

The plugin data directory defaults to `~/.dsh/dsh-basalt`. The profile file lives at `profiles.json` inside that directory; settings live beside it in `settings.json`.

## Profiles

A profile names a pack, a context size, a KV type, and a set of memory budgets. The plugin turns the profile into an engine config at each load.

| Field | Meaning | Default |
| --- | --- | --- |
| `context` | Context window in tokens | pack value |
| `kv` | KV type: `fp8`, `int8`, `nvfp4`, `fp16` | architecture default |
| `gpu` | GPU index or list | `0` |
| `vision` | Load the image projector | architecture default |
| `diskCacheMiB` | Conversation cache on disk | 32768 |
| `ramCacheMiB` | Parked conversations in RAM | 8192 |
| `vramReserveMiB` | VRAM left free for workspaces | 700 |
| `residentBudgetGiB` | Experts pinned in RAM | 0 (auto) |
| `ramReserveMiB` | RAM left free for the system | 2048 |
| `specWindow` | Draft window | 0 (off) |
| `drafter` | `dflash2` or `mtp` | none |
| `draftExperts` | DSpark experts per stage: 0, 32, 64, 96, 128 | 32 |
| `maxRunning` | Execution slots | 0 (engine default) |
| `kvResident` | KV cells kept in VRAM with the rest streamed | 0 |
| `expertProfile` | Expert placement file | none |
| `answerRoom` | Token reserve at the end of the context | 0 |

Validation rejects a `draftExperts` value outside the allowed set, an unknown `drafter`, and an `expertProfile` path that does not exist.

## Shipped profiles

**DeepSeek V4.1 Flash, 96 GiB.** Pins 96 GiB of experts, leaves 12 GiB for the system, runs DSpark K6. Expect about 48 tok/s decode on a counting workload at short context. The 64 GiB variant trades a little speed for headroom.

**Qwen4-35B-A3B, INT8 KV.** NVFP4 pack at 1M context, single slot, KV streamed from RAM, DFlash2 drafting. This profile runs on the Qwen4 runtime under `~/.dsh/dsh-qwen4/engines`. The merged 0.7.2 runtime serves DeepSeek and Flash Next.

**Qwen4-35B-A3B, NVFP4 KV.** Same pack with NVFP4 KV. The smaller KV leaves more room for experts.

**Qwen 3.8 Flash Next packs.** INT8 and hybrid pack entries from the upstream catalog. They use the FP8 PLE path described in [ENGINE.md](ENGINE.md).

Profile names carry measured numbers where the team recorded them. A name with two `p/d` pairs reports prompt and decode tokens per second at near-empty and near-full context. A single `d` entry means only decode was measured.

## Caches

Two tiers park a conversation when another request takes the engine slot.

- The RAM tier restores in about two milliseconds. It holds the last few parked conversations.
- The disk tier survives restarts and holds up to 32 GiB per model. The engine writes conversations of at least 8,192 tokens.

The per-turn title request counts as a separate conversation. Without parking, that request evicts the chat and every turn re-reads the full prompt. The plugin sets both tiers on every shipped profile.

Cache keys include the model, the control vector mode, and the image set. Toggling the vector or swapping models starts a different key.

## GPU scheduling

The plugin registers every profile with DSH's model scheduler. One model runs on a GPU at a time. A request for a second model waits for the quiet period, then the scheduler unloads the first model and loads the second.

The scheduler reads its timings from `~/.dsh/dsh-model-scheduler/settings.json`. Idle retention defaults to 60 seconds after the audit changes. Set `idleSeconds` higher to keep a model warm between chats.

## Configuration

`settings.json` holds paths and budgets the UI also edits.

| Key | Meaning |
| --- | --- |
| `runtimeDir` | Installed engine directory |
| `python` | Interpreter used to prepare the runtime |
| `modelDir` | Pack search root |
| `coresKeptFree` | CPU cores left to the system |
| `qwen4PresetsVersion` | Profile migration marker |

Profiles move between machines through **Export config** and **Import config**. The portable file records file roles and checksums; import verifies each file before writing a profile. Qwen4 exports include the projector and the selected drafter.

## Troubleshooting

**`Prepare the DSH build with NVFP4 and DeepSeek control-vector support`.** The binary on disk does not match the manifest. Check `sha256sum runtime/<version>/bin/basalt` against `nativeSha256` in `engine.json`. Reinstall the runtime when they differ.

**`Existing runtime is incomplete or belongs to another build`.** Older installers refused a second runtime at the same version. Version 0.5.7 moves the stale directory aside and installs a fresh copy. The old directory stays beside the new one for rollback.

**Model loads, then the chat stops.** Inspect the engine log. A conversation cache warning (`host free … < required …`) means the RAM reserve is too small for the parked conversation; raise `ramReserveMiB` or lower the pinned budget.

**Qwen4 refuses to start with a KV pool error.** Set `maxRunning` to 1. The pool sizes itself from the slot count, and multiple slots multiply the KV allocation.

**GPU missing after a kernel update.** Install the NVIDIA module package that matches `uname -r`, then load `nvidia` and `nvidia_uvm`. A reboot confirms the fix survives.
