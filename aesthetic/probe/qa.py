#!/usr/bin/env python3
"""Audit the built pages in a real browser, at real widths.

A design concept is checked before it is handed over, the same way a developer
checks their own work: open it, make the window a phone, make it a tablet, make
it a desktop, and look for the things that break. The checks themselves are in
probe/audit.js and run inside the page; this only drives Chrome.

    qa.py --jobs jobs.json --out results.json
    jobs.json: {"pages": ["/abs/home.html", ...], "widths": [390, 768, 1440]}
"""
import argparse
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import site_probe as sp   # noqa: E402

AUDIT = open(os.path.join(HERE, 'audit.js'), encoding='utf-8').read()
FIDELITY = open(os.path.join(HERE, 'fidelity.js'), encoding='utf-8').read()


def emit(**kw):
    try:
        sys.stdout.write(json.dumps(kw, default=str) + '\n')
        sys.stdout.flush()
    except Exception:
        pass


def run(args):
    cfg = json.load(open(args.jobs, encoding='utf-8'))
    pages = cfg.get('pages') or []
    widths = cfg.get('widths') or [390, 768, 1440]
    spec_values = [v for v in (cfg.get('values') or []) if v.get('selector') and v.get('property')]
    started = time.time()
    out = []
    b = None
    incomplete = 0
    try:
        b = sp.open_browser(name='qa')
        for width in widths:
            if incomplete:
                break
            b.cdp('Emulation.setDeviceMetricsOverride',
                  {'width': width, 'height': 900, 'deviceScaleFactor': 1, 'mobile': width < 500})
            for page in pages:
                if time.time() - started > args.deadline:
                    # Stop, but still write what WAS checked: exiting here
                    # without a results file left the previous build's
                    # qa.json in place to be reported as this one's.
                    incomplete = len(pages) * len(widths) - len(out)
                    emit(type='warn', text='deadline reached — %d checks not run' % incomplete)
                    break
                try:
                    b.goto('file://' + page)
                    b.settle(max_wait=5.0)
                    # Everything forced visible: a section that has not scrolled
                    # into view yet is not a section without a contrast problem,
                    # and a lazy image is not an image that failed to load.
                    b.js("document.querySelectorAll('.reveal').forEach(e=>{"
                         "e.style.opacity='1';e.style.transform='none';e.style.animation='none';"
                         "e.classList.add('is-visible')});"
                         "document.querySelectorAll('img').forEach(i=>{i.loading='eager';"
                         "if(!i.complete){const s=i.src;i.src='';i.src=s;}});return 1")
                    time.sleep(0.8)
                    # `return` must be followed on the same line by the opening
                    # parenthesis, or automatic semicolon insertion returns
                    # undefined. The same trap as the collector.
                    r = b.js('return (%s);' % AUDIT.strip().rstrip(';'), default=None)
                    if not r:
                        raise RuntimeError('the audit returned nothing')
                    # The same page, measured against the specification it was
                    # built from. One browser, one load, two questions.
                    if spec_values:
                        f = b.js('return (%s)(arguments[0]);' % FIDELITY.strip().rstrip(';'),
                                 spec_values, default=None)
                        if f:
                            r['fidelity'] = f
                    r['page'] = os.path.basename(page)
                    r['width'] = width
                    out.append(r)
                    emit(type='page', page=r['page'], width=width,
                         errors=r['counts']['error'], warnings=r['counts']['warn'])
                except Exception as e:
                    out.append({'page': os.path.basename(page), 'width': width,
                                'issues': [{'level': 'error', 'rule': 'did-not-load',
                                            'detail': str(e)[:160], 'where': ''}],
                                'counts': {'error': 1, 'warn': 0}})
                    emit(type='warn', text='%s at %dpx did not load: %s' % (os.path.basename(page), width, str(e)[:90]))
    finally:
        try:
            if b:
                b.quit()
        except Exception:
            pass
    tmp = args.out + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as fh:
        json.dump({'results': out, 'incomplete': incomplete,
                   'ms': int((time.time() - started) * 1000)}, fh)
    os.replace(tmp, args.out)
    emit(type='done', pages=len(out))


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('--jobs', required=True)
    p.add_argument('--out', required=True)
    p.add_argument('--deadline', type=int, default=600)
    run(p.parse_args())
