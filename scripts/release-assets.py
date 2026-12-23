"""Verify the native release inputs, optionally staging them from a matching package."""
import argparse
import gzip
import hashlib
import json
from pathlib import Path
import shutil
import sys
import tarfile
import tempfile


def digest(data):
    return hashlib.file_digest(data, "sha256").hexdigest()


def verify(root, manifest, require_local=False):
    has_local = (root / "native/runtime.tar.gz").is_file() or (root / "native/basalt.gz").is_file()
    if not require_local and not has_local and manifest.get("runtimeUrl") and manifest.get("nativeUrl"):
        for key in ("runtimeUrl", "nativeUrl"):
            if not str(manifest[key]).startswith("https://"):
                raise ValueError(f"Non-HTTPS {key} in engine.json")
        return
    for path, expected in (
        ("native/runtime.tar.gz", manifest["sha256"]),
        ("native/basalt.gz", manifest["nativeArchiveSha256"]),
    ):
        with (root / path).open("rb") as data:
            if digest(data) != expected:
                raise ValueError(f"SHA-256 mismatch for {path}")
    with gzip.open(root / "native/basalt.gz", "rb") as data:
        if digest(data) != manifest["nativeSha256"]:
            raise ValueError("SHA-256 mismatch for decompressed Basalt executable")


def stage(root, archive, manifest):
    # Only the two regular files pinned by the checked-out engine.json are copied.
    with tempfile.TemporaryDirectory(dir=root / "native") as temp:
        temp = Path(temp)
        (temp / "native").mkdir()
        names = {"package/native/runtime.tar.gz", "package/native/basalt.gz"}
        with tarfile.open(archive, mode="r|gz") as package:
            for member in package:
                if member.name not in names:
                    continue
                if not member.isfile():
                    raise ValueError("Expected regular release asset " + member.name)
                with package.extractfile(member) as data, (temp / member.name[8:]).open("xb") as output:
                    shutil.copyfileobj(data, output)
        verify(temp, manifest, require_local=True)
        for name in names:
            (temp / name[8:]).replace(root / name[8:])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--from-package", type=Path, help="Installable dsh-basalt release .tgz")
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    manifest = json.loads((root / "engine.json").read_text())
    try:
        with (root / manifest["patch"]).open("rb") as patch:
            if digest(patch) != manifest["patchSha256"]:
                raise ValueError("Unexpected Basalt patch digest")
        if args.from_package:
            stage(root, args.from_package, manifest)
        verify(root, manifest)
    except (OSError, ValueError, tarfile.TarError) as error:
        raise SystemExit(f"{error}. Supply native files with scripts/release-assets.py --from-package FILE.tgz") from error
    print("Verified Basalt release assets for " + manifest["nativeRevision"], file=sys.stderr)
