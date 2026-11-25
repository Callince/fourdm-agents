#!/usr/bin/env python3
"""SEOAudit++ Google Business listing + Google Shopping probe (Selenium).

The CURRENT public state of the brand's and each competitor's Google Business
listing (Google Maps) and of their products on Google Shopping, read the way a
person sees it — the licensed DataForSEO business/merchant data is the primary,
volume source; this probe confirms what is live on Google right now.

Same rules as the SERP probe:
  • one headless Chrome with a current desktop Chrome user agent, en-IN;
  • explicit waits for the page to paint (WebDriverWait up to 15 s), then a
    reading pause, and randomised 6–14 s gaps between pages (human pace);
  • consent screens are answered with "Reject all";
  • the moment a block page appears (/sorry, "unusual traffic", a CAPTCHA) the
    probe STOPS and reports `blocked: true` — it never solves or bypasses one.

usage: places.py --jobs jobs.json --out out.json
  jobs: [{"kind": "maps", "who": "Komaki", "domain": "komaki.in", "query": "Komaki electric scooter Mumbai"},
         {"kind": "shopping", "who": "Komaki", "domain": "komaki.in", "query": "komaki electric scooter"}]
"""
import argparse, json, os, random, re, time
from urllib.parse import quote_plus, urlparse

from selenium import webdriver
from selenium.webdriver.chrome.options import Options
from selenium.webdriver.common.by import By
from selenium.webdriver.support.ui import WebDriverWait

# The Chrome actually installed (lib/probe.js passes its version): a user agent a year out of date,
# or one that disagrees with the browser running it, is itself a bot signal.
# Without it (a probe started on its own) the version is estimated: Chrome ships a major release every 4 weeks.
CHROME_MAJOR = (os.environ.get('SP_CHROME_VERSION') or str(141 + (__import__('datetime').date.today() - __import__('datetime').date(2025, 9, 30)).days // 28)).split('.')[0]
UA = ('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 '
      f'(KHTML, like Gecko) Chrome/{CHROME_MAJOR}.0.0.0 Safari/537.36')
BLOCK = re.compile(r'unusual traffic|are you a robot|verify you are human', re.I)
NUM = re.compile(r'[\d,.]+')


def host(u):
    h = urlparse(u or '').netloc.lower()
    return h[4:] if h.startswith('www.') else h


def build():
    o = Options()
    o.add_argument('--headless=new')
    o.add_argument('--window-size=1366,900')
    o.add_argument(f'--user-agent={UA}')
    o.add_argument('--lang=en-IN')
    d = webdriver.Chrome(options=o)
    try:
        d.command_executor._client_config.timeout = 60
    except Exception:
        pass
    d.set_page_load_timeout(40)
    return d


def blocked(d):
    try:
        # Normal Google pages mention reCAPTCHA in their scripts, so the page SOURCE proves nothing:
        # only the /sorry/ page, a visible challenge frame or the visible block text count.
        if '/sorry/' in d.current_url:
            return True
        if any(f.is_displayed() for f in d.find_elements(By.CSS_SELECTOR, 'iframe[src*="recaptcha"]')):
            return True
        return bool(BLOCK.search(d.find_element(By.TAG_NAME, 'body').text[:4000]))
    except Exception:
        return False


def consent(d):
    for xp in ["//button[contains(., 'Reject all')]", "//button[contains(., 'Reject')]", "//form[contains(@action,'consent')]//button"]:
        try:
            for b in d.find_elements(By.XPATH, xp):
                if b.is_displayed():
                    b.click()
                    time.sleep(1.2)
                    return True
        except Exception:
            pass
    return False


def wait_any(d, css_list, timeout=15):
    try:
        WebDriverWait(d, timeout, poll_frequency=0.5).until(lambda x: any(x.find_elements(By.CSS_SELECTOR, c) for c in css_list) or blocked(x))
        return True
    except Exception:
        return False


def text(d, css):
    try:
        el = d.find_elements(By.CSS_SELECTOR, css)
        return el[0].text.strip() if el else ''
    except Exception:
        return ''


def attr(d, css, a):
    try:
        el = d.find_elements(By.CSS_SELECTOR, css)
        return (el[0].get_attribute(a) or '').strip() if el else ''
    except Exception:
        return ''


def read_listing(d):
    """The open listing panel on Google Maps."""
    name = text(d, 'h1')
    rec = {'name': '' if name.strip().lower() in ('results', 'google maps') else name}
    lbl = attr(d, 'div.F7nice span[aria-label*="star"], span[role="img"][aria-label*="star"]', 'aria-label')
    m = re.search(r'([\d.]+)\s*star', lbl)
    rec['rating'] = float(m.group(1)) if m else None
    rv = attr(d, 'div.F7nice span[aria-label*="review"], button[aria-label*="review"]', 'aria-label') or text(d, 'div.F7nice')
    m = re.search(r'([\d,]+)\s*review', rv) or re.search(r'\(([\d,]+)\)', rv)
    rec['reviews'] = int(m.group(1).replace(',', '')) if m else None
    rec['category'] = text(d, 'button[jsaction*="category"]')
    rec['address'] = attr(d, 'button[data-item-id="address"]', 'aria-label').replace('Address: ', '')
    rec['website'] = attr(d, 'a[data-item-id="authority"]', 'href')
    rec['phone'] = attr(d, 'button[data-item-id^="phone"]', 'aria-label').replace('Phone: ', '')
    rec['hours'] = bool(d.find_elements(By.CSS_SELECTOR, '[data-item-id="oh"], div[aria-label*="Hours"], table.eK4R0e'))
    page = (d.page_source or '')[:400000]
    rec['claim_prompt'] = bool(re.search(r'Claim this business|Own this business\?', page))
    rec['photos'] = bool(d.find_elements(By.CSS_SELECTOR, 'button[aria-label*="Photo"], button[jsaction*="heroHeaderImage"]'))
    rec['url'] = d.current_url
    return rec


def maps(d, q):
    d.get(f'https://www.google.com/maps/search/{quote_plus(q)}?hl=en&gl=in')
    wait_any(d, ['h1', 'div[role="feed"]'], 15)
    if blocked(d):
        return None
    consent(d)
    # Several results: open the first one (the listing Google ranks first for the query).
    if d.find_elements(By.CSS_SELECTOR, 'div[role="feed"]') and not text(d, 'h1.DUwDvf'):
        try:
            first = d.find_elements(By.CSS_SELECTOR, 'div[role="feed"] a.hfpxzc')
            results = [a.get_attribute('aria-label') for a in first[:5]]
            if first:
                first[0].click()
                wait_any(d, ['h1.DUwDvf', 'h1'], 15)
                time.sleep(random.uniform(1.5, 3.0))
        except Exception:
            results = []
    else:
        results = []
    if blocked(d):
        return None
    rec = read_listing(d)
    rec['other_results'] = results
    return rec


def shopping(d, q):
    d.get(f'https://www.google.com/search?q={quote_plus(q)}&tbm=shop&hl=en&gl=in')
    wait_any(d, ['div.sh-dgr__content', 'div.sh-dlr__list-result', 'div[data-docid]', '#search', 'g-inner-card'], 15)
    if blocked(d):
        return None
    consent(d)
    time.sleep(random.uniform(1.5, 3.0))
    tiles = []
    for t in d.find_elements(By.CSS_SELECTOR, 'div.sh-dgr__content, div.sh-dlr__list-result, div[data-docid], div.i0X6df')[:40]:
        try:
            tx = t.text.strip().split('\n')
            price = next((x for x in tx if re.search(r'₹|Rs\.?|INR', x)), '')
            seller = next((x for x in tx if re.search(r'\.(com|in|co)\b|from |by ', x, re.I)), '') or (tx[2] if len(tx) > 2 else '')
            tiles.append({'title': tx[0][:140] if tx else '', 'price': price[:40], 'seller': seller[:80], 'raw': ' | '.join(tx[:6])[:300]})
        except Exception:
            continue
    return {'tiles': tiles, 'url': d.current_url}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--jobs', required=True)
    ap.add_argument('--out', required=True)
    a = ap.parse_args()
    jobs = json.load(open(a.jobs))
    status, results = {'blocked': False}, []
    d = build()

    def save():
        json.dump({'status': status, 'results': results}, open(a.out + '.tmp', 'w'))
        os.replace(a.out + '.tmp', a.out)
    try:
        d.get('https://www.google.com/?hl=en&gl=in')
        time.sleep(random.uniform(1.5, 3.0))
        consent(d)
        for i, j in enumerate(jobs):
            if blocked(d):
                status.update(blocked=True, blocked_at=j.get('query'))
                break
            try:
                r = maps(d, j['query']) if j['kind'] == 'maps' else shopping(d, j['query'])
            except Exception as e:  # noqa: BLE001
                r = {'error': f'{type(e).__name__}: {str(e)[:120]}'}
            if r is None:
                status.update(blocked=True, blocked_at=j.get('query'))
                break
            results.append({**j, **r})
            print(json.dumps({'progress': i + 1, 'of': len(jobs), 'kind': j['kind'], 'who': j.get('who')}), flush=True)
            save()
            try:
                d.execute_script('window.scrollBy(0, 500)')
            except Exception:
                pass
            time.sleep(random.uniform(6, 14))
    finally:
        try:
            d.quit()
        except Exception:
            pass
    save()
    print(json.dumps({'ok': True, 'results': len(results), 'blocked': status['blocked']}))


if __name__ == '__main__':
    main()
