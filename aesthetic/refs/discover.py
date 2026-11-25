#!/usr/bin/env python3
"""Aesthetic+ reference-corpus discovery.

Assembles the 50-60 sites the brief asks for — the category's market leaders,
the global leaders, the award winners, the sites the design press singles out,
the galleries that LIST award-winning work, European brands, and the developer
sources — using Scrapy for everything that renders server-side and Selenium for
the galleries that do not.

Nothing here is a stored list of "good websites". These are the routes to what
is winning now, re-walked every run, so a corpus assembled in March and one
assembled in September are different corpora.

Politeness is not optional: ROBOTSTXT_OBEY is on, AutoThrottle is on, and a
source that disallows us is recorded as skipped rather than worked around.

    discover.py --category "premium furniture retail" --brand "X" --out refs.json
                [--target 55] [--deadline 420] [--competitors a.com,b.com]
"""
import argparse
import json
import os
import re
import sys
import time
from urllib.parse import urlparse, urljoin, parse_qs, quote_plus

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(os.path.dirname(HERE), 'probe'))
import netwait   # noqa: E402
# The pop-up closer, injected after EVERY navigation: a page load discards it.
POPUPS_JS = open(os.path.join(os.path.dirname(HERE), 'probe', 'popups.js'), encoding='utf-8').read()
import sources as SRC   # noqa: E402

UA = ('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) '
      'Chrome/152.0.0.0 Safari/537.36')

MULTI_TLD = ('.co.uk', '.co.in', '.com.au', '.co.jp', '.com.br', '.co.nz', '.com.sg', '.co.za',
             '.com.mx', '.co.kr', '.com.tr', '.org.uk', '.ac.uk', '.gov.uk')


def emit(**kw):
    try:
        sys.stdout.write(json.dumps(kw, default=str) + '\n')
        sys.stdout.flush()
    except Exception:
        pass


def registrable(host):
    h = (host or '').lower().strip().lstrip('.')
    if h.startswith('www.'):
        h = h[4:]
    for t in MULTI_TLD:
        if h.endswith(t):
            parts = h[:-len(t)].split('.')
            return (parts[-1] + t) if parts and parts[-1] else h
    parts = h.split('.')
    return '.'.join(parts[-2:]) if len(parts) >= 2 else h


def is_infra(host):
    r = registrable(host)
    return r in SRC.INFRA or any(r == i or r.endswith('.' + i) for i in SRC.INFRA)


def clean_url(u, base=None):
    """Absolute, http(s), no fragment, no tracking — or None."""
    if not u:
        return None
    u = u.strip()
    if base:
        u = urljoin(base, u)
    try:
        p = urlparse(u)
    except Exception:
        return None
    if p.scheme not in ('http', 'https') or not p.netloc:
        return None
    if re.search(r'\.(jpe?g|png|gif|svg|webp|pdf|zip|mp4|css|js)(\?|$)', p.path or '', re.I):
        return None
    return '%s://%s%s' % (p.scheme, p.netloc, p.path or '/')


LISTICLE_TITLE = re.compile(r'(\b\d{1,2}\s+best\b|\bbest\s+\d|\btop\s+\d|\bbest\b.*\b(brands|companies|websites|of\s+20)|'
                            r'\breview(s|ed)?\b|\bcomparison\b|\bvs\.?\b|\bbuying guide\b|\branking\b|\blist of\b)', re.I)
# Publishers, marketplaces and review sites: useful as a ROUTE to brands, never
# a reference themselves.
EDITORIAL = re.compile(r'(news|times|post|magazine|review|guide|blog|wiki|rank|list|best|top\d|compare|'
                       r'digit|gadget|tech|wheels|autocar|cnet|zdnet|verge|wired|forbes|business|'
                       r'medium|quora|hub|insider|today|daily|weekly|journal|report)', re.I)


def looks_editorial(host, title):
    r = registrable(host)
    name = r.split('.')[0]
    return bool(LISTICLE_TITLE.search(title or '') or EDITORIAL.search(name))


def unwrap(u, param):
    """Search engines wrap results in a redirect (DuckDuckGo's uddg=…)."""
    try:
        q = parse_qs(urlparse(u).query)
        if param in q and q[param]:
            return q[param][0]
    except Exception:
        pass
    return u


# =========================================================== Scrapy layer ====
def run_static(jobs, deadline, out_list, stats):
    """One Scrapy process over every static source. Returns nothing; appends to
    out_list. Scrapy owns the reactor, so this runs once, in this process."""
    try:
        import scrapy
        from scrapy.crawler import CrawlerProcess
    except Exception as e:
        stats['scrapyError'] = str(e)[:200]
        emit(type='warn', text='Scrapy unavailable: %s' % str(e)[:150])
        return

    started = time.time()

    class RefSpider(scrapy.Spider):
        name = 'aesthetic_refs'
        custom_settings = {
            'ROBOTSTXT_OBEY': True,
            'USER_AGENT': UA,
            'CONCURRENT_REQUESTS': 8,
            'CONCURRENT_REQUESTS_PER_DOMAIN': 1,
            'DOWNLOAD_DELAY': 0.8,
            'RANDOMIZE_DOWNLOAD_DELAY': True,
            'DOWNLOAD_TIMEOUT': 20,
            'RETRY_TIMES': 1,
            'AUTOTHROTTLE_ENABLED': True,
            'AUTOTHROTTLE_TARGET_CONCURRENCY': 2.0,
            'COOKIES_ENABLED': False,
            'LOG_LEVEL': os.environ.get('AP_SCRAPY_LOG', 'ERROR'),
            'DEPTH_LIMIT': 2,
            'DNS_TIMEOUT': 10,
            'REDIRECT_MAX_TIMES': 4,
            'HTTPERROR_ALLOW_ALL': False,
            'DEFAULT_REQUEST_HEADERS': {
                'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                'Accept-Language': 'en-GB,en;q=0.9',
            },
        }

        # Scrapy 2.13 replaced start_requests() with an async start(). On
        # 2.13+ a spider that defines only start_requests() silently yields
        # NOTHING — the default start() reads start_urls, which is empty, and
        # the crawl "finishes" in two seconds having fetched nothing at all.
        # Both are defined so this works either side of that change.
        async def start(self):
            for j in jobs:
                yield scrapy.Request(j['url'], callback=self.parse_index, errback=self.failed,
                                     meta={'job': j, 'download_slot': j['src']['name'],
                                           'download_timeout': 25},
                                     dont_filter=True)

        def start_requests(self):
            for j in jobs:
                yield scrapy.Request(j['url'], callback=self.parse_index, errback=self.failed,
                                     meta={'job': j}, dont_filter=True)

        def failed(self, failure):
            job = failure.request.meta.get('job', {})
            stats.setdefault('failures', []).append(
                {'source': (job.get('src') or {}).get('name'), 'class': job.get('class'),
                 'url': failure.request.url[:160], 'why': str(failure.value).split(chr(10))[0][:140]})

        def parse_index(self, response):
            if time.time() - started > deadline:
                return
            job = response.meta['job']
            src = job['src']
            got = 0
            for a in response.css(src['link']):
                href = a.attrib.get('href')
                title = ' '.join(a.css('::text').getall()).strip()[:140]
                if not href:
                    continue
                if src.get('redirect_param'):
                    href = unwrap(urljoin(response.url, href), src['redirect_param'])
                u = clean_url(href, response.url)
                if not u:
                    continue
                host = urlparse(u).netloc
                if src.get('detail'):
                    # A gallery listing: the href is the gallery's own page about
                    # the site, so open it to find the site itself.
                    if got >= 22:
                        break
                    got += 1
                    yield scrapy.Request(u, callback=self.parse_detail, errback=self.failed,
                                         meta={'job': job, 'title': title}, dont_filter=True)
                    continue
                if src.get('keep_host'):
                    # GitHub/Codrops: the repository or article IS the reference.
                    out_list.append(self.item(job, u, title, host_ok=True))
                    got += 1
                elif is_infra(host):
                    continue
                elif src['class'] == 'search' and looks_editorial(host, title) and response.meta.get('depth', 0) < 1:
                    # A "10 best …" article: the brands are INSIDE it.
                    if stats.get('listicles', 0) < 14:
                        stats['listicles'] = stats.get('listicles', 0) + 1
                        got += 1
                        yield scrapy.Request(u, callback=self.parse_listicle, errback=self.failed,
                                             meta={'job': job, 'from': title}, dont_filter=True)
                else:
                    out_list.append(self.item(job, u, title))
                    got += 1
                if got >= 30:
                    break
            stats.setdefault('perSource', {}).setdefault(src['name'], 0)
            stats['perSource'][src['name']] += got

        def parse_listicle(self, response):
            """Harvest the brands a "best of" article actually names."""
            job = response.meta['job']
            host_self = registrable(urlparse(response.url).netloc)
            article = response.css('article, main, .entry-content, .post-content') or response
            seen, taken = set(), 0
            for a in article.css('a[href^="http"]'):
                if taken >= 10:
                    break
                u = clean_url(a.attrib.get('href'), response.url)
                if not u:
                    continue
                host = registrable(urlparse(u).netloc)
                if not host or host == host_self or host in seen or is_infra(host):
                    continue
                text = ' '.join(a.css('::text').getall()).strip()[:100]
                if looks_editorial(host, text):
                    continue
                # A brand link in a listicle is usually the brand's own name,
                # and the name is usually the domain: that agreement is the
                # signal that separates a brand link from an affiliate link.
                name = host.split('.')[0].replace('-', '')
                if text and name and name[:5] not in text.lower().replace(' ', '')[:60] and len(text) > 40:
                    continue
                seen.add(host)
                taken += 1
                out_list.append({'url': u, 'host': urlparse(u).netloc.lower(), 'title': text or host,
                                 'class': job.get('class') or 'leader', 'source': 'listicle',
                                 'why': 'named in "%s"' % (response.meta.get('from') or 'a category round-up')[:80],
                                 'award': '', 'region': '', 'query': job.get('query', ''), 'devHost': False})
            stats['listicleBrands'] = stats.get('listicleBrands', 0) + taken

        def parse_detail(self, response):
            job = response.meta['job']
            src = job['src']
            title = response.meta.get('title') or (response.css('title::text').get() or '').strip()[:140]
            for a in response.css(src.get('detail_link') or 'a[href^="http"]'):
                u = clean_url(a.attrib.get('href'), response.url)
                if not u:
                    continue
                if is_infra(urlparse(u).netloc):
                    continue
                out_list.append(self.item(job, u, title))
                return
            # No explicit "visit site" control: take the first off-site link.
            for a in response.css('a[href^="http"]'):
                u = clean_url(a.attrib.get('href'), response.url)
                if u and not is_infra(urlparse(u).netloc):
                    out_list.append(self.item(job, u, title))
                    return

        @staticmethod
        def item(job, url, title, host_ok=False):
            src = job['src']
            return {'url': url, 'host': urlparse(url).netloc.lower(), 'title': title,
                    'class': job.get('class') or src.get('class') or 'other',
                    'source': src['name'], 'why': job.get('why') or src.get('why') or job.get('query') or '',
                    'award': src.get('class') == 'award' and (src.get('why') or src['name']) or '',
                    'region': src.get('region') or '', 'query': job.get('query', ''), 'devHost': host_ok}

    try:
        proc = CrawlerProcess(settings={'LOG_LEVEL': os.environ.get('AP_SCRAPY_LOG', 'ERROR'), 'TELNETCONSOLE_ENABLED': False})
        proc.crawl(RefSpider)
        proc.start()            # blocks until every spider is finished
    except Exception as e:
        stats['scrapyError'] = str(e)[:250]
        emit(type='warn', text='Scrapy run failed: %s' % str(e)[:180])


# ========================================================= Selenium layer ====
def run_search(b, queries, deadline, out_list, stats):
    """The market-leader and global-leader classes, in a real browser.

    A result that is a REVIEW ARTICLE ("10 best … brands") is not a reference —
    the brands inside it are — so the article is opened and its outbound brand
    links harvested. A result that is already a brand site is taken as it is.
    """
    started = time.time()
    for src in SRC.SEARCH:
        for q in queries:
            if time.time() - started > deadline:
                stats.setdefault('searchSkipped', []).append(q['q'])
                continue
            url = src['url'].replace('{q}', quote_plus(q['q']))
            try:
                b.goto(url)
                b.settle(max_wait=5.0)
                try:
                    b.js(POPUPS_JS)   # a navigation discards what was injected before it
                    b.js('window.__wtPopups && window.__wtPopups("load","close")')
                except Exception:
                    pass
                rows = b.js("""
                  return Array.prototype.slice.call(document.querySelectorAll(arguments[0]), 0, 30)
                    .map(function(a){ return { href: a.href, text: (a.innerText||'').replace(/\s+/g,' ').trim().slice(0,140) }; })
                    .filter(function(x){ return /^https?:/.test(x.href); });
                """, src['results'], default=[]) or []
                taken, listicles = 0, []
                for r in rows[:src.get('limit', 12)]:
                    u = clean_url(r.get('href'))
                    if not u:
                        continue
                    host = urlparse(u).netloc
                    if is_infra(host):
                        continue
                    if looks_editorial(host, r.get('text') or ''):
                        if len(listicles) < 3:
                            listicles.append((u, r.get('text') or ''))
                        continue
                    out_list.append({'url': u, 'host': host.lower(), 'title': (r.get('text') or '')[:140],
                                     'class': q['class'], 'source': 'search', 'why': 'ranks for "%s"' % q['q'][:70],
                                     'award': '', 'region': '', 'query': q['q'], 'devHost': False})
                    taken += 1
                for lu, ltitle in listicles:
                    if time.time() - started > deadline:
                        break
                    try:
                        b.goto(lu)
                        b.settle(max_wait=4.0)
                        brands = b.js("""
                          var root = document.querySelector('article, main, .entry-content, .post-content') || document.body;
                          var self = location.hostname.replace(/^www\./,'');
                          var out = [], seen = {};
                          var as = root.querySelectorAll('a[href^="http"]');
                          for (var i = 0; i < as.length && out.length < 14; i++) {
                            var h = ''; try { h = new URL(as[i].href).hostname.replace(/^www\./,''); } catch (e) { continue; }
                            if (!h || h === self || seen[h]) continue;
                            seen[h] = 1;
                            out.push({ href: as[i].href, host: h, text: (as[i].innerText||'').replace(/\s+/g,' ').trim().slice(0,80) });
                          }
                          return out;
                        """, default=[]) or []
                        got = 0
                        for x in brands:
                            if got >= 8:
                                break
                            u2 = clean_url(x.get('href'))
                            if not u2 or is_infra(x.get('host') or '') or looks_editorial(x.get('host') or '', x.get('text') or ''):
                                continue
                            out_list.append({'url': u2, 'host': (x.get('host') or '').lower(),
                                             'title': (x.get('text') or x.get('host') or '')[:140],
                                             'class': q['class'], 'source': 'listicle',
                                             'why': 'named in "%s"' % ltitle[:70], 'award': '', 'region': '',
                                             'query': q['q'], 'devHost': False})
                            got += 1
                        stats['listicleBrands'] = stats.get('listicleBrands', 0) + got
                        stats['listicles'] = stats.get('listicles', 0) + 1
                    except Exception as e:
                        stats.setdefault('failures', []).append({'source': 'listicle', 'url': lu[:120], 'why': str(e)[:110]})
                stats.setdefault('perSource', {})[src['name']] = stats.get('perSource', {}).get(src['name'], 0) + taken
                emit(type='source', source='%s: %s' % (src['name'], q['q'][:50]), found=taken)
                time.sleep(1.4)         # human pace; a burst earns an anomaly page
            except Exception as e:
                stats.setdefault('failures', []).append({'source': src['name'], 'url': url[:140], 'why': str(e)[:140]})


def run_browser(cat_slug, query, deadline, out_list, stats, queries=None):
    """The galleries that render their grid in JavaScript, plus search."""
    try:
        import site_probe as sp
    except Exception as e:
        stats['browserError'] = str(e)[:200]
        return
    started = time.time()
    b = None
    try:
        b = sp.open_browser(name='refs')
        try:
            b.js(open(os.path.join(os.path.dirname(HERE), 'probe', 'popups.js'), encoding='utf-8').read())
        except Exception:
            pass
        if queries:
            emit(type='phase', phase='search')
            run_search(b, queries, min(deadline * 0.5, 240), out_list, stats)
        for src in SRC.BROWSER:
            if time.time() - started > deadline:
                stats.setdefault('browserSkipped', []).append(src['name'])
                continue
            url = src['url'].replace('{cat}', cat_slug or 'agency').replace('{q}', quote_plus(query or ''))
            try:
                b.goto(url)
                b.settle(max_wait=6.0)
                try:
                    b.js(open(os.path.join(os.path.dirname(HERE), 'probe', 'popups.js'), encoding='utf-8').read())
                    b.js(POPUPS_JS)   # a navigation discards what was injected before it
                    b.js('window.__wtPopups && window.__wtPopups("load","close")')
                except Exception:
                    pass
                for _ in range(src.get('scrolls', 2)):
                    b.js('window.scrollBy(0, window.innerHeight*1.4)')
                    time.sleep(0.9)
                cards = b.js("""
                  return Array.prototype.slice.call(document.querySelectorAll(arguments[0]), 0, 80)
                    .map(function(a){ return { href: a.href,
                      title: (a.getAttribute('title') || a.innerText || '').replace(/\\s+/g,' ').trim().slice(0,120) }; });
                """, src['grid'], default=[]) or []
                seen, opened = set(), 0
                for c in cards:
                    if opened >= src.get('limit', 16) or time.time() - started > deadline:
                        break
                    u = clean_url(c.get('href'))
                    if not u or u in seen:
                        continue
                    seen.add(u)
                    # The gallery card links to the gallery's case page; the real
                    # site is behind its "visit site" control.
                    try:
                        b.goto(u)
                        b.settle(max_wait=4.0)
                        site = b.js("""
                          var sels = arguments[0].split(',');
                          for (var s = 0; s < sels.length; s++) {
                            var els = document.querySelectorAll(sels[s].trim());
                            for (var i = 0; i < els.length; i++) {
                              var h = els[i].href || '';
                              if (/^https?:/.test(h) && !/awwwards|cssdesignawards|thefwa|webbyawards|lovieawards/i.test(h)) return { href: h, text: (els[i].innerText||'').trim().slice(0,80) };
                            }
                          }
                          var all = document.querySelectorAll('a[href^="http"]');
                          for (var j = 0; j < all.length; j++) {
                            var hh = all[j].href;
                            if (!/awwwards|cssdesignawards|thefwa|webbyawards|lovieawards|facebook|twitter|instagram|linkedin|behance|dribbble/i.test(hh)) return { href: hh, text: '' };
                          }
                          return null;
                        """, src['detail_link'], default=None)
                        title = b.js('return (document.querySelector("h1,h2") || {}).innerText || document.title', default='') or ''
                        if site and site.get('href'):
                            su = clean_url(site['href'])
                            if su and not is_infra(urlparse(su).netloc):
                                out_list.append({'url': su, 'host': urlparse(su).netloc.lower(),
                                                 'title': (c.get('title') or str(title))[:140],
                                                 'class': src['class'], 'source': src['name'],
                                                 'why': src.get('why', ''), 'award': src.get('why', ''),
                                                 'region': '', 'query': query, 'devHost': False})
                                opened += 1
                    except Exception as e:
                        stats.setdefault('detailFailures', []).append({'source': src['name'], 'why': str(e)[:100]})
                stats.setdefault('perSource', {})[src['name']] = opened
                emit(type='source', source=src['name'], found=opened)
            except Exception as e:
                stats.setdefault('failures', []).append({'source': src['name'], 'url': url[:140], 'why': str(e)[:140]})
                emit(type='warn', text='%s: %s' % (src['name'], str(e)[:120]))
    except Exception as e:
        stats['browserError'] = str(e)[:250]
    finally:
        if b is not None:
            try:
                b.quit()
            except Exception:
                pass


# ============================================================== assembly =====
CLASS_WEIGHT = {'award': 1.0, 'creative': 0.82, 'leader': 0.78, 'global': 0.76,
                'european': 0.74, 'awardlist': 0.6, 'dev': 0.55, 'search': 0.5, 'other': 0.4}


def category_slug(category):
    """Map the brand's free-text category onto an Awwwards shelf."""
    c = (category or '').lower()
    best, score = 'agency', 0
    for slug in SRC.AWWWARDS_CATEGORIES:
        words = slug.replace('-', ' ').split()
        s = sum(1 for w in words if w and w in c)
        if s > score:
            best, score = slug, s
    if score == 0:
        for key, slug in [('furniture', 'interior-design'), ('interior', 'interior-design'),
                          ('car', 'automotive-transportation'), ('auto', 'automotive-transportation'),
                          ('bike', 'automotive-transportation'), ('scooter', 'automotive-transportation'),
                          ('bank', 'finance'), ('insur', 'finance'), ('fintech', 'finance'),
                          ('saas', 'software'), ('software', 'software'), ('app', 'software'),
                          ('cloth', 'clothing-fashion'), ('apparel', 'clothing-fashion'),
                          ('jewel', 'jewellery'), ('watch', 'jewellery'),
                          ('hotel', 'hotels'), ('resort', 'hotels'), ('travel', 'travel'),
                          ('restaurant', 'restaurants'), ('food', 'food-drink'), ('bever', 'food-drink'),
                          ('health', 'health-fitness'), ('hospital', 'health-fitness'), ('pharma', 'health-fitness'),
                          ('edu', 'education'), ('school', 'education'), ('university', 'education'),
                          ('real estate', 'real-estate'), ('property', 'real-estate'),
                          ('media', 'news-media'), ('news', 'news-media'), ('publish', 'blog-magazine'),
                          ('agency', 'agency'), ('marketing', 'agency'), ('advertis', 'agency'),
                          ('manufactur', 'business-corporate'), ('industrial', 'business-corporate'),
                          ('b2b', 'business-corporate'), ('consult', 'business-corporate'),
                          ('retail', 'shop'), ('ecommerce', 'shop'), ('shop', 'shop'),
                          ('beauty', 'beauty'), ('cosmetic', 'beauty'), ('skincare', 'beauty'),
                          ('music', 'music'), ('game', 'games'), ('sport', 'sports'),
                          ('crypto', 'crypto-web3'), ('web3', 'crypto-web3'),
                          ('architect', 'architecture'), ('construction', 'architecture'),
                          ('photo', 'photography'), ('portfolio', 'portfolio'), ('startup', 'startup'),
                          ('tech', 'technology'), ('wine', 'wine'), ('event', 'events')]:
            if key in c:
                return slug
    return best


def score_ref(r, terms):
    s = CLASS_WEIGHT.get(r.get('class'), 0.4)
    if r.get('award'):
        s += 0.25
    host = registrable(r.get('host', ''))
    if host.endswith(SRC.EU_TLDS):
        s += 0.12
        r['region'] = r.get('region') or 'Europe'
    title = (r.get('title') or '').lower()
    hit = sum(1 for t in terms if t and len(t) > 3 and (t in title or t in host))
    s += min(0.3, 0.1 * hit)
    # A review article is not a design reference, whatever it ranks for.
    if r.get('class') in ('leader', 'global', 'search') and looks_editorial(host, r.get('title') or ''):
        s -= 0.55
    if len(host) < 22:
        s += 0.03
    return round(s, 3)


def assemble(raw, category, target, competitors):
    terms = [t for t in re.split(r'[^a-z0-9]+', (category or '').lower()) if len(t) > 3]
    comp_hosts = {registrable(urlparse(c if '//' in c else 'https://' + c).netloc) for c in (competitors or []) if c}
    by_host, order = {}, []
    for r in raw:
        if not r or not r.get('url'):
            continue
        host = registrable(r.get('host') or urlparse(r['url']).netloc)
        if not host or '.' not in host:
            continue
        if is_infra(host) and not r.get('devHost'):
            continue
        if host in comp_hosts:
            continue                      # a competitor is not a reference
        r['host'] = host
        r['score'] = score_ref(r, terms)
        if host in by_host:
            prev = by_host[host]
            # The same site found twice is stronger evidence, and the stronger
            # class wins: an Awwwards winner that also ranks for "best X" is an
            # award reference, not a search result.
            prev['score'] = round(min(1.8, prev['score'] + 0.12), 3)
            prev['sources'] = sorted(set((prev.get('sources') or [prev['source']]) + [r['source']]))
            if CLASS_WEIGHT.get(r['class'], 0) > CLASS_WEIGHT.get(prev['class'], 0):
                prev['class'], prev['why'], prev['award'] = r['class'], r['why'] or prev['why'], r['award'] or prev['award']
            if not prev.get('title') and r.get('title'):
                prev['title'] = r['title']
            continue
        r['sources'] = [r['source']]
        by_host[host] = r
        order.append(host)
    items = [by_host[h] for h in order if by_host[h]['score'] > 0.35]
    # A corpus that is 50 search results is not the corpus the brief describes.
    # Fill each class to its quota first, then top up by score.
    quota = {'award': 0.30, 'creative': 0.20, 'leader': 0.16, 'global': 0.10,
             'european': 0.12, 'dev': 0.08, 'search': 0.04}
    chosen, used = [], set()
    for klass, share in quota.items():
        want = max(1, int(round(target * share)))
        pool = sorted([i for i in items if i['class'] == klass], key=lambda x: -x['score'])
        for i in pool[:want]:
            chosen.append(i)
            used.add(i['host'])
    for i in sorted(items, key=lambda x: -x['score']):
        if len(chosen) >= target:
            break
        if i['host'] not in used:
            chosen.append(i)
            used.add(i['host'])
    chosen.sort(key=lambda x: -x['score'])
    return chosen, items


def main():
    ap = argparse.ArgumentParser(description='Aesthetic+ reference discovery')
    ap.add_argument('--category', required=True)
    ap.add_argument('--brand', default='')
    ap.add_argument('--out', required=True)
    ap.add_argument('--target', type=int, default=55)
    ap.add_argument('--deadline', type=int, default=420)
    ap.add_argument('--competitors', default='')
    ap.add_argument('--gallery-pages', type=int, default=2)
    ap.add_argument('--no-browser', action='store_true')
    args = ap.parse_args()

    started = time.time()
    # Starting while offline would return an empty corpus that reads like
    # "the category has no award winners". Wait instead.
    netwait.wait_for_network(on_log=lambda m: emit(type='log', text=m), where='reference discovery')
    category = args.category.strip()
    cat_slug = category_slug(category)
    emit(type='start', category=category, slug=cat_slug, target=args.target)

    # Build the job list: every static source × every query that suits it.
    jobs = []
    for src in SRC.STATIC:
        if src['class'] == 'search':
            for klass, templates in SRC.QUERIES.items():
                for tpl in templates[:2]:
                    q = tpl.format(category=category, brand=args.brand)
                    jobs.append({'src': src, 'class': klass, 'query': q,
                                 'url': src['url'].replace('{q}', quote_plus(q)).replace('{p}', '1'),
                                 'why': 'found searching "%s"' % q})
        elif src['name'].startswith('github'):
            for topic in SRC.DEV_TOPICS[:4]:
                jobs.append({'src': src, 'class': 'dev', 'query': topic,
                             'url': src['url'].replace('{q}', quote_plus(topic)),
                             'why': src.get('why', '')})
        else:
            pages = min(src.get('pages', 1), args.gallery_pages)
            for p in range(1, pages + 1):
                jobs.append({'src': src, 'class': src['class'], 'query': category,
                             'url': src['url'].replace('{q}', quote_plus(category)).replace('{p}', str(p)),
                             'why': src.get('why', '')})

    raw, stats = [], {'jobs': len(jobs)}
    emit(type='phase', phase='static', jobs=len(jobs))
    run_static(jobs, max(60, args.deadline * 0.55), raw, stats)
    emit(type='progress', found=len(raw), phase='static')

    if not args.no_browser and time.time() - started < args.deadline:
        emit(type='phase', phase='browser')
        search_queries = []
        for klass in ('leader', 'global', 'european'):
            for tpl in SRC.QUERIES[klass][:2]:
                search_queries.append({'class': klass, 'q': tpl.format(category=category, brand=args.brand)})
        run_browser(cat_slug, category, args.deadline - (time.time() - started), raw, stats,
                    queries=search_queries)
        emit(type='progress', found=len(raw), phase='browser')

    competitors = [c for c in (args.competitors or '').split(',') if c.strip()]
    chosen, everything = assemble(raw, category, args.target, competitors)
    fails = stats.get('failures') or []
    stats['blockedByRobots'] = sum(1 for f in fails if 'robots' in str(f.get('why', '')).lower())
    stats['sourcesWithNothing'] = sorted({f.get('source') for f in fails if f.get('source')})
    result = {'category': category, 'slug': cat_slug, 'target': args.target,
              'found': len(everything), 'chosen': len(chosen), 'raw': len(raw),
              'refs': chosen, 'pool': [{k: v for k, v in i.items() if k != 'query'} for i in everything[:400]],
              'stats': stats, 'ms': int((time.time() - started) * 1000),
              'byClass': {k: sum(1 for c in chosen if c['class'] == k) for k in CLASS_WEIGHT}}
    tmp = args.out + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as fh:
        json.dump(result, fh, ensure_ascii=False)
    os.replace(tmp, args.out)
    emit(type='done', chosen=len(chosen), found=len(everything), ms=result['ms'], byClass=result['byClass'])
    return 0


if __name__ == '__main__':
    sys.exit(main())
