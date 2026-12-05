#!/usr/bin/env python3
"""Package a patched Basalt source checkout and its compiled SM120 binary."""
import argparse
import gzip
import hashlib
import tarfile
from pathlib import Path


def package(root, output):
    files = ['LICENSE','THIRD_PARTY_LICENSES','requirements.txt','bin/basalt','tools/tokenizer.py','tools/model_file.py',
             'tools/gguf_reader.py','tools/migrations/config_v1_to_v2.py','data/profiles/qwen4exp-40x256.prof',
             'data/draft-vocab/qwen4-mtp.txt']
    files.extend(sorted(str(p.relative_to(root)) for p in (root/'serve').rglob('*') if p.is_file()
                        and 'tests' not in p.relative_to(root).parts and '__pycache__' not in p.parts and p.suffix != '.pyc'))
    target = output.with_suffix('.tmp')
    with target.open('wb') as raw, gzip.GzipFile(filename='',mode='wb',fileobj=raw,compresslevel=4,mtime=0) as gz, tarfile.open(fileobj=gz,mode='w|') as archive:
        for name in files:
            item=archive.gettarinfo(str(root/name),arcname=name)
            item.mtime=item.uid=item.gid=0
            item.uname=item.gname=''
            item.mode=0o755 if name.startswith('bin/') else 0o644
            with (root/name).open('rb') as source: archive.addfile(item,source)
    target.replace(output)
    with output.open('rb') as source: return hashlib.file_digest(source,'sha256').hexdigest()


if __name__ == '__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('checkout',type=Path)
    parser.add_argument('output',type=Path)
    arguments=parser.parse_args()
    print(package(arguments.checkout,arguments.output))
