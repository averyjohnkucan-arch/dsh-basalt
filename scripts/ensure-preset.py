"""Acquire and verify one registered model before GPU admission."""
import argparse
from contextlib import contextmanager
import fcntl
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

sys.dont_write_bytecode = True
BUNDLE = Path(__file__).resolve().parents[1] / "model-restore"
sys.path.insert(0, str(BUNDLE))
from acquire import copy_exact, location


def identities(paths, entries):
    try:
        result = []
        for key, path in paths.items():
            info = path.stat()
            if info.st_size != entries[key]["size"]:
                return None
            result.append([key, str(path), entries[key]["sha256"], info.st_dev,
                           info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns])
        return result
    except FileNotFoundError:
        return None


def saved_match(stamp, current):
    if not current:
        return False
    try:
        return json.loads(stamp.read_text()) == current
    except (ValueError, FileNotFoundError):
        return False


def check_pack(path, entry):
    # Acquired files have both checksums. A pinned SHA-256 identifies an existing full file.
    with path.open("rb") as stream:
        before = os.fstat(stream.fileno())
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    after = path.stat()
    if (before.st_size != entry["size"] or digest != entry["sha256"] or
            (before.st_dev, before.st_ino, before.st_mtime_ns, before.st_ctime_ns) !=
            (after.st_dev, after.st_ino, after.st_mtime_ns, after.st_ctime_ns)):
        raise ValueError("File changed or failed SHA-256: " + str(path))


@contextmanager
def directory_lock(root):
    descriptor = os.open(root, os.O_DIRECTORY | os.O_RDONLY)
    try:
        fcntl.flock(descriptor, fcntl.LOCK_EX)
        yield
    finally:
        os.close(descriptor)


def acquire(args):
    manifest = json.loads((BUNDLE / "manifest.json").read_text())
    entries = manifest["artifacts"]
    preset = manifest["models"][args.preset]
    root = args.root.resolve()
    pack = args.pack.resolve()
    canonical = location(root, entries[args.preset]["path"])
    paths = {key: location(root, entries[key]["path"]) for key in preset["artifacts"]}
    paths[args.preset] = pack
    # Serialize shared input-file downloads across presets, instances, and the unattended CLI.
    root.mkdir(parents=True, exist_ok=True)
    cache = args.state / "verified-models"
    cache.mkdir(parents=True, exist_ok=True, mode=0o700)
    key = hashlib.sha256(os.fsencode(pack)).hexdigest()
    stamp = cache / (key + ".json")
    if not args.verify and saved_match(stamp, identities(paths, entries)):
        return
    with directory_lock(root):
        before = identities(paths, entries)
        if not args.verify and saved_match(stamp, before):
            return
        source = os.environ.get("DSH_BASALT_MODEL_SOURCE")
        mirror = os.environ.get("DSH_BASALT_MODEL_MIRROR")
        if source and mirror:
            raise ValueError("Choose one exact model source or mirror")
        if not pack.exists():
            if pack != canonical:
                raise ValueError(f"Saved pack is unavailable at its registered location: {pack}")
            options = (["--source", source] if source else ["--mirror", mirror] if mirror else
                       ["--inputs", os.environ.get("DSH_BASALT_INPUT_DIR", str(root / ".source-inputs")), "--fetch"])
            subprocess.run([sys.executable, str(BUNDLE / "ensure.py"), "--model", args.preset,
                            "--root", str(root), *options], check=True)
        else:
            # A relocated pack may have its own filename. Its side files follow the manifest layout.
            for key, path in paths.items():
                entry = entries[key]
                if path.is_file():
                    print("Verifying " + path.name, flush=True)
                    check_pack(path, entry)
                elif entry.get("bundled"):
                    copy_exact(path, entry, source=location(BUNDLE, entry["bundled"]))
                elif source:
                    copy_exact(path, entry, source=location(Path(source), entry["path"]))
                elif mirror:
                    from urllib.parse import quote
                    copy_exact(path, entry, url=mirror.rstrip("/") + "/" + quote(entry["path"], safe="/"))
                else:
                    item = next((i for i in manifest["inputs"].values() if i["sha256"] == entry["sha256"]), None)
                    if item is None:
                        raise ValueError("No pinned source for " + key)
                    copy_exact(path, entry, url=item["url"])
        after = identities(paths, entries)
        if not after or (before and before != after):
            raise ValueError("Model files changed during verification")
        temp = stamp.with_name(stamp.name + "." + str(os.getpid()) + ".tmp")
        try:
            temp.write_text(json.dumps(after))
            temp.replace(stamp)
        finally:
            temp.unlink(missing_ok=True)
        print("Ready: " + args.preset, flush=True)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--preset", required=True)
    for flag in ("--root", "--state", "--pack"):
        p.add_argument(flag, required=True, type=Path)
    p.add_argument("--verify", action="store_true", help="Read all model bytes again")
    try:
        acquire(p.parse_args())
    except (KeyError, OSError, subprocess.CalledProcessError, ValueError) as error:
        sys.exit(str(error))
