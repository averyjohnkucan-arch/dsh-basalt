#!/usr/bin/env python3
"""One unattended entry point for the DSH preset loader or all three presets."""
import argparse
import json
from pathlib import Path
import subprocess
import sys

from acquire import BASE, assets, copy_exact, location, selected_models
from rebuild import clean_published_stage


def run(tool, *arguments):
    subprocess.run([sys.executable, str(BASE/tool), *map(str,arguments)],check=True)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--model',action='append',help='Basalt preset ID, repeatable. Omit to restore the default packs only.')
    parser.add_argument('--root',required=True,type=Path,help='Final model search root.')
    source=parser.add_mutually_exclusive_group()
    source.add_argument('--source',type=Path,help='Offline artifact backup with manifest-relative paths.')
    source.add_argument('--mirror',help='HTTPS mirror containing exact artifact bytes.')
    source.add_argument('--inputs',type=Path,help='Staging tree for pinned source GGUFs.')
    parser.add_argument('--fetch',action='store_true',help='Allow pinned source downloads into --inputs.')
    args=parser.parse_args()
    if args.fetch and not args.inputs:
        parser.error('--fetch requires --inputs')
    manifest=json.loads((BASE/'manifest.json').read_text())
    selected=selected_models(manifest, args.model)
    assets(manifest,selected)
    for model in selected:
        entry=manifest['models'][model]
        flags=['--root',args.root,'--model',model]
        entries=assets(manifest,[model])
        for _, item in entries:
            if item.get('bundled'):
                copy_exact(location(args.root,item['path']), item, source=location(BASE,item['bundled']))
        pack = location(args.root,manifest['artifacts'][model]['path'])
        if all(location(args.root,a['path']).is_file() for _,a in entries):
            run('acquire.py','verify',*flags)
        elif args.source is not None:
            run('acquire.py','copy',*flags,'--source',args.source)
        elif args.mirror is not None:
            run('acquire.py','copy',*flags,'--mirror',args.mirror)
        elif args.inputs is not None:
            run('rebuild.py', model, '--root', args.root, '--inputs', args.inputs,
                *(['--fetch'] if args.fetch else []))
        else:
            missing=[str(location(args.root,a['path'])) for _,a in entries if not location(args.root,a['path']).is_file()]
            raise FileNotFoundError('Missing assets. Provide --source, --mirror, or --inputs: '+', '.join(missing))
        clean_published_stage(pack)
        print(json.dumps({'event':'verified-model','id':model,
            'pack':str(location(args.root,manifest['artifacts'][model]['path'])),
            'profile':str(BASE/entry['profile']),
            'runtime':entry['runtime']}),flush=True)


if __name__=='__main__':
    try:
        main()
    except (ValueError,OSError,subprocess.CalledProcessError) as exc:
        print(f'Error: {exc}',file=sys.stderr)
        raise SystemExit(1)
