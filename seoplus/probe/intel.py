#!/usr/bin/env python3
"""SEO++ intelligence crawler — what is new in SEO, from the sources that matter.

Three kinds of source:
  rss      a publication's feed (Search Engine Journal, Search Engine Roundtable,
           Google Search Central blog, Moz, Ahrefs, Semrush, Backlinko, Yoast,
           Bing Webmaster blog …). If the feed carries the full article it is
           used as is; otherwise the article is opened in Selenium and its body
           read from the rendered page.
  listing  a publication with no usable feed or that refuses plain HTTP clients
           (Search Engine Land, Search Engine Watch): its front page is opened in
           real Chrome and the article links harvested, then each article read.
  status   Google's own Search Status Dashboard incidents feed — the
           authoritative record of ranking updates (core, spam, reviews …).

robots.txt is honoured for every article; one browser, sequential, short
pauses; a page that shows a challenge is skipped and reported, never forced.

usage: intel.py --config cfg.json --out out.json
  cfg = {"sources":[...], "known":[url,...], "per_source":6, "max_age_days":30}
"""
import argparse, json, os, re, sys, time, random, ssl, urllib.request, urllib.error, urllib.robotparser
from datetime import datetime, timezone, timedelta
from email.utils import parsedate_to_datetime
from urllib.parse import urljoin, urlparse

from lxml import etree

# The Chrome actually installed (lib/probe.js passes its version): a user agent a year out of date,
# or one that disagrees with the browser running it, is itself a bot signal.
# Without it (a probe started on its own) the version is estimated: Chrome ships a major release every 4 weeks.
CHROME_MAJOR = (os.environ.get('SP_CHROME_VERSION') or str(141 + (__import__('datetime').date.today() - __import__('datetime').date(2025, 9, 30)).days // 28)).split('.')[0]
UA = ('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 '
      f'(KHTML, like Gecko) Chrome/{CHROME_MAJOR}.0.0.0 Safari/537.36')
CHALLENGE = re.compile(r'just a moment|verify you are human|attention required|access denied|captcha', re.I)
CTX = ssl.create_default_context()
try:
    import certifi  # shipped with scrapy/requests stacks
    CTX = ssl.create_default_context(cafile=certifi.where())
except Exception:
    pass


def get(url, timeout=25, hops=5):
    req = urllib.request.Request(url, headers={'User-Agent': UA, 'Accept': '*/*'})
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=CTX) as r:
            return r.read()
    except urllib.error.HTTPError as e:
        # Python 3.10's urllib does not follow 307/308.
        if e.code in (307, 308) and hops and e.headers.get('Location'):
            return get(urljoin(url, e.headers['Location']), timeout, hops - 1)
        raise


ROBOTS = {}


def allowed(url):
    p = urlparse(url)
    base = f'{p.scheme}://{p.netloc}'
    if base not in ROBOTS:
        rp = urllib.robotparser.RobotFileParser()
        try:
            rp.parse(get(base + '/robots.txt', 15).decode('utf8', 'ignore').splitlines())
        except Exception:
            rp = None   # unreachable robots.txt → treat as allowed (RFC 9309 §2.3.1.3)
        ROBOTS[base] = rp
    rp = ROBOTS[base]
    return True if rp is None else rp.can_fetch('*', url)


def parse_date(s):
    if not s:
        return None
    s = s.strip()
    for f in (lambda x: parsedate_to_datetime(x), lambda x: datetime.fromisoformat(x.replace('Z', '+00:00'))):
        try:
            d = f(s)
            if d.tzinfo is None:
                d = d.replace(tzinfo=timezone.utc)
            return d.astimezone(timezone.utc).isoformat()
        except Exception:
            pass
    return None


def strip_html(h):
    h = re.sub(r'(?is)<(script|style|noscript|figure|aside).*?</\1>', ' ', h or '')
    h = re.sub(r'(?i)<br\s*/?>|</p>|</li>|</h[1-6]>', '\n', h)
    h = re.sub(r'<[^>]+>', ' ', h)
    h = re.sub(r'&nbsp;', ' ', h)
    h = re.sub(r'&amp;', '&', h)
    h = re.sub(r'&#8217;|&rsquo;', "'", h)
    h = re.sub(r'&#82(20|21);|&[lr]dquo;', '"', h)
    h = re.sub(r'&#\d+;|&[a-z]+;', ' ', h)
    return re.sub(r'[ \t]+', ' ', re.sub(r'\n\s*\n+', '\n\n', h)).strip()


def read_rss(src, per, cutoff):
    raw = get(src['url'])
    root = etree.fromstring(raw, parser=etree.XMLParser(recover=True, huge_tree=True))
    ns = {'content': 'http://purl.org/rss/1.0/modules/content/', 'atom': 'http://www.w3.org/2005/Atom', 'dc': 'http://purl.org/dc/elements/1.1/'}
    out = []
    entries = root.findall('.//item') or root.findall('.//atom:entry', ns)
    for it in entries[: per * 3]:
        t = lambda path: (it.findtext(path, namespaces=ns) or '').strip()
        link = t('link') or (it.find('atom:link', ns).get('href') if it.find('atom:link', ns) is not None else '')
        published = parse_date(t('pubDate') or t('atom:published') or t('atom:updated') or t('dc:date'))
        if published and published < cutoff:
            continue
        body = t('content:encoded') or t('atom:content') or ''
        desc = t('description') or t('atom:summary')
        cats = [c.text for c in it.findall('category') if c.text][:8]
        out.append({'source': src['name'], 'url': link.strip(), 'title': strip_html(t('title') or t('atom:title')), 'published': published,
                    'feed_text': strip_html(body) if len(body) > 1500 else '', 'excerpt': strip_html(desc)[:600], 'categories': cats, 'kind': 'article'})
        if len(out) >= per:
            break
    return out


def read_status(src, per, cutoff):
    data = json.loads(get(src['url']).decode('utf8'))
    out = []
    for inc in data[: per * 3]:
        begin = parse_date(inc.get('begin'))
        if begin and begin < cutoff:
            continue
        ups = inc.get('updates') or []
        text = '\n\n'.join(f"{u.get('when', '')}: {strip_html(u.get('text', ''))}" for u in ups[:8])
        out.append({'source': src['name'], 'url': 'https://status.search.google.com' + (inc.get('uri') or ''),
                    'title': inc.get('external_desc') or 'Google Search incident', 'published': begin,
                    'ended': parse_date(inc.get('end')), 'severity': inc.get('severity'), 'status': inc.get('status_impact'),
                    'feed_text': text or (inc.get('external_desc') or ''), 'kind': 'google_status',
                    'service': (inc.get('service_name') or inc.get('affected_products') or '')})
        if len(out) >= per:
            break
    return out


# ---------------------------------------------------------------- Selenium
_driver = None


def driver():
    global _driver
    if _driver is None:
        from selenium import webdriver
        from selenium.webdriver.chrome.options import Options
        o = Options()
        o.add_argument('--headless=new')
        o.add_argument('--window-size=1280,1600')
        o.add_argument(f'--user-agent={UA}')
        o.add_argument('--blink-settings=imagesEnabled=false')
        _driver = webdriver.Chrome(options=o)
        try:
            _driver.command_executor._client_config.timeout = 60
        except Exception:
            pass
        _driver.set_page_load_timeout(40)
    return _driver


READ_JS = r"""
const pick = () => {
  const cands = [...document.querySelectorAll('article, [itemprop="articleBody"], .entry-content, .post-content, .article-content, .article-body, main')];
  let best = null, n = 0;
  for (const c of cands) { const l = (c.innerText || '').length; if (l > n) { n = l; best = c; } }
  return best || document.body;
};
const el = pick();
const clone = el.cloneNode(true);
clone.querySelectorAll('nav, aside, footer, form, script, style, .related, .newsletter, .share, [class*="author-bio"], [class*="comments"]').forEach(x => x.remove());
const meta = n => (document.querySelector(`meta[property="${n}"], meta[name="${n}"]`) || {}).content || '';
return { title: (document.querySelector('h1') || {}).innerText || document.title, text: (clone.innerText || '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 16000),
  published: meta('article:published_time') || meta('datePublished') || ((document.querySelector('time[datetime]') || {}).getAttribute ? (document.querySelector('time[datetime]') || { getAttribute: () => '' }).getAttribute('datetime') : ''),
  author: meta('author'), challenge: /just a moment|verify you are human|attention required|access denied/i.test(document.title + ' ' + (document.body.innerText || '').slice(0, 400)) };
"""


def read_article(url):
    d = driver()
    try:
        d.get(url)
    except Exception:
        pass   # page-load timeout: read what rendered
    time.sleep(random.uniform(1.5, 2.8))
    r = d.execute_script(READ_JS) or {}
    if r.get('challenge'):
        raise RuntimeError('challenge page shown — skipped')
    return r


LISTING_JS = r"""
const host = location.host;
const seen = new Set(), out = [];
for (const a of document.querySelectorAll('a[href]')) {
  const u = new URL(a.href, location.href);
  if (u.host !== host || seen.has(u.pathname)) continue;
  const t = (a.innerText || '').trim();
  const path = u.pathname.replace(/\/$/, '');
  if (t.length < 35 || path.split('/').length < 2 || /\/(tag|category|author|page|about|contact|newsletter|events|webinars?|subscribe|library|topics?)\b/i.test(path)) continue;
  if (!/[a-z]-[a-z]+-[a-z]/i.test(path)) continue;     // article slugs look like words-joined-by-hyphens
  seen.add(u.pathname); out.push({ url: u.origin + u.pathname, title: t.split('\n')[0].slice(0, 200) });
  if (out.length >= 40) break;
}
return out;
"""


def read_listing(src, per, cutoff):
    d = driver()
    try:
        d.get(src['url'])
    except Exception:
        pass
    time.sleep(random.uniform(2.5, 4.0))
    if CHALLENGE.search(d.title or ''):
        raise RuntimeError('front page showed a challenge — skipped')
    links = d.execute_script(LISTING_JS) or []
    return [{'source': src['name'], 'url': l['url'], 'title': l['title'], 'published': None, 'feed_text': '', 'kind': 'article', 'via': 'listing'} for l in links[: per]]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--config', required=True)
    ap.add_argument('--out', required=True)
    a = ap.parse_args()
    cfg = json.load(open(a.config))
    known = set(cfg.get('known', []))
    per = int(cfg.get('per_source', 6))
    cutoff = (datetime.now(timezone.utc) - timedelta(days=int(cfg.get('max_age_days', 30)))).isoformat()
    items, errors, health, skipped_items = [], [], {}, []
    for src in cfg['sources']:
        t0 = time.time()
        try:
            reader = {'rss': read_rss, 'status': read_status, 'listing': read_listing}[src['type']]
            # Algorithm history is worth a year, not a month.
            src_cut = (datetime.now(timezone.utc) - timedelta(days=400)).isoformat() if src['type'] == 'status' else cutoff
            got = reader(src, 15 if src['type'] == 'status' else per, src_cut)
            fresh = [g for g in got if g['url'] and g['url'] not in known]
            read = 0
            skipped = {}
            for g in fresh:
                if g['kind'] == 'article' and len(g.get('feed_text') or '') < 1500:
                    if not allowed(g['url']):
                        g['skipped'] = 'robots.txt disallows'
                        continue
                    try:
                        r = read_article(g['url'])
                        g['text'] = r.get('text', '')
                        g['title'] = g['title'] or r.get('title', '')
                        g['published'] = g['published'] or parse_date(r.get('published'))
                        g['author'] = r.get('author', '')
                        g['via'] = (g.get('via', 'rss') + '+selenium')
                        read += 1
                    except Exception as e:
                        g['skipped'] = str(e)[:160]
                        continue
                else:
                    g['text'] = g.get('feed_text', '')
                if g.get('published') and g['published'] < (src_cut if src['type'] == 'status' else cutoff):
                    continue
                if len(g.get('text') or '') < 200 and g['kind'] != 'google_status':
                    g['skipped'] = 'article body too short to read'
                    continue
                g.pop('feed_text', None)
                items.append(g)
            for g in fresh:
                if g.get('skipped'):
                    skipped[g['skipped']] = skipped.get(g['skipped'], 0) + 1
                    skipped_items.append({'source': src['name'], 'url': g['url'], 'title': g.get('title', ''), 'published': g.get('published'), 'reason': g['skipped']})
            health[src['name']] = {'ok': True, 'listed': len(got), 'new': len(fresh), 'read_with_selenium': read, 'skipped': skipped, 'seconds': round(time.time() - t0, 1)}
        except Exception as e:
            health[src['name']] = {'ok': False, 'error': str(e)[:200], 'seconds': round(time.time() - t0, 1)}
            errors.append(f"{src['name']}: {str(e)[:200]}")
        print(json.dumps({'source': src['name'], **health[src['name']]}), flush=True)
        json.dump({'items': items, 'errors': errors, 'health': health, 'skipped': skipped_items}, open(a.out + '.tmp', 'w'))
        os.replace(a.out + '.tmp', a.out)
    if _driver:
        try:
            _driver.quit()
        except Exception:
            pass
    json.dump({'items': items, 'errors': errors, 'health': health, 'skipped': skipped_items}, open(a.out + '.tmp', 'w'))
    os.replace(a.out + '.tmp', a.out)
    print(json.dumps({'ok': True, 'items': len(items)}))


if __name__ == '__main__':
    main()
