"""Install the pinned release and its isolated Python environment without starting CUDA."""
import argparse
import fcntl
import gzip
import hashlib
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.request


def extract(archive, root):
    with tarfile.open(archive) as tar:
        for member in tar.getmembers():
            target = (root / member.name).resolve()
            if not target.is_relative_to(root.resolve()) or not (member.isfile() or member.isdir()):
                raise ValueError("Unsafe engine archive member")
        tar.extractall(root, filter="data")


def download(url, target):
    for attempt in range(3):
        try:
            request = urllib.request.Request(url, headers={"User-Agent": "dsh-basalt/0.3"})
            with urllib.request.urlopen(request, timeout=120) as response, target.open("wb") as out:
                shutil.copyfileobj(response, out)
            return
        except (OSError, urllib.error.URLError) as error:
            if attempt == 2 or (isinstance(error, urllib.error.HTTPError) and error.code not in (408, 429, 500, 502, 503, 504)):
                raise
            time.sleep(2 ** attempt)


def sha256(path):
    with path.open("rb") as data:
        return hashlib.file_digest(data, "sha256").hexdigest()


def prepare(destination, archive=None, python=sys.executable, native=None):
    if sys.version_info < (3, 12):
        raise ValueError("Managed engine preparation requires Python 3.12 or newer")
    manifest = json.loads(Path(__file__).resolve().parents[1].joinpath("engine.json").read_text())
    if sys.platform != "linux" or os.uname().machine != "x86_64":
        raise ValueError("This plugin's managed engine targets Linux x64")
    destination = Path(destination).resolve()
    destination.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    lock_path = destination.with_name("." + destination.name + ".setup.lock")
    with lock_path.open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        return prepare_locked(destination, archive, python, native, manifest)


def prepare_locked(destination, archive, python, native, manifest):
    marker = destination / ".dsh-installing"
    receipt = destination / "dsh-engine.json"
    if destination.exists():
        if receipt.is_file():
            saved = json.loads(receipt.read_text())
            libs = saved.get("libraryDirs", [])
            if (saved.get("nativeSha256") == manifest["nativeSha256"] and
                    saved.get("version") == manifest["version"] and
                    (destination / ".venv/bin/python").is_file() and
                    sha256(destination / "bin/basalt") == manifest["nativeSha256"] and
                    all(any((destination / d / lib).is_file() for d in libs)
                        for lib in ("libcudart.so.13", "libcublas.so.13", "libcublasLt.so.13"))):
                print("Runtime already prepared at " + str(destination), flush=True)
                return
        if marker.is_file() and marker.read_text() == manifest["nativeSha256"]:
            shutil.rmtree(destination)
        else:
            # A stale build is replaced, not fatal: keep it beside the new one for rollback.
            stale = destination.with_name(destination.name + ".stale-" + time.strftime("%Y%m%dT%H%M%S"))
            destination.rename(stale)
    if shutil.disk_usage(destination.parent).free < 1536 * 1024 * 1024:
        raise ValueError("Engine preparation needs at least 1.5 GiB of free disk space")
    with tempfile.TemporaryDirectory(prefix=".basalt-setup-", dir=destination.parent) as temp:
        temp = Path(temp)
        pack = Path(archive).resolve() if archive else temp / "engine.tar.gz"
        if not archive:
            print("Downloading Basalt " + manifest["version"], flush=True)
            download(manifest["url"], pack)
        if sha256(pack) != manifest["sha256"]:
            raise ValueError("Engine archive SHA-256 mismatch")
        extracted = temp / "unpack"
        extracted.mkdir()
        extract(pack, extracted)
        source = extracted / ("basalt-v" + manifest["version"] + "-linux-x64")
        if not source.joinpath("bin/basalt").is_file():
            raise ValueError("Engine archive has no Basalt executable")
        native = Path(native).resolve() if native else Path(__file__).resolve().parents[1] / "native/basalt.gz"
        if not native.is_file():
            native = temp / manifest["nativeAsset"]
            print("Downloading the DSH native engine", flush=True)
            download(manifest["nativeUrl"], native)
        if sha256(native) != manifest["nativeArchiveSha256"]:
            raise ValueError("DSH engine archive SHA-256 mismatch")
        executable = source / "bin/basalt"
        with gzip.open(native, "rb") as binary, executable.open("wb") as out:
            shutil.copyfileobj(binary, out)
        with executable.open("rb") as binary:
            if hashlib.file_digest(binary, "sha256").hexdigest() != manifest["nativeSha256"]:
                raise ValueError("DSH engine SHA-256 mismatch")
        executable.chmod(0o755)
        # A venv contains absolute paths: create it only at its final location.
        (source / marker.name).write_text(manifest["nativeSha256"])
        source.rename(destination)
    try:
        subprocess.run([python, "-m", "venv", str(destination / ".venv")], check=True)
        subprocess.run([str(destination / ".venv/bin/python"), "-m", "pip", "install", "--no-cache-dir", "--only-binary=:all:", "-r", str(destination / "requirements.txt"), "nvidia-cuda-runtime==13.0.96", "nvidia-cublas==13.0.2.14"], check=True)
        subprocess.run([str(destination / ".venv/bin/python"), "-m", "pip", "check"], check=True)
        libraries = sorted({str(p.parent.relative_to(destination)) for p in destination.glob(".venv/lib/python*/site-packages/nvidia/**/libc*.so.13")})
        if not libraries:
            raise ValueError("CUDA 13 runtime libraries were not installed")
        staged = destination / ".dsh-engine.tmp"
        staged.write_text(json.dumps({**manifest, "libraryDirs": libraries}, indent=2) + "\n")
        staged.replace(receipt)
        marker.unlink()
    except BaseException:
        shutil.rmtree(destination)
        raise
    print("Prepared " + str(destination) + "; no model or CUDA was started", flush=True)


if __name__ == "__main__":
    def cancelled(_signum, _frame):
        raise KeyboardInterrupt("Engine preparation cancelled")
    signal.signal(signal.SIGTERM, cancelled)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination")
    parser.add_argument("--archive")
    parser.add_argument("--python", default=sys.executable)
    parser.add_argument("--native", help="Local compressed DSH native release asset")
    args = parser.parse_args()
    prepare(args.destination, args.archive, args.python, args.native)
