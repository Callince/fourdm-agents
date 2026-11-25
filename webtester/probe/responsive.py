#!/usr/bin/env python3
"""WebTester+ responsive report — every page on every device class.

For each page x device: load the page with that device's viewport, pixel
density, touch input and browser identity; measure horizontal overflow (and
which elements cause it), text too small to read, tap targets too small to hit,
fixed/sticky elements that cover the screen, images wider than the screen or
squashed out of shape, the viewport meta tag and whether the navigation
collapses; and save a screenshot of what that device shows.

Chrome's engine (Blink) renders every device. Apple devices are emulated with
their exact viewport, density, touch input and Safari user agent, but Safari's
WebKit engine itself is not run — WebKit-only rendering bugs are outside this
test, and the report says so.

Workers share out devices; the cache stays warm (this is a layout test, not a
speed test), so a 10-device x 10-page matrix takes a couple of minutes.
One phone run additionally performs the full page collection and a real
menu-tap latency measurement under 4x CPU slowdown, which feeds the Buttons,
Fonts, Header & Footer and Click Flow agents.
"""
import argparse
import json
import os
import re
import threading
import time
import queue as Q

from selenium import webdriver

import site_probe as sp
from robust import Browser, Hung, Dead, write_json_atomic

DEVICES = [
    {'id': 'desktop-fhd', 'label': 'Desktop 1920×1080', 'group': 'Desktop', 'w': 1920, 'h': 1080, 'dpr': 1, 'mobile': False, 'touch': False,
     'ua': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36'},
    {'id': 'macbook', 'label': 'MacBook 1440×900', 'group': 'Desktop', 'w': 1440, 'h': 900, 'dpr': 2, 'mobile': False, 'touch': False,
     'ua': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15'},
    {'id': 'ipad-pro', 'label': 'iPad Pro 12.9″ 1024×1366', 'group': 'Tablet · Apple', 'w': 1024, 'h': 1366, 'dpr': 2, 'mobile': True, 'touch': True,
     'ua': 'Mozilla/5.0 (iPad; CPU OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1'},
    {'id': 'ipad-air', 'label': 'iPad Air 820×1180', 'group': 'Tablet · Apple', 'w': 820, 'h': 1180, 'dpr': 2, 'mobile': True, 'touch': True,
     'ua': 'Mozilla/5.0 (iPad; CPU OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1'},
    {'id': 'ipad-landscape', 'label': 'iPad Air landscape 1180×820', 'group': 'Tablet · Apple', 'w': 1180, 'h': 820, 'dpr': 2, 'mobile': True, 'touch': True,
     'ua': 'Mozilla/5.0 (iPad; CPU OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1'},
    {'id': 'galaxy-tab', 'label': 'Galaxy Tab S9 800×1280', 'group': 'Tablet · Android', 'w': 800, 'h': 1280, 'dpr': 2, 'mobile': True, 'touch': True,
     'ua': 'Mozilla/5.0 (Linux; Android 15; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36'},
    {'id': 'iphone-15-pro', 'label': 'iPhone 15 Pro 393×852', 'group': 'Phone · Apple', 'w': 393, 'h': 852, 'dpr': 3, 'mobile': True, 'touch': True,
     'ua': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1'},
    {'id': 'iphone-se', 'label': 'iPhone SE 375×667', 'group': 'Phone · Apple', 'w': 375, 'h': 667, 'dpr': 2, 'mobile': True, 'touch': True,
     'ua': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1'},
    {'id': 'pixel-8', 'label': 'Pixel 8 412×915', 'group': 'Phone · Android', 'w': 412, 'h': 915, 'dpr': 2.625, 'mobile': True, 'touch': True,
     'ua': 'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Mobile Safari/537.36'},
    {'id': 'galaxy-s24', 'label': 'Galaxy S24 360×780', 'group': 'Phone · Android', 'w': 360, 'h': 780, 'dpr': 3, 'mobile': True, 'touch': True,
     'ua': 'Mozilla/5.0 (Linux; Android 15; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/152.0.0.0 Mobile Safari/537.36'},
]
FULL_DEVICE = 'pixel-8'        # the phone that also runs the full collection + menu-tap test
FAST = False

CHECK_JS = r"""
return (function () {
  const VW = innerWidth, VH = innerHeight, touch = arguments[0];
  const vis = e => { const r = e.getBoundingClientRect(); if (r.width < 1 || r.height < 1) return false; const cs = getComputedStyle(e);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0; };
  const sel = e => { let s = e.tagName.toLowerCase(); if (e.id) return s + '#' + e.id;
    const c = (typeof e.className === 'string' ? e.className : '').trim().split(/\s+/).filter(Boolean).slice(0, 2); return c.length ? s + '.' + c.join('.') : s; };
  const out = { vw: VW, vh: VH };
  const vm = document.querySelector('meta[name="viewport"]');
  out.viewportMeta = vm ? vm.content : null;
  out.scrollWidth = document.documentElement.scrollWidth;
  out.overflowX = Math.max(0, out.scrollWidth - VW);
  out.pageHeight = document.documentElement.scrollHeight;
  // What sticks out past the right edge, widest first — the cause of sideways scroll.
  const all = Array.from(document.body.querySelectorAll('*')).slice(0, 3500);
  const wide = [];
  for (const e of all) {
    const r = e.getBoundingClientRect();
    if (r.right > VW + 2 && r.width > 0 && r.height > 0 && vis(e)) {
      const cs = getComputedStyle(e);
      if (cs.position === 'fixed' && r.left >= VW) continue;         // parked off-canvas menu
      wide.push({ sel: sel(e), right: Math.round(r.right), w: Math.round(r.width) });
    }
  }
  // keep the outermost offenders only
  out.overflowing = wide.sort((a, b) => b.right - a.right).slice(0, 6);
  // Text too small to read.
  let small = 0, texts = 0; const smallSamples = [];
  for (const e of all) {
    if (!Array.from(e.childNodes).some(n => n.nodeType === 3 && n.textContent.trim().length > 2) || !vis(e)) continue;
    texts++;
    const px = parseFloat(getComputedStyle(e).fontSize);
    if (px < (touch ? 12 : 11)) { small++; if (smallSamples.length < 4) smallSamples.push({ sel: sel(e), px, text: e.textContent.trim().slice(0, 40) }); }
  }
  out.smallText = small; out.textElements = texts; out.smallSamples = smallSamples;
  // Tap targets on touch devices.
  if (touch) {
    const inter = Array.from(document.querySelectorAll('a[href], button, input, select, textarea, [role="button"]')).filter(vis);
    const tiny = inter.filter(e => { const r = e.getBoundingClientRect(); return r.width < 44 || r.height < 44; });
    const tooTiny = inter.filter(e => { const r = e.getBoundingClientRect(); return r.width < 24 || r.height < 24; });
    out.targets = inter.length; out.smallTargets = tiny.length; out.failTargets = tooTiny.length;
    out.targetSamples = tooTiny.slice(0, 4).map(e => { const r = e.getBoundingClientRect(); return { sel: sel(e), w: Math.round(r.width), h: Math.round(r.height), text: (e.innerText || e.getAttribute('aria-label') || '').trim().slice(0, 30) }; });
  }
  // Fixed / sticky elements and how much of the screen they cover.
  // Only layers that are actually ON TOP count: a fixed background (video,
  // canvas, gradient) behind the content covers nothing a user needs.
  const onTop = e => { const r = e.getBoundingClientRect(); const cx = Math.min(VW - 1, Math.max(0, r.left + r.width / 2)), cy = Math.min(VH - 1, Math.max(0, r.top + r.height / 2));
    const hit = document.elementFromPoint(cx, cy); return !!hit && (hit === e || e.contains(hit)); };
  out.fixed = all.filter(e => { const p = getComputedStyle(e).position; return (p === 'fixed' || p === 'sticky') && vis(e) && getComputedStyle(e).pointerEvents !== 'none' && onTop(e); })
    .map(e => { const r = e.getBoundingClientRect(); const area = Math.max(0, Math.min(r.right, VW) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, VH) - Math.max(r.top, 0));
      // A dialog/popup/consent layer is what blocks a user; a full-screen fixed
      // "scene" that IS the page (scroll-driven storytelling) is not an overlay.
      const dialog = e.matches('[role="dialog"], [aria-modal="true"], dialog[open]') || /(modal|popup|pop-up|overlay|cookie|consent|newsletter|banner)/i.test((e.id || '') + ' ' + (typeof e.className === 'string' ? e.className : ''));
      return { sel: sel(e), cover: Math.round(100 * area / (VW * VH)), h: Math.round(r.height), dialog }; })
    .filter(x => x.cover >= 8).sort((a, b) => b.cover - a.cover).slice(0, 4);
  // Images wider than the screen, or squashed (rendered aspect != natural aspect, no object-fit).
  const imgs = Array.from(document.images).filter(vis);
  out.imgWide = imgs.filter(i => i.getBoundingClientRect().width > VW + 2).length;
  out.imgDistorted = imgs.filter(i => { const r = i.getBoundingClientRect(); if (!i.naturalWidth || !r.height) return false;
    const fit = getComputedStyle(i).objectFit; if (fit && fit !== 'fill') return false;
    return Math.abs((r.width / r.height) / (i.naturalWidth / i.naturalHeight) - 1) > 0.12; }).length;
  // Navigation: collapsed into a menu button, or still a row of links?
  const header = document.querySelector('header, [role="banner"]');
  const navLinks = header ? Array.from(header.querySelectorAll('a[href]')).filter(vis).length : null;
  const toggle = header ? Array.from(header.querySelectorAll('button, [aria-expanded], [class*="burger"], [class*="toggle"]')).find(vis) : null;
  out.nav = { visibleLinks: navLinks, toggle: !!toggle };
  const h1 = document.querySelector('h1'); out.h1px = h1 && vis(h1) ? parseFloat(getComputedStyle(h1).fontSize) : null;
  const p = document.querySelector('main p, article p, p'); out.bodyPx = p ? parseFloat(getComputedStyle(p).fontSize) : null;
  return out;
})(arguments[0]);
"""


def quick_settle(d, max_wait=4):
    if isinstance(d, Browser):
        return d.settle(max_wait=max_wait, quiet=0.35)
    end = time.time() + max_wait
    while time.time() < end:
        try:
            if d.execute_script('return document.readyState') != 'loading':
                break
        except Exception:
            pass
        time.sleep(0.2)
    time.sleep(1.2)


def viewport_jpeg(d, dev, path):
    """The first screen as the device shows it, captured straight to JPEG at CSS
    pixel size — a 3x phone screenshot is nine times the pixels for no gain in a
    layout review."""
    try:
        import base64
        data = d.execute_cdp_cmd('Page.captureScreenshot', {'format': 'jpeg', 'quality': 60,
                                 'clip': {'x': 0, 'y': 0, 'width': dev['w'], 'height': dev['h'], 'scale': 1 if FAST else 1 / dev['dpr']}})
        raw = base64.b64decode(data['data'])
        if sp.Image is not None and dev['w'] > 600:
            return sp.save_image(raw, path, max_w=520, quality=58)
        with open(path, 'wb') as fh:
            fh.write(raw)
        return os.path.basename(path)
    except Exception:
        return None


def make_device_driver(dev):
    o = webdriver.ChromeOptions()
    o.add_experimental_option('excludeSwitches', ['disable-popup-blocking'])
    o.add_experimental_option('prefs', {'profile.default_content_setting_values.notifications': 2,
                                        'profile.default_content_setting_values.geolocation': 2})
    o.set_capability('unhandledPromptBehavior', 'dismiss and notify')
    if os.environ.get('WT_CHROME_BINARY'):
        o.binary_location = os.environ['WT_CHROME_BINARY']
    o.add_argument('--headless=new')
    o.add_argument('--no-sandbox')
    o.add_argument('--disable-dev-shm-usage')
    o.add_argument('--hide-scrollbars')
    o.add_argument('--mute-audio')
    o.add_argument('--window-size=%d,%d' % (max(dev['w'], 400), max(dev['h'], 400)))
    o.add_argument('--user-agent=' + dev['ua'] + ' WebTesterPlus/1.0')
    if FAST:
        o.add_argument('--autoplay-policy=user-gesture-required')
    # A layout test needs the DOM and styles, not every video byte: return at
    # DOMContentLoaded and give the page a moment to lay out.
    o.page_load_strategy = 'eager'
    d = webdriver.Chrome(options=o)
    d.set_page_load_timeout(25 if FAST else 40)
    d.set_script_timeout(12 if FAST else 25)
    device_setup(d, dev)
    return d


def device_setup(d, dev):
    """Per-tab emulation — re-applied to a fresh tab after a recovery."""
    cdp = d.execute_cdp_cmd
    cdp('Emulation.setDeviceMetricsOverride', {'width': dev['w'], 'height': dev['h'], 'deviceScaleFactor': 1 if FAST else dev['dpr'], 'mobile': dev['mobile']})
    cdp('Emulation.setUserAgentOverride', {'userAgent': dev['ua'] + ' WebTesterPlus/1.0',
                                           'platform': 'iPhone' if 'iPhone' in dev['ua'] else 'iPad' if 'iPad' in dev['ua'] else 'Android' if 'Android' in dev['ua'] else 'MacIntel' if 'Macintosh' in dev['ua'] else 'Win32'})
    if dev['touch']:
        cdp('Emulation.setTouchEmulationEnabled', {'enabled': True, 'maxTouchPoints': 5})
    cdp('Page.addScriptToEvaluateOnNewDocument', {'source': sp.OBSERVER_JS})


def device_browser(dev, name=''):
    return Browser(lambda: make_device_driver(dev), lambda d: device_setup(d, dev),
                   script_timeout=10 if FAST else 25, load_timeout=25 if FAST else 40, name=name, cmd_timeout=10 if FAST else 20)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--pages', required=True, help='JSON file with a list of URLs')
    ap.add_argument('--out', required=True)
    ap.add_argument('--dir', required=True)
    ap.add_argument('--label', default='brand')
    ap.add_argument('--workers', type=int, default=4)
    ap.add_argument('--full-pages', type=int, default=2, help='pages that get the full collection on the reference phone')
    ap.add_argument('--devices', default='')
    ap.add_argument('--deadline', type=int, default=600)
    # Fast: render at 1x density with video autoplay off. Headless Chrome paints
    # on the CPU, and a 3x phone screen is nine times the pixels of a 1x one —
    # the single largest cost of this test. CSS layout is in CSS pixels, so the
    # checks do not change; the true density is still recorded per device.
    ap.add_argument('--fast', action='store_true')
    ap.add_argument('--careful', action='store_true', help='the site freezes on scroll: do not scroll')
    a = ap.parse_args()
    global FAST
    FAST = a.fast
    urls = json.load(open(a.pages))
    devices = [dv for dv in DEVICES if not a.devices or dv['id'] in a.devices.split(',')]
    os.makedirs(a.dir, exist_ok=True)
    started = time.time()
    deadline = started + a.deadline
    res = {'label': a.label, 'fast': a.fast, 'devices': [{k: v for k, v in dv.items() if k != 'ua'} for dv in devices], 'pages': urls,
           'matrix': [], 'full': [], 'errors': [], 'engine': 'Chrome (Blink) with per-device viewport, density, touch and user agent'}
    lock = threading.Lock()
    # One Chrome per device FAMILY. Each page is loaded once per family and the
    # viewport is then switched device by device — media queries and layout
    # respond to the new size exactly as they do when a phone rotates or a
    # window is resized. 24 page loads instead of 80 for 8 pages x 10 devices.
    # (Scripts that read the width only at load time are not re-run; the family
    # load uses that family's first device, so its layout is exact.)
    families = {}
    for dv in devices:
        # Three families (desktop, Apple, Android) in fast mode — one page load
        # serves every device of the family; four in thorough mode.
        fam = 'desktop' if not dv['touch'] else ('apple' if FAST and ('iPad' in dv['ua'] or 'iPhone' in dv['ua']) else 'ios-tablet' if 'iPad' in dv['ua'] else 'ios-phone' if 'iPhone' in dv['ua'] else 'android')
        families.setdefault(fam, []).append(dv)
    work = Q.Queue()
    for fam, devs in families.items():
        work.put((fam, devs))
    sp.emit('start', devices=len(devices), pages=len(urls), families=len(families))

    def apply_device(d, dv):
        cdp = d.execute_cdp_cmd
        cdp('Emulation.setDeviceMetricsOverride', {'width': dv['w'], 'height': dv['h'], 'deviceScaleFactor': 1 if FAST else dv['dpr'], 'mobile': dv['mobile']})
        cdp('Emulation.setUserAgentOverride', {'userAgent': dv['ua'] + ' WebTesterPlus/1.0'})
        cdp('Emulation.setTouchEmulationEnabled', {'enabled': bool(dv['touch']), 'maxTouchPoints': 5 if dv['touch'] else 1})

    def worker():
        while time.time() < deadline:
            try:
                fam, devs = work.get_nowait()
            except Q.Empty:
                return
            B = None
            try:
                B = device_browser(devs[0], name=fam)
                # Layout needs the page, not its analytics or video streams.
                # (Chat widgets stay: a bubble covering a phone's CTA is a finding.)
                B.block(sp.TRACKERS + sp.VIDEO)
                for pi, url in enumerate(urls):
                    if time.time() > deadline:
                        break
                    t0 = time.time()
                    B.enable_js()
                    err, froze = None, None
                    try:
                        apply_device(B.d, devs[0])
                        B.goto(url)
                        quick_settle(B)
                    except Hung as e:
                        froze = {'afterSeconds': round(time.time() - t0, 1), 'message': str(e)[:160]}
                        B.recover(url, why='device load: ' + str(e)[:120], static=True)
                        try:
                            apply_device(B.d, devs[0])
                        except Exception:
                            pass
                    except Dead as e:
                        B.restart(str(e))
                        err = 'browser crashed: ' + str(e)[:200]
                    except Exception as e:
                        err = str(e).split('\n')[0][:240]
                    d = B.d
                    for di, dv in enumerate(devs):
                        t = time.time()
                        cell = {'device': dv['id'], 'page': url, 'pi': pi}
                        if froze:
                            cell['froze'] = froze
                            cell['jsHalted'] = True
                        if err:
                            cell['error'] = err
                        else:
                            try:
                                if di > 0:
                                    apply_device(d, dv)
                                    B.js('window.scrollTo(0, 0); window.dispatchEvent(new Event("resize"));', strict=True)
                                    # The new viewport has laid out and painted after two frames;
                                    # a short quiet wait catches resize-triggered image swaps.
                                    B.raf()
                                    B.quiet(max_wait=1.2, quiet=0.2)
                                # Layout check and first screen AS THE VISITOR SEES THEM — pop-ups
                                # included — then the pop-ups are recorded and dismissed so the
                                # next device of this family sees the page beneath.
                                cell['check'] = B.js(CHECK_JS, dv['touch'], strict=True)
                                name = re.sub(r'[^a-z0-9-]', '', f"{a.label}-rs-{dv['id']}-p{pi}")
                                cell['shot'] = viewport_jpeg(d, dv, os.path.join(a.dir, name + '.jpg'))
                                p_ev = B.popups(f"device:{dv['id']}")
                                if p_ev:
                                    cell['popups'] = p_ev
                                if dv['id'] == FULL_DEVICE and pi < a.full_pages:
                                    if not a.careful:
                                        B.scroll(budget=20 if FAST else 40, pause=0.12, max_steps=10)
                                    with B.patience(30):
                                        coll = B.js(sp.COLLECT_JS, strict=True)
                                    full = {'url': url, 'mobile': True, 'idx': pi, 'lab': False, 'device': dv['label'], 'collect': coll}
                                    c = full['collect'] or {}
                                    full['collect'] = {k: c.get(k) for k in ('doc', 'buttons', 'header', 'footer', 'fonts', 'images', 'a11y', 'viewport', 'sections')}
                                    if froze:
                                        full['jsHalted'] = True
                                    with lock:
                                        res['full'].append(full)
                                    B.js('window.scrollTo(0, 0)')
                            except Hung as e:
                                cell['froze'] = {'afterSeconds': round(time.time() - t0, 1), 'message': str(e)[:160], 'stage': 'device check'}
                                B.recover(url, why='device check: ' + str(e)[:120], static=True)
                                d = B.d
                                try:
                                    apply_device(d, dv)
                                    cell['check'] = B.js(CHECK_JS, dv['touch'])
                                    cell['jsHalted'] = True
                                except Exception:
                                    pass
                            except Dead as e:
                                B.restart(str(e))
                                d = B.d
                                cell['error'] = 'browser crashed: ' + str(e)[:200]
                            except Exception as e:
                                cell['error'] = str(e).split('\n')[0][:240]
                        cell['ms'] = int((time.time() - (t0 if di == 0 else t)) * 1000)
                        with lock:
                            res['matrix'].append(cell)
                    sp.emit('cell', family=fam, page=url, ms=int((time.time() - t0) * 1000))
            except Exception as e:
                with lock:
                    res['errors'].append(f"{fam}: " + str(e).split('\n')[0][:300])
            finally:
                if B:
                    B.quit()
                try:
                    with lock:
                        write_json_atomic(a.out + '.partial', dict(res, partial=True))
                except Exception:
                    pass

    ts = [threading.Thread(target=worker, daemon=True) for _ in range(max(1, min(a.workers, len(families))))]
    for t in ts:
        t.start()
        time.sleep(2.0)          # stagger: the first page of every family is the heaviest
    for t in ts:
        t.join()
    ref = next((dv for dv in devices if dv['id'] == FULL_DEVICE), None)
    if ref and urls and time.time() < deadline:
        B = None
        try:
            B = device_browser(ref, name='menu-tap')
            B.goto(urls[0])
            sp.settle(B, 6)
            B.popups('menu-tap')             # a pop-up over the header would swallow the tap
            d = B.d
            d.execute_cdp_cmd('Emulation.setCPUThrottlingRate', {'rate': 4})
            inter = sp.mobile_menu_interaction(d)
            inter['profile'] = f"{ref['label']}, 4x CPU slowdown, measured alone"
            for f in res['full']:
                if f['idx'] == 0:
                    f['interaction'] = inter
        except Exception as e:
            res['errors'].append('menu tap: ' + str(e).split('\n')[0][:200])
        finally:
            if B:
                B.quit()
    res['seconds'] = round(time.time() - started, 1)
    write_json_atomic(a.out, res)
    try:
        os.unlink(a.out + '.partial')
    except Exception:
        pass
    sp.emit('done', cells=len(res['matrix']), seconds=res['seconds'])


if __name__ == '__main__':
    try:
        main()
    except Exception:
        import traceback
        sp.emit('fatal', message=traceback.format_exc()[-1500:])
        raise SystemExit(1)
