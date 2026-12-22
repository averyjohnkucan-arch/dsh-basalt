# Tuned Basalt Model Profile Packages (`.zip`)

All **12 tuned Basalt profiles** for DeepSeek Harness (DSH), hill-climbed and verified across the full warm 5% & 95% agentic benchmark protocol, packaged as individual self-contained `.zip` bundles.

Each `.zip` package contains:
- `<profile>.json` — DSH-importable portable profile manifest (exact verified pack sizes & MD5 hashes; no weights or secrets)
- `README.md` — Model architecture overview, required files, exact tuned flags & CPU pinning rationale, warm 5% & 95% benchmark tables, and hardware/storage findings
- `engine-launch.json` — Resolved Basalt engine launch flags reference
- `os-tuning/` — Optional ThinkPad P16 Gen 3 bidirectional shared-TDP + live NVMe APST daemon (`basalt-power-budget.py` v2.3 + `.service`), `99-basalt-memlock.conf`, and `99-basalt-vm.conf` (`vm.swappiness=1`, `vm.compaction_proactiveness=0`)

## Download Individual Profile Packages

| Profile | Context | KV | CPU Set | Slots | Measured Tuned Speeds (tok/s) | Package |
| :--- | ---: | :---: | :---: | ---: | :--- | :--- |
| **DeepSeek 1214 Quant · 96 GiB · 16E+1P** | 1,048,576 | FP8 | `0,8-23` | 1 | 5%: `1777.5` PF / `68.1` Cnt / `32.0` Pr · 95%: `1803.2` PF / `32.8` Pr (`1803.2` bulk) | [`deepseek-v41-flash-1214-quant-96g.zip`](deepseek-v41-flash-1214-quant-96g.zip) |
| **DeepSeek 1214 Quant · 64 GiB · 16E+1P** | 1,048,576 | FP8 | `0,8-23` | 1 | 5%: `1343.6` PF / `70.3` Cnt / `27.9` Pr · 95%: `790.2` PF / `30.9` Pr (`1778.8` bulk) | [`deepseek-v41-flash-1214-quant-64g.zip`](deepseek-v41-flash-1214-quant-64g.zip) |
| **DeepSeek 1214 Quant · 48 GiB · 16E+1P** | 1,048,576 | FP8 | `0,8-23` | 1 | 5%: `1188.5` PF / `72.8` Cnt / `25.1` Pr · 95%: `636.0` PF / `24.3` Pr (`1747.3` bulk) | [`deepseek-v41-flash-1214-quant-48g.zip`](deepseek-v41-flash-1214-quant-48g.zip) |
| **DeepSeek 1214 Quant · 32 GiB · 16E+1P** | 1,048,576 | FP8 | `0,8-23` | 1 | 5%: `1173.5` PF / `65.0` Cnt / `18.0` Pr · 95%: `682.1` PF / `18.9` Pr (`1651.0` bulk) | [`deepseek-v41-flash-1214-quant-32g.zip`](deepseek-v41-flash-1214-quant-32g.zip) |
| **DeepSeek 1214 Quant · 80 GiB · 16E+1P** | 1,048,576 | FP8 | `0,8-23` | 1 | 5%: `1546.3` PF / `72.7` Cnt / `27.9` Pr · 95%: `899.5` PF / `30.4` Pr (`1734.6` bulk) | [`deepseek-v41-flash-1214-quant-80g.zip`](deepseek-v41-flash-1214-quant-80g.zip) |
| **DeepSeek 1214 Full · 96 GiB · 16E+1P** | 1,048,576 | FP8 | `0,8-23` | 1 | 5%: `268.7` PF / `30.8` Cnt / `12.2` Pr · 95%: `204.5` PF / `10.7` Pr (`315.1` bulk) | [`deepseek-v41-flash-1214-full-96g.zip`](deepseek-v41-flash-1214-full-96g.zip) |
| **DeepSeek 1214 Full · 80 GiB · 16E+1P** | 1,048,576 | FP8 | `0,8-23` | 1 | 5%: `249.0` PF / `29.6` Cnt / `10.4` Pr · 95% (est): `189.5` PF / `9.1` Pr (`292.0` bulk) | [`deepseek-v41-flash-1214-full-80g.zip`](deepseek-v41-flash-1214-full-80g.zip) |
| **QFN GPTQ · INT8 KV · 15E+1E** | 262,144 | INT8 | `8-23` | 1 | 5%: `3288.1` PF / `233.7` Cnt / `98.4` Pr · 95%: `3042.6` PF / `84.5` Pr (`3845.4` bulk) | [`qwen38-flash-next-gptq-int8.zip`](qwen38-flash-next-gptq-int8.zip) |
| **QFN Hybrid · FP16 KV · 15E+1E** | 262,144 | FP16 | `8-23` | 1 | 5%: `2490.5` PF / `124.3` Cnt / `56.8` Pr · 95%: `1980.5` PF / `52.3` Pr (`2663.6` bulk) | [`qwen38-flash-next-hybrid-fp16.zip`](qwen38-flash-next-hybrid-fp16.zip) |
| **Qwen4-35B · NVFP4 KV · 8P+1E** | 1,048,576 | NVFP4 | `0-8` | 1 | 5%: `10185.5` PF / `567.4` Cnt / `166.6` Pr · 95%: `4692.4` PF / `143.2` Pr (`6360.5` bulk) | [`nvidia-qwen4-35b-a3b-nvfp4.zip`](nvidia-qwen4-35b-a3b-nvfp4.zip) |
| **Qwen4-35B · INT8 KV · 8P+1E** | 1,048,576 | INT8 | `0-8` | 1 | 5%: `9695.7` PF / `598.2` Cnt / `156.6` Pr · 95%: `4507.0` PF / `115.3` Pr (`5963.0` bulk) | [`nvidia-qwen4-35b-a3b-int8-kv.zip`](nvidia-qwen4-35b-a3b-int8-kv.zip) |
| **NeutralDecode Qwen4-35B · NVFP4 KV · 8P+1E** | 1,048,576 | NVFP4 | `0-8` | 1 | 5%: `10152.0` PF / `603.4` Cnt / `159.9` Pr · 95%: `4782.4` PF / `141.4` Pr (`6377.3` bulk) | [`neutraldecode-nvidia-qwen4-35b-a3b-nvfp4.zip`](neutraldecode-nvidia-qwen4-35b-a3b-nvfp4.zip) |

## Quick Import

1. Download and unzip the `.zip` for the profile you want.
2. In **DSH → Settings → Models → Basalt → Import config**, select `<profile>.json` and point it at the folder containing your `.basalt` pack file(s).
3. *(ThinkPad P16 Gen 3 / shared-TDP Linux hosts)* Follow the `os-tuning/` install commands in the bundle's `README.md` so all three OS power profiles (`performance`, `balanced`, `power-saver`) stay at peak speed with continuous battery charging (`charge_behaviour = auto`), zero NVMe APST stalls, and zero resident-expert swapping.

## Hardware, Kernel & Storage Highlights

- **Shared-TDP Conservation Law & Bidirectional Closed-Loop (`basalt-power-budget.py` v2.3):** ThinkPad P16 Gen 3 EC enforces `CPU + GPU + BAT ≈ 108–114 W`. Holding a tight `base_pl` (with a 4 W high-GPU cushion) during GPU prefill eliminates `PECI_PL1` 400–800 MHz throttling, while boosting CPU `PL1` up to `total_w - gpu_w_ema` (`56–72 W`) during CPU-expert decode unlocks full E-core/P-core turbo (**+68.6%** 95% prose on Qwen4 INT8 KV, **+84% to +133%** 95% prose on DeepSeek Quant, **+41% to +46%** count on DeepSeek Full!).
- **DeepSeek Quant `maxRunning: 1` (No `kv-pool`) Breakthrough:** Switching all 5 Quant tiers (`96G–32G`) from 2-slot `kv-pool` to single-slot `mr1` boosted 5% prefill **+45% to +77%**, boosted warm 95% prefill **+173%**, and boosted 80 GiB 95% prose **4.46×** (`7.5 → 30.4 tok/s`).
- **Kernel VM Cure (`99-basalt-vm.conf`):** `vm.swappiness=1` + `vm.compaction_proactiveness=0` eliminated `1.53 GiB` swapping of Basalt's 96 GiB resident experts and `345,462/s` TLB shootdowns during DeepSeek Full SSD streaming (**+188% prefill recovery**: `112 → 315.1 tok/s`).
- **Live NVMe APST Guard:** `basalt-power-budget.py` v2.3 writes `0` to `/sys/class/nvme/nvme*/power/pm_qos_latency_tolerance_us` while active (disabling SK Hynix PS4 deep sleep live with zero reboot) and restores exact OEM `100000` on idle.
- **Storage (2× Gen 4 RAID-0 vs. Single Gen 5 SSD):** `fio` (`io_uring`, `O_DIRECT`) proved the 2× Gen 4 `md127` RAID-0 (`10.2–10.4 GB/s`) outperforms the single Gen 5 `nvme0` (`6.6–8.4 GB/s`) by **22–38%** for MoE expert streaming.

Verify archive integrity with `sha256sum -c SHA256SUMS.txt`.
