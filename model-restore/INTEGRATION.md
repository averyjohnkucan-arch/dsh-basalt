# Basalt acquisition component

Started and staged in this folder. Integrate the contents of `bundle/`. No engine or GPU is used here.

- Exact restore: `python3 bundle/acquire.py copy --root "<Models>" --source "<offline backup>" --model qwen-nvfp4-gptq`.
- Verify any selected pack: `python3 bundle/acquire.py verify --root "<Models>" --model qwen-nvfp4-gptq`.
- Public inputs: `python3 bundle/acquire.py fetch-inputs --root "<input staging>" --model qwen-nvfp4-gptq`.
- Conversion: `python3 bundle/rebuild.py qwen-nvfp4-gptq --root "<Models>" --inputs "<input staging>"`.
- Omit `--model` for all assets with acquire.py. Model IDs are mapped from the three Basalt presets, and portable profile exports and engine options are listed in the manifest.
- Exact-file remote mirrors can be used by passing `--mirror https://...` instead of `--source`. None of the three exact Basalt packs is assumed to be hosted publicly.

The three physical packs use basenames `qwen-nvfp4-gptq.basalt`, `qwen-nvfp4-q8-hybrid.basalt` and `deepseek-gsq-rco-iq2xxs.basalt` under `DSH runtime assets/portable Basalt model packs/`. DeepSeek needs the separate Engram and a small expert-ranking sidecar. The Qwen GPTQ pack has an orphaned old metadata segment in its byte layout. The captured layouts preserve headers, metadata, and nonzero padding. They contain no weight sections.

## Verified status

- Registered full-file SHA-256 and MD5 for the three packs, plus the separate Engram, are in `bundle/registered-identity-receipt.json`. A second independent streaming audit matched all three pack lengths, SHA-256 values and portable MD5 values.
- Frozen CPU conversion matched all 17 non-metadata GPTQ sections in 115.5 sec, all 16 hybrid sections in 131.2 sec, and all 11 DeepSeek payload sections in 166.0 sec. DeepSeek additionally restores the intentionally zeroed embedded Engram extent. No full rebuilt output was written in those checks. Every real rebuild promotes only a whole-file identity match.
- No public exact-pack mirror was found or assumed. The public fallback needs about 462 GiB of unique pinned inputs, then candidate plus output workspace. For offline recovery without sources, preserve about 524 GiB of allocated exact artifacts on separate sparse-capable storage. The non-weight reconstruction layouts and rank in the bundle are about 12 MiB compressed.
- Frozen converter dependencies: Python 3.12 and NumPy 2.5.3 in the actual audit. The exact-blob restore path uses only Python's standard library.
- First-use CLI: `python3 bundle/ensure.py --root "/path/to/Models" --model qwen-nvfp4-gptq --inputs "/path/to/staging" --fetch`. Provision NumPy before a conversion. For no-network operation use `--source "/path/to/offline-backup"`; omit `--model` for all three.

## Interrupted CPU conversion

The same first-use command recovers an interrupted conversion. A surviving child retains the staging lock. A complete candidate can supply a new assembly, and a complete verified staging file can be published directly. An interrupted assembly restarts from its candidate. Internally generated candidates are released once the final bytes are verified and durable. A failed final-identity check preserves the existing destination. The small-fixture regression suite exercises real process kills and retry through `ensure.py`.
