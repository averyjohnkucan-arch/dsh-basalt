# Installing and maintaining Basalt for Harness

## Before you begin

Use Linux x86-64 with AVX2, a Blackwell GPU with compute capability 12.0, a CUDA 13 compatible driver, Node.js 24.9 or later, curl, taskset and Python 3.12 with pip and venv. The packaged binary needs glibc 2.38 or newer and a system `libstdc++.so.6` that provides `GLIBCXX_3.4.32` and `CXXABI_1.3.15`. Check the supported Harness versions in [package.json](../package.json). Run the commands below as the account that owns the target Harness profile.

The GitHub checkout and the release package both include the engine and server. To build the installable archive from a checkout, run `npm pack` in its root. The prepack check verifies both engine archives. Model weights, the Python packages and CUDA wheels are separate. Keep enough space for the runtime, the weights and any temporary conversion files. See [model storage and acquisition](../README.md) before starting a large download.

## Install on the web profile

Start with the target Harness stopped. Replace the example paths with your own. Keep the package archive in a stable location for future reinstalls. Compare its SHA-256 with the release checksum before adding it.

```sh
export DSH_HOME="${DSH_HOME:-$HOME/.dsh}"
export DSH_BASALT_MODEL_DIR=/path/to/Models
archive=/path/to/dsh-basalt-0.5.12-rc.7.tgz
sha256sum "$archive"
```

After the checksum matches, install the package. Use the same DSH home and model directory whenever you launch this profile.

```sh
dsh plugin --profile web add "$archive"
plugin="$DSH_HOME/profiles/web/node_modules/dsh-basalt"
data="${DSH_BASALT_HOME:-$DSH_HOME/dsh-basalt}"
```

If the plugin config supplies `dataDir`, set `data` to that exact directory instead. It holds `settings.json` and `profiles.json`. Check any configured `modelDir` too. An explicit plugin directory takes precedence over the corresponding environment variable.

## Prepare and verify

You can enable the plugin in Harness and let the first model load prepare the runtime. To prepare the merged runtime ahead of time with Harness stopped, use the following commands. For an existing custom runtime, set `runtime` to the configured `runtimeDir`. Only use a directory dedicated to this engine.

```sh
cd "$plugin"
runtime="$data/runtime/v$(node -p 'require("./engine.json").version')"
python3.12 scripts/prepare-engine.py "$runtime"
node --input-type=module - "$runtime" <<'JS'
import { runtimeStatus } from "./lib/runtime.js"
const status = await runtimeStatus(process.argv[2])
if (!status.ready) throw new Error(status.error)
console.log("Verified Basalt", status.version, status.root)
JS
```

The installer checks the server archive, compressed executable and extracted executable against `sha256`, `nativeArchiveSha256` and `nativeSha256` in [engine.json](../engine.json). It creates a private Python environment, installs the pinned dependencies and writes `dsh-engine.json`. Verification checks the receipt, revisions, executable hash and CUDA libraries. This step does not start inference.

For offline setup, pre-stage compatible wheels for every requirement, including the pinned CUDA runtime and cuBLAS versions from `scripts/prepare-engine.py`. Set `PIP_NO_INDEX=1` and `PIP_FIND_LINKS` to the wheel directory before preparation. A local copy of the weights is also required. For Qwen4, pre-stage the weights, projector and drafter files required by the chosen profile. The provider uses the shared engine and verifies the Qwen4 files separately.

To restore and verify DeepSeek from an existing model backup, run this in the installed plugin directory. The four tiers share one pack. Use a separate source folder with the layout specified in the [restore manifest](../model-restore/manifest.json).

This example selects the original text pack. For tiers registered with image input, replace the model selector with `--model deepseek-gsq-rco-iq2xxs-vision`. A fully migrated registry has no text selector. On a fresh machine, [prepare the vision pack with ensure.py](../model-restore/README.md#deepseek-1017-with-image-input) before importing it.

```sh
node scripts/restore-instance.mjs --data-dir "$data" \
  --model-dir "$DSH_BASALT_MODEL_DIR" --model deepseek-gsq-rco-iq2xxs \
  --source /path/to/backup/Models --verify
```

A fresh registry already contains all four tiers. On an upgrade, existing profile IDs keep their saved settings and names. The restore command adds missing preset IDs across the catalog. The model filter limits file preparation to DeepSeek. It does not reset an existing tier to the new defaults. To replace an old preset manually, back up the registry first, remove that saved preset in the settings UI, stop Harness and restore the missing preset. Only use this procedure for a shipped preset with its original ID.

Start the intended Harness profile when ready. In **Settings → Models → Basalt**, verify the four [DeepSeek tiers](PLUGIN.md), load one and send a short message. Confirm each existing chat still selects the intended model. A load check is separate from runtime verification.

## Upgrade and roll back

1. Stop the target Harness and any model process it owns. Record the provider version, model root and runtime path. Back up the profile configuration, its package manifest and lockfile, and the provider's settings and profiles. Retain the previous package and runtime.
2. Install the new release package on the same profile. Reuse the data directory so saved profile IDs remain available. Check the runtime and the model picker as above. The supplied default patch for new chats selects the 96 GiB tier. Check any explicit Harness model override separately.
3. If the update fails, stop the target Harness. Reinstall the previous complete package and restore the matching configuration, profile registry and runtime at their original locations. If setup moved a previous runtime aside, check its receipt before restoring it. A Python virtual environment can contain absolute paths.
4. Verify with the previous package's runtime checker before starting the profile again. Keep the backup until a chat and a model switch both work.

## Diagnose a slow or failed load

- **Missing pack or side file** — Check the model drive and the configured model root. DeepSeek needs both the external Engram table and the expert ranking file. Run the verified restore against a known good copy.
- **Runtime mismatch** — Confirm the installed package and selected runtime belong together. Use the package's preparation script on the managed path. Avoid hand-editing a receipt or swapping a single binary.
- **Memory pressure** — Try a smaller [expert budget](PLUGIN.md). Leave space for the context, other applications and the operating system. Check service memory limits and `DSH_BASALT_RESIDENT_GIB` if the effective tier is lower than the selected one.
- **Low throughput** — Compare identical prompts, output lengths, cache settings, context usage and power modes. Record prompt processing separately from decode. Compare GPU power and clocks during generation. For a repeated prompt, check the engine's reused-token count before attributing a slowdown to decoding.
