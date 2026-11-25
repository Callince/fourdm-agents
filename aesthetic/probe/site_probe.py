#!/usr/bin/env python3
"""Aesthetic+ design harness.

Selenium takes the upper hand here: everything the six aspect agents reason
about is MEASURED in a real Chrome, on the real page, at two real viewports —
never inferred from HTML source. One process measures one site and writes one
JSON file.

Per page it performs:

  load        real Chrome, consent banners and pop-ups dismissed the way a
              visitor would, then waited until the page is genuinely quiet
  collect     probe/collect.js — typography, rhythm, sections, controls,
              aesthetics, stack (the six aspects, measured)
  states      the CTA and button states a visitor actually sees: real hover with
              ActionChains, real keyboard focus, the computed style read back
              before and after, and the DIFFERENCE recorded
  scroll      a dozen frames of the scroll timeline (probe/states.js) — where
              each section is, what it looks like, and therefore what the site's
              section transitions really are
  shots       viewport, full-page and per-section screenshots, so the agents can
              SEE what they are judging
  mobile      the same collection at 390×844, because a type scale and a button
              system are two different designs at two viewports

  --mode light  one page, no state capture, fewer scroll frames: what the 50-60
                reference sites get, so the corpus is affordable.
"""
import argparse
import base64
import json
import os
import re
import sys
import time
from urllib.parse import urlparse, urljoin, urlunparse, parse_qsl, urlencode

from selenium import webdriver
from selenium.webdriver.common.by import By
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.common.keys import Keys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from robust import Browser, Hung, Dead, write_json_atomic, reap_orphans   # noqa: E402
import netwait   # noqa: E402

DESKTOP_UA = ('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) '
              'Chrome/152.0.0.0 Safari/537.36')
MOBILE_UA = ('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) '
             'Chrome/152.0.0.0 Mobile Safari/537.36')

DESKTOP_VP = (1440, 900)
MOBILE_VP = (390, 844)

COLLECT_JS = open(os.path.join(HERE, 'collect.js'), encoding='utf-8').read()
STATES_JS = open(os.path.join(HERE, 'states.js'), encoding='utf-8').read()
POPUPS_JS = open(os.path.join(HERE, 'popups.js'), encoding='utf-8').read()
OBSERVER_JS = open(os.path.join(HERE, 'observer.js'), encoding='utf-8').read()

TRACKING = re.compile(r'^(utm_|gclid|fbclid|msclkid|mc_[ce]id|_ga|ref|source)', re.I)
ALLOW_PRIVATE = os.environ.get('AP_ALLOW_PRIVATE') == '1'
PRIVATE_PATTERNS = ['*://localhost*', '*://127.*', '*://10.*', '*://192.168.*', '*://169.254.*',
                    '*://metadata.google.internal*'] + ['*://172.%d.*' % (16 + i) for i in range(16)]
# Trackers, chat widgets and ad frames add nothing to a design measurement and
# cost seconds per page; video is kept because it is part of the aesthetic.
NOISE = ['*googletagmanager.com*', '*google-analytics.com*', '*doubleclick.net*', '*facebook.net*',
         '*hotjar.com*', '*clarity.ms*', '*intercom.io*', '*crisp.chat*', '*tawk.to*', '*drift.com*',
         '*livechatinc.com*', '*zdassets.com*', '*hubspot.com/__ptq.gif*']
# Everything a measuring tab blocks: analytics and chat noise, and private
# addresses unless the operator allowed them.
BLOCK_LIST = list(NOISE) + ([] if ALLOW_PRIVATE else list(PRIVATE_PATTERNS))


def emit(**kw):
    """One JSON progress object per stdout line — lib/probe.js relays them."""
    try:
        sys.stdout.write(json.dumps(kw, default=str) + '\n')
        sys.stdout.flush()
    except Exception:
        pass


def norm_url(u):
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
    try:
        return urlparse(a).netloc.lower().replace('www.', '') == urlparse(b).netloc.lower().replace('www.', '')
    except Exception:
        return False


# ---------------------------------------------------------------- driver ----
def make_driver(mobile=False):
    o = webdriver.ChromeOptions()
    o.add_experimental_option('excludeSwitches', ['disable-popup-blocking'])
    o.add_experimental_option('prefs', {'profile.default_content_setting_values.notifications': 2,
                                        'profile.default_content_setting_values.geolocation': 2,
                                        'profile.default_content_setting_values.media_stream': 2})
    o.set_capability('unhandledPromptBehavior', 'dismiss and notify')
    if os.environ.get('AP_CHROME_BINARY'):
        o.binary_location = os.environ['AP_CHROME_BINARY']
    o.add_argument('--headless=new')
    o.add_argument('--no-sandbox')
    o.add_argument('--disable-dev-shm-usage')
    o.add_argument('--hide-scrollbars')
    o.add_argument('--mute-audio')
    o.add_argument('--disable-features=Translate,OptimizationHints,MediaRouter')
    o.add_argument('--force-color-profile=srgb')
    o.add_argument('--font-render-hinting=none')
    o.add_argument('--lang=en-US')
    vp = MOBILE_VP if mobile else DESKTOP_VP
    o.add_argument('--window-size=%d,%d' % (vp[0], vp[1] + 120))
    o.add_argument('--user-agent=' + (MOBILE_UA if mobile else DESKTOP_UA))
    o.set_capability('goog:loggingPrefs', {'performance': 'ALL', 'browser': 'ALL'})
    o.page_load_strategy = 'eager'
    d = webdriver.Chrome(options=o)
    d.set_page_load_timeout(LOAD_TIMEOUT)
    d.set_script_timeout(SCRIPT_TIMEOUT)
    tab_setup(d, mobile)
    return d


LOAD_TIMEOUT = 30
SCRIPT_TIMEOUT = 20


def tab_setup(d, mobile=False):
    """Per-tab DevTools setup — re-applied to a fresh tab after a recovery."""
    cdp = d.execute_cdp_cmd
    cdp('Network.enable', {})
    cdp('Network.setCacheDisabled', {'cacheDisabled': True})
    cdp('Page.addScriptToEvaluateOnNewDocument', {'source': OBSERVER_JS})
    cdp('Page.addScriptToEvaluateOnNewDocument', {'source': STATES_JS})
    try:
        cdp('Network.setBlockedURLs', {'urls': BLOCK_LIST})
    except Exception:
        pass
    # A design harness must see the site as a sighted visitor with default
    # settings does: light scheme unless the site itself decides otherwise, and
    # motion NOT reduced (reduced motion is measured separately, on purpose).
    try:
        cdp('Emulation.setEmulatedMedia', {'features': [{'name': 'prefers-reduced-motion', 'value': 'no-preference'}]})
    except Exception:
        pass
    vp = MOBILE_VP if mobile else DESKTOP_VP
    cdp('Emulation.setDeviceMetricsOverride', {'width': vp[0], 'height': vp[1],
                                               'deviceScaleFactor': 2 if mobile else 1, 'mobile': mobile})
    if mobile:
        cdp('Emulation.setUserAgentOverride', {'userAgent': MOBILE_UA, 'platform': 'Android'})
        cdp('Emulation.setTouchEmulationEnabled', {'enabled': True, 'maxTouchPoints': 5})


def open_browser(mobile=False, name=''):
    b = Browser(lambda: make_driver(mobile), lambda d: tab_setup(d, mobile),
                script_timeout=SCRIPT_TIMEOUT, load_timeout=LOAD_TIMEOUT, name=name,
                lag_limit=6, cmd_timeout=15)
    # Browser.start() applies its own (private-address) block list, which
    # REPLACES the one tab_setup set — so the tracker and chat noise was never
    # actually blocked. Hand the browser the whole list, so every restart and
    # recovery re-applies all of it.
    b.blocked = list(BLOCK_LIST)
    b.cdp('Network.setBlockedURLs', {'urls': b.blocked})
    return b


# ------------------------------------------------------------ measurement ---
def collect(b):
    """Run the in-page collector. Returns {} rather than raising: one page that
    refuses to be measured must not lose the other nine."""
    # `return` must be followed on the SAME LINE by an opening parenthesis.
    # collect.js begins with a block comment; a line break between `return` and
    # the expression triggers automatic semicolon insertion and the collector
    # silently returns undefined. This cost an hour the first time.
    data = b.js('return (%s);' % COLLECT_JS.strip().rstrip(';'), default=None)
    if isinstance(data, dict):
        return data
    return {'error': 'collector returned nothing'}


def capture_states(b, limit=14):
    """The states a visitor actually sees.

    Read the resting style, hover with a REAL pointer move, read again, then
    focus from the keyboard and read again. Only the properties that changed are
    kept — that difference IS the site's hover and focus design, and it is the
    part no static analysis of the CSS can get right (specificity, :is(), media
    queries, JS-driven classes and pseudo-elements all conspire against it).
    """
    total = b.js("return document.querySelectorAll('[data-ap-ctrl]').length", default=0) or 0
    out = []
    # Put Chrome into KEYBOARD modality first. :focus-visible — which is where
    # every modern focus ring lives — does not match a programmatic .focus()
    # unless the browser thinks the person is using a keyboard. Without this
    # single Tab press, every focus state measures as "no change" and the audit
    # reports focus rings that are in fact there.
    try:
        ActionChains(b.d).send_keys(Keys.TAB).perform()
        time.sleep(0.12)
        b.js('document.activeElement && document.activeElement.blur && document.activeElement.blur()')
    except Exception as e:
        b.note('keyboard-modality-failed', why=str(e)[:120])
    for i in range(min(total, limit)):
        try:
            els = b.elements('return document.querySelectorAll(\'[data-ap-ctrl="%d"]\')' % i)
            if not els:
                continue
            el = els[0]
            b.js('arguments[0].scrollIntoView({block:"center",behavior:"instant"})', el)
            time.sleep(0.12)
            rest = b.js('return window.__apStyle(%d)' % i, default=None)
            if not rest:
                continue
            pseudo_rest = b.js('return window.__apPseudo(%d)' % i, default=None)
            hover = focus = None
            try:
                ActionChains(b.d).move_to_element(el).pause(0.45).perform()
                hover = b.js('return window.__apStyle(%d)' % i, default=None)
            except Exception as e:
                b.note('hover-failed', control=i, why=str(e)[:120])
            pseudo_hover = b.js('return window.__apPseudo(%d)' % i, default=None)
            # Move the pointer OFF the control before focusing, or hover and
            # focus mix — a hover shadow would then be read as a focus ring.
            # (move_by_offset(0, 0) moved nothing: the pointer stayed put.)
            try:
                unhovered = pointer_away(b, el)
                if not unhovered:
                    b.note('focus-skipped', control=i, why='the pointer could not be moved off this control')
                else:
                    b.js('arguments[0].blur && arguments[0].blur()', el)
                    b.js('arguments[0].focus && arguments[0].focus({preventScroll:true})', el)
                    time.sleep(0.3)
                    focus = b.js('return window.__apStyle(%d)' % i, default=None)
                    b.js('arguments[0].blur && arguments[0].blur()', el)
            except Exception as e:
                b.note('focus-failed', control=i, why=str(e)[:120])
            out.append({'i': i, 'rest': rest, 'hover': diff(rest, hover), 'focus': diff(rest, focus),
                        'pseudo': pseudo_rest, 'pseudoHover': diff(pseudo_rest or {}, pseudo_hover or {}),
                        'hoverRaw': bool(hover), 'focusRaw': bool(focus)})
        except Exception as e:
            b.note('state-capture-failed', control=i, why=str(e)[:150])
    return {'captured': len(out), 'controls': total, 'states': out}


def pointer_away(b, el):
    """Move the real pointer to a corner of the viewport the control does not
    cover, and confirm the control is no longer hovered. Returns False when no
    such point exists (a control that fills the viewport)."""
    box = b.js('const r=arguments[0].getBoundingClientRect();'
               'return {l:r.left,t:r.top,r:r.right,b:r.bottom,w:innerWidth,h:innerHeight}', el, default=None)
    if not box:
        return False
    w, h = int(box['w']), int(box['h'])
    for x, y in ((2, 2), (w - 3, 2), (2, h - 3), (w - 3, h - 3)):
        if box['l'] <= x <= box['r'] and box['t'] <= y <= box['b']:
            continue
        b.cdp('Input.dispatchMouseEvent', {'type': 'mouseMoved', 'x': x, 'y': y})
        time.sleep(0.25)
        if not b.js('return arguments[0].matches(":hover")', el, default=False):
            return True
    return False


def diff(a, b_):
    """What changed between two style readings — the design, not the noise."""
    if not isinstance(a, dict) or not isinstance(b_, dict):
        return None
    out = {}
    for k, v in b_.items():
        if isinstance(v, dict) or isinstance(a.get(k), dict):
            sub = diff(a.get(k) or {}, v if isinstance(v, dict) else {})
            if sub:
                out[k] = sub
            continue
        if a.get(k) != v:
            out[k] = {'from': a.get(k), 'to': v}
    return out or None


def scroll_timeline(b, steps=12, settle=0.42):
    """A dozen frames of the page's scroll timeline.

    A section transition is not something you can read out of a stylesheet: it
    is the difference between what a section looks like when it is below the
    fold and what it looks like when it has arrived. So the harness scrolls the
    way a visitor does, waits for the animation to actually run, and samples.
    """
    frames = []
    doc_h = b.js('return document.documentElement.scrollHeight', default=0) or 0
    vh = b.js('return window.innerHeight', default=800) or 800
    reach = max(0, doc_h - vh)
    b.js('window.scrollTo({top:0,behavior:"instant"})')
    time.sleep(0.3)
    first = b.js('return window.__apSample ? window.__apSample() : null', default=None)
    if first:
        frames.append(first)
    if reach > 40:
        for s in range(1, steps + 1):
            y = int(reach * (s / float(steps)))
            b.js('window.scrollTo({top:arguments[0],behavior:"instant"})', y)
            time.sleep(settle)
            b.raf()
            f = b.js('return window.__apSample ? window.__apSample() : null', default=None)
            if f:
                frames.append(f)
    b.js('window.scrollTo({top:0,behavior:"instant"})')
    time.sleep(0.25)
    return {'frames': frames, 'docHeight': doc_h, 'steps': len(frames)}


def analyse_timeline(tl):
    """Turn the frames into per-section transition facts, in code.

    For every section: did its opacity, transform, clip-path or filter change as
    it came through the viewport, over how much scroll progress, and did its
    first child animate separately (the classic staggered reveal)? Computed
    here — not by a model — so the agents are arguing about measurements.
    """
    frames = (tl or {}).get('frames') or []
    by_sec = {}
    for f in frames:
        for s in f.get('sections') or []:
            by_sec.setdefault(s['id'], []).append(s)
    out = []
    for sid, obs in sorted(by_sec.items()):
        if len(obs) < 2:
            continue
        ops = [o.get('opacity') for o in obs if o.get('opacity') is not None]
        trs = [o.get('transform') or 'none' for o in obs]
        clips = [o.get('clip') or '' for o in obs]
        filts = [o.get('filter') or '' for o in obs]
        bgs = [o.get('bg') or '' for o in obs]
        kids = [o.get('child') for o in obs if o.get('child')]
        kid_ops = [k.get('opacity') for k in kids if k.get('opacity') is not None]
        kid_trs = [(k.get('transform') or 'none') for k in kids]
        animates = []
        if ops and (max(ops) - min(ops)) > 0.05:
            animates.append('opacity %.2f→%.2f' % (min(ops), max(ops)))
        if len(set(trs)) > 1:
            animates.append('transform (%d distinct values)' % len(set(trs)))
        if len(set(clips)) > 1:
            animates.append('clip-path')
        if len(set(filts)) > 1:
            animates.append('filter')
        kid_animates = []
        if kid_ops and (max(kid_ops) - min(kid_ops)) > 0.05:
            kid_animates.append('child opacity %.2f→%.2f' % (min(kid_ops), max(kid_ops)))
        if len(set(kid_trs)) > 1:
            kid_animates.append('child transform')
        # Over how much of the section's travel through the viewport did it move?
        prog = [o.get('progress') for o in obs if o.get('progress') is not None]
        out.append({
            'section': sid,
            'animates': animates,
            'childAnimates': kid_animates,
            'static': not animates and not kid_animates,
            'progressRange': [round(min(prog), 2), round(max(prog), 2)] if prog else None,
            'groundChanges': len(set(b for b in bgs if b)) > 1,
            'grounds': sorted(set(b for b in bgs if b))[:4],
            'childTransition': (kids[0].get('transition') if kids else '') or '',
            'samples': len(obs)
        })
    chrome = []
    for f in frames:
        for c in f.get('chrome') or []:
            chrome.append((c.get('sel'), c.get('h'), c.get('bg'), c.get('backdrop'), c.get('shadow'), c.get('transform')))
    header_changes = len(set(chrome)) > 1 if chrome else False
    return {'sections': out,
            'animated': sum(1 for s in out if not s['static']),
            'total': len(out),
            'headerChangesOnScroll': header_changes,
            'headerStates': [dict(zip(('sel', 'h', 'bg', 'backdrop', 'shadow', 'transform'), c)) for c in sorted(set(chrome))[:6]]}


def shoot(b, path, full=False, max_h=6000):
    try:
        if full:
            metrics = b.cdp('Page.getLayoutMetrics', {}, default={}) or {}
            css = metrics.get('cssContentSize') or metrics.get('contentSize') or {}
            w = int(css.get('width') or DESKTOP_VP[0])
            h = min(int(css.get('height') or DESKTOP_VP[1]), max_h)
            shot = b.cdp('Page.captureScreenshot',
                         {'format': 'jpeg', 'quality': 72, 'captureBeyondViewport': True,
                          'clip': {'x': 0, 'y': 0, 'width': w, 'height': h, 'scale': 1}}, default=None)
        else:
            shot = b.cdp('Page.captureScreenshot', {'format': 'jpeg', 'quality': 76}, default=None)
        if not shot or not shot.get('data'):
            return None
        with open(path, 'wb') as fh:
            fh.write(base64.b64decode(shot['data']))
        return os.path.basename(path)
    except Exception:
        return None


def shoot_section(b, sid, path):
    # `sid` is collect.js's numbering (data-ap-col), the same list the crop's
    # heading comes from — not the scroll timeline's data-ap-sec numbering.
    rect = b.js('return window.__apColRect ? window.__apColRect(%d) : null' % sid, default=None)
    if not rect or rect.get('h', 0) < 60 or rect.get('w', 0) < 60:
        return None
    h = min(int(rect['h']), 2400)
    try:
        shot = b.cdp('Page.captureScreenshot',
                     {'format': 'jpeg', 'quality': 74, 'captureBeyondViewport': True,
                      'clip': {'x': max(0, int(rect['x'])), 'y': max(0, int(rect['y'])),
                               'width': min(int(rect['w']), 2000), 'height': h, 'scale': 1}}, default=None)
        if not shot or not shot.get('data'):
            return None
        with open(path, 'wb') as fh:
            fh.write(base64.b64decode(shot['data']))
        return os.path.basename(path)
    except Exception:
        return None


def discover_links(b, base, want):
    """Pick the pages worth measuring: one of each TEMPLATE, not ten of one.

    A design system repeats; what varies is the template. So the harness takes
    the home page plus the most distinct-looking internal destinations, scored
    by path shape, and caps how many come from the same first path segment.
    """
    links = b.js("""
      return Array.prototype.slice.call(document.querySelectorAll('a[href]'), 0, 600).map(function(a){
        var r = a.getBoundingClientRect();
        return { href: a.href, text: (a.innerText||'').replace(/\\s+/g,' ').trim().slice(0,60),
                 nav: !!(a.closest('nav,header')), footer: !!(a.closest('footer')), y: Math.round(r.top) };
      });
    """, default=[]) or []
    seen, scored = set(), []
    for L in links:
        u = norm_url(L.get('href') or '')
        if not u or not same_site(u, base):
            continue
        if re.search(r'\.(pdf|jpe?g|png|zip|docx?|xlsx?|mp4|webm|svg)(\?|$)', u, re.I):
            continue
        if u in seen:
            continue
        seen.add(u)
        p = urlparse(u).path.strip('/')
        seg = p.split('/')[0] if p else ''
        depth = len([x for x in p.split('/') if x])
        s = 0.0
        if L.get('nav'):
            s += 3
        if depth == 1:
            s += 2
        elif depth == 2:
            s += 1
        if re.search(r'(about|service|product|work|case|contact|solution|blog|pricing|team|portfolio)', p, re.I):
            s += 2
        if L.get('footer'):
            s -= 1
        scored.append({'url': u, 'score': s, 'seg': seg, 'text': L.get('text') or ''})
    scored.sort(key=lambda x: -x['score'])
    picked, per_seg = [], {}
    for c in scored:
        if per_seg.get(c['seg'], 0) >= 2:
            continue
        per_seg[c['seg']] = per_seg.get(c['seg'], 0) + 1
        picked.append(c)
        if len(picked) >= want:
            break
    return picked


def measure_page(b, url, out_dir, label, idx, opts, mobile=False):
    t0 = time.time()
    rec = {'url': url, 'viewport': 'mobile' if mobile else 'desktop', 'i': idx}
    # goto() returns {'timedOut': …} and RAISES on a frozen or lost browser.
    # A page that cannot be measured is one page's error, never the run's.
    # Loading a page has three distinct failure modes and they must not be
    # confused with one another:
    #   the site is broken     — a real finding, recorded
    #   the page froze Chrome  — recover the tab and carry on
    #   WE are offline         — not a finding at all. Wait for the network and
    #                            load the page again; "this page did not load"
    #                            about someone else's site is the worst thing
    #                            this application could get wrong.
    attempts, waited = 0, 0.0
    while True:
        attempts += 1
        try:
            sim = netwait.simulated_failure('loading %s' % url)
            if sim:
                raise sim
            info = b.goto(url)
            rec['timedOut'] = bool((info or {}).get('timedOut'))
            # Chrome shows its own network failures as an error PAGE rather than
            # raising, so the loaded document is inspected too.
            page_err = b.js(
                "var t=(document.title||'')+' '+(document.body?document.body.innerText.slice(0,400):'');"
                "return /ERR_[A-Z_]+/.test(t)?(t.match(/ERR_[A-Z_]+/)||[''])[0]:'';", default='') or ''
            if page_err and netwait.is_net_error(page_err) and not netwait.online(force=True):
                raise ConnectionError(page_err)
            break

        except Hung as e:
            b.note('page-hung', url=url, why=str(e)[:150])
            try:
                b.recover(url, why='page stopped responding while loading')
            except Exception:
                rec['error'] = 'page stopped responding and could not be recovered: %s' % str(e)[:150]
                return rec
            rec['recovered'] = True
            break

        except Dead:
            raise

        except Exception as e:
            if attempts <= 6 and netwait.is_net_error(e) and not netwait.online(force=True):
                emit(type='offline', url=url, why=str(e)[:140])
                waited += netwait.wait_for_network(on_log=lambda m: emit(type='log', text=m),
                                                   where='loading %s' % url)
                rec['networkWaitSeconds'] = round(waited)
                continue
            rec['error'] = 'did not load: %s' % str(e).split(chr(10))[0][:180]
            return rec

    try:
        rec['finalUrl'] = b.d.current_url
    except Exception:
        pass
    b.js(POPUPS_JS)
    pop = b.js('return window.__wtPopups ? window.__wtPopups("load","close") : null', default=None)
    if pop:
        rec['popups'] = pop
    b.settle(max_wait=7.0)
    # Tag controls and sections BEFORE anything reads them back: the scroll
    # timeline samples [data-ap-sec], and it runs before the state capture.
    rec['tagged'] = b.js('return window.__apTag ? window.__apTag() : null', default=None)
    # The scroll pass runs BEFORE the collector, and this order matters more
    # than it looks: most modern sites reveal their content on scroll, starting
    # it at opacity 0. Collecting first measures only what is above the fold and
    # silently reports a site as having three paragraphs and two type styles.
    # Scrolling the whole page first triggers those reveals, and the collector
    # then sees the page as a visitor who has read it does.
    if not mobile:
        rec['timeline'] = analyse_timeline(scroll_timeline(b, steps=opts['scroll_steps'], settle=opts['scroll_settle']))
    else:
        scroll_timeline(b, steps=4, settle=0.25)
    rec['collect'] = collect(b)
    if not mobile:
        if opts['states']:
            rec['states'] = capture_states(b, limit=opts['state_limit'])
        if opts['shots']:
            base = '%s-%02d' % (label, idx)
            rec['shots'] = {}
            s = shoot(b, os.path.join(out_dir, base + '-top.jpg'))
            if s:
                rec['shots']['top'] = s
            f = shoot(b, os.path.join(out_dir, base + '-full.jpg'), full=True)
            if f:
                rec['shots']['full'] = f
            secs = ((rec.get('collect') or {}).get('sections') or {}).get('sections') or []
            crops = []
            for s2 in secs[:opts['section_shots']]:
                nm = shoot_section(b, s2.get('i', 0), os.path.join(out_dir, '%s-s%02d.jpg' % (base, s2.get('i', 0))))
                if nm:
                    crops.append({'section': s2.get('i'), 'file': nm, 'heading': s2.get('heading', '')})
            if crops:
                rec['shots']['sections'] = crops
    else:
        if opts['shots']:
            s = shoot(b, os.path.join(out_dir, '%s-%02d-mobile.jpg' % (label, idx)))
            if s:
                rec['shots'] = {'top': s}
            f = shoot(b, os.path.join(out_dir, '%s-%02d-mobile-full.jpg' % (label, idx)), full=True, max_h=4000)
            if f:
                rec['shots']['full'] = f
    # What the site does for someone who asked for less motion.
    if not mobile and opts['reduced_motion'] and idx == 0:
        try:
            b.cdp('Emulation.setEmulatedMedia', {'features': [{'name': 'prefers-reduced-motion', 'value': 'reduce'}]})
            b.d.refresh()
            b.settle(max_wait=5.0)
            b.js('return window.__apTag ? window.__apTag() : null')
            rm = analyse_timeline(scroll_timeline(b, steps=5, settle=0.3))
            rec['reducedMotion'] = {'animatedSections': rm.get('animated'), 'totalSections': rm.get('total')}
            b.cdp('Emulation.setEmulatedMedia', {'features': [{'name': 'prefers-reduced-motion', 'value': 'no-preference'}]})
        except Exception as e:
            b.note('reduced-motion-failed', why=str(e)[:120])
    rec['ms'] = int((time.time() - t0) * 1000)
    rec['events'] = b.take_events()
    return rec


def run(args):
    out_dir = args.dir
    os.makedirs(out_dir, exist_ok=True)
    opts = {
        'scroll_steps': 5 if args.mode == 'light' else args.scroll_steps,
        'scroll_settle': 0.3 if args.mode == 'light' else 0.45,
        'states': args.mode != 'light',
        'state_limit': args.state_limit,
        'shots': True,
        'section_shots': 0 if args.mode == 'light' else args.section_shots,
        'reduced_motion': args.mode != 'light'
    }
    started = time.time()
    result = {'url': args.url, 'label': args.label, 'mode': args.mode, 'pages': [], 'mobile': [],
              'startedAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())}
    partial = args.out + '.partial'

    def checkpoint():
        try:
            write_json_atomic(partial, result)
        except Exception:
            pass

    emit(type='start', url=args.url, label=args.label, mode=args.mode)
    b = open_browser(mobile=False, name=args.label)   # Browser.__init__ starts it
    try:
        first = measure_page(b, args.url, out_dir, args.label, 0, opts)
        result['pages'].append(first)
        checkpoint()
        emit(type='page', url=args.url, i=0, ms=first.get('ms'), error=first.get('error'))
        targets = []
        if args.pages > 1 and not first.get('error'):
            seeds = []
            if args.seeds and os.path.exists(args.seeds):
                try:
                    seeds = [norm_url(u) for u in json.load(open(args.seeds)) if norm_url(u)]
                except Exception:
                    seeds = []
            found = [c['url'] for c in discover_links(b, args.url, args.pages * 2)]
            home = norm_url(args.url)
            for u in seeds + found:
                if u and u != home and u not in targets:
                    targets.append(u)
            targets = targets[:args.pages - 1]
        for i, u in enumerate(targets, start=1):
            if time.time() - started > args.deadline:
                result['timedOut'] = True
                break
            try:
                rec = measure_page(b, u, out_dir, args.label, i, opts)
            except Dead as e:
                b.restart('browser was lost measuring %s' % u)
                rec = {'url': u, 'i': i, 'error': 'browser was lost: %s' % str(e)[:150]}
            except Exception as e:
                rec = {'url': u, 'i': i, 'error': str(e).split(chr(10))[0][:200]}
            result['pages'].append(rec)
            checkpoint()
            emit(type='page', url=u, i=i, ms=rec.get('ms'), error=rec.get('error'))
        result['events'] = b.take_events()
    except Exception as e:
        result['error'] = str(e)[:400]
        emit(type='error', error=str(e)[:300])
    finally:
        try:
            b.quit()
        except Exception:
            pass

    # The phone is a different design, not the same design narrower: the type
    # scale, the measure, the button targets and the CTA placement all change.
    if args.mobile_pages > 0 and result['pages']:
        emit(type='phase', phase='mobile')
        mb = open_browser(mobile=True, name=args.label + '-mobile')
        try:
            urls = [p.get('finalUrl') or p['url'] for p in result['pages'] if not p.get('error')][:args.mobile_pages]
            for i, u in enumerate(urls):
                if time.time() - started > args.deadline + 180:
                    break
                try:
                    rec = measure_page(mb, u, out_dir, args.label, i, opts, mobile=True)
                except Dead:
                    mb.restart('browser lost on the phone pass')
                    continue
                except Exception as e:
                    rec = {'url': u, 'i': i, 'viewport': 'mobile', 'error': str(e).split(chr(10))[0][:200]}
                result['mobile'].append(rec)
                checkpoint()
                emit(type='page', url=u, i=i, viewport='mobile', ms=rec.get('ms'), error=rec.get('error'))
        except Exception as e:
            result['mobileError'] = str(e)[:300]
        finally:
            try:
                mb.quit()
            except Exception:
                pass

    result['ms'] = int((time.time() - started) * 1000)
    write_json_atomic(args.out, result)
    try:
        os.unlink(partial)
    except Exception:
        pass
    emit(type='done', pages=len(result['pages']), mobile=len(result['mobile']), ms=result['ms'])
    return 0


def main():
    ap = argparse.ArgumentParser(description='Aesthetic+ design harness')
    ap.add_argument('--url', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--dir', required=True)
    ap.add_argument('--label', default='brand')
    ap.add_argument('--seeds', default='')
    ap.add_argument('--pages', type=int, default=6)
    ap.add_argument('--mobile-pages', type=int, default=2)
    ap.add_argument('--mode', choices=['full', 'light'], default='full')
    ap.add_argument('--scroll-steps', type=int, default=12)
    ap.add_argument('--state-limit', type=int, default=14)
    ap.add_argument('--section-shots', type=int, default=6)
    ap.add_argument('--deadline', type=int, default=900)
    args = ap.parse_args()
    reap_orphans()
    return run(args)


if __name__ == '__main__':
    sys.exit(main())
