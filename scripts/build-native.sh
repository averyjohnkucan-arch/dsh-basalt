#!/usr/bin/env bash
set -euo pipefail
plugin=$(cd "$(dirname "$0")/.." && pwd)
build_root=${1:?Usage: build-native.sh NEW_BUILD_DIRECTORY}
mkdir "$build_root"
build_root=$(cd "$build_root" && pwd)
manifest_field() {
  node -p 'JSON.parse(require("fs").readFileSync(process.argv[1]))[process.argv[2]]' "$plugin/engine.json" "$1"
}
revision=$(manifest_field sourceRevision)
patch="$plugin/$(manifest_field patch)"
echo "$(manifest_field patchSha256)  $patch" | sha256sum --check
git init --quiet "$build_root/source"
git -C "$build_root/source" fetch --quiet --depth=1 "$(manifest_field source).git" "$revision"
git -C "$build_root/source" checkout --quiet --detach FETCH_HEAD
test "$(git -C "$build_root/source" rev-parse HEAD)" = "$revision"
git -C "$build_root/source" -c user.name=Codex -c user.email=codex@local am --committer-date-is-author-date "$patch"
test "$(git -C "$build_root/source" rev-parse HEAD)" = "$(manifest_field nativeRevision)"
cmake -S "$build_root/source" -B "$build_root/build" -G Ninja -DCMAKE_BUILD_TYPE=Release \
  -DBASALT_MODELS=all -DCMAKE_CUDA_ARCHITECTURES=120a -DBUILD_TESTING=ON -DBASALT_PYTHON_ENV=OFF
cmake --build "$build_root/build" --target basalt cvec_parity expert_tier_test tier_policy_test engram_rows_test conversation_store_test native_expert_parity --parallel "${CMAKE_BUILD_PARALLEL_LEVEL:-4}"
cp "$build_root/source/bin/basalt" "$build_root/basalt"
patchelf --remove-rpath "$build_root/basalt"
python3.12 "$plugin/scripts/package-native.py" "$build_root/source" "$build_root/basalt" "$build_root/native" "$(manifest_field version)"
(cd "$build_root" && sha256sum basalt native/basalt.gz native/runtime.tar.gz)
