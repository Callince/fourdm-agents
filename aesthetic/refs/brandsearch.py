#!/usr/bin/env python3
"""What the web says about the brand.

The brief asks for "a complete assessment and understanding with a deep
research done". The site tells you what the brand says about itself; this tells
you what everyone else says — the positioning it is given, the category it is
filed under, the news and the reputation. The Brand & Guideline Study reads it
alongside the measurements.

A handful of queries through refs/websearch.py (OpenRouter's search API): the
server's IP gets DuckDuckGo's bot check, so a browser there sees no results.

    brandsearch.py --brand "X" --category "y" --url https://x.com --out research.json
"""
import argparse
import json
import os
import sys
import time
from urllib.parse import urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(HERE), 'probe'))
import netwait   # noqa: E402
import websearch   # noqa: E402


def emit(**kw):
    try:
        sys.stdout.write(json.dumps(kw, default=str) + '\n')
        sys.stdout.flush()
    except Exception:
        pass


QUERIES = [
    ('positioning', '"{brand}" {category}'),
    ('reputation', '"{brand}" clients case study'),
    ('press', '"{brand}" news'),
    ('category', 'what makes a good {category} website'),
    ('category_design', 'best {category} website design'),
]


def run(args):
    netwait.wait_for_network(on_log=lambda m: emit(type='log', text=m), where='brand research')
    started = time.time()
    out = {'brand': args.brand, 'category': args.category, 'queries': [], 'ms': 0}
    own = urlparse(args.url).netloc.lower().replace('www.', '') if args.url else ''
    out['cost'] = 0.0
    for kind, tpl in QUERIES:
        if time.time() - started > args.deadline:
            out.setdefault('skipped', []).append(kind)
            continue
        q = tpl.format(brand=args.brand, category=args.category or '')
        try:
            rows, cost = websearch.search(q, n=8)
            out['cost'] += cost
            seen, keep = set(), []
            for r in rows:
                host = urlparse(r['href']).netloc.lower().replace('www.', '')
                if not host or host in seen:
                    continue
                seen.add(host)
                keep.append({'host': host, 'own_site': host == own, 'title': r['title'], 'snippet': r['snippet']})
            out['queries'].append({'kind': kind, 'query': q, 'results': keep})
            emit(type='query', kind=kind, found=len(keep))
        except Exception as e:
            out['queries'].append({'kind': kind, 'query': q, 'error': str(e)[:160], 'results': []})
            out.setdefault('error', str(e)[:260])
            emit(type='warn', kind=kind, error=str(e)[:120])
    out['ms'] = int((time.time() - started) * 1000)
    out['found'] = sum(len(q.get('results') or []) for q in out['queries'])
    tmp = args.out + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as fh:
        json.dump(out, fh, ensure_ascii=False)
    os.replace(tmp, args.out)
    emit(type='done', found=out['found'], ms=out['ms'])
    return 0


def main():
    ap = argparse.ArgumentParser(description='Aesthetic+ brand research')
    ap.add_argument('--brand', required=True)
    ap.add_argument('--category', default='')
    ap.add_argument('--url', default='')
    ap.add_argument('--out', required=True)
    ap.add_argument('--deadline', type=int, default=180)
    args = ap.parse_args()
    return run(args)


if __name__ == '__main__':
    sys.exit(main())
