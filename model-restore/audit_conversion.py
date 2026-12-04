#!/usr/bin/env python3
"""Exercise the frozen converter and verify each generated payload without writing a model."""
import argparse
import gzip
import json
from pathlib import Path
import sys
import tempfile

from acquire import BASE, relative
from rebuild import conversion_args
from model_file import ModelWriter

sys.path.insert(0, str(BASE/'converter/tools/convert'))
import convert


class Sink:
    """Track all bytes and keep the small subset Job.hc8 reads back."""
    def __init__(self, path):
        self.offset = 0
        self.keep = False
        self.file = open(path, 'wb')

    def tell(self):
        return self.offset

    def write(self, data):
        if self.keep:
            self.file.seek(self.offset)
            self.file.write(data)
        self.offset += len(data)
        return len(data)

    def flush(self):
        self.file.flush()

    def close(self):
        self.file.close()


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('model')
    parser.add_argument('--inputs',type=Path,required=True)
    parser.add_argument('--scratch',type=Path,required=True)
    args=parser.parse_args()
    manifest=json.loads((BASE/'manifest.json').read_text())
    model=manifest['models'][args.model]
    recipe=model['conversion']
    knobs=conversion_args(recipe['flags'],args.inputs)
    for key in recipe['inputs']:
        input_file=manifest['inputs'][key]
        p=args.inputs.joinpath(*relative(input_file['path']).parts)
        if p.stat().st_size != input_file['size']:
            raise ValueError(f'Wrong pinned source size: {p}')
    with gzip.open(BASE/recipe['layout'],'rt') as f:
        layout=json.load(f)
    expected={x['name']:x for x in layout['sections']}
    results={}

    class AuditWriter(ModelWriter):
        preserve = {'dense','dense.index','mtp/dense','mtp/dense.index'}

        def __init__(self, _):
            self.path=str(scratch/'hc8-inputs')
            self.f=Sink(self.path)
            self.f.write(bytes(64 << 10))
            self.entries=[]

        def _start(self, name):
            self.f.keep=False
            offset=super()._start(name)
            self.f.keep=name in self.preserve and 'hc8' in expected
            return offset

        def add_file(self, name, source, offset=0, size=None):
            if expected.get(name,{}).get('zero'):
                start=self._start(name)
                self.f.offset+=size
                self.entries.append((name,start,size,b''))
                return
            return super().add_file(name,source,offset,size)

        def close(self):
            self.f.close()
            for name, offset, size, digest in self.entries:
                if name in expected:
                    target=expected[name]
                    results[name]={
                        'size':size, 'sha256':digest.hex(),
                        'matches':size==target['size'] and (target.get('zero') or digest.hex()==target['sha256']),
                        'zeroed_by_target_layout':bool(target.get('zero')),
                    }
            print('AUDIT_RESULTS '+json.dumps(results),flush=True)

    args.scratch.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='basalt-payload-audit-',dir=args.scratch) as directory:
        scratch=Path(directory)
        convert.ModelWriter=AuditWriter
        sys.argv=['convert.py',*knobs,'--out',str(scratch/'convert-result')]
        # The converter promotes its output by rename. Supply only a marker;
        # its writer above keeps no installable model bytes.
        (scratch/'convert-result.partial').touch()
        class MarkerWriter(AuditWriter):
            def close(self):
                super().close()
                (scratch/'convert-result.partial').touch()
        convert.ModelWriter=MarkerWriter
        convert.main()
    if set(results)!=set(expected) or not all(x['matches'] for x in results.values()):
        raise SystemExit('Source conversion does not reproduce every target section')


if __name__=='__main__':
    main()
