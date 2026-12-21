"""Build deterministic runtime assets from the patched checkout and its native executable."""
import argparse
import gzip
import io
import subprocess
from pathlib import Path
import shutil
import tarfile
import tomllib


def pack(source, binary, destination, version):
    prefix = "basalt-v" + version + "-linux-x64"
    destination.mkdir(parents=True, exist_ok=True)
    with (destination / "basalt.gz").open("wb") as f, gzip.GzipFile(
        filename="", fileobj=f, mode="wb", compresslevel=9, mtime=0
    ) as gz, binary.open("rb") as src:
        shutil.copyfileobj(src, gz)
    paths = ["LICENSE", "THIRD_PARTY_LICENSES", "README.md", "serve", "tools", "data", "docs", "pyproject.toml", "uv.lock"]
    tracked = subprocess.check_output(["git", "-C", source, "ls-files", "-z", "--", *paths])
    with (destination / "runtime.tar.gz").open("wb") as f, gzip.GzipFile(
        filename="", fileobj=f, mode="wb", compresslevel=6, mtime=0
    ) as gz, tarfile.open(fileobj=gz, mode="w") as tar:
        def add(name, contents, mode=0o644):
            item = tarfile.TarInfo(f"{prefix}/{name}")
            item.size = len(contents)
            item.mode = mode
            tar.addfile(item, io.BytesIO(contents))

        for name in sorted(tracked.decode().rstrip("\0").split("\0")):
            p = source / name
            if p.is_symlink():
                raise ValueError(f"Unexpected symbolic link in runtime: {name}")
            add(name, p.read_bytes(), 0o755 if p.stat().st_mode & 0o111 else 0o644)
        dependencies = tomllib.loads((source / "pyproject.toml").read_text())["project"]["dependencies"]
        add("requirements.txt", ("\n".join(dependencies) + "\n").encode())
        add("bin/basalt", b"")
    for name in ["LICENSE", "THIRD_PARTY_LICENSES"]:
        shutil.copyfile(source / name, destination / name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ["source", "binary", "destination"]:
        parser.add_argument(key, type=Path)
    parser.add_argument("version")
    args = parser.parse_args()
    pack(args.source, args.binary, args.destination, args.version)
