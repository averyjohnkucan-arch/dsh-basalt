# Choosing a local Basalt model

In the Harness chat composer, open the model picker and choose a Basalt profile. To change settings, open **Settings → Models → Basalt**. If the provider is missing, follow the [installation guide](OPERATIONS.md).

## How do I use images with DeepSeek?

[Restore the vision pack](../model-restore/README.md#deepseek-1017-with-image-input) into your model directory. Import `deepseek-gsq-rco-iq2xxs-vision.basalt` in Basalt settings, then check **Image input** and save. Choose the imported model in chat and attach a PNG or JPEG. The original text pack has no image projector and its checkbox remains disabled.

Both packs use the same language weights and external Engram. Images consume context tokens. The vision encoder also needs temporary GPU memory, so earlier text-only speed estimates may change. Turn off **Image input** and save to return to text-only operation for that profile.

## Which DeepSeek tier should I use?

All four profiles use the same DeepSeek V4.1 Flash 1017 IQ2_XXS weights, external Engram table and expert ranking file. You store the model once. Each tier changes how much of the model the engine tries to keep in system memory for fast access. The context capacity stays at 1,048,576 tokens with the FP8 cache setting.

| Profile | When to choose it |
| --- | --- |
| **96 GiB** | Default for the supplied DeepSeek setup. Use it when running inference on its own with enough free system memory. |
| **64 GiB** | Leave more memory for other work, including indexing. |
| **48 GiB** | A middle option when 64 GiB leaves too little room. |
| **32 GiB** | Smallest expert budget. Expect more reads from the model drive. |

The number is the budget for expert weights. The process also needs memory for context, the runtime and file buffers. For example, the 32 GiB trial peaked above 48 GiB including cache. Check available system memory before selecting a tier. These values do not describe GPU memory or the minimum total RAM for a machine.

Each DeepSeek name includes two approximate speeds in tokens per second. For example, `p32.3/d41.2` means 32.3 input tokens processed per second and 41.2 output tokens generated per second. The test used a fresh 26-token counting prompt and all 1,000 generated tokens on AC power in Performance mode. The input rate includes first-request overhead on a very short prompt. It cannot predict sustained speed on a long document. Model loading is timed separately.

The [benchmark record](deepseek-counts.json) includes one measurement per tier. They stay fixed if you edit the settings. Model switching, the power mode, long conversations and other GPU users can all affect speed.

## Other choices

- **Qwen 3.8 Flash Next** has NVFP4 GPTQ and NVFP4/Q8 hybrid profiles. These use the merged Basalt runtime, as does DeepSeek.
- **Qwen4 35B A3B** has two NVFP4 profiles with different conversation cache formats and one Q8 profile. These use the shared Basalt engine with their original Qwen4-specific model loader. The Q8 preset requests 100% GPU residency with an FP16 cache. That combination failed to allocate session memory on the tested 24 GiB laptop GPU at 1M context. The two NVFP4-weight profiles loaded at that context. Use **KV cache on GPU** to adjust how much conversation data stays on the card. For an older Qwen4 NVFP4 profile with an FP8 cache, open the profile and choose INT8, NVFP4 or FP16 under **KV cache** before saving, preparing or exporting it again. Existing FP8 values remain visible until you choose a supported format. A portable FP8 profile must be updated at its source before import. DeepSeek still supports FP8.

## Loading and switching

The picker can show a model before the files are ready. On first use the plugin prepares the runtime and checks the model files. Acquiring weights on a new drive can take hours. Keep the drive mounted. To prepare a model ahead of time, see [Operations](OPERATIONS.md).

Select **Load on GPU** to try a profile without sending a message. Wait for **Loaded**, then use it in chat. Choose **Unload** to free its resources. When the shared model scheduler is available, it coordinates access with other participating providers. If the page says **Independent queue**, unload other GPU providers before starting Basalt.

## Change a saved profile

Open the profile in Basalt settings, make the changes, select **Save**, then load it again. Leave the tuned defaults in place unless a workload needs different settings.

| Control | Effect |
| --- | --- |
| Context tokens | Maximum space shared by input, chat history and generated tokens. Long inputs can consume more memory. |
| KV cache | Format used to remember prior tokens. Available formats depend on the model. |
| GPU device number | Choose one device, for example `0`. If a saved profile lists several, select one and save before loading. The provider does not configure multi-GPU modes. |
| Disk and RAM conversation caches | Space for parked conversations. These settings are separate from the expert budget. |
| Disk write queue (MiB) | Limits the RAM used by queued snapshots, including the one being written. Each profile defaults to 16,384 MiB (16 GiB). Zero disables queueing. Under memory pressure, supported models can still stream directly to disk. |
| VRAM kept free | GPU headroom for other allocations. Too little headroom can cause a load failure. |
| Answer token reserve | Room for an answer at the end of the context. Zero disables this reserve. |
| Image input | Available when the model has an image projector. |

The queue limit is separate from the RAM and disk conversation cache sizes. Basalt uses this memory as needed. Set the disk cache size to zero to turn off disk caching while keeping the queue setting for later. Older saved and imported profiles receive the default queue limit when the setting is missing. Exporting a profile includes the saved `diskCacheQueueMiB` value. With disk caching enabled, the plugin passes it to Basalt as `conversation-cache-disk-queue-mib`.

When benchmarking Qwen4 with `--profile-file`, an explicit queue limit in the file takes precedence. If the file enables disk caching without specifying a queue limit, the benchmark inherits the saved model's limit.

## Move a profile

Save your changes, select **Export config**, then **Download config JSON**. Copy the weight files separately. Keep the `.basalt` extension on model packs. The server reserves `.gguf` for raw checkpoints. On the destination, select **Import config**, choose the JSON and the folder containing the weights, then select **Find files and import profile**. The plugin checks file identities and creates a separate profile. Use the [upgrade procedure](OPERATIONS.md) when replacing an installed provider to avoid adding copies of your profiles.
