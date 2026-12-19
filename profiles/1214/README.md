# Historical DeepSeek 1214 measurements with 18 workers

For the current settings including all five four-slot tiers and two single-slot Full tiers, use the [DSH profile export](../dsh-basalt/README.md). The JSON files below remain paired with the original measurements.

Seven measured Basalt profiles for the DeepSeek V4.1 Flash 1214 checkpoint. Two are **Full** (the native full-precision 511 GB pack) and five are **Quant** (the existing UD-IQ1_M 259 GB pack). They share the same 1,048,576-token context, FP8 KV, dynamic vision, K5 DSpark, 18 workers and 1M cache, and differ in resident budget. Names contain the measured `p.../d...` pairs described below; K5, Vision and worker count are no longer in the names, but remain enabled in the settings.

| Kind | Resident budget | Name | Profile JSON |
| --- | ---: | --- | --- |
| Full | 96 GiB | `DeepSeek V4.1 Flash 1214 - Full - 96 GiB - p398.9/d21.8 - p370.7/d8.5` | [JSON](full/96g.json) |
| Full | 80 GiB | `DeepSeek V4.1 Flash 1214 - Full - 80 GiB - p392.0/d21.9 - p314.0/d6.0` | [JSON](full/80g.json) |
| Quant | 96 GiB | `DeepSeek V4.1 Flash 1214 - Quant - 96 GiB - p1968.4/d58.7 - p1800.2/d21.5` | [JSON](96g.json) |
| Quant | 80 GiB | `DeepSeek V4.1 Flash 1214 - Quant - 80 GiB - p1660.7/d38.1 - p1563.8/d13.6` | [JSON](80g.json) |
| Quant | 64 GiB | `DeepSeek V4.1 Flash 1214 - Quant - 64 GiB - p1758.7/d29.9 - p1497.7/d27.0` | [JSON](64g.json) |
| Quant | 48 GiB | `DeepSeek V4.1 Flash 1214 - Quant - 48 GiB - p1597.1/d39.6 - p1619.1/d14.3` | [JSON](48g.json) |
| Quant | 32 GiB | `DeepSeek V4.1 Flash 1214 - Quant - 32 GiB - p1681.3/d36.5 - p1487.2/d12.1` | [JSON](32g.json) |

## Measurement protocol

All seven profiles were run on the RTX PRO 5000 Blackwell Laptop with 24,463 MiB VRAM, CPU affinity `0-21`, 18 workers, a 1,048,576-token context allocation, FP8 KV, dynamic vision, K5 DSpark (`specWindow: 6`) and no thinking/tools. Each run uses one warm conversation and the same public-domain novel corpus:

1. Prefill ~500 context tokens, then issue a short QA prompt.
2. Prefill to **15% of 1,048,576** (157,286 prompt tokens); record the engine `prompt_n / prompt_ms` prefill rate.
3. Run the count-from-1-to-1000 test; record count exactness and the final-250 decode rate.
4. Prefill to **85%** (891,290 prompt tokens); record the prefill rate for that fresh span.
5. Ask for story/prose continuation; record the final-250 decode rate.

`pSHORT` is the 15% prefill rate, `dSHORT` is the final-250 count decode rate. `pLONG` is the 15%→85% prefill rate, `dLONG` is the final-250 prose decode rate. The first name pair is `pSHORT/dSHORT`; the second is `pLONG/dLONG`. Raw results and GPU samples are in [`benchmark-results.json`](benchmark-results.json).

## Shared settings

- 1,048,576-token context, FP8 KV, dynamic vision, K5 (`specWindow: 6`)
- 18 workers; DSH CPU launch affinity 0-21
- Full: `draftExperts: 64`, `diskCacheMiB: 16384`; Quant: `draftExperts: 32`, `diskCacheMiB: 13312`
- Both: `diskCacheQueueMiB: 16384`, `ramCacheMiB: 0`, `ramReserveMiB: 2048`, `vramReserveMiB: 0`, `answerRoom: 0`
- Full uses `residentBudgetGiB` 96 and 80; Quant uses 96, 80, 64, 48 and 32
- Native v3 packs only; no 1017 Engram, expert ranking, control vector or sampling override

## Model files

- **Full**: `DeepSeek-V4.1-Flash-1214-01.basalt` + `-02.basalt` (510,747,237,457 bytes total; v3 deepseek41). Point the loader at part 1; it discovers part 2. Native MXFP4 experts, MXFP8 projections, BF16 embedding/output/Engram/drafter/vision; nothing requantized.
- **Quant**: `DeepSeek-V4.1-Flash-1214-UD-IQ1_M.basalt` (259,957,052,610 bytes; v3 deepseek41).

The existing five Quant profiles keep their original IDs and settings; only their names were updated. The two Full profiles are new. `profiles.json` is the combined seven-entry registry array; each JSON is a Basalt registry profile. Machine-local model/cache paths are as produced on the reference machine.

## Files

- [Full 96 GiB](full/96g.json)
- [Full 80 GiB](full/80g.json)
- [Quant 96 GiB](96g.json), [80 GiB](80g.json), [64 GiB](64g.json), [48 GiB](48g.json), [32 GiB](32g.json)
- [Combined profiles.json](profiles.json)
- [Raw benchmark results](benchmark-results.json)
- [Prefix-cache verification](cache-restart.json)

## Prefix-cache verification

The 85% prefill cache survives a fresh engine start: the Full80 conversation cache loaded 2 conversations (0.79 GiB), and the follow-up request reused **891,289 prompt tokens** with only **14 fresh tokens** (prompt 3.04 s; answer `CACHEOK`). The test disabled the harness's automatic cache-directory clearing. This validates reuse of the 85% context across restarts.
