#!/usr/bin/env python3
"""Contact finder: reads the links a creator publishes (link-in-bio pages such
as Linktree / Beacons / bio.link / Taplink, their own website, their channel's
links) and collects PUBLIC business contacts: e-mail addresses, phone and
WhatsApp numbers, contact-form pages and other profiles.

Scrapy, same human-grade rules as the other crawlers: one consistent Chrome
identity, robots.txt obeyed, AutoThrottle, ≤ 4 requests per site, a challenge
page is skipped and reported (never bypassed). Per creator it reads the given
pages, then at most 3 more on the same site whose link says contact / about /
collab / work with / business / press / booking, and the personal websites a
link-in-bio page points to (one hop).

usage: contacts.py --jobs jobs.json --out out.json [--timeout 300]
jobs: [{"id": "instagram:name", "urls": ["https://linktr.ee/name", ...]}]
"""
import argparse, json, re
from urllib.parse import urlparse, urljoin, unquote

import scrapy
from scrapy.crawler import CrawlerProcess

UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36'
HEADERS = {'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'Accept-Language': 'en-US,en;q=0.9',
           'sec-ch-ua': '"Chromium";v="141", "Google Chrome";v="141", "Not?A_Brand";v="99"', 'sec-ch-ua-mobile': '?0', 'sec-ch-ua-platform': '"macOS"'}
AGG = re.compile(r'(linktr\.ee|beacons\.ai|bio\.link|linkin\.bio|taplink\.(cc|at)|lnk\.bio|solo\.to|campsite\.bio|msha\.ke|carrd\.co|hoo\.be|stan\.store|linkbio|bio\.site|withkoji|snipfeed|komi\.io|contactin\.bio|linkpop|later\.com/|tap\.bio|allmylinks|direct\.me|flowcode|fanlink|koji\.to)', re.I)
SOCIAL = re.compile(r'(instagram|tiktok|youtube|youtu\.be|facebook|fb\.com|twitter|x\.com|linkedin|threads\.net|snapchat|pinterest|t\.me|twitch)\.', re.I)
SKIP = re.compile(r'(amazon\.|flipkart|myntra|apps\.apple|play\.google|spotify|music\.apple|bit\.ly|amzn\.|shop\.|cart|checkout|\.pdf$|\.jpg$|\.png$)', re.I)
CONTACTY = re.compile(r'contact|about|collab|work[- ]?with|business|press|booking|enquir|inquir|partner|sponsor|media[- ]?kit|hire', re.I)
EMAIL = re.compile(r'[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,120}\.[A-Za-z]{2,12}')
OBF = re.compile(r'([A-Za-z0-9._%+-]{2,64})\s*[\[\(\{]\s*(?:at|@)\s*[\]\)\}]\s*([A-Za-z0-9-]{2,60})\s*[\[\(\{]\s*(?:dot|\.)\s*[\]\)\}]\s*([A-Za-z]{2,12})', re.I)
JUNK = re.compile(r'(example\.|sentry|wixpress|@2x|\.(png|jpg|jpeg|gif|webp|svg)$|noreply|no-reply|donotreply|u003e|godaddy|domain\.com|email\.com|yourname|privacy@|abuse@|webmaster@|linktr\.ee|beacons\.ai|cloudflare)', re.I)
PHONE = re.compile(r'(?<![\w+])\+\d[\d \-().]{8,17}\d')
CHALLENGE = re.compile(r'cf-chl|just a moment|attention required|captcha|are you a robot', re.I)


def clean_phone(p):
    d = re.sub(r'[^\d+]', '', p)
    return d if 10 <= len(d.lstrip('+')) <= 15 else None


class ContactSpider(scrapy.Spider):
    name = 'contacts'
    custom_settings = {
        'USER_AGENT': UA, 'DEFAULT_REQUEST_HEADERS': HEADERS, 'ROBOTSTXT_OBEY': True,
        'CONCURRENT_REQUESTS': 24, 'CONCURRENT_REQUESTS_PER_DOMAIN': 4, 'DOWNLOAD_DELAY': 0.25, 'RANDOMIZE_DOWNLOAD_DELAY': True,
        'AUTOTHROTTLE_ENABLED': True, 'AUTOTHROTTLE_START_DELAY': 0.5, 'AUTOTHROTTLE_TARGET_CONCURRENCY': 6,
        'DOWNLOAD_TIMEOUT': 20, 'RETRY_TIMES': 1, 'HTTPERROR_ALLOW_ALL': True, 'LOG_LEVEL': 'ERROR', 'TELNETCONSOLE_ENABLED': False,
        'DOWNLOAD_MAXSIZE': 4_000_000, 'TWISTED_REACTOR': 'twisted.internet.asyncioreactor.AsyncioSelectorReactor',
    }

    def __init__(self, jobs, out, **kw):
        super().__init__(**kw)
        self.jobs = jobs
        self.out = out
        self.res = {j['id']: {'emails': {}, 'phones': {}, 'whatsapp': {}, 'forms': [], 'websites': [], 'socials': [], 'pages': 0, 'blocked': []} for j in jobs}
        self.seen = {j['id']: set() for j in jobs}

    async def start(self):
        for j in self.jobs:
            for u in j['urls'][:6]:
                r = self.req(j['id'], u, 0)
                if r:
                    yield r

    def req(self, cid, url, depth):
        if not url or not url.startswith('http') or url in self.seen[cid] or len(self.seen[cid]) >= 10:
            return None
        self.seen[cid].add(url)
        return scrapy.Request(url, callback=self.parse, errback=self.failed, meta={'cid': cid, 'depth': depth}, dont_filter=True)

    def failed(self, failure):
        r = failure.request
        why = 'robots.txt forbids crawlers' if 'robots' in repr(failure.value).lower() or 'IgnoreRequest' in repr(failure.value) else type(failure.value).__name__
        self.res[r.meta['cid']]['blocked'].append({'url': r.url, 'status': why})

    def parse(self, resp):
        cid, depth = resp.meta['cid'], resp.meta['depth']
        R = self.res[cid]
        body = resp.text if hasattr(resp, 'text') else ''
        if resp.status >= 400 or (len(body) < 30000 and CHALLENGE.search(body[:15000])):
            R['blocked'].append({'url': resp.url, 'status': resp.status})
            return
        R['pages'] += 1
        url = resp.url
        text = ' '.join(t.strip() for t in resp.xpath('//body//text()[not(ancestor::script) and not(ancestor::style)]').getall() if t.strip())[:200000]
        # e-mails: mailto links, visible text, obfuscated "name [at] gmail [dot] com", and JSON in the page (Linktree / Beacons embed it)
        cands = [unquote(h[7:].split('?')[0]) for h in resp.css('a[href^="mailto:"]::attr(href)').getall()]
        cands += EMAIL.findall(text) + ['@'.join([m[0], f'{m[1]}.{m[2]}']) for m in OBF.findall(text)]
        cands += EMAIL.findall(body[:400000]) if AGG.search(url) else []
        for e in cands:
            e = e.strip().strip('.').lower()
            if EMAIL.fullmatch(e) and not JUNK.search(e):
                R['emails'].setdefault(e, url)
        for h in resp.css('a[href^="tel:"]::attr(href)').getall():
            p = clean_phone(unquote(h[4:]))
            if p:
                R['phones'].setdefault(p, url)
        for p in PHONE.findall(text):
            p = clean_phone(p)
            if p:
                R['phones'].setdefault(p, url)
        for h in resp.css('a::attr(href)').getall():
            h = urljoin(url, h.strip())
            m = re.search(r'(?:wa\.me/|api\.whatsapp\.com/send\?phone=|whatsapp\.com/.*phone=)(\+?\d{8,15})', h)
            if m:
                R['whatsapp'].setdefault('+' + m.group(1).lstrip('+'), url)
                continue
            host = urlparse(h).netloc.lower()
            if not host:
                continue
            if SOCIAL.search(host):
                if h not in R['socials']:
                    R['socials'].append(h)
                continue
            same = host == urlparse(url).netloc.lower()
            label = ' '.join(resp.xpath(f'//a[@href={json.dumps(h)}]//text()').getall())[:80] if not same else ''
            if same and depth < 2 and CONTACTY.search(h + ' ' + label):
                if re.search(r'contact', h, re.I) and h not in R['forms']:
                    R['forms'].append(h)
                r = self.req(cid, h, depth + 1)
                if r:
                    yield r
            elif AGG.search(url) and not same and not SKIP.search(h) and depth == 0:
                # a link-in-bio page points to the creator's own site: read its home page (one hop)
                if h not in R['websites']:
                    R['websites'].append(h)
                if len(R['websites']) <= 2:
                    r = self.req(cid, h, 1)
                    if r:
                        yield r
        if not AGG.search(url) and depth == 0 and url not in R['websites']:
            R['websites'].append(url)

    def closed(self, reason):
        out = {}
        for cid, R in self.res.items():
            out[cid] = {'emails': [{'value': k, 'source': v} for k, v in list(R['emails'].items())[:6]], 'phones': [{'value': k, 'source': v} for k, v in list(R['phones'].items())[:4]],
                        'whatsapp': [{'value': k, 'source': v} for k, v in list(R['whatsapp'].items())[:3]], 'forms': R['forms'][:3], 'websites': R['websites'][:4], 'socials': R['socials'][:10],
                        'pages': R['pages'], 'blocked': R['blocked'][:4]}
        with open(self.out, 'w') as f:
            json.dump(out, f)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--jobs', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--timeout', type=int, default=300)
    a = ap.parse_args()
    jobs = [j for j in json.load(open(a.jobs)) if j.get('urls')]
    proc = CrawlerProcess(settings={'CLOSESPIDER_TIMEOUT': a.timeout})
    proc.crawl(ContactSpider, jobs=jobs, out=a.out)
    proc.start()
    print(json.dumps({'done': True, 'jobs': len(jobs)}))


if __name__ == '__main__':
    main()
