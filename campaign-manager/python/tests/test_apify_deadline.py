"""Apify runs fit inside the Python step's time limit (PCM_DEADLINE). The network is faked — nothing is called or spent."""
import sys, os, threading, time
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import pcm.crawl.apify as A
from pcm.competitors import sources as S


class _Resp:
    def __init__(self, code, body):
        self.status_code, self._b = code, body

    def json(self):
        return self._b


class FakeRequests:
    """Answers like api.apify.com: start → run, poll → status, dataset → items."""
    def __init__(self, status="SUCCEEDED", start=None, items=None):
        self.status, self.start, self.items = status, list(start or []), items if items is not None else [{"x": 1}, {"x": 2}]
        self.posts, self.live, self.peak, self.lock = [], 0, 0, threading.Lock()

    def post(self, url, params=None, json=None, headers=None, timeout=None):
        if url.endswith("/abort"):
            return _Resp(200, {})
        self.posts.append(dict(params or {}))
        if self.start:
            code, msg = self.start.pop(0)
            return _Resp(code, {"error": {"message": msg}})
        with self.lock:
            self.live += 1
            self.peak = max(self.peak, self.live)
        return _Resp(201, {"data": {"id": "run1", "defaultDatasetId": "ds1", "status": "RUNNING"}})

    def get(self, url, params=None, headers=None, timeout=None):
        if "/datasets/" in url:
            return _Resp(200, self.items)
        time.sleep(0.05)
        with self.lock:
            self.live -= 1
        return _Resp(200, {"data": {"status": self.status}})


def _use(monkeypatch, fake, left=None):
    monkeypatch.setitem(sys.modules, "requests", fake)
    monkeypatch.setattr(A, "time", type("T", (), {"time": staticmethod(time.time), "sleep": staticmethod(lambda s: None)}))
    if left is None:
        monkeypatch.delenv("PCM_DEADLINE")
    else:
        monkeypatch.setenv("PCM_DEADLINE", str(int(time.time() + left)))


def test_no_run_is_started_without_time_for_it(monkeypatch):
    f = FakeRequests()
    _use(monkeypatch, f, left=100)
    try:
        A.run_actor("t", S.META_ACTOR, {}, timeout_s=690)
        assert False, "should not start"
    except A.ApifyError as e:
        assert "was not started" in str(e) and "time limit" in str(e), e
    assert f.posts == []


def test_a_run_is_shortened_to_fit(monkeypatch):
    f = FakeRequests()
    _use(monkeypatch, f, left=400)
    items = A.run_actor("t", S.META_ACTOR, {}, timeout_s=690)
    assert len(items) == 2
    assert 330 <= f.posts[0]["timeout"] <= 340, f.posts[0]


def test_no_deadline_keeps_the_asked_length(monkeypatch):
    f = FakeRequests()
    _use(monkeypatch, f)
    A.run_actor("t", S.META_ACTOR, {}, timeout_s=690)
    assert f.posts[0]["timeout"] == 690


def test_a_run_that_hits_its_limit_still_returns_what_it_read(monkeypatch):
    f = FakeRequests(status="TIMED-OUT")
    _use(monkeypatch, f, left=3000)
    assert len(A.run_actor("t", S.META_ACTOR, {}, timeout_s=200)) == 2


def test_busy_memory_waits_instead_of_failing(monkeypatch):
    f = FakeRequests(start=[(402, "By launching this job you will exceed the memory limit of 8192MB for all your Actor runs")] * 2)
    _use(monkeypatch, f, left=3000)
    assert len(A.run_actor("t", S.META_ACTOR, {}, timeout_s=200)) == 2
    assert len(f.posts) == 3


def test_out_of_credit_says_what_apify_said(monkeypatch):
    f = FakeRequests(start=[(402, "You have exceeded your monthly usage limit")])
    _use(monkeypatch, f, left=3000)
    try:
        A.run_actor("t", S.META_ACTOR, {}, timeout_s=200)
        assert False
    except A.ApifyError as e:
        assert "monthly usage limit" in str(e), e


def test_only_a_few_runs_at_once(monkeypatch):
    f = FakeRequests()
    _use(monkeypatch, f, left=3000)
    th = [threading.Thread(target=A.run_actor, args=("t", S.META_ACTOR, {}), kwargs={"timeout_s": 200}) for _ in range(8)]
    for t in th:
        t.start()
    for t in th:
        t.join(10)
    assert len(f.posts) == 8 and f.peak <= A.MAX_PARALLEL, (len(f.posts), f.peak)


def test_one_page_not_read_keeps_the_rest(monkeypatch):
    def fake(token, actor, inp, timeout_s=240, max_items=300, memory_mb=None):
        if inp.get("onlyTotal"):
            return []
        if "ads/library" in inp["startUrls"][0]["url"]:
            return [{"ad_archive_id": "9", "page_name": "Rival Dealer", "snapshot": {"title": "x"}}]
        raise A.ApifyError("%s was not started — this step had only 50s left before its time limit" % actor)
    monkeypatch.setattr(A, "run_actor", fake)
    rows, note, st = S.meta_via_apify("t", "Rival", "IN", "2026-05-28", 500, ["https://www.facebook.com/Rival"])
    assert len(rows) == 1 and "was not read" in note, note

    def gfake(token, actor, inp, timeout_s=240, max_items=300, memory_mb=None):
        if inp.get("domains"):
            raise A.ApifyError("not started")
        return [{"creative_id": "C1", "advertiser_id": "A1", "advertiser_name": "Rival Motors"}]
    monkeypatch.setattr(A, "run_actor", gfake)
    rows, note = S.google_via_apify("t", "Rival", "rival.in", "IN", "2026-05-28", "2026-11-28", 500)
    assert len(rows) == 1 and "the search for rival.in failed" in note, note


def test_the_scan_returns_inside_its_time_limit(monkeypatch):
    from pcm import competitors as C
    monkeypatch.setenv("PCM_DEADLINE", str(int(time.time() + 100)))  # too little left for any run

    def fake(token, actor, inp, timeout_s=240, max_items=300, memory_mb=None):
        A._budget(actor, timeout_s)
        return []
    monkeypatch.setattr(A, "run_actor", fake)
    t0 = time.time()
    out = C.competitor_scan({"competitors": [{"name": "Rival A"}, {"name": "Rival B"}, {"name": "Rival C"}, {"name": "Rival D"}], "geography": "India", "apify_token": "t", "selenium": False})
    assert time.time() - t0 < 30
    gaps = " ".join(out["coverage"]["gaps"])
    assert gaps.count("was not started") >= 8, gaps                  # Meta + Google for each of the 4, each said plainly


if __name__ == "__main__":
    class _MP:
        def __init__(self):
            self.undo = []

        def setattr(self, obj, name, val):
            self.undo.append(("a", obj, name, getattr(obj, name)))
            setattr(obj, name, val)

        def setitem(self, d, k, v):
            self.undo.append(("i", d, k, d.get(k)))
            d[k] = v

        def setenv(self, k, v):
            self.undo.append(("i", os.environ, k, os.environ.get(k)))
            os.environ[k] = v

        def delenv(self, k):
            self.undo.append(("i", os.environ, k, os.environ.get(k)))
            os.environ.pop(k, None)

        def restore(self):
            for kind, o, n, v in reversed(self.undo):
                if kind == "a":
                    setattr(o, n, v)
                elif v is None:
                    o.pop(n, None)
                else:
                    o[n] = v
    done = 0
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            mp = _MP()
            try:
                fn(mp)
            finally:
                mp.restore()
            done += 1
            print("  ok  %s" % name)
    print("APIFY DEADLINE OK — %d tests" % done)
