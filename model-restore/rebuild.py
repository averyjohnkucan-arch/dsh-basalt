#!/usr/bin/env python3
"""Rebuild a target Basalt layout from pinned GGUFs or a compatible converted pack."""
import argparse
import base64
from contextlib import contextmanager
import gzip
import hashlib
import json
import os
from pathlib import Path
import stat
import struct
import subprocess
import sys

from acquire import BASE, BLOCK, copy_exact, location, relative, verify

sys.path.insert(0, str(BASE/'converter/tools'))
from model_file import ModelFile


class CandidateError(ValueError):
    """A converted pack cannot supply the pinned model sections."""


def require_owned_regular(path, info, *, single_link=True):
    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid():
        raise ValueError(f'Expected an owned regular staging file: {path}')
    if single_link and info.st_nlink != 1:
        raise ValueError(f'Refusing multiply linked staging file: {path}')


@contextmanager
def locked_stage(path, *, create=True):
    # The staged inode doubles as the lock. A converter subprocess inherits
    # this descriptor so killing just its parent cannot start two writers.
    import fcntl
    flags = os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK
    if create:
        flags |= os.O_CREAT
    while True:
        try:
            fd = os.open(path, flags, 0o644)
        except FileNotFoundError:
            if create:
                raise
            yield None
            return
        try:
            info = os.fstat(fd)
            require_owned_regular(path, info, single_link=False)
            fcntl.flock(fd, fcntl.LOCK_EX)
            try:
                current = path.lstat()
            except FileNotFoundError:
                continue
            if not os.path.samestat(info, current):
                continue  # A previous job published and removed its staging name.
            with os.fdopen(fd, 'r+b', closefd=False) as stream:
                yield stream
            return
        finally:
            os.close(fd)


def sync_directory(path):
    fd = os.open(path, os.O_DIRECTORY | os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def clean_published_stage(output):
    """Release the extra link left by a kill just after publication."""
    partial = output.with_name(output.name + '.rebuild')
    try:
        linked = partial.lstat()
    except FileNotFoundError:
        return
    if (not stat.S_ISREG(linked.st_mode) or linked.st_uid != os.geteuid()
            or not os.path.samestat(linked, output.lstat())):
        return
    with locked_stage(partial, create=False) as stage:
        if stage is not None and os.path.samestat(os.fstat(stage.fileno()), output.lstat()):
            partial.unlink()
            sync_directory(output.parent)


def write_layout(candidate, layout, dst):
    try:
        original = ModelFile(str(candidate))
    except (ValueError, struct.error) as exc:
        raise CandidateError(f'Invalid converted pack: {candidate}: {exc}') from exc
    for section in layout['sections']:
        if section.get('zero'):
            continue
        entry = original.sections.get(section['name'])
        if entry is None or (entry[1], entry[2].hex()) != (section['size'], section['sha256']):
            raise CandidateError(f"Converted pack section differs: {section['name']}")
    with candidate.open('rb') as src:
        if os.path.samestat(os.fstat(src.fileno()), os.fstat(dst.fileno())):
            raise ValueError('Candidate and staging file must differ')
        # Old rebuilds wrote the final metadata first, so even the right
        # length can contain holes or stale bytes. Start with a sparse inode.
        dst.seek(0)
        dst.truncate(0)
        for section in layout['sections']:
            if section.get('zero'):
                continue
            start, left, _ = original.sections[section['name']]
            src.seek(start)
            dst.seek(section['offset'])
            digest = hashlib.sha256()
            while left:
                data = src.read(min(BLOCK,left))
                if not data:
                    raise CandidateError(f'Truncated converted pack: {candidate}')
                dst.write(data)
                digest.update(data)
                left -= len(data)
            if digest.hexdigest() != section['sha256']:
                raise CandidateError(f"Section payload differs: {section['name']}")
        for piece in layout['pieces']:
            dst.seek(piece['offset'])
            dst.write(base64.b64decode(piece['data'], validate=True))
        dst.truncate(layout['size'])
        dst.flush()


def verify_final(output, artifact):
    if not stat.S_ISREG(output.lstat().st_mode):
        raise ValueError(f'Expected a regular destination: {output}')
    verify(output, artifact)


def materialize(candidate, layout, output, artifact, *, prepare_candidate=None):
    if layout['size'] != artifact['size']:
        raise ValueError('Layout disagrees with pinned file size')
    if output.is_symlink():
        raise ValueError(f'Refusing symlink destination: {output}')
    partial = output.with_name(output.name + '.rebuild')
    if candidate.resolve() in (output.resolve(), partial.resolve()):
        raise ValueError('Candidate, staging file and final pack paths must differ')
    if output.exists():
        verify_final(output, artifact)
        clean_published_stage(output)
        return
    output.parent.mkdir(parents=True, exist_ok=True)
    with locked_stage(partial) as dst:
        info = os.fstat(dst.fileno())
        if output.is_symlink():
            raise ValueError(f'Refusing symlink destination: {output}')
        if output.exists():  # Another restore may have finished while we waited.
            verify_final(output, artifact)
            if info.st_nlink == 1 or os.path.samestat(info, output.lstat()):
                partial.unlink()
                sync_directory(output.parent)
            return
        require_owned_regular(partial, info)
        ready = False
        if info.st_size == artifact['size']:
            try:
                verify(partial, artifact)
            except ValueError:
                pass  # A torn or incomplete staging file will be rebuilt.
            else:
                ready = True
        managed = prepare_candidate is not None
        reused = False
        if managed and (candidate.exists() or candidate.is_symlink()):
            require_owned_regular(candidate, candidate.lstat())
            reused = True
        if not ready:
            if managed and not reused:
                prepare_candidate(dst.fileno())
            try:
                write_layout(candidate, layout, dst)
            except CandidateError:
                if not reused:
                    raise
                # A reboot can leave a renamed candidate with a torn header
                # or payload. Retry once, only for our reserved candidate.
                candidate.unlink()
                prepare_candidate(dst.fileno())
                write_layout(candidate, layout, dst)
            verify(partial, artifact)
        # Persist the verified staging name before releasing a large intermediate.
        os.fsync(dst.fileno())
        sync_directory(output.parent)
        if managed and candidate.exists():
            require_owned_regular(candidate, candidate.lstat())
            candidate.unlink()
        try:
            os.link(partial, output, follow_symlinks=False)
        except FileExistsError:
            verify_final(output, artifact)
        sync_directory(output.parent)
        partial.unlink()
        sync_directory(output.parent)


def conversion_args(flags, root):
    result = []
    path_flags = {'--gguf','--strata-pack','--ple-gguf','--embd-gguf',
                  '--strata-mtp','--mmproj','--draft-vocab','--engram-gguf','--dspark'}
    needs_path = False
    for value in flags:
        result.append(str(root.joinpath(*relative(value).parts)) if needs_path else value)
        needs_path = value in path_flags
    return result


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('model')
    parser.add_argument('--root',required=True,type=Path,help='Restore Models root')
    parser.add_argument('--inputs',type=Path,help='Folder produced by acquire.py fetch-inputs')
    parser.add_argument('--fetch',action='store_true',help='Download missing pinned inputs only when a conversion needs them')
    parser.add_argument('--candidate',type=Path,help='Existing CPU-converted pack; validate every target section')
    parser.add_argument('--plan',action='store_true',help='Print the conversion command and required inputs')
    args=parser.parse_args()
    manifest=json.loads((BASE/'manifest.json').read_text())
    model=manifest['models'][args.model]
    recipe=model['conversion']
    artifact=manifest['artifacts'][args.model]
    output=location(args.root,artifact['path'])
    candidate=args.candidate or output.with_name(output.name+'.candidate')
    if candidate.resolve() == output.resolve():
        raise ValueError('Candidate and final pack paths must differ')
    if not args.candidate and not args.inputs:
        parser.error('--inputs or --candidate required')
    if args.candidate and args.plan:
        parser.error('--plan applies only to --inputs')
    if args.fetch and not args.inputs:
        parser.error('--fetch requires --inputs')
    prepare_candidate = None
    if not args.candidate:
        cmd=[sys.executable,str(BASE/'converter/tools/convert/convert.py'),
             *conversion_args(recipe['flags'],args.inputs), '--out',str(candidate)]
        if args.plan:
            print(json.dumps({'command':cmd,'inputs':[manifest['inputs'][k] for k in recipe['inputs']]},indent=2))
            return
        def prepare_candidate(stage_fd):
            unfinished = candidate.with_name(candidate.name + '.partial')
            if unfinished.exists() or unfinished.is_symlink():
                require_owned_regular(unfinished, unfinished.lstat())
            for key in recipe['inputs']:
                asset = manifest['inputs'][key]
                path = args.inputs.joinpath(*relative(asset['path']).parts)
                if args.fetch and not path.is_file():
                    copy_exact(location(args.inputs, asset['path']), asset, url=asset['url'])
                else:
                    verify(path, asset)
                print('Verified input', key, flush=True)
            subprocess.run(cmd, check=True, pass_fds=(stage_fd,))

    layout_path=location(BASE,recipe['layout'])
    with layout_path.open('rb') as layout_file:
        if hashlib.file_digest(layout_file, 'sha256').hexdigest() != recipe['layoutSha256']:
            raise ValueError(f'Layout SHA-256 mismatch: {layout_path}')
    with gzip.open(layout_path,'rt') as f: layout=json.load(f)
    materialize(candidate, layout, output, artifact, prepare_candidate=prepare_candidate)
    if args.model=='deepseek-gsq-rco-iq2xxs' and args.inputs is not None:
        engram=manifest['artifacts']['engram']
        pin = manifest['inputs']['deepseek/' + Path(engram['path']).name]
        if (pin['sha256'], pin['size']) != (engram['sha256'], engram['size']):
            raise ValueError('External Engram differs from its pinned input')
        destination = location(args.root, engram['path'])
        source = args.inputs.joinpath(*relative(pin['path']).parts)
        if args.fetch and not source.is_file():
            copy_exact(destination, engram, url=pin['url'])
        else:
            copy_exact(destination, engram, source=source)
    for key in model['artifacts']:
        sidecar=manifest['artifacts'][key]
        if sidecar.get('bundled'):
            copy_exact(location(args.root,sidecar['path']),sidecar,source=location(BASE,sidecar['bundled']))
    print('Verified', output, flush=True)


if __name__=='__main__':
    try:
        main()
    except (OSError, ValueError, subprocess.CalledProcessError) as exc:
        print(f'Error: {exc}', file=sys.stderr)
        raise SystemExit(1)
