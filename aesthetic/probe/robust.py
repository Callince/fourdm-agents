"""Aesthetic+ — a hardened Chrome session for the Selenium harness.

Real websites do everything a test script does not expect: a pop-up covers
the page, a cookie banner blocks the button under test, an alert() stops every
command, a link opens a new window, and some pages run so much JavaScript that
the browser stops answering at all (komaki.in: Google measures 6-9 s of
blocking time; under test it froze Chrome for ~90 s after a scroll). A
Selenium script written for the happy path hangs or crashes on the first of
these. Browser wraps one chromedriver session so that none of them can:

  * every command is bounded (script + page-load timeouts), so a frozen page
    costs seconds, not minutes;
  * a frozen tab is abandoned: a fresh tab is opened, the frozen one closed,
    and the page reloaded with its own scripts switched off so its content
    (text, links, images, forms) is still measured — recorded as a finding;
  * a crashed or disconnected browser is restarted and the page retried;
  * alert/confirm/prompt dialogs are dismissed and recorded;
  * windows and tabs a page opens are closed and recorded;
  * cookie banners, modals and lead pop-ups are recorded and dismissed
    (privacy-preserving choice first) by popups.js; Escape, then hiding, if
    a layer has no working close control;
  * scrolling walks the whole page (lazy images, infinite feeds, sticky and
    scroll-triggered content), dismissing pop-ups that appear on the way.

Everything returned from the page passes through safe(), so a DOM element that
leaks out of a script (a form field named "action" shadows form.action) can
never again make the result file unserialisable.
"""
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import time

from selenium.common.exceptions import (JavascriptException, NoAlertPresentException, NoSuchWindowException,
                                        TimeoutException, UnexpectedAlertPresentException)
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.remote.webelement import WebElement
from selenium.webdriver.support.ui import WebDriverWait

HERE = os.path.dirname(os.path.abspath(__file__))
DEBUG = bool(os.environ.get('WT_DEBUG'))

# One round trip: load state + the observer's DOM-mutation and network counters.
ACTIVITY_JS = ("const W = window.__wt || {}; return [document.readyState, W.mut || 0, "
               "W.net != null ? W.net : performance.getEntriesByType('resource').length, window.scrollY, innerHeight, "
               "document.documentElement.scrollHeight];")

# Third parties that measure nothing a layout, content or link check needs:
# analytics, ads, session replay, A/B tools, and streamed video. Blocked ONLY in
# passes that do not measure performance (sweep, device matrix, form tests) —
# faster pages, fewer freezes (session-replay scripts watching a busy carousel
# are a common cause). The deep performance pass loads everything.
TRACKERS = ['*google-analytics.com*', '*analytics.google.com*', '*googletagmanager.com/gtag*', '*doubleclick.net*',
            '*googlesyndication.com*', '*googleadservices.com*', '*connect.facebook.net*', '*facebook.com/tr*',
            '*hotjar.com*', '*hotjar.io*', '*clarity.ms*', '*matomo.cloud*', '*segment.io*', '*cdn.segment.com*',
            '*mixpanel.com*', '*amplitude.com*', '*fullstory.com*', '*mouseflow.com*', '*crazyegg.com*',
            '*luckyorange.*', '*smartlook.*', '*inspectlet.*', '*analytics.tiktok.com*', '*snap.licdn.com*',
            '*px.ads.linkedin.com*', '*bat.bing.com*', '*criteo.*', '*taboola.com*', '*outbrain.com*', '*adroll.com*',
            '*quantserve.com*', '*scorecardresearch.com*', '*nr-data.net*', '*js-agent.newrelic.com*',
            '*optimizely.com*', '*vwo.com*', '*visualwebsiteoptimizer.com*', '*abtasty.com*', '*yandex.ru/metrika*',
            '*mc.yandex.ru*', '*pinimg.com/ct*', '*ct.pinterest.com*', '*static.ads-twitter.com*', '*t.co/i/adsct*']
# Private and internal addresses (see lib/guard.js): Chrome may not load them,
# even through a redirect, unless the operator allowed it. Aesthetic+ passes
# AP_ALLOW_PRIVATE (lib/probe.js); WT_ALLOW_PRIVATE is WebTester+'s name for the
# same switch and is still honoured.
PRIVATE = [] if (os.environ.get('AP_ALLOW_PRIVATE') == '1' or os.environ.get('WT_ALLOW_PRIVATE') == '1') else \
    ['*://localhost*', '*://127.*', '*://10.*', '*://192.168.*', '*://169.254.*', '*://0.0.0.0*', '*://[::1]*',
     '*://metadata.google.internal*', '*://*.internal/*'] + [f'*://172.{16 + i}.*' for i in range(16)]
VIDEO = ['*.mp4', '*.mp4?*', '*.webm', '*.webm?*', '*.m3u8*', '*.mov', '*.mov?*', '*.ts?*']
CHAT = ['*intercom.io*', '*intercomcdn.com*', '*widget.intercom.io*', '*drift.com*', '*driftt.com*', '*tawk.to*',
        '*zopim.com*', '*zdassets.com*', '*livechatinc.com*', '*crisp.chat*', '*tidio.co*', '*freshchat.com*',
        '*wati.io*', '*gorgias.chat*']
POPUPS_JS = open(os.path.join(HERE, 'popups.js'), encoding='utf-8').read()

# chromedriver's words for "the page's renderer is not answering".
HUNG = re.compile(r'Timed out receiving message from renderer|script timeout|timeout: Timed out|cannot determine loading status|'
                  r'target frame detached|Inspected target navigated or closed|Read timed out|ReadTimeoutError', re.I)
# A command chromedriver never answered (its renderer never picked it up) —
# only Selenium's own HTTP timeout ends it. Nothing but a fresh browser helps.
SOLID = re.compile(r'Timed out receiving message from renderer|script timeout|did not finish loading|Read timed out|ReadTimeoutError', re.I)
# ...and for "the browser itself is gone".
DEAD = re.compile(r'invalid session id|chrome not reachable|session deleted|no such session|disconnected: not connected to DevTools|'
                  r'Max retries exceeded|Connection refused|Connection aborted|RemoteDisconnected|tab crashed|page crash', re.I)


class Hung(Exception):
    """The page stopped answering (its main thread is busy)."""


class Dead(Exception):
    """The browser session is gone."""


def reap_orphans():
    """Kill automation Chromes whose driver is gone (parent = launchd, pid 1).
    A crashed harness or test script leaves them running, holding memory on
    a machine where memory decides the speed of every audit. A browser whose
    driver is alive (any other app's, or a running audit's) is never touched,
    and neither is the user's own Chrome (no automation flags)."""
    killed = 0
    try:
        out = subprocess.run(['ps', '-axo', 'pid=,ppid=,command='], capture_output=True, text=True, timeout=10).stdout
    except Exception:
        return 0
    for line in out.splitlines():
        parts = line.strip().split(None, 2)
        if len(parts) < 3 or parts[1] != '1':
            continue
        cmd = parts[2]
        if ('Google Chrome' in cmd or 'Chromium' in cmd or 'chrome' in cmd.lower()) and \
           ('--enable-automation' in cmd or 'scoped_dir' in cmd or '--remote-debugging-port=94' in cmd) and ' Helper' not in cmd:
            Browser._kill_tree(int(parts[0]))
            killed += 1
        elif cmd.rstrip().endswith('chromedriver') or '/chromedriver ' in cmd:
            Browser._kill_tree(int(parts[0]))
            killed += 1
    return killed


def safe(o, depth=0):
    """Make anything a page script returned JSON-serialisable."""
    if depth > 60:
        return None
    if o is None or isinstance(o, (bool, int, float, str)):
        return o
    if isinstance(o, dict):
        return {str(k): safe(v, depth + 1) for k, v in o.items()}
    if isinstance(o, (list, tuple, set)):
        return [safe(v, depth + 1) for v in o]
    if isinstance(o, WebElement):
        try:
            return {'element': o.tag_name}
        except Exception:
            return {'element': '?'}
    return str(o)[:500]


def dumps(o):
    return json.dumps(o, default=lambda x: safe(x))


def write_json_atomic(path, obj):
    """Write the whole file or nothing: a crash mid-write can never leave a
    half-written result for Node to choke on."""
    d = os.path.dirname(os.path.abspath(path))
    fd, tmp = tempfile.mkstemp(prefix='.wt-', suffix='.json', dir=d)
    try:
        with os.fdopen(fd, 'w') as fh:
            json.dump(obj, fh, default=lambda x: safe(x))
        os.replace(tmp, path)
    except Exception:
        try:
            os.unlink(tmp)
        except Exception:
            pass
        raise


class Browser:
    """One robust Chrome session. `factory()` returns a configured WebDriver;
    `setup(driver)` applies the per-tab DevTools setup (observers, network,
    emulation) — it is re-applied to every fresh tab after a recovery."""

    def __init__(self, factory, setup=None, script_timeout=20, load_timeout=30, name='', lag_limit=4, cmd_timeout=None):
        self.factory, self.setup, self.name = factory, setup, name
        self.script_timeout, self.load_timeout = script_timeout, load_timeout
        # Navigation may legitimately take `load_timeout`; any other command on a
        # loaded page that needs more than `cmd_timeout` means the page is stuck.
        # chromedriver bounds renderer waits by the page-load timeout, so it is
        # switched between the two around every navigation.
        self.cmd_timeout = cmd_timeout or max(8, script_timeout)
        # A healthy page answers a no-op in well under 0.1 s, even while busy.
        # One that needs `lag_limit` seconds is not usable for testing: every
        # later step would crawl (komaki.in: ~9 s per command for 90 s).
        self.lag_limit = lag_limit
        self.d = None
        self.blocked = []           # URL patterns blocked in this session (see block())
        self.events = []            # alerts, windows, freezes, restarts — drained per page
        self.js_off = False
        self.restarts = 0
        self.lock = threading.Lock()
        self.start()

    # ------------------------------------------------------------ lifecycle --
    def start(self):
        self.d = self.factory()
        self.d.set_script_timeout(self.script_timeout)
        self.d.set_page_load_timeout(self.load_timeout)
        # Selenium waits 120 s for chromedriver by default. When a renderer is
        # saturated, chromedriver's own script timeout never fires (the renderer
        # never takes the command) — so bound the HTTP wait itself.
        self._mode('cmd')
        self.main = self.d.current_window_handle
        self.js_off = False
        if PRIVATE and not self.blocked:
            self.blocked = list(PRIVATE)
        if self.blocked:
            try:
                self.d.execute_cdp_cmd('Network.setBlockedURLs', {'urls': self.blocked})
            except Exception:
                pass

    def _mode(self, which):
        """'load' while navigating, 'cmd' otherwise (see cmd_timeout)."""
        t = self.load_timeout if which == 'load' else self.cmd_timeout
        try:
            self.d.set_page_load_timeout(t)
        except Exception:
            pass
        try:
            self.d.command_executor._client_config.timeout = max(t, self.script_timeout) + 10
        except Exception:
            pass

    def patience(self, seconds):
        """Context: allow one long-running script (the full collector on a big
        page) more time than an ordinary command."""
        B = self

        class _P:
            def __enter__(self):
                try:
                    B.d.set_script_timeout(seconds)
                    B.d.set_page_load_timeout(seconds)
                    B.d.command_executor._client_config.timeout = seconds + 10
                except Exception:
                    pass

            def __exit__(self, *exc):
                if B.d:
                    try:
                        B.d.set_script_timeout(B.script_timeout)
                    except Exception:
                        pass
                    B._mode('cmd')
                return False
        return _P()

    @staticmethod
    def _kill_tree(pid):
        """SIGKILL a process and every descendant (chromedriver -> Chrome ->
        its renderer, GPU and utility processes)."""
        todo, seen = [pid], []
        while todo:
            p = todo.pop()
            seen.append(p)
            try:
                kids = subprocess.run(['pgrep', '-P', str(p)], capture_output=True, text=True, timeout=5).stdout.split()
                todo += [int(k) for k in kids if k.strip().isdigit()]
            except Exception:
                pass
        for p in reversed(seen):
            try:
                os.kill(p, 9)
            except Exception:
                pass

    def quit(self, force=False):
        d, self.d = self.d, None
        if not d:
            return
        proc = getattr(getattr(d, 'service', None), 'process', None)
        if force and proc and proc.poll() is None:
            # The renderer is stuck. Selenium's graceful quit would wait on it
            # (its /shutdown request has no timeout, then a 60 s exit wait):
            # end the whole browser process tree first, then let quit() find
            # nothing left to wait for.
            self._kill_tree(proc.pid)
            try:
                proc.wait(5)
            except Exception:
                pass
        try:
            d.command_executor._client_config.timeout = 5
        except Exception:
            pass
        try:
            d.quit()
        except Exception:
            pass
        try:
            if proc and proc.poll() is None:
                self._kill_tree(proc.pid)
        except Exception:
            pass

    def restart(self, why, force=None):
        self.restarts += 1
        self.note('restart', text=why[:200])
        t = time.time()
        self.quit(force=bool(SOLID.search(why)) if force is None else force)
        t2 = time.time()
        self.start()
        if self.blocked:
            self.cdp('Network.setBlockedURLs', {'urls': self.blocked})
        if DEBUG:
            print(f'[wt] restart: quit {t2 - t:.1f}s, start {time.time() - t2:.1f}s', file=sys.stderr, flush=True)

    def note(self, kind, **kw):
        self.events.append({'type': kind, 't': round(time.time(), 1), **kw})

    def take_events(self):
        ev, self.events = self.events, []
        return ev

    # -------------------------------------------------------------- commands --
    def _classify(self, e):
        msg = str(e)
        if isinstance(e, UnexpectedAlertPresentException):
            return 'alert'
        if DEAD.search(msg):
            return 'dead'
        if HUNG.search(msg) or isinstance(e, TimeoutException):
            return 'hung'
        return 'error'

    def dismiss_alerts(self):
        n = 0
        for _ in range(5):
            try:
                al = self.d.switch_to.alert
                text = al.text
                al.dismiss()
                self.note('alert', text=(text or '')[:200], action='dismissed')
                n += 1
            except NoAlertPresentException:
                break
            except Exception:
                break
        return n

    def run(self, fn, *args, retries=1):
        """Run a WebDriver call. Alerts are dismissed and the call retried;
        a frozen page raises Hung; a lost browser raises Dead."""
        for attempt in range(retries + 1):
            t0 = time.time()
            try:
                r = fn(*args)
                if DEBUG:
                    print(f'[wt] {getattr(fn, "__name__", "?")} {str(args[0] if args else "")[:50]!r} {time.time() - t0:.1f}s', file=sys.stderr, flush=True)
                return r
            except Exception as e:
                if DEBUG:
                    print(f'[wt] {getattr(fn, "__name__", "?")} {str(args[0] if args else "")[:50]!r} FAILED after {time.time() - t0:.1f}s: {str(e)[:80]}', file=sys.stderr, flush=True)
                kind = self._classify(e)
                if kind == 'alert':
                    # chromedriver has already dismissed it ("dismiss and
                    # notify"); keep what it said — it is often the page's only
                    # feedback (a form's validation message, a location nag).
                    text = getattr(e, 'alert_text', None) or (re.search(r'Alert text : (.*?)\}', str(e)) or [None, ''])[1]
                    self.note('alert', text=(text or '')[:200], action='dismissed')
                    self.dismiss_alerts()
                    if attempt < retries:
                        continue
                if kind == 'hung':
                    raise Hung(str(e).split('\n')[0][:200])
                if kind == 'dead':
                    raise Dead(str(e).split('\n')[0][:200])
                raise

    def js(self, script, *args, default=None, strict=False):
        """execute_script, JSON-safe. A frozen page always raises Hung and a
        lost browser Dead (so the caller can recover); a script error returns
        `default`, or raises when strict=True."""
        try:
            return safe(self.run(self.d.execute_script, script, *args))
        except (Hung, Dead):
            raise
        except Exception:
            if strict:
                raise
            return default

    def elements(self, script, *args):
        """execute_script returning LIVE WebElements (for real clicks and
        typing) — not passed through safe(). Never store the result."""
        try:
            return self.run(self.d.execute_script, script, *args)
        except (Hung, Dead):
            raise
        except Exception:
            return None

    def ping(self, where=''):
        """Time a no-op in the page. Raises Hung if the page answers too slowly
        to be tested — long before a full command timeout would."""
        t = time.time()
        self.js('return 1', strict=True)
        lag = time.time() - t
        if lag > self.lag_limit:
            # One slow answer can be garbage collection, hydration or a machine
            # under memory pressure. Only a page that is STILL slow 2 s later
            # counts as saturated.
            time.sleep(2)
            t = time.time()
            self.js('return 1', strict=True)
            lag2 = time.time() - t
            if lag2 > self.lag_limit:
                raise Hung(f'the page took {lag:.1f}s and then {lag2:.1f}s to answer a no-op{" (" + where + ")" if where else ""} — its main thread is saturated')
            self.note('slow', text=f'one slow answer ({lag:.1f}s){" " + where if where else ""}, then {lag2:.1f}s')
            return lag2
        return lag

    # ------------------------------------------------------------------ waits --
    def settle(self, max_wait=6.0, quiet=0.4, need_complete=True):
        """Wait until the page has loaded AND gone quiet — no new network
        requests and (almost) no DOM mutations for `quiet` seconds — or until
        `max_wait`. Replaces fixed sleeps: a static page settles in a few
        hundred ms, a busy one gets the full allowance. Returns seconds waited."""
        t0 = time.time()
        st = {'sig': None, 'since': time.time(), 't': time.time()}

        def ready(_):
            a = self.js(ACTIVITY_JS, strict=True) or ['loading', 0, 0]
            state, mut, net = a[0], a[1], a[2]
            now = time.time()
            prev, dt = st['sig'], max(0.05, now - st['t'])
            st['sig'], st['t'] = (net, mut), now
            # Activity = a new request, or the DOM changing faster than a
            # steadily ticking carousel / marquee / countdown (~25 changes a
            # second) — content being built. A page that animates forever
            # still settles.
            if prev is None or net != prev[0] or mut - prev[1] > 25 * dt + 3:
                st['since'] = now
                return False
            done = state == 'complete' or not need_complete or (state == 'interactive' and time.time() - t0 > max_wait * 0.6)
            return done and time.time() - st['since'] >= quiet
        try:
            WebDriverWait(self.d, max_wait, poll_frequency=0.1, ignored_exceptions=(JavascriptException,)).until(ready)
        except TimeoutException:
            pass
        return round(time.time() - t0, 2)

    def quiet(self, max_wait=3.0, quiet=0.3):
        """After an interaction: wait for the page to stop reacting."""
        return self.settle(max_wait=max_wait, quiet=quiet, need_complete=False)

    def raf(self):
        """Wait two animation frames — a layout or style change has painted."""
        try:
            self.run(self.d.execute_async_script, 'const d = arguments[arguments.length - 1]; requestAnimationFrame(() => requestAnimationFrame(() => d(true)));')
        except (Hung, Dead):
            raise
        except Exception:
            time.sleep(0.05)

    def block(self, patterns):
        """Block these URL patterns for this tab (kept across recoveries). The
        private-address ranges are always part of the list."""
        # Added to what is already blocked — replacing it dropped the
        # tracker list the tab was set up with.
        self.blocked = list(dict.fromkeys(list(self.blocked or PRIVATE) + list(patterns or [])))
        self.cdp('Network.setBlockedURLs', {'urls': self.blocked})

    def cdp(self, cmd, params=None, default=None):
        try:
            return self.run(self.d.execute_cdp_cmd, cmd, params or {})
        except (Hung, Dead):
            raise
        except Exception:
            return default

    # ------------------------------------------------------------ navigation --
    def goto(self, url):
        """Navigate. Returns {'timedOut': bool}. A page that never finishes
        loading is stopped where it is (and measured as it stands)."""
        # A static recovery turns page scripts off for the FROZEN page only.
        # Every new navigation starts with them back on, or every later page
        # in this browser would be measured with its JavaScript disabled.
        self.enable_js()
        self.close_extra_windows()
        info = {'timedOut': False}
        self._mode('load')
        try:
            self.run(self.d.get, url)
        except Hung:
            # The load itself outran the page-load timeout. Stop it; if the
            # renderer does not even answer that, the tab is frozen.
            info['timedOut'] = True
            self._mode('cmd')
            try:
                self.js('window.stop()', strict=True)
            except Exception:
                raise Hung('page did not finish loading and stopped answering')
        finally:
            self._mode('cmd')
        self.dismiss_alerts()
        return info

    def answers(self, within=3):
        """Does the page answer a no-op within `within` seconds right now?"""
        try:
            self.d.command_executor._client_config.timeout = within
            self.d.execute_script('return 1')
            return True
        except Exception:
            return False
        finally:
            try:
                self._mode('cmd')
            except Exception:
                pass

    def recover(self, url=None, why='page stopped responding', static=True):
        """Abandon a frozen tab: open a fresh tab, close the frozen one, and
        (static=True) reload `url` with the page's own scripts switched off so
        its content can still be measured. Falls back to a browser restart."""
        t0 = time.time()
        self.note('freeze', text=why[:200], url=url or '')
        # A renderer that did not answer at all also blocks tab switching —
        # a fresh browser is quicker than waiting for it. A page that is only
        # slow still answers, so a new tab is enough.
        # A renderer that answers nothing makes every tab operation wait on it
        # too — so check first, and go straight to a fresh browser if so.
        solid = bool(SOLID.search(why)) or not self.answers(3)
        try:
            if solid:
                raise RuntimeError('renderer unresponsive')
            self.d.switch_to.new_window('tab')
            new = self.d.current_window_handle
            for h in list(self.d.window_handles):
                if h != new:
                    try:
                        self.d.switch_to.window(h)
                        self.d.close()
                    except Exception:
                        pass
            self.d.switch_to.window(new)
            self.main = new
            self.js_off = False
            if self.setup:
                self.setup(self.d)
            if self.blocked:
                self.cdp('Network.setBlockedURLs', {'urls': self.blocked})
        except Exception as e:
            self.restart(('frozen renderer' if solid else 'recovery by new tab failed') + ': ' + str(e).split('\n')[0][:120], force=True)
        if DEBUG:
            print(f'[wt] recover: tab/restart phase {time.time() - t0:.1f}s', file=sys.stderr, flush=True)
        if url and static:
            try:
                self.cdp('Emulation.setScriptExecutionDisabled', {'value': True})
                self.js_off = True
                self._mode('load')
                self.run(self.d.get, url)
            except Exception:
                try:
                    self.restart('static reload failed', force=True)
                    self.cdp('Emulation.setScriptExecutionDisabled', {'value': True})
                    self.js_off = True
                    self._mode('load')
                    self.run(self.d.get, url)
                except Exception:
                    pass
            finally:
                if self.d:
                    self._mode('cmd')
        return round(time.time() - t0, 1)

    def enable_js(self):
        if self.js_off:
            try:
                self.cdp('Emulation.setScriptExecutionDisabled', {'value': False})
            except Exception:
                pass
            self.js_off = False

    def close_extra_windows(self):
        """Close every window/tab except ours (pop-up windows, target=_blank
        links a script followed) and record what they were."""
        try:
            handles = self.d.window_handles
        except Exception:
            return 0
        if len(handles) <= 1:
            if handles and self.main not in handles:
                self.main = handles[0]
                self.d.switch_to.window(self.main)
            return 0
        closed = 0
        for h in handles:
            if h == self.main:
                continue
            try:
                self.d.switch_to.window(h)
                self.note('window', url=(self.d.current_url or '')[:200], title=(self.d.title or '')[:120], action='closed')
                self.d.close()
                closed += 1
            except Exception:
                pass
        try:
            self.d.switch_to.window(self.main)
        except NoSuchWindowException:
            hs = self.d.window_handles
            self.main = hs[0]
            self.d.switch_to.window(self.main)
        return closed

    # ---------------------------------------------------------------- pop-ups --
    def popups(self, stage='load'):
        """Record and dismiss whatever covers the page. Returns the events."""
        if self.js_off:
            return []
        self.close_extra_windows()
        self.dismiss_alerts()
        r = self.js(POPUPS_JS + ';return window.__wtPopups(arguments[0], "close");', stage) or {}
        events = list(r.get('events') or [])
        if r.get('remaining') or any(e.get('type') == 'popup' and not e.get('action') for e in events):
            # No working close control: try Escape, as a visitor would.
            try:
                ActionChains(self.d).send_keys(Keys.ESCAPE).perform()
                time.sleep(0.4)
            except Exception:
                pass
            r2 = self.js('return window.__wtPopups ? window.__wtPopups(arguments[0], "look") : null', stage) or {}
            still = [e for e in (r2.get('events') or []) if e.get('type') == 'popup']
            if still:
                r3 = self.js('return window.__wtPopups(arguments[0], "hide")', stage) or {}
                hidden = [e for e in (r3.get('events') or []) if e.get('type') in ('popup', 'scroll-lock')]
                # The hidden layers replace their failed close attempts.
                gone = {e.get('sel') for e in hidden}
                events = [e for e in events if not (e.get('type') == 'popup' and not e.get('action') and e.get('sel') in gone)] + hidden
            else:
                for e in events:
                    if e.get('type') == 'popup' and not e.get('action'):
                        e['action'] = 'closed with Escape'
                    elif e.get('type') == 'popup' and (e.get('action') or '').endswith(' — still visible'):
                        # It was fading out when checked; it is gone now.
                        e['action'] = e['action'][:-len(' — still visible')]
        if events:
            time.sleep(0.3)
            self.close_extra_windows()
        for e in events:
            e['stage'] = stage
        return [e for e in events if e.get('type') != 'error']

    # ---------------------------------------------------------------- scroll --
    SCROLLER_JS = """
      // The element that actually scrolls when html/body do not (app-shell and
      // page-builder layouts): the tallest visible element with overflow-y auto/scroll.
      let best = null, h = 0;
      for (const e of document.querySelectorAll('body *')) {
        const cs = getComputedStyle(e);
        if (!/(auto|scroll)/.test(cs.overflowY) || e.scrollHeight <= e.clientHeight + 40) continue;
        const r = e.getBoundingClientRect();
        if (r.height > innerHeight * 0.5 && e.scrollHeight > h) { best = e; h = e.scrollHeight; }
      }
      if (!best) return null;
      best.setAttribute('data-wt-scroller', '1');
      return [best.scrollHeight, best.clientHeight];"""

    def scroll(self, budget=20, pause=0.25, max_steps=18, popup_every=3):
        """Walk the page top to bottom the way a reader does — with mouse-wheel
        input (ActionChains), so the page's own scroll and wheel handlers run as
        they do for a visitor — letting lazy images, infinite feeds and
        scroll-triggered sections load. Each step waits only until the page's
        network goes quiet (at most `pause` x 3). Handles pages whose content
        scrolls inside an inner container. Stops at the bottom, at
        `max_steps`, or when the budget is spent; slow steps are recorded.
        Raises Hung if the page freezes (the caller recovers)."""
        info = {'steps': 0, 'bottom': False, 'slowSteps': [], 'grewPx': 0, 'popups': [], 'method': 'wheel'}
        end = time.time() + budget
        a = self.js(ACTIVITY_JS, strict=True) or ['', 0, 0, 0, 800, 0]
        vh, h0 = a[4] or 800, a[5] or 0
        h, y, inner = h0, a[3] or 0, None
        while info['steps'] < max_steps and time.time() < end:
            dy = int(vh * 0.85)
            t = time.time()
            if inner:
                self.js('const e = document.querySelector("[data-wt-scroller]"); if (e) e.scrollTop += arguments[0];', dy, strict=True)
            else:
                try:
                    self.run(ActionChains(self.d, duration=0).scroll_by_amount(0, dy).perform)
                except (Hung, Dead):
                    raise
                except Exception:
                    self.js('window.scrollBy(0, arguments[0])', dy, strict=True)
                    info['method'] = 'script'
            lag = time.time() - t
            if lag > 2.5:
                info['slowSteps'].append({'y': y + dy, 'seconds': round(lag, 1)})
            if lag > self.lag_limit:
                self.ping(f'after a scroll step that took {lag:.1f}s')
            # Let lazy content start loading: continue as soon as the network is quiet.
            net0, w_end = None, time.time() + pause * 3
            while time.time() < w_end:
                a = self.js(ACTIVITY_JS, strict=True) or a
                if net0 is not None and a[2] == net0 and time.time() - t >= pause * 0.5:
                    break
                net0 = a[2]
                time.sleep(0.08)
            info['steps'] += 1
            ny, vh, h = a[3] or 0, a[4] or vh, a[5] or h
            if info['steps'] == 1 and ny <= y and not inner and h > vh + 40:
                # The window did not move: content scrolls inside a container.
                sc = self.js(self.SCROLLER_JS)
                if sc:
                    inner, info['method'] = True, 'inner container'
                    h = sc[0]
                    continue
            if inner:
                pos = self.js('const e = document.querySelector("[data-wt-scroller]"); return e ? [e.scrollTop, e.clientHeight, e.scrollHeight] : null;') or [0, vh, h]
                ny, vh, h = pos
            if popup_every and info['steps'] % popup_every == 0:
                info['popups'] += self.popups('scroll')
            y = ny
            if y + vh >= h - 4:
                info['bottom'] = True
                break
        info['grewPx'] = max(0, h - h0)
        info['heightPx'] = h
        info['infinite'] = (not info['bottom']) and h > h0 * 1.8 and h0 > 0
        self.js('window.scrollTo(0, 0); const e = document.querySelector("[data-wt-scroller]"); if (e) e.scrollTop = 0;', strict=True)
        self.raf()
        return info
