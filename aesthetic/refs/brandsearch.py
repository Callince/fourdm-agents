#!/usr/bin/env python3
"""What the web says about the brand.

The brief asks for "a complete assessment and understanding with a deep
research done". The site tells you what the brand says about itself; this tells
you what everyone else says — the positioning it is given, the category it is
filed under, the news and the reputation. The Brand & Guideline Study reads it
alongside the measurements.

Runs in a real browser, a handful of queries, at human pace — the same route the
reference discovery uses, because no search engine is readable any other way.

    brandsearch.py --brand "X" --category "y" --url https://x.com --out research.json
"""
import argparse
import json
import os
import sys
import time
from urllib.parse import quote_plus, urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(HERE), 'probe'))
import netwait   # noqa: E402
# The pop-up closer, injected after EVERY navigation: a page load discards it.
POPUPS_JS = open(os.path.join(os.path.dirname(HERE), 'probe', 'popups.js'), encoding='utf-8').read()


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
    import site_probe as sp
    netwait.wait_for_network(on_log=lambda m: emit(type='log', text=m), where='brand research')
    started = time.time()
    out = {'brand': args.brand, 'category': args.category, 'queries': [], 'ms': 0}
    own = urlparse(args.url).netloc.lower().replace('www.', '') if args.url else ''
    b = None
    try:
        b = sp.open_browser(name='brandsearch')
        try:
            b.js(open(os.path.join(os.path.dirname(HERE), 'probe', 'popups.js'), encoding='utf-8').read())
        except Exception:
            pass
        for kind, tpl in QUERIES:
            if time.time() - started > args.deadline:
                out.setdefault('skipped', []).append(kind)
                continue
            q = tpl.format(brand=args.brand, category=args.category or '')
            try:
                b.goto('https://duckduckgo.com/?q=%s&ia=web' % quote_plus(q))
                b.settle(max_wait=5.0)
                try:
                    b.js(POPUPS_JS)   # a navigation discards what was injected before it
                    b.js('window.__wtPopups && window.__wtPopups("load","close")')
                except Exception:
                    pass
                rows = b.js("""
                  var sel = '[data-testid="result"], article, li[data-layout="organic"]';
                  return Array.prototype.slice.call(document.querySelectorAll(sel), 0, 12).map(function(el){
                    var a = el.querySelector('a[href^="http"]');
                    var t = el.querySelector('h2, h3');
                    // The first <span> in a result card is the URL chip, not
                    // the description — matching it returned an empty snippet
                    // for every result. Take the snippet element, and failing
                    // that the card's own text minus the title and the host.
                    var s = el.querySelector('[data-result="snippet"]');
                    var title = (t ? t.innerText : '').replace(/\\s+/g,' ').trim();
                    var snip = (s && s.innerText ? s.innerText : '').replace(/\\s+/g,' ').trim();
                    if (!snip) {
                      snip = (el.innerText || '').replace(/\\s+/g,' ').trim();
                      if (title) snip = snip.split(title).join(' ');
                      if (a) { try { snip = snip.split(new URL(a.href).hostname).join(' '); } catch (e) {} }
                      snip = snip.replace(/https?:\\/\\/\\S+/g, ' ').replace(/\\s+/g, ' ').trim();
                    }
                    return { href: a ? a.href : '',
                             title: title.slice(0,160),
                             snippet: snip.slice(0,400) };
                  }).filter(function(x){ return x.href && (x.title || x.snippet); });
                """, default=[]) or []
                seen, keep = set(), []
                for r in rows:
                    try:
                        host = urlparse(r['href']).netloc.lower().replace('www.', '')
                    except Exception:
                        continue
                    if not host or host in seen:
                        continue
                    seen.add(host)
                    keep.append({'host': host, 'own_site': host == own, 'title': r['title'], 'snippet': r['snippet']})
                    if len(keep) >= 8:
                        break
                out['queries'].append({'kind': kind, 'query': q, 'results': keep})
                emit(type='query', kind=kind, found=len(keep))
                time.sleep(1.3)
            except Exception as e:
                out['queries'].append({'kind': kind, 'query': q, 'error': str(e)[:160], 'results': []})
                emit(type='warn', kind=kind, error=str(e)[:120])
    except Exception as e:
        out['error'] = str(e)[:260]
    finally:
        if b is not None:
            try:
                b.quit()
            except Exception:
                pass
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
