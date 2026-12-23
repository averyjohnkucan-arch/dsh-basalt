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
import urllib.request


class _HttpsOnlyRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not isinstance(newurl, str) or not newurl.startswith("https://"):
            raise ValueError("Refusing non-HTTPS redirect for engine asset")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def download_asset(url, destination, expected_sha256, label):
    if not isinstance(url, str) or not url.startswith("https://"):
        raise ValueError(f"Refusing non-HTTPS URL for {label}")
    print(f"Downloading {label} from {url}...", flush=True)
    req = urllib.request.Request(url, headers={"User-Agent": "dsh-basalt-installer/0.6"})
    opener = urllib.request.build_opener(_HttpsOnlyRedirectHandler)
    digest = hashlib.sha256()
    try:
        with opener.open(req, timeout=120) as response, destination.open("wb") as out:
            if not str(response.geturl()).startswith("https://"):
                raise ValueError(f"Refusing non-HTTPS redirect for {label}")
            while True:
                chunk = response.read(1024 * 1024)
                if not chunk:
                    break
                digest.update(chunk)
                out.write(chunk)
    except BaseException:
        destination.unlink(missing_ok=True)
        raise
    if digest.hexdigest() != expected_sha256:
        destination.unlink(missing_ok=True)
        raise ValueError(f"{label} SHA-256 mismatch")
    return destination


def extract(archive, root):
    with tarfile.open(archive) as tar:
        for member in tar.getmembers():
            target = (root / member.name).resolve()
            if not target.is_relative_to(root.resolve()) or not (member.isfile() or member.isdir()):
                raise ValueError("Unsafe engine archive member")
        tar.extractall(root, filter="data")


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


def usable(path, mode=os.R_OK):
    return path.is_file() and path.stat().st_size > 0 and os.access(path, mode)


def prepare_locked(destination, archive, python, native, manifest):
    marker = destination / ".dsh-installing"
    receipt = destination / "dsh-engine.json"
    if destination.exists():
        if receipt.is_file():
            try:
                saved = json.loads(receipt.read_text())
            except (ValueError, UnicodeError):
                saved = {}
            if not isinstance(saved, dict):
                saved = {}
            libs = saved.get("libraryDirs", [])
            if (saved.get("nativeSha256") == manifest["nativeSha256"] and
                    saved.get("version") == manifest["version"] and
                    saved.get("sourceRevision") == manifest["sourceRevision"] and
                    saved.get("nativeRevision") == manifest["nativeRevision"] and
                    saved.get("sha256") == manifest["sha256"] and
                    usable(destination / ".venv/bin/python", os.X_OK) and
                    usable(destination / "bin/basalt", os.X_OK) and
                    all(usable(destination / path) for path in manifest["requiredRuntimeFiles"]) and
                    all(sha256(destination / path) == expected for path, expected in manifest["runtimeFileHashes"].items()) and
                    sha256(destination / "bin/basalt") == manifest["nativeSha256"] and
                    isinstance(libs, list) and libs and
                    all(isinstance(d, str) and ".." not in d and not d.startswith("/") and
                        (destination / d).is_dir() for d in libs) and
                    all(any(usable(destination / d / lib) for d in libs)
                        for lib in ("libcudart.so.13", "libcublas.so.13", "libcublasLt.so.13"))):
                print("Runtime already prepared at " + str(destination), flush=True)
                return
    if shutil.disk_usage(destination.parent).free < 1536 * 1024 * 1024:
        raise ValueError("Engine preparation needs at least 1.5 GiB of free disk space")
    stale = None
    with tempfile.TemporaryDirectory(prefix=".basalt-setup-", dir=destination.parent) as temp:
        temp = Path(temp)
        bundled = Path(__file__).resolve().parents[1] / "native"
        if archive:
            pack = Path(archive).resolve()
            if not pack.is_file():
                raise ValueError("The bundled runtime is missing. Install the complete DSH Basalt package.")
            if sha256(pack) != manifest["sha256"]:
                raise ValueError("Engine archive SHA-256 mismatch")
        elif (bundled / "runtime.tar.gz").is_file():
            pack = bundled / "runtime.tar.gz"
            if sha256(pack) != manifest["sha256"]:
                raise ValueError("Engine archive SHA-256 mismatch")
        elif manifest.get("runtimeUrl"):
            pack = download_asset(manifest["runtimeUrl"], temp / "runtime.tar.gz", manifest["sha256"], "Engine archive")
        else:
            raise ValueError("The bundled runtime is missing. Install the complete DSH Basalt package.")
        extracted = temp / "unpack"
        extracted.mkdir()
        extract(pack, extracted)
        source = extracted / ("basalt-v" + manifest["version"] + "-linux-x64")
        if not source.joinpath("bin/basalt").is_file():
            raise ValueError("Engine archive has no Basalt executable")
        for relative in manifest["requiredRuntimeFiles"]:
            if not usable(source / relative):
                raise ValueError(f"Engine archive lacks {relative}")
        for path, expected in manifest["runtimeFileHashes"].items():
            if sha256(source / path) != expected:
                raise ValueError(f"Engine archive has an incorrect checksum for {path}")
        if native:
            native = Path(native).resolve()
            if not native.is_file():
                raise ValueError("The bundled native engine is missing. Install the complete DSH Basalt package.")
            if sha256(native) != manifest["nativeArchiveSha256"]:
                raise ValueError("DSH engine archive SHA-256 mismatch")
        elif (bundled / "basalt.gz").is_file():
            native = bundled / "basalt.gz"
            if sha256(native) != manifest["nativeArchiveSha256"]:
                raise ValueError("DSH engine archive SHA-256 mismatch")
        elif manifest.get("nativeUrl"):
            native = download_asset(manifest["nativeUrl"], temp / "basalt.gz", manifest["nativeArchiveSha256"], "DSH engine archive")
        else:
            raise ValueError("The bundled native engine is missing. Install the complete DSH Basalt package.")
        executable = source / "bin/basalt"
        with gzip.open(native, "rb") as binary, executable.open("wb") as out:
            shutil.copyfileobj(binary, out)
        with executable.open("rb") as binary:
            if hashlib.file_digest(binary, "sha256").hexdigest() != manifest["nativeSha256"]:
                raise ValueError("DSH engine SHA-256 mismatch")
        executable.chmod(0o755)
        # Only displace an existing directory after all archives and checksums are verified.
        if destination.exists():
            if marker.is_file() and marker.read_text() == manifest["nativeSha256"]:
                shutil.rmtree(destination)
            else:
                stale = destination.with_name(destination.name + ".stale-" + time.strftime("%Y%m%dT%H%M%S"))
                destination.rename(stale)
        # A venv contains absolute paths: create it only at its final location.
        (source / marker.name).write_text(manifest["nativeSha256"])
        try:
            source.rename(destination)
        except BaseException:
            if stale is not None and stale.exists() and not destination.exists():
                stale.rename(destination)
            raise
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
        if destination.exists():
            shutil.rmtree(destination)
        if stale is not None and stale.exists():
            stale.rename(destination)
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
