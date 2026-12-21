# Tuned Basalt Model Profile Packages (`.zip`)

All **12 tuned Basalt profiles** for DeepSeek Harness (DSH), packaged as individual self-contained `.zip` bundles.

Each `.zip` package contains:
- `<profile>.json` — DSH-importable portable profile manifest (exact verified pack sizes & MD5 hashes; no weights or secrets)
- `README.md` — Model architecture overview, required files, exact tuned flags & CPU pinning rationale, 5% & 95% benchmark tables, and storage/power findings
- `engine-launch.json` — Resolved Basalt engine launch flags reference
- `os-tuning/` — Optional ThinkPad P16 Gen 3 shared-TDP power-budget daemon (`basalt-power-budget.py` + `.service`) and `99-basalt-memlock.conf`

## Download Individual Profile Packages

| Profile | Context | KV | CPU Set | Slots | Measured Tuned Speeds (tok/s) | Package |
| :--- | ---: | :---: | :---: | ---: | :--- | :--- |
| **DeepSeek 1214 Quant · 96 GiB · 16E+1P** | 1,048,576 | FP8 | `0,8-23` | 2 | 5% (96G): `1,364` PF / `28.4–30.1` Prose / `65.8–69.5` Count · 95%: `1,228` / `28.9` / `62.3` | [`deepseek-v41-flash-1214-quant-96g.zip`](deepseek-v41-flash-1214-quant-96g.zip) |
| **DeepSeek 1214 Quant · 64 GiB · 16E+1P** | 1,048,576 | FP8 | `0,8-23` | 2 | 5% (96G): `1,364` PF / `28.4–30.1` Prose / `65.8–69.5` Count · 95%: `1,228` / `28.9` / `62.3` | [`deepseek-v41-flash-1214-quant-64g.zip`](deepseek-v41-flash-1214-quant-64g.zip) |
| **DeepSeek 1214 Quant · 48 GiB · 16E+1P** | 1,048,576 | FP8 | `0,8-23` | 2 | 5% (96G): `1,364` PF / `28.4–30.1` Prose / `65.8–69.5` Count · 95%: `1,228` / `28.9` / `62.3` | [`deepseek-v41-flash-1214-quant-48g.zip`](deepseek-v41-flash-1214-quant-48g.zip) |
| **DeepSeek 1214 Quant · 32 GiB · 16E+1P** | 1,048,576 | FP8 | `0,8-23` | 2 | 5% (96G): `1,364` PF / `28.4–30.1` Prose / `65.8–69.5` Count · 95%: `1,228` / `28.9` / `62.3` | [`deepseek-v41-flash-1214-quant-32g.zip`](deepseek-v41-flash-1214-quant-32g.zip) |
| **DeepSeek 1214 Quant · 80 GiB · 16E+1P** | 1,048,576 | FP8 | `0,8-23` | 2 | 5% (96G): `1,364` PF / `28.4–30.1` Prose / `65.8–69.5` Count · 95%: `1,228` / `28.9` / `62.3` | [`deepseek-v41-flash-1214-quant-80g.zip`](deepseek-v41-flash-1214-quant-80g.zip) |
| **DeepSeek 1214 Full · 96 GiB · 16E+1P** | 1,048,576 | FP8 | `0,8-23` | 1 | 5% (96G): `288.8` PF / `10.0–10.5` Prose / `29.4` Count (`+34%` PF in Power Saver) | [`deepseek-v41-flash-1214-full-96g.zip`](deepseek-v41-flash-1214-full-96g.zip) |
| **DeepSeek 1214 Full · 80 GiB · 16E+1P** | 1,048,576 | FP8 | `0,8-23` | 1 | 5% (96G): `288.8` PF / `10.0–10.5` Prose / `29.4` Count (`+34%` PF in Power Saver) | [`deepseek-v41-flash-1214-full-80g.zip`](deepseek-v41-flash-1214-full-80g.zip) |
| **QFN GPTQ · INT8 KV · 15E+1E** | 262,144 | INT8 | `8-23` | 1 | 5%: `3,422` PF / `90.5` Prose / `219.4` Count · 95%: `3,809` / `77.2` / `206.5` | [`qwen38-flash-next-gptq-int8.zip`](qwen38-flash-next-gptq-int8.zip) |
| **QFN Hybrid · FP16 KV · 15E+1E** | 262,144 | FP16 | `8-23` | 1 | 5%: `2,616` PF / `40.3` Prose / `118.8` Count · 95%: `3,092` / `38.3` / `115.3` | [`qwen38-flash-next-hybrid-fp16.zip`](qwen38-flash-next-hybrid-fp16.zip) |
| **Qwen4-35B · NVFP4 KV · 8P+1E** | 1,048,576 | NVFP4 | `0-8` | 1 | 5%: `10,299` PF / `171.2` Prose / `587.3` Count · 95%: `6,201` / `127.7` / `379.1` | [`nvidia-qwen4-35b-a3b-nvfp4.zip`](nvidia-qwen4-35b-a3b-nvfp4.zip) |
| **Qwen4-35B · INT8 KV · 8P+1E** | 1,048,576 | INT8 | `0-8` | 1 | 5%: `10,299` PF / `171.2` Prose / `587.3` Count · 95%: `6,201` / `127.7` / `379.1` | [`nvidia-qwen4-35b-a3b-int8-kv.zip`](nvidia-qwen4-35b-a3b-int8-kv.zip) |
| **NeutralDecode Qwen4-35B · NVFP4 KV · 8P+1E** | 1,048,576 | NVFP4 | `0-8` | 1 | 5%: `10,299` PF / `171.2` Prose / `587.3` Count · 95%: `6,201` / `127.7` / `379.1` | [`neutraldecode-nvidia-qwen4-35b-a3b-nvfp4.zip`](neutraldecode-nvidia-qwen4-35b-a3b-nvfp4.zip) |

## Quick Import

1. Download and unzip the `.zip` for the profile you want.
2. In **DSH → Settings → Models → Basalt → Import config**, select `<profile>.json` and point it at the folder containing your `.basalt` pack file(s).
3. *(ThinkPad P16 Gen 3 / shared-TDP laptops)* Follow the 4-line `os-tuning/` install in the bundle's `README.md` so all three OS power profiles (`performance`, `balanced`, `power-saver`) avoid the ThinkPad EC `PECI_PL1` 400 MHz CPU collapse and 55 W `power-saver` GPU wall while keeping battery charging active (`charge_behaviour = auto`).

## Hardware & Storage Highlights

- **Shared-TDP Conservation Law:** ThinkPad P16 Gen 3 EC enforces `CPU + GPU + BAT ≈ 108–114 W`. Balancing GPU `-lgc` + CPU RAPL `PL1=PL2` eliminates `400–1,200 MHz` CPU throttling (`0.0% <800 MHz`) and restores continuous charging across `performance`, `balanced`, and `power-saver`.
- **Biggest Win (DeepSeek V4.1 Quant):** Rebalancing GPU (`1650 MHz`) + CPU (`38 W`) doubled E-core clocks (`1.2 → 3.0 GHz`), lifting prose **+69–76%** (`17.1 → 28.9–30.1 tok/s`) and count **+30–44%** (`48.3 → 62.3–69.5 tok/s`) at both 5% and 95% context.
- **Storage (2× Gen 4 RAID-0 vs. Single Gen 5 SSD):** `fio` (`io_uring`, `O_DIRECT`) proved the 2× Gen 4 `md127` RAID-0 (`10.2–10.4 GB/s`) outperforms the single Gen 5 `nvme0` (`6.6–8.4 GB/s`) by **22–38%** for MoE expert streaming. Keep expert packs on RAID-0; for DeepSeek Full, optionally symlinking `-02.basalt` (Engram) onto Gen 5 eliminates I/O contention (`12.26 GB/s` aggregate, Engram p99 `12 ms → 0.125 ms`).

Verify archive integrity with `sha256sum -c SHA256SUMS.txt`.
