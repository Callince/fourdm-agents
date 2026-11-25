#!/usr/bin/env python3
"""Creator-list miner: a Scrapy crawler over web pages that NAME creators —
"top 50 fitness influencers in Dubai", agency rosters, award lists, press —
found through results pages. From each page it extracts every Instagram,
TikTok, YouTube and Facebook profile it links to or names ("@handle" next to a
platform word), with the surrounding sentence as evidence.

Human-grade behaviour, the SEO++ crawler's rules: one consistent Chrome
identity (UA + client hints + Sec-Fetch), robots.txt obeyed, AutoThrottle,
≤ 4 parallel requests per site, polite back-off on 429/503 (Retry-After
honoured), and a bot challenge is RECORDED and the page skipped — never
bypassed.

usage: lists.py --urls urls.json --out out.json [--follow 1] [--timeout 240]
"""
import argparse, asyncio, json, re, sys
from urllib.parse import urlparse

import scrapy
from scrapy.crawler import CrawlerProcess
from scrapy.downloadermiddlewares.retry import get_retry_request

UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36'
HEADERS = {
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
    'sec-ch-ua': '"Chromium";v="141", "Google Chrome";v="141", "Not?A_Brand";v="99"',
    'sec-ch-ua-mobile': '?0', 'sec-ch-ua-platform': '"macOS"',
    'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Site': 'cross-site', 'Upgrade-Insecure-Requests': '1',
}
RESERVED = {
    'instagram': {'p', 'reel', 'reels', 'explore', 'stories', 'accounts', 'about', 'developer', 'legal', 'tv', 'direct', 'web', 'privacy', 'terms', 'popular', 'tags'},
    'tiktok': {'tag', 'music', 'discover', 'foryou', 'login', 'about', 'legal', 'video', 'live', 'search', 'embed', 'business'},
    'youtube': {'watch', 'results', 'playlist', 'feed', 'shorts', 'embed', 'about', 'premium', 'gaming', 'redirect', 'channel_switcher', 'account', 'hashtag', 'post'},
    'facebook': {'sharer', 'sharer.php', 'share', 'dialog', 'groups', 'events', 'watch', 'login', 'pages', 'help', 'policies', 'privacy', 'plugins', 'tr', 'photo.php', 'story.php', 'permalink.php', 'profile.php', 'marketplace', 'gaming', 'business', 'ads', 'hashtag', 'l.php'},
}
LINK = {
    'instagram': re.compile(r'instagram\.com/([A-Za-z0-9_.]{2,30})/?(?:[?#]|$)', re.I),
    'tiktok': re.compile(r'tiktok\.com/@([A-Za-z0-9_.]{2,24})', re.I),
    'youtube': re.compile(r'youtube\.com/(?:(@[A-Za-z0-9_.\-]{3,30})|channel/(UC[A-Za-z0-9_\-]{22})|c/([A-Za-z0-9_.\-]{2,60})|user/([A-Za-z0-9_.\-]{2,60}))', re.I),
    'facebook': re.compile(r'facebook\.com/([A-Za-z0-9.\-]{3,60})/?(?:[?#]|$)', re.I),
}
# "@handle" written in text with a platform word close by.
MENTION = re.compile(r'(?<![\w@])@([A-Za-z0-9_.]{2,30})')
PLAT_WORD = {'instagram': re.compile(r'instagram|\big\b|insta', re.I), 'tiktok': re.compile(r'tiktok|tik tok', re.I), 'youtube': re.compile(r'youtube|\byt\b|subscribers', re.I)}
CHALLENGE = re.compile(r'cf-chl|just a moment|attention required|captcha|are you a robot|access denied', re.I)


class ListSpider(scrapy.Spider):
    name = 'lists'
    custom_settings = {
        'USER_AGENT': UA, 'DEFAULT_REQUEST_HEADERS': HEADERS, 'ROBOTSTXT_OBEY': True,
        'CONCURRENT_REQUESTS': 16, 'CONCURRENT_REQUESTS_PER_DOMAIN': 4, 'DOWNLOAD_DELAY': 0.3, 'RANDOMIZE_DOWNLOAD_DELAY': True,
        'AUTOTHROTTLE_ENABLED': True, 'AUTOTHROTTLE_START_DELAY': 0.5, 'AUTOTHROTTLE_TARGET_CONCURRENCY': 4,
        'DOWNLOAD_TIMEOUT': 25, 'RETRY_TIMES': 2, 'RETRY_HTTP_CODES': [500, 502, 504, 522, 524, 408],
        'HTTPERROR_ALLOW_ALL': True, 'REDIRECT_ENABLED': True, 'COOKIES_ENABLED': True, 'LOG_LEVEL': 'ERROR',
        'TELNETCONSOLE_ENABLED': False, 'TWISTED_REACTOR': 'twisted.internet.asyncioreactor.AsyncioSelectorReactor', 'DOWNLOAD_MAXSIZE': 8_000_000,
    }

    def __init__(self, urls, out, follow=0, **kw):
        super().__init__(**kw)
        self.seed_urls = urls
        self.follow = int(follow)
        self.out = out
        self.pages = {}
        self.blocked = []

    async def start(self):   # Scrapy ≥ 2.13 entry point
        for u in self.seed_urls:
            yield scrapy.Request(u, callback=self.parse, meta={'depth0': 0, 'tries': 0}, dont_filter=True)

    async def parse(self, resp):
        url = resp.url
        if resp.status in (429, 503):
            ra = resp.headers.get('Retry-After')
            wait = min(int(ra) if ra and ra.isdigit() else 4 * (resp.meta['tries'] + 1), 30)
            if resp.meta['tries'] < 3:
                await asyncio.sleep(wait)   # async: the other downloads keep going
                r = get_retry_request(resp.request, spider=self, reason=f'http {resp.status}')
                if r:
                    r.meta['tries'] = resp.meta['tries'] + 1
                    yield r
                    return
        body = resp.text if hasattr(resp, 'text') else ''
        if resp.status in (401, 403, 503) or (len(body) < 30000 and CHALLENGE.search(body[:20000])):
            self.blocked.append({'url': url, 'status': resp.status, 'reason': 'bot challenge or refusal — skipped, not bypassed'})
            return
        if resp.status >= 400:
            self.blocked.append({'url': url, 'status': resp.status, 'reason': f'http {resp.status}'})
            return
        title = (resp.css('title::text').get() or '').strip()
        found = {}

        def add(platform, handle, ctx):
            h = handle.strip().strip('.').lower()
            if not h or h in RESERVED.get(platform, set()):
                return
            k = f'{platform}:{h}'
            e = found.setdefault(k, {'platform': platform, 'handle': h, 'count': 0, 'context': ''})
            e['count'] += 1
            if ctx and not e['context']:
                e['context'] = re.sub(r'\s+', ' ', ctx)[:240]

        # 1) every profile link, with the text of the block it sits in
        for a in resp.css('a[href]'):
            href = a.attrib.get('href', '')
            for plat, rx in LINK.items():
                m = rx.search(href)
                if not m:
                    continue
                h = next((g for g in m.groups() if g), '') if plat == 'youtube' else m.group(1)
                ctx = ' '.join(a.xpath('ancestor::*[self::li or self::p or self::td or self::h2 or self::h3 or self::div][1]//text()').getall())[:400]
                add(plat, h, ctx)
        # 2) "@handle" in prose with a platform word within the same sentence
        text = ' '.join(t.strip() for t in resp.xpath('//body//text()[not(ancestor::script) and not(ancestor::style)]').getall() if t.strip())
        for sent in re.split(r'(?<=[.!?\n])\s+', text):
            if '@' not in sent or len(sent) > 600:
                continue
            for plat, rx in PLAT_WORD.items():
                if rx.search(sent):
                    for m in MENTION.finditer(sent):
                        add(plat, m.group(1), sent)
        self.pages[url] = {'url': url, 'title': title, 'found': list(found.values()), 'status': resp.status}
        # optional: one hop to "page 2" of a list article
        if self.follow and resp.meta['depth0'] < 1:
            for href in resp.css('a[rel=next]::attr(href), a.next::attr(href)').getall()[:1]:
                yield resp.follow(href, callback=self.parse, meta={'depth0': 1, 'tries': 0})

    def closed(self, reason):
        with open(self.out, 'w') as f:
            json.dump({'pages': list(self.pages.values()), 'blocked': self.blocked, 'reason': reason}, f)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--urls', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--follow', default='0')
    ap.add_argument('--timeout', type=int, default=240)
    a = ap.parse_args()
    urls = [u for u in json.load(open(a.urls)) if urlparse(u).scheme in ('http', 'https')][:150]
    proc = CrawlerProcess(settings={'CLOSESPIDER_TIMEOUT': a.timeout})
    proc.crawl(ListSpider, urls=urls, out=a.out, follow=a.follow)
    proc.start()
    print(json.dumps({'done': True}))


if __name__ == '__main__':
    main()
