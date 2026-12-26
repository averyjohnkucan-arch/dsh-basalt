#!/usr/bin/env bash
set -euo pipefail
plugin=$(cd "$(dirname "$0")/.." && pwd)
manifest_field() {
  node -p 'JSON.parse(require("fs").readFileSync(process.argv[1]))[process.argv[2]]' "$plugin/engine.json" "$1"
}
revision=$(manifest_field sourceRevision)
patch="$plugin/$(manifest_field patch)"
echo "$(manifest_field patchSha256)  $patch" | sha256sum --check
if [[ ${1:-} == --apply-only ]]; then
  source_dir=$(cd "${2:?Expected a clean Basalt checkout}" && pwd)
else
  build_root=${1:?Usage: build-native.sh NEW_BUILD_DIRECTORY}
  mkdir "$build_root"
  build_root=$(cd "$build_root" && pwd)
  source_dir="$build_root/source"
  git init --quiet "$source_dir"
  git -C "$source_dir" fetch --quiet --depth=1 "$(manifest_field source).git" "$revision"
  git -C "$source_dir" checkout --quiet --detach FETCH_HEAD
fi
test "$(git -C "$source_dir" rev-parse HEAD)" = "$revision"

# Each patch was committed by its author. Preserve that identity and timestamp so a replay has the pinned Git ID.
mail=$(mktemp -d)
trap 'rm -rf -- "$mail"' EXIT
git mailsplit -o"$mail" "$patch" >/dev/null
for message in "$mail"/[0-9]*; do
  info=$(git mailinfo "$mail/body" "$mail/diff" < "$message")
  GIT_COMMITTER_NAME=$(sed -n 's/^Author: //p' <<< "$info")
  GIT_COMMITTER_EMAIL=$(sed -n 's/^Email: //p' <<< "$info")
  export GIT_COMMITTER_NAME GIT_COMMITTER_EMAIL
  git -C "$source_dir" am --committer-date-is-author-date "$message"
done
test "$(git -C "$source_dir" rev-parse HEAD)" = "$(manifest_field nativeRevision)"
if [[ $1 == --apply-only ]]; then exit 0; fi
cmake -S "$build_root/source" -B "$build_root/build" -G Ninja -DCMAKE_BUILD_TYPE=Release \
  -DBASALT_MODELS=all -DCMAKE_CUDA_ARCHITECTURES=120a -DBUILD_TESTING=ON -DBASALT_PYTHON_ENV=OFF
cmake --build "$build_root/build" --target basalt adapter_read_test decode_only_adapter_test adapter_parity expert_tier_test tier_policy_test engram_rows_test conversation_store_test native_expert_parity --parallel "${CMAKE_BUILD_PARALLEL_LEVEL:-4}"
cp "$build_root/source/bin/basalt" "$build_root/basalt"
patchelf --remove-rpath "$build_root/basalt"
python3.12 "$plugin/scripts/package-native.py" "$build_root/source" "$build_root/basalt" "$build_root/native" "$(manifest_field version)"
(cd "$build_root" && sha256sum basalt native/basalt.gz native/runtime.tar.gz)
