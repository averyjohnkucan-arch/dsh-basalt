#!/usr/bin/env python3
"""Acquire one pinned CUDA runtime and the exact Qwen4 GGUF assets."""
import basalt_setup
import argparse
import concurrent.futures
import fcntl
import gzip
import hashlib
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import tarfile
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
MANIFEST = json.loads((ROOT / 'assets.json').read_text())


def announce(message):
    print(message, flush=True)


def atomic_json(path, data):
    with tempfile.NamedTemporaryFile('w', dir=path.parent, delete=False) as tmp:
        json.dump(data, tmp)
        tmp.write('\n')
    os.replace(tmp.name, path)


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def signature(path):
    st = path.stat()
    return [st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns]


def download(path, url, asset):
    """curl resumes interrupted transfers. Validate before promoting to the final name."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with (path.parent / ('.' + path.name + '.lock')).open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if path.is_file():
            announce('Checking ' + path.name)
            if path.stat().st_size != asset['bytes'] or digest(path) != asset['sha256']:
                raise ValueError(f'Existing file differs from its pinned SHA-256: {path}. Move it aside before retrying.')
            return
        partial = path.with_name('.' + path.name + '.dsh-part')
        announce('Downloading ' + path.name)
        if not partial.exists() or partial.stat().st_size < asset['bytes']:
            subprocess.run(['curl', '--fail', '--location', '--silent', '--show-error', '--retry', '5',
                            '--connect-timeout', '20', '--speed-limit', '1024', '--speed-time', '120',
                            '--continue-at', '-', '--output', str(partial), url], check=True)
        if partial.stat().st_size != asset['bytes'] or digest(partial) != asset['sha256']:
            partial.unlink()
            raise ValueError('Downloaded bytes failed SHA-256. Retry setup for ' + path.name)
        os.replace(partial, path)
        announce('Verified ' + path.name)


def read_json(path):
    try:
        return json.loads(path.read_text())
    except (OSError, ValueError):
        return {}


def prepare_model(folder, vision, draft, recheck):
    folder.mkdir(parents=True, exist_ok=True)
    with (folder / '.dsh-qwen4.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        receipt = folder / '.dsh-qwen4-verified.json'
        verified = read_json(receipt)
        files = [f for f in MANIFEST['files'] if f['kind'] == 'weight'
                 or (vision and f['kind'] == 'vision') or (draft and f['kind'] == 'draft')]
        def acquire(asset):
            name = asset['path']
            path = folder / name
            previous = verified.get(name, {})
            if recheck or not (path.is_file() and previous.get('sha256') == asset['sha256']
                               and previous.get('stat') == signature(path)):
                url = f"https://huggingface.co/{MANIFEST['repository']}/resolve/{MANIFEST['revision']}/{name}"
                download(path, url, asset)
            return name, {'sha256': asset['sha256'], 'stat': signature(path)}
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
            verified.update(pool.map(acquire, files))
        atomic_json(receipt, verified)


def prepare_projection(state):
    folder = state / 'adapters'
    folder.mkdir(parents=True, exist_ok=True)
    name = 'qwen4-refusal-rank2.gguf'
    target = folder / name
    spec = MANIFEST['projection']
    receipt = folder / 'projection.json'
    archive = ROOT / 'assets' / (name + '.gz')
    with (folder / 'projection.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        stored = read_json(receipt)
        if (target.is_file() and stored.get('sha256') == spec['sha256']
                and stored.get('stat') == signature(target)):
            return
        if digest(archive) != spec['packedSha256']:
            raise ValueError('Bundled Qwen4 projection archive checksum mismatch')
        with tempfile.TemporaryDirectory(dir=folder) as stage:
            temp = Path(stage) / name
            with gzip.open(archive, 'rb') as source, temp.open('wb') as dest:
                shutil.copyfileobj(source, dest)
            if temp.stat().st_size != spec['bytes'] or digest(temp) != spec['sha256']:
                raise ValueError('Bundled Qwen4 projection checksum mismatch')
            os.replace(temp, target)
            atomic_json(receipt, {'sha256': spec['sha256'], 'stat': signature(target)})


def prepare_dflash(folder, engine, recheck, *, managed=False):
    key = 'basalt' if engine == 'basalt' else 'llama'
    entries = MANIFEST['dflash2'][key]['files']
    if managed and key == 'basalt':
        # The shared engine reads the bundled tensor index and never opens the publisher's config.json.
        entries = [entry for entry in entries if entry['path'].endswith('.safetensors')]
        if len(entries) != 1:
            raise ValueError('Expected one external DFlash2 weights file')
    home = folder / 'DFlash2'
    home.mkdir(parents=True, exist_ok=True)
    receipt = home / '.dsh-verified.json'
    with (home / '.dsh-verify.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        checks = read_json(receipt)
        for item in entries:
            path = folder / item['path']
            previous = checks.get(item['path'], {})
            if recheck or not (path.is_file() and previous.get('stat') == signature(path)
                               and previous.get('sha256') == item['sha256']):
                download(path, item['url'], item)
                checks[item['path']] = {'sha256': item['sha256'], 'stat': signature(path)}
                atomic_json(receipt, checks)
    if key == 'basalt' and digest(ROOT / 'assets/dflash2-tensor-index.json') != MANIFEST['dflash2']['tensorIndexSha256']:
        raise ValueError('The bundled DFlash2 tensor index differs from its pinned SHA-256')


def prepare_engine(state, key, cache, variant=None):
    if platform.system() != 'Linux' or platform.machine() not in ('x86_64', 'AMD64'):
        raise ValueError('The packaged CUDA runtimes require Linux x86-64.')
    release = MANIFEST['engines'][key]
    if key == 'basalt':
        if variant:
            release = release['variants'][variant]
        wheels = [a for a in MANIFEST['engines']['unsloth']['assets'] if a['name'].endswith('.whl')]
        return basalt_setup.prepare_engine(state, cache, release, wheels, download, digest, atomic_json)
    parent = state / 'engines'
    parent.mkdir(parents=True, exist_ok=True)
    target = parent / release['tag']
    with (parent / (release['tag'] + '.lock')).open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        info = read_json(target / 'runtime.json')
        if info.get('tag') == release['tag'] and (target / info['binary']).is_file():
            return
        with tempfile.TemporaryDirectory(dir=parent, prefix='install-') as stage_name:
            stage = Path(stage_name)
            tree = stage / 'runtime'
            tree.mkdir()
            for asset in release['assets']:
                path = (cache or stage) / asset['name']
                download(path, asset['url'], asset)
                if path.suffix == '.whl':
                    # Pin the CUDA runtime and cuBLAS wheels alongside Unsloth's CUDA plugin.
                    with zipfile.ZipFile(path) as archive:
                        archive.extractall(tree)
                else:
                    with tarfile.open(path, 'r:gz') as archive:
                        archive.extractall(tree, filter='data')
            binaries = list(tree.rglob('llama-server'))
            if len(binaries) != 1 or not os.access(binaries[0], os.X_OK):
                raise ValueError('Pinned release does not contain its expected executable')
            libdirs = sorted({str(p.parent.relative_to(tree)) for p in tree.rglob('*.so*')})
            binary = binaries[0]
            env = os.environ.copy()
            env['LD_LIBRARY_PATH'] = ':'.join(str(tree / p) for p in libdirs) + (':' + env['LD_LIBRARY_PATH'] if env.get('LD_LIBRARY_PATH') else '')
            probe = subprocess.run([str(binary), '--list-devices'], env=env, capture_output=True, text=True, timeout=90)
            if probe.returncode or 'CUDA0:' not in probe.stdout + probe.stderr:
                raise ValueError('CUDA device probe failed: ' + (probe.stderr + probe.stdout)[-1600:])
            atomic_json(tree / 'runtime.json', {'tag': release['tag'], 'binary': str(binary.relative_to(tree)), 'libraries': libdirs})
            if target.exists():
                raise ValueError(f'Incomplete runtime directory: {target}. Move it aside before retrying.')
            os.replace(tree, target)
            announce('CUDA runtime ready: ' + release['tag'])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--state-dir', type=Path, required=True)
    parser.add_argument('--model-dir', type=Path, required=True)
    parser.add_argument('--engine', choices=MANIFEST['engines'], required=True)
    parser.add_argument('--basalt-runtime', choices=MANIFEST['engines']['basalt'].get('variants', {}))
    parser.add_argument('--weights', choices=['q8', 'nvfp4'])
    parser.add_argument('--nvfp4-dir', type=Path)
    parser.add_argument('--managed-root', type=Path, help='Use the verified shared Basalt runtime for model preparation')
    parser.add_argument('--only', choices=['engine', 'model'])
    parser.add_argument('--vision', action='store_true')
    parser.add_argument('--draft', action='store_true')
    parser.add_argument('--dflash2', action='store_true')
    parser.add_argument('--companion-mtp', action='store_true', help='Use the publisher’s native MTP sections alongside the Q8 target')
    parser.add_argument('--verify', action='store_true', help='Re-hash model files even if their filesystem receipt matches')
    parser.add_argument('--archive-dir', type=Path, help='Optional reusable cache of publisher archives')
    args = parser.parse_args()
    if args.weights is None:
        args.weights = 'nvfp4' if args.engine == 'basalt' else 'q8'
    if args.weights == 'nvfp4' and args.engine != 'basalt':
        parser.error('The published NVFP4 pack requires Basalt.')
    if args.managed_root:
        if args.engine != 'basalt' or args.only != 'model':
            parser.error('--managed-root requires --engine basalt --only model')
        engine = MANIFEST['engines']['basalt']
        expert = engine['expertProfile']
        if digest(args.managed_root / expert['path']) != expert['sha256']:
            raise ValueError('The merged Qwen4 expert ranking does not match the tuned profile')
        if digest(ROOT / 'assets/qwen4-mtp.txt') != engine['mtpTextVocabulary']['sha256']:
            raise ValueError('The Qwen4 MTP vocabulary does not match the tuned profile')
    if args.archive_dir:
        args.archive_dir.mkdir(parents=True, exist_ok=True)
    if args.only != 'model':
        prepare_engine(args.state_dir.resolve(), args.engine, args.archive_dir, args.basalt_runtime)
    if args.only != 'engine':
        if args.dflash2 and not (args.engine == 'basalt' and args.weights == 'nvfp4'):
            directory = (args.nvfp4_dir or args.model_dir.parent / MANIFEST['basaltNvfp4']['localDirectory']) if args.engine == 'basalt' else args.model_dir
            prepare_dflash(directory.resolve(), args.engine, args.verify, managed=bool(args.managed_root))
        if args.engine == 'basalt':
            basis = ROOT / 'assets/refusal-edit.safetensors'
            if digest(basis) != MANIFEST['projection']['basisSha256']:
                raise ValueError('The bundled published refusal basis differs from its pinned SHA-256')
            folder = args.nvfp4_dir or args.model_dir.parent / MANIFEST['basaltNvfp4']['localDirectory']
            basalt_setup.prepare_assets(folder.resolve(), args.weights == 'nvfp4' or args.companion_mtp, args.verify,
                                        MANIFEST['basaltNvfp4'], download, signature, read_json, atomic_json)
        else:
            prepare_projection(args.state_dir.resolve())
        if args.weights == 'q8':
            prepare_model(args.model_dir.resolve(), args.vision, args.draft, args.verify)
    announce('Ready')


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, subprocess.SubprocessError, tarfile.TarError) as error:
        raise SystemExit(str(error)) from error
