"""The competitor ad read: the advertiser's own Page first, keyword second, no fixed 150 ceiling. Apify is stubbed —
nothing is called or spent."""
import sys, os
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from pcm.competitors import sources as S
from pcm.competitors.analyze import analyze
import pcm.crawl.apify as A


def _ad(i, page, versions=1, active=True):
    return {"ad_archive_id": str(i), "page_name": page, "is_active": active, "start_date": 1790000000, "collation_count": versions,
            "publisher_platform": ["facebook", "instagram"], "snapshot": {"title": "Ride %d" % i, "body": "Book a test ride", "cta_text": "Book now", "link_url": "https://rival.in/x"}}


def test_facebook_pages_found_on_the_site():
    pages = [{"social": {"facebook": "https://www.facebook.com/RivalMotorcycles/"}}, {"social": {"facebook": "https://www.facebook.com/RivalMotorcycles"}},
             {"social": {"facebook": "https://www.facebook.com/sharer/sharer.php"}}, {"social": {"facebook": "https://facebook.com/groups/riders"}}, {"social": {}}]
    assert S.facebook_pages(pages, "Rival") == ["https://www.facebook.com/RivalMotorcycles"]
    assert S.facebook_pages([], "Rival", ["https://www.facebook.com/GivenInBrief"])[0] == "https://www.facebook.com/GivenInBrief"
    assert S.facebook_pages(None, "Rival") == []


def test_own_page_is_read_in_full_and_keyword_adds_other_pages(monkeypatch):
    calls = []

    def fake(token, actor, inp, timeout_s=240, max_items=300, memory_mb=None):
        calls.append(inp)
        url = inp["startUrls"][0]["url"]
        if inp.get("onlyTotal"):
            return [{"pageName": "Rival Motorcycles", "totalCount": 412}]
        if "ads/library" not in url:  # the Page itself: 180 ads, 300 creative versions
            return [_ad(i, "Rival Motorcycles", versions=3 if i < 60 else 1) for i in range(180)]
        # keyword: 10 already seen, 25 from dealers, 115 from unrelated advertisers
        return [_ad(i, "Rival Motorcycles") for i in range(10)] + [_ad(1000 + i, "Rival Pune Dealer") for i in range(25)] + [_ad(5000 + i, "Some Other Brand") for i in range(115)]
    monkeypatch.setattr(A, "run_actor", fake)
    rows, note, st = S.meta_via_apify("t", "Rival", "IN", "2026-05-28", 500, ["https://www.facebook.com/RivalMotorcycles"])
    assert len(rows) == 205, len(rows)                      # 180 own + 25 dealer, the 10 repeats kept once
    assert st["own_page_ads"] == 180 and st["other_page_ads"] == 25 and st["keyword_discarded"] == 115 and st["library_total"] == 412
    assert not st["capped"]
    assert sum(1 for r in rows if r["raw"]["page_role"] == "own page") == 180
    assert "412" in note and "180 ads read from its own Page" in note
    page_call = [c for c in calls if not c.get("onlyTotal") and "ads/library" not in c["startUrls"][0]["url"]][0]
    assert page_call["resultsLimit"] == 500 and page_call["onlyAdsNewerThan"] == "2026-05-28" and page_call["activeStatus"] == ""
    out = analyze({"ads": rows, "competitors": [{"name": "Rival", "url": "https://rival.in"}], "currency": "INR", "window": {"from": "2026-05-28", "to": "2026-11-28"}})
    comp = out["competitors"][0]
    assert comp["ads_observed"] == 205 and comp["creative_versions"] == 205 + 60 * 2 and comp["own_page_ads"] == 180
    assert out["totals"]["creative_versions"] == 325


def test_keyword_only_when_no_page_and_the_old_result_shape(monkeypatch):
    # What the old reader did: one keyword search capped at 150, most of it other advertisers → a handful of ads.
    def fake(token, actor, inp, timeout_s=240, max_items=300, memory_mb=None):
        return [_ad(i, "Rival Motorcycles") for i in range(14)] + [_ad(9000 + i, "Unrelated") for i in range(136)]
    monkeypatch.setattr(A, "run_actor", fake)
    rows, note, st = S.meta_via_apify("t", "Rival", "IN", "2026-05-28", 500, [])
    assert len(rows) == 14 and st["keyword_discarded"] == 136
    assert "was not identified" in note


def test_limit_reached_is_said(monkeypatch):
    def fake(token, actor, inp, timeout_s=240, max_items=300, memory_mb=None):
        if inp.get("onlyTotal"):
            return [{"total": 2400}]
        return [_ad(i, "Rival Motorcycles") for i in range(inp["resultsLimit"])] if "ads/library" not in inp["startUrls"][0]["url"] else []
    monkeypatch.setattr(A, "run_actor", fake)
    rows, note, st = S.meta_via_apify("t", "Rival", "IN", "2026-05-28", 200, ["https://www.facebook.com/RivalMotorcycles"])
    assert st["capped"] and len(rows) == 200 and "true number is higher" in note and st["library_total"] == 2400


def test_google_domain_and_advertiser_name(monkeypatch):
    def fake(token, actor, inp, timeout_s=240, max_items=300, memory_mb=None):
        if inp.get("domains"):
            return [{"creative_id": "CR%d" % i, "advertiser_id": "AR1", "advertiser_name": "Rival Motorcycles Pvt Ltd", "format": "text", "last_shown": "2026-11-20"} for i in range(40)]
        return [{"creative_id": "CR%d" % i, "advertiser_id": "AR1", "advertiser_name": "Rival Motorcycles Pvt Ltd", "format": "video", "last_shown": "2026-11-20"} for i in range(30, 90)] + \
               [{"creative_id": "ZZ%d" % i, "advertiser_id": "AR9", "advertiser_name": "Someone Else", "format": "image"} for i in range(20)]
    monkeypatch.setattr(A, "run_actor", fake)
    rows, note = S.google_via_apify("t", "Rival", "rival.in", "IN", "2026-05-28", "2026-11-28", 500)
    assert len(rows) == 90, len(rows)
    assert "40 creatives shown for rival.in" in note and "50 more from advertiser accounts" in note


def test_a_model_is_not_the_whole_maker(monkeypatch):
    assert S.focus_terms("TVS Ronin", "TVS Motor Company") == ["ronin"]
    assert S.focus_terms("Honda 350", "Honda BigWing India") == ["350"]
    assert S.focus_terms("Royal Enfield", "Royal Enfield") == []
    assert S.focus_terms("Harley Davidson", "Harley-Davidson India") == []
    assert S.focus_terms("TVS Ronin", "TVS Ronin Chennai") == []          # a dealer page named for the model
    assert S.focus_terms("Harley Davidson", "H-D of Mumbai") == []         # named differently, not a model of it

    def ad(i, title, body="", url="https://www.tvsmotor.com/x"):
        return {"ad_archive_id": str(i), "page_name": "TVS Motor Company", "is_active": True, "start_date": 1790000000,
                "snapshot": {"title": title, "body": body, "cta_text": "Book now", "link_url": url}}

    def fake(token, actor, inp, timeout_s=240, max_items=300, memory_mb=None):
        if inp.get("onlyTotal"):
            return [{"totalCount": 900}]
        if "ads/library" in inp["startUrls"][0]["url"]:
            return []
        return ([ad(i, "TVS RONIN — the unscripted ride") for i in range(30)] + [ad(100 + i, "Festive offer", url="https://www.tvsmotor.com/tvs-ronin/offers") for i in range(12)]
                + [ad(200 + i, "TVS Jupiter 125", "Scooter of the year") for i in range(140)] + [ad(400 + i, "TVS Apache RTR") for i in range(60)])
    monkeypatch.setattr(A, "run_actor", fake)
    rows, note, st = S.meta_via_apify("t", "TVS Ronin", "IN", "2026-09-01", 500, ["https://www.facebook.com/tvsmotorcompany"], "2026-11-11")
    assert len(rows) == 42, len(rows)                                      # named in the copy (30) or in the landing address (12)
    assert st["maker_other_ads"] == 200 and st["model_terms"] == ["ronin"]
    assert "200 other ads by the same advertiser" in note

    # Honda 350 through Google: only creatives that name a 350
    def gfake(token, actor, inp, timeout_s=240, max_items=300, memory_mb=None):
        if not inp.get("domains"):
            return []
        mk = lambda i, h, u: {"creative_id": "C%d" % i, "advertiser_id": "AR1", "advertiser_name": "Honda Motorcycle & Scooter India", "format": "text", "last_shown": "2026-11-01", "variations": [{"headline": h, "click_url": u}]}
        return [mk(i, "H'ness CB350 — book a test ride", "https://www.hondabigwing.in/cb350") for i in range(18)] + [mk(50 + i, "Activa 125", "https://www.honda2wheelersindia.com/activa") for i in range(70)]
    monkeypatch.setattr(A, "run_actor", gfake)
    rows, note = S.google_via_apify("t", "Honda 350", "hondabigwing.in", "IN", "2026-09-01", "2026-11-11", 500)
    assert len(rows) == 18 and "70 other creatives" in note


def test_the_brief_period_is_the_window(monkeypatch):
    from pcm import competitors as C
    seen = {}

    def fake(token, actor, inp, timeout_s=240, max_items=300, memory_mb=None):
        seen.setdefault(actor, []).append(inp)
        return []
    monkeypatch.setattr(A, "run_actor", fake)
    out = C.competitor_scan({"competitors": [{"name": "Royal Enfield"}], "geography": "India", "apify_token": "t", "from": "2026-09-01", "to": "2026-11-11", "selenium": False, "max_ads": 500})
    assert out["window"] == {"from": "2026-09-01", "to": "2026-11-11"}
    meta = [i for i in seen[S.META_ACTOR] if not i.get("onlyTotal")][0]
    assert meta["onlyAdsNewerThan"] == "2026-09-01" and meta["onlyAdsOlderThan"] == "2026-11-11"
    g = seen[S.GOOGLE_ACTOR][0]
    assert g["startDate"] == "2026-09-01" and g["endDate"] == "2026-11-11"
    assert any("still running" in x for x in out["coverage"]["gaps"])
    # No dates in the brief: the last six months, as before.
    out = C.competitor_scan({"competitors": [{"name": "Royal Enfield"}], "geography": "India", "apify_token": "t", "selenium": False})
    assert out["window"]["to"] == __import__("datetime").date.today().isoformat()


if __name__ == "__main__":
    class _MP:
        def __init__(self):
            self.undo = []

        def setattr(self, obj, name, val):
            self.undo.append((obj, name, getattr(obj, name)))
            setattr(obj, name, val)

        def restore(self):
            for o, n, v in reversed(self.undo):
                setattr(o, n, v)
    import inspect
    done = 0
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            mp = _MP()
            try:
                fn(mp) if inspect.signature(fn).parameters else fn()
            finally:
                mp.restore()
            done += 1
            print("  ok  %s" % name)
    print("COMPETITOR REACH OK — %d tests" % done)
