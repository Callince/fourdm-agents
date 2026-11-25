"""WebTester+ — testing a website the way a person uses it.

A script that sets field values and calls element.click() in JavaScript
proves the DOM works; it does not prove a visitor can use the page. A real
person tabs through links, hovers a menu to open it, clicks the button under
the mouse (not the one hidden behind a chat bubble), types into fields key by
key, picks from a dropdown, and presses Back. Those real input events are what
expose covered buttons, dead calls-to-action, focus that disappears, menus that
only open on hover, React fields that ignore scripted values, and forms that
never react.

Everything here drives the page through Selenium's own input APIs:

  WebElement.click()         the W3C Element Click — scrolls into view, fires
                             real mouse events at the centre, and raises
                             ElementClickInterceptedException naming whatever
                             covers the element
  WebElement.send_keys/clear real key events, character by character
  ActionChains               hover (move_to_element), wheel scrolling
                             (scroll_to_element / scroll_by_amount), keyboard
                             (send_keys(Keys.TAB / ENTER / ESCAPE))
  Select                     native dropdowns
  switch_to                  active_element (keyboard focus), frame /
                             default_content (iframes), window (new tabs),
                             alert (via the session's alert handling)
  WebDriverWait + expected_conditions
                             element_to_be_clickable, url_changes,
                             number_of_windows_to_be, frame_to_be_available_
                             and_switch_to_it, staleness_of — waits end the
                             moment the condition holds
  WebElement.shadow_root     elements inside web components
  locate_with (relative locators)
                             the visible text beside a field that has no label
  WebElement.screenshot      a picture of the exact element behind a finding
  get_cookies / CDP Network.getAllCookies
                             what the site stores before and after consent
  back()                     history works after a navigation

Read-only by design: only links (GET) and controls that open, close or toggle
things are clicked. Anything that submits, buys, subscribes, signs in or
changes an account is never pressed (form submissions go through the
sandboxed form tester, where every outbound request is blocked).
"""
import os
import re
import time
from urllib.parse import urlparse

from selenium.common.exceptions import (ElementClickInterceptedException, ElementNotInteractableException,
                                        JavascriptException, MoveTargetOutOfBoundsException,
                                        NoSuchFrameException, NoSuchShadowRootException, StaleElementReferenceException,
                                        TimeoutException, WebDriverException)
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.common.actions.action_builder import ActionBuilder
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.support import expected_conditions as EC
from selenium.webdriver.support.relative_locator import locate_with
from selenium.webdriver.support.ui import Select, WebDriverWait

from robust import Hung, Dead, safe

# Never pressed: submits, purchases, subscriptions, sign-in/out, account changes.
DANGER_TEXT = re.compile(r'subscribe|sign ?up|register|submit|send|buy|order|checkout|pay\b|add to (cart|bag|basket|wishlist)|book now|'
                         r'download|log ?in|log ?out|sign ?in|sign ?out|delete|remove|unsubscribe|claim|apply now|request a call|call me|'
                         r'whatsapp|place order|confirm|enquire now', re.I)
DANGER_HREF = re.compile(r'logout|log-out|signout|sign-out|/wp-login|/wp-admin|delete|remove|unsubscribe|add-to-cart|add_to_cart|'
                         r'/cart/add|/cart\b|/checkout|/account|/my-account|/login|/register|/signup|action=|\?add|mailto:|tel:|'
                         r'javascript:|whatsapp|wa\.me', re.I)
TRACKING_COOKIE = re.compile(r'^(_ga|_gid|_gat|_gcl_|_fbp|_fbc|fr$|_hj|_clck|_clsk|MUID|IDE$|test_cookie|_uetsid|_uetvid|'
                             r'_tt_|_ttp|_pin_|li_|bcookie|lidc|_scid|_rdt|AMCV|s_cc|s_sq|mp_|ajs_|_mkto|hubspotutk|__hs|_vwo|'
                             r'_dc_gtm|__utm|_sp_|_cs_|_parsely|NID$|1P_JAR|__Secure-3P)', re.I)
MAC = os.uname().sysname == 'Darwin'


# ---------------------------------------------------------------- helpers --
def _clip(s, n=90):
    return re.sub(r'\s+', ' ', str(s or '')).strip()[:n]


def describe(el):
    try:
        tag = el.tag_name
        txt = _clip(el.text or el.get_attribute('aria-label') or el.get_attribute('value') or el.get_attribute('title'), 60)
        return f'<{tag}> "{txt}"' if txt else f'<{tag}>'
    except Exception:
        return '<element>'


def shoot(B, el, out_dir, name, found):
    """A screenshot of exactly the element a finding is about."""
    if not out_dir:
        return None
    try:
        path = os.path.join(out_dir, re.sub(r'[^a-z0-9-]', '', name.lower())[:60] + '.png')
        el.screenshot(path)
        found.append({'file': os.path.basename(path), 'caption': name})
        return os.path.basename(path)
    except Exception:
        return None


def park_pointer(B):
    """Move the mouse to the viewport's top-left corner so no hover menu is left open. After Back the browser
    restores the page with the pointer still over the item just clicked, and its dropdown can then cover the next
    link — a visitor's mouse would have moved away. Best effort: a failure here must not stop the journey."""
    try:
        ab = ActionBuilder(B.d)
        ab.pointer_action.move_to_location(0, 0)
        ab.perform()
        B.raf()
    except Exception:
        pass


def real_click(B, el, timeout=3, _retry=True):
    """Click the way a mouse does. Returns {'ok', 'how', 'coveredBy', 'why'}."""
    d = B.d
    try:
        try:
            ActionChains(d).scroll_to_element(el).perform()          # wheel-scroll it into view
        except (MoveTargetOutOfBoundsException, WebDriverException):
            d.execute_script('arguments[0].scrollIntoView({block: "center", inline: "nearest"})', el)
        B.raf()
        WebDriverWait(d, timeout, poll_frequency=0.1).until(EC.element_to_be_clickable(el))
    except TimeoutException:
        return {'ok': False, 'why': 'not clickable — hidden, disabled or zero-size', 'hidden': True}
    except StaleElementReferenceException:
        return {'ok': False, 'why': 'element disappeared'}
    try:
        el.click()                                                    # W3C Element Click: real mouse events + hit test
        return {'ok': True, 'how': 'mouse'}
    except ElementClickInterceptedException as e:
        m = re.search(r'Other element would receive the click: (<[^>]{0,220}>)', str(e))
        cover = (m.group(1) if m else '')[:220]
        if _retry and re.search(r'dialog|modal|popup|pop-up|overlay|newsletter|cookie|consent|lightbox|interstitial', cover, re.I):
            # A pop-up opened over it: close it as a visitor would, then try again.
            B.popups('interrupted a click')
            r = real_click(B, el, timeout, _retry=False)
            r['interruptedBy'] = cover
            return r
        # Something overlaps it. A mouse click at that spot lands on the overlap —
        # which may pass it on (a label over its button) or swallow it. Click
        # there anyway; the caller judges by what happens.
        try:
            ActionChains(B.d).move_to_element(el).click().perform()
            return {'ok': True, 'how': 'mouse at its position (an element overlaps it)', 'covered': True, 'coveredBy': cover}
        except Exception:
            return {'ok': False, 'why': 'covered by another element', 'coveredBy': cover}
    except ElementNotInteractableException:
        return {'ok': False, 'why': 'not interactable (off-screen or covered by a transparent layer)'}
    except StaleElementReferenceException:
        return {'ok': False, 'why': 'element disappeared'}


def cdp_cookies(B):
    try:
        return (B.d.execute_cdp_cmd('Network.getAllCookies', {}) or {}).get('cookies') or []
    except Exception:
        try:
            return [dict(c, domain=c.get('domain', '')) for c in B.d.get_cookies()]
        except Exception:
            return []


def cookie_summary(cookies, site_host):
    base = site_host.replace('www.', '')
    first = [c for c in cookies if base in (c.get('domain') or '')]
    third = [c for c in cookies if base not in (c.get('domain') or '')]
    trackers = sorted({c['name'] for c in cookies if TRACKING_COOKIE.search(c.get('name') or '')})
    return {'total': len(cookies), 'firstParty': len(first), 'thirdParty': len(third),
            'thirdPartyDomains': sorted({(c.get('domain') or '').lstrip('.') for c in third})[:20],
            'trackers': trackers[:30],
            'insecure': sorted({c['name'] for c in cookies if not c.get('secure')})[:15],
            'noSameSite': sorted({c['name'] for c in cookies if not c.get('sameSite')})[:15]}


# -------------------------------------------------------------- form values --
def valid_value(m, email):
    k = ' '.join([m.get('name', ''), m.get('id', ''), m.get('autocomplete', ''), m.get('placeholder', ''), m.get('label', '')]).lower()
    t = m.get('type', '')
    if t == 'email' or re.search(r'e-?mail', k):
        return email
    if t == 'tel' or re.search(r'phone|mobile|\btel\b|contact.?no|whatsapp', k):
        return '9876543210'
    if t == 'url' or re.search(r'website|\burl\b', k):
        return 'https://example.com'
    if t == 'number':
        return '1'
    if t == 'date':
        return time.strftime('%Y-%m-%d')
    if re.search(r'first', k):
        return 'WebTester'
    if re.search(r'last|surname', k):
        return 'QA'
    if re.search(r'name', k):
        return 'WebTester QA'
    if re.search(r'company|organi[sz]ation|business', k):
        return 'WebTester QA Test'
    if re.search(r'city', k):
        return 'Chennai'
    if re.search(r'zip|postal|pin', k):
        return '600001'
    if re.search(r'subject', k):
        return 'Automated QA test'
    if m.get('tag') == 'textarea' or re.search(r'message|comment|enquiry|inquiry|query|requirement', k):
        return 'This is an automated QA test by WebTester+. Please ignore this message.'
    if t == 'search':
        return 'test'
    return 'WebTester QA'


def invalid_value(m):
    t, k = m.get('type', ''), (m.get('name', '') + ' ' + m.get('id', '')).lower()
    if t == 'email' or re.search(r'e-?mail', k):
        return 'not-an-email'
    if t == 'tel' or re.search(r'phone|mobile', k):
        return 'abc'
    if t == 'url':
        return 'not a url'
    if t == 'number':
        return 'x'
    return None


def fill_form(B, index, scen, email):
    """Fill form #index as a person would for this scenario. Returns the log
    of what was done per field, or None when the form cannot be reached this
    way (the caller falls back to the scripted tester)."""
    d = B.d
    t = B.elements('return window.__wtFormsTargets ? window.__wtFormsTargets(arguments[0]) : null', index)
    if not t or not t.get('fields'):
        return None
    log, typed_last = [], None
    for el, m in zip(t['fields'], t['meta']):
        name = m.get('name') or m.get('id') or m.get('type') or m.get('tag')
        entry = {'field': name, 'type': m.get('type') or m.get('tag')}
        try:
            kind = m.get('type')
            if m.get('tag') == 'select':
                if scen == 'valid' and m.get('options', 0) > 1 and m.get('selectedIndex', 0) <= 0:
                    r = real_click(B, el)
                    Select(el).select_by_index(1)
                    entry['did'] = 'picked option 2' + ('' if r['ok'] else ' (dropdown ' + r['why'] + ')')
                else:
                    entry['did'] = 'left as is'
            elif kind in ('checkbox', 'radio'):
                if scen == 'valid' and not m.get('checked') and (m.get('required') or m.get('firstOfGroup')):
                    if m.get('viaLabel'):
                        lab = B.elements('return arguments[0].labels && arguments[0].labels[0]', el)
                        r = real_click(B, lab) if lab is not None else {'ok': False, 'why': 'no label'}
                        entry['did'] = 'ticked by clicking its label' if r['ok'] else 'could not tick: ' + r.get('why', '')
                        if not r['ok']:
                            d.execute_script('arguments[0].click()', el)
                            entry['scripted'] = True
                        continue
                    r = real_click(B, el)
                    if not r['ok']:
                        # Custom-styled boxes hide the input; a person clicks its label.
                        lab = B.elements('return arguments[0].labels && arguments[0].labels[0]', el)
                        r = real_click(B, lab) if lab else r
                        entry['did'] = 'ticked via its label' if r['ok'] else 'could not tick: ' + r.get('why', '')
                        if not r['ok']:
                            d.execute_script('arguments[0].click()', el)
                            entry['scripted'] = True
                    else:
                        entry['did'] = 'ticked'
                else:
                    entry['did'] = 'left as is'
            else:
                value = valid_value(m, email) if scen == 'valid' else invalid_value(m) if scen == 'invalid' else None
                if scen == 'empty' and not m.get('required'):
                    entry['did'] = 'skipped'
                    continue
                if scen == 'invalid' and value is None:
                    entry['did'] = 'skipped'
                    continue
                r = real_click(B, el)
                if not r['ok']:
                    entry['blocked'] = r
                    if r.get('coveredBy'):
                        entry['did'] = 'COULD NOT CLICK — covered by ' + r['coveredBy'][:120]
                    else:
                        entry['did'] = 'could not click: ' + r.get('why', '')
                if value:
                    try:
                        el.clear()
                    except Exception:
                        pass
                    el.send_keys(value)                                   # real keystrokes
                    entry['did'] = entry.get('did') or 'typed'
                else:
                    entry['did'] = entry.get('did') or 'focused and left empty'
                typed_last = el
                el.send_keys(Keys.TAB)                                    # move on like a person (fires blur validation)
        except (Hung, Dead):
            raise
        except (ElementNotInteractableException, StaleElementReferenceException, JavascriptException, WebDriverException) as e:
            entry['did'] = 'not reachable by keyboard/mouse: ' + _clip(str(e).split('\n')[0], 120)
            entry['scripted'] = True
        finally:
            log.append(entry)
    return {'fields': log, 'targets': t, 'lastTyped': typed_last}


def submit_form(B, index, t, typed_last):
    """Press the form's visible submit (or Next) control with the mouse; if it
    is covered, press Enter in the last field — what a person would do."""
    btn = t.get('submit') or t.get('next') or t.get('anySubmit')
    if btn is not None:
        r = real_click(B, btn)
        if r['ok']:
            out = {'clicked': True, 'how': 'mouse click on ' + describe(btn), 'hadButton': True}
            if r.get('covered'):
                out['buttonProblem'] = {'overlap': r.get('coveredBy')}
            return out
        res = {'hadButton': True, 'buttonProblem': r}
        if typed_last is not None:
            try:
                typed_last.send_keys(Keys.ENTER)
                return dict(res, clicked=True, how='Enter key (the button could not be clicked: ' + r.get('why', '') + ')')
            except Exception:
                pass
        B.d.execute_script('const f = document.forms[arguments[0]]; if (f && f.requestSubmit) f.requestSubmit();', index)
        return dict(res, clicked=True, how='scripted submit (no way for a person to press it)')
    if typed_last is not None:
        try:
            typed_last.send_keys(Keys.ENTER)
            return {'clicked': True, 'how': 'Enter key (no submit button)', 'hadButton': False}
        except Exception:
            pass
    return {'clicked': False, 'hadButton': False}


def wait_reaction(B, index, before, url0, handles0, limit):
    """Wait — no longer than needed — for the form to react: a send, a submit
    event, validation, new text, a navigation or a new window."""
    d = B.d
    t0 = time.time()

    def reacted(_):
        try:
            if d.current_url != url0 or len(d.window_handles) > handles0:
                return True
        except WebDriverException:
            return True
        return bool(B.js('return window.__wtFormsReacted ? window.__wtFormsReacted(arguments[0], arguments[1]) : true', index, before))
    try:
        WebDriverWait(d, limit, poll_frequency=0.1, ignored_exceptions=(JavascriptException, StaleElementReferenceException)).until(reacted)
        ms = int((time.time() - t0) * 1000)
    except TimeoutException:
        ms = None
    B.quiet(max_wait=1.5, quiet=0.3)
    return ms


# ------------------------------------------------------------- journeys --
def keyboard_walk(B, steps=40):
    """Tab through the page like a keyboard user. Records focus order, whether
    focus is visible, focus on hidden elements, a skip link, and traps."""
    d = B.d
    try:
        d.execute_script('window.scrollTo(0, 0); document.activeElement && document.activeElement.blur && document.activeElement.blur();')
        ActionChains(d).move_to_element_with_offset(d.find_element(By.TAG_NAME, 'body'), 0, 0).perform()
    except Exception:
        pass
    order, seen, repeats = [], {}, 0
    FOCUS_JS = """
      const a = document.activeElement; if (!a || a === document.body) return null;
      const pick = s => [s.outlineStyle, s.outlineWidth, s.outlineColor, s.boxShadow, s.borderColor, s.backgroundColor, s.textDecorationLine].join('|');
      const on = pick(getComputedStyle(a));
      const r = a.getBoundingClientRect();
      const inView = r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth && r.width > 0 && r.height > 0;
      let hidden = false;
      for (let n = a; n && n !== document.body; n = n.parentElement) {
        const cs = getComputedStyle(n);
        if (cs.visibility === 'hidden' || Number(cs.opacity) === 0 || cs.display === 'none' || n.getAttribute('aria-hidden') === 'true') { hidden = true; break; }
      }
      if (!inView) { a.scrollIntoView({block: 'center'}); }
      const r2 = a.getBoundingClientRect();
      const offscreen = r2.width === 0 || r2.height === 0 || r2.right < 0 || r2.left > innerWidth;
      a.blur(); const off = pick(getComputedStyle(a)); a.focus({preventScroll: true});
      const tag = a.tagName.toLowerCase();
      const lab = a.labels && a.labels[0] ? a.labels[0].innerText : '';
      return {tag, text: (a.innerText || a.getAttribute('aria-label') || lab || a.getAttribute('placeholder') || a.getAttribute('name') || a.getAttribute('title') || '').trim().replace(/\\s+/g, ' ').slice(0, 60),
              href: a.getAttribute('href') || '', visibleFocus: on !== off, hidden: hidden || offscreen,
              key: tag + '|' + (a.id || '') + '|' + (a.getAttribute('href') || '') + '|' + Math.round(r2.left) + ',' + Math.round(r2.top + scrollY)};"""
    for i in range(steps):
        try:
            ActionChains(d).send_keys(Keys.TAB).perform()
            info = B.js(FOCUS_JS)
        except (Hung, Dead):
            raise
        except Exception:
            break
        if not info:
            continue
        k = info.pop('key')
        seen[k] = seen.get(k, 0) + 1
        if seen[k] > 1:
            repeats += 1
            if repeats >= 4 and len(seen) <= 3:
                return {'steps': i + 1, 'order': order, 'trap': True, 'reached': len(seen)}
        else:
            order.append(info)
    skip = bool(order) and bool(re.search(r'skip|jump to|main content', order[0].get('text', ''), re.I))
    return {'steps': steps, 'reached': len(order), 'order': order[:40], 'trap': False, 'skipLink': skip,
            'noVisibleFocus': [o for o in order if not o['visibleFocus'] and not o['hidden']][:12],
            'focusOnHidden': [o for o in order if o['hidden']][:12]}


def nav_walk(B, start_url, max_links=5, shots_dir=None, found=None):
    """Hover the main navigation (menus that open on hover), then click the
    first internal menu links like a visitor, check each destination loads,
    and press Back."""
    d = B.d
    out = {'hover': [], 'clicks': []}
    if d.current_url.split('#')[0].rstrip('/') != start_url.split('#')[0].rstrip('/'):
        B.goto(start_url)
        B.settle(4, quiet=0.3)
        B.popups('navigation')
    items = B.elements("""
      const nav = document.querySelector('header nav, nav[aria-label*="main" i], [role="navigation"], header, nav');
      if (!nav) return [];
      const vis = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.top < innerHeight && getComputedStyle(e).visibility !== 'hidden'; };
      return Array.from(nav.querySelectorAll('a[href], button')).filter(vis).slice(0, 12);""") or []
    host = urlparse(start_url).netloc.replace('www.', '')
    for el in items[:8]:
        try:
            before = B.js('return Array.from(document.querySelectorAll("a[href]")).filter(a => { const r = a.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(a).visibility !== "hidden"; }).length') or 0
            ActionChains(d).move_to_element(el).perform()                    # hover
            B.raf()
            B.quiet(max_wait=0.8, quiet=0.15)
            after = B.js('return Array.from(document.querySelectorAll("a[href]")).filter(a => { const r = a.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(a).visibility !== "hidden"; }).length') or 0
            if after > before:
                out['hover'].append({'item': describe(el), 'revealed': after - before})
        except (Hung, Dead):
            raise
        except Exception:
            continue
    try:
        ActionChains(d).move_by_offset(1, 1).perform()
    except Exception:
        pass
    links = []
    for el in items:
        try:
            href = el.get_attribute('href') or ''
            txt = _clip(el.text, 60)
            if el.tag_name != 'a' or not href.startswith('http') or urlparse(href).netloc.replace('www.', '') != host:
                continue
            if DANGER_HREF.search(href) or DANGER_TEXT.search(txt) or href.split('#')[0].rstrip('/') == start_url.split('#')[0].rstrip('/'):
                continue
            if href not in [l[0] for l in links]:
                links.append((href, txt))
        except Exception:
            continue
    for href, txt in links[:max_links]:
        rec = {'link': txt or href, 'href': href}
        try:
            if d.current_url.split('#')[0].rstrip('/') != start_url.split('#')[0].rstrip('/'):
                B.goto(start_url)
                B.settle(4, quiet=0.3)
            park_pointer(B)   # the last item's hover dropdown must not sit on top of this link
            el = B.elements('return Array.from(document.querySelectorAll("a[href]")).find(a => a.href === arguments[0] && a.getBoundingClientRect().width > 0) || null', href)
            if el is None:
                rec['result'] = 'menu link not visible without opening the menu'
                out['clicks'].append(rec)
                continue
            url0, n0, t0 = d.current_url, len(d.window_handles), time.time()
            vis0 = B.js('return Array.from(document.querySelectorAll("a[href]")).filter(a => { const r = a.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(a).visibility !== "hidden"; }).length') or 0
            exp0 = el.get_attribute('aria-expanded')
            r = real_click(B, el)
            if not r['ok'] and r.get('hidden'):
                rec['result'] = 'not visible until its menu is opened'
                out['clicks'].append(rec)
                continue
            if not r['ok']:
                rec['result'] = 'could not click: ' + r.get('why', '') + ((' — ' + r['coveredBy'][:120]) if r.get('coveredBy') else '')
                if found is not None and r.get('coveredBy'):
                    shoot(B, el, shots_dir, f'menu link covered {txt}', found)
                out['clicks'].append(rec)
                continue
            try:
                WebDriverWait(d, 8, poll_frequency=0.1).until(EC.any_of(EC.url_changes(url0), EC.number_of_windows_to_be(n0 + 1)))
            except TimeoutException:
                vis1 = B.js('return Array.from(document.querySelectorAll("a[href]")).filter(a => { const r = a.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(a).visibility !== "hidden"; }).length') or 0
                try:
                    exp1 = el.get_attribute('aria-expanded')
                except Exception:
                    exp1 = exp0
                if vis1 > vis0 or exp1 != exp0:
                    rec['result'] = f'opens a submenu ({max(0, vis1 - vis0)} more links) instead of going to its own page'
                else:
                    rec['result'] = 'clicking did nothing within 8 s'
                out['clicks'].append(rec)
                continue
            if len(d.window_handles) > n0:
                rec['result'] = 'opened a new tab'
                B.close_extra_windows()
                out['clicks'].append(rec)
                continue
            B.settle(6, quiet=0.3)
            rec['ms'] = int((time.time() - t0) * 1000)
            rec['landed'] = d.current_url
            rec['title'] = _clip(d.title, 80)
            rec['status'] = B.js("const n = performance.getEntriesByType('navigation')[0]; return n ? (n.responseStatus || null) : null")
            # Back to where we were — history must work (SPA routers break this).
            d.back()
            try:
                WebDriverWait(d, 6, poll_frequency=0.1).until(lambda _: d.current_url.split('#')[0].rstrip('/') == url0.split('#')[0].rstrip('/'))
                rec['back'] = 'returned to the page'
                B.settle(3, quiet=0.3)
            except TimeoutException:
                rec['back'] = 'Back did NOT return to the previous page (landed on ' + d.current_url[:120] + ')'
            rec['result'] = 'navigated'
        except (Hung, Dead):
            raise
        except Exception as e:
            rec['result'] = 'error: ' + _clip(str(e).split('\n')[0], 120)
        out['clicks'].append(rec)
    return out


# The page's visible state, for "did that click do anything?": scroll, hash,
# open dialogs, a fingerprint of the visible main text, the active/selected/
# expanded states (tabs, accordions, toggles), and the DOM-mutation counter.
STATE_JS = """
  window.__wtState = () => {
    const vis = e => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden'; };
    const m = document.querySelector('main, [role=main]') || document.body;
    const t = m.innerText || ''; let h = 5381; for (let i = 0; i < t.length; i++) h = ((h << 5) + h + t.charCodeAt(i)) | 0;
    // WHICH elements are open/active — a one-at-a-time accordion keeps the count but changes this.
    const aria = Array.from(document.querySelectorAll('[aria-expanded="true"], [aria-selected="true"], [aria-pressed="true"], [aria-current="true"], [class*="active" i], [class*="open" i], [class*="show" i], [class*="selected" i]'))
      .slice(0, 80).map(e => (e.getAttribute('aria-controls') || e.id || (e.innerText || '').slice(0, 16) || e.tagName)).join('|');
    const dlg = Array.from(document.querySelectorAll('[role=dialog],[aria-modal=true],dialog[open]')).filter(vis).map(e => (e.innerText || '').slice(0, 40)).join('|');
    return [scrollY, location.hash, dlg, String(h) + ':' + t.length, aria, (window.__wt && window.__wt.mut) || 0];
  };
  // The clicked element and its container: state, class and size.
  window.__wtElSig = el => { if (!el || !el.isConnected) return 'gone'; const p = el.parentElement || el;
    return [el.getAttribute('aria-expanded'), el.getAttribute('aria-selected'), el.getAttribute('aria-pressed'), String(el.className), String(p.className),
            Math.round(p.getBoundingClientRect().height), Math.round(el.getBoundingClientRect().height)].join('~'); };"""

CTA_JS = """
  const vis = e => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 20 && r.height > 14 && s.visibility !== 'hidden' && Number(s.opacity) > 0.1; };
  const isCta = e => /\\b(btn|button|cta)\\b/i.test(String(e.className)) || e.tagName === 'BUTTON' || e.getAttribute('role') === 'button';
  const all = Array.from(document.querySelectorAll('main a[href], main button, [role="main"] a[href], section a[href], section button, header a[class*="btn"], header a[class*="cta"], header button[class*="cta"]'));
  const out = [], seen = new Set();
  for (const e of all) {
    if (!vis(e) || !isCta(e) || e.closest('form') || e.closest('nav') ) continue;
    // A link to this very page (the logo on the home page) is not a call-to-action.
    const href = e.getAttribute('href');
    if (href && !href.startsWith('#') && e.href && e.href.split('#')[0].replace(/\/$/, '') === location.href.split('#')[0].replace(/\/$/, '')) continue;
    const t = (e.innerText || e.getAttribute('aria-label') || '').trim().replace(/\\s+/g, ' ');
    if (!t || t.length > 60 || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase()); out.push([e, t, e.getAttribute('href') || '']);
    if (out.length >= arguments[0]) break;
  }
  return out;"""


def cta_walk(B, start_url, max_ctas=6, shots_dir=None, found=None, known=None):
    """Click each main call-to-action like a visitor and classify what happens:
    navigated, opened a new tab, opened a dialog, scrolled to a section — or
    nothing at all (a dead CTA). Covered CTAs are named with what covers them."""
    d = B.d
    out = []
    B.goto(start_url)
    B.settle(5, quiet=0.3)
    known_popups = [e.get('text') or '' for e in B.popups('cta')] + list(known or [])
    # Timed pop-ups (a newsletter after a few seconds) come before a visitor
    # gets to the buttons: give them their moment, then close them.
    B.quiet(max_wait=3, quiet=1.2)
    known_popups += [e.get('text') or '' for e in B.popups('cta')]
    B.js(STATE_JS)
    ctas = B.elements(CTA_JS, max_ctas * 2) or []
    labels = []
    for item in ctas:
        try:
            el, t, href = item[0], _clip(item[1], 60), item[2] or ''
        except Exception:
            continue
        if DANGER_TEXT.search(t) or (href and DANGER_HREF.search(href)):
            out.append({'cta': t, 'result': 'not clicked (would buy, submit or sign in — read-only)'})
            continue
        labels.append((t, href))
    for t, href in labels[:max_ctas]:
        rec = {'cta': t, 'href': href}
        try:
            if d.current_url.split('#')[0] != start_url.split('#')[0]:
                # Back to the page the way a visitor returns: the Back button.
                d.back()
                try:
                    WebDriverWait(d, 6, poll_frequency=0.1).until(lambda _: d.current_url.split('#')[0] == start_url.split('#')[0])
                except TimeoutException:
                    B.goto(start_url)
                B.settle(4, quiet=0.3)
            el = B.elements("""const t = arguments[0]; return Array.from(document.querySelectorAll('a, button, [role="button"]')).find(e => (e.innerText || e.getAttribute('aria-label') || '').trim().replace(/\\s+/g, ' ') === t && e.getBoundingClientRect().width > 0) || null;""", t)
            if el is None:
                rec['result'] = 'no longer on the page after reload'
                out.append(rec)
                continue
            if not B.js('return !!window.__wtState'):
                B.js(STATE_JS)                               # a navigation back reloaded the page
            url0, n0 = d.current_url, len(d.window_handles)
            # Bring it into view FIRST (as a reader scrolls to it) — so the
            # before/after comparison sees the click's effect, not our scroll.
            try:
                ActionChains(d).scroll_to_element(el).perform()
            except Exception:
                d.execute_script('arguments[0].scrollIntoView({block: "center"})', el)
            B.raf()
            B.quiet(max_wait=1.0, quiet=0.2)
            # The page's own background activity (carousels, tickers), so a
            # click's effect is not confused with it — nor hidden by it.
            base_a = B.js('return window.__wtState()') or [0, '', '', '', 0, 0]
            time.sleep(0.6)
            state0 = B.js('return window.__wtState()') or base_a
            bg_rate = max(0, (state0[5] or 0) - (base_a[5] or 0)) / 0.6
            sig0 = B.js('return window.__wtElSig(arguments[0])', el)
            r = real_click(B, el)
            if not r['ok'] and r.get('hidden'):
                # Another carousel slide or tab: not on screen right now — not a defect.
                rec['result'] = 'not tested — not visible at the moment (another slide, tab or state)'
                out.append(rec)
                continue
            if not r['ok']:
                rec['result'] = 'COULD NOT CLICK — ' + r.get('why', '') + ((': ' + r['coveredBy'][:140]) if r.get('coveredBy') else '')
                shoot(B, el, shots_dir, f'CTA {t}', found if found is not None else [])
                out.append(rec)
                continue
            t0 = time.time()
            try:
                WebDriverWait(d, 4, poll_frequency=0.1).until(lambda _: d.current_url != url0 or len(d.window_handles) > n0 or
                                                               (B.js('return window.__wtState ? window.__wtState() : null') or state0)[:5] != state0[:5])
            except TimeoutException:
                pass
            B.quiet(1.5, quiet=0.25)
            if r.get('covered'):
                rec['overlap'] = r.get('coveredBy')
            if len(d.window_handles) > n0:
                rec['result'] = 'opened a new tab'
                B.close_extra_windows()
            elif d.current_url.split('#')[0] != url0.split('#')[0]:
                rec['result'] = 'navigated'
                rec['landed'] = d.current_url
                rec['ms'] = int((time.time() - t0) * 1000)
                rec['title'] = _clip(d.title, 80)
            else:
                s1 = B.js('return window.__wtState ? window.__wtState() : null') or state0
                new_dlg = [x for x in (s1[2] or '').split('|') if x and x not in (state0[2] or '').split('|')]
                known = [x for x in new_dlg if any(x[:25] and x[:25] in (k or '') for k in known_popups)]
                if new_dlg and len(known) == len(new_dlg):
                    # A timed pop-up the page shows anyway (seen earlier), not this CTA's doing.
                    B.popups('cta')
                    s1 = B.js('return window.__wtState()') or s1
                    new_dlg = []
                if new_dlg:
                    rec['result'] = 'opened a dialog'
                    try:
                        ActionChains(d).send_keys(Keys.ESCAPE).perform()
                    except Exception:
                        pass
                elif s1[1] != state0[1] or abs((s1[0] or 0) - (state0[0] or 0)) > 50:
                    rec['result'] = 'scrolled to a section on this page'
                elif s1[3] != state0[3] or s1[4] != state0[4] or (B.js('return window.__wtElSig(arguments[0])', el) or sig0) != sig0:
                    rec['result'] = 'changed content on the page (a tab, accordion, filter or toggle)'
                elif (s1[5] or 0) - (state0[5] or 0) > max(4, 2.5 * bg_rate * (time.time() - t0)):
                    rec['result'] = 'updated the page (DOM changes, no visible text change)'
                elif r.get('covered'):
                    rec['result'] = 'COVERED — a click on it lands on ' + (r.get('coveredBy') or 'another element')[:120] + ' and nothing happens'
                else:
                    rec['result'] = 'DEAD — clicking did nothing a visitor could see'
                    el2 = B.elements("""const t = arguments[0]; return Array.from(document.querySelectorAll('a, button, [role="button"]')).find(e => (e.innerText || '').trim().replace(/\\s+/g, ' ') === t) || null;""", t)
                    if el2 is not None:
                        shoot(B, el2, shots_dir, f'dead CTA {t}', found if found is not None else [])
        except (Hung, Dead):
            raise
        except Exception as e:
            rec['result'] = 'error: ' + _clip(str(e).split('\n')[0], 120)
        out.append(rec)
    return out


def search_walk(B, start_url, query):
    """Use the site's own search box: click it, type, press Enter."""
    d = B.d
    B.goto(start_url)
    B.settle(4, quiet=0.3)
    B.popups('search')
    box = B.elements("""return Array.from(document.querySelectorAll('input[type="search"], input[name="s"], input[name="q"], input[name="search"], input[aria-label*="search" i], input[placeholder*="search" i]'))
                         .find(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; }) || null""")
    if box is None:
        # A search icon that reveals the box on click.
        opener = B.elements("""return Array.from(document.querySelectorAll('header button, header a, header [role="button"], nav button, [role="banner"] button, [class*="header" i] button, [class*="header" i] a'))
          .find(e => e.getBoundingClientRect().width > 0 && (/search/i.test(e.getAttribute('aria-label') || '') || /search/i.test(e.getAttribute('title') || '') ||
                     /(^|[-_ ])search([-_ ]|$)/i.test(String(e.className)) || /^search$/i.test((e.innerText || '').trim()))) || null""")
        if opener is None:
            return {'found': False}
        real_click(B, opener)
        B.quiet(1, quiet=0.2)
        box = B.elements("""return Array.from(document.querySelectorAll('input[type="search"], input[name="s"], input[name="q"], input[placeholder*="search" i]')).find(e => e.getBoundingClientRect().width > 0) || null""")
        if box is None:
            return {'found': True, 'result': 'the search icon did not reveal a search box'}
    r = real_click(B, box)
    if not r['ok']:
        return {'found': True, 'result': 'search box could not be clicked: ' + r.get('why', '') + (' — ' + r.get('coveredBy', '')[:120] if r.get('coveredBy') else '')}
    url0 = d.current_url
    B.js(STATE_JS)
    box.send_keys(query)
    before_state = B.js('return window.__wtState()')
    t0 = time.time()
    box.send_keys(Keys.ENTER)
    try:
        WebDriverWait(d, 8, poll_frequency=0.1).until(EC.url_changes(url0))
        B.settle(6, quiet=0.3)
        txt = B.js('return document.body.innerText.slice(0, 5000)') or ''
        none = bool(re.search(r'no (results|products|posts|matches)|nothing (was )?found|0 results|did not match|sorry', txt, re.I))
        return {'found': True, 'query': query, 'result': 'results page', 'url': d.current_url, 'ms': int((time.time() - t0) * 1000), 'noResults': none,
                'mentions': len(re.findall(re.escape(query), txt, re.I))}
    except TimeoutException:
        B.quiet(2, quiet=0.3)
        live = B.js('return document.querySelectorAll("[role=listbox] [role=option], .search-results li, [class*=result] a, [class*=suggest] a").length') or 0
        after = B.js('return window.__wtState ? window.__wtState() : null')
        changed = bool(before_state and after and (after[3] != before_state[3] or after[2] != before_state[2]))
        return {'found': True, 'query': query, 'suggestions': live,
                'result': 'shows instant suggestions' if live else 'shows results on the page' if changed else 'pressing Enter did nothing'}


def frames_and_shadow(B):
    """Iframes (forms, maps, videos, booking widgets) and web components —
    content a plain DOM crawl does not see."""
    d = B.d
    out = {'iframes': [], 'shadowHosts': 0, 'shadow': {}}
    frames = B.elements("return Array.from(document.querySelectorAll('iframe')).filter(f => { const r = f.getBoundingClientRect(); return r.width > 40 && r.height > 40; }).slice(0, 6)") or []
    for fr in frames:
        rec = {}
        try:
            rec['src'] = (fr.get_attribute('src') or fr.get_attribute('data-src') or '')[:160]
            rec['title'] = fr.get_attribute('title') or ''
            rec['lazy'] = fr.get_attribute('loading') == 'lazy'
            WebDriverWait(d, 4).until(EC.frame_to_be_available_and_switch_to_it(fr))
            inner = d.execute_script("""return {inputs: document.querySelectorAll('input:not([type=hidden]), select, textarea').length,
                forms: document.forms.length, unlabeled: Array.from(document.querySelectorAll('input:not([type=hidden]), select, textarea')).filter(e => !(e.labels && e.labels.length) && !e.getAttribute('aria-label') && !e.getAttribute('aria-labelledby')).length,
                title: document.title.slice(0, 80), words: (document.body && document.body.innerText || '').split(/\\s+/).filter(Boolean).length}""")
            rec.update(safe(inner) or {})
        except (TimeoutException, NoSuchFrameException, WebDriverException) as e:
            rec['error'] = 'could not enter: ' + _clip(str(e).split('\n')[0], 80)
        finally:
            try:
                d.switch_to.default_content()
            except Exception:
                pass
        out['iframes'].append(rec)
    hosts = B.elements("return Array.from(document.querySelectorAll('*')).filter(e => e.shadowRoot).slice(0, 15)") or []
    out['shadowHosts'] = len(hosts)
    totals = {'links': 0, 'buttons': 0, 'inputs': 0, 'unnamed': 0}
    for h in hosts:
        try:
            root = h.shadow_root                                              # Selenium's ShadowRoot
            els = root.find_elements(By.CSS_SELECTOR, 'a[href], button, [role="button"], input, select, textarea')
            for e in els[:60]:
                tag = e.tag_name
                totals['links' if tag == 'a' else 'inputs' if tag in ('input', 'select', 'textarea') else 'buttons'] += 1
                if not (e.text or e.get_attribute('aria-label') or e.get_attribute('title') or e.get_attribute('placeholder')):
                    totals['unnamed'] += 1
        except (NoSuchShadowRootException, WebDriverException):
            continue
    out['shadow'] = totals
    return out


def unlabeled_fields(B, shots_dir=None, found=None, limit=8):
    """Fields a screen reader cannot name. A relative locator finds the text a
    sighted user reads next to the field — proof the label exists visually but
    is not connected."""
    d = B.d
    fields = B.elements("""return Array.from(document.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]), select, textarea'))
      .filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; })
      .filter(e => !(e.labels && e.labels.length) && !e.getAttribute('aria-label') && !e.getAttribute('aria-labelledby') && !e.getAttribute('title')).slice(0, arguments[0])""", limit) or []
    out = []
    for f in fields:
        rec = {'field': f.get_attribute('name') or f.get_attribute('id') or f.get_attribute('type'), 'placeholder': f.get_attribute('placeholder') or ''}
        try:
            near = d.find_elements(locate_with(By.CSS_SELECTOR, 'label, span, p, strong, b, div, td, th').above(f).near(f, 60))
            near += d.find_elements(locate_with(By.CSS_SELECTOR, 'label, span, p, strong, b, td, th').to_left_of(f).near(f, 60))
            texts = [_clip(n.text, 50) for n in near if n.text and len(n.text.strip()) < 60]
            rec['visibleText'] = texts[0] if texts else ''
        except (WebDriverException, JavascriptException):
            rec['visibleText'] = ''
        if found is not None and len([x for x in found if x['caption'].startswith('unlabeled')]) < 3:
            shoot(B, f, shots_dir, f'unlabeled field {rec["field"]}', found)
        out.append(rec)
    return out


def journeys(B, start_url, page, out_dir, prefix, budget=60, fast=True):
    """Everything above, on one page, within a time budget. Each journey is
    independent: one failing never stops the others."""
    end = time.time() + budget
    found = []
    res = {'page': start_url, 'shots': found}

    def run(name, fn):
        if time.time() > end:
            res[name] = {'skipped': 'time budget spent'}
            return
        if res.get('challenged'):
            res[name] = {'skipped': 'the site served a bot challenge / rate limit'}
            return
        t = time.time()
        try:
            res[name] = fn()
        except (Hung, Dead) as e:
            res[name] = {'error': 'the page stopped responding: ' + str(e)[:120]}
            B.recover(None, why=f'journey {name}: {e}', static=False)
        except Exception as e:
            res[name] = {'error': _clip(str(e).split('\n')[0], 160)}
        if isinstance(res[name], dict):
            res[name]['seconds'] = round(time.time() - t, 1)
        try:
            if re.search(r'just a moment|attention required|access denied|are you a robot|verify you are human|request blocked|403 forbidden|too many requests', B.d.title or '', re.I):
                res['challenged'] = B.d.title[:80]
                res[name] = {'skipped': 'the site served a bot challenge / rate limit: ' + B.d.title[:60]}
        except Exception:
            pass
    shots_dir = out_dir

    def _kbd():
        B.goto(start_url)
        B.settle(4, quiet=0.3)
        B.popups('keyboard')
        return keyboard_walk(B, steps=25 if fast else 60)
    words = [w for w in re.findall(r'[A-Za-z]{4,}', ((page.get('collect') or {}).get('doc') or {}).get('title') or '') if w.lower() not in ('home', 'page', 'welcome', 'official', 'website', 'india')]
    # Most valuable first, so a slow site loses only the least important journeys.
    run('keyboard', _kbd)
    run('ctas', lambda: {'clicks': cta_walk(B, start_url, max_ctas=5 if fast else 10, shots_dir=shots_dir, found=found,
                                            known=[e.get('text') or '' for e in (page.get('popups') or [])])})
    run('search', lambda: search_walk(B, start_url, (words[0] if words else 'contact').lower()))
    run('navigation', lambda: nav_walk(B, start_url, max_links=2 if fast else 8, shots_dir=shots_dir, found=found))
    run('frames', lambda: (B.goto(start_url), B.settle(4, quiet=0.3), frames_and_shadow(B))[2])
    run('unlabeled', lambda: {'fields': unlabeled_fields(B, shots_dir, found)})
    return res
