"""Install the Blackwell engine and its Python frontend from the verified plugin archive."""
import fcntl
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import zipfile


def prepare_engine(state, archives, release, wheels, download, digest, atomic_json):
    parent = state / 'engines'
    parent.mkdir(parents=True, exist_ok=True)
    target = parent / release['tag']
    asset = release['archive']
    with (parent / (release['tag'] + '.lock')).open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        receipt = target / 'runtime.json'
        if receipt.exists():
            previous = json.loads(receipt.read_text())
            if (previous.get('archiveSha256') == asset['sha256'] and
                (target / previous['binary']).is_file() and (target / previous['python']).is_file()):
                return
        with tempfile.TemporaryDirectory(dir=parent, prefix='basalt-install-') as temp_name:
            stage = Path(temp_name)
            tree = stage / 'runtime'
            tree.mkdir()
            packaged = Path(__file__).resolve().parents[1] / 'engine' / asset['name']
            cached = archives / asset['name'] if archives else stage / asset['name']
            archive = packaged if packaged.is_file() else cached
            if not archive.is_file() and asset.get('url'):
                download(archive, asset['url'], asset)
            if not archive.is_file():
                gh = shutil.which('gh')
                if not gh:
                    raise ValueError('Install the release plugin .tgz, or place ' + asset['name'] +
                                     ' in --archive-dir or the plugin engine directory.')
                subprocess.run([gh, 'release', 'download', release.get('releaseTag', 'v0.1.0'), '--repo',
                                release.get('releaseRepository', 'averyjohnkucan-arch/dsh-qwen4'),
                                '--pattern', asset['name'], '--dir', str(archive.parent)], check=True)
            if archive.stat().st_size != asset['bytes'] or digest(archive) != asset['sha256']:
                raise ValueError('The Blackwell engine archive differs from the pinned SHA-256')
            with tarfile.open(archive, 'r:gz') as bundle:
                bundle.extractall(tree, filter='data')
            # Basalt and the Unsloth server use the same pinned NVIDIA CUDA 13 libraries.
            for wheel in wheels:
                cache = (archives or stage) / wheel['name']
                download(cache, wheel['url'], wheel)
                with zipfile.ZipFile(cache) as bundle:
                    bundle.extractall(tree)
            libraries = sorted({str(p.parent.relative_to(tree)) for p in tree.rglob('*.so*')})
            choices = dict.fromkeys(filter(None, [shutil.which('python3.12'), sys.executable, shutil.which('python3.11')]))
            python = next((p for p in choices if subprocess.run(
                [p, '-c', 'import ensurepip,venv'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0), None)
            if not python:
                raise ValueError('Basalt needs a Python installation with venv and ensurepip.')
            subprocess.run([python, '-m', 'venv', str(tree / 'venv')], check=True)
            vpython = tree / 'venv/bin/python'
            subprocess.run([str(vpython), '-m', 'pip', 'install', '--disable-pip-version-check',
                            '-r', str(tree / 'requirements.txt')], check=True)
            env = dict(os.environ, PYTHONPATH=str(tree),
                       LD_LIBRARY_PATH=os.pathsep.join([*(str(tree / lib) for lib in libraries),
                                                       os.environ.get('LD_LIBRARY_PATH', '')]))
            subprocess.run([str(tree / 'bin/basalt'), '--list-flags'], env=env, check=True, stdout=subprocess.DEVNULL)
            subprocess.run([str(vpython), '-c', 'import serve.server'], env=env, check=True)
            atomic_json(tree / 'runtime.json', {
                'tag': release['tag'], 'archiveSha256': asset['sha256'], 'binary': 'bin/basalt',
                'python': 'venv/bin/python', 'libraries': libraries, 'source': release['revision'],
            })
            # Previous installs are retained until the replacement passes its checks.
            previous = stage / 'previous'
            if target.exists():
                os.replace(target, previous)
            try:
                os.replace(tree, target)
            except OSError:
                if previous.exists():
                    os.replace(previous, target)
                raise


def prepare_assets(folder, include_weights, recheck, published, download, signature, read_json, atomic_json):
    folder.mkdir(parents=True, exist_ok=True)
    files = [published] if include_weights else []
    receipt = folder / '.dsh-qwen4-verified.json'
    for asset in files:
        name = asset['path']
        path = folder / name
        with (folder / ('.dsh-' + name + '.lock')).open('a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            prior = read_json(receipt).get(name, {})
            if recheck or not (path.is_file() and prior.get('sha256') == asset['sha256'] and prior.get('stat') == signature(path)):
                url = f"https://huggingface.co/{published['repository']}/resolve/{published['revision']}/{name}"
                download(path, url, asset)
            with (folder / '.receipt.lock').open('a') as merge:
                fcntl.flock(merge, fcntl.LOCK_EX)
                entries = read_json(receipt)
                entries[name] = {'sha256': asset['sha256'], 'stat': signature(path)}
                atomic_json(receipt, entries)
