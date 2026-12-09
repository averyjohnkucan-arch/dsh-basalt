# Operations

Procedures for install, verification, update, rollback, and diagnosis on this machine. Adjust paths for other hosts.

## Verify an install

```bash
R=~/.dsh/dsh-basalt/merged-state/runtime/v0.7.2
sha256sum "$R/bin/basalt"
python3 -c "import json;d=json.load(open('$R/dsh-engine.json'));print(d['version'],d['nativeSha256'],d['nativeArchiveSha256'])"
```

The binary hash must equal `nativeSha256` in both the receipt and the plugin manifest. `runtimeStatus` performs the check and also hashes the binary.

Load one model from each family through the plugin. The engine log reports `prompt N tokens = M reused` when the conversation cache restores a prefix. A value of `M` near zero on a warm chat points at cache eviction, not a slow model.

## Fresh install

The plugin prepares the runtime on first use.

1. Download the base runtime archive from the release (`basalt-v0.7.2-merged-linux-x64.tar.gz`) and check the SHA-256 against `engine.json`.
2. Extract it. The top directory is `basalt-v0.7.2-linux-x64`.
3. Create the virtual environment and install `requirements.txt` plus the CUDA 13 wheels.
4. Replace `bin/basalt` with the native binary from `native/basalt.gz` and verify `nativeSha256`.
5. Write `dsh-engine.json` with the version, hashes, and library directories.

`scripts/prepare-engine.py` performs these steps. Missing network access fails at the download step; the archive and native binary can be supplied with `--archive` and `--native` for offline installs.

## Update

Build the engine, publish the native archive, then update the manifest and the running runtime.

1. Build `bin/basalt` from the fork revision.
2. Create the native gz and the runtime tar. Record both hashes.
3. Publish a release with both assets.
4. Set `version`, `url`, `sha256`, `nativeUrl`, `nativeSha256`, and `nativeArchiveSha256` in `engine.json`.
5. Install the binary into `runtime/<version>` and write the receipt.
6. Restart DSH so the plugin loads the new manifest and profile fields. A running process keeps the manifest it loaded; a version change without a restart fails model start with `Expected Basalt <old version>`.

The installer refuses a runtime whose receipt does not match the manifest. Version 0.5.7 moves such a directory aside instead of failing.

## Rollback

Keep the previous runtime directory. Point `settings.json` at it and restore the matching `engine.json`.

```bash
# stop DSH, then
python3 - <<'PY'
import json
p = "settings.json"
s = json.load(open(p))
s["runtimeDir"] = "/path/to/previous/runtime"
json.dump(s, open(p, "w"), indent=2)
PY
```

Restore the `engine.json` from the plugin release that matches that runtime. A mixed pair fails the hash check.

## Cache diagnosis

Three checks separate engine behavior from DSH prompt construction.

1. Run a two-turn request against the engine with a system prompt above 2,048 tokens. The second request should report most tokens as cached.
2. Inspect the DSH engine log for `0 reused` across turns. If the engine handles a direct two-turn request and DSH does not, the difference sits in the prompt DSH builds.
3. Capture the request bodies. Create `/tmp/dsh-dump-on` before the model loads; the runtime writes each request to `/tmp/dsh-prompt-dump`. Compare two consecutive bodies and find the first differing token.

Remove `/tmp/dsh-dump-on` after the test. The gate exists so a normal install writes nothing.

## Benchmarks

Record the workload with the number. A decode rate without context and output length tells little.

- Counting prompts measure drafting acceptance. DSpark K6 reached 48 tok/s engine decode at short context on this card.
- Long-context runs need the prompt size in the report. Qwen4 at 1M context with DFlash2 accepted 85 of 87 drafts on a 100-token count.
- Compare builds with the same prompt, the same context, and the same draft setting.

## GPU and kernel

A kernel update can leave the NVIDIA modules behind. Check after each update.

```bash
uname -r
nvidia-smi -L
ls /lib/modules/$(uname -r)/nvidia-*
```

Install `linux-modules-nvidia-<series>-open-<kernel>` when the module directory is missing, then load `nvidia` and `nvidia_uvm`. Reboot once to confirm the modules load at boot.

## Logs

- Engine: `~/.cache/basalt/<hash>/engine.log`, one directory per model pack hash.
- Plugin: `~/.dsh/logs/startup-*.log`.
- Scheduler: `~/.dsh/dsh-model-scheduler/settings.json`.
