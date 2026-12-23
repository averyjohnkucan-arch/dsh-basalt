import importlib.util
from pathlib import Path
import io
import tarfile
import tempfile
import unittest
from unittest.mock import patch
from types import SimpleNamespace

spec = importlib.util.spec_from_file_location("prepare_engine", Path(__file__).resolve().parents[1] / "scripts/prepare-engine.py")
installer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(installer)


class ArchiveSafety(unittest.TestCase):
    def test_rejects_traversal_and_links(self):
        for name, kind in [("../outside", tarfile.REGTYPE), ("bad", tarfile.SYMTYPE), ("/absolute", tarfile.REGTYPE)]:
            with self.subTest(name=name), tempfile.TemporaryDirectory() as root:
                root = Path(root)
                pack = root / "engine.tar.gz"
                with tarfile.open(pack, "w:gz") as tar:
                    entry = tarfile.TarInfo(name)
                    entry.type = kind
                    entry.linkname = "/etc/passwd"
                    tar.addfile(entry)
                with self.assertRaises(ValueError):
                    installer.extract(pack, root / "out")

    def test_safe_archive_extracts(self):
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            pack = root / "engine.tar.gz"
            with tarfile.open(pack, "w:gz") as tar:
                entry = tarfile.TarInfo("engine/file")
                entry.size = 2
                tar.addfile(entry, io.BytesIO(b"ok"))
            installer.extract(pack, root / "out")
            self.assertEqual((root / "out/engine/file").read_bytes(), b"ok")

    def test_checksum_failure_leaves_no_runtime(self):
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            pack = root / "bad.tar.gz"
            pack.write_bytes(b"wrong")
            with patch.object(installer.shutil, "disk_usage", return_value=SimpleNamespace(free=10**12)):
                with self.assertRaisesRegex(ValueError, "SHA-256"):
                    installer.prepare(root / "runtime", pack)
            self.assertFalse((root / "runtime").exists())

    def test_failed_replacement_preserves_existing_runtime(self):
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            runtime = root / "runtime"
            runtime.mkdir()
            (runtime / "sentinel.txt").write_text("keep")
            pack = root / "bad.tar.gz"
            pack.write_bytes(b"wrong")
            with patch.object(installer.shutil, "disk_usage", return_value=SimpleNamespace(free=10**12)):
                with self.assertRaisesRegex(ValueError, "SHA-256"):
                    installer.prepare(runtime, pack)
            self.assertEqual((runtime / "sentinel.txt").read_text(), "keep")
            self.assertEqual(list(root.glob("runtime.stale-*")), [])

    def test_receipt_needs_exact_revision_and_present_binary(self):
        import json
        required = json.loads((Path(__file__).resolve().parents[1] / "engine.json").read_text())["requiredRuntimeFiles"]
        ranking = "data/profiles/qwen4exp-40x256.prof"
        self.assertIn(ranking, required)
        for changed in (ranking, "corrupt-ranking", "sourceRevision", "nativeRevision", "missing-binary", "valid", "empty-server", "serve/config.py", "serve/engine/process.py", "data/flags.toml"):
            with self.subTest(changed=changed), tempfile.TemporaryDirectory() as base:
                base = Path(base)
                root = base / "runtime"
                for relative in (*required, "bin/basalt", ".venv/bin/python", "lib/libcublas.so.13",
                                 "lib/libcudart.so.13", "lib/libcublasLt.so.13"):
                    f = root / relative
                    f.parent.mkdir(parents=True, exist_ok=True)
                    f.write_bytes(b"fixture")
                    f.chmod(0o755)
                manifest = {"requiredRuntimeFiles": required, "version": "0.7.3", "nativeSha256": installer.sha256(root / "bin/basalt"),
                            "nativeRevision": "local", "sourceRevision": "source", "sha256": "fixture"}
                manifest["runtimeFileHashes"] = {ranking: installer.sha256(root / ranking)}
                if changed == "corrupt-ranking":
                    (root / ranking).write_bytes(b"damaged")
                saved = {**manifest, "libraryDirs": ["lib"]}
                if changed.endswith("Revision"):
                    saved.pop(changed)
                if changed in required:
                    (root / changed).unlink()
                if changed == "empty-server":
                    (root / "serve/server.py").write_bytes(b"")
                if changed == "missing-binary":
                    (root / "bin/basalt").unlink()
                (root / "dsh-engine.json").write_text(json.dumps(saved))
                if changed == "valid":
                    installer.prepare_locked(root, base / "absent", "python", None, manifest)
                else:
                    with self.assertRaisesRegex(ValueError, "bundled runtime is missing"):
                        installer.prepare_locked(root, base / "absent", "python", None, manifest)

    def test_download_asset_rejects_non_https_and_bad_sha256(self):
        import hashlib
        with tempfile.TemporaryDirectory() as root:
            dest = Path(root) / "asset.bin"
            with self.assertRaisesRegex(ValueError, "non-HTTPS"):
                installer.download_asset("http://example.com/basalt.gz", dest, "0" * 64, "Engine archive")
            payload = b"hello basalt release"
            good_sha = hashlib.sha256(payload).hexdigest()

            class FakeResp(io.BytesIO):
                def __init__(self, data, url="https://example.com/basalt.gz"):
                    super().__init__(data)
                    self._url = url
                def geturl(self): return self._url
                def __enter__(self): return self
                def __exit__(self, *_): self.close()

            class FakeOpener:
                def __init__(self, data, url="https://example.com/basalt.gz"):
                    self._data = data
                    self._url = url
                def open(self, req, timeout=120):
                    return FakeResp(self._data, self._url)

            with patch.object(installer.urllib.request, "build_opener", return_value=FakeOpener(payload)):
                out = installer.download_asset("https://example.com/basalt.gz", dest, good_sha, "Engine archive")
                self.assertEqual(out.read_bytes(), payload)

            bad_dest = Path(root) / "bad.bin"
            with patch.object(installer.urllib.request, "build_opener", return_value=FakeOpener(payload)):
                with self.assertRaisesRegex(ValueError, "SHA-256 mismatch"):
                    installer.download_asset("https://example.com/basalt.gz", bad_dest, "0" * 64, "Engine archive")
                self.assertFalse(bad_dest.exists())

            redir_dest = Path(root) / "redir.bin"
            with patch.object(installer.urllib.request, "build_opener", return_value=FakeOpener(payload, "http://evil.example/basalt.gz")):
                with self.assertRaisesRegex(ValueError, "non-HTTPS redirect"):
                    installer.download_asset("https://example.com/basalt.gz", redir_dest, good_sha, "Engine archive")
                self.assertFalse(redir_dest.exists())
