import importlib.util
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch


class ManagedDraft(unittest.TestCase):
    def test_only_weights_are_required_with_the_bundled_tensor_index(self):
        scripts = Path(__file__).resolve().parents[1] / "qwen4/scripts"
        spec = importlib.util.spec_from_file_location("qwen_setup", scripts / "setup.py")
        setup = importlib.util.module_from_spec(spec)
        with patch.object(sys, "path", [str(scripts), *sys.path]):
            spec.loader.exec_module(setup)
        with tempfile.TemporaryDirectory() as root:
            calls = []

            def acquire(path, url, item):
                calls.append(item["path"])
                path.write_bytes(b"draft")

            with patch.object(setup, "download", side_effect=acquire):
                setup.prepare_dflash(Path(root), "basalt", False, managed=True)
                setup.prepare_dflash(Path(root), "basalt", False, managed=True)
                self.assertEqual(calls, ["DFlash2/model.safetensors"])
                setup.prepare_dflash(Path(root), "basalt", False)
                self.assertEqual(calls[-1], "DFlash2/config.json")
