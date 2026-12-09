#!/usr/bin/env bash
set -euo pipefail
plugin=$(cd "$(dirname "$0")/.." && pwd)
build_root=${1:?Usage: build-native.sh NEW_BUILD_DIRECTORY}
mkdir "$build_root"
build_root=$(cd "$build_root" && pwd)
revision=$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1])).sourceRevision' "$plugin/engine.json")
asset=$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1])).nativeAsset' "$plugin/engine.json")
git clone --quiet https://github.com/averyjohnkucan-arch/basalt.git "$build_root/source"
git -C "$build_root/source" checkout --quiet "$revision"
test "$(git -C "$build_root/source" rev-parse HEAD)" = "$(git -C "$build_root/source" rev-parse --verify "$revision^{commit}")"
cmake -S "$build_root/source" -B "$build_root/build" -G Ninja -DCMAKE_BUILD_TYPE=Release \
  -DBASALT_MODELS=all -DCMAKE_CUDA_ARCHITECTURES=120a -DBUILD_TESTING=ON
cmake --build "$build_root/build" --target basalt cvec_parity --parallel "${CMAKE_BUILD_PARALLEL_LEVEL:-4}"
cp "$build_root/source/bin/basalt" "$build_root/basalt"
patchelf --remove-rpath "$build_root/basalt"
gzip -n -6 -c "$build_root/basalt" > "$build_root/$asset"
(cd "$build_root" && sha256sum basalt "$asset")
