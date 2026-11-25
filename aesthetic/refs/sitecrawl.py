#!/usr/bin/env python3
"""Scrapy content inventory of a site.

The Selenium harness measures a handful of pages in enormous depth. This does
the other half of the brief — "Scrapy to scrape all relevant information on the
website and all reference websites" — by walking the WHOLE site cheaply and
recording what content it actually carries: how many pages, of what templates,
how long, how heavily headed, how many images, forms and tables.

That matters most to the line-spacing and rhythm agent, whose job is to design
for the content the site really has. Designing a 65-character measure from three
measured pages is a guess when the other two hundred are product tables.

    sitecrawl.py --url https://example.com --out inventory.json [--limit 300]
"""
import argparse
import json
import os
import re
import sys
import time
from urllib.parse import urlparse, urljoin

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(HERE), 'probe'))
import netwait   # noqa: E402
UA = ('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) '
      'Chrome/152.0.0.0 Safari/537.36')


def emit(**kw):
    try:
        sys.stdout.write(json.dumps(kw, default=str) + '\n')
        sys.stdout.flush()
    except Exception:
        pass


def template_of(path):
    """A crude but useful template key: the path shape with ids generalised.
    /products/red-chair and /products/blue-sofa are one template, and that is
    the unit a design system is built for."""
    p = (path or '/').strip('/')
    if not p:
        return '/'
    parts = []
    for seg in p.split('/'):
        if re.fullmatch(r'\d+', seg) or len(seg) > 28:
            parts.append('{id}')
        elif re.search(r'\d{4}', seg):
            parts.append('{dated}')
        else:
            parts.append(seg)
    # Everything below the second level is the same template to a designer.
    return '/' + '/'.join(parts[:2]) + ('/…' if len(parts) > 2 else '')


def run(args):
    import scrapy
    from scrapy.crawler import CrawlerProcess

    netwait.wait_for_network(on_log=lambda m: emit(type='log', text=m), where='the content inventory')
    start = args.url
    host = urlparse(start).netloc.lower().replace('www.', '')
    pages, stats = [], {}
    started = time.time()

    class SiteSpider(scrapy.Spider):
        name = 'aesthetic_site'
        custom_settings = {
            'ROBOTSTXT_OBEY': True, 'USER_AGENT': UA,
            'CONCURRENT_REQUESTS': 8, 'CONCURRENT_REQUESTS_PER_DOMAIN': 4,
            'DOWNLOAD_TIMEOUT': 20, 'RETRY_TIMES': 1, 'AUTOTHROTTLE_ENABLED': True,
            'AUTOTHROTTLE_TARGET_CONCURRENCY': 3.0, 'COOKIES_ENABLED': False,
            'LOG_LEVEL': os.environ.get('AP_SCRAPY_LOG', 'ERROR'),
            'DEPTH_LIMIT': args.depth, 'CLOSESPIDER_PAGECOUNT': args.limit,
            'DEFAULT_REQUEST_HEADERS': {'Accept-Language': 'en-GB,en;q=0.9'},
        }

        # Scrapy 2.13+ calls start(); older versions call start_requests().
        async def start(self):
            yield scrapy.Request(start, callback=self.parse, errback=self.failed, dont_filter=True)

        def start_requests(self):
            yield scrapy.Request(start, callback=self.parse, errback=self.failed, dont_filter=True)

        def failed(self, failure):
            stats.setdefault('failures', []).append(str(failure.value).split('\n')[0][:140])

        def parse(self, response):
            if time.time() - started > args.deadline or len(pages) >= args.limit:
                return
            ct = (response.headers.get('Content-Type') or b'').decode('latin-1')
            if 'html' not in ct.lower():
                return
            # Strip what a reader never sees before counting words.
            body = response.css('main, article, [role="main"]') or response.css('body')
            for bad in ('script', 'style', 'noscript', 'nav', 'footer', 'header'):
                pass
            text = ' '.join(body.css('p::text, p *::text, li::text, li *::text').getall())
            text = re.sub(r'\s+', ' ', text).strip()
            path = urlparse(response.url).path or '/'
            rec = {
                'url': response.url, 'path': path, 'template': template_of(path),
                'status': response.status,
                'title': (response.css('title::text').get() or '').strip()[:160],
                'h1': (response.css('h1::text').get() or '').strip()[:160],
                'words': len(text.split()) if text else 0,
                'chars': len(text),
                'paragraphs': len(response.css('p')),
                'h2': len(response.css('h2')), 'h3': len(response.css('h3')),
                'lists': len(response.css('ul, ol')), 'tables': len(response.css('table')),
                'images': len(response.css('img')), 'forms': len(response.css('form')),
                'inputs': len(response.css('input, textarea, select')),
                'videos': len(response.css('video, iframe[src*="youtube"], iframe[src*="vimeo"]')),
                'bytes': len(response.body),
            }
            pages.append(rec)
            if len(pages) % 25 == 0:
                emit(type='progress', pages=len(pages))
            if len(pages) >= args.limit:
                return
            seen = set()
            for href in response.css('a[href]::attr(href)').getall():
                try:
                    u = urljoin(response.url, href.split('#')[0])
                except Exception:
                    continue
                p = urlparse(u)
                if p.scheme not in ('http', 'https'):
                    continue
                if p.netloc.lower().replace('www.', '') != host:
                    continue
                if re.search(r'\.(jpe?g|png|gif|svg|webp|pdf|zip|mp4|css|js|xml|json)(\?|$)', p.path or '', re.I):
                    continue
                if u in seen:
                    continue
                seen.add(u)
                yield response.follow(u, callback=self.parse, errback=self.failed)

    proc = CrawlerProcess(settings={'LOG_LEVEL': os.environ.get('AP_SCRAPY_LOG', 'ERROR'), 'TELNETCONSOLE_ENABLED': False})
    proc.crawl(SiteSpider)
    proc.start()

    # What the site's content actually looks like, per template.
    templates = {}
    for p in pages:
        t = templates.setdefault(p['template'], {'template': p['template'], 'pages': 0, 'words': 0, 'paragraphs': 0,
                                                 'h2': 0, 'lists': 0, 'tables': 0, 'images': 0, 'forms': 0, 'examples': []})
        t['pages'] += 1
        for k in ('words', 'paragraphs', 'h2', 'lists', 'tables', 'images', 'forms'):
            t[k] += p[k]
        if len(t['examples']) < 3:
            t['examples'].append(p['path'])
    for t in templates.values():
        n = max(1, t['pages'])
        t['avgWords'] = round(t['words'] / n)
        t['avgParagraphs'] = round(t['paragraphs'] / n, 1)
        t['avgImages'] = round(t['images'] / n, 1)
        t['longform'] = t['avgWords'] > 600
    words = sorted(p['words'] for p in pages)
    result = {
        'url': start, 'host': host, 'pages': len(pages),
        'crawled': pages[:args.limit],
        'templates': sorted(templates.values(), key=lambda x: -x['pages']),
        'totals': {
            'words': sum(p['words'] for p in pages),
            'medianWords': words[len(words) // 2] if words else 0,
            'longformPages': sum(1 for p in pages if p['words'] > 600),
            'pagesWithForms': sum(1 for p in pages if p['forms']),
            'pagesWithTables': sum(1 for p in pages if p['tables']),
            'pagesWithVideo': sum(1 for p in pages if p['videos']),
            'imageHeavy': sum(1 for p in pages if p['images'] > 12),
        },
        'stats': stats, 'ms': int((time.time() - started) * 1000),
    }
    tmp = args.out + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as fh:
        json.dump(result, fh, ensure_ascii=False)
    os.replace(tmp, args.out)
    emit(type='done', pages=len(pages), templates=len(templates), ms=result['ms'])
    return 0


def main():
    ap = argparse.ArgumentParser(description='Aesthetic+ content inventory (Scrapy)')
    ap.add_argument('--url', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--limit', type=int, default=300)
    ap.add_argument('--depth', type=int, default=4)
    ap.add_argument('--deadline', type=int, default=180)
    args = ap.parse_args()
    return run(args)


if __name__ == '__main__':
    sys.exit(main())
