# DeepSeek V4.1 Flash 1214 — 18-worker profiles

Five Basalt profile definitions for the DeepSeek V4.1 Flash 1214 checkpoint
(`DeepSeek-V4.1-Flash-1214`, pack `DeepSeek-V4.1-Flash-1214-UD-IQ1_M.basalt`).
They share one tuning and differ only in `residentBudgetGiB`.

| Resident budget | Profile ID | File |
| --- | --- | --- |
| 96 GiB (default) | `deepseek-v41-flash-1214-96g-18w` | [96g.json](96g.json) |
| 64 GiB | `deepseek-v41-flash-1214-64g-18w` | [64g.json](64g.json) |
| 48 GiB | `deepseek-v41-flash-1214-48g-18w` | [48g.json](48g.json) |
| 32 GiB | `deepseek-v41-flash-1214-32g-18w` | [32g.json](32g.json) |
| 80 GiB | `deepseek-v41-flash-1214-80g-18w` | [80g.json](80g.json) |

`profiles.json` is the combined five-entry array; the individual files contain
the same objects. They use the Basalt registry profile schema (the shape of
`assets/profiles.json`), not the portable `dsh-local-model` import format.
Model path and cache paths embed the machine that produced them; adjust
`model.path` for your model root. The profile ID also doubles as the cache
directory name on the Basalt data directory.

## Shared settings

All five profiles are identical except for `residentBudgetGiB`:

- 18 workers (`engineOptions.pool-workers = 18`)
- 1,048,576-token context, FP8 KV, dynamic vision
- K5 (`specWindow: 6`), `draftExperts: 32`
- `diskCacheMiB: 13312`, `diskCacheQueueMiB: 16384`, `ramCacheMiB: 0`,
  `ramReserveMiB: 2048`, `vramReserveMiB: 0`, `answerRoom: 0`
- Prompt skipping left at the engine default
- No external 1017 Engram, 1017 ranking, 1017 control vector, or explicit
  temperature/top-p sampling override; the engine defaults apply.

This matches the isolated 18-worker tuning run. The 96 GiB profile is the
measured one: on the RTX PRO 5000 Blackwell Laptop GPU, 96 GiB, 1M context,
K5, dynamic vision and CPUs 0-21, its three-run official 5% count medians were
**990.9 tok/s prefill**, **38.229 tok/s final-250 decode**, **35.8 tok/s
overall decode**, with **10.18 s TTFT**. At 80% context it measured count
**37.9 tok/s**, coding **29.2**, prose **26.4**, chat **12.5** and end count
**39.6 tok/s** (medians). The 64/48/32/80 GiB tiers are exact setting copies
and have not been individually benchmarked; no p/d rates are claimed for them.

The model file used for these tests is
`DeepSeek-V4.1-Flash-1214/basalt/jesdga/DeepSeek-V4.1-Flash-1214-UD-IQ1_M.basalt`
(259,957,052,610 bytes, SHA-256
`2417c22e6485749cff27a308d6816ef6a02f1ca95412877e2110f5709846b4c3`).
