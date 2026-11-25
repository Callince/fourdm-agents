#!/usr/bin/env python3
"""SEO++ site crawler (Scrapy).

Crawls one site the way a search engine would see it WITHOUT JavaScript and
writes one JSON line per URL, plus a summary file. Everything the technical,
meta, schema, on-page, back-end and code audits measure from raw HTML comes
from here; the Selenium probe (render.py) adds what only a real browser sees.

Politeness is the anti-blocking strategy: robots.txt obeyed, AutoThrottle,
per-host concurrency capped, 429/503 honoured with back-off (Retry-After), and
the crawl stops early rather than hammering a host that keeps refusing.

usage: crawl.py --url URL --out DIR [--max 300] [--mode full|light] [--ua UA]
"""
import argparse, asyncio, gzip, json, hashlib, os, re, sys, time, random
from collections import Counter
from urllib.parse import urljoin, urlparse, urlunparse, urldefrag

import scrapy
from scrapy.crawler import CrawlerProcess
from scrapy.http import Request, HtmlResponse
from scrapy.exceptions import IgnoreRequest
from twisted.internet import task

# The Chrome actually installed (lib/probe.js passes its version): a user agent a year out of date,
# or one that disagrees with the browser running it, is itself a bot signal.
# Without it (a probe started on its own) the version is estimated: Chrome ships a major release every 4 weeks.
CHROME_MAJOR = (os.environ.get('SP_CHROME_VERSION') or str(141 + (__import__('datetime').date.today() - __import__('datetime').date(2025, 9, 30)).days // 28)).split('.')[0]
DEFAULT_UA = ('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 '
              f'(KHTML, like Gecko) Chrome/{CHROME_MAJOR}.0.0.0 Safari/537.36')
SKIP_EXT = re.compile(r'\.(jpe?g|png|gif|webp|avif|svg|ico|pdf|zip|rar|gz|mp4|mp3|mov|avi|woff2?|ttf|eot|css|js|xml|json|txt|docx?|xlsx?|pptx?)(\?|$)', re.I)
DEPRECATED = ['font', 'center', 'marquee', 'blink', 'frameset', 'frame', 'strike', 'big', 'tt']
# robots.txt / sitemaps follow redirects (apex → www) as Googlebot does; error codes are kept.
ERR_STATUSES = [400, 401, 403, 404, 405, 410, 429, 451, 500, 502, 503, 504, 520, 521, 522, 524]
GENERIC_ANCHORS = {'click here', 'read more', 'learn more', 'here', 'more', 'link', 'this', 'details', 'know more', 'view more', 'continue'}
# Bot-protection pages (Cloudflare, Akamai, DataDome, PerimeterX, Imperva/Incapsula, Sucuri): recorded as
# blocked, never solved or worked around.
CHALLENGE_MARKS = (b'cf-chl', b'just a moment', b'attention required', b'captcha', b'access denied', b'datadome', b'px-captcha',
                   b'_pxhd', b'perimeterx', b'incapsula', b'request unsuccessful', b'sucuri website firewall')
# Crawler traps. Links are still recorded on the page that holds them (the audits see them); these URLs
# are just not fetched: tracking/session parameters, endless faceted filters, calendars and loops.
TRACKING = re.compile(r'(^|&)(utm_[a-z]+|gclid|fbclid|msclkid|yclid|mc_[ce]id|_ga|_gl|igshid|srsltid|sessionid|session_id|sid|phpsessid|jsessionid|cfid|cftoken|oscsid|zenid)=', re.I)
MAX_QUERY_VARIANTS = 25
# No reply of any kind from the site for this long (and no Retry-After pause running) = the crawl is
# stuck: it ends with what it has instead of waiting for the overall time limit.
STALL_S = 180


def compact(v, n=64):
    """Structured data kept for the audits: every entity, every type and which
    properties are filled — long text values are cut (a full-site crawl would
    otherwise store ~300 MB of JSON-LD prose). Presence checks are unaffected."""
    if isinstance(v, str):
        return v[:n]
    if isinstance(v, list):
        return [compact(x, n) for x in v]
    if isinstance(v, dict):
        return {k: compact(x, n) for k, x in v.items()}
    return v


def parse_date(s):
    from datetime import datetime
    s = (s or '').strip()
    for fmt in ('%Y-%m-%dT%H:%M:%S%z', '%Y-%m-%dT%H:%M%z', '%Y-%m-%dT%H:%M:%S', '%Y-%m-%d'):
        try:
            d = datetime.strptime(s.replace('Z', '+00:00')[:25] if 'T' in s else s[:10], fmt)
            return d.timestamp() if d.tzinfo else d.timestamp()
        except Exception:  # noqa: BLE001
            continue
    return None


def norm_url(u):
    u, _ = urldefrag(u)
    p = urlparse(u)
    path = p.path or '/'
    return urlunparse((p.scheme.lower(), p.netloc.lower(), path, '', p.query, ''))


def host_of(u):
    h = urlparse(u).netloc.lower().split(':')[0]
    return h[4:] if h.startswith('www.') else h


def text_of(sel):
    return ' '.join(' '.join(sel.xpath('.//text()').getall()).split())


def simhash(tokens):
    v = [0] * 64
    for t in tokens:
        h = int(hashlib.md5(t.encode()).hexdigest()[:16], 16)
        for i in range(64):
            v[i] += 1 if (h >> i) & 1 else -1
    out = 0
    for i in range(64):
        if v[i] > 0:
            out |= (1 << i)
    return format(out, '016x')


class PoliteBackoff:
    """429/503 = "slow down", never "broken". The host is paused for its Retry-After (at most 60 s),
    then crawled one request at a time at a slower steady pace that recovers while the host
    answers. The old rule doubled the delay to 30 s and kept it there: a Shopify store answering
    429 + Retry-After 60 was crawled at 2 pages a minute and the crawl hit its time limit unfinished.
    A request is re-queued up to 4 times, then reported as rate-limited (unverified), never an error."""
    # Recovery is probed every 10 good answers (×0.7 each step): at an 8 s floor, 40 answers was over
    # 5 minutes per step. A host that is still touchy answers 429 again and the floor goes back up.
    BASE_FLOOR, MAX_FLOOR, RECOVER_AFTER, RECOVER_STEP = 1.0, 8.0, 10, 0.7

    def __init__(self, crawler):
        self.crawler = crawler
        self.pause_until, self.floor, self.ok = 0.0, 0.0, 0

    @classmethod
    def from_crawler(cls, crawler):
        return cls(crawler)

    def _slot(self, request):
        try:
            key = request.meta.get('download_slot') or urlparse(request.url).netloc
            return self.crawler.engine.downloader.slots.get(key)
        except Exception:
            return None

    def _set_floor(self, slot):
        # AutoThrottle recomputes the delay from latency; its minimum is what holds the pace.
        for ext in getattr(self.crawler.extensions, 'middlewares', []):
            if type(ext).__name__ == 'AutoThrottle':
                ext.mindelay = max(self.floor, getattr(ext, 'mindelay', 0) if self.floor else 0) if self.floor else ext.mindelay
        if slot:
            slot.delay = max(slot.delay, self.floor)

    async def process_request(self, request, spider=None):
        spider = spider or getattr(self.crawler, 'spider', None)   # Scrapy 2.13+ no longer passes it
        # A page of a learnt duplicate family is dropped here, at send time: a collection page queues all
        # its product links at once, long before the family has been learnt.
        if spider is not None and request.meta.get('kind') == 'page' and hasattr(spider, '_inferred'):
            target = spider._inferred(norm_url(request.url), request.meta.get('depth_'), request.meta.get('from'))
            if target:
                nxt = spider._enqueue(target, request.meta.get('depth_'), request.meta.get('from'))
                if nxt:
                    self.crawler.engine.crawl(nxt)
                request.meta['inferred_skip'] = True
                raise IgnoreRequest('copy of a shorter URL (learnt duplicate family)')
            if spider._shadow_skip(norm_url(request.url)):
                request.meta['inferred_skip'] = True
                raise IgnoreRequest('copy of a sitemap page (learnt self-canonical duplicate family)')
        # A person stops to read now and then: every 25–40 pages the crawl pauses 4–9 s.
        if request.meta.get('kind') == 'page' and os.environ.get('SP_READING_PAUSE') != 'off':   # off only in tests
            self.pages_sent = getattr(self, 'pages_sent', 0) + 1
            if self.pages_sent >= getattr(self, 'next_read', 0):
                if getattr(self, 'next_read', 0):
                    self.pause_until = max(self.pause_until, time.time() + random.uniform(4, 9))
                    if spider is not None:
                        spider.paused_until = self.pause_until
                self.next_read = self.pages_sent + random.randint(25, 40)
        wait = self.pause_until - time.time()
        if wait > 0:
            await asyncio.sleep(wait)
        return None

    def process_exception(self, request, exception, spider=None):
        spider = spider or getattr(self.crawler, 'spider', None)
        if spider is not None:
            spider.last_alive = time.time()
        return None

    def process_response(self, request, response, spider=None):
        spider = spider or getattr(self.crawler, 'spider', None)
        if spider is not None:
            spider.last_alive = time.time()
        slot = self._slot(request)
        if response.status not in (429, 503):
            if self.floor and 200 <= response.status < 400:
                self.ok += 1
                if self.ok >= self.RECOVER_AFTER:
                    self.ok, self.floor = 0, (0.0 if self.floor * self.RECOVER_STEP < self.BASE_FLOOR else self.floor * self.RECOVER_STEP)
                    for ext in getattr(self.crawler.extensions, 'middlewares', []):
                        if type(ext).__name__ == 'AutoThrottle':
                            ext.mindelay = max(self.floor, self.crawler.settings.getfloat('DOWNLOAD_DELAY'))
                    if slot and not self.floor:
                        slot.concurrency = self.crawler.settings.getint('CONCURRENT_REQUESTS_PER_DOMAIN')
            return response
        self.ok = 0
        if spider is not None:
            spider.rate_limited = getattr(spider, 'rate_limited', 0) + 1
        ra = response.headers.get('Retry-After', b'').decode('latin1').strip()
        wait = min(60.0, float(ra)) if ra.replace('.', '', 1).isdigit() else 5.0
        self.pause_until = max(self.pause_until, time.time() + wait)
        if spider is not None:
            spider.paused_until = self.pause_until
        self.floor = min(self.MAX_FLOOR, max(self.BASE_FLOOR, self.floor * 1.5))
        if slot:
            slot.concurrency = 1
        self._set_floor(slot)
        tries = request.meta.get('backoff', 0)
        if tries >= 4:
            return response
        r = request.replace(dont_filter=True)
        r.meta['backoff'] = tries + 1
        r.priority = request.priority - 5
        return r


class RawEncoding:
    """Runs before HttpCompressionMiddleware decodes the body (which deletes the
    Content-Encoding header), so the audit sees what the server really sent."""
    def process_response(self, request, response, spider=None):
        request.meta['raw_encoding'] = response.headers.get('Content-Encoding', b'').decode('latin1')
        return response


class SiteSpider(scrapy.Spider):
    name = 'seoplus'
    handle_httpstatus_all = True

    def __init__(self, start_url, out_dir, max_pages=300, mode='full', prev=None, refresh_days=7, refresh_pct=15, seeds=None, **kw):
        super().__init__(**kw)
        self.start_url = norm_url(start_url if re.match(r'^https?://', start_url) else 'https://' + start_url)
        self.root_host = host_of(self.start_url)
        # The site's own hosts. A home page that moves to another domain (brand.com → brand.in, or to
        # shop.brand.com) brings that host in: the crawl follows the site, not the address typed.
        self.hosts = {self.root_host}
        self.moved_to = None
        # If the home page cannot be reached at all (DNS, TLS, refused), the other www/apex and http
        # variants are tried before giving up.
        sp = urlparse(self.start_url)
        other = sp.netloc[4:] if sp.netloc.startswith('www.') else 'www.' + sp.netloc
        self.home_alts = [f'https://{other}/', f'http://{sp.netloc}/', f'http://{other}/']
        # Extra start points (links Chrome found on a JavaScript-built home page).
        self.seeds = []
        if seeds and os.path.exists(seeds):
            try:
                with open(seeds) as f:
                    self.seeds = [u for u in json.load(f) if isinstance(u, str)][:2000]
            except Exception:  # noqa: BLE001
                self.seeds = []
        self.trap_skips, self.query_variants, self.home_attempts = Counter(), {}, []
        self.sitemap_paths, self.shadows = set(), {}
        self.page_seen, self.page_403, self.err_streak = 0, 0, 0
        self.last_alive, self.paused_until, self._loop = time.time(), 0.0, None
        self.out_dir = out_dir
        # 0 = the whole site: every sitemap URL plus every page reachable by links
        # (hard ceiling 10,000 so a faceted site cannot run away).
        self.max_pages = int(max_pages) if int(max_pages) > 0 else 10000
        # Incremental: pages from the previous crawl whose sitemap <lastmod> is
        # older than that crawl are reused instead of re-fetched.
        self.prev, self.prev_t, self.reused = {}, None, 0
        if prev and os.path.exists(prev):
            try:
                self.prev_t = os.path.getmtime(prev)
                with open(prev) as f:
                    for line in f:
                        try:
                            r = json.loads(line)
                        except Exception:  # noqa: BLE001
                            continue
                        if r.get('status') == 200 and r.get('url') and 'title' in r:
                            self.prev[r['url']] = r
            except Exception:  # noqa: BLE001
                self.prev = {}
        self.lastmod = {}
        # Rolling refresh (sites without real <lastmod>/ETag): pages from a crawl
        # younger than `refresh_days` are reused, except a rotating `refresh_pct`%
        # sample, the home page and anything that was not 200 — all re-fetched.
        self.refresh_days, self.refresh_pct = refresh_days, refresh_pct
        self.rot = int(time.time() // 86400)
        # Site-wide navigation (header/footer links) is stored ONCE per distinct
        # set and referenced by pages (`nav_ref`) — a city page with 587 links
        # repeats ~500 nav links; full-site crawls would otherwise be ~400 MB.
        self.navsets = {}
        ps = os.path.join(os.path.dirname(prev), 'prev-summary.json') if prev else None
        if ps and os.path.exists(ps):
            try:
                with open(ps) as f:
                    self.navsets.update(json.load(f).get('nav_sets') or {})
            except Exception:  # noqa: BLE001
                pass
        self.mode = mode
        self.seen = set()
        self.html_count = 0
        self.refusals = 0
        self.families, self.inferred_count, self.rate_limited, self.last_progress = {}, 0, 0, time.time()
        self.pages_f = open(os.path.join(out_dir, 'pages.jsonl'), 'w')
        self.assets = {}
        self.sitemap_urls = set()
        self.sitemaps = []
        self.robots = {'status': None, 'text': '', 'sitemaps': []}
        self.probes = {}
        self.t0 = time.time()

    # Scrapy 2.13+: start() replaces start_requests(); a spider defining only
    # the old one yields nothing.
    async def start(self):
        for r in self._seed():
            yield r

    def start_requests(self):  # older Scrapy
        yield from self._seed()

    def _rolling_reuse(self):
        """Reuse the previous crawl's pages under the rolling-refresh policy."""
        if not self.prev or not self.prev_t or (time.time() - self.prev_t) > self.refresh_days * 86400:
            return
        for u, old in self.prev.items():
            if u == self.start_url or u in self.seen or len(self.seen) >= self.max_pages or not self._own(u):
                continue
            bucket = int(hashlib.md5(f'{u}|{self.rot}'.encode()).hexdigest()[:4], 16) % 100
            if bucket < self.refresh_pct:
                continue                                   # this run's rotating sample: re-fetch
            self.seen.add(u)
            self.html_count += 1
            self.reused += 1
            self.pages_f.write(json.dumps(dict(old, reused=True)) + '\n')

    def _own(self, u):
        return host_of(u) in self.hosts

    def _alive(self):
        self.last_alive = time.time()

    def _tick(self):
        """Every 15 s: a progress line even when no page has finished (a long Retry-After pause, a slow
        server), and the stall guard."""
        try:
            self._progress()
            now = time.time()
            if now - self.last_alive > STALL_S and now > self.paused_until:
                self.crawler.engine.close_spider(self, f'stalled: no reply from the site for {STALL_S} s')
        except Exception:  # noqa: BLE001
            pass

    def _sitemap_requests(self, base):
        # Sitemaps in every mode: sites that build their links with JavaScript (nothing to follow in the
        # raw HTML) are still reachable through them. /wp-sitemap.xml is WordPress's own (5.5+).
        for path in ['/sitemap.xml', '/sitemap_index.xml', '/wp-sitemap.xml']:
            yield Request(base + path, callback=self.parse_sitemap, errback=self.sitemap_error, dont_filter=True, meta={'kind': 'sitemap', 'handle_httpstatus_list': ERR_STATUSES}, priority=90)

    def _seed(self):
        if self._loop is None:
            self._loop = task.LoopingCall(self._tick)
            self._loop.start(15, now=False)
        p = urlparse(self.start_url)
        base = f'{p.scheme}://{p.netloc}'
        self.seen.add(self.start_url)
        self._rolling_reuse()
        yield Request(base + '/robots.txt', callback=self.parse_robots, dont_filter=True, meta={'kind': 'robots', 'handle_httpstatus_list': ERR_STATUSES}, priority=100)
        home = self._page(self.start_url, depth=0, chain=[])
        home.meta['home'] = 0
        home.headers['Sec-Fetch-Site'] = 'none'     # typed into the address bar: no referring page
        yield home
        yield from self._sitemap_requests(base)
        for u in self.seeds:
            r = self._enqueue(u, 1, self.start_url)
            if r:
                yield r
        if self.mode == 'full':
            # Host / protocol variants: do they all consolidate on one URL?
            apex = self.root_host
            for v in [f'http://{apex}/', f'http://www.{apex}/', f'https://{apex}/', f'https://www.{apex}/']:
                yield Request(v, callback=self.parse_probe, errback=self.probe_error, dont_filter=True, meta={'dont_redirect': True, 'probe': 'variant:' + v, 'handle_httpstatus_all': True}, priority=80)
            # Soft-404: a URL that cannot exist must not answer 200.
            yield Request(base + '/seoplus-check-%d-does-not-exist' % random.randint(10000, 99999), callback=self.parse_probe, errback=self.probe_error, dont_filter=True,
                          meta={'dont_redirect': True, 'handle_httpstatus_all': True, 'probe': 'soft404'}, priority=80)
            for path, name in [('/wp-json/wp/v2/users', 'wp_users'), ('/xmlrpc.php', 'xmlrpc'), ('/?author=1', 'author_enum'),
                               ('/feed/', 'feed'), ('/llms.txt', 'llms_txt'), ('/.well-known/security.txt', 'security_txt')]:
                yield Request(base + path, callback=self.parse_probe, errback=self.probe_error, dont_filter=True, meta={'dont_redirect': True, 'handle_httpstatus_all': True, 'probe': name}, priority=70)

    def _page(self, url, depth, chain, source=None):
        return Request(url, callback=self.parse_page, errback=self.on_error, dont_filter=True,
                       meta={'dont_redirect': True, 'handle_httpstatus_all': True, 'depth_': depth, 'chain': chain, 'from': source, 'kind': 'page'},
                       priority=self._priority(url, depth))

    def _enqueue_or_reuse(self, url):
        u = norm_url(url)
        old = self.prev.get(u)
        lm = self.lastmod.get(u)
        if old and lm and self.prev_t and lm < self.prev_t and u not in self.seen and len(self.seen) < self.max_pages and self._own(u):
            # Unchanged since the last crawl (by the site's own sitemap): reuse it.
            self.seen.add(u)
            rec = dict(old, reused=True)
            self.html_count += 1
            self.reused += 1
            self.pages_f.write(json.dumps(rec) + '\n')
            d = (old.get('depth') if old.get('depth') is not None else 1) + 1
            for l in old.get('links') or []:
                if l.get('internal') and 'nofollow' not in (l.get('rel') or ''):
                    r = self._enqueue(l['href'], d, u)
                    if r:
                        yield r
            return
        r = self._enqueue(url, depth=None)
        if r:
            yield r

    # A family of URLs that are copies of shorter URLs: a Shopify product under every collection
    # (/collections/<c>/products/<p> → /products/<p>), by redirect or by canonical. Once LEARN_AFTER
    # URLs of one family (same path, last part varying) all point to their own path suffix, the rest are
    # not fetched: a redirect family is recorded as that redirect (inferred), a canonical family is
    # counted, and the target is queued like any link. Durable Chrome Factory: 168 of 464 requests.
    LEARN_AFTER = 3

    @staticmethod
    def _family(u):
        p = urlparse(u)
        parts = [x for x in p.path.split('/') if x]
        return f"{p.netloc}/{'/'.join(parts[:-1])}/*" if len(parts) >= 3 and not p.query else None

    # Pages the site itself declares (its sitemap) go first, then link discovery by depth; a URL whose
    # tail IS a sitemap page (/collections/<c>/products/<p> when /products/<p> is listed) goes last.
    # Durable Chrome Factory, run 17: 325 collection-scoped copies were fetched before 15 real products.
    def _priority(self, url, depth):
        if self._shadow_of(url):
            return 1
        return 49 if depth is None else max(2, 50 - depth)

    def _shadow_of(self, u):
        if not self.sitemap_paths:
            return None
        p = urlparse(u)
        parts = [x for x in p.path.split('/') if x]
        if len(parts) < 3 or p.query:
            return None
        for k in range(len(parts) - 1, 0, -1):
            tail = '/' + '/'.join(parts[-k:])
            if tail in self.sitemap_paths:
                return tail
        return None

    def _shadow_skip(self, u):
        """A copy of a sitemap page that answers 200 and calls itself canonical is a duplicate whatever it
        says. The first family is sampled 3 times, every other family once (a store's templates are one
        template); once the samples agree, the rest are counted, not fetched (T28 reports them)."""
        sh = self._shadow_of(u)
        if not sh:
            return False
        fam = self._family(u)
        st = self.shadows.setdefault(fam, {'fetched': 0, 'self': 0, 'skipped': 0, 'of': sh})
        learnt = any(v['fetched'] >= 3 and v['self'] == v['fetched'] for v in self.shadows.values())
        need = 1 if learnt else 3
        if st['fetched'] < need or st['self'] != st['fetched']:
            return False
        st['skipped'] += 1
        self.inferred_count += 1
        p = urlparse(u)
        r = self._enqueue(f'{p.scheme}://{p.netloc}{sh}', None)   # the real page, if not already queued
        if r:
            self.crawler.engine.crawl(r)
        return True

    def _learn(self, url, kind, target):
        fam = self._family(url)
        if not fam:
            return
        tp, up = urlparse(target or ''), urlparse(url)
        dup = bool(target) and host_of(target) == host_of(url) and tp.path.rstrip('/') != up.path.rstrip('/') and up.path.rstrip('/').endswith(tp.path.rstrip('/')) and len(tp.path.strip('/')) > 0
        st = self.families.setdefault(fam, {'n': 0, 'dup': 0, 'kinds': set(), 'skipped': 0})
        st['n'] += 1
        if dup:
            st['dup'] += 1
            st['kinds'].add(kind)
            keep = len([x for x in tp.path.split('/') if x])
            st['keep'] = keep if st.get('keep') in (None, keep) else -1
            if st['keep'] == -1:
                st['dup'] = -999   # targets of different shapes: never infer this family

    def _inferred(self, u, depth, source):
        fam = self._family(u)
        st = self.families.get(fam) if fam else None
        # A family can mix both kinds: on Shopify a product still in the collection answers 200 with a
        # canonical to /products/<p>, one taken out of it 301s there (Durable Chrome Factory, run 18: 390 + 350
        # copies fetched because "two kinds" blocked the rule). Either way it is a copy of its tail. One odd
        # sample no longer blocks a family for good either: from 5 samples, 90 % agreeing is enough.
        if not st or st['n'] < self.LEARN_AFTER or st['dup'] < 0:
            return False
        if st['dup'] != st['n'] and not (st['n'] >= 5 and st['dup'] >= 0.9 * st['n']):
            return False
        p = urlparse(u)
        parts = [x for x in p.path.split('/') if x]
        # The learnt target is the URL's own tail: the same number of trailing segments as the samples kept.
        keep = st.get('keep')
        if keep is None:
            return False
        target = urlunparse((p.scheme, p.netloc, '/' + '/'.join(parts[-keep:]), '', '', ''))
        st['skipped'] += 1
        self.inferred_count += 1
        # Only an all-redirect family is recorded as a redirect: in a mixed one the copy's own answer is unknown.
        if st['kinds'] == {'redirect'}:
            self.pages_f.write(json.dumps({'url': u, 'status': 301, 'depth': depth, 'from': source, 'location': target, 'inferred': fam}) + '\n')
        return target

    def _trap(self, u):
        p = urlparse(u)
        if len(u) > 2000:
            return 'URL over 2,000 characters'
        if p.query and TRACKING.search(p.query):
            return 'tracking or session parameter'
        segs = [s for s in p.path.split('/') if s]
        if len(segs) > 12:
            return 'path more than 12 folders deep'
        if segs and max(Counter(segs).values()) >= 3:
            return 'repeating path (a link loop)'
        if p.query:
            k = p.netloc + p.path
            n = self.query_variants.get(k, 0)
            if n >= MAX_QUERY_VARIANTS:
                return f'more than {MAX_QUERY_VARIANTS} parameter variants of one page (faceted filters)'
            self.query_variants[k] = n + 1
        return None

    def _enqueue(self, url, depth, source=None):
        u = norm_url(url)
        if u in self.seen or len(self.seen) >= self.max_pages:
            return None
        if not self._own(u) or SKIP_EXT.search(urlparse(u).path):
            return None
        why = self._trap(u)
        if why:
            self.seen.add(u)
            self.trap_skips[why] += 1
            return None
        self.seen.add(u)
        target = self._inferred(u, depth, source)
        if target:
            return self._enqueue(target, depth, source)
        return self._page(u, depth, [], source)

    # ---- robots / sitemap ---------------------------------------------------------
    def parse_robots(self, response):
        self._alive()
        self.robots = {'status': response.status, 'text': response.text[:20000] if response.status == 200 else '',
                       'content_type': response.headers.get('Content-Type', b'').decode('latin1'), 'sitemaps': []}
        if response.status == 200:
            for line in response.text.splitlines():
                if line.lower().startswith('sitemap:'):
                    sm = line.split(':', 1)[1].strip()
                    self.robots['sitemaps'].append(sm)
                    yield Request(sm, callback=self.parse_sitemap, errback=self.sitemap_error, dont_filter=True, meta={'kind': 'sitemap', 'handle_httpstatus_list': ERR_STATUSES}, priority=90)

    def sitemap_error(self, failure):
        self._alive()
        u = failure.request.url
        if u not in [x['url'] for x in self.sitemaps]:
            self.sitemaps.append({'url': u, 'status': 0, 'urls': 0, 'lastmod': 0, 'index': False, 'error': type(failure.value).__name__})

    def parse_sitemap(self, response):
        self._alive()
        rec = {'url': response.url, 'status': response.status, 'urls': 0, 'lastmod': 0, 'index': False}
        rec['content_type'] = response.headers.get('Content-Type', b'').decode('latin1')
        raw = response.body
        if raw[:2] == b'\x1f\x8b':     # sitemap.xml.gz served as a file (not as Content-Encoding)
            try:
                raw = gzip.decompress(raw)
                rec['gzip'] = True
            except Exception:  # noqa: BLE001
                pass
        # An XSL stylesheet or a long comment can push the root tag well past the first few KB.
        if response.status == 200 and b'<urlset' not in raw[:20000] and b'<sitemapindex' not in raw[:20000]:
            rec['not_xml'] = True
        elif response.status == 200:
            body = re.sub(rb'xmlns="[^"]+"', b'', raw, count=1)
            sel = scrapy.Selector(text=body.decode('utf8', 'ignore'), type='xml')
            subs = sel.xpath('//sitemap/loc/text()').getall()
            if subs:
                rec['index'] = True
                for s in subs[:60]:
                    if s.strip() not in [x['url'] for x in self.sitemaps]:
                        yield Request(s.strip(), callback=self.parse_sitemap, errback=self.sitemap_error, dont_filter=True, meta={'kind': 'sitemap', 'handle_httpstatus_list': ERR_STATUSES}, priority=85)
            locs = sel.xpath('//url/loc/text()').getall()
            rec['urls'] = len(locs)
            rec['lastmod'] = len(sel.xpath('//url/lastmod').getall())
            for node in sel.xpath('//url')[:50000]:
                loc = (node.xpath('loc/text()').get() or '').strip()
                if not loc:
                    continue
                u = norm_url(loc)
                self.sitemap_urls.add(u)
                if self._own(u):
                    self.sitemap_paths.add(urlparse(u).path.rstrip('/') or '/')
                lm = parse_date(node.xpath('lastmod/text()').get())
                if lm:
                    self.lastmod[u] = lm
            # Record BEFORE yielding: a crawl that ends while this generator is
            # still being consumed must not lose the sitemap itself.
            if rec['url'] not in [x['url'] for x in self.sitemaps]:
                self.sitemaps.append(rec)
            # Seed the crawl from the sitemap so orphan pages are reachable.
            for loc in locs[: self.max_pages]:
                for r in self._enqueue_or_reuse(loc.strip()):
                    yield r
        if rec['url'] not in [x['url'] for x in self.sitemaps]:
            self.sitemaps.append(rec)

    def probe_error(self, failure):
        self.probes[failure.request.meta['probe']] = {'status': 0, 'error': type(failure.value).__name__}

    def parse_probe(self, response):
        name = response.meta['probe']
        self.probes[name] = {'status': response.status, 'location': response.headers.get('Location', b'').decode('latin1'),
                             'bytes': len(response.body), 'snippet': response.text[:300] if hasattr(response, 'text') and response.status == 200 else ''}

    # ---- pages ----------------------------------------------------------------------
    def on_error(self, failure):
        req = failure.request
        if req.meta.get('inferred_skip'):
            return
        self._alive()
        err = repr(failure.value)[:200]
        if req.meta.get('home_alt'):
            # A variant we guessed (www./apex, http) is not a page of the site: a missing www host is not a broken page.
            self.home_attempts.append({'url': req.url, 'error': err[:120]})
        else:
            self.pages_f.write(json.dumps({'url': req.url, 'status': 0, 'error': err, 'depth': req.meta.get('depth_'),
                                           'from': req.meta.get('from')}) + '\n')
        if 'robots.txt' in err:
            return
        self.err_streak += 1
        if self.err_streak >= 40:
            self.crawler.engine.close_spider(self, 'site stopped answering (40 failed requests in a row)')
            return
        # The home page did not answer at all: try its www/apex and http variants before giving up.
        if req.meta.get('home') is not None and self.html_count == 0 and self.home_alts:
            alt = norm_url(self.home_alts.pop(0))
            self.hosts.add(host_of(alt))
            self.seen.add(alt)
            r = self._page(alt, depth=0, chain=[])
            r.meta['home'], r.meta['home_alt'] = 0, True
            yield r
            p = urlparse(alt)
            yield from self._sitemap_requests(f'{p.scheme}://{p.netloc}')

    def _follow_redirect(self, target, meta):
        """Queue where a redirect (HTTP, meta refresh or a script) points. On the home page's own hops
        a move to another host (brand.com → brand.in, apex → shop.) brings that host into the crawl."""
        hop = meta.get('home')
        if hop is not None and hop < 5 and not self._own(target) and target.startswith('http'):
            self.hosts.add(host_of(target))
            self.moved_to = self.moved_to or host_of(target)
            p = urlparse(target)
            # The robots.txt and sitemaps that matter are the ones of the host the site really lives on.
            self.crawler.engine.crawl(Request(f'{p.scheme}://{p.netloc}/robots.txt', callback=self.parse_robots, dont_filter=True,
                                              meta={'kind': 'robots', 'handle_httpstatus_list': ERR_STATUSES}, priority=100))
            for r in self._sitemap_requests(f'{p.scheme}://{p.netloc}'):
                self.crawler.engine.crawl(r)
        if not self._own(target):
            return None
        r = self._enqueue(target, meta.get('depth_'), meta.get('from'))
        if r is not None and hop is not None:
            r.meta['home'] = hop + 1
        return r

    def _write(self, rec, meta):
        meta['_written'] = True
        self.pages_f.write(json.dumps(rec) + '\n')

    def parse_page(self, response):
        """One bad page (odd markup, a broken encoding) must never cost the crawl: it is recorded with
        the error and the crawl goes on."""
        self._alive()
        try:
            yield from self._parse_page(response)
        except Exception as e:  # noqa: BLE001
            if not response.meta.get('_written'):
                self.pages_f.write(json.dumps({'url': norm_url(response.url), 'status': response.status, 'parse_error': f'{type(e).__name__}: {str(e)[:160]}',
                                               'depth': response.meta.get('depth_'), 'from': response.meta.get('from')}) + '\n')

    def _parse_page(self, response):
        meta = response.meta
        self.err_streak = 0
        url = norm_url(response.url)
        status = response.status
        hdr = lambda k: response.headers.get(k, b'').decode('latin1')
        rec = {'url': url, 'status': status, 'depth': meta.get('depth_'), 'from': meta.get('from'),
               'ttfb_ms': int((meta.get('download_latency') or 0) * 1000), 'bytes': len(response.body),
               'headers': {k: hdr(k) for k in ['Content-Type', 'Server', 'X-Powered-By', 'Content-Encoding', 'Cache-Control',
                                               'Strict-Transport-Security', 'X-Content-Type-Options', 'Content-Security-Policy',
                                               'Referrer-Policy', 'X-Frame-Options', 'X-Robots-Tag', 'Last-Modified', 'Link',
                                               'Via', 'CF-Ray', 'X-Cache', 'X-Vercel-Id', 'X-Served-By', 'Age', 'Vary'] if hdr(k)}}
        if meta.get('raw_encoding'):
            rec['headers']['Content-Encoding'] = meta['raw_encoding']

        # A bot-protection challenge (Cloudflare "Just a moment…", Akamai, a CAPTCHA)
        # is recorded as blocked — never solved or worked around — and counts as a refusal.
        head = response.body[:6000].lower() if hasattr(response, 'body') else b''
        marked = status in (401, 403, 405, 429, 503) and any(m in head for m in CHALLENGE_MARKS)
        # Shopify's challenge answers 200 with its own page, or redirects to /__shopify…challenge: these
        # are not the site's pages and must never be audited as if they were (Kshetra: 150 of 337 records).
        shop = '__shopify' in response.url or '__shopify' in hdr('Location') or (status in (200, 400, 403, 429) and bool(re.search(rb'<title[^>]*>\s*(verify your browser|your connection needs to be verified|just a moment)', head)))
        if marked or shop:
            rec['blocked'] = 'bot challenge'
            self.challenged = getattr(self, 'challenged', 0) + 1
            self._write(rec, meta)
            # Slow right down when a site pushes back (never work around it); stop if it keeps doing so.
            for ext in getattr(self.crawler.extensions, 'middlewares', []):
                if type(ext).__name__ == 'AutoThrottle':
                    ext.mindelay = max(getattr(ext, 'mindelay', 0), 2.0)
            try:
                slot = self.crawler.engine.downloader.slots.get(urlparse(response.url).netloc)
                if slot:
                    slot.delay = max(slot.delay, 2.0)
            except Exception:  # noqa: BLE001
                pass
            if self.challenged >= 40:
                self.crawler.engine.close_spider(self, 'site serves a bot-protection challenge to crawlers')
            return
        if status in (429, 503):
            self.refusals += 1
            if self.refusals > 40:
                self.crawler.engine.close_spider(self, 'host keeps refusing (429/503)')
        # A firewall that answers 403 to every page without a recognisable challenge page (some Akamai and
        # custom WAF set-ups): stop politely once that is clear instead of collecting thousands of 403s.
        self.page_seen += 1
        if status in (401, 403):
            self.page_403 += 1
        if self.page_seen >= 25 and self.page_403 >= 0.9 * self.page_seen and self.html_count < 3:
            self._write(rec, meta)
            self.crawler.engine.close_spider(self, 'site refuses this crawler (403 on almost every page)')
            return
        if 300 <= status < 400:
            # Every URL is fetched ONCE. A redirect records where it points; its target is queued
            # like any other link. Chains are measured from this graph (lib/audits.js), so they do
            # not depend on fetch order.
            loc = hdr('Location')
            rec['location'] = urljoin(response.url, loc) if loc else ''
            self._write(rec, meta)
            self._learn(url, 'redirect', norm_url(rec['location']) if loc else '')
            self._progress()
            if loc:
                target = norm_url(rec['location'])
                r = self._follow_redirect(target, meta)
                if r:
                    yield r
            return

        ctype = hdr('Content-Type')
        # Some servers send HTML with no Content-Type (or a wrong one); the body decides then.
        sniff = response.body[:600].lstrip().lower()
        is_html = 'html' in ctype.lower() or (not ctype.strip() and sniff.startswith((b'<!doctype html', b'<html')))
        if status != 200 or not is_html:
            rec['content_type'] = ctype
            self._write(rec, meta)
            return
        if not hasattr(response, 'xpath'):
            response = HtmlResponse(url=response.url, body=response.body, encoding='utf-8', request=response.request)

        self.html_count += 1
        if meta.get('chain'):
            rec['redirected_from'] = meta['chain']
        sel = response
        g = lambda xp: (sel.xpath(xp).get() or '').strip()
        ga = lambda xp: [x.strip() for x in sel.xpath(xp).getall() if x and x.strip()]

        rec['title'] = ' '.join(ga('//head/title//text()'))
        rec['titles'] = len(sel.xpath('//head/title'))
        rec['meta_description'] = g('//meta[translate(@name,"DESCRIPTION","description")="description"]/@content')
        rec['meta_descriptions'] = len(sel.xpath('//meta[translate(@name,"DESCRIPTION","description")="description"]'))
        rec['meta_robots'] = g('//meta[translate(@name,"ROBOTS","robots")="robots"]/@content').lower()
        rec['canonicals'] = ga('//link[translate(@rel,"CANONICAL","canonical")="canonical"]/@href')
        rec['canonical'] = norm_url(urljoin(response.url, rec['canonicals'][0])) if rec['canonicals'] else ''
        rec['hreflang'] = [{'lang': l.attrib.get('hreflang'), 'href': l.attrib.get('href')} for l in sel.xpath('//link[@hreflang]')]
        rec['lang'] = g('/html/@lang')
        rec['charset'] = bool(sel.xpath('//meta[@charset] | //meta[translate(@http-equiv,"CONTENT-TYPE","content-type")="content-type"]'))
        rec['viewport'] = g('//meta[@name="viewport"]/@content')
        rec['generator'] = g('//meta[@name="generator"]/@content')
        rec['doctype'] = response.text.lstrip()[:15].lower().startswith('<!doctype')
        rec['og'] = {p: g(f'//meta[@property="og:{p}"]/@content') for p in ['title', 'description', 'image', 'type', 'url']}
        rec['twitter'] = {p: g(f'//meta[@name="twitter:{p}"]/@content') for p in ['card', 'title', 'image']}
        for h in range(1, 7):
            rec[f'h{h}'] = [' '.join(x.split()) for x in [text_of(n) for n in sel.xpath(f'//h{h}')] if x][:30]
        # The level is the tag's last character: an XHTML page names it '{http://www.w3.org/1999/xhtml}h2'.
        rec['heading_order'] = [int(str(n.root.tag)[-1]) for n in sel.xpath('//h1|//h2|//h3|//h4|//h5|//h6') if str(n.root.tag)[-1:].isdigit()][:200]
        # Pages that move the visitor on without an HTTP redirect: <meta http-equiv="refresh"> (old CMSs,
        # Wix/landing-page builders) or a script on an almost empty page. The target is crawled like a redirect.
        mr = g('//meta[translate(@http-equiv,"REFRESH","refresh")="refresh"]/@content')
        m = re.search(r'url\s*=\s*[\'"]?([^\'";\s]+)', mr, re.I)
        if m:
            rec['meta_refresh'] = norm_url(urljoin(response.url, m.group(1)))
        elif len(response.body) < 20000 and not sel.xpath('//body//a[@href]'):
            m = re.search(r'(?:window\.|document\.|top\.)?location(?:\.href)?\s*(?:=|\.replace\(|\.assign\()\s*[\'"]([^\'"]+)[\'"]', response.text)
            if m and not m.group(1).startswith(('#', 'javascript:')):
                rec['js_redirect'] = norm_url(urljoin(response.url, m.group(1)))

        # Body text (scripts/styles/nav/footer removed) → word count, duplicate hashes.
        body = sel.xpath('//body')
        texts = body.xpath('.//text()[not(ancestor::script) and not(ancestor::style) and not(ancestor::noscript) and not(ancestor::nav) and not(ancestor::footer) and not(ancestor::header)]').getall()
        words = re.findall(r"[A-Za-zÀ-ɏऀ-ॿ0-9']+", ' '.join(texts).lower())
        rec['words'] = len(words)
        rec['text_hash'] = hashlib.md5(' '.join(words).encode()).hexdigest() if words else ''
        rec['simhash'] = simhash([' '.join(words[i:i + 3]) for i in range(0, max(0, len(words) - 2))]) if len(words) > 30 else ''
        rec['text_sample'] = ' '.join(words[:120])

        # Links.
        links = []
        js_links = 0
        for a in sel.xpath('//a'):
            href = (a.attrib.get('href') or '').strip()
            anchor = ' '.join(text_of(a).split())[:120] or (a.attrib.get('aria-label') or a.xpath('.//img/@alt').get() or '').strip()[:120]
            if not href or href.startswith('#') or href.lower().startswith('javascript:'):
                if a.attrib.get('onclick') or href.lower().startswith('javascript:'):
                    js_links += 1
                continue
            if href.startswith(('mailto:', 'tel:', 'whatsapp:', 'sms:')):
                continue
            absu = norm_url(urljoin(response.url, href))
            internal = self._own(absu)
            links.append({'href': absu, 'anchor': anchor, 'rel': (a.attrib.get('rel') or '').lower(), 'internal': internal,
                          'in_nav': bool(a.xpath('ancestor::nav|ancestor::header')), 'generic': anchor.lower() in GENERIC_ANCHORS})
        nav = [l for l in links[:600] if l.get('in_nav')]
        own = [l for l in links[:600] if not l.get('in_nav')]
        if len(nav) >= 10:
            key = hashlib.md5(json.dumps([[l['href'], l['anchor']] for l in nav]).encode()).hexdigest()[:12]
            self.navsets.setdefault(key, nav)
            rec['nav_ref'] = key
            rec['links'] = own
        else:
            rec['links'] = links[:600]
        rec['js_links'] = js_links

        # Images.
        imgs = []
        for i in sel.xpath('//img'):
            src = i.attrib.get('src') or i.attrib.get('data-src') or ''
            imgs.append({'src': urljoin(response.url, src)[:300] if src else '', 'alt': (i.attrib.get('alt') or '')[:120] if i.attrib.get('alt') is not None else None, 'width': i.attrib.get('width'),
                         'height': i.attrib.get('height'), 'loading': i.attrib.get('loading'), 'srcset': bool(i.attrib.get('srcset')),
                         'in_picture': bool(i.xpath('ancestor::picture'))})
        # Defaults are left out (absent = None/False): same answers, smaller record.
        rec['images'] = [{k: v for k, v in i.items() if v not in (None, False, '')} | ({'alt': i['alt']} if i.get('alt') == '' else {}) for i in imgs[:300]]

        # Scripts & styles.
        scripts = []
        inline_js = 0
        for s in sel.xpath('//script'):
            src = s.attrib.get('src')
            t = (s.attrib.get('type') or '').lower()
            if src:
                scripts.append({'src': urljoin(response.url, src), 'async': 'async' in s.attrib, 'defer': 'defer' in s.attrib,
                                'module': t == 'module', 'in_head': bool(s.xpath('ancestor::head'))})
            elif t not in ('application/ld+json', 'application/json', 'text/template'):
                inline_js += len(s.xpath('string()').get() or '')
        rec['scripts'] = scripts[:150]
        rec['inline_js_bytes'] = inline_js
        rec['stylesheets'] = [{'href': urljoin(response.url, l.attrib.get('href', '')), 'media': l.attrib.get('media', ''), 'in_head': bool(l.xpath('ancestor::head'))}
                              for l in sel.xpath('//link[translate(@rel,"STYLESHEET","stylesheet")="stylesheet"]')][:80]
        rec['inline_css_bytes'] = sum(len(x) for x in sel.xpath('//style/text()').getall())
        rec['preloads'] = len(sel.xpath('//link[@rel="preload" or @rel="preconnect"]'))

        # Structured data.
        ld, ld_errors = [], []
        for raw in sel.xpath('//script[@type="application/ld+json"]/text()').getall():
            try:
                ld.append(json.loads(raw.strip()))
            except Exception as e:
                ld_errors.append(str(e)[:120])
        rec['jsonld'] = compact(ld[:20])
        rec['jsonld_errors'] = ld_errors
        rec['microdata'] = list({t for t in ga('//*[@itemtype]/@itemtype')})[:20]
        rec['rdfa'] = list({t for t in ga('//*[@typeof]/@typeof')})[:20]

        # Markup hygiene.
        ids = ga('//*[@id]/@id')
        rec['duplicate_ids'] = len(ids) - len(set(ids))
        rec['deprecated_tags'] = {t: len(sel.xpath(f'//{t}')) for t in DEPRECATED if sel.xpath(f'//{t}')}
        rec['dom_nodes'] = len(sel.xpath('//*'))
        rec['iframes'] = len(sel.xpath('//iframe'))
        rec['forms'] = len(sel.xpath('//form'))
        rec['mixed_content'] = len([u for u in ga('//img/@src|//script/@src|//link[translate(@rel,"STYLESHEET","stylesheet")="stylesheet"]/@href|//iframe/@src') if u.startswith('http://')]) if url.startswith('https://') else 0
        rec['tech_hints'] = [h for h, rx in [('wordpress', r'wp-content|wp-includes'), ('shopify', r'cdn\.shopify|Shopify\.theme'), ('nextjs', r'/_next/|__NEXT_DATA__'),
                                              ('nuxt', r'/_nuxt/|__NUXT__'), ('gatsby', r'___gatsby'), ('wix', r'wixstatic|wix\.com'), ('squarespace', r'squarespace'),
                                              ('webflow', r'webflow'), ('drupal', r'Drupal\.settings|/sites/default/'), ('magento', r'Magento_|/static/version\d+/|mage/cookies'),
                                              ('react', r'data-reactroot|react-dom'), ('angular', r'ng-version'), ('vue', r'data-v-[0-9a-f]{6}'),
                                              ('elementor', r'elementor'), ('divi', r'et_pb_'), ('gtm', r'googletagmanager\.com'), ('ga4', r'gtag\(|G-[A-Z0-9]{6,}'),
                                              ('cloudflare', r'cdn-cgi'), ('jquery', r'jquery')] if re.search(rx, response.text[:400000], re.I)]
        m = re.search(r'jquery[.-]?(\d+\.\d+(?:\.\d+)?)', response.text[:400000], re.I)
        rec['jquery_version'] = m.group(1) if m else ''
        self._write(rec, meta)
        self.pages_f.flush()
        self._learn(url, 'canonical', rec.get('canonical') or '')
        sh = self._shadow_of(url)
        if sh:
            st = self.shadows.setdefault(self._family(url), {'fetched': 0, 'self': 0, 'skipped': 0, 'of': sh})
            st['fetched'] += 1
            if rec.get('canonical') in ('', url):
                st['self'] += 1
        self._progress()
        for t in (rec.get('meta_refresh'), rec.get('js_redirect')):
            if t:
                r = self._follow_redirect(t, meta)
                if r:
                    yield r

        # Static asset headers (compression / caching), sampled once per asset.
        if self.mode == 'full':
            for a in [s['src'] for s in scripts[:6]] + [s['href'] for s in rec['stylesheets'][:4]] + [i['src'] for i in imgs[:4] if i['src']]:
                if a and a not in self.assets and len(self.assets) < 40 and a.startswith('http'):
                    self.assets[a] = None
                    # Asked for the way a browser fetches a sub-resource of the page, not as a page visit.
                    dest = 'script' if a in [s['src'] for s in scripts[:6]] else ('style' if a in [s['href'] for s in rec['stylesheets'][:4]] else 'image')
                    yield Request(a, callback=self.parse_asset, dont_filter=True, meta={'kind': 'asset', 'handle_httpstatus_all': True},
                                  headers={'Accept-Encoding': 'gzip, deflate, br', 'Accept': {'script': '*/*', 'style': 'text/css,*/*;q=0.1'}.get(dest, 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8'),
                                           'Sec-Fetch-Dest': dest, 'Sec-Fetch-Mode': 'no-cors', 'Sec-Fetch-Site': 'same-origin' if self._own(a) else 'cross-site',
                                           'Sec-Fetch-User': None, 'Upgrade-Insecure-Requests': None}, priority=5)

        # Follow internal links (BFS by depth via priority).
        d = (meta.get('depth_') if meta.get('depth_') is not None else 1) + 1
        for l in links:
            if l['internal'] and 'nofollow' not in l['rel']:
                r = self._enqueue(l['href'], d, url)
                if r:
                    yield r

    def _progress(self):
        # One line every 20 s, so a slow or rate-limited crawl is visible while it runs.
        if time.time() - self.last_progress < 20:
            return
        self.last_progress = time.time()
        print(json.dumps({'progress': self.html_count, 'queued': len(self.seen), 'rate_limited': self.rate_limited, 'inferred': self.inferred_count,
                          'seconds': round(time.time() - self.t0)}), flush=True)

    def parse_asset(self, response):
        self._alive()
        hdr = lambda k: response.headers.get(k, b'').decode('latin1')
        self.assets[response.url] = {'status': response.status, 'type': hdr('Content-Type'), 'encoding': response.meta.get('raw_encoding') or hdr('Content-Encoding'),
                                     'cache': hdr('Cache-Control'), 'bytes': len(response.body), 'third_party': not self._own(response.url)}

    def closed(self, reason):
        try:
            if self._loop is not None and self._loop.running:
                self._loop.stop()
        except Exception:  # noqa: BLE001
            pass
        self.pages_f.close()
        summary = {'start': self.start_url, 'host': self.root_host, 'hosts': sorted(self.hosts), 'moved_to': self.moved_to, 'trap_skips': dict(self.trap_skips), 'home_attempts': self.home_attempts,
                   'shadow_copies': {k: v for k, v in self.shadows.items() if v['skipped']},
                   'reason': reason, 'seconds': round(time.time() - self.t0, 1),
                   'html_pages': self.html_count, 'queued': len(self.seen), 'refusals': self.refusals, 'rate_limited': self.rate_limited, 'inferred_duplicates': self.inferred_count, 'duplicate_families': {k: {'fetched': v['n'], 'skipped': v['skipped'], 'kind': sorted(v['kinds'])} for k, v in self.families.items() if v['skipped']}, 'reused': self.reused, 'max_pages': self.max_pages, 'nav_sets': self.navsets, 'challenged': getattr(self, 'challenged', 0),
                   'robots': self.robots, 'sitemaps': self.sitemaps, 'sitemap_urls': sorted(self.sitemap_urls)[:20000],
                   'probes': self.probes, 'assets': {k: v for k, v in self.assets.items() if v}}
        tmp = os.path.join(self.out_dir, 'summary.json.tmp')
        with open(tmp, 'w') as f:
            json.dump(summary, f)
        os.replace(tmp, os.path.join(self.out_dir, 'summary.json'))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--url', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--max', type=int, default=300)
    ap.add_argument('--mode', default='full')
    ap.add_argument('--ua', default=DEFAULT_UA)
    ap.add_argument('--timeout', type=int, default=900)
    ap.add_argument('--prev', default=None, help='previous pages.jsonl for incremental reuse')
    ap.add_argument('--refresh-days', type=int, default=7)
    ap.add_argument('--refresh-pct', type=int, default=15)
    ap.add_argument('--seeds', default=None, help='JSON list of extra start URLs (links Chrome found on a JavaScript-built page)')
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    proc = CrawlerProcess(settings={
        'USER_AGENT': a.ua, 'ROBOTSTXT_OBEY': True, 'LOG_LEVEL': 'ERROR',
        # Paced like a person reading the site, not a load test: a new page every 0.4–1.2 s on average
        # (RANDOMIZE_DOWNLOAD_DELAY = 0.5–1.5 × 0.8 s, the gap Scrapy keeps between requests to one
        # site), at most 3 open at once (a reader with a few tabs), a longer reading pause every
        # 25–40 pages (HumanPace), AutoThrottle slowing down whenever the server does, and
        # PoliteBackoff honouring 429/503 + Retry-After. The old 0.2 s × 6 connections read as a bot.
        # CONCURRENT_REQUESTS is the downloader's whole intake: at 16, a dozen requests sat past the
        # pause gate in the site's queue, so a Retry-After or reading pause barely slowed anything.
        'CONCURRENT_REQUESTS': 4, 'CONCURRENT_REQUESTS_PER_DOMAIN': 3, 'DOWNLOAD_DELAY': float(os.environ.get('SP_CRAWL_DELAY') or 0.8), 'RANDOMIZE_DOWNLOAD_DELAY': True,
        'AUTOTHROTTLE_ENABLED': True, 'AUTOTHROTTLE_START_DELAY': 1.0, 'AUTOTHROTTLE_MAX_DELAY': 20, 'AUTOTHROTTLE_TARGET_CONCURRENCY': 1.5,
        'RETRY_ENABLED': True, 'RETRY_TIMES': 2, 'RETRY_HTTP_CODES': [500, 502, 504, 522, 524, 408],
        'DOWNLOAD_TIMEOUT': 30, 'DOWNLOAD_MAXSIZE': 15 * 1024 * 1024, 'CLOSESPIDER_TIMEOUT': a.timeout,
        'DOWNLOADER_MIDDLEWARES': {'__main__.PoliteBackoff': 560, '__main__.RawEncoding': 595},
        # The request a current Chrome on macOS sends when a person opens a page:
        # the user agent plus the headers that always accompany it (client hints,
        # Sec-Fetch navigation headers, language). Scrapy's referer middleware adds
        # the Referer between internal pages, as a browser does.
        'DEFAULT_REQUEST_HEADERS': {
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
            'Accept-Language': 'en-IN,en-GB;q=0.9,en-US;q=0.8,en;q=0.7', 'Accept-Encoding': 'gzip, deflate, br',
            'Upgrade-Insecure-Requests': '1', 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-User': '?1',
            'sec-ch-ua': f'"Google Chrome";v="{CHROME_MAJOR}", "Not?A_Brand";v="8", "Chromium";v="{CHROME_MAJOR}"', 'sec-ch-ua-mobile': '?0', 'sec-ch-ua-platform': '"macOS"'},
        'REFERER_ENABLED': True, 'REFERRER_POLICY': 'strict-origin-when-cross-origin',
        'COOKIES_ENABLED': True, 'TELNETCONSOLE_ENABLED': False, 'HTTPCACHE_ENABLED': False,
        'REDIRECT_ENABLED': True, 'METAREFRESH_ENABLED': False, 'REQUEST_FINGERPRINTER_IMPLEMENTATION': '2.7',
    })
    proc.crawl(SiteSpider, start_url=a.url, out_dir=a.out, max_pages=a.max, mode=a.mode, prev=a.prev, refresh_days=a.refresh_days, refresh_pct=a.refresh_pct, seeds=a.seeds)
    proc.start()
    print(json.dumps({'ok': True, 'out': a.out}))


if __name__ == '__main__':
    main()
