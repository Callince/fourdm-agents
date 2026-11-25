#!/usr/bin/env python3
"""SEO++ SERP probe (Selenium) — the LAST-resort ranking source.

The primary ranking routes are licensed SERP APIs (DataForSEO live/historical
SERPs, Apify's Google Search actor): they are what makes ranking collection
reliable at volume without depending on this machine's IP. This probe exists
for when neither is configured, and it is deliberately conservative:

  • one browser, one query at a time, human pace (randomised 8–20 s gaps,
    the query typed into the search box rather than fired as URLs);
  • consent screens are answered with the "reject" option;
  • the moment a block page appears (Google /sorry, "unusual traffic",
    a CAPTCHA frame, Bing's challenge) the probe STOPS and reports
    `blocked: true`. It never tries to solve or bypass a challenge.

usage: serp.py --queries q.json --out out.json [--engine bing|google] [--gl in] [--hl en] [--max 30]
"""
import argparse, json, os, random, re, time
from urllib.parse import urlparse, quote_plus

from selenium import webdriver
from selenium.webdriver.chrome.options import Options
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys

# The Chrome actually installed (lib/probe.js passes its version): a user agent a year out of date,
# or one that disagrees with the browser running it, is itself a bot signal.
# Without it (a probe started on its own) the version is estimated: Chrome ships a major release every 4 weeks.
CHROME_MAJOR = (os.environ.get('SP_CHROME_VERSION') or str(141 + (__import__('datetime').date.today() - __import__('datetime').date(2025, 9, 30)).days // 28)).split('.')[0]
UA = ('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 '
      f'(KHTML, like Gecko) Chrome/{CHROME_MAJOR}.0.0.0 Safari/537.36')
ADULT = re.compile(r'porn|xvideo|xnxx|redtube|youporn|xhamster|xgroovy|sex|escort|onlyfans|casino|bet365', re.I)
STOPW = set('a an and the of for in on at to with by from or vs best top new online near me india how what why is are'.split())


def trustworthy(q, organic):
    """A results page is used only if it is plausibly the real one: no adult/
    gambling domains, and at least 40% of titles/URLs share a word with the query."""
    if not organic:
        return False, 'no results'
    if sum(1 for o in organic if ADULT.search(o['domain'] + ' ' + o.get('title', ''))) >= 1:
        return False, 'spam results (engine served junk to automation)'
    toks = [t for t in re.findall(r'[a-z0-9]+', q.lower()) if t not in STOPW and len(t) > 2]
    if not toks:
        return True, ''
    hit = sum(1 for o in organic if any(t in (o.get('title', '') + ' ' + o['url']).lower() for t in toks))
    return (hit / len(organic) >= 0.4), ('' if hit / len(organic) >= 0.4 else f'only {hit}/{len(organic)} results relate to the query')


BLOCK = re.compile(r'unusual traffic|/sorry/|recaptcha|captcha|are you a robot|verify you are human|challenge', re.I)


def host(u):
    h = urlparse(u).netloc.lower()
    return h[4:] if h.startswith('www.') else h


def build(headless=True):
    o = Options()
    if headless:
        o.add_argument('--headless=new')
    o.add_argument('--window-size=1280,900')
    o.add_argument(f'--user-agent={UA}')
    o.add_argument('--lang=en-IN')
    d = webdriver.Chrome(options=o)
    try:
        d.command_executor._client_config.timeout = 60
    except Exception:
        pass
    d.set_page_load_timeout(35)
    return d


def blocked(d):
    try:
        return bool(BLOCK.search(d.current_url) or BLOCK.search((d.page_source or '')[:60000]) and not d.find_elements(By.CSS_SELECTOR, '#search, #b_results'))
    except Exception:
        return False


def consent(d):
    for xp in ["//button[contains(., 'Reject all')]", "//button[contains(., 'Reject')]", "//button[@id='bnp_btn_reject']", "//button[contains(., 'Decline')]"]:
        try:
            for b in d.find_elements(By.XPATH, xp):
                if b.is_displayed():
                    b.click()
                    time.sleep(1.0)
                    return
        except Exception:
            pass


def type_query(d, box, q):
    box.clear()
    for ch in q:
        box.send_keys(ch)
        time.sleep(random.uniform(0.04, 0.16))
    time.sleep(random.uniform(0.3, 0.9))
    box.send_keys(Keys.ENTER)


def parse_google(d):
    out, seen = [], set()
    for a in d.find_elements(By.CSS_SELECTOR, '#search a:has(h3)'):
        href = a.get_attribute('href') or ''
        if not href.startswith('http') or 'google.' in host(href) or href in seen:
            continue
        seen.add(href)
        out.append({'pos': len(out) + 1, 'url': href, 'domain': host(href), 'title': (a.text or '').split('\n')[0][:200]})
    feats = []
    src = d.page_source
    for name, rx in [('people_also_ask', r'People also ask'), ('ai_overview', r'AI Overview'), ('local_pack', r'class="[^"]*rllt'), ('shopping', r'Shopping|commercial-unit')]:
        if re.search(rx, src):
            feats.append(name)
    paa = [e.text.strip().lower() for e in d.find_elements(By.CSS_SELECTOR, 'div[jsname] div[role="button"] span') if e.text.strip().endswith('?')][:8]
    return out, feats, paa


def bing_target(href):
    """Bing wraps results in bing.com/ck/a?...&u=a1<base64url(target)>."""
    try:
        from urllib.parse import urlparse, parse_qs
        import base64
        q = parse_qs(urlparse(href).query)
        u = (q.get('u') or [''])[0]
        if u.startswith('a1'):
            b = u[2:]
            return base64.urlsafe_b64decode(b + '=' * (-len(b) % 4)).decode('utf8', 'ignore')
    except Exception:
        pass
    return href


def parse_bing(d):
    out = []
    for a in d.find_elements(By.CSS_SELECTOR, '#b_results li.b_algo h2 a'):
        href = a.get_attribute('href') or ''
        if 'bing.com/ck/' in href:
            href = bing_target(href)
        if 'bing.com' in host(href):
            continue
        if href.startswith('http'):
            out.append({'pos': len(out) + 1, 'url': href, 'domain': host(href), 'title': a.text[:200]})
    feats = ['people_also_ask'] if d.find_elements(By.CSS_SELECTOR, '.b_rs, #relatedQnAListDisplay') else []
    return out, feats, []


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--queries', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--engine', default='bing')
    ap.add_argument('--gl', default='in')
    ap.add_argument('--hl', default='en')
    ap.add_argument('--max', type=int, default=30)
    a = ap.parse_args()
    queries = json.load(open(a.queries))[: a.max]
    d = build()
    results, status = [], {'blocked': False, 'engine': a.engine}
    try:
        home = f'https://www.google.com/?hl={a.hl}&gl={a.gl}' if a.engine == 'google' else f'https://www.bing.com/?cc={a.gl}&setlang={a.hl}'
        d.get(home)
        time.sleep(random.uniform(1.5, 3.0))
        consent(d)
        for i, q in enumerate(queries):
            if blocked(d):
                status['blocked'] = True
                status['blocked_at'] = q
                break
            try:
                box = d.find_element(By.NAME, 'q')
                type_query(d, box, q)
            except Exception:
                d.get((f'https://www.google.com/search?q={quote_plus(q)}&hl={a.hl}&gl={a.gl}' if a.engine == 'google'
                       else f'https://www.bing.com/search?q={quote_plus(q)}&cc={a.gl}'))
            time.sleep(random.uniform(2.0, 3.5))
            if blocked(d):
                status['blocked'] = True
                status['blocked_at'] = q
                break
            parse = parse_google if a.engine == 'google' else parse_bing
            organic, feats, paa = parse(d)
            if not organic:
                # Results sometimes paint late, or the typed search did not submit:
                # wait, re-read, then fall back to loading the results URL.
                time.sleep(2.5)
                organic, feats, paa = parse(d)
            if not organic and not blocked(d):
                d.get((f'https://www.google.com/search?q={quote_plus(q)}&hl={a.hl}&gl={a.gl}' if a.engine == 'google'
                       else f'https://www.bing.com/search?q={quote_plus(q)}&cc={a.gl}'))
                time.sleep(random.uniform(2.5, 4.0))
                organic, feats, paa = parse(d)
            ok, why = trustworthy(q, organic)
            if not ok:
                status.setdefault('untrusted', []).append({'keyword': q, 'why': why})
                print(json.dumps({'progress': i + 1, 'of': len(queries), 'keyword': q, 'untrusted': why}), flush=True)
                time.sleep(random.uniform(8, 20))
                continue
            results.append({'keyword': q.lower(), 'organic': organic[:20], 'features': feats, 'paa': paa, 'source': f'selenium:{a.engine}'})
            print(json.dumps({'progress': i + 1, 'of': len(queries), 'keyword': q, 'results': len(organic)}), flush=True)
            json.dump({'status': status, 'serps': results}, open(a.out + '.tmp', 'w'))
            os.replace(a.out + '.tmp', a.out)
            # Reading time: a person looks at the page before the next search.
            try:
                d.execute_script('window.scrollBy(0, 600)')
            except Exception:
                pass
            time.sleep(random.uniform(8, 20))
    finally:
        try:
            d.quit()
        except Exception:
            pass
    json.dump({'status': status, 'serps': results}, open(a.out + '.tmp', 'w'))
    os.replace(a.out + '.tmp', a.out)
    print(json.dumps({'ok': True, 'serps': len(results), 'blocked': status['blocked']}))


if __name__ == '__main__':
    main()
