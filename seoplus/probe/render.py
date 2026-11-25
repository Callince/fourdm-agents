#!/usr/bin/env python3
"""SEO++ render probe (Selenium + Chrome DevTools Protocol).

What only a real browser can measure, for a sample of URLs:
  • the RENDERED head and body (title/meta/canonical/robots/JSON-LD/H1/links/
    words) — compared in Node against the raw Scrapy HTML to find content that
    exists only after JavaScript;
  • lab Core Web Vitals (LCP, CLS, TBT from long tasks) and navigation timing;
  • every resource with its transfer size, type, protocol (h2/h3) and party;
  • precise JS coverage and CSS rule usage → unused bytes per file;
  • console errors; the front-end stack from runtime globals.

Hardened the way the sibling harnesses learned to be: Selenium's HTTP client
timeout is set (a saturated renderer never lets chromedriver's own timeouts
fire), and on a hang the chromedriver→Chrome tree is SIGKILLed rather than
waiting on quit().

usage: render.py --urls urls.json --out out.json [--mobile]
"""
import argparse, json, os, signal, subprocess, sys, threading, time
from concurrent.futures import ThreadPoolExecutor

from selenium import webdriver
from selenium.webdriver.chrome.options import Options

# The Chrome actually installed (lib/probe.js passes its version): a user agent a year out of date,
# or one that disagrees with the browser running it, is itself a bot signal.
# Without it (a probe started on its own) the version is estimated: Chrome ships a major release every 4 weeks.
CHROME_MAJOR = (os.environ.get('SP_CHROME_VERSION') or str(141 + (__import__('datetime').date.today() - __import__('datetime').date(2025, 9, 30)).days // 28)).split('.')[0]
UA = ('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 '
      f'(KHTML, like Gecko) Chrome/{CHROME_MAJOR}.0.0.0 Safari/537.36')

OBSERVERS = r"""
window.__sp = {lcp: 0, cls: 0, longtasks: [], errors: []};
try { new PerformanceObserver(l => { for (const e of l.getEntries()) window.__sp.lcp = Math.max(window.__sp.lcp, e.startTime); })
  .observe({type: 'largest-contentful-paint', buffered: true}); } catch (e) {}
try { new PerformanceObserver(l => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__sp.cls += e.value; })
  .observe({type: 'layout-shift', buffered: true}); } catch (e) {}
try { new PerformanceObserver(l => { for (const e of l.getEntries()) window.__sp.longtasks.push(e.duration); })
  .observe({type: 'longtask', buffered: true}); } catch (e) {}
window.addEventListener('error', e => window.__sp.errors.push(String(e.message || e).slice(0, 200)));
"""

COLLECT = r"""
const q = s => document.querySelector(s), qa = s => Array.from(document.querySelectorAll(s));
const nav = performance.getEntriesByType('navigation')[0] || {};
const res = performance.getEntriesByType('resource').map(r => ({
  url: r.name.slice(0, 300), type: r.initiatorType, bytes: r.transferSize || 0, decoded: r.decodedBodySize || 0,
  ms: Math.round(r.duration), proto: r.nextHopProtocol || '', blocking: r.renderBlockingStatus || ''
}));
const ld = qa('script[type="application/ld+json"]').map(s => { try { return JSON.parse(s.textContent); } catch (e) { return {__error: String(e).slice(0, 100)}; } });
const text = (document.body ? document.body.innerText : '') || '';
const tech = [];
const has = (k, f) => { try { if (f()) tech.push(k); } catch (e) {} };
has('wordpress', () => !!window.wp || !!q('link[href*="wp-content"]'));
has('shopify', () => !!window.Shopify);
has('nextjs', () => !!window.__NEXT_DATA__ || !!window.next);
has('nuxt', () => !!window.__NUXT__);
has('gatsby', () => !!window.___gatsby);
has('react', () => !!window.React || !!q('[data-reactroot]') || !!window.__REACT_DEVTOOLS_GLOBAL_HOOK__ && window.__REACT_DEVTOOLS_GLOBAL_HOOK__.renderers && window.__REACT_DEVTOOLS_GLOBAL_HOOK__.renderers.size > 0);
has('vue', () => !!window.__VUE__ || !!window.Vue);
has('angular', () => !!q('[ng-version]'));
has('svelte', () => !!q('[class*="svelte-"]'));
has('webflow', () => !!window.Webflow);
has('wix', () => !!window.wixBiSession);
has('squarespace', () => !!window.Static && !!window.Static.SQUARESPACE_CONTEXT);
has('drupal', () => !!window.Drupal);
has('magento', () => !!window.require && !!q('script[type="text/x-magento-init"]'));
has('hubspot', () => !!window._hsq);
has('gtm', () => !!window.google_tag_manager);
const jq = (window.jQuery && window.jQuery.fn && window.jQuery.fn.jquery) || '';
return {
  final_url: location.href, title: document.title,
  meta_description: (q('meta[name="description"]') || {}).content || '',
  meta_robots: ((q('meta[name="robots"]') || {}).content || '').toLowerCase(),
  canonical: (q('link[rel="canonical"]') || {}).href || '',
  h1: qa('h1').map(h => h.innerText.trim()).filter(Boolean).slice(0, 10),
  links: qa('a[href]').filter(a => /^https?:/.test(a.href)).length,
  internal_links: qa('a[href]').filter(a => a.host === location.host).length,
  // The links themselves: a JavaScript-built site (nothing in its raw HTML) is crawled from these.
  link_urls: [...new Set(qa('a[href]').filter(a => a.host === location.host && /^https?:/.test(a.href)).map(a => a.href.split('#')[0]))].slice(0, 400),
  words: (text.match(/[\p{L}\p{N}']+/gu) || []).length,
  jsonld: ld.slice(0, 20), dom_nodes: document.getElementsByTagName('*').length,
  timing: { ttfb: Math.round(nav.responseStart || 0), dcl: Math.round(nav.domContentLoadedEventEnd || 0), load: Math.round(nav.loadEventEnd || 0),
            proto: nav.nextHopProtocol || '', transfer: nav.transferSize || 0 },
  lcp: Math.round(window.__sp ? window.__sp.lcp : 0), cls: window.__sp ? Math.round(window.__sp.cls * 1000) / 1000 : null,
  tbt: window.__sp ? Math.round(window.__sp.longtasks.reduce((s, d) => s + Math.max(0, d - 50), 0)) : null,
  long_tasks: window.__sp ? window.__sp.longtasks.length : 0, page_errors: window.__sp ? window.__sp.errors.slice(0, 20) : [],
  resources: res, tech, jquery: jq,
  viewport_overflow: document.documentElement.scrollWidth > window.innerWidth + 2,
  images_no_dims: qa('img').filter(i => !i.getAttribute('width') && !i.getAttribute('height') && !i.style.width).length,
  tap_small: qa('a,button').filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && (r.width < 24 || r.height < 24); }).length,
  fonts: Array.from(document.fonts || []).map(f => f.family + ':' + f.status).slice(0, 20)
};
"""


def build(mobile):
    o = Options()
    o.add_argument('--headless=new')
    o.add_argument('--no-first-run')
    o.add_argument('--disable-extensions')
    o.add_argument('--disable-dev-shm-usage')
    o.add_argument('--hide-scrollbars')
    o.add_argument('--mute-audio')
    if mobile:
        o.add_experimental_option('mobileEmulation', {'deviceMetrics': {'width': 412, 'height': 915, 'pixelRatio': 1.0},
                                                      'userAgent': f'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/{CHROME_MAJOR}.0.0.0 Mobile Safari/537.36'})
    else:
        o.add_argument('--window-size=1366,900')
        o.add_argument(f'--user-agent={UA}')
    o.set_capability('goog:loggingPrefs', {'browser': 'ALL'})
    o.page_load_strategy = 'normal'
    d = webdriver.Chrome(options=o)
    try:
        d.command_executor._client_config.timeout = 60
    except Exception:
        pass
    d.set_page_load_timeout(40)
    d.set_script_timeout(25)
    return d


def kill_tree(d):
    try:
        pid = d.service.process.pid
        out = subprocess.run(['pgrep', '-P', str(pid)], capture_output=True, text=True).stdout.split()
        for child in out:
            sub = subprocess.run(['pgrep', '-P', child], capture_output=True, text=True).stdout.split()
            for s in sub:
                os.kill(int(s), signal.SIGKILL)
            os.kill(int(child), signal.SIGKILL)
        os.kill(pid, signal.SIGKILL)
    except Exception:
        pass


def coverage_start(d):
    for cmd, args in [('Network.enable', {}), ('Page.enable', {}), ('DOM.enable', {}), ('CSS.enable', {}), ('Debugger.enable', {}),
                      ('Profiler.enable', {}), ('Profiler.startPreciseCoverage', {'callCount': False, 'detailed': True}),
                      ('CSS.startRuleUsageTracking', {})]:
        try:
            d.execute_cdp_cmd(cmd, args)
        except Exception:
            pass
    d.execute_cdp_cmd('Page.addScriptToEvaluateOnNewDocument', {'source': OBSERVERS})


def coverage_take(d):
    js, css = [], []
    try:
        cov = d.execute_cdp_cmd('Profiler.takePreciseCoverage', {}).get('result', [])
        for s in cov:
            url = s.get('url') or ''
            if not url.startswith('http'):
                continue
            try:
                src = d.execute_cdp_cmd('Debugger.getScriptSource', {'scriptId': s['scriptId']}).get('scriptSource', '')
            except Exception:
                continue
            n = len(src)
            if not n:
                continue
            used = bytearray(n)
            for fn in s.get('functions', []):
                for r in fn.get('ranges', []):
                    a, b = max(0, r['startOffset']), min(n, r['endOffset'])
                    val = 1 if r.get('count', 0) > 0 else 0
                    used[a:b] = bytes([val]) * (b - a)
            u = sum(used)
            js.append({'url': url[:300], 'bytes': n, 'unused': n - u, 'pct_unused': round(100 * (n - u) / n, 1)})
    except Exception as e:
        js.append({'error': str(e)[:200]})
    try:
        usage = d.execute_cdp_cmd('CSS.stopRuleUsageTracking', {}).get('ruleUsage', [])
        sheets = {}
        for r in usage:
            sid = r['styleSheetId']
            s = sheets.setdefault(sid, {'used': 0, 'unused': 0})
            span = r['endOffset'] - r['startOffset']
            s['used' if r['used'] else 'unused'] += span
        for sid, s in sheets.items():
            try:
                text = d.execute_cdp_cmd('CSS.getStyleSheetText', {'styleSheetId': sid}).get('text', '')
            except Exception:
                text = ''
            total = max(len(text), s['used'] + s['unused'])
            if total:
                css.append({'sheet': sid, 'bytes': total, 'unused': total - s['used'], 'pct_unused': round(100 * (total - s['used']) / total, 1)})
    except Exception as e:
        css.append({'error': str(e)[:200]})
    return js, css


def probe(url, mobile):
    d = build(mobile)
    rec = {'url': url, 'mobile': mobile}
    t0 = time.time()
    try:
        coverage_start(d)
        try:
            d.get(url)
        except Exception as e:
            rec['load_warning'] = str(e).split('\n')[0][:200]
        # Let late content arrive, scroll to trigger lazy content, then settle.
        time.sleep(2.0)
        try:
            d.execute_script('window.scrollTo(0, document.body.scrollHeight/2)')
            time.sleep(0.8)
            d.execute_script('window.scrollTo(0, document.body.scrollHeight)')
            time.sleep(1.2)
            d.execute_script('window.scrollTo(0, 0)')
        except Exception:
            pass
        rec.update(d.execute_script(COLLECT) or {})
        if not mobile:
            rec['js_coverage'], rec['css_coverage'] = coverage_take(d)
        try:
            rec['console'] = [{'level': l['level'], 'msg': l['message'][:240]} for l in d.get_log('browser') if l['level'] in ('SEVERE', 'WARNING')][:40]
        except Exception:
            rec['console'] = []
        rec['seconds'] = round(time.time() - t0, 1)
    except Exception as e:
        rec['error'] = str(e).split('\n')[0][:300]
    finally:
        try:
            d.quit()
        except Exception:
            kill_tree(d)
    return rec


def challenged(rec):
    """A bot-protection interstitial (Cloudflare "Just a moment...", 429) instead of the page."""
    title = (rec.get('title') or '').strip().lower()
    if title in ('just a moment...', 'attention required! | cloudflare', 'access denied', 'please wait...', 'verify your browser', 'your connection needs to be verified'):
        return True
    res = [r.get('url', '') for r in rec.get('resources') or []]
    return (rec.get('words') or 0) < 100 and any('/cdn-cgi/challenge-platform/' in r for r in res)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--urls', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--mobile-home', action='store_true')
    a = ap.parse_args()
    urls = json.load(open(a.urls))
    # Each page still gets its own fresh, cold Chrome; a few run at once
    # (SP_RENDER_WORKERS, default 2). Results keep the input order.
    workers = max(1, int(os.environ.get('SP_RENDER_WORKERS') or 2))
    jobs = [(i, u, False) for i, u in enumerate(urls)]
    if a.mobile_home and urls:
        jobs.append((len(urls), urls[0], True))
    slots = [None] * len(jobs)
    lock, serial, throttled = threading.Lock(), threading.Lock(), threading.Event()
    started = [0]

    def save():
        pages = [r for r in slots[:len(urls)] if r is not None]
        doc = {'pages': pages}
        if len(slots) > len(urls) and slots[-1] is not None:
            doc['mobile_home'] = slots[-1]
        tmp = a.out + '.tmp'
        json.dump(doc, open(tmp, 'w'))
        os.replace(tmp, a.out)

    def measure(u, mobile):
        # Once the site has shown a challenge, pages go one at a time.
        if throttled.is_set():
            with serial:
                return probe(u, mobile)
        return probe(u, mobile)

    def work(job):
        i, u, mobile = job
        if i < workers:
            time.sleep(1.5 * i)   # stagger the first browsers' resource bursts
        if not mobile:
            with lock:
                started[0] += 1
                print(json.dumps({'progress': started[0], 'of': len(urls), 'url': u}), flush=True)
        rec = measure(u, mobile)
        # A bot-challenge page is not the page: back off, then measure it again alone.
        for n, pause in enumerate((15, 40)):
            if not challenged(rec):
                break
            throttled.set()
            with serial:
                time.sleep(pause)
                rec = probe(u, mobile)
            rec['challenge_retries'] = n + 1
        with lock:
            slots[i] = rec
            save()

    with ThreadPoolExecutor(max_workers=workers) as ex:
        list(ex.map(work, jobs))
    print(json.dumps({'ok': True, 'pages': len([r for r in slots[:len(urls)] if r is not None])}))


if __name__ == '__main__':
    main()
