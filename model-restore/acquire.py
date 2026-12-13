#!/usr/bin/env python3
"""Verify, back up, or restore exact Basalt assets without initializing a GPU."""
import argparse
from contextlib import closing
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import stat
import sys
import urllib.parse
import urllib.request

BASE = Path(__file__).resolve().parent
BLOCK = 8 * 1024 * 1024


def relative(value):
    path = PurePosixPath(value)
    if path.is_absolute() or not path.parts or any(p == '..' for p in path.parts) or '\\' in value:
        raise ValueError(f'Unsafe artifact path: {value}')
    return path


def location(root, value):
    path = root.joinpath(*relative(value).parts)
    if not path.resolve().is_relative_to(root.resolve()):
        raise ValueError(f'Artifact escapes its storage root: {path}')
    return path


def identity(st):
    return (st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns)


def verify(path, artifact):
    digest = hashlib.sha256()
    md5 = hashlib.md5(usedforsecurity=False)
    with path.open('rb') as file:
        before = identity(os.fstat(file.fileno()))
        if before[2] != artifact['size']:
            raise ValueError(f'Size mismatch: {path}')
        while chunk := file.read(BLOCK):
            digest.update(chunk)
            md5.update(chunk)
        if before != identity(path.stat()):
            raise ValueError(f'File changed while hashing: {path}')
    if artifact.get('sha256') and digest.hexdigest() != artifact['sha256']:
        raise ValueError(f'SHA-256 mismatch: {path}')
    if artifact.get('md5') and md5.hexdigest() != artifact['md5']:
        raise ValueError(f'MD5 mismatch: {path}')
    if not any(artifact.get(key) for key in ('sha256', 'md5')):
        raise ValueError(f'Missing content pin: {path}')
    return digest.hexdigest(), md5.hexdigest()


def open_remote(url, offset, size):
    if urllib.parse.urlsplit(url).scheme != 'https':
        raise ValueError('Mirrors must use HTTPS')
    headers = {'Accept-Encoding': 'identity'}
    if offset:
        headers['Range'] = f'bytes={offset}-'
    response = urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=60)
    encoding = response.headers.get('Content-Encoding', 'identity')
    wanted_range = f'bytes {offset}-{size - 1}/{size}'
    if (encoding != 'identity' or (offset and (
        response.status != 206 or response.headers.get('Content-Range') != wanted_range
    )) or (not offset and response.status != 200)):
        response.close()
        raise ValueError('Mirror did not serve the requested byte range')
    return response


def local_stream(source, offset, size):
    reader = source.open('rb')
    try:
        if os.fstat(reader.fileno()).st_size != size:
            raise ValueError(f'Wrong source size: {source}')
        reader.seek(offset)
    except BaseException:
        reader.close()
        raise
    return reader


def copy_exact(destination, artifact, *, source=None, url=None):
    if destination.is_symlink():
        raise ValueError(f'Refusing symlink destination: {destination}')
    if destination.exists():
        verify(destination, artifact)
        return
    destination.parent.mkdir(parents=True, exist_ok=True)
    partial = destination.with_name(destination.name + '.partial')
    # An interrupted transfer leaves the owned partial to resume. Whole-file
    # validation before promotion also checks any retained prefix.
    fd = os.open(partial, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK, 0o644)
    with os.fdopen(fd, 'r+b') as out:
        import fcntl
        fcntl.flock(out.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        st = os.fstat(out.fileno())
        if not stat.S_ISREG(st.st_mode):
            raise ValueError(f'Partial is not a regular file: {partial}')
        offset = st.st_size
        size = artifact['size']
        if offset > size:
            raise ValueError(f'Partial exceeds expected length: {partial}')
        if offset < size:
            reader = local_stream(source, offset, size) if source is not None else open_remote(url, offset, size)
            with closing(reader):
                out.seek(offset)
                remaining = size - offset
                zero = bytes(BLOCK)
                while remaining:
                    chunk = reader.read(min(BLOCK, remaining))
                    if not chunk:
                        raise OSError(f'Short read, partial retained: {partial}')
                    if chunk == zero[:len(chunk)]:
                        out.seek(len(chunk), os.SEEK_CUR)
                    else:
                        out.write(chunk)
                    remaining -= len(chunk)
                out.truncate(size)
                out.flush()
                os.fsync(out.fileno())
        verify(partial, artifact)
        # link() refuses to overwrite a destination created by another job.
        os.link(partial, destination)
        partial.unlink()


def selected_models(manifest, selected):
    # Avoid a second multi-hundred-GB conversion when both variants exist.
    return selected or [k for k, m in manifest['models'].items() if not m.get('optional')]


def assets(manifest, selected):
    models = manifest['models']
    if selected and set(selected) - models.keys():
        raise ValueError(f'Unknown model: {set(selected) - models.keys()}')
    ids = {key for name in selected_models(manifest, selected) for key in models[name]['artifacts']}
    return [(key, entry) for key, entry in manifest['artifacts'].items() if key in ids]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['verify', 'copy', 'fetch-inputs', 'export-profiles'])
    parser.add_argument('--manifest', type=Path, default=BASE/'manifest.json')
    parser.add_argument('--root', type=Path, required=True, help='Destination Models tree, backup, or conversion inputs')
    parser.add_argument('--source', type=Path, help='Source Models tree or backup folder with identical relative layout')
    parser.add_argument('--mirror', help='Explicit HTTPS mirror holding exact artifact bytes at the manifest relative paths')
    parser.add_argument('--model', action='append', help='Repeat to select specific model IDs')
    args = parser.parse_args()
    manifest = json.loads(args.manifest.read_text())
    if manifest.get('version') != 1:
        raise ValueError('Unsupported manifest version')
    entries = assets(manifest, args.model)
    if args.action == 'copy' and (args.source is None) == (args.mirror is None):
        parser.error('copy requires exactly one of --source or --mirror')
    if args.action == 'fetch-inputs':
        keys = {key for model in selected_models(manifest, args.model) for key in manifest['models'][model]['conversion']['inputs']}
        for key, item in manifest['inputs'].items():
            if key not in keys:
                continue
            destination = location(args.root, item['path'])
            copy_exact(destination, item, url=item['url'])
            print('Verified input', key, flush=True)
    elif args.action == 'export-profiles':
        for model in selected_models(manifest, args.model):
            profile = manifest['models'][model]['profile']
            source = location(BASE, profile)
            destination = location(args.root, source.name)
            data = source.read_bytes()
            args.root.mkdir(parents=True, exist_ok=True)
            if destination.exists():
                if destination.read_bytes() != data:
                    raise ValueError(f'Existing profile differs: {destination}')
            else:
                with destination.open('xb') as f:
                    f.write(data)
            print('Exported', destination, flush=True)
    else:
        for key, item in entries:
            destination = location(args.root, item['path'])
            if args.action == 'verify':
                sha, md5 = verify(destination, item)
                print(f'Verified {key}: sha256={sha}, md5={md5}', flush=True)
                continue
            if item.get('bundled'):
                source = location(BASE, item['bundled'])
                copy_exact(destination, item, source=source)
            elif args.source is not None:
                copy_exact(destination, item, source=location(args.source, item['path']))
            else:
                media = urllib.parse.quote(item['path'], safe='/')
                copy_exact(destination, item, url=args.mirror.rstrip('/')+'/'+media)
            print('Verified', key, flush=True)


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError) as exc:
        print(f'Error: {exc}', file=sys.stderr)
        raise SystemExit(1)
