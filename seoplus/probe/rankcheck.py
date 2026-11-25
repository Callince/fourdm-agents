#!/usr/bin/env python3
"""SEO++ live rank checker — where does the brand rank on Google RIGHT NOW?

    rank_check(keywords, domain, ...)  ->  list[dict]   (one listing per keyword)

Every keyword goes in as one function parameter; out comes the brand's Google
listing for each: organic position, absolute (on-screen) position, ranking URL,
title and snippet, every other URL of the brand on the page, whether the brand
appears in the product carousel or the local pack, the SERP features shown and
the competitors' positions.

Two engines, both headless:

  • "selenium"   — real Google in headless Chrome (Selenium). Paced like a
                    person (randomised gaps). It STOPS at the first challenge
                    page (Google /sorry, "unusual traffic", reCAPTCHA) and
                    reports the remaining keywords as not checked — it never
                    tries to solve or get around a challenge.
  • "dataforseo" — Google's live results fetched by DataForSEO's SERP API
                    (organic/live/advanced), in parallel. This is what makes a
                    few hundred live checks finish in a minute or two.

engine="auto" checks a Selenium sample first (default 8 keywords) and the full
list with DataForSEO; where both saw a keyword the two positions are compared
and the agreement rate is reported, so the API is verified against a real
browser on every run.

CLI (used by the Node app):
    rankcheck.py --input in.json --out out.json
in.json = {"keywords": [...], "domain": "...", "brand_names": [...],
           "competitors": [...], "gl": "in", "hl": "en", "location_code": 2356,
           "device": "mobile", "depth": 20, "engine": "auto", "selenium_max": 8}
DataForSEO credentials come from the environment (DFS_LOGIN / DFS_PASSWORD),
never from the command line.
"""
import argparse, base64, json, os, random, re, sys, time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from urllib.parse import urlparse, quote_plus
from urllib.request import Request, urlopen
import ssl
try:
    import certifi
    SSL_CTX = ssl.create_default_context(cafile=certifi.where())   # python.org builds ship no system CA link
except Exception:  # noqa: BLE001
    SSL_CTX = ssl.create_default_context()

BLOCK = re.compile(r'unusual traffic|/sorry/|recaptcha|g-recaptcha|are you a robot|verify you are human', re.I)
RESULT_TYPES = {'organic', 'local_pack', 'popular_products', 'shopping', 'commercial_units', 'video', 'short_videos',
                'images', 'top_stories', 'featured_snippet', 'knowledge_graph', 'map'}


def now():
    return datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def host(u):
    h = urlparse(u if '//' in (u or '') else 'https://' + (u or '')).netloc.lower()
    return h[4:] if h.startswith('www.') else h


def clean_url(u):
    # Google appends its own tracking parameter to merchant URLs.
    return re.sub(r'[?&]srsltid=[^&#]*', '', u or '').rstrip('?&')


def same_site(h, domain):
    d = domain.lower().lstrip('.')
    d = d[4:] if d.startswith('www.') else d
    return bool(h) and (h == d or h.endswith('.' + d))


def word_in(text, names):
    t = ' ' + re.sub(r'[^a-z0-9]+', ' ', (text or '').lower()) + ' '
    return any(f' {n} ' in t for n in names if n)


def say(**kw):
    print(json.dumps(kw), flush=True)


# --------------------------------------------------------------------------- shaping
def listing(keyword, organic, features, products, local, domain, names, competitors, source, extra=None, comp_names=None, products_pos=None):
    """One keyword's output: the brand's listing + context."""
    mine = [o for o in organic if same_site(o['domain'], domain)]
    best = mine[0] if mine else None
    comp, comp_abs, comp_prod = {}, {}, {}
    for c in competitors:
        hit = next((o for o in organic if same_site(o['domain'], c)), None)
        comp[c] = hit['pos'] if hit else None
        comp_abs[c] = hit.get('abs') if hit else None
        nm = (comp_names or {}).get(c) or []
        k = sum(1 for p in products if word_in(p, nm)) if nm else 0
        comp_prod[c] = f'{k}/{len(products)}' if products and k else None
    prod_hits = [p for p in products if word_in(p, names)]
    local_hit = any(same_site(l.get('domain', ''), domain) or word_in(l.get('title', ''), names) for l in local)
    out = {
        'keyword': keyword, 'status': 'ok', 'source': source, 'checked_at': now(),
        'position': best['pos'] if best else None,
        'absolute_position': best.get('abs') if best else None,
        'page': (1 if best['pos'] <= 10 else 2) if best else None,
        'url': clean_url(best['url']) if best else '', 'title': best.get('title', '') if best else '', 'snippet': best.get('snippet', '') if best else '',
        'brand_urls': [{'pos': o['pos'], 'url': clean_url(o['url'])} for o in mine],
        'local_pack': [{'title': l.get('title', '')[:80], 'domain': l.get('domain', '')} for l in local][:3],
        'products': f'{len(prod_hits)}/{len(products)}' if products else None,
        'in_products': bool(prod_hits), 'in_local_pack': local_hit,
        'features': sorted(set(features)),
        'top': [{'pos': o['pos'], 'domain': o['domain'], 'url': clean_url(o['url']), 'title': o.get('title', '')[:120]} for o in organic[:10]],
        'competitors': comp, 'competitors_abs': comp_abs, 'competitor_products': comp_prod,
        'products_pos': products_pos,
    }
    if extra:
        out.update(extra)
    return out


# --------------------------------------------------------------------------- DataForSEO (shared SERP module)
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import serp_dfs  # noqa: E402  — the one place results pages are fetched

# The Chrome actually installed (lib/probe.js passes its version): a user agent a year out of date,
# or one that disagrees with the browser running it, is itself a bot signal.
# Without it (a probe started on its own) the version is estimated: Chrome ships a major release every 4 weeks.
CHROME_MAJOR = (os.environ.get('SP_CHROME_VERSION') or str(141 + (__import__('datetime').date.today() - __import__('datetime').date(2025, 9, 30)).days // 28)).split('.')[0]


def parse_items(items):
    """A raw DataForSEO page -> organic list, feature types, product titles, local pack, carousel position."""
    organic, features, products, local, ppos = [], [], [], [], None
    for it in items:
        ty = it.get('type', '')
        features.append(ty)
        if ty == 'organic':
            dom, url = serp_dfs.real_site(it)
            organic.append({'pos': it.get('rank_group'), 'abs': it.get('rank_absolute'), 'url': url,
                            'domain': dom, 'title': it.get('title') or '',
                            'snippet': (it.get('description') or '')[:240]})
        elif ty in ('popular_products', 'shopping', 'commercial_units'):
            if ppos is None:
                ppos = it.get('rank_absolute')
            for x in (it.get('items') or [])[:8]:
                products.append(' | '.join(str(v) for v in (x.get('title'), x.get('seller'), x.get('source'), x.get('domain')) if v))
        elif ty == 'local_pack':
            local.append({'domain': serp_dfs.real_site(it)[0], 'title': it.get('title') or ''})
    return organic, features, products, local, ppos


def run_dfs(keywords, p, results, workers=30, cache=None, ttl_h=12):
    jobs = [{'keyword': k, 'device': p.get('device', 'mobile'), 'depth': int(p.get('depth', 20)), 'language': p.get('hl', 'en'),
             **({'location_name': p['location_name']} if p.get('location_name') else {'location_code': int(p.get('location_code', 2356))})} for k in keywords]
    try:
        raw = serp_dfs.fetch_live_raw(jobs, int(p.get('location_code', 2356)), p.get('hl', 'en'), workers, cache, ttl_h)
    except RuntimeError as e:
        return str(e)
    for j in jobs:
        k = j['keyword']
        r = raw.get(serp_dfs.job_key({'location_code': int(p.get('location_code', 2356)), 'language': p.get('hl', 'en'), **j})) or {}
        if 'items' not in r:
            results[k] = {'keyword': k, 'status': 'error', 'source': 'google · dataforseo live', 'error': r.get('error', 'no response'), 'checked_at': now()}
            continue
        organic, features, products, local, ppos = parse_items(r['items'])
        results[k] = listing(k, organic, features, products, local, p['domain'], p['names'], p['competitors'], 'google · dataforseo live',
                             {'checked_at': r.get('at'), 'cached': bool(r.get('cached'))}, p.get('comp_names'), ppos)
    return None


# --------------------------------------------------------------------------- Selenium (real Chrome)
SEL_JS = r"""
const out = [];
const seen = new Set();
document.querySelectorAll('#search a h3, #rso a h3').forEach(h => {
  const a = h.closest('a'); if (!a || !a.href || seen.has(a.href)) return;
  if (/^https?:\/\/(www\.)?google\./.test(a.href)) return;
  seen.add(a.href);
  const box = a.closest('[data-hveid], .g, .MjjYud');
  const sn = box ? (box.querySelector('[data-sncf], .VwiC3b, [style*="-webkit-line-clamp"]') || {}).innerText || '' : '';
  out.push({ url: a.href, title: h.innerText, snippet: sn });
});
return out;
"""


def run_selenium(keywords, p, results, cross):
    try:
        from selenium import webdriver
        from selenium.webdriver.chrome.options import Options
    except Exception as e:  # noqa: BLE001
        return f'Selenium unavailable: {e}'
    o = Options()
    o.add_argument('--headless=new')
    o.add_argument('--window-size=1280,1000')
    o.add_argument('--lang=en-IN')
    o.add_argument(f'--user-agent=Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/{CHROME_MAJOR}.0.0.0 Safari/537.36')
    try:
        d = webdriver.Chrome(options=o)
    except Exception as e:  # noqa: BLE001
        return f'Chrome could not start: {e}'
    note = None
    try:
        for i, k in enumerate(keywords):
            url = f"https://www.google.com/search?q={quote_plus(k)}&hl={p.get('hl', 'en')}&gl={p.get('gl', 'in')}&num={int(p.get('depth', 20))}&pws=0"
            d.get(url)
            time.sleep(1.2)
            if BLOCK.search(d.current_url) or BLOCK.search(d.page_source[:20000]):
                note = f'Google showed a challenge page after {i} keyword(s) — Selenium stopped there (challenges are never solved or bypassed).'
                say(progress=note)
                break
            raw = d.execute_script(SEL_JS) or []
            organic = [{'pos': n + 1, 'abs': None, 'url': r['url'], 'domain': host(r['url']), 'title': r.get('title', ''), 'snippet': (r.get('snippet') or '')[:240]}
                       for n, r in enumerate(raw)]
            src = d.page_source.lower()
            feats = [f for f, sig in (('popular_products', 'popular products'), ('local_pack', 'places'), ('people_also_ask', 'people also ask'),
                                       ('video', 'videos'), ('images', 'images')) if sig in src]
            rec = listing(k, organic, feats, [], [], p['domain'], p['names'], p['competitors'], 'google · selenium (headless chrome)', None, p.get('comp_names'))
            cross[k] = rec
            say(progress=f'Selenium Google {i + 1}/{len(keywords)}: "{k}" → {rec["position"] or "not in top " + str(p.get("depth", 20))}')
            time.sleep(random.uniform(4.0, 9.0))   # human pace
    finally:
        try:
            d.quit()
        except Exception:  # noqa: BLE001
            pass
    return note


# --------------------------------------------------------------------------- the function
def rank_check(keywords, domain, brand_names=(), competitors=(), gl='in', hl='en', location_code=2356, location_name=None,
               device='mobile', depth=20, engine='auto', selenium_max=8, workers=30, cache=None, ttl_h=12, competitor_names=None):
    """Live Google listing of `domain` for every keyword in `keywords`.

    Returns {"results": [listing per keyword, input order], "notes": [...],
             "agreement": {...} | None}.
    """
    kws = [k.strip() for k in dict.fromkeys(keywords) if k and k.strip()]
    names = [re.sub(r'[^a-z0-9]+', ' ', n.lower()).strip() for n in brand_names if n and len(n) >= 3]
    p = {'domain': domain, 'names': names, 'competitors': list(competitors), 'gl': gl, 'hl': hl, 'location_code': location_code,
         'location_name': location_name, 'device': device, 'depth': depth,
         'comp_names': {d: [re.sub(r'[^a-z0-9]+', ' ', n.lower()).strip() for n in ns if n and len(n) >= 3] for d, ns in (competitor_names or {}).items()}}
    results, cross, notes = {}, {}, []
    if engine in ('auto', 'selenium') and selenium_max > 0:
        n = selenium_max if engine == 'auto' else len(kws)
        note = run_selenium(kws[:n], p, results, cross)
        if note:
            notes.append(note)
    if engine in ('auto', 'dataforseo'):
        note = run_dfs(kws, p, results, workers, cache, ttl_h)
        if note:
            notes.append(note)
    # Selenium-only keywords (or no API): use the browser listing.
    for k, rec in cross.items():
        if k not in results or results[k].get('status') != 'ok':
            results[k] = rec
    agreement = None
    both = [k for k in cross if k in results and results[k].get('status') == 'ok' and results[k]['source'].endswith('live')]
    if both:
        same = 0
        rows = []
        for k in both:
            a, b = cross[k]['position'], results[k]['position']
            ok = (a is None and b is None) or (a is not None and b is not None and abs(a - b) <= 2)
            same += ok
            rows.append({'keyword': k, 'selenium': a, 'api': b, 'agree': ok})
            results[k]['selenium_position'] = a
        agreement = {'checked': len(both), 'agree': same, 'rate': round(100 * same / len(both)), 'rows': rows,
                     'rule': 'agree = both absent, or positions within 2 (Google localises and personalises results)'}
    out = [results.get(k) or {'keyword': k, 'status': 'not_checked', 'checked_at': now()} for k in kws]
    return {'results': out, 'notes': notes, 'agreement': agreement, 'reused': sum(1 for x in out if x.get('cached'))}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--input', required=True)
    ap.add_argument('--out', required=True)
    a = ap.parse_args()
    with open(a.input) as f:
        cfg = json.load(f)
    t0 = time.time()
    r = rank_check(cfg['keywords'], cfg['domain'], cfg.get('brand_names', []), cfg.get('competitors', []), cfg.get('gl', 'in'),
                   cfg.get('hl', 'en'), cfg.get('location_code', 2356), cfg.get('location_name'), cfg.get('device', 'mobile'),
                   cfg.get('depth', 20), cfg.get('engine', 'auto'), cfg.get('selenium_max', 8), cfg.get('workers', 30), cfg.get('cache'), cfg.get('ttl_h', 12), cfg.get('competitor_names'))
    r['seconds'] = round(time.time() - t0, 1)
    r['cost'] = round(serp_dfs.COST[0], 4)
    with open(a.out, 'w') as f:
        json.dump(r, f)
    say(done=True, checked=sum(1 for x in r['results'] if x.get('status') == 'ok'), seconds=r['seconds'])


if __name__ == '__main__':
    sys.exit(main())
