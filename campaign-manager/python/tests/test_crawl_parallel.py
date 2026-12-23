"""The brand site is read by the static crawler and headless Chrome at the same time, the reads are merged page by page,
and the crawl hands back what it read before the step's time limit. Both readers are faked — no network, no browser, no Apify."""
import sys, os, threading, time
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import pcm.crawl as C
import pcm.crawl.render as R
import pcm.crawl.apify as A


def _page(url, words, tracking=None, seed=False):
    return {"url": url, "status": 200, "word_count": words, "tracking": dict(tracking or {}), "seed": seed, "depth": 0 if seed else 1}


def _static(*pages):
    return lambda *a, **k: ({"pages": list(pages), "failures": [], "stats": {}}, None)


class Patch:
    def __init__(self):
        self.undo = []

    def set(self, obj, name, val):
        self.undo.append((obj, name, getattr(obj, name)))
        setattr(obj, name, val)

    def env(self, k, v):
        self.undo.append((os.environ, k, os.environ.get(k)))
        if v is None:
            os.environ.pop(k, None)
        else:
            os.environ[k] = v

    def restore(self):
        for o, n, v in reversed(self.undo):
            if o is not os.environ:
                setattr(o, n, v)
            elif v is None:
                os.environ.pop(n, None)
            else:
                os.environ[n] = v


def test_both_readers_run_at_once_and_merge(p):
    p.env("PCM_DEADLINE", None)
    span = {}

    def spider(urls, max_pages, budget_s, label, max_depth=3):
        a = time.time()
        time.sleep(1.0)
        span["static"] = (a, time.time())
        return {"pages": [_page("https://b.in/", 300, {"ga4": ["G-1"]}, True), _page("https://b.in/about", 200)], "failures": [], "stats": {}}, None

    def render(urls, max_pages=8, budget_s=60, label="site", stop=None):
        a = time.time()
        time.sleep(1.0)
        span["chrome"] = (a, time.time())
        return {"pages": [_page("https://b.in/", 450, {"meta_pixel": ["1"]}, True), _page("https://b.in/pricing", 150)], "error": None, "notes": []}
    p.set(C, "_run_spider", spider)
    p.set(R, "render_site", render)
    t0 = time.time()
    r = C.crawl_site(["https://b.in/"], label="B", browser_alongside=True)
    took = time.time() - t0
    (s0, s1), (c0, c1) = span["static"], span["chrome"]
    assert c0 < s1 and s0 < c1 and took < 1.8, ("not side by side", span, took)
    urls = sorted(x["url"] for x in r["pages"])
    assert urls == ["https://b.in/", "https://b.in/about", "https://b.in/pricing"], urls  # one entry per page
    home = [x for x in r["pages"] if x["url"] == "https://b.in/"][0]
    assert home["word_count"] == 450 and set(home["tracking"]) == {"ga4", "meta_pixel"}, home  # fuller copy, tags from both
    assert r["method"] == "scrapy+selenium" and not r["gaps"], r


def test_a_hung_browser_does_not_hold_the_step(p):
    p.env("PCM_DEADLINE", str(int(time.time() + C.RESERVE_S + 4)))  # about 4s before the crawl must hand back
    closed = threading.Event()

    def render(urls, max_pages=8, budget_s=60, label="site", stop=None):
        closed.wait(120)  # a browser stuck on a page until it is closed
        return {"pages": [_page("https://b.in/offers", 120)], "error": None, "notes": []}
    p.set(C, "_run_spider", _static(_page("https://b.in/", 300, seed=True)))
    p.set(R, "render_site", render)
    p.set(R, "close_all", lambda wait_s=10: closed.set())
    t0 = time.time()
    r = C.crawl_site(["https://b.in/"], label="B", browser_alongside=True)
    assert time.time() - t0 < 10, time.time() - t0
    assert sorted(x["url"] for x in r["pages"]) == ["https://b.in/", "https://b.in/offers"], r["pages"]  # both readers' pages kept
    assert any("still reading at this step's time limit" in n for n in r["notes"]), r["notes"]


def test_static_pages_are_used_when_the_browser_reads_nothing(p):
    p.env("PCM_DEADLINE", None)
    p.set(C, "_run_spider", _static(_page("https://b.in/", 300, seed=True)))
    p.set(R, "render_site", lambda *a, **k: {"pages": [], "error": "Chrome is not installed", "notes": []})
    r = C.crawl_site(["https://b.in/"], label="B", browser_alongside=True)
    assert len(r["pages"]) == 1 and r["method"] == "scrapy" and not r["gaps"], r
    assert any("Chrome is not installed" in n for n in r["notes"]), r["notes"]


def test_apify_only_when_both_free_readers_read_nothing(p):
    p.env("PCM_DEADLINE", None)
    calls = []

    def apify(token, urls, max_pages=12, timeout_s=180):
        calls.append(urls)
        return [_page("https://b.in/", 100, seed=True)]
    p.set(A, "crawl_site_via_apify", apify)
    p.set(R, "render_site", lambda *a, **k: {"pages": [], "error": "bot wall", "notes": []})
    p.set(C, "_run_spider", _static(_page("https://b.in/", 300, seed=True)))
    C.crawl_site(["https://b.in/"], label="B", apify_token="t", browser_alongside=True)
    assert calls == [], "Apify must not run when the free crawl read the site"
    p.set(C, "_run_spider", _static())
    r = C.crawl_site(["https://b.in/"], label="B", apify_token="t", browser_alongside=True)
    assert len(calls) == 1 and r["method"] == "apify" and len(r["pages"]) == 1, (calls, r)


def test_other_steps_keep_the_browser_as_a_fallback(p):
    p.env("PCM_DEADLINE", None)
    opened = []
    p.set(C, "_run_spider", _static(_page("https://b.in/", 300, seed=True)))
    p.set(R, "render_site", lambda *a, **k: opened.append(1) or {"pages": [], "error": "x", "notes": []})
    C.crawl_site(["https://b.in/"], label="B", selenium=True)
    assert opened == [], "a static site with copy needs no browser outside the brand crawl"


if __name__ == "__main__":
    done = 0
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            p = Patch()
            try:
                fn(p)
            finally:
                p.restore()
            done += 1
            print("  ok  %s" % name)
    print("CRAWL PARALLEL OK — %d tests" % done)
