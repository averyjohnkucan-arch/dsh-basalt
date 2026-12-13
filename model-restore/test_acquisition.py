import base64
import fcntl
import gzip
import hashlib
import json
import multiprocessing
import os
from functools import partial
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import acquire
import rebuild
from acquire import copy_exact, location, open_remote, verify
from rebuild import conversion_args, materialize
from model_file import ENTRY, HEADER, ModelFile, ModelWriter


class DeepSeekVision(unittest.TestCase):
    def test_vision_uses_dedicated_pack_and_shared_engram(self):
        m = json.loads((acquire.BASE / "manifest.json").read_text())
        key = "deepseek-gsq-rco-iq2xxs-vision"
        self.assertNotIn(key, dict(acquire.assets(m, None)))
        self.assertEqual(set(dict(acquire.assets(m, [key]))), {key, "engram", "deepseek-ranking"})
        recipe = m["models"][key]["conversion"]
        self.assertNotIn("--no-vision", recipe["flags"])
        name = recipe["flags"][recipe["flags"].index("--mmproj") + 1]
        self.assertIn(name, recipe["inputs"])
        layout = (acquire.BASE / recipe["layout"]).read_bytes()
        self.assertEqual(hashlib.sha256(layout).hexdigest(), recipe["layoutSha256"])
        model = json.loads(gzip.decompress(layout))
        self.assertEqual(model["size"], m["artifacts"][key]["size"])
        sections = {s["name"]: s for s in model["sections"]}
        self.assertTrue(sections["engram"]["zero"])
        self.assertEqual(sections["vision/mmproj"]["sha256"], m["inputs"][name]["sha256"])


class Recovery(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root=Path(temp.name)

    def asset(self, data):
        return {'size':len(data),'sha256':hashlib.sha256(data).hexdigest(),
                'md5':hashlib.md5(data,usedforsecurity=False).hexdigest()}

    def rebuild_fixture(self):
        candidate = self.root/'source.basalt'
        writer = ModelWriter(str(candidate))
        writer.add_bytes('dense', b'0123456789abcdef' * 16384)
        writer.close()
        expected = candidate.read_bytes()
        start, size, digest = ModelFile(str(candidate)).sections['dense']
        header = expected[:HEADER.size + ENTRY.size]
        layout = {'size': len(expected),
                  'pieces': [{'offset': 0, 'data': base64.b64encode(header).decode()}],
                  'sections': [{'name': 'dense', 'offset': start, 'size': size, 'sha256': digest.hex()}]}
        return candidate, layout, self.root/'pack.basalt', self.asset(expected)

    def test_resume_keeps_zero_blocks_sparse_and_checks_prefix(self):
        with patch.object(acquire,'BLOCK',4096):
            data=b'x'*4096+bytes(4096*10)+b'y'*4096
            disk=self.root/'source'
            disk.write_bytes(data)
            final=self.root/'final'
            partial=self.root/'final.partial'
            partial.write_bytes(data[:4096])
            copy_exact(final,self.asset(data),source=disk)
            self.assertEqual(data,final.read_bytes())
            self.assertFalse(partial.exists())
            bad=self.root/'bad'
            bad.with_suffix('.partial').write_bytes(b'z'*4096)
            with self.assertRaisesRegex(ValueError,'SHA-256 mismatch'):
                copy_exact(bad,self.asset(data),source=disk)
            self.assertFalse(bad.exists())

    def test_existing_destination_is_not_overwritten(self):
        file=self.root/'existing'
        file.write_bytes(b'b')
        with self.assertRaisesRegex(ValueError,'SHA-256 mismatch'):
            copy_exact(file,self.asset(b'a'),source=self.root/'unused')
        self.assertEqual(file.read_bytes(),b'b')

    def test_remote_requires_exact_resumed_range(self):
        response=Mock(status=206,headers={'Content-Range':'bytes 2-9/10'})
        with patch.object(acquire.urllib.request,'urlopen',return_value=response) as urlopen:
            self.assertIs(response,open_remote('https://example.com/file',2,10))
            self.assertEqual(urlopen.call_args.args[0].get_header('Range'),'bytes=2-')
            response.status=200
            with self.assertRaisesRegex(ValueError,'byte range'):
                open_remote('https://example.com/file',2,10)

    def test_layout_recovery_preserves_literal_bytes_and_zeroed_section(self):
        candidate=self.root/'candidate.basalt'
        raw=ModelWriter(str(candidate))
        raw.add_bytes('dense',b'original')
        raw.add_bytes('engram',b'nonzero')
        raw.add_bytes('meta',b'{}')
        raw.close()
        original=ModelFile(str(candidate))
        expected=bytearray(candidate.read_bytes())
        offset,size,_=original.sections['engram']
        expected[offset:offset+size]=bytes(size)
        pieces=[]; sections=[]
        offset=0
        for name,(at,n,h) in original.sections.items():
            gap=expected[offset:at]
            if any(gap):
                pieces.append({'offset':offset,'data':base64.b64encode(gap).decode()})
            sections.append({'name':name,'offset':at,'size':n,'sha256':h.hex(),'zero':name=='engram'})
            offset=at+n
        final=self.root/'exact'
        materialize(candidate,{'size':len(expected),'sections':sections,'pieces':pieces},final,self.asset(expected))
        self.assertEqual(final.read_bytes(),expected)

    def test_sigkill_mid_section_reuses_candidate_on_retry(self):
        candidate, layout, output, asset = self.rebuild_fixture()
        context = multiprocessing.get_context('fork')
        paused = context.Event()
        sha256 = hashlib.sha256

        class PauseAfterWrite:
            def __init__(self):
                self.hash = sha256()

            def update(self, data):
                self.hash.update(data)
                paused.set()
                signal.pause()

        def interrupted():
            # Make the first chunk exceed the Python write buffer on every
            # supported Python version so SIGKILL really leaves bytes on disk.
            with (patch.object(rebuild, 'BLOCK', 32768),
                  patch.object(rebuild.os, 'fdopen', partial(os.fdopen, buffering=8192)),
                  patch.object(rebuild.hashlib, 'sha256', PauseAfterWrite)):
                materialize(candidate, layout, output, asset)

        process = context.Process(target=interrupted)
        process.start()
        try:
            self.assertTrue(paused.wait(10), 'copy did not reach the first payload chunk')
        finally:
            process.kill()
            process.join(10)
        self.assertEqual(process.exitcode, -signal.SIGKILL)
        stage = output.with_name(output.name + '.rebuild')
        self.assertGreater(stage.stat().st_size, layout['sections'][0]['offset'])
        self.assertLess(stage.stat().st_size, asset['size'])
        self.assertFalse(output.exists())
        materialize(candidate, layout, output, asset)
        self.assertEqual(candidate.read_bytes(), output.read_bytes())
        self.assertFalse(stage.exists())

    def test_same_size_stale_rebuild_clears_gaps(self):
        candidate, layout, output, asset = self.rebuild_fixture()
        stage = output.with_name(output.name + '.rebuild')
        torn = bytearray(candidate.read_bytes())
        torn[100000] = 255  # An old-layout stage with full length and a dirty gap.
        stage.write_bytes(torn)
        materialize(candidate, layout, output, asset)
        verify(output, asset)
        self.assertFalse(stage.exists())

    def test_verified_stage_publishes_even_if_conversion_inputs_are_gone(self):
        candidate, layout, output, asset = self.rebuild_fixture()
        stage = output.with_name(output.name + '.rebuild')
        candidate.rename(stage)
        generate = Mock(side_effect=AssertionError('unexpected source conversion'))
        materialize(candidate, layout, output, asset, prepare_candidate=generate)
        verify(output, asset)
        self.assertFalse(stage.exists())
        generate.assert_not_called()

    def test_interrupted_publish_only_removes_verified_extra_link(self):
        candidate, layout, output, asset = self.rebuild_fixture()
        stage = output.with_name(output.name + '.rebuild')
        shutil.copyfile(candidate, stage)
        os.link(stage, output)
        with self.assertRaisesRegex(ValueError, 'SHA-256 mismatch'):
            materialize(candidate, layout, output, dict(asset, sha256='0' * 64))
        self.assertTrue(stage.samefile(output))
        materialize(candidate, layout, output, asset)
        self.assertFalse(stage.exists())
        self.assertEqual(output.stat().st_nlink, 1)
        verify(output, asset)

    def test_foreign_links_and_special_files_are_preserved(self):
        candidate, layout, output, asset = self.rebuild_fixture()
        stage = output.with_name(output.name + '.rebuild')
        victim = self.root/'other-file'
        victim.write_bytes(b'original')
        for kind in ('symlink', 'hardlink', 'fifo', 'directory'):
            with self.subTest(kind=kind):
                if kind == 'symlink':
                    stage.symlink_to(victim)
                elif kind == 'hardlink':
                    os.link(victim, stage)
                elif kind == 'fifo':
                    os.mkfifo(stage)
                else:
                    stage.mkdir()
                with self.assertRaises((OSError, ValueError)):
                    materialize(candidate, layout, output, asset)
                self.assertTrue(stage.exists())
                self.assertEqual(victim.read_bytes(), b'original')
                self.assertFalse(output.exists())
                if kind == 'directory':
                    stage.rmdir()
                else:
                    stage.unlink()

    def test_corrupt_managed_candidate_is_reconverted_once(self):
        source, layout, output, asset = self.rebuild_fixture()
        candidate = output.with_name(output.name + '.candidate')
        corrupted = bytearray(source.read_bytes())
        corrupted[-1] ^= 1
        candidate.write_bytes(corrupted)
        with self.assertRaisesRegex(ValueError, 'Section payload differs'):
            materialize(candidate, layout, output, asset)  # Explicit candidate is caller-owned.
        self.assertEqual(candidate.read_bytes(), corrupted)
        generate = Mock(side_effect=lambda fd: shutil.copyfile(source, candidate))
        materialize(candidate, layout, output, asset, prepare_candidate=generate)
        generate.assert_called_once()
        self.assertFalse(candidate.exists())
        verify(output, asset)

    def test_first_chat_entry_recovers_after_converter_parent_is_killed(self):
        # Exercise the delivered commands with the real layout assembler and
        # a small stand-in for the multi-hour source conversion.
        source, layout, _, asset = self.rebuild_fixture()
        bundle = self.root/'bundle'
        converter = bundle/'converter/tools/convert'
        converter.mkdir(parents=True)
        for name in ('acquire.py', 'rebuild.py', 'ensure.py'):
            shutil.copyfile(acquire.BASE/name, bundle/name)
        shutil.copyfile(acquire.BASE/'converter/tools/model_file.py', converter.parent/'model_file.py')
        layout_bytes = gzip.compress(json.dumps(layout).encode())
        (bundle/'fixture.json.gz').write_bytes(layout_bytes)
        manifest = {
            'version': 1, 'artifacts': {'small': {**asset, 'path': 'pack.basalt'}},
            'inputs': {'source': {**asset, 'path': source.name}},
            'models': {'small': {'artifacts': ['small'], 'runtime': {}, 'profile': 'small.json',
                       'conversion': {'inputs': ['source'], 'flags': ['--gguf', source.name],
                                      'layout': 'fixture.json.gz',
                                      'layoutSha256': hashlib.sha256(layout_bytes).hexdigest()}}}}
        (bundle/'manifest.json').write_text(json.dumps(manifest))
        (converter/'convert.py').write_text(
            "import os, shutil, sys, time\nfrom pathlib import Path\n"
            "source = Path(sys.argv[sys.argv.index('--gguf') + 1])\n"
            "output = Path(sys.argv[sys.argv.index('--out') + 1])\n"
            "partial = output.with_name(output.name + '.partial')\n"
            "shutil.copyfile(source, partial)\n"
            "with (source.parent/'called').open('a') as f: print(os.getpid(), file=f)\n"
            "deadline = time.monotonic() + 20\n"
            "while not (source.parent/'release').exists():\n"
            "    if time.monotonic() >= deadline: raise SystemExit(2)\n"
            "    time.sleep(0.01)\n"
            "partial.replace(output)\n")
        models = self.root/'models'
        output = models/'pack.basalt'
        stage = models/'pack.basalt.rebuild'
        called = self.root/'called'
        args = ['--root', str(models), '--inputs', str(self.root)]
        proc = subprocess.Popen([sys.executable, str(bundle/'rebuild.py'), 'small', *args],
                                start_new_session=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            deadline = time.monotonic() + 10
            while not called.exists() and proc.poll() is None and time.monotonic() < deadline:
                time.sleep(0.01)
            self.assertTrue(called.exists())
            proc.kill()
            self.assertEqual(proc.wait(timeout=5), -signal.SIGKILL)
            with stage.open('r+b') as handle, self.assertRaises(BlockingIOError):
                fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            source.unlink()
            (self.root/'release').touch()
            entry = [sys.executable, str(bundle/'ensure.py'), '--model', 'small', *args, '--fetch']
            result = subprocess.run(entry, capture_output=True, text=True, timeout=12)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn('verified-model', result.stdout)
            self.assertEqual(len(called.read_text().splitlines()), 1)
            self.assertEqual(list(models.iterdir()), [output])
            verify(output, asset)
            # A completed hard link can also survive a kill before cleanup.
            os.link(output, stage)
            subprocess.run(entry, capture_output=True, check=True, timeout=12)
            self.assertFalse(stage.exists())
        finally:
            (self.root/'release').touch()
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            proc.wait(timeout=5)

    def test_confinement_and_absolute_command_arguments(self):
        for value in ('../outside','/outside','nested/../../outside'):
            with self.assertRaises(ValueError):
                location(self.root,value)
        result=conversion_args(['--gguf','deepseek/shard1','--gguf','deepseek/shard2','--name','profile'],self.root)
        self.assertEqual(result,['--gguf',str(self.root/'deepseek/shard1'),'--gguf',str(self.root/'deepseek/shard2'),'--name','profile'])


if __name__=='__main__':
    unittest.main()
