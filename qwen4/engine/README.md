# Historical Qwen4 builds

The files here describe the earlier standalone engine releases. The current plugin loads Qwen4 through the [shared engine](../../docs/ENGINE.md) and uses the [provider build procedure](../../HANDOFF.md). These standalone instructions describe the implementation used as the comparison baseline.

## Previous standalone archives

The release archive contains the patched Linux x86-64 SM120 binary, its Python server, tokenizer readers and license notices. The setup script downloads this archive from its release. Its SHA-256, source revision and CUDA dependencies are listed in `assets.json`. The Q8 loader reads Unsloth’s original split GGUF files. The NVFP4 loader reads the published Basalt pack. The two checkpoint filesets stay in their original formats.

Basalt’s maintainer added this model’s dimensions, tokenizer, vision tower and NVFP4 pack support on the Qwen4 branch used here. A separate Basalt proposal targets Unsloth’s UD-Q4_K_M. The Strata Qwen4 proposal also targets the 35B model and documents a preprocessing step that writes a new trunk GGUF. This plugin adds direct UD-Q8_K_XL loading to the maintainer’s Basalt branch. [Basalt Qwen4 branch](https://github.com/jesdga95/basalt/pull/1263) · [Basalt Q4 work](https://github.com/jesdga95/basalt/pull/1258) · [Strata Qwen4 implementation](https://github.com/Niko1221/Strata/pull/7774)

To reproduce the engine build, use a CUDA 13.1 toolkit with cuBLAS, GCC, CMake and Ninja. Run these commands from the plugin source directory. Save the source checkout and build tree in a temporary directory of your choice.

```sh
plugin_dir="$PWD"
git clone https://github.com/jesdga95/basalt.git basalt-src
git -C basalt-src checkout --detach 0a603b553c8f9531212be52755cb6df5def20c33
git -C basalt-src apply --check "$plugin_dir/qwen4/engine/basalt-qwen4.patch"
git -C basalt-src apply "$plugin_dir/qwen4/engine/basalt-qwen4.patch"
cmake -S basalt-src -B basalt-build -G Ninja \
  -DCMAKE_BUILD_TYPE=Release -DCMAKE_SKIP_RPATH=ON \
  -DBASALT_MODELS=qwen4exp -DBASALT_CUDA_CC=120 -DBUILD_TESTING=OFF
cmake --build basalt-build --target basalt
python3 "$plugin_dir/qwen4/engine/package_basalt.py" basalt-src basalt-linux-sm120.tar.gz
```

For Q8, the loader reads each expert’s gate, up and down matrices from their original GGUF byte ranges. The second shard supplies the n-gram embedding table. The engine uses all 40 trunk layers and the original F16 projector. For native MTP, `--drafter mtp --qwen-mtp-pack FILE` reads the matching NVFP4 publisher pack’s MTP sections directly. The Q8 trunk uses its original output head and vocabulary. When the pack lacks a draft vocabulary section, `--qwen-mtp-vocab` reads the 106,056 original token IDs in the maintainer’s `data/draft-vocab/qwen4-mtp.txt`. The llama.cpp option uses Unsloth’s published Q8_0 GGUF draft.

`--preallocate-kv` requests physical backing for every cell in one native context. Before serving, the engine checks each sparse attention layer’s page count, memory type and residency. `--qwen4-writer-edit` loads the original published safetensors file. Each request supplies `experimental_speed_projection`. Its value selects the residual-writer edit for that request and partitions the prompt cache.


`--qwen-kv-gpu-percent 50|80|100` sets the share of the K/V and pooled index payload on the GPU. With whole-layer placement, five, two or zero of the ten attention layers use pinned system RAM. With K8V4 at 1,048,576 cells, `--qwen-gpu-index` can instead place all ten pooled indexes on CUDA and distribute keys, key scales and values across device and host. This layout meets the specified fraction of usable cache bytes and keeps an extra 10,240 spare index bytes on CUDA. The startup receipt reports the physical bytes in each memory pool. Both placements use GPU memory for the shared RoPE table and recurrent state.

`--qwen-vision-resident` keeps the original vision matrices on the GPU for the lifetime of the server. Encoding an image temporarily borrows scratch space from the expert cache. The maintainer pack embeds RadixArk’s DFlash2 safetensors as its dflash2 section. Basalt prepares the draft in its native runtime format at startup. A separate Q8 checkpoint can supply its published draft through an external tensor index. K7 verifies the target token and seven proposals with `--drafter dflash2 --spec 8 --suffix-draft 0`. The llama.cpp equivalent is `--spec-type draft-dflash2 --spec-draft-n-max 7`. [Native engine source](https://github.com/jesdga95/basalt/tree/0a603b553c8f9531212be52755cb6df5def20c33)

The model-card sampler is shared by Medium and Uncensored. The latter enables the original rank-two residual edit per request. Both 1M-context target cache choices use the embedded K7 draft.
