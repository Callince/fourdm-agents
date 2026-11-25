#!/usr/bin/env python3
"""SEOAudit++ SERP module — every Google results page the app uses, from DataForSEO.

One place fetches search-results pages for the whole app (rankings across
cities, the competitor trend, the keyword portfolio, the daily tracker, the
synonym test, competitor resolution and the new-audit wizard). Scrapers are not
used for results pages: Google blocks automated browsers, so the source of
record is DataForSEO's Google SERP API.

    fetch_live(jobs, ...)        -> {job_key: shaped page}
        jobs: [{"keyword": "...", "location_name": "Mumbai,Maharashtra,India" | None,
                "device": "mobile" | "desktop", "depth": 20}]
        Google live results: /v3/serp/google/organic/live/advanced
        (mobile = Android, the same request for every caller)

    fetch_historical(keywords, location_code, date_from, date_to)
        -> {keyword: [{"date": "YYYY-MM-DD", "serp": shaped page}]}
        Google pages DataForSEO recorded in the past:
        /v3/dataforseo_labs/google/historical_serps/live

    shape(keyword, items, source)
        The exact Python port of lib/connectors.js shapeSerp(): organic list,
        on-screen elements (organic, local pack as ONE block, product carousels
        with the first 8 product titles/sellers), features, People Also Ask.

Raw pages are cached on disk (live 12 h, historical 30 days) so a re-run the
same day neither waits nor pays again. Credentials come from the environment
(DFS_LOGIN / DFS_PASSWORD), never the command line.

CLI (used by lib/serp.js):
    serp_dfs.py --input in.json --out out.json
    in.json = {"mode": "live", "jobs": [...], "location_code": 2356, "language": "en"}
            | {"mode": "historical", "keywords": [...], "location_code": 2356,
               "language": "en", "date_from": "...", "date_to": "..."}
"""
import re
import argparse, base64, json, os, ssl, sys, threading, time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from urllib.parse import urlparse
from urllib.request import Request, urlopen

try:
    import certifi
    SSL_CTX = ssl.create_default_context(cafile=certifi.where())   # python.org builds ship no system CA link
except Exception:  # noqa: BLE001
    SSL_CTX = ssl.create_default_context()

API = 'https://api.dataforseo.com'
RESULT_TYPES = {'organic', 'local_pack', 'popular_products', 'shopping', 'commercial_units', 'video', 'short_videos',
                'images', 'top_stories', 'featured_snippet', 'knowledge_graph', 'map'}
PRODUCT_TYPES = ('popular_products', 'shopping', 'commercial_units')
_lock = threading.Lock()


def say(**kw):
    print(json.dumps(kw), flush=True)


def now():
    return datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def host(u):
    """lib/connectors.js hostOf(): hostname, lower-case, without www."""
    u = u or ''
    try:
        h = urlparse(u if '//' in u else 'https://' + u).hostname or ''
    except Exception:  # noqa: BLE001
        h = ''
    if not h:
        h = u.split('://')[-1].split('/')[0]
    h = h.lower()
    return h[4:] if h.startswith('www.') else h


SOCIAL_NAMES = {'facebook': 'facebook.com', 'youtube': 'youtube.com', 'pinterest': 'pinterest.com', 'instagram': 'instagram.com', 'linkedin': 'linkedin.com', 'reddit': 'reddit.com', 'quora': 'quora.com', 'x': 'x.com', 'tiktok': 'tiktok.com'}


def real_site(it):
    """(domain, url) of a result. Since late Oct 2026 most organic items carry Google's redirect
    (domain google.com, url google.com/goto?url=…): the real site is only in `breadcrumb` or, for
    social pages, `website_name`. Read literally, every such result looks like google.com and the
    brand looks absent from pages it ranks on. The redirect has no readable path, so url = the site."""
    url = it.get('url') or ''
    d = host(it.get('domain') or url)
    if '/goto?' not in url and not re.match(r'^google\.[a-z.]+$', d or ''):
        return d, url
    if '/goto?' not in url and not it.get('breadcrumb'):
        return d, url
    bc = str(it.get('breadcrumb') or '').split(' ')[0].strip()
    if bc:
        full = bc if bc.startswith('http') else 'https://' + bc
        h = host(full)
        if h and not re.match(r'^google\.[a-z.]+$', h):
            return h, full
    name = re.split(r'\s*[·\xa0]+\s*', str(it.get('website_name') or '').strip())[0].lower()
    if name in SOCIAL_NAMES:
        return SOCIAL_NAMES[name], 'https://' + SOCIAL_NAMES[name] + '/'
    return '', ''


def shape(keyword, items, source):
    """Exact port of shapeSerp() in lib/connectors.js."""
    organic, elements, features, paa = [], [], [], []
    seen_f = set()
    vpos, last_local = 0, None
    for it in items or []:
        ty = it.get('type')
        if ty != 'organic' and ty not in seen_f:
            seen_f.add(ty)
            features.append(ty)
        if ty == 'people_also_ask':
            for q in it.get('items') or []:
                if q.get('title'):
                    paa.append(str(q['title']).lower())
        if ty not in RESULT_TYPES:
            continue
        # A local pack arrives as one item per listing; it is one block on the page.
        if ty == 'local_pack':
            if last_local is None or last_local != vpos:
                vpos += 1
                last_local = vpos
        else:
            vpos += 1
            last_local = None
        el = {'pos': vpos, 'abs': it.get('rank_absolute'), 'type': ty}
        if ty == 'organic':
            el['domain'], el['url'] = real_site(it)
            organic.append({'pos': it.get('rank_group'), 'abs': it.get('rank_absolute'), 'vpos': vpos, 'url': el['url'],
                            'domain': el['domain'], 'title': it.get('title') or ''})
        elif ty == 'local_pack':
            el['domain'], el['url'] = real_site(it)
            el['title'] = it.get('title') or ''
        elif ty in PRODUCT_TYPES:
            # Product titles name the brand; the seller is added when present.
            el['sellers'] = [' | '.join(str(v) for v in (x.get('title'), x.get('seller'), x.get('source'), x.get('domain')) if v).lower()
                             for x in (it.get('items') or [])[:8]]
        elements.append(el)
    return {'keyword': keyword, 'organic': organic, 'elements': elements, 'features': features, 'paa': paa, 'source': source}


# --------------------------------------------------------------------------- HTTP + cache
def _auth():
    login, pw = os.environ.get('DFS_LOGIN'), os.environ.get('DFS_PASSWORD')
    if not (login and pw):
        raise RuntimeError('no DataForSEO credentials')
    return base64.b64encode(f'{login}:{pw}'.encode()).decode()


def _keep_raw(path, task, body, j):
    """Provenance: every response is kept unchanged (gzip) under SA_RAW_DIR and
    announced on stdout so the server records an ingestion_run for it."""
    root = os.environ.get('SA_RAW_DIR')
    if not root:
        return
    try:
        import gzip, hashlib
        h = hashlib.sha1(body).hexdigest()
        month = time.strftime('%Y-%m')
        d = os.path.join(root, month)
        os.makedirs(d, exist_ok=True)
        f = os.path.join(d, h + '.json.gz')
        if not os.path.exists(f):
            with gzip.open(f, 'wb') as g:
                g.write(body)
        t = (j.get('tasks') or [{}])[0]
        print(json.dumps({'raw': os.path.join('raw', month, h + '.json.gz'), 'bytes': len(body), 'endpoint': path,
                          'cost': j.get('cost') or 0, 'status': t.get('status_code'),
                          'params': {k: task.get(k) for k in ('keyword', 'location_code', 'location_name', 'language_code', 'device', 'os', 'depth', 'date_from', 'date_to')}}), flush=True)
    except Exception:  # noqa: BLE001 — provenance is best-effort, never breaks a fetch
        pass


def _post(path, task, auth, timeout=120):
    req = Request(API + path, data=json.dumps([task]).encode(), headers={'Authorization': 'Basic ' + auth, 'Content-Type': 'application/json'}, method='POST')
    last = None
    for attempt in range(3):
        try:
            with urlopen(req, timeout=timeout, context=SSL_CTX) as r:
                body = r.read()
                j = json.loads(body.decode('utf-8'))
            _keep_raw(path, task, body, j)
            t = (j.get('tasks') or [{}])[0]
            if t.get('status_code') != 20000:
                raise RuntimeError(t.get('status_message') or j.get('status_message') or 'DataForSEO error')
            return t.get('result') or []
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(1.5 * (attempt + 1))
    raise last


class Cache:
    """A JSON file of raw DataForSEO results. Writes merge with what is on disk
    (another process may have added entries) and replace atomically."""

    def __init__(self, path, ttl_h):
        self.path, self.ttl = path, ttl_h * 3600
        self.mem = {}
        if path:
            try:
                with open(path) as f:
                    self.mem = json.load(f)
            except Exception:  # noqa: BLE001
                self.mem = {}
        self.new = {}

    def get(self, k):
        v = self.mem.get(k)
        return v if v and 'v' in v and v.get('t', 0) >= time.time() - self.ttl else None

    def put(self, k, v):
        with _lock:
            self.new[k] = {'t': time.time(), 'at': now(), 'v': v}

    def save(self, keep_h):
        if not self.path or not self.new:
            return
        try:
            try:
                with open(self.path) as f:
                    disk = json.load(f)
            except Exception:  # noqa: BLE001
                disk = {}
            disk.update(self.new)
            cut = time.time() - keep_h * 3600
            disk = {k: v for k, v in disk.items() if v.get('t', 0) >= cut}
            tmp = f'{self.path}.{os.getpid()}.tmp'
            with open(tmp, 'w') as f:
                json.dump(disk, f)
            os.replace(tmp, self.path)
        except Exception:  # noqa: BLE001
            pass


def job_key(j):
    return f"{j.get('device', 'mobile')}|{j.get('location_name') or j.get('location_code')}|{j.get('language', 'en')}|{j.get('depth', 20)}|{j['keyword']}"


# --------------------------------------------------------------------------- public functions
def fetch_live_raw(jobs, location_code=2356, language='en', workers=30, cache_path=None, ttl_h=12, progress=True):
    """Raw DataForSEO items per job (cached). {job_key: {"items": [...], "at": iso, "cached": bool} | {"error": ...}}"""
    auth = _auth()
    cache = Cache(cache_path, ttl_h)
    out, todo = {}, []
    for j in jobs:
        j = {'location_code': location_code, 'language': language, 'device': 'mobile', 'depth': 20, **j}
        k = job_key(j)
        hit = cache.get(k)
        if hit:
            out[k] = {'items': hit['v'], 'at': hit.get('at'), 'cached': True}
        else:
            todo.append((k, j))
    if progress and len(todo) < len(jobs):
        say(progress=f'{len(jobs) - len(todo)} results pages reused from the last {ttl_h} h')

    def one(j):
        task = {'keyword': j['keyword'], 'language_code': j['language'], 'device': j['device'], 'depth': int(j['depth'])}
        if j.get('location_name'):
            task['location_name'] = j['location_name']
        else:
            task['location_code'] = int(j['location_code'])
        if j['device'] == 'mobile':
            task['os'] = 'android'
        res = _post('/v3/serp/google/organic/live/advanced', task, auth)
        return ((res or [{}])[0] or {}).get('items') or []

    done = 0
    with ThreadPoolExecutor(max_workers=workers) as ex:
        futs = {ex.submit(one, j): k for k, j in todo}
        for f in as_completed(futs):
            k = futs[f]
            try:
                items = f.result()
                out[k] = {'items': items, 'at': now(), 'cached': False}
                cache.put(k, items)
            except Exception as e:  # noqa: BLE001
                out[k] = {'error': str(e)[:200]}
            done += 1
            if progress and (done % 25 == 0 or done == len(todo)):
                say(progress=f'DataForSEO live results {done}/{len(todo)}')
    cache.save(keep_h=72)
    return out


def fetch_live(jobs, location_code=2356, language='en', workers=30, cache_path=None, ttl_h=12):
    raw = fetch_live_raw(jobs, location_code, language, workers, cache_path, ttl_h)
    out = {}
    for k, r in raw.items():
        if 'error' in r:
            out[k] = {'error': r['error']}
        else:
            kw = k.split('|', 4)[4]
            s = shape(kw, r['items'], 'dfs:serp')
            s['fetched_at'] = r.get('at')
            s['cached'] = r.get('cached', False)
            out[k] = s
    return out


def fetch_historical(keywords, location_code, date_from, date_to, language='en', workers=10, cache_path=None, ttl_h=24 * 30):
    auth = _auth()
    cache = Cache(cache_path, ttl_h)
    out, todo = {}, []
    for kw in dict.fromkeys(keywords):
        k = f'hist|{location_code}|{language}|{date_from}|{date_to}|{kw}'
        hit = cache.get(k)
        if hit:
            out[kw] = hit['v']
        else:
            todo.append((k, kw))

    def one(kw):
        res = _post('/v3/dataforseo_labs/google/historical_serps/live',
                    {'keyword': kw, 'location_code': int(location_code), 'language_code': language, 'date_from': date_from, 'date_to': date_to}, auth)
        items = ((res or [{}])[0] or {}).get('items') or []
        return [{'date': str(s.get('datetime') or '')[:10], 'serp': shape(kw, s.get('items') or [], 'dfs:historical')} for s in items]

    done = 0
    with ThreadPoolExecutor(max_workers=workers) as ex:
        futs = {ex.submit(one, kw): (k, kw) for k, kw in todo}
        for f in as_completed(futs):
            k, kw = futs[f]
            try:
                snaps = f.result()
                out[kw] = snaps
                cache.put(k, snaps)
            except Exception as e:  # noqa: BLE001
                out[kw] = {'error': str(e)[:200]}
            done += 1
            if done % 20 == 0 or done == len(todo):
                say(progress=f'DataForSEO historical results {done}/{len(todo)}')
    cache.save(keep_h=24 * 400)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--input', required=True)
    ap.add_argument('--out', required=True)
    a = ap.parse_args()
    with open(a.input) as f:
        cfg = json.load(f)
    t0 = time.time()
    if cfg.get('mode') == 'historical':
        res = fetch_historical(cfg['keywords'], cfg.get('location_code', 2356), cfg['date_from'], cfg['date_to'], cfg.get('language', 'en'),
                               cfg.get('workers', 10), cfg.get('cache'), cfg.get('ttl_h', 24 * 30))
    else:
        res = fetch_live(cfg['jobs'], cfg.get('location_code', 2356), cfg.get('language', 'en'), cfg.get('workers', 30), cfg.get('cache'), cfg.get('ttl_h', 12))
    tmp = a.out + '.tmp'
    with open(tmp, 'w') as f:
        json.dump({'results': res, 'seconds': round(time.time() - t0, 1)}, f)
    os.replace(tmp, a.out)
    say(done=True, results=len(res), seconds=round(time.time() - t0, 1))


if __name__ == '__main__':
    sys.exit(main())
