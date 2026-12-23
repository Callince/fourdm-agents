"""The fast-crawl core shared by the brand crawl (cgm.crawl) and the technical site crawl (cgm.sitecrawl).

Three things make a crawl here fast without making it worse:

  1. SPEED THAT A SITE DOES NOT NOTICE — many sites at once, but each single site is read at the load of a few
     ordinary visitors: a gentle start, a small speed-up while the site stays quick, an early ease-off when it
     slows, randomised gaps, at most a browser's six connections (VisitorPace). A rate limit is approached from
     below instead of being hit and backed away from. robots.txt and Crawl-delay are obeyed.

  2. NOTHING IS LOST — every page is written to a spool file the moment it is parsed. If the crawl is ever
     stopped from outside, what was read is recovered from the spool and the crawl is reported as partial, with
     the number of pages read. A time budget ends a crawl; it never turns one into an error.

  3. NO DEAD TIME — one slow page gets a short timeout and two retries instead of holding a slot for a long
     time; DNS answers are cached; the browser starts from an already-downloaded driver instead of waiting on
     an online look-up; pages rendered in the browser are read when they are ready, not after a fixed sleep.
"""
import json
import os
import subprocess
import sys
import tempfile
import threading
import time

from cgm.util import log

PYROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def fast_settings(budget_s, extra=None):
    """Scrapy settings for a crawl whose load on the site is that of a few ordinary visitors."""
    s = {
        "ROBOTSTXT_OBEY": True,
        "USER_AGENT": USER_AGENT,
        "DEFAULT_REQUEST_HEADERS": dict(PAGE_HEADERS),
        # Many sites can be read at once, but ONE site never sees more than a browser would open to it (6), and
        # cgm.fastcrawl.VisitorPace (below) decides how often a request leaves: it starts gently and only speeds up
        # while the site stays quick and healthy, so a rate limit is approached from below and never tripped.
        "CONCURRENT_REQUESTS": 24,
        "CONCURRENT_REQUESTS_PER_DOMAIN": 6,
        "DOWNLOAD_DELAY": VisitorPace.START,
        "RANDOMIZE_DOWNLOAD_DELAY": True,      # each gap is 0.5–1.5× the pace: no metronome rhythm
        "AUTOTHROTTLE_ENABLED": False,
        "EXTENSIONS": {"cgm.fastcrawl.VisitorPace": 500},
        # One slow page must not hold a slot: short timeout, retried (also if the site ever says "too many requests").
        "DOWNLOAD_TIMEOUT": 12,
        "RETRY_ENABLED": True,
        "RETRY_TIMES": 4,
        "RETRY_HTTP_CODES": [429, 500, 502, 503, 504, 522, 524, 408],
        "RETRY_PRIORITY_ADJUST": -1,
        "DNSCACHE_ENABLED": True,
        "DNSCACHE_SIZE": 2000,
        "DNS_TIMEOUT": 10,
        "REACTOR_THREADPOOL_MAXSIZE": 24,
        "COMPRESSION_ENABLED": True,
        "DOWNLOAD_FAIL_ON_DATALOSS": False,
        "REDIRECT_MAX_TIMES": 8,
        "COOKIES_ENABLED": True,
        "TELNETCONSOLE_ENABLED": False,
        "LOG_LEVEL": "ERROR",
        "REQUEST_FINGERPRINTER_IMPLEMENTATION": "2.7",
        # The budget closes the spider gracefully: requests in flight finish and every page read is returned.
        "CLOSESPIDER_TIMEOUT": int(budget_s),
        "SCHEDULER_DISK_QUEUE": "scrapy.squeues.PickleFifoDiskQueue",
        "SCHEDULER_MEMORY_QUEUE": "scrapy.squeues.FifoMemoryQueue",
        "DEPTH_PRIORITY": 1,
    }
    s.update(extra or {})
    return s


class VisitorPace(object):
    """Per-site pacing that keeps the crawl inside what the site treats as normal traffic.

    The earlier design ran flat out and slowed down only after the site refused requests — by then the site had
    already seen a burst. This one works the other way round:

      - it STARTS at one page a second and speeds up a little with every healthy answer, up to a ceiling of two a
        second (about one and a quarter on hosted shop platforms such as Shopify, which refuse visitors above about
        two a second). The earlier ceiling of five a second (two and a half on shops) was above the limit many hosts,
        CDNs and shop platforms enforce, so busy crawls were refused with HTTP 429;
      - it WATCHES the site: when answers get slower than the site's own normal, it eases off before any refusal;
      - a `Crawl-delay` in robots.txt is a hard minimum (setting CGM_MIN_DELAY, filled in by the caller);
      - if a 429 / 503 ever does arrive (or three 403s in a row), the crawl pauses (Retry-After when the site gives one,
        else ten seconds), then goes on one request at a time at well under the rate the site refused. The refusals
        that come back together from requests already on their way count as ONE refusal — counted one by one, a
        single burst once doubled the gap five times over, to 15 s a page for the rest of the crawl. After a run of
        healthy answers the pace steps back up, but never to more than two thirds of the rate that was refused, so a
        large site still finishes inside its time budget and the refusal is not repeated.
    The gap between requests is randomised by Scrapy (0.5–1.5×), and one site never has more than a browser's six
    connections. A crawl of 300 pages takes about three minutes at these speeds; 5,000 pages under an hour.
    """
    START, FLOOR, SHOP_FLOOR, CEILING = 1.0, 0.5, 0.8, 15.0
    SPEED_UP = 0.95     # each healthy answer shortens the gap by 5%: the ceiling is reached after about fifteen pages
    PAUSE = 10.0        # seconds of quiet after a refusal that gave no Retry-After: lets a per-minute counter drain
    RECOVER_AFTER = 25  # healthy answers in a row before a slowed pace steps back up (by 15%, down to the safe pace)
    SHOP_HEADERS = (b"x-shopid", b"x-shopify-stage", b"x-wix-request-id", b"x-squarespace-version", b"x-bc-storefront")

    def __init__(self, crawler):
        self.crawler = crawler
        self.state = {}
        self.told = set()
        try:
            self.min_delay = max(0.0, min(10.0, crawler.settings.getfloat("CGM_MIN_DELAY", 0.0)))
        except Exception:
            self.min_delay = 0.0

    @classmethod
    def from_crawler(cls, crawler):
        from scrapy import signals
        o = cls(crawler)
        crawler.signals.connect(o.on_response, signal=signals.response_downloaded)
        return o

    def _say(self, msg):
        sys.stderr.write(msg + "\n")
        sys.stderr.flush()

    def on_response(self, response, request, spider):
        key = request.meta.get("download_slot")
        try:
            slot = self.crawler.engine.downloader.slots.get(key)
        except Exception:
            slot = None
        if slot is None:
            return
        now = time.time()
        st = self.state.get(key)
        if st is None:
            st = self.state[key] = {"floor": max(self.FLOOR, self.min_delay), "delay": max(self.START, self.min_delay), "ok": 0, "base": None, "denied": 0,
                                    "safe": 0.0, "cut_at": 0.0, "pause_until": 0.0, "seen": [], "refusals": 0}
        if any(h in response.headers for h in self.SHOP_HEADERS) and st["floor"] < self.SHOP_FLOOR:
            st["floor"] = self.SHOP_FLOOR
            st["delay"] = max(st["delay"], st["floor"])
        st["seen"] = [t for t in st["seen"] if now - t < 60] + [now]   # answers in the last minute: the rate the site saw
        status = response.status
        if status == 403:
            st["denied"] += 1
        elif status < 400:
            st["denied"] = 0
        if status in (429, 503) or st["denied"] >= 3:
            st["ok"] = 0
            st["denied"] = 0
            slot.concurrency = 1
            try:
                ra = float((response.headers.get("Retry-After") or b"0").decode("latin1"))
            except Exception:
                ra = 0.0
            sent = now - float(request.meta.get("download_latency") or 0)
            if sent <= st["cut_at"]:
                # already on its way when the pace was cut: part of the same refusal, not a new one
                if 0 < ra <= 120:
                    st["pause_until"] = max(st["pause_until"], now + ra)
            else:
                # the rate the site refused: the average gap between its answers over the last minute (or the pace in use)
                n = len(st["seen"])
                refused = max(0.05, (now - st["seen"][0]) / (n - 1) if n >= 6 else st["delay"])
                st["safe"] = min(self.CEILING, max(st["safe"], refused * 1.5, self.FLOOR, self.min_delay))
                st["floor"] = min(self.CEILING, max(st["floor"] * 1.5, refused * 2, 1.0))
                st["delay"] = st["floor"]
                st["cut_at"] = now
                st["refusals"] += 1
                pause = ra if 0 < ra <= 120 else self.PAUSE
                st["pause_until"] = max(st["pause_until"], now + pause)
                self._stat(key, st)
                self._say("%s asked the crawler to slow down (HTTP %d) — pausing %.0fs, then one request every %.1fs; pages crawled so far are kept and the crawl continues" % (key, status, pause, st["floor"]))
        else:
            st["ok"] += 1
            if st["refusals"] and st["ok"] % self.RECOVER_AFTER == 0 and st["floor"] > st["safe"]:
                st["floor"] = max(st["safe"], st["floor"] * 0.85)
                self._stat(key, st)
                if st["floor"] <= st["safe"]:
                    self._say("%s is answering normally again — reading on at one request every %.1fs, well under the rate it refused" % (key, st["floor"]))
            latency = float(request.meta.get("download_latency") or 0)
            if request.url.split("?")[0].endswith("/robots.txt"):
                latency = 0   # a tiny file served instantly says nothing about how quickly the site serves its pages
            if latency > 0:
                # the site's normal: a moving average of its page answers. It must be free to rise — held down (it
                # once rose by at most 2% a page, and robots.txt set it near zero) every ordinary page of a site that
                # answers in over a second read as "strained" and the crawl slowed by 60% a page, to 20 s gaps.
                st["base"] = latency if st["base"] is None else 0.9 * st["base"] + 0.1 * latency
            strained = st["base"] is not None and latency > max(1.2, 2.5 * st["base"])
            if strained:
                st["delay"] = min(self.CEILING, max(st["delay"] * 1.6, latency / 3.0))   # the site is working hard: ease off first
            else:
                st["delay"] = max(st["floor"], st["delay"] * self.SPEED_UP)            # healthy: speed up a little
            if st["ok"] > 15 and slot.concurrency < 2:
                slot.concurrency = 2
        if now < st["pause_until"]:
            # Scrapy sends the next request `delay` after the last one left: wait out the pause in full, unrandomised
            slot.delay, slot.randomize_delay = max(st["delay"], st["pause_until"] - slot.lastseen), False
        else:
            slot.delay, slot.randomize_delay = st["delay"], True

    def _stat(self, key, st):
        """How hard the site pushed back, for the crawl's own report (and the browser pass that follows it)."""
        try:
            stats = self.crawler.stats
            stats.set_value("cgm_pace/refusals/%s" % key, st["refusals"])
            stats.set_value("cgm_pace/gap_s/%s" % key, round(st["floor"], 2))
        except Exception:
            pass


AdaptivePace = VisitorPace   # the earlier name, kept so nothing that refers to it breaks


class Spool(object):
    """Append-only JSON-lines file: one line per page (or failure) as soon as it exists."""

    def __init__(self, path):
        self.path = path
        self.f = open(path, "a", encoding="utf-8") if path else None

    def put(self, kind, obj):
        if not self.f:
            return
        try:
            self.f.write(json.dumps({"k": kind, "v": obj}, default=str) + "\n")
            self.f.flush()
        except Exception:
            pass

    def close(self):
        try:
            if self.f:
                self.f.close()
        except Exception:
            pass


def read_spool(path):
    """→ {kind: [objects]} from a spool file; a half-written last line is ignored."""
    out = {}
    try:
        with open(path, encoding="utf-8") as f:
            for line in f:
                try:
                    j = json.loads(line)
                    out.setdefault(j["k"], []).append(j["v"])
                except Exception:
                    continue
    except Exception:
        pass
    return out


def run_spider(module, cfg, budget_s, recover, log_if=lambda s: "crawled" in s or "slow down" in s or "answering normally" in s):
    """Run a Scrapy spider module in its own process and ALWAYS come back with what it read.

    How the two processes talk is deliberately simple, because the previous arrangement could deadlock (the spider
    blocked writing its result into a full pipe while the parent waited on another pipe, so even the time limit
    could not fire and a crawl hung for good):
      - the spider's RESULT goes to a file, never through a pipe;
      - its stdout is discarded; its stderr (progress lines) has exactly ONE reader, the pump thread;
      - the parent only waits on the process, with a timeout that therefore always works.
    `budget_s` is the spider's own graceful budget. The process is stopped from outside only if it is still alive
    long after that, and then `recover(spooled)` rebuilds the result from the pages spooled so far.
    → (data|None, error|None, partial: bool)
    """
    env = dict(os.environ, PYTHONUNBUFFERED="1", PYTHONWARNINGS="ignore")
    env["PYTHONPATH"] = PYROOT + os.pathsep + env.get("PYTHONPATH", "")
    fd, spool = tempfile.mkstemp(prefix="cgm-crawl-", suffix=".jsonl")
    os.close(fd)
    fd, result = tempfile.mkstemp(prefix="cgm-crawl-", suffix=".result.json")
    os.close(fd)
    cfg = dict(cfg, spool=spool, out=result, budget_s=int(budget_s))
    p = None
    try:
        try:
            p = subprocess.Popen([sys.executable, "-m", module], stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, env=env, cwd=PYROOT)
        except Exception as e:
            return None, "could not start the crawler (%s)" % e, False

        def pump():
            try:
                for line in iter(p.stderr.readline, b""):
                    s = line.decode("utf-8", "replace").strip()
                    if s and log_if(s):
                        log(s)
            except Exception:
                pass
        threading.Thread(target=pump, daemon=True).start()
        try:
            p.stdin.write(json.dumps(cfg).encode())
            p.stdin.close()
        except Exception:
            pass
        # Graceful close waits for the requests in flight (each has a short timeout); a minute is ample room for it.
        hard = int(budget_s) + 60
        try:
            p.wait(timeout=hard)
        except subprocess.TimeoutExpired:
            p.kill()
            try:
                p.wait(timeout=10)
            except Exception:
                pass
            return recover(read_spool(spool)), None, True
        j = {}
        try:
            with open(result, encoding="utf-8") as f:
                j = json.load(f)
        except Exception:
            j = {}
        if j.get("ok"):
            return j["data"], None, False
        # The process ended without a clean answer (crash, out of memory): still return what it had read.
        spooled = read_spool(spool)
        if spooled:
            return recover(spooled), None, True
        return None, j.get("error") or "the crawler returned no result (exit %s)" % p.returncode, False
    finally:
        for f in (spool, result):
            try:
                os.remove(f)
            except Exception:
                pass


def emit_result(cfg, out):
    """Called by a spider's __main__: hand the result to the parent through the file it named (never a pipe)."""
    path = cfg.get("out")
    if path:
        tmp = path + ".part"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(out, f, default=str)
        os.replace(tmp, path)   # the parent sees either nothing or the whole result
    else:
        sys.stdout.write(json.dumps(out, default=str))
        sys.stdout.flush()


def _chrome_major():
    """Major version of the Chrome installed on this machine (the browser the render step really uses)."""
    try:
        import plistlib
        for app in ("/Applications/Google Chrome.app", "/Applications/Chromium.app"):
            f = os.path.join(app, "Contents", "Info.plist")
            if os.path.exists(f):
                with open(f, "rb") as fh:
                    v = str(plistlib.load(fh).get("CFBundleShortVersionString") or "")
                if v.split(".")[0].isdigit():
                    return v.split(".")[0]
    except Exception:
        pass
    return "131"


# Pages are requested the way the installed Chrome requests them (the same browser the render step drives), so a
# site serves the crawl the page its visitors get — not a bot-only variant — and the traffic sits with ordinary
# visits in the site's logs. What does NOT change: robots.txt is obeyed, the load is kept at visitor level by
# VisitorPace, and nothing here answers a bot challenge or a CAPTCHA — a site that puts one up is reported as
# having refused the crawl. Set CGM_CRAWL_UA to send a different identity (e.g. a named audit bot a client asks for).
USER_AGENT = os.environ.get("CGM_CRAWL_UA") or ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/%s.0.0.0 Safari/537.36" % _chrome_major())
PAGE_HEADERS = {
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
    "Accept-Language": "en-IN,en-GB;q=0.9,en;q=0.8",
    "Upgrade-Insecure-Requests": "1",
}
_robots_cache = {}
_robots_lock = threading.Lock()
_host_gate = {}
_host_gate_lock = threading.Lock()


def host_turn(url, gap=0.45):
    """Block until this process may send its next request to the host of `url`: requests made outside the Scrapy
    crawl (robots.txt, sitemaps, a handful of pages) are spaced per host too, with a randomised gap."""
    import random
    from urllib.parse import urlparse
    host = urlparse(url).netloc.lower()
    with _host_gate_lock:
        g = _host_gate.setdefault(host, {"lock": threading.Lock(), "next": 0.0, "gap": gap})
    with g["lock"]:
        wait = g["next"] - time.time()
        if wait > 0:
            time.sleep(min(wait, 30))
        g["next"] = time.time() + g["gap"] * random.uniform(0.6, 1.5)
    return g


def host_backoff(url, seconds):
    """The host said "slow down": every later request to it from this process waits, and its gap is doubled."""
    g = host_turn(url, 0.45)
    with g["lock"]:
        g["gap"] = min(8.0, max(1.5, g["gap"] * 2))
        g["next"] = max(g["next"], time.time() + min(60.0, max(1.0, seconds)))


def robots_allows(url, session=None):
    """robots.txt for the host of `url`, fetched once per host and cached. Unreachable robots.txt = allowed."""
    from urllib import robotparser
    from urllib.parse import urlparse
    p = urlparse(url)
    host = "%s://%s" % (p.scheme, p.netloc)
    with _robots_lock:
        rp = _robots_cache.get(host)
    if rp is None:
        rp = False
        try:
            import requests
            host_turn(host + "/robots.txt")
            r = (session or requests).get(host + "/robots.txt", timeout=8, headers={"User-Agent": USER_AGENT})
            if r.status_code < 400:
                rp = robotparser.RobotFileParser()
                rp.parse(r.text.splitlines())
        except Exception:
            rp = False
        with _robots_lock:
            _robots_cache[host] = rp
    if rp is False:
        return True
    try:
        return rp.can_fetch("*", url) and rp.can_fetch("CampaignManagerBot", url)
    except Exception:
        return True


def crawl_delay(url):
    """Seconds robots.txt asks crawlers to leave between requests to the host of `url` (0 when it asks nothing)."""
    from urllib.parse import urlparse
    try:
        robots_allows(url)
        p = urlparse(url)
        with _robots_lock:
            rp = _robots_cache.get("%s://%s" % (p.scheme, p.netloc))
        d = rp.crawl_delay("*") if rp else None
        return max(0.0, min(10.0, float(d))) if d else 0.0
    except Exception:
        return 0.0


def fetch_many(urls, workers=12, timeout=12, retries=2, max_bytes=4 * 1024 * 1024):
    """Fetch a handful of known URLs at once (requests + a thread pool, keep-alive, retried with back-off).
    Different sites are read in parallel; requests to the SAME site are spaced (host_turn), never a burst.
    For small jobs where starting a crawler process costs more than the fetches themselves.
    → [{url, final_url, status, html, error}] in the order given. Never raises."""
    import requests
    from concurrent.futures import ThreadPoolExecutor
    from requests.adapters import HTTPAdapter

    sess = requests.Session()
    ad = HTTPAdapter(pool_connections=workers, pool_maxsize=workers, max_retries=0)
    sess.mount("http://", ad)
    sess.mount("https://", ad)
    sess.headers.update(dict(PAGE_HEADERS, **{"User-Agent": USER_AGENT}))

    def one(u):
        out = {"url": u, "final_url": u, "status": None, "html": "", "error": None}
        if not robots_allows(u, sess):
            out["error"] = "robots.txt disallows this URL"
            return out
        for attempt in range(retries + 1):
            try:
                host_turn(u)
                r = sess.get(u, timeout=timeout, stream=True, allow_redirects=True)
                out["status"], out["final_url"] = r.status_code, r.url
                if r.status_code in (429, 503):
                    try:
                        ra = float(r.headers.get("Retry-After") or 0)
                    except Exception:
                        ra = 0
                    host_backoff(u, ra or 3.0 * (attempt + 1))
                if r.status_code in (429, 500, 502, 503, 504) and attempt < retries:
                    r.close()
                    time.sleep(0.6 * (attempt + 1))
                    continue
                body = b""
                for chunk in r.iter_content(65536):
                    body += chunk
                    if len(body) > max_bytes:
                        break
                r.close()
                out["html"] = body.decode(r.encoding or "utf-8", "replace")
                out["error"] = None if r.status_code == 200 else "HTTP %d" % r.status_code
                return out
            except Exception as e:
                out["error"] = "did not answer (%s)" % type(e).__name__
                if attempt < retries:
                    time.sleep(0.6 * (attempt + 1))
        return out

    urls = [u for u in urls if u]
    if not urls:
        return []
    with ThreadPoolExecutor(max_workers=max(1, min(workers, len(urls)))) as ex:
        return list(ex.map(one, urls))


# ───────────── headless Chrome ─────────────

CHROME_PATHS = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser",
]


def chrome_binary():
    env = os.environ.get("CGM_CHROME")
    if env and os.path.exists(env):
        return env
    for p in CHROME_PATHS:
        if os.path.exists(p):
            return p
    return None


def cached_driver(binary):
    """A chromedriver already downloaded for this Chrome's major version (Selenium's own cache), or None.
    Passing it explicitly skips Selenium Manager's online look-up, which can stall a browser start for minutes."""
    import glob
    try:
        out = subprocess.run([binary, "--version"], capture_output=True, timeout=8).stdout.decode("utf-8", "replace")
        major = [t for t in out.replace("\n", " ").split(" ") if t[:1].isdigit()][0].split(".")[0]
    except Exception:
        return None
    best = None
    for path in glob.glob(os.path.join(os.path.expanduser("~"), ".cache", "selenium", "chromedriver", "*", major + ".*", "chromedriver*")):
        if os.access(path, os.X_OK):
            ver = tuple(int(x) for x in os.path.basename(os.path.dirname(path)).split(".") if x.isdigit())
            if best is None or ver > best[0]:
                best = (ver, path)
    return best[1] if best else None


def open_chrome(page_timeout=25, load="eager", images=False, script_timeout=15):
    """→ (driver, None) or (None, reason). Starts from the cached driver; falls back to Selenium Manager once."""
    if os.environ.get("CGM_NO_SELENIUM") == "1":
        return None, "the browser pass is switched off (CGM_NO_SELENIUM=1)"
    binary = chrome_binary()
    if not binary:
        return None, "Chrome is not installed on this machine, so JavaScript-rendered pages could not be opened"
    try:
        from selenium import webdriver
        from selenium.webdriver.chrome.options import Options
    except Exception as e:
        return None, "Selenium is not importable (%s)" % e
    o = Options()
    o.binary_location = binary
    args = ["--headless=new", "--disable-gpu", "--no-sandbox", "--window-size=1366,2400", "--disable-dev-shm-usage", "--disable-extensions",
            "--mute-audio", "--lang=en-IN", "--disable-background-networking", "--disable-default-apps", "--no-first-run"]
    if not images:
        args.append("--blink-settings=imagesEnabled=false")
    for a in args:
        o.add_argument(a)
    o.page_load_strategy = load
    driver_path = os.environ.get("CGM_CHROMEDRIVER") or cached_driver(binary)

    def start(use_cached, box):
        try:
            if use_cached and driver_path:
                from selenium.webdriver.chrome.service import Service
                svc = Service(executable_path=driver_path)
                box["svc"] = svc
                box["driver"] = webdriver.Chrome(options=o, service=svc)
            else:
                box["driver"] = webdriver.Chrome(options=o)  # Selenium Manager finds or downloads the driver
        except Exception as e:
            box["error"] = e

    # A browser start normally takes a few seconds, but now and then one stalls for minutes (seen: 150s+). Waiting
    # on a stalled start is the single largest delay a crawl can meet, so each attempt gets a short limit; a start
    # that passes it is abandoned (its processes are stopped) and a fresh one is tried.
    last = None
    for attempt, (limit, use_cached) in enumerate(((25, True), (40, True), (150, False))):
        box, t0 = {}, time.time()
        th = threading.Thread(target=start, args=(use_cached, box), daemon=True)
        th.start()
        th.join(limit)
        if box.get("driver") is not None:
            d = box["driver"]
            try:
                d.set_page_load_timeout(page_timeout)
                d.set_script_timeout(script_timeout)
            except Exception:
                pass
            if attempt:
                log("headless Chrome started on attempt %d in %.0fs" % (attempt + 1, time.time() - t0))
            return d, None
        last = box.get("error") or "no answer from the browser within %ds" % limit
        log("headless Chrome did not start on attempt %d after %.0fs (%s) — trying again" % (attempt + 1, time.time() - t0, str(last).split("\n")[0][:120]))
        try:  # stop the abandoned driver and the browser it launched
            proc = getattr(box.get("svc"), "process", None)
            if proc is not None:
                subprocess.run(["pkill", "-9", "-P", str(proc.pid)], capture_output=True, timeout=5)
                proc.kill()
        except Exception:
            pass
        time.sleep(1.0)
    return None, "Chrome could not be started by Selenium (%s)" % str(last).split("\n")[0][:200]


READY_JS = "return [document.readyState, document.body ? document.body.innerText.length : 0, document.querySelectorAll('a[href]').length]"


def wait_rendered(driver, max_s=6.0, settle=0.35):
    """Wait until the page has finished rendering: the document is complete and the amount of text and the number
    of links have stopped changing between two looks. Returns as soon as that is true — usually well under a
    second on a server-rendered page — and gives a client-rendered page up to `max_s` to finish."""
    t0, last, stable = time.time(), None, 0
    while time.time() - t0 < max_s:
        try:
            cur = driver.execute_script(READY_JS)
        except Exception:
            break
        if cur and cur[0] == "complete" and cur == last and cur[1] > 0:
            stable += 1
            if stable >= 2:
                break
        else:
            stable = 0
        last = cur
        time.sleep(settle)
    return time.time() - t0
