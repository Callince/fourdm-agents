#!/usr/bin/env python3
"""Apply markup remedies to built pages.

The quality gate (probe/audit.js) says, for a problem that has a concrete
remedy in the markup, exactly which element and which attribute: an alt text,
image dimensions, a heading's aria-level, a duplicate id, a label. This applies
them with a real HTML parser — never a regular expression over markup — and
reports every remedy it could not place, so nothing is claimed as fixed that
was not.

    patch.py --jobs jobs.json --out result.json
    jobs.json: [{"file": "/abs/home.html", "edits": [{"xpath": "/html[1]/body[1]/...", "tag": "img", "attr": {"alt": "..."}}]}]
"""
import argparse
import json
import re

import lxml.html


def locate(root, xpath, tag):
    """The element the browser named. Chrome adds a <tbody> to a table that has
    none in the source, so a path through one is retried without it."""
    for path in (xpath, re.sub(r'/tbody\[1\]', '', xpath)):
        try:
            hits = root.getroottree().xpath(path)
        except Exception:
            hits = []
        if hits and getattr(hits[0], 'tag', None) == tag:
            return hits[0]
    return None


def run(args):
    jobs = json.load(open(args.jobs, encoding='utf-8'))
    applied, missed = 0, []
    for job in jobs:
        path = job['file']
        src = open(path, encoding='utf-8').read()
        doctype = '<!doctype html>' if src.lstrip().lower().startswith('<!doctype') else None
        root = lxml.html.document_fromstring(src)
        changed = False
        for e in job.get('edits') or []:
            el = locate(root, e.get('xpath', ''), e.get('tag', ''))
            if el is None:
                missed.append({'file': path, 'xpath': e.get('xpath'), 'attr': e.get('attr')})
                continue
            for k, v in (e.get('attr') or {}).items():
                if v is None:
                    continue
                el.set(k, str(v))
                changed = True
            applied += 1
        if changed:
            out = lxml.html.tostring(root, doctype=doctype, encoding='unicode', method='html')
            with open(path, 'w', encoding='utf-8') as fh:
                fh.write(out)
    with open(args.out, 'w', encoding='utf-8') as fh:
        json.dump({'applied': applied, 'missed': missed}, fh)


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('--jobs', required=True)
    p.add_argument('--out', required=True)
    run(p.parse_args())
