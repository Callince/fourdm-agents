#!/usr/bin/env python3
"""WebTester+ site probe — the Selenium test harness.

One run of this script is one website, measured the way a browser builds it:

  desktop pass   headless Chrome at 1366x900, cold cache. For every page: the
                 in-page collector (collect.js), Web Vitals observers
                 (observer.js), navigation + resource timing, every network
                 response from the DevTools log, console errors, and — on the
                 first few pages — true CSS and JS code coverage from the
                 DevTools protocol (the same data Chrome's Coverage tab shows).
  mobile pass    390x844 @3x, touch, 4x CPU slowdown and Slow-4G network (the
                 profile Lighthouse uses for mobile), on the home page and the
                 top pages. Includes one REAL interaction — opening the mobile
                 menu — so there is a measured interaction latency, not a guess.
  forms pass     each distinct form tested empty / invalid / valid inside the
                 forms.js sandbox (nothing is sent unless --forms submit).
  media pass     frames grabbed from on-page <video> elements, so the text burnt
                 into video can be spell-checked like any other copy.

Node starts this script, reads progress events from stdout (one JSON object per
line) and the full result from --out.
"""
import argparse
import base64
import io
import json
import os
import re
import sys
import time
import traceback
from urllib.parse import urlparse, urlunparse, parse_qsl, urlencode

from selenium import webdriver
from selenium.common.exceptions import TimeoutException, WebDriverException
from selenium.webdriver.common.by import By
from selenium.webdriver.support.ui import WebDriverWait

from robust import Browser, Hung, Dead, dumps, write_json_atomic, reap_orphans, TRACKERS, VIDEO, CHAT
import human

try:
    from PIL import Image
except Exception:  # Pillow is optional; screenshots are then saved as PNG
    Image = None

HERE = os.path.dirname(os.path.abspath(__file__))
read = lambda n: open(os.path.join(HERE, n), encoding='utf-8').read()
COLLECT_JS = read('collect.js')
OBSERVER_JS = read('observer.js')
FORMS_JS = read('forms.js')
# The sweep collector is an expression; strip its header comment so "return"
# is not followed by a line break (which would return undefined).
SWEEP_JS = 'return ' + re.sub(r'^\s*/\*.*?\*/\s*', '', read('sweep.js'), flags=re.S)

# A normal desktop Chrome UA with an honest suffix. Some sites refuse the
# "HeadlessChrome" token outright; this identifies the tool without being
# turned away for the headless mode alone. It does not attempt to get past
# CAPTCHAs or bot challenges — a challenged page is reported as blocked.
DESKTOP_UA = ('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 '
              '(KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36 WebTesterPlus/1.0')
MOBILE_UA = ('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 '
             '(KHTML, like Gecko) Chrome/152.0.0.0 Mobile Safari/537.36 WebTesterPlus/1.0')

FAST = False      # --fast: DOMContentLoaded + short settle, no autoplay (see main)

# A site whose pages keep freezing on scroll (its own JavaScript saturates the
# browser) is not scrolled any more once that is established: every freeze
# costs a timeout and a browser restart, and the freeze is already recorded.
# Load-time measurements and the full content are still collected.
CAREFUL = {'forced': False, 'froze': 0, 'pages': 0}
ENV = {}             # the harness's own environment (architecture, emulation) — stored with every result


def careful():
    c = CAREFUL
    return c['forced'] or (c['froze'] >= 2 and c['froze'] >= 0.3 * max(1, c['pages']))


def learn(page):
    with _learn_lock:
        CAREFUL['pages'] += 1
        if page.get('froze'):
            CAREFUL['froze'] += 1

SKIP_EXT = re.compile(r'\.(pdf|jpe?g|png|gif|webp|avif|svg|ico|zip|rar|7z|gz|mp4|webm|mov|mp3|wav|docx?|xlsx?|pptx?|csv|xml|json|txt|woff2?|ttf|otf|eot|css|js)(\?|$)', re.I)
TRACKING = re.compile(r'^(utm_|gclid|fbclid|mc_|_ga|ref$|source$)', re.I)
BLOCKED_TITLE = re.compile(r'just a moment|attention required|access denied|are you a robot|verify you are human|request blocked|403 forbidden', re.I)


import threading
_emit_lock = threading.Lock()
_learn_lock = threading.Lock()


def emit(event, **kw):
    with _emit_lock:
        print(dumps({'event': event, **kw}), flush=True)


def norm_url(u):
    """Canonical form for de-duplication: no fragment, no tracking params,
    no trailing slash difference, host lower-cased."""
    try:
        p = urlparse(u)
        if p.scheme not in ('http', 'https'):
            return None
        q = [(k, v) for k, v in parse_qsl(p.query, keep_blank_values=True) if not TRACKING.match(k)]
        path = p.path or '/'
        if len(path) > 1 and path.endswith('/'):
            path = path[:-1]
        return urlunparse((p.scheme, p.netloc.lower(), path, '', urlencode(q), ''))
    except Exception:
        return None


def same_site(a, b):
    ha = urlparse(a).netloc.lower().replace('www.', '')
    hb = urlparse(b).netloc.lower().replace('www.', '')
    return ha == hb


# ---------------------------------------------------------------- driver ----
def make_driver(mobile=False, media=False):
    o = webdriver.ChromeOptions()
    # Behave like a visitor's Chrome: its pop-up blocker stays ON (chromedriver
    # switches it off by default), permission prompts (notifications, location)
    # are answered "block" instead of waiting forever, and a stray alert() is
    # dismissed rather than freezing every later command.
    o.add_experimental_option('excludeSwitches', ['disable-popup-blocking'])
    o.add_experimental_option('prefs', {'profile.default_content_setting_values.notifications': 2,
                                        'profile.default_content_setting_values.geolocation': 2,
                                        'profile.default_content_setting_values.media_stream': 2})
    o.set_capability('unhandledPromptBehavior', 'dismiss and notify')
    if os.environ.get('WT_CHROME_BINARY'):
        o.binary_location = os.environ['WT_CHROME_BINARY']       # e.g. Debian's chromium in the Docker image
    o.add_argument('--headless=new')
    o.add_argument('--no-sandbox')
    o.add_argument('--disable-dev-shm-usage')
    o.add_argument('--hide-scrollbars')
    o.add_argument('--mute-audio')
    o.add_argument('--disable-features=Translate,OptimizationHints,MediaRouter')
    o.add_argument('--window-size=1366,900')
    o.add_argument('--lang=en-US')
    if media:
        o.add_argument('--autoplay-policy=no-user-gesture-required')
    elif FAST:
        # Autoplaying video keeps a decoder busy on every page; the video pass
        # loads and samples each video explicitly, so nothing is lost.
        o.add_argument('--autoplay-policy=user-gesture-required')
    o.add_argument('--user-agent=' + (MOBILE_UA if mobile else DESKTOP_UA))
    o.set_capability('goog:loggingPrefs', {'performance': 'ALL', 'browser': 'ALL'})
    o.page_load_strategy = 'eager' if FAST else 'normal'
    d = webdriver.Chrome(options=o)
    d.set_page_load_timeout(LOAD_TIMEOUT())
    d.set_script_timeout(SCRIPT_TIMEOUT())
    tab_setup(d, mobile)
    return d


# How long one page may take to reach DOMContentLoaded / one script may run
# before the page counts as frozen. A frozen page then costs this long once,
# instead of every later command waiting on it.
LOAD_TIMEOUT = lambda: 25 if FAST else 45
SCRIPT_TIMEOUT = lambda: 10 if FAST else 25
PAGE_BUDGET = lambda: 60 if FAST else 150
LAG_LIMIT = lambda: 6 if FAST else 12


def tab_setup(d, mobile=False):
    """Per-tab DevTools setup — re-applied to the fresh tab after a recovery."""
    cdp = d.execute_cdp_cmd
    cdp('Network.enable', {})
    # Cold cache on every page: each measurement is a first visit, which is the
    # visit that decides whether someone stays.
    cdp('Network.setCacheDisabled', {'cacheDisabled': True})
    cdp('Page.addScriptToEvaluateOnNewDocument', {'source': OBSERVER_JS})
    if mobile:
        cdp('Emulation.setDeviceMetricsOverride', {'width': 390, 'height': 844, 'deviceScaleFactor': 3, 'mobile': True})
        cdp('Emulation.setUserAgentOverride', {'userAgent': MOBILE_UA, 'platform': 'Android'})
        cdp('Emulation.setTouchEmulationEnabled', {'enabled': True, 'maxTouchPoints': 5})
        cdp('Emulation.setCPUThrottlingRate', {'rate': 4})
        # Lighthouse's "Slow 4G": 150ms RTT, 1.6 Mbps down, 750 kbps up.
        cdp('Network.emulateNetworkConditions', {'offline': False, 'latency': 150,
                                                 'downloadThroughput': int(1.6 * 1024 * 1024 / 8),
                                                 'uploadThroughput': int(750 * 1024 / 8)})


def open_browser(mobile=False, media=False, name=''):
    return Browser(lambda: make_driver(mobile, media), lambda d: tab_setup(d, mobile),
                   script_timeout=SCRIPT_TIMEOUT(), load_timeout=LOAD_TIMEOUT(), name=name, lag_limit=LAG_LIMIT(),
                   cmd_timeout=10 if FAST else 20)


def drain(d, kind='performance'):
    try:
        return d.get_log(kind)
    except Exception:
        return []


# ------------------------------------------------------------ network log ----
def parse_network(entries, page_url):
    reqs = {}
    doc_headers, doc_status, doc_protocol = {}, None, ''
    for e in entries:
        try:
            m = json.loads(e['message'])['message']
        except Exception:
            continue
        meth, p = m.get('method', ''), m.get('params', {})
        rid = p.get('requestId')
        if meth == 'Network.requestWillBeSent':
            r = reqs.setdefault(rid, {})
            r.update(url=p['request']['url'], method=p['request'].get('method'), type=p.get('type', ''),
                     initiator=(p.get('initiator') or {}).get('type', ''))
            if p.get('redirectResponse'):
                r['redirects'] = r.get('redirects', 0) + 1
        elif meth == 'Network.responseReceived':
            resp = p.get('response', {})
            h = {k.lower(): v for k, v in (resp.get('headers') or {}).items()}
            r = reqs.setdefault(rid, {})
            r.update(url=resp.get('url', r.get('url')), status=resp.get('status'), mime=resp.get('mimeType', ''),
                     protocol=resp.get('protocol', ''), encoding=h.get('content-encoding', ''),
                     cache=h.get('cache-control', ''), fromCache=bool(resp.get('fromDiskCache') or resp.get('fromServiceWorker')),
                     type=p.get('type', r.get('type', '')), server=h.get('server', ''))
            if p.get('type') == 'Document' and doc_status is None:
                doc_status, doc_protocol = resp.get('status'), resp.get('protocol', '')
                doc_headers = {k: v[:300] for k, v in h.items()}
        elif meth == 'Network.loadingFinished':
            reqs.setdefault(rid, {})['bytes'] = int(p.get('encodedDataLength') or 0)
        elif meth == 'Network.loadingFailed':
            r = reqs.setdefault(rid, {})
            r.update(failed=p.get('errorText', 'failed'), blocked=p.get('blockedReason', ''), type=p.get('type', r.get('type', '')))
    out = []
    for rid, r in reqs.items():
        if not r.get('url') or r['url'].startswith('data:'):
            continue
        out.append({k: r.get(k) for k in ('url', 'method', 'type', 'status', 'mime', 'bytes', 'protocol', 'encoding',
                                          'cache', 'fromCache', 'failed', 'blocked', 'redirects', 'server', 'initiator') if r.get(k) not in (None, '')})
    return out, doc_status, doc_headers, doc_protocol


THROTTLED = (429, 503)


def _outcome_rank(o):
    """Which of several requests for one URL best explains an image that did
    not render: a rate limit, then an HTTP error, a network error, a request
    the test blocked or the page cancelled, and last a success."""
    if o in THROTTLED:
        return 5
    if isinstance(o, int):
        return 4 if o >= 400 else 1
    if o == 'blocked by the test' or 'ERR_ABORTED' in str(o):
        return 2
    return 3


def request_outcomes(net):
    """URL → how the browser's own request(s) for it ended: an HTTP status or
    the network error (see _outcome_rank when a URL was requested twice)."""
    out = {}
    for r in net or []:
        u = r.get('url')
        if not u:
            continue
        st = r.get('status')
        if isinstance(st, int):
            o = st
        elif r.get('failed'):
            ours = r.get('blocked') == 'inspector' or 'BLOCKED_BY_CLIENT' in (r.get('failed') or '')
            o = 'blocked by the test' if ours else r['failed']
        else:
            continue
        if u not in out or _outcome_rank(o) > _outcome_rank(out[u]):
            out[u] = o
    return out


def image_failure(outcome):
    """Why an <img> that did not render failed — or None if it is not the
    site's fault: the site rate-limited this test (429/503), the test itself
    blocked the request (trackers), or the page cancelled it (srcset switch,
    navigation). Those are never reported as broken images."""
    if outcome in THROTTLED:
        return 'throttled'
    if outcome == 'blocked by the test' or (isinstance(outcome, str) and 'ERR_ABORTED' in outcome):
        return None
    if isinstance(outcome, int):
        return f'HTTP {outcome}' if outcome >= 400 else f'HTTP {outcome} but not a valid image'
    return outcome or 'failed to load'


def classify_images(urls, net, keylen=None):
    """Split failed image URLs into (broken [(url, why)], throttled count)."""
    oc = request_outcomes(net)
    if keylen:
        oc = {k[:keylen]: v for k, v in oc.items()}
    broken, throttled = [], 0
    for u in urls:
        why = image_failure(oc.get(u))
        if why == 'throttled':
            throttled += 1
        elif why:
            broken.append((u, why))
    return broken, throttled


def sweep_images(rec, net):
    """Keep only the sweep's broken images that are the site's fault."""
    if rec.get('brokenImages'):
        # sweep.js sends URLs cut to 200 characters — match on that.
        broken, throttled = classify_images(rec['brokenImages'], net, keylen=200)
        rec['brokenImages'] = [u for u, _ in broken]
        rec['brokenImageWhy'] = [w for _, w in broken]
        if throttled:
            rec['imagesThrottled'] = throttled


# --------------------------------------------------------------- coverage ----
def start_coverage(d):
    cdp = d.execute_cdp_cmd
    for c, a in (('DOM.enable', {}), ('CSS.enable', {}), ('CSS.startRuleUsageTracking', {}),
                 ('Profiler.enable', {}), ('Profiler.startPreciseCoverage', {'callCount': False, 'detailed': True})):
        try:
            cdp(c, a)
        except Exception:
            pass


def disjoint_used_bytes(functions):
    """Block coverage -> (total, used) bytes for one script.

    V8 reports nested ranges: a function range, then the blocks inside it that
    did or did not run. The innermost range decides whether a byte executed.
    A sweep over start/end events with a stack gives that in O(n log n)."""
    pts = []
    total = 0
    for f in functions:
        for r in f.get('ranges', []):
            s, e, c = r['startOffset'], r['endOffset'], r['count']
            total = max(total, e)
            pts.append((s, 1, -(e - s), c))   # start: longer ranges open first
            pts.append((e, 0, (e - s), c))    # end: closes before a start at the same offset
    if not pts:
        return 0, 0
    pts.sort()
    stack, used, last = [], 0, 0
    for off, kind, _, count in pts:
        if stack and stack[-1] > 0 and off > last:
            used += off - last
        last = off
        if kind == 1:
            stack.append(count)
        elif stack:
            stack.pop()
    return total, used


def stop_coverage(d, net_reqs):
    cdp = d.execute_cdp_cmd
    out = {'css': [], 'js': []}
    try:
        usage = cdp('CSS.stopRuleUsageTracking', {}).get('ruleUsage', [])
        by_sheet = {}
        for u in usage:
            s = by_sheet.setdefault(u['styleSheetId'], [])
            if u.get('used'):
                s.append((u['startOffset'], u['endOffset']))
            else:
                by_sheet.setdefault(u['styleSheetId'], s)
        # Match each stylesheet id back to its URL by comparing the start of its
        # text with the CSS responses on the page (CDP's stylesheet-added event
        # does not come through the chromedriver log).
        css_bodies = []
        for r in net_reqs:
            if r.get('type') == 'Stylesheet' and r.get('status') == 200:
                css_bodies.append(r['url'])
        for sid, ranges in by_sheet.items():
            try:
                text = cdp('CSS.getStyleSheetText', {'styleSheetId': sid}).get('text', '')
            except Exception:
                continue
            total = len(text.encode('utf-8'))
            if total < 200:
                continue
            ranges.sort()
            used, cur_s, cur_e = 0, None, None
            for s, e in ranges:
                if cur_e is None or s > cur_e:
                    if cur_e is not None:
                        used += cur_e - cur_s
                    cur_s, cur_e = s, e
                else:
                    cur_e = max(cur_e, e)
            if cur_e is not None:
                used += cur_e - cur_s
            head = re.sub(r'\s+', '', text[:400])[:120]
            out['css'].append({'id': sid, 'head': head, 'bytes': total, 'usedBytes': min(used, total)})
        out['cssUrls'] = css_bodies
    except Exception as e:
        out['cssError'] = str(e)[:200]
    try:
        cov = cdp('Profiler.takePreciseCoverage', {}).get('result', [])
        cdp('Profiler.stopPreciseCoverage', {})
        for s in cov:
            url = s.get('url') or ''
            if not url or url.startswith(('chrome-extension', 'devtools')):
                continue
            total, used = disjoint_used_bytes(s.get('functions', []))
            if total < 500:
                continue
            out['js'].append({'url': url, 'bytes': total, 'usedBytes': used})
    except Exception as e:
        out['jsError'] = str(e)[:200]
    return out


# ------------------------------------------------------------ screenshots ----
def save_image(png_bytes, path, max_w=1366, quality=62):
    if Image is None:
        path = path.rsplit('.', 1)[0] + '.png'
        open(path, 'wb').write(png_bytes)
        return os.path.basename(path)
    im = Image.open(io.BytesIO(png_bytes)).convert('RGB')
    if im.width > max_w:
        im = im.resize((max_w, int(im.height * max_w / im.width)))
    im.save(path, 'JPEG', quality=quality, optimize=True)
    return os.path.basename(path)


def clip_shot(d, rect, path, max_w=1366, scale=1):
    """Screenshot a document-coordinate rectangle without scrolling to it."""
    try:
        if not rect or rect.get('w', 0) < 10 or rect.get('h', 0) < 10:
            return None
        h = min(rect['h'], 4000)
        data = d.execute_cdp_cmd('Page.captureScreenshot', {
            'format': 'png', 'captureBeyondViewport': True,
            'clip': {'x': max(0, rect.get('x', 0)), 'y': max(0, rect['y']), 'width': rect['w'], 'height': h, 'scale': scale}})
        return save_image(base64.b64decode(data['data']), path, max_w=max_w)
    except Exception:
        return None


def section_shot(d, sel, path, max_w=900):
    """Scroll a section into view, let scroll-driven animation settle, and
    capture what a visitor sees there. Clipping a section out of a full-page
    render without scrolling to it shows sticky or scroll-scrubbed sections in
    their pre-scroll state — often a blank or single-colour box."""
    try:
        info = d.execute_script("""
          const e = document.querySelector(arguments[0]); if (!e) return null;
          const top = e.getBoundingClientRect().top + scrollY;
          window.scrollTo(0, Math.max(0, top - 10));
          return {h: e.getBoundingClientRect().height, vh: innerHeight};""", sel)
        if not info:
            return None
        # Let scroll-triggered animation reach its end state: two frames, then
        # a short quiet period, instead of a fixed 0.7 s.
        try:
            d.execute_async_script('const f = arguments[arguments.length - 1]; requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(f, 250)));')
        except Exception:
            time.sleep(0.3)
        r = d.execute_script("""
          const e = document.querySelector(arguments[0]); const b = e.getBoundingClientRect();
          return {x: Math.max(0, b.left), y: Math.max(0, b.top), w: Math.min(b.width, innerWidth), h: Math.min(b.height, innerHeight - Math.max(0, b.top))};""", sel)
        png = d.get_screenshot_as_png()
        if Image is None:
            return save_image(png, path, max_w=max_w)
        im = Image.open(io.BytesIO(png)).convert('RGB')
        k = im.width / d.execute_script('return innerWidth')
        box = (int(r['x'] * k), int(r['y'] * k), int((r['x'] + r['w']) * k), int((r['y'] + max(40, r['h'])) * k))
        buf = io.BytesIO(); im.crop(box).save(buf, 'PNG')
        return save_image(buf.getvalue(), path, max_w=max_w)
    except Exception:
        return None


def full_shot(d, path, max_w=1366, scale=1):
    try:
        m = d.execute_cdp_cmd('Page.getLayoutMetrics', {})
        cs = m.get('cssContentSize') or m.get('contentSize')
        w, h = int(cs['width']), int(min(cs['height'], 14000))
        data = d.execute_cdp_cmd('Page.captureScreenshot', {
            'format': 'png', 'captureBeyondViewport': True,
            'clip': {'x': 0, 'y': 0, 'width': w, 'height': h, 'scale': scale}})
        return save_image(base64.b64decode(data['data']), path, max_w=max_w, quality=55)
    except Exception:
        return None


def rect_of(d, sel):
    if not sel:
        return None
    try:
        return d.execute_script("""
          const e = document.querySelector(arguments[0]); if (!e) return null;
          const r = e.getBoundingClientRect();
          return {x: Math.round(r.left + scrollX), y: Math.round(r.top + scrollY), w: Math.round(r.width), h: Math.round(r.height)};""", sel)
    except Exception:
        return None


# ---------------------------------------------------------------- one page ----
def settle(d, max_wait=12):
    """Wait until the page has loaded and gone quiet (network + DOM), bounded.
    Accepts a WebDriver or a Browser; on a Browser a frozen page raises Hung."""
    if FAST:
        max_wait = min(max_wait, 6)
    if isinstance(d, Browser):
        return d.settle(max_wait=max_wait, quiet=0.4 if FAST else 0.8)
    end = time.time() + max_wait
    B = None
    while time.time() < end:
        try:
            # While loading, a page is legitimately busy (parsing, hydration): only
            # a command that gets no answer at all (a timeout -> Hung) counts here.
            state = B.js('return document.readyState', strict=True) if B else d.execute_script('return document.readyState')
            if state == 'complete':
                break
        except Hung:
            raise
        except Exception:
            pass
        time.sleep(0.25)
    time.sleep(1.2)


def scroll_through(d, pause=0.25, max_steps=18):
    """Scroll a page top to bottom. Kept for callers holding a bare WebDriver;
    Browser.scroll is the robust version (pop-ups, freezes, infinite feeds)."""
    if isinstance(d, Browser):
        return d.scroll(budget=25 if FAST else 45, pause=min(pause, 0.15) if FAST else pause, max_steps=min(max_steps, 10) if FAST else max_steps)
    if FAST:
        pause, max_steps = min(pause, 0.15), min(max_steps, 10)
    try:
        vh = d.execute_script('return window.innerHeight') or 800
        total = d.execute_script('return document.documentElement.scrollHeight') or 0
        y, steps = 0, 0
        while y < total and steps < max_steps:
            y += vh * 0.9
            d.execute_script('window.scrollTo(0, arguments[0])', y)
            time.sleep(pause)
            total = d.execute_script('return document.documentElement.scrollHeight') or total
            steps += 1
        d.execute_script('window.scrollTo(0, 0)')
        time.sleep(0.6)
    except Exception:
        pass


def probe_page(B, url, idx, out_dir, prefix, coverage=False, shot=False, mobile=False, interact=False, cookies=False, _retry=True):
    """One page, measured end to end — and never allowed to hang the run.

    Order: load -> first-screen screenshot (what a visitor sees, pop-ups
    included) -> pop-ups recorded and dismissed -> mobile menu tap -> scroll
    the whole page -> Web Vitals, resources, the full collector. If the page
    freezes at any step, its tab is abandoned and the page reloaded with its
    own scripts off, so its content is still collected; the freeze itself is
    recorded as a finding."""
    B.enable_js()
    drain(B.d)
    drain(B.d, 'browser')
    B.take_events()
    page = {'url': url, 'mobile': mobile, 'idx': idx}
    budget_end = time.time() + PAGE_BUDGET()
    stage = 'start'
    if coverage:
        start_coverage(B.d)
    t0 = time.time()
    shots = {}

    def budget(where):
        # A page that has used its whole time budget is too slow to test step
        # by step: it is measured as it stands (scripts off) instead.
        if time.time() > budget_end:
            raise Hung(f'the page used its {PAGE_BUDGET()}s test budget before {where} — every step was answering slowly')
    try:
        stage = 'load'
        nav = B.goto(url)
        if nav.get('timedOut'):
            page['timedOut'] = True
        settle(B)
        page['loadSeconds'] = round(time.time() - t0, 2)
        page['finalUrl'] = B.d.current_url
        stage = 'vitals at load'
        page['vitalsAtLoad'] = B.js('return window.__wt ? JSON.parse(JSON.stringify(window.__wt)) : null')
        page['nav'] = B.js("""
          const n = performance.getEntriesByType('navigation')[0]; if (!n) return null;
          return {ttfb: Math.round(n.responseStart), dcl: Math.round(n.domContentLoadedEventEnd), load: Math.round(n.loadEventEnd),
                  domInteractive: Math.round(n.domInteractive), transfer: n.transferSize, encoded: n.encodedBodySize,
                  decoded: n.decodedBodySize, protocol: n.nextHopProtocol, redirects: n.redirectCount, type: n.type};""")
        if shot:
            stage = 'screenshot'
            try:
                shots['viewport'] = save_image(B.run(B.d.get_screenshot_as_png), os.path.join(out_dir, f'{prefix}-p{idx}{"-m" if mobile else ""}-view.jpg'),
                                               max_w=480 if mobile else 1366)
            except Hung:
                raise
            except Exception:
                pass
        stage = 'pop-ups'
        budget('pop-ups')
        B.ping('before pop-ups')
        host = urlparse(url).netloc
        if cookies:
            # A first visit in a fresh browser: what the site stores BEFORE the
            # visitor has made any consent choice...
            page['cookiesBefore'] = human.cookie_summary(human.cdp_cookies(B), host)
        page['popups'] = B.popups('load')
        if cookies:
            # ...and after the tester chose Reject / Necessary only (if offered).
            B.quiet(max_wait=2.5, quiet=0.4)
            page['cookiesAfter'] = human.cookie_summary(human.cdp_cookies(B), host)
            page['consentChoice'] = next((e.get('action') for e in page['popups'] if e.get('type') == 'consent'), None)
        if interact:
            stage = 'menu tap'
            budget('the menu tap')
            page['interaction'] = mobile_menu_interaction(B.d)
        stage = 'scroll'
        budget('scrolling')
        left = budget_end - time.time()
        if careful():
            page['scroll'] = {'skipped': 'not scrolled — this site\'s pages keep freezing on scroll (recorded on earlier pages)'}
        elif left > 8:
            page['scroll'] = B.scroll(budget=min(left - 5, 25 if FAST else 45), pause=0.15 if FAST else 0.25, max_steps=10 if FAST else 18)
            page['popups'] += page['scroll'].pop('popups', [])
        else:
            page['scroll'] = {'skipped': 'page time budget spent before scrolling'}
        stage = 'vitals'
        budget('reading Web Vitals')
        page['vitals'] = B.js('return window.__wt ? JSON.parse(JSON.stringify(window.__wt)) : null')
        page['resources'] = B.js("""
          return performance.getEntriesByType('resource').slice(0, 400).map(r => ({u: r.name.slice(0, 400), t: r.initiatorType,
            tx: r.transferSize, enc: r.encodedBodySize, dec: r.decodedBodySize, d: Math.round(r.duration), s: Math.round(r.startTime),
            p: r.nextHopProtocol, rb: r.renderBlockingStatus || ''}));""", default=[])
        stage = 'collect'
        B.ping('before collecting')
        try:
            with B.patience(SCRIPT_TIMEOUT() * 3):
                page['collect'] = B.js(COLLECT_JS, strict=True)
        except Hung:
            raise
        except Exception as e:
            page['collect'] = None
            page['collectError'] = str(e).split('\n')[0][:300]
    except Hung as e:
        # The page stopped answering. Abandon the tab, reload with the page's
        # own scripts switched off, and measure what the server sent.
        froze_after = round(time.time() - t0, 1)
        rec_s = B.recover(url, why=f'{stage}: {e}', static=True)
        page['froze'] = {'stage': stage, 'afterSeconds': froze_after, 'recoverySeconds': rec_s,
                         'message': str(e)[:200],
                         'meaning': 'the page stopped responding to the browser (its main thread was busy) — content below was collected with the page\'s own scripts switched off'}
        page['jsHalted'] = True
        page.setdefault('loadSeconds', froze_after)
        try:
            with B.patience(SCRIPT_TIMEOUT() * 3):
                page['collect'] = B.js(COLLECT_JS, strict=True)
            page['collectStatic'] = True
        except Exception as e2:
            page['collect'] = page.get('collect')
            page['collectError'] = 'after freeze: ' + str(e2).split('\n')[0][:200]
    except Dead as e:
        B.restart(str(e))
        if _retry:
            return probe_page(B, url, idx, out_dir, prefix, coverage=False, shot=shot, mobile=mobile, interact=interact, cookies=cookies, _retry=False)
        page['error'] = 'the browser crashed on this page twice: ' + str(e)[:200]
        return page
    except WebDriverException as e:
        page['error'] = str(e).split('\n')[0][:300]
        return page
    try:
        net, status, headers, proto = parse_network(drain(B.d), url)
    except Exception:
        net, status, headers, proto = [], None, {}, ''
    page['requests'] = net
    page['status'] = status
    # Images that did not render: record what the browser's own request got.
    imgs = (((page.get('collect') or {}).get('images') or {}).get('imgs')) or []
    if any(i.get('broken') for i in imgs):
        oc = request_outcomes(net)
        for i in imgs:
            if i.get('broken'):
                why = image_failure(oc.get(i.get('src')))
                i['netStatus'] = oc.get(i.get('src'))
                if why == 'throttled':
                    i['throttled'] = True
                elif why is None:
                    i['broken'] = False      # blocked by the test or cancelled by the page
                    i['notSiteFault'] = True
    page['docHeaders'] = headers
    page['protocol'] = proto
    if coverage and not page.get('jsHalted'):
        page['coverage'] = stop_coverage(B.d, net)
    try:
        page['console'] = [{'level': c.get('level'), 'msg': c.get('message', '')[:400], 'source': c.get('source')}
                           for c in drain(B.d, 'browser') if c.get('level') in ('SEVERE', 'WARNING')][:40]
    except Exception:
        page['console'] = []
    title = ((page.get('collect') or {}).get('doc') or {}).get('title') or ''
    words = len(' '.join(b.get('t', '') for b in ((page.get('collect') or {}).get('text') or [])).split())
    if BLOCKED_TITLE.search(title or '') or (status in (401, 403, 429, 503) and words < 300):
        page['blocked'] = True             # a bot wall / challenge, not the site's page
    if shot:
        page['shots'] = shots
    page['events'] = B.take_events()           # alerts, windows, freezes, restarts on this page
    page['seconds'] = round(time.time() - t0, 1)
    return page


def mobile_menu_interaction(d):
    """Open (and close) the mobile menu with a real WebDriver click — a trusted
    input event — so Event Timing records a genuine interaction latency on a
    throttled phone profile. The menu toggle is the one control that is safe to
    press on any site: it navigates nowhere and changes nothing server-side."""
    sels = ['header button[aria-expanded]', 'header [aria-controls]', '.menu-toggle', '.navbar-toggler', '.hamburger',
            '[class*="burger"]', 'button[aria-label*="menu" i]', 'header button']
    for s in sels:
        try:
            els = [e for e in d.find_elements(By.CSS_SELECTOR, s) if e.is_displayed()]
        except Exception:
            els = []
        if not els:
            continue
        el = els[0]
        try:
            before = d.execute_script('return (window.__wt && window.__wt.events.length) || 0')
            exp0 = el.get_attribute('aria-expanded')
            el.click()
            try:
                WebDriverWait(d, 1.5, poll_frequency=0.05).until(lambda _: el.get_attribute('aria-expanded') != exp0 or d.execute_script('return ((window.__wt && window.__wt.events.length) || 0) > arguments[0]', before))
            except Exception:
                pass
            time.sleep(0.15)
            opened = d.execute_script('return arguments[0].getAttribute("aria-expanded")', el)
            ev = d.execute_script('return (window.__wt && window.__wt.events.slice(arguments[0])) || []', before)
            try:
                el.click()
                time.sleep(0.4)
            except Exception:
                pass
            lat = max([x['d'] for x in ev], default=None)
            return {'selector': s, 'ariaExpandedAfter': opened, 'latencyMs': lat, 'events': ev[:6]}
        except Exception as e:
            return {'selector': s, 'error': str(e).split('\n')[0][:200]}
    return {'selector': None, 'note': 'no visible mobile menu toggle found'}


# ------------------------------------------------------------------ forms ----
def form_signature(f):
    return (f.get('action', '') + '|' + ','.join(sorted(x.get('name') or x.get('type') for x in f.get('fields', []))))


def test_forms(B, pages, mode, email, limit, deadline):
    seen, results = set(), []
    dead_pages = set()                 # pages that stopped responding under test
    for pg in pages:
        forms = ((pg.get('collect') or {}).get('forms')) or []
        for f in forms:
            if len(results) >= limit or time.time() > deadline:
                return results
            if pg['url'] in dead_pages:
                break
            if not f.get('visible') or not f.get('fields'):
                continue
            sig = form_signature(f)
            if sig in seen:
                continue
            seen.add(sig)
            rec = {'page': pg['url'], 'index': f['index'], 'role': f.get('role'), 'action': f.get('action'),
                   'method': f.get('method'), 'fields': len(f.get('fields', [])), 'captcha': f.get('captcha'),
                   'submitText': f.get('submitText'), 'scenarios': {}}
            emit('form', page=pg['url'], role=f.get('role'))
            for scen in ('empty', 'invalid', 'valid'):
                if pg['url'] in dead_pages:
                    rec['scenarios'][scen] = {'error': 'not tested — the page stops responding to the browser (see the freeze finding)'}
                    continue
                # Login, registration and payment forms are never given real
                # data — only the validation scenarios are exercised.
                if scen == 'valid' and f.get('role') in ('login', 'registration', 'payment'):
                    rec['scenarios'][scen] = {'skipped': 'credentials/payment form — never submitted'}
                    continue
                guard = not (mode == 'submit' and scen == 'valid') and not (scen == 'valid' and f.get('role') == 'search')
                ident = None
                B.enable_js()
                B.take_events()
                try:
                    if guard:
                        # The guard goes in BEFORE any page script runs, so a
                        # framework that keeps its own reference to fetch() still
                        # gets the wrapped one.
                        ident = B.run(B.d.execute_cdp_cmd, 'Page.addScriptToEvaluateOnNewDocument',
                                                  {'source': FORMS_JS + '\n;window.__wtFormsInstall(true);'}).get('identifier')
                    B.goto(pg['url'])
                    settle(B, 10)
                    B.ping('form page')
                    # A cookie banner or pop-up over the form would swallow the
                    # clicks — clear it the way a visitor would first.
                    B.popups('forms')
                    B.js(FORMS_JS, strict=True)
                    B.js('window.__wtFormsInstall(arguments[0])', guard, strict=True)
                    # Find THIS form again by its selector and field names, not its
                    # position: a lazily rendered form elsewhere (a footer
                    # newsletter that appears on scroll) shifts document.forms.
                    fi = resolve_form(B, f)
                    if fi < 0:
                        B.scroll(budget=8, pause=0.15, max_steps=8, popup_every=0)
                        fi = resolve_form(B, f, wait=3)
                    if fi < 0:
                        raise RuntimeError('the form did not appear on a fresh load of the page (it may be rendered only after an interaction)')
                    # Slider/step forms fade in: give the fields a moment to become visible.
                    try:
                        WebDriverWait(B.d, 2.5, poll_frequency=0.1).until(lambda _: (B.js('const t = window.__wtFormsTargets(arguments[0]); return t ? t.fields.length : 0', fi) or 0) > 0)
                    except TimeoutException:
                        pass
                    drain(B.d)
                    if guard:
                        # Second, independent wall: block EVERY outbound request at
                        # the DevTools network layer for the duration of the click.
                        # Whatever the page tries to send still appears in the log
                        # (as blocked), so we learn where it would have gone while
                        # nothing actually leaves the browser.
                        B.run(B.d.execute_cdp_cmd, 'Network.setBlockedURLs', {'urls': ['*']})
                    steps, human_log, run, human_err = [], [], None, ''
                    url0 = B.run(lambda: B.d.current_url)
                    handles0 = len(B.d.window_handles)
                    react_limit = 3 if FAST else 6
                    try:
                        # As a person: click each field, type, Tab on; on a
                        # multi-step form press Next with the mouse; then press
                        # the visible submit button (Enter if it is covered).
                        for _step in range(6):
                            filled = human.fill_form(B, fi, scen, email)
                            if filled is None:
                                break
                            human_log += filled['fields']
                            t = filled['targets']
                            if scen == 'valid' and t.get('next') is not None and t.get('submit') is None:
                                rn = human.real_click(B, t['next'])
                                if not rn['ok']:
                                    human_err = 'Next button: ' + rn.get('why', '')
                                    break
                                steps.append(human.describe(t['next']))
                                B.quiet(max_wait=2, quiet=0.3)
                                continue
                            before = B.js('return window.__wtFormsSnapshot(arguments[0])', fi, strict=True) or {'submits': 0, 'blocked': 0, 'invalid': 0, 'text': ''}
                            B.take_events()          # only alerts raised by THIS submission count as its feedback
                            sub = human.submit_form(B, fi, t, filled['lastTyped'])
                            run = {'mode': 'human', 'clicked': sub['clicked'], 'hadButton': sub['hadButton'], 'how': sub.get('how'),
                                   'buttonProblem': sub.get('buttonProblem'), 'nativeValid': before.get('valid'), 'before': before, 'fields': human_log}
                            run['feedbackMs'] = human.wait_reaction(B, fi, before, url0, handles0, react_limit)
                            break
                    except (Hung, Dead):
                        raise
                    except Exception as e:
                        run, human_err = None, str(e).split('\n')[0][:160]
                    if run is None:
                        # Fallback: the scripted tester (fields a person cannot reach
                        # are still tested, and the report says so).
                        if scen == 'valid':
                            for _ in range(6):
                                B.js('window.__wtFormsRun(arguments[0], arguments[1], arguments[2], true)', fi, scen, email, strict=True)
                                st = B.js('return window.__wtFormsNext(arguments[0])', fi, strict=True) or {}
                                if not st.get('advanced'):
                                    break
                                steps.append(st.get('label'))
                                B.quiet(max_wait=2, quiet=0.3)
                        B.take_events()
                        run = B.js('return window.__wtFormsRun(arguments[0], arguments[1], arguments[2])', fi, scen, email, strict=True)
                        if run is not None:
                            run['mode'] = 'script'
                            run['whyScripted'] = human_err or 'no field could be reached with the keyboard or mouse'
                            run['feedbackMs'] = human.wait_reaction(B, fi, run.get('before') or {'submits': 0, 'blocked': 0, 'invalid': 0, 'text': ''}, url0, handles0, react_limit)
                    if run is not None:
                        run['steps'] = steps
                    url_after = B.run(lambda: B.d.current_url)
                    try:
                        obs = B.js('return window.__wtF ? window.__wtFormsObserve(arguments[0], arguments[1]) : null',
                                               fi, (run or {}).get('before') or {'submits': 0, 'blocked': 0, 'invalid': 0}, strict=True)
                    except (Hung, Dead):
                        raise
                    except Exception:
                        obs = None
                    log = drain(B.d)
                    if guard and obs is not None and not obs.get('blockedSends') and (obs.get('successText') or obs.get('newText')):
                        # The page reacted but nothing has been sent yet — allow
                        # for a delayed or debounced send (up to 4 s, ending the
                        # moment a send is attempted) before judging.
                        nb = ((run or {}).get('before') or {}).get('blocked', 0)
                        try:
                            WebDriverWait(B.d, 4, poll_frequency=0.2).until(lambda _: (B.js('return window.__wtF ? window.__wtF.blocked.length : 0') or 0) > nb)
                        except TimeoutException:
                            pass
                        log += drain(B.d)
                        try:
                            late = B.js('return window.__wtF ? window.__wtF.blocked.slice(arguments[0]) : []', ((run or {}).get('before') or {}).get('blocked', 0), strict=True)
                            if late:
                                obs['blockedSends'] = late
                        except (Hung, Dead):
                            raise
                        except Exception:
                            pass
                    # Any data-carrying request after the click counts, whatever
                    # its method — a form can submit through a GET to an API or an
                    # Apps Script. Static assets (images, fonts, CSS, JS) do not.
                    net = [x for x in parse_network(log, pg['url'])[0]
                           if (x.get('method') not in (None, 'GET', 'HEAD'))
                           or (x.get('type') or '') in ('Document', 'XHR', 'Fetch', 'Ping', 'EventSource', 'WebSocket', 'Other')]
                    net = [x for x in net if not re.search(r'google-analytics|analytics\.google|googletagmanager|doubleclick|facebook\.com/tr|clarity\.ms|hotjar', x.get('url', ''))]
                    if obs is not None:
                        obs['networkSends'] = [{'method': x.get('method'), 'url': x.get('url', '')[:200], 'type': x.get('type')} for x in net][:6]
                    alerts = [e.get('text') for e in B.take_events() if e.get('type') == 'alert']
                    r = {'guarded': guard, 'run': run, 'observed': obs, 'urlAfter': url_after,
                         'navigated': norm_url(url_after) != norm_url(pg['url']), 'testEmail': email, 'pageUrl': pg['url'],
                         'antibotScript': any(ANTIBOT.search(q.get('url') or '') for q in (pg.get('requests') or [])[:400] if q.get('type') == 'Script')}
                    if alerts:
                        r['alerts'] = alerts          # an alert() is the form's feedback
                    r['verdict'] = judge_form(scen, r, f)
                    # What a person would have run into on the way.
                    notes = []
                    bp = (run or {}).get('buttonProblem') or {}
                    if bp.get('coveredBy'):
                        notes.append('the submit button is COVERED by ' + bp['coveredBy'][:100] + ' — a mouse user cannot press it')
                    elif bp.get('overlap'):
                        notes.append('an element overlaps the submit button (' + bp['overlap'][:80] + ') — clicks still reach the form')
                    elif bp.get('why'):
                        notes.append('the submit button ' + bp['why'])
                    blocked_fields = [x['field'] for x in (run or {}).get('fields') or [] if 'COULD NOT' in (x.get('did') or '') or x.get('scripted')]
                    if blocked_fields:
                        notes.append('fields a person could not reach: ' + ', '.join(blocked_fields[:4]))
                    if (run or {}).get('mode') == 'script':
                        notes.append('tested by script (' + (run.get('whyScripted') or '')[:80] + ')')
                    if (run or {}).get('feedbackMs') is None and (run or {}).get('clicked'):
                        notes.append(f'no visible reaction within {react_limit}s')
                    elif (run or {}).get('feedbackMs') is not None:
                        r['feedbackMs'] = run['feedbackMs']
                    if notes:
                        r['verdict'] += ' [' + '; '.join(notes) + ']'
                    rec['scenarios'][scen] = r
                except Hung as e:
                    B.recover(None, why=f'form test ({scen}): {e}', static=False)
                    ident = None                      # the fresh tab has no guard script to remove
                    dead_pages.add(pg['url'])
                    rec['scenarios'][scen] = {'error': 'the page stopped responding during this test: ' + str(e)[:160]}
                except Dead as e:
                    B.restart(str(e))
                    ident = None
                    rec['scenarios'][scen] = {'error': 'the browser crashed during this test: ' + str(e)[:160]}
                except Exception as e:
                    kind = B._classify(e)
                    if kind == 'hung':
                        B.recover(None, why=f'form test ({scen}): {e}', static=False)
                        dead_pages.add(pg['url'])
                    elif kind == 'dead':
                        B.restart(str(e))
                    ident = None if kind in ('hung', 'dead') else ident
                    rec['scenarios'][scen] = {'error': str(e).split('\n')[0][:240]}
                finally:
                    try:
                        B.d.execute_cdp_cmd('Network.setBlockedURLs', {'urls': B.blocked})
                        if ident:
                            B.d.execute_cdp_cmd('Page.removeScriptToEvaluateOnNewDocument', {'identifier': ident})
                    except Exception:
                        pass
            results.append(rec)
    return results


def resolve_form(B, f, wait=0):
    """The current document.forms index of the form described by the collector
    record `f`: by its selector, else by its field names, else by position."""
    names = [x.get('name') for x in f.get('fields', []) if x.get('name')][:6]
    js = """const [sel, names, idx] = arguments; const forms = Array.from(document.forms); let i = -1;
      try { const el = sel && document.querySelector(sel); if (el) i = forms.indexOf(el.tagName === 'FORM' ? el : el.closest('form')); } catch (e) {}
      if (i < 0 && names.length) i = forms.findIndex(fm => names.every(n => fm.querySelector('[name="' + CSS.escape(n) + '"]')));
      if (i < 0 && forms[idx] && !names.length) i = idx;
      return i;"""
    end = time.time() + wait
    while True:
        i = B.js(js, f.get('sel') or '', names, f.get('index', 0))
        if (i is not None and i >= 0) or time.time() >= end:
            return i if i is not None else -1
        time.sleep(0.25)


# Requests that are the page's analytics, pixels and telemetry — never a form's
# submission, whatever fires them after the click.
TRACKER_URL = re.compile(r'google-analytics|analytics\.google|googletagmanager|doubleclick|googlesyndication|googleadservices|facebook\.com/tr|'
                         r'connect\.facebook|clarity\.ms|hotjar|snapchat|tiktok|pinterest|linkedin|bing\.com|monorail|shopifysvc|/api/collect|'
                         r'/collect(\?|$)|sst-ev|segment\.(io|com)|amplitude|mixpanel|sentry|datadog|newrelic|nr-data|braze|trackcmp|/pixel|'
                         r'beacon|/events?(\?|/|$)|telemetry|/rum(\?|/|$)|matomo|piwik|yandex|criteo|taboola|outbrain|adroll|quantserve', re.I)
# Hidden fields and scripts of anti-spam / anti-bot protection: it may silently
# refuse an automated browser, so "nothing happened" cannot be blamed on the form.
ANTIBOT = re.compile(r'env_signals|recaptcha|hcaptcha|turnstile|captcha|honeypot|antispam|anti-spam|akismet|cleantalk|_hp_|hp_field|fingerprint|botcheck|bot_check', re.I)


# Services that receive form submissions for a site (a POST there IS the form).
FORM_BACKEND = re.compile(r'hsforms\.(com|net)|forms\.hubspot|api\.hsforms|typeform|jotform|formspree|getform|basin|formsubmit|netlify|'
                          r'list-manage\.com|mailchimp|klaviyo\.com/(api|client)|convertkit|ck\.page|sendinblue|brevo|getresponse|activecampaign|'
                          r'wufoo|zoho|pardot|marketo|mktoresp|salesforce|webflow\.com/api/v1/form|forms\.webflow|squarespace\.com/api/form|'
                          r'wix\.com/_api/form|shopify\.com/contact|formstack|cognitoforms|paperform|tally\.so|123formbuilder|gravityforms|elfsight|'
                          r'web3forms|emailjs|sheet\.best|script\.google\.com', re.I)
site_of = lambda h: '.'.join((h or '').lower().split('.')[-2:])


def form_send(b, f, email, page_url=''):
    """Is this attempted request the FORM's submission — not the page's
    analytics, pixels, CSP reports or other background traffic? Allow-list:
    a native submit; the form's own target; a request carrying the typed data;
    a known form-submission service; or a non-GET to the site itself."""
    url, via, method = b.get('url') or '', b.get('via') or '', (b.get('method') or '').upper()
    if via.startswith('form.submit'):
        return True
    if TRACKER_URL.search(url) or re.search(r'report-uri|/csp|csp-report|reportOnly|stackadapt|clearbit|6sense|demandbase|bombora|zoominfo', url, re.I):
        return False
    u = urlparse(url)
    act = urlparse(f.get('action') or '')
    if act.path and act.path.rstrip('/') and u.path.rstrip('/').startswith(act.path.rstrip('/')) and site_of(u.hostname) == site_of(act.hostname or u.hostname):
        return True
    if email and (email in url or email.replace('@', '%40') in url or 'not-an-email' in url or '9876543210' in url):
        return True
    if FORM_BACKEND.search(url):
        return True
    if via == 'sendBeacon' or method in ('', 'GET', 'HEAD'):
        return False
    same_site = site_of(u.hostname) == site_of(urlparse(page_url).hostname) if page_url else False
    return same_site                                # a POST to the site itself right after the click


def judge_form(scen, r, f):
    """A plain-language verdict per scenario. "Sent" means the page tried to
    transmit — a network call the sandbox caught, or a native browser post that
    it cancelled. "Flagged" means the user was told something was wrong."""
    run, obs = r.get('run') or {}, r.get('observed') or {}
    if run.get('error'):
        return 'UNTESTABLE: ' + run['error']
    if not run.get('hadButton') and not run.get('clicked'):
        return 'FAIL: no submit control found'
    email, pu = r.get('testEmail') or '', r.get('pageUrl') or ''
    real_blocked = [b for b in (obs.get('blockedSends') or []) if form_send(b, f, email, pu)]
    net = [{'via': 'network (' + (x.get('method') or '?') + ')', 'url': x.get('url'), 'method': x.get('method')} for x in (obs.get('networkSends') or [])]
    obs['ignoredSends'] = ([b.get('url', '')[:120] for b in (obs.get('blockedSends') or []) if not form_send(b, f, email, pu)] +
                           [x.get('url', '')[:120] for x in net if not form_send(x, f, email, pu)])[:8]
    obs['blockedSends'] = real_blocked + [x for x in net if form_send(x, f, email, pu) and not any(x.get('url') == b.get('url') for b in real_blocked)]
    antibot = [x.get('name') for x in f.get('fields', []) if ANTIBOT.search(x.get('name') or '')] + (['page anti-bot script'] if r.get('antibotScript') else [])
    sent = bool(obs.get('blockedSends')) or bool(obs.get('nativeSubmit'))
    flagged = bool(obs.get('invalidFields')) or bool(obs.get('errorTexts')) or obs.get('ariaInvalid', 0) > 0 or obs.get('nativeInvalidEvents', 0) > 0 or bool(r.get('alerts'))
    if r.get('alerts') and not obs.get('errorTexts'):
        obs['errorTexts'] = ['alert(): ' + (r['alerts'][0] or '')[:120]]
    required = [x for x in f.get('fields', []) if x.get('required')]
    if scen == 'empty' and f.get('role') == 'search':
        return 'N/A: an empty search is normally allowed' + (' (it shows all results)' if sent or r.get('navigated') else '')
    if scen == 'empty':
        if flagged and not sent and obs.get('errorTexts'):
            return 'PASS: empty submission blocked with feedback: "' + ' | '.join(obs['errorTexts'][:2])[:160] + '"'
        if not required:
            if sent or r.get('navigated'):
                return 'FAIL: no field is required, and an empty submission was sent'
            return 'WARN: no field is marked required — an empty enquiry is not prevented by the markup'
        if flagged and not sent:
            return 'PASS: empty submission blocked with feedback' if (obs.get('errorTexts') or obs.get('invalidFields')) else 'PASS: empty submission blocked'
        if sent or r.get('navigated'):
            return 'FAIL: required fields were empty but the form still sent'
        if obs.get('newText'):
            return 'PASS: empty submission blocked; the form showed: "' + ' | '.join(obs['newText'][:2])[:160] + '"'
        return 'WARN: nothing was sent, but no error message was shown — the user gets no feedback'
    if scen == 'invalid':
        typed = [x for x in f.get('fields', []) if x.get('type') in ('email', 'tel', 'url', 'number')]
        if not typed:
            return 'N/A: no typed fields (email/phone/url) to test with bad input'
        if flagged and not sent:
            return 'PASS: bad input rejected with feedback' if (obs.get('errorTexts') or obs.get('invalidFields')) else 'PASS: bad input rejected'
        if sent or r.get('navigated'):
            return 'FAIL: the form sent malformed email/phone values'
        return 'WARN: bad input was not sent, but no message told the user why'
    # valid data
    if obs.get('invalidFields'):
        return 'FAIL: valid test data was rejected: ' + ', '.join(x['name'] + ' (' + (x.get('msg') or '') + ')' for x in obs['invalidFields'][:3])
    if r.get('guarded'):
        if obs.get('blockedSends'):
            tgt = obs['blockedSends'][0]
            return f"PASS (sandboxed): would send via {tgt.get('via')} to {tgt.get('url') or '(same page)'}" + (' — confirmation message shown' if obs.get('successText') else ' — no confirmation message appeared')
        if obs.get('nativeSubmit'):
            return 'PASS (sandboxed): would post natively to ' + (f.get('action') or '(same page)') + ' via ' + (f.get('method') or 'get').upper()
        if obs.get('successText'):
            return ('FAIL: the form shows a success message ("' + obs['successText'][:80] + '") but NOTHING was sent — no request of any kind left the page '
                    '(all network traffic was intercepted and watched for 7s). Enquiries are most likely being lost; confirm with a live test.')
        if f.get('captcha'):
            return 'WARN: nothing was sent — a CAPTCHA gates submission (expected for an automated test)'
        if obs.get('newText'):
            return 'WARN: nothing was sent yet; the form responded with: "' + ' | '.join(obs['newText'][:3])[:200] + '" — likely a further step or a field the test did not fill; verify manually'
        why = (f'the form carries anti-bot protection ({", ".join(antibot[:2])}) that can silently refuse automated browsers' if antibot else
               'possible causes: a broken submit handler, or anti-bot / anti-spam protection refusing an automated browser')
        if obs.get('jsHandled'):
            return f'WARN: the site\'s JavaScript took over the submit, sent nothing and changed nothing on screen — {why}; confirm with one real submission'
        return f'WARN: pressing submit with valid data produced no request, no submit event and no change on screen — {why}; confirm with one real submission'
    if r.get('navigated') or obs.get('successText'):
        return 'PASS (live): submitted — ' + (obs.get('successText') or 'navigated to ' + r.get('urlAfter', ''))
    return 'WARN (live): submitted but no confirmation message or navigation was observed'


# -------------------------------------------------------------- video frames --
def video_frames(B, pages, out_dir, prefix, limit_videos=4, deadline=0):
    frames = []
    done = 0
    for pg in pages:
        vids = (((pg.get('collect') or {}).get('videos') or {}).get('vids')) or []
        if not vids or done >= limit_videos or time.time() > deadline:
            continue
        try:
            B.enable_js()
            B.goto(pg['url'])
            settle(B, 10)
            B.popups('video')
        except Hung as e:
            B.recover(None, why=f'video frames: {e}', static=False)
            continue
        except Dead as e:
            B.restart(str(e))
            continue
        except Exception:
            continue
        d = B.d
        for vi, v in enumerate(vids[:2]):
            if done >= limit_videos:
                break
            sel = v.get('sel')
            try:
                meta = d.execute_async_script("""
                  const [sel, done] = [arguments[0], arguments[arguments.length - 1]];
                  const v = document.querySelector(sel); if (!v) return done(null);
                  v.muted = true; v.scrollIntoView({block: 'center'});
                  const ready = () => done({dur: v.duration, w: v.videoWidth, h: v.videoHeight});
                  if (v.readyState >= 1) return ready();
                  v.preload = 'auto'; v.addEventListener('loadedmetadata', ready, {once: true});
                  try { v.load(); } catch (e) {}
                  setTimeout(() => done({dur: v.duration || 0, w: v.videoWidth, h: v.videoHeight, timeout: true}), 8000);""", sel)
            except Exception as e:
                if B._classify(e) in ('hung', 'dead'):
                    B.recover(None, why='video metadata: ' + str(e)[:120], static=False)
                    break
                meta = None
            if not meta or not meta.get('dur'):
                continue
            dur = meta['dur']
            stamps = sorted(set([round(min(1.0, dur * 0.1), 2), round(dur * 0.4, 2), round(dur * 0.75, 2)]))
            for si, ts in enumerate(stamps):
                try:
                    d.execute_async_script("""
                      const [sel, t, done] = [arguments[0], arguments[1], arguments[arguments.length - 1]];
                      const v = document.querySelector(sel); if (!v) return done(false);
                      v.pause(); v.addEventListener('seeked', () => setTimeout(() => done(true), 250), {once: true});
                      v.currentTime = t; setTimeout(() => done(false), 6000);""", sel, ts)
                    rect = rect_of(d, sel)
                    name = clip_shot(d, rect, os.path.join(out_dir, f'{prefix}-vid{done}-{si}.jpg'), max_w=960)
                    if name:
                        frames.append({'page': pg['url'], 'video': v.get('src') or (v.get('sources') or [{}])[0].get('src', ''),
                                       'time': ts, 'file': name})
                except Exception as e:
                    if B._classify(e) in ('hung', 'dead'):
                        B.recover(None, why='video frame: ' + str(e)[:120], static=False)
                        break
                    continue
            done += 1
    return frames


ROBOTS = []          # [{'allow': bool, 'path': str}] for "*", from the Node crawler (--robots)


def robots_blocked(u):
    """RFC 9309 matching, same as lib/inventory.js: the longest matching rule
    wins, Allow wins ties; * matches any run, a trailing $ anchors the end."""
    if not ROBOTS:
        return False
    try:
        p = urlparse(u)
        target = (p.path or '/') + (('?' + p.query) if p.query else '')
    except Exception:
        return False
    best = None
    for r in ROBOTS:
        path = r.get('path') or ''
        if not path:
            continue
        rx = '^' + re.escape(path).replace(r'\*', '.*')
        if rx.endswith(r'\$'):
            rx = rx[:-2] + '$'
        try:
            if not re.match(rx, target):
                continue
        except re.error:
            continue
        spec = len(path.replace('*', ''))
        if best is None or spec > best[0] or (spec == best[0] and r.get('allow') and not best[1]):
            best = (spec, bool(r.get('allow')))
    return bool(best and not best[1])


def retry_after(pg):
    """Seconds the server asked us to wait (Retry-After), capped at 60."""
    try:
        v = (pg.get('docHeaders') or {}).get('retry-after')
        return min(60, max(1, int(float(v)))) if v else None
    except Exception:
        return None


# ------------------------------------------------------------------ sweep ----
def visit_static(B, url):
    """Sweep visit for a site known to freeze: the page is loaded with its own
    scripts switched off — what the server sends, read in a couple of seconds
    and never frozen. Status, title, headings, meta, links and images are
    measured; script-driven behaviour (pop-ups, JS errors) is not."""
    rec = {'url': url, 'static': True}
    t0 = time.time()
    try:
        if not B.js_off:
            B.cdp('Emulation.setScriptExecutionDisabled', {'value': True})
            B.js_off = True
        drain(B.d)
        B.goto(url)
        rec['loadSeconds'] = round(time.time() - t0, 2)
        rec['finalUrl'] = B.d.current_url
        rec.update(B.js(SWEEP_JS, default={}) or {})
    except Hung as e:
        B.recover(None, why=f'static sweep: {e}', static=False)
        rec['error'] = 'did not load even with its scripts off: ' + str(e)[:120]
    except Dead as e:
        B.restart(str(e))
        rec['error'] = 'browser crashed: ' + str(e)[:160]
    except Exception as e:
        rec['error'] = str(e).split('\n')[0][:240]
    try:
        net, status, _, proto = parse_network(drain(B.d), url)
        rec['status'] = status
        sweep_images(rec, net)
    except Exception:
        pass
    rec['ms'] = int((time.time() - t0) * 1000)
    if BLOCKED_TITLE.search(rec.get('title') or ''):
        rec['blocked'] = True
    return rec


def visit_light(B, url):
    """The per-page check of the site sweep: load, clear pop-ups, a short
    scroll (lazy content, layout shifts), the light collector. A frozen page
    is recovered and read with its scripts off, like the deep pass."""
    if CAREFUL['forced']:
        return visit_static(B, url)
    B.enable_js()
    drain(B.d)
    drain(B.d, 'browser')
    B.take_events()
    rec = {'url': url}
    t0 = time.time()
    stage = 'load'
    try:
        nav = B.goto(url)
        if nav.get('timedOut'):
            rec['timedOut'] = True
        settle(B, 4 if FAST else 8)
        rec['loadSeconds'] = round(time.time() - t0, 2)
        rec['finalUrl'] = B.d.current_url
        stage = 'pop-ups'
        rec['popups'] = B.popups('load')
        stage = 'scroll'
        if careful():
            rec['scroll'] = {'skipped': 'site freezes on scroll'}
        else:
            sc = B.scroll(budget=6 if FAST else 15, pause=0.1 if FAST else 0.2, max_steps=5 if FAST else 10, popup_every=0)
            rec['scroll'] = {k: sc.get(k) for k in ('steps', 'bottom', 'heightPx', 'infinite', 'slowSteps')}
        stage = 'collect'
        rec.update(B.js(SWEEP_JS, default={}) or {})
    except Hung as e:
        froze_after = round(time.time() - t0, 1)
        B.recover(url, why=f'{stage}: {e}', static=True)
        rec['froze'] = {'stage': stage, 'afterSeconds': froze_after}
        rec['jsHalted'] = True
        try:
            rec.update(B.js(SWEEP_JS, default={}) or {})
        except Exception:
            pass
    except Dead as e:
        B.restart(str(e))
        rec['error'] = 'browser crashed: ' + str(e)[:160]
    except Exception as e:
        rec['error'] = str(e).split('\n')[0][:240]
    try:
        net, status, headers, proto = parse_network(drain(B.d), url)
        rec['status'] = status
        rec['protocol'] = proto
        sweep_images(rec, net)
    except Exception:
        pass
    try:
        errs = [c.get('message', '') for c in drain(B.d, 'browser') if c.get('level') == 'SEVERE']
        rec['jsErrors'] = len(errs)
        rec['jsErrorSamples'] = [e[:220] for e in errs[:3]]
    except Exception:
        pass
    ev = B.take_events()
    rec['alerts'] = [e.get('text') for e in ev if e.get('type') == 'alert']
    rec['windows'] = [e.get('url') for e in ev if e.get('type') == 'window']
    rec['ms'] = int((time.time() - t0) * 1000)
    if BLOCKED_TITLE.search(rec.get('title') or ''):
        rec['blocked'] = True
    return rec


def sweep_main(a):
    """Every page of the site, lightly — in parallel browsers, bounded by the
    deadline. Pages the rendered links reveal that the list lacked are added
    (Selenium sees what JavaScript builds; the HTTP crawler does not)."""
    started = time.time()
    deadline = started + a.deadline
    urls = json.load(open(a.sweep))
    queue, seen = [], set()
    for u in urls:
        n = norm_url(u)
        if n and n not in seen:
            seen.add(n)
            queue.append(u)
    res = {'label': a.label, 'mode': 'sweep', 'listed': len(queue), 'pages': [], 'errors': [], 'discovered': 0, 'env': ENV}
    lock = threading.Lock()
    emit('start', label=a.label, url=a.url, pages=len(queue), workers=a.workers, mode='sweep')

    pace = {'gap': 1.0 if CAREFUL['forced'] else 0.3, 'last': 0.0}

    def worker(wid):
        B = None
        try:
            B = open_browser(name=f'sweep-{wid}')
            # The sweep checks content, links and behaviour — not speed.
            B.block(TRACKERS + VIDEO + CHAT)
            while time.time() < deadline:
                with lock:
                    if not queue or len(res['pages']) >= a.sweep_limit:
                        return
                    url = queue.pop(0)
                    # Polite pacing across all workers: one page load per `gap`.
                    wait = pace['last'] + pace['gap'] - time.time()
                    pace['last'] = max(time.time(), pace['last'] + pace['gap'])
                if wait > 0:
                    time.sleep(wait)
                rec = visit_light(B, url)
                if rec.get('status') in (429, 503) and time.time() + 30 < deadline:
                    # Rate-limited: wait as asked, slow the whole sweep down, retry once.
                    with lock:
                        pace['gap'] = min(6.0, pace['gap'] * 2 + 1)
                        res['rateLimited'] = res.get('rateLimited', 0) + 1
                    time.sleep(min(30, retry_after({'docHeaders': {}}) or 15))
                    rec = visit_light(B, url)
                    rec['retriedAfter429'] = True
                learn(rec)
                with lock:
                    res['pages'].append(rec)
                    if a.discover:
                        for l in rec.get('internalLinks') or []:
                            n = norm_url(l)
                            if n and n not in seen and same_site(n, a.url) and not SKIP_EXT.search(n) and len(seen) < a.sweep_limit and not robots_blocked(n):
                                seen.add(n)
                                queue.append(l)
                                res['discovered'] += 1
                    rec['internalLinkCount'] = len(rec.pop('internalLinks', None) or [])
                    n_done = len(res['pages'])
                emit('page', i=n_done - 1, n=min(a.sweep_limit, len(seen)), url=url, ms=rec.get('ms'), status=rec.get('status'),
                     froze=bool(rec.get('froze')), popups=len(rec.get('popups') or []), error=rec.get('error'))
                if n_done % 5 == 0:
                    try:
                        with lock:
                            write_json_atomic(a.out + '.partial', dict(res, partial=True, seconds=round(time.time() - started, 1)))
                    except Exception:
                        pass
        except Exception as e:
            with lock:
                res['errors'].append(f'sweep worker {wid}: ' + str(e).split('\n')[0][:300])
        finally:
            if B:
                B.quit()

    ts = [threading.Thread(target=worker, args=(w,), daemon=True) for w in range(max(1, a.workers))]
    for t in ts:
        t.start()
        time.sleep(0.5)
    for t in ts:
        t.join()
    res['unvisited'] = len(queue)
    res['timeCapped'] = bool(queue) and time.time() >= deadline
    res['seconds'] = round(time.time() - started, 1)
    write_json_atomic(a.out, res)
    try:
        os.unlink(a.out + '.partial')
    except Exception:
        pass
    emit('done', pages=len(res['pages']), seconds=res['seconds'], unvisited=res['unvisited'])


# ------------------------------------------------------------------- main ----
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--url', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--dir', required=True)
    ap.add_argument('--label', default='brand')
    ap.add_argument('--seeds', default='')
    ap.add_argument('--pages', type=int, default=30)
    ap.add_argument('--mobile-pages', type=int, default=4)
    ap.add_argument('--coverage-pages', type=int, default=4)
    ap.add_argument('--shot-pages', type=int, default=8)
    ap.add_argument('--forms', default='safe', choices=['off', 'safe', 'submit'])
    ap.add_argument('--forms-limit', type=int, default=8)
    ap.add_argument('--test-email', default='webtester-qa@example.com')
    ap.add_argument('--videos', type=int, default=4)
    ap.add_argument('--deadline', type=int, default=1800)
    # Parallel Chrome workers for the desktop pass. More than one makes the
    # audit several times faster; local lab timings are then marked indicative
    # (Google PageSpeed / Lighthouse carry the authoritative numbers).
    ap.add_argument('--workers', type=int, default=1)
    ap.add_argument('--mobile-parallel', action='store_true')
    ap.add_argument('--fast', action='store_true')
    # Sweep mode: a light check of every page in the given list (JSON file).
    ap.add_argument('--sweep', default='')
    ap.add_argument('--sweep-limit', type=int, default=300)
    ap.add_argument('--discover', action='store_true')
    ap.add_argument('--careful', action='store_true', help='the site is known to freeze on scroll: do not scroll')
    ap.add_argument('--robots', default='', help='JSON file: robots.txt rules for "*" from the crawler')
    ap.add_argument('--no-journeys', dest='journeys', action='store_false', help='skip the human journeys on the home page')
    a = ap.parse_args()
    global FAST
    FAST = a.fast
    CAREFUL['forced'] = a.careful
    n = reap_orphans()
    if n:
        emit('log', message=f'cleared {n} orphaned browser process(es) left by an earlier crashed run')
    ENV['translated'] = False
    try:
        import platform as _pf
        import subprocess as _sp
        ENV['machine'] = _pf.machine()
        if _sp.run(['sysctl', '-n', 'sysctl.proc_translated'], capture_output=True, text=True, timeout=5).stdout.strip() == '1':
            ENV['translated'] = True
            emit('log', message='WARNING: this Python runs under Rosetta (Intel emulation) — Chrome will run 20-100x slower and heavy pages will look frozen. Use a native Python (.venv).')
    except Exception:
        pass
    if a.robots and os.path.exists(a.robots):
        try:
            ROBOTS[:] = json.load(open(a.robots)) or []
        except Exception:
            pass
    if a.sweep:
        os.makedirs(a.dir, exist_ok=True)
        return sweep_main(a)

    os.makedirs(a.dir, exist_ok=True)
    prefix = re.sub(r'[^a-z0-9]+', '-', a.label.lower()).strip('-')[:24] or 'site'
    started = time.time()
    deadline = started + a.deadline
    res = {'label': a.label, 'startUrl': a.url, 'startedAt': time.strftime('%Y-%m-%dT%H:%M:%S'),
           'pages': [], 'mobile': [], 'forms': [], 'videoFrames': [], 'edges': [], 'errors': [], 'shots': {}, 'env': ENV}

    seeds = []
    if a.seeds and os.path.exists(a.seeds):
        try:
            seeds = json.load(open(a.seeds))
        except Exception:
            seeds = []
    queue, seen = [], set()
    for u in [a.url] + seeds:
        n = norm_url(u)
        if n and n not in seen and same_site(n, a.url):
            seen.add(n)
            queue.append(u)
    use_seeds_only = len(seeds) >= a.pages

    emit('start', label=a.label, url=a.url, pages=a.pages, workers=a.workers)
    res['workers'] = a.workers
    res['timing'] = {}
    tick = lambda k, t0: res['timing'].__setitem__(k, round(res['timing'].get(k, 0) + time.time() - t0, 1))
    lock = threading.Lock()
    state = {'next': 0, 'inflight': 0}
    keep = {}

    def home_shots(B, pg):
        # Home page: full-page screenshot plus header, footer and every detected
        # section — the visual evidence the dashboard shows. Pop-ups were
        # dismissed by the page pass, so the sections are what lies beneath.
        d = B.d
        res['shots']['homeFull'] = full_shot(d, os.path.join(a.dir, f'{prefix}-home-full.jpg'))
        c = pg.get('collect') or {}
        for part in ('header', 'footer'):
            sel = (c.get(part) or {}).get('sel')
            res['shots'][part] = clip_shot(d, rect_of(d, sel), os.path.join(a.dir, f'{prefix}-{part}.jpg'))
        secs = []
        for sct in (c.get('sections') or [])[:12]:
            t = time.time()
            secs.append({'i': sct['i'], 'kind': sct['kind'],
                         'file': section_shot(d, sct.get('sel'), os.path.join(a.dir, f'{prefix}-sec{sct["i"]}.jpg'))})
            res['shots']['sections'] = secs
            if time.time() - t > SCRIPT_TIMEOUT():
                # The page stopped answering mid-way: keep what we have.
                res['errors'].append('section screenshots stopped early — the page stopped responding')
                raise Hung('section screenshot')
        res['shots']['sections'] = secs
        try:
            d.execute_script('window.scrollTo(0, 0)')
        except Exception:
            pass

    def checkpoint():
        # After every page: the result so far, written atomically. If this
        # process dies, Node still gets every page measured up to that point.
        try:
            with lock:
                snap = dict(res, partial=True, seconds=round(time.time() - started, 1))
                write_json_atomic(a.out + '.partial', snap)
        except Exception:
            pass

    def desktop_worker(wid):
        B = None
        try:
            B = open_browser(name=f'desktop-{wid}')
            with lock:
                res.setdefault('browser', B.d.capabilities.get('browserVersion'))
            while True:
                with lock:
                    if len(res['pages']) + state['inflight'] >= a.pages or time.time() > deadline:
                        return
                    if queue:
                        url = queue.pop(0)
                        idx = state['next']
                        state['next'] += 1
                        state['inflight'] += 1
                    elif state['inflight'] == 0 or use_seeds_only:
                        return               # nothing queued and nobody left to discover more
                    else:
                        url = None           # another worker may still find links
                if url is None:
                    time.sleep(0.5)
                    continue
                t = time.time()
                try:
                    pg = probe_page(B, url, idx, a.dir, prefix, coverage=idx < a.coverage_pages, shot=idx < a.shot_pages, cookies=(idx == 0))
                    if pg.get('status') in (429, 503) and time.time() + 40 < deadline:
                        # Rate-limited or challenged: wait as asked, then try once
                        # more. A page still blocked is reported as blocked.
                        wait = retry_after(pg) or (15 if FAST else 30)
                        emit('log', message=f'{url} answered HTTP {pg.get("status")} — waiting {wait}s before one retry')
                        time.sleep(wait)
                        pg2 = probe_page(B, url, idx, a.dir, prefix, coverage=False, shot=idx < a.shot_pages)
                        pg2['retriedAfter'] = {'status': pg.get('status'), 'waited': wait}
                        pg = pg2
                    if idx == 0 and not pg.get('error'):
                        t_hs = time.time()
                        try:
                            home_shots(B, pg)
                        except (Hung, Dead) as e:
                            res['errors'].append('home screenshots: ' + str(e)[:200])
                            B.recover(None, why='home screenshots: ' + str(e)[:120], static=False)
                        if a.journeys and not pg.get('blocked') and not careful() and time.time() + 90 < deadline:
                            # Use the home page as a person would: keyboard, menus,
                            # calls-to-action, search, iframes, web components.
                            emit('phase', name='human journeys')
                            tick('homeShots', t_hs)
                            t_j = time.time()
                            try:
                                B.enable_js()
                                res['human'] = human.journeys(B, pg.get('finalUrl') or url, pg, a.dir, prefix, budget=75 if FAST else 180, fast=FAST)
                            except (Hung, Dead) as e:
                                res['errors'].append('human journeys: ' + str(e)[:200])
                                B.recover(None, why='journeys: ' + str(e)[:120], static=False)
                            except Exception as e:
                                res['errors'].append('human journeys: ' + str(e).split('\n')[0][:200])
                            tick('journeys', t_j)
                except Exception as e:
                    # One page failing never ends the worker.
                    pg = {'url': url, 'idx': idx, 'error': 'unexpected: ' + str(e).split('\n')[0][:300]}
                finally:
                    with lock:
                        state['inflight'] -= 1
                learn(pg)
                with lock:
                    res['pages'].append(pg)
                    for l in ((pg.get('collect') or {}).get('links')) or []:
                        n = norm_url(l.get('href') or '')
                        if not n or not same_site(n, a.url) or SKIP_EXT.search(n):
                            continue
                        res['edges'].append([norm_url(url), n, l.get('region'), (l.get('text') or '')[:60]])
                        if n not in seen and not use_seeds_only and not robots_blocked(n):
                            seen.add(n)
                            # Navigation links first: they are the pages a user
                            # reaches first, so they are tested first.
                            if l.get('region') in ('header', 'nav'):
                                queue.insert(0, l['href'])
                            else:
                                queue.append(l['href'])
                emit('page', i=idx, n=a.pages, url=url, ms=int((time.time() - t) * 1000), status=pg.get('status'), blocked=pg.get('blocked', False),
                     froze=bool(pg.get('froze')), popups=len(pg.get('popups') or []), error=pg.get('error'))
                checkpoint()
        except Exception as e:
            with lock:
                res['errors'].append(f'desktop worker {wid}: ' + str(e).split('\n')[0][:400])
            emit('error', message=str(e).split('\n')[0][:400])
        finally:
            if B:
                with lock:
                    res['restarts'] = res.get('restarts', 0) + B.restarts
                    # Worker 0's browser is handed on to the form and video tests —
                    # one Chrome start-up fewer per site.
                    if wid == 0 and B.d is not None and 'spare' not in keep:
                        keep['spare'] = B
                        B = None
                if B:
                    B.quit()

    def mobile_pass(targets):
        Bm = None
        try:
            Bm = open_browser(mobile=True, name='mobile')
            for j, url in enumerate(targets):
                if time.time() > deadline:
                    break
                t = time.time()
                pg = probe_page(Bm, url, j, a.dir, prefix, coverage=False, shot=True, mobile=True, interact=(j == 0))
                if j == 0 and not pg.get('error') and not pg.get('jsHalted'):
                    dm = Bm.d
                    res['shots']['mobileFull'] = full_shot(dm, os.path.join(a.dir, f'{prefix}-home-mobile-full.jpg'), max_w=420, scale=1)
                    c = pg.get('collect') or {}
                    res['shots']['mobileHeader'] = clip_shot(dm, rect_of(dm, (c.get('header') or {}).get('sel')), os.path.join(a.dir, f'{prefix}-m-header.jpg'), max_w=420)
                # The mobile pass only needs what differs on a phone — drop the
                # heavy duplicates of the desktop record.
                c = pg.get('collect') or {}
                pg['collect'] = {k: c.get(k) for k in ('doc', 'buttons', 'header', 'footer', 'fonts', 'images', 'a11y', 'viewport', 'sections')}
                pg.pop('resources', None)
                pg['parallel'] = bool(a.mobile_parallel)
                with lock:
                    res['mobile'].append(pg)
                emit('mobile', i=j, n=len(targets), url=url, ms=int((time.time() - t) * 1000), froze=bool(pg.get('froze')))
                checkpoint()
        except Exception as e:
            res['errors'].append('mobile: ' + str(e).split('\n')[0][:400])
        finally:
            if Bm:
                Bm.quit()

    mobile_thread = None
    if a.mobile_pages > 0 and a.mobile_parallel:
        # Fast mode: the throttled phone run starts at once on the pages we know
        # (home first) instead of waiting for the desktop pass to finish.
        mobile_thread = threading.Thread(target=mobile_pass, args=(queue[:a.mobile_pages],), daemon=True)
        mobile_thread.start()
    workers = [threading.Thread(target=desktop_worker, args=(w,), daemon=True) for w in range(max(1, a.workers))]
    for w in workers:
        w.start()
        time.sleep(0.4)          # stagger Chrome start-ups
    for w in workers:
        w.join()
    res['pages'].sort(key=lambda p: p.get('idx', 0))
    res['timing']['pagesPass'] = round(time.time() - started, 1)
    res['timing']['perPage'] = [p.get('seconds') for p in res['pages']]
    t_f = time.time()

    Bf = keep.pop('spare', None)
    try:
        if Bf is not None and not ((a.forms != 'off' and a.forms_limit > 0) or a.videos > 0):
            Bf.quit()
            Bf = None
        elif Bf is not None:
            try:
                Bf.enable_js()
                Bf.ping('reuse')
            except Exception:
                Bf.quit()
                Bf = None
        if Bf is None and ((a.forms != 'off' and a.forms_limit > 0) or a.videos > 0):
            Bf = open_browser(name='forms')
        if a.forms != 'off' and a.forms_limit > 0 and time.time() < deadline:
            emit('phase', name='forms')
            # Form tests measure behaviour, not speed: analytics, ads and video
            # are blocked (chat widgets stay — one covering a Submit button is a finding).
            Bf.block(TRACKERS + VIDEO)
            # Pages that froze still get one attempt: a form test does not scroll,
            # and many freezes are scroll-triggered. If it freezes again the
            # page's remaining form tests are marked untestable.
            res['forms'] = test_forms(Bf, [p for p in res['pages'] if not p.get('error') and not p.get('blocked')], a.forms, a.test_email, a.forms_limit, deadline)
            tick('forms', t_f)
            checkpoint()
        if a.videos > 0 and time.time() < deadline:
            emit('phase', name='video-frames')
            Bf.block(TRACKERS)              # the video pass needs the video itself
            res['videoFrames'] = video_frames(Bf, [p for p in res['pages'] if not p.get('froze')], a.dir, prefix, a.videos, deadline)
    except Exception as e:
        res['errors'].append('forms/video: ' + str(e).split('\n')[0][:400])
    finally:
        if Bf:
            Bf.quit()

    if mobile_thread:
        mobile_thread.join()
    elif a.mobile_pages > 0 and res['pages'] and time.time() < deadline:
        emit('phase', name='mobile')
        mobile_pass([p['url'] for p in res['pages'] if not p.get('error')][:a.mobile_pages])

    res['careful'] = careful()
    res['seconds'] = round(time.time() - started, 1)
    write_json_atomic(a.out, res)
    try:
        os.unlink(a.out + '.partial')
    except Exception:
        pass
    emit('done', pages=len(res['pages']), mobile=len(res['mobile']), forms=len(res['forms']), seconds=res['seconds'],
         froze=sum(1 for p in res['pages'] if p.get('froze')))


if __name__ == '__main__':
    try:
        main()
    except Exception:
        emit('fatal', message=traceback.format_exc()[-1500:])
        sys.exit(1)
