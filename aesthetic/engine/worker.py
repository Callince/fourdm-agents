#!/usr/bin/env python3
"""The design engine worker: one process, JSON lines in and out.

Node (lib/engine.js) writes one request per line:
    {"id": 7, "op": "colour.analyse", "args": {...}}
and reads one line back per request:
    {"id": 7, "ok": true, "result": {...}}      or
    {"id": 7, "ok": false, "error": "..."}
plus optional progress lines {"id": 7, "progress": "..."} while it works.

A module is imported the first time one of its operations is called, so a
build that never asks for a cutout never pays for loading rembg. Requests are
handled one at a time; Node queues them.
"""
import importlib
import json
import os
import sys
import time
import traceback

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))

import engine  # noqa: E402

engine.point_caches_at_models()

# Operation prefix -> module. Video work (reels) runs in its own process
# (engine/reel_cli.py): PyAV and OpenCV ship clashing copies of libavdevice.
MODULES = {
    'contracts': 'engine.contracts',
    'colour': 'engine.colour',
    'type': 'engine.typeset',
    'layout': 'engine.layout',
    'plate': 'engine.plates',
    'image': 'engine.image',
    'assets': 'engine.assets',
    'quality': 'engine.quality',
    'css': 'engine.css',
    'codegen': 'engine.codegen',
    'psd': 'engine.psd',
    'figma': 'engine.figma_import',
}
_loaded = {}
OUT = sys.stdout
# Anything a library prints must not corrupt the protocol: stdout is ours.
sys.stdout = sys.stderr


def send(obj):
    OUT.write(json.dumps(obj, default=str) + '\n')
    OUT.flush()


def op_fn(op):
    prefix = op.split('.', 1)[0]
    if prefix == 'engine':
        return {'engine.ping': lambda a: {'pong': True, 'pid': os.getpid(), 'loaded': sorted(_loaded)},
                'engine.status': status}.get(op)
    mod_name = MODULES.get(prefix)
    if not mod_name:
        return None
    if mod_name not in _loaded:
        _loaded[mod_name] = importlib.import_module(mod_name)
    return getattr(_loaded[mod_name], 'OPS', {}).get(op)


def status(_args):
    d = engine.models_dir()
    size = 0
    for root, _dirs, files in os.walk(d):
        for f in files:
            try:
                size += os.path.getsize(os.path.join(root, f))
            except OSError:
                pass
    return {'models_dir': d, 'models_mb': round(size / 1048576, 1), 'loaded': sorted(_loaded)}


def main():
    send({'ready': True, 'pid': os.getpid(), 'modules': sorted(MODULES)})
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except Exception:
            send({'id': None, 'ok': False, 'error': 'not JSON'})
            continue
        rid, op, args = req.get('id'), req.get('op', ''), req.get('args') or {}
        t0 = time.time()
        try:
            fn = op_fn(op)
            if fn is None:
                raise ValueError(f'unknown operation "{op}"')
            args['_progress'] = lambda text, _rid=rid: send({'id': _rid, 'progress': str(text)[:300]})
            result = fn(args)
            send({'id': rid, 'ok': True, 'result': result, 'ms': int((time.time() - t0) * 1000)})
        except Exception as e:
            send({'id': rid, 'ok': False, 'error': f'{type(e).__name__}: {e}'[:1500],
                  'trace': traceback.format_exc()[-1500:], 'ms': int((time.time() - t0) * 1000)})


if __name__ == '__main__':
    main()
