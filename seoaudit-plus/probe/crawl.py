#!/usr/bin/env python3
"""SEOAudit++ site crawler (Scrapy).

Crawls one site the way a search engine would see it WITHOUT JavaScript and
writes one JSON line per URL, plus a summary file. Everything the technical,
meta, schema, on-page, back-end and code audits measure from raw HTML comes
from here; the Selenium probe (render.py) adds what only a real browser sees.

Politeness is the anti-blocking strategy: robots.txt obeyed, AutoThrottle,
per-host concurrency capped, 429/503 honoured with back-off (Retry-After), and
the crawl stops early rather than hammering a host that keeps refusing.

usage: crawl.py --url URL --out DIR [--max 300] [--mode full|light] [--ua UA]
"""
import argparse, json, hashlib, os, re, sys, time, random
from urllib.parse import urljoin, urlparse, urlunparse, urldefrag

import scrapy
from scrapy.crawler import CrawlerProcess
from scrapy.http import Request

DEFAULT_UA = ('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 '
              '(KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36')
SKIP_EXT = re.compile(r'\.(jpe?g|png|gif|webp|avif|svg|ico|pdf|zip|rar|gz|mp4|mp3|mov|avi|woff2?|ttf|eot|css|js|xml|json|txt|docx?|xlsx?|pptx?)(\?|$)', re.I)
DEPRECATED = ['font', 'center', 'marquee', 'blink', 'frameset', 'frame', 'strike', 'big', 'tt']
# robots.txt / sitemaps follow redirects (apex → www) as Googlebot does; error codes are kept.
ERR_STATUSES = [400, 401, 403, 404, 405, 410, 429, 451, 500, 502, 503, 504, 520, 521, 522, 524]
GENERIC_ANCHORS = {'click here', 'read more', 'learn more', 'here', 'more', 'link', 'this', 'details', 'know more', 'view more', 'continue'}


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
    """429/503 = "slow down", never "broken". Re-queue the request, double the
    per-host delay (or honour Retry-After), and give up after 4 tries — the
    URL is then reported as rate-limited (unverified), not as an error."""
    def __init__(self, crawler):
        self.crawler = crawler

    @classmethod
    def from_crawler(cls, crawler):
        return cls(crawler)

    def process_response(self, request, response, spider=None):
        if response.status not in (429, 503):
            return response
        tries = request.meta.get('backoff', 0)
        if tries >= 4:
            return response
        ra = response.headers.get('Retry-After', b'').decode('latin1').strip()
        wait = float(ra) if ra.replace('.', '', 1).isdigit() else 0
        try:
            slots = self.crawler.engine.downloader.slots
            key = request.meta.get('download_slot') or urlparse(request.url).netloc
            slot = slots.get(key)
            if slot:
                slot.delay = min(30.0, max(slot.delay * 2, wait, 3.0))
        except Exception:
            pass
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
    name = 'seoaudit'
    handle_httpstatus_all = True

    def __init__(self, start_url, out_dir, max_pages=300, mode='full', prev=None, refresh_days=7, refresh_pct=15, urls=None, **kw):
        super().__init__(**kw)
        self.url_list = []
        if urls and os.path.exists(urls):
            with open(urls) as f:
                self.url_list = [norm_url(u.strip()) for u in f if u.strip().startswith('http')][:500]
        if mode == 'list':
            max_pages = len(self.url_list) or 1
        self.start_url = norm_url(start_url if re.match(r'^https?://', start_url) else 'https://' + start_url)
        self.root_host = host_of(self.start_url)
        self.out_dir = out_dir
        # 0 = the whole site: every sitemap URL plus every page reachable by links
        # (hard ceiling 10,000 so a faceted site cannot run away).
        self.max_pages = int(max_pages) if int(max_pages) > 0 else 10000
        # Incremental: pages from the previous crawl whose sitemap <lastmod> is
        # older than that crawl are reused instead of re-fetched.
        self.prev, self.prev_t, self.reused = {}, None, 0
        self.prev_redirects, self.reused_redirects = {}, 0
        self.status_of = {}   # url → status of the record already written (fetched or reused)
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
                        elif r.get('url') and r.get('status') in (301, 302, 303, 307, 308) and r.get('location'):
                            # Redirects were ~30% of a refresh's requests: reused under the same
                            # policy as pages (≤ refresh_days old, a rotating sample re-checked).
                            self.prev_redirects[r['url']] = r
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
        """Reuse the previous crawl's pages under the rolling-refresh policy.

        Pass 1 marks every reusable page and redirect as seen and writes its record;
        pass 2 follows the reused pages' internal links (own + navigation), so a URL
        reachable only from reused pages — a new page, a broken link, a new redirect —
        is still crawled. Pass 2 runs after pass 1 so a link to another reusable page
        never turns into a re-fetch."""
        if not self.prev or not self.prev_t or (time.time() - self.prev_t) > self.refresh_days * 86400:
            return
        reused_pages = []
        for u, old in self.prev.items():
            if u == self.start_url or u in self.seen or len(self.seen) >= self.max_pages or host_of(u) != self.root_host:
                continue
            bucket = int(hashlib.md5(f'{u}|{self.rot}'.encode()).hexdigest()[:4], 16) % 100
            if bucket < self.refresh_pct:
                continue                                   # this run's rotating sample: re-fetch
            self.seen.add(u)
            self.html_count += 1
            self.reused += 1
            self.status_of[u] = 200
            reused_pages.append(old)
            self.pages_f.write(json.dumps(dict(old, reused=True)) + '\n')
        for u, old in self.prev_redirects.items():
            if u == self.start_url or u in self.seen or len(self.seen) >= self.max_pages or host_of(u) != self.root_host:
                continue
            bucket = int(hashlib.md5(f'{u}|{self.rot}'.encode()).hexdigest()[:4], 16) % 100
            if bucket < self.refresh_pct:
                continue
            self.seen.add(u)
            self.reused_redirects += 1
            self.pages_f.write(json.dumps(dict(old, reused=True)) + '\n')
            # The redirect's target is still crawled (or reused) like any other page.
            self.status_of[u] = old.get('status')
            tgt = norm_url(old['location'])
            if host_of(tgt) == self.root_host:
                r = self._enqueue(tgt, old.get('depth'), old.get('from'))
                if r:
                    yield r
        for old in reused_pages:
            d = (old.get('depth') if old.get('depth') is not None else 1) + 1
            for l in (self.navsets.get(old.get('nav_ref')) or []) + (old.get('links') or []):
                if l.get('internal') and 'nofollow' not in (l.get('rel') or ''):
                    r = self._enqueue(l['href'], d, old['url'])
                    if r:
                        yield r

    def _seed(self):
        p = urlparse(self.start_url)
        base = f'{p.scheme}://{p.netloc}'
        if self.mode == 'list':
            # Fix verification / priority-URL checks: exactly these URLs, no link
            # following, no sitemaps — same request headers and pacing as a crawl.
            yield Request(base + '/robots.txt', callback=self.parse_robots, dont_filter=True, meta={'kind': 'robots', 'handle_httpstatus_list': ERR_STATUSES}, priority=100)
            for u in self.url_list:
                self.seen.add(u)
                yield self._page(u, depth=0, chain=[])
            return
        self.seen.add(self.start_url)
        yield from self._rolling_reuse()
        yield Request(base + '/robots.txt', callback=self.parse_robots, dont_filter=True, meta={'kind': 'robots', 'handle_httpstatus_list': ERR_STATUSES}, priority=100)
        yield self._page(self.start_url, depth=0, chain=[])
        # Sitemaps in every mode: sites that build their links with JavaScript
        # (nothing to follow in the raw HTML) are still reachable through them.
        for path in ['/sitemap.xml', '/sitemap_index.xml']:
            yield Request(base + path, callback=self.parse_sitemap, dont_filter=True, meta={'kind': 'sitemap', 'handle_httpstatus_list': ERR_STATUSES}, priority=90)
        if self.mode == 'full':
            # Host / protocol variants: do they all consolidate on one URL?
            apex = self.root_host
            for v in [f'http://{apex}/', f'http://www.{apex}/', f'https://{apex}/', f'https://www.{apex}/']:
                yield Request(v, callback=self.parse_probe, errback=self.probe_error, dont_filter=True, meta={'dont_redirect': True, 'probe': 'variant:' + v, 'handle_httpstatus_all': True}, priority=80)
            # Soft-404: a URL that cannot exist must not answer 200.
            yield Request(base + '/seoaudit-check-%d-does-not-exist' % random.randint(10000, 99999), callback=self.parse_probe, errback=self.probe_error, dont_filter=True,
                          meta={'dont_redirect': True, 'handle_httpstatus_all': True, 'probe': 'soft404'}, priority=80)
            for path, name in [('/wp-json/wp/v2/users', 'wp_users'), ('/xmlrpc.php', 'xmlrpc'), ('/?author=1', 'author_enum'),
                               ('/feed/', 'feed'), ('/llms.txt', 'llms_txt'), ('/.well-known/security.txt', 'security_txt')]:
                yield Request(base + path, callback=self.parse_probe, errback=self.probe_error, dont_filter=True, meta={'dont_redirect': True, 'handle_httpstatus_all': True, 'probe': name}, priority=70)

    def _page(self, url, depth, chain, source=None):
        return Request(url, callback=self.parse_page, errback=self.on_error, dont_filter=True,
                       meta={'dont_redirect': True, 'handle_httpstatus_all': True, 'depth_': depth, 'chain': chain, 'from': source, 'kind': 'page'},
                       priority=max(0, 50 - (depth if depth is not None else 5)))   # sitemap-only pages have no link depth

    def _enqueue_or_reuse(self, url):
        u = norm_url(url)
        old = self.prev.get(u)
        lm = self.lastmod.get(u)
        if old and lm and self.prev_t and lm < self.prev_t and u not in self.seen and len(self.seen) < self.max_pages and host_of(u) == self.root_host:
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

    def _enqueue(self, url, depth, source=None):
        u = norm_url(url)
        if u in self.seen or len(self.seen) >= self.max_pages:
            return None
        if host_of(u) != self.root_host or SKIP_EXT.search(urlparse(u).path):
            return None
        self.seen.add(u)
        return self._page(u, depth, [], source)

    # ---- robots / sitemap ---------------------------------------------------------
    def parse_robots(self, response):
        self.robots = {'status': response.status, 'text': response.text[:20000] if response.status == 200 else '',
                       'content_type': response.headers.get('Content-Type', b'').decode('latin1'), 'sitemaps': []}
        if response.status == 200:
            for line in response.text.splitlines():
                if line.lower().startswith('sitemap:'):
                    sm = line.split(':', 1)[1].strip()
                    self.robots['sitemaps'].append(sm)
                    if self.mode == 'list':
                        continue
                    yield Request(sm, callback=self.parse_sitemap, errback=self.sitemap_error, dont_filter=True, meta={'kind': 'sitemap', 'handle_httpstatus_list': ERR_STATUSES}, priority=90)

    def sitemap_error(self, failure):
        u = failure.request.url
        if u not in [x['url'] for x in self.sitemaps]:
            self.sitemaps.append({'url': u, 'status': 0, 'urls': 0, 'lastmod': 0, 'index': False, 'error': type(failure.value).__name__})

    def parse_sitemap(self, response):
        rec = {'url': response.url, 'status': response.status, 'urls': 0, 'lastmod': 0, 'index': False}
        rec['content_type'] = response.headers.get('Content-Type', b'').decode('latin1')
        if response.status == 200 and b'<urlset' not in response.body[:3000] and b'<sitemapindex' not in response.body[:3000]:
            rec['not_xml'] = True
        elif response.status == 200:
            body = re.sub(rb'xmlns="[^"]+"', b'', response.body, count=1)
            sel = scrapy.Selector(text=body.decode('utf8', 'ignore'), type='xml')
            subs = sel.xpath('//sitemap/loc/text()').getall()
            if subs:
                rec['index'] = True
                for s in subs[:60]:
                    if s.strip() not in [x['url'] for x in self.sitemaps]:
                        yield Request(s.strip(), callback=self.parse_sitemap, dont_filter=True, meta={'kind': 'sitemap', 'handle_httpstatus_list': ERR_STATUSES}, priority=85)
            locs = sel.xpath('//url/loc/text()').getall()
            rec['urls'] = len(locs)
            rec['lastmod'] = len(sel.xpath('//url/lastmod').getall())
            for node in sel.xpath('//url')[:50000]:
                loc = (node.xpath('loc/text()').get() or '').strip()
                if not loc:
                    continue
                u = norm_url(loc)
                self.sitemap_urls.add(u)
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
        self.pages_f.write(json.dumps({'url': req.url, 'status': 0, 'error': repr(failure.value)[:200], 'depth': req.meta.get('depth_'),
                                       'from': req.meta.get('from')}) + '\n')

    def parse_page(self, response):
        meta = response.meta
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
        marked = status in (403, 503) and (b'cf-chl' in head or b'just a moment' in head or b'attention required' in head or b'captcha' in head or b'access denied' in head)
        # Shopify's challenge answers 200 with its own page, or redirects to /__shopify…challenge: these
        # are not the site's pages and must never be audited as if they were (Kshetra: 150 of 337 records).
        shop = '__shopify' in response.url or '__shopify' in hdr('Location') or (status in (200, 400, 403, 429) and bool(re.search(rb'<title[^>]*>\s*(verify your browser|your connection needs to be verified|just a moment)', head)))
        if marked or shop:
            rec['blocked'] = 'bot challenge'
            self.challenged = getattr(self, 'challenged', 0) + 1
            self.pages_f.write(json.dumps(rec) + '\n')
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
        if 300 <= status < 400:
            # Every URL is fetched ONCE. A redirect records where it points; its target is
            # queued like any other link (or skipped if already crawled/queued). Redirect
            # CHAINS are measured afterwards from this graph of Locations (lib/audits.js),
            # so they do not depend on fetch order or on which records were reused.
            loc = hdr('Location')
            rec['location'] = urljoin(response.url, loc) if loc else ''
            self.status_of[url] = status
            self.pages_f.write(json.dumps(rec) + '\n')
            if loc:
                target = norm_url(rec['location'])
                if host_of(target) == self.root_host:
                    r = self._enqueue(target, meta.get('depth_'), meta.get('from'))
                    if r:
                        yield r
            return

        ctype = hdr('Content-Type')
        if status != 200 or 'html' not in ctype.lower():
            rec['content_type'] = ctype
            self.pages_f.write(json.dumps(rec) + '\n')
            return

        self.html_count += 1
        self.status_of[url] = 200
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
        rec['heading_order'] = [int(n.root.tag[1]) for n in sel.xpath('//h1|//h2|//h3|//h4|//h5|//h6')][:200]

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
            internal = host_of(absu) == self.root_host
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
        self.pages_f.write(json.dumps(rec) + '\n')
        self.pages_f.flush()

        # Static asset headers (compression / caching), sampled once per asset.
        if self.mode == 'full':
            for a in [s['src'] for s in scripts[:6]] + [s['href'] for s in rec['stylesheets'][:4]] + [i['src'] for i in imgs[:4] if i['src']]:
                if a and a not in self.assets and len(self.assets) < 40 and a.startswith('http'):
                    self.assets[a] = None
                    yield Request(a, callback=self.parse_asset, dont_filter=True, meta={'kind': 'asset', 'handle_httpstatus_all': True},
                                  headers={'Accept-Encoding': 'gzip, deflate, br'}, priority=5)

        # Follow internal links (BFS by depth via priority).
        d = (meta.get('depth_') if meta.get('depth_') is not None else 1) + 1
        for l in links:
            if l['internal'] and 'nofollow' not in l['rel']:
                r = self._enqueue(l['href'], d, url)
                if r:
                    yield r

    def parse_asset(self, response):
        hdr = lambda k: response.headers.get(k, b'').decode('latin1')
        self.assets[response.url] = {'status': response.status, 'type': hdr('Content-Type'), 'encoding': response.meta.get('raw_encoding') or hdr('Content-Encoding'),
                                     'cache': hdr('Cache-Control'), 'bytes': len(response.body), 'third_party': host_of(response.url) != self.root_host}

    def closed(self, reason):
        self.pages_f.close()
        summary = {'start': self.start_url, 'host': self.root_host, 'reason': reason, 'seconds': round(time.time() - self.t0, 1),
                   'html_pages': self.html_count, 'queued': len(self.seen), 'refusals': self.refusals, 'reused': self.reused, 'reused_redirects': self.reused_redirects, 'max_pages': self.max_pages, 'nav_sets': self.navsets, 'challenged': getattr(self, 'challenged', 0),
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
    ap.add_argument('--urls', default=None, help='list mode: a file of URLs to fetch (no link following)')
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    proc = CrawlerProcess(settings={
        'USER_AGENT': a.ua, 'ROBOTSTXT_OBEY': True, 'LOG_LEVEL': 'ERROR',
        # Full-site crawls run wider, still polite: AutoThrottle adapts to the
        # server's latency and the PoliteBackoff middleware honours 429/503.
        # Pacing like a reader, not a load test: ≤ 6 parallel requests per site,
        # a randomised 0.2–0.6 s gap per connection (RANDOMIZE_DOWNLOAD_DELAY
        # = 0.5–1.5 × 0.4 s), AutoThrottle slowing down whenever the server does,
        # and PoliteBackoff honouring 429/503 + Retry-After.
        # The floor gap between requests sets the top speed: 0.4 s capped a full crawl at
        # ~1.9 pages/s measured (a 1,000-request refresh = 9+ min). A fast server (≤ 150 ms)
        # is read at up to ~5 pages/s; AutoThrottle stretches the gap as soon as the
        # server's latency rises (gap ≥ latency ÷ target), and PoliteBackoff halves the
        # pace on any 429/503 — the site always sets the pace, never the crawler.
        'CONCURRENT_REQUESTS': 16, 'CONCURRENT_REQUESTS_PER_DOMAIN': 6 if a.max == 0 else 4,
        'DOWNLOAD_DELAY': float(os.environ.get('SP_CRAWL_DELAY') or (0.2 if a.max == 0 else 0.4)), 'RANDOMIZE_DOWNLOAD_DELAY': True,
        'AUTOTHROTTLE_ENABLED': True, 'AUTOTHROTTLE_START_DELAY': 0.5, 'AUTOTHROTTLE_MAX_DELAY': 20,
        'AUTOTHROTTLE_TARGET_CONCURRENCY': float(os.environ.get('SP_CRAWL_TARGET') or (4.0 if a.max == 0 else 2.0)),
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
            'sec-ch-ua': '"Google Chrome";v="141", "Not?A_Brand";v="8", "Chromium";v="141"', 'sec-ch-ua-mobile': '?0', 'sec-ch-ua-platform': '"macOS"'},
        'REFERER_ENABLED': True, 'REFERRER_POLICY': 'strict-origin-when-cross-origin',
        'COOKIES_ENABLED': True, 'TELNETCONSOLE_ENABLED': False, 'HTTPCACHE_ENABLED': False,
        'REDIRECT_ENABLED': True, 'METAREFRESH_ENABLED': False, 'REQUEST_FINGERPRINTER_IMPLEMENTATION': '2.7',
    })
    proc.crawl(SiteSpider, start_url=a.url, out_dir=a.out, max_pages=a.max, mode=a.mode, prev=a.prev, refresh_days=a.refresh_days, refresh_pct=a.refresh_pct, urls=a.urls)
    proc.start()
    print(json.dumps({'ok': True, 'out': a.out}))


if __name__ == '__main__':
    main()
