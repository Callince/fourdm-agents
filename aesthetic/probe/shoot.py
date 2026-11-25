#!/usr/bin/env python3
"""Render a list of local pages to JPEGs.

Used for the option previews that go into the report: the .pdf and the .html a
client actually reads should SHOW each option, not describe it. One Chrome,
opened once, walked down the list.

    shoot.py --jobs jobs.json --out results.json
    jobs.json: [{"url": "...", "file": "/abs/path.jpg", "width": 1200, "height": 900}]
"""
import argparse
import base64
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import site_probe as sp   # noqa: E402


def emit(**kw):
    try:
        sys.stdout.write(json.dumps(kw, default=str) + '\n')
        sys.stdout.flush()
    except Exception:
        pass


def run(args):
    jobs = json.load(open(args.jobs, encoding='utf-8'))
    started = time.time()
    done, failed = [], []
    b = None
    try:
        b = sp.open_browser(name='shoot')
        # This browser only ever opens Aesthetic+'s own option previews on
        # 127.0.0.1, so the private-address block must not apply to it.
        b.blocked = list(sp.NOISE)
        b.cdp('Network.setBlockedURLs', {'urls': b.blocked})
        for i, j in enumerate(jobs):
            if time.time() - started > args.deadline:
                failed.append({'file': j.get('file'), 'why': 'deadline'})
                continue
            try:
                w, h = int(j.get('width') or 1200), int(j.get('height') or 900)
                b.cdp('Emulation.setDeviceMetricsOverride',
                      {'width': w, 'height': h, 'deviceScaleFactor': 1, 'mobile': w < 500})
                b.goto(j['url'])
                b.settle(max_wait=4.0)
                # Web fonts are the point of a typography preview; give them a
                # moment, and do not fail the shot if the API is unavailable.
                try:
                    b.js('return document.fonts && document.fonts.ready ? 1 : 0')
                    time.sleep(0.6)
                except Exception:
                    pass
                shot = b.cdp('Page.captureScreenshot',
                             {'format': 'jpeg', 'quality': int(j.get('quality') or 74),
                              'captureBeyondViewport': True,
                              'clip': {'x': 0, 'y': 0, 'width': w, 'height': h, 'scale': 1}}, default=None)
                if not shot or not shot.get('data'):
                    failed.append({'file': j.get('file'), 'why': 'no image returned'})
                    continue
                with open(j['file'], 'wb') as fh:
                    fh.write(base64.b64decode(shot['data']))
                done.append({'file': j['file'], 'bytes': os.path.getsize(j['file'])})
                emit(type='shot', i=i, file=os.path.basename(j['file']))
            except Exception as e:
                failed.append({'file': j.get('file'), 'why': str(e).split('\n')[0][:160]})
    except Exception as e:
        failed.append({'file': '(browser)', 'why': str(e)[:200]})
    finally:
        if b is not None:
            try:
                b.quit()
            except Exception:
                pass
    out = {'done': done, 'failed': failed, 'ms': int((time.time() - started) * 1000)}
    tmp = args.out + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as fh:
        json.dump(out, fh)
    os.replace(tmp, args.out)
    emit(type='done', shots=len(done), failed=len(failed), ms=out['ms'])
    return 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--jobs', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--deadline', type=int, default=420)
    return run(ap.parse_args())


if __name__ == '__main__':
    sys.exit(main())
