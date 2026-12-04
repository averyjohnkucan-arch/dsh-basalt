# Restore the active Basalt packs

Python 3.10+ on Linux. Exact backup, restore, and verification only need the standard library. Source conversion needs the included frozen CPU converter and NumPy 2.5.3 (the version used for the audit). No CUDA, DSH credentials, or GPU load is needed for acquisition.

The manifest links **three exact local portable profiles** to their artifact sizes and full-file hashes, and records the CPU, sampler, and engine settings the portable schema cannot carry. Resolve the two DeepSeek engine option paths relative to your restored Models root. DSH runtime installation and registration are separate.

## Exact offline recovery

Before wiping a disk, create a verified backup on separate storage with a sparse-capable filesystem:

```sh
python3 acquire.py copy --source "/mnt/media/AI/Models" --root "/backup/Basalt-Models"
```

Keep this bundle with that backup. After the wipe:

```sh
python3 ensure.py --root "/new/Models" --source "/backup/Basalt-Models"
python3 acquire.py export-profiles --root "/new/Profiles"
```

Pass `--model qwen-nvfp4-gptq`, `--model qwen-nvfp4-q8-hybrid`, or `--model deepseek-gsq-rco-iq2xxs` to handle one preset. The CLI prints a final JSON receipt on successful verification. The exact artifacts occupy about **524 GiB** as stored with sparse support, or about **627 GiB** of logical bytes. The DeepSeek pack has a deliberately zeroed embedded Engram region. Its split runtime uses the separate Engram file. The script skips zero blocks to preserve sparse output and verifies the original whole-file identity. On an interrupted copy, rerun the same command. A corrupted partial remains for investigation and is never promoted automatically.

An explicit HTTPS `--mirror` can substitute for the offline backup if it hosts the **exact** bytes at the manifest-relative paths and supports byte ranges. The public source repositories host converter inputs. This bundle does not claim they host the finished Basalt packs.

## Source conversion fallback

```sh
python3 ensure.py --model qwen-nvfp4-gptq --root "/new/Models" --inputs "/staging" --fetch
```

The source files are pinned to immutable Hugging Face revisions with SHA-256. Omit `--fetch` to use existing inputs offline. DeepSeek uses the historical four-shard revision, shared Engram, and the separately pinned Unsloth DSpark GGUF. The Qwen hybrid recipe uses GPTQ dense/PLE/embeddings and the Q8-mix repository's experts, matching the original conversion. The Qwen GPTQ recipe includes its original draft-vocabulary section. Converter details and model licenses travel with the component.

The converter produces a temporary candidate. The assembler checks each required payload and restores the original header, metadata and padding, including Qwen GPTQ’s old metadata segment. It checks the completed file against the pinned SHA-256 and portable profile MD5 before publishing it. Allow space for both the candidate and the final pack in addition to input files.

After an interruption, rerun the same command. A surviving converter keeps its lock until it exits. A retry can reuse its completed candidate. A partial layout assembly restarts from that candidate, and a complete, verified `.rebuild` can be published even after the source files disappear. An internally generated candidate is removed after verification. A candidate supplied with `--candidate` stays in place. DeepSeek also requires its separate Engram for inference.

Run `python3 -m unittest -v test_acquisition` from this folder. The small fixtures exercise process kills during layout assembly and during a child conversion, verification before publication, stale staging files, range requests and sparse recovery.
