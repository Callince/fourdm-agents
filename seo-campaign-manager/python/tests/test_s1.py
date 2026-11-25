"""S1 demo first-party generator. No network.  cd python && ../.venv/bin/python -m unittest tests.test_s1"""
import datetime, json, os, shutil, tempfile, unittest

from scm import demoworld as dw
from scm import demofirst


def load(path):
    rows = []
    with open(path) as f:
        for line in f:
            chunk = json.loads(line)
            assert len(chunk) <= demofirst.CHUNK
            rows.extend(chunk)
    return rows


class DemoFirst(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.mkdtemp(prefix="scm-s1-")
        cls.today = datetime.date(2026, 11, 17)
        cls.out = demofirst.generate({"out_dir": cls.dir, "today": cls.today.isoformat(), "days": 200})
        cls.t = dict((k, load(p)) for k, p in cls.out["files"].items())

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.dir, ignore_errors=True)

    def test_deterministic(self):
        d2 = tempfile.mkdtemp(prefix="scm-s1b-")
        try:
            again = demofirst.generate({"out_dir": d2, "today": self.today.isoformat(), "days": 200})
            self.assertEqual(again["counts"], self.out["counts"])
            self.assertEqual(again["totals"], self.out["totals"])
            self.assertEqual(load(again["files"]["gsc_rows"]), self.t["gsc_rows"])
        finally:
            shutil.rmtree(d2, ignore_errors=True)

    def test_positions_come_from_demoworld(self):
        kw = [k for k in dw.keywords() if k["keyword"] == "electric scooter charging"][0]
        for ago in (5, 40, 100):
            day = (self.today - datetime.timedelta(days=ago)).isoformat()
            rows = [r for r in self.t["gsc_rows"] if r["date"] == day and r["query"] == kw["keyword"] and r["search_type"] == "web" and r["page"].endswith("/charging")]
            self.assertTrue(rows, day)
            imp = sum(r["impressions"] for r in rows)
            pos = sum(r["position"] * r["impressions"] for r in rows) / imp
            self.assertLess(abs(pos - dw.position(dw.DOMAIN, kw, ago)), 0.8)

    def test_every_day_and_detail_window(self):
        days = sorted(set(r["date"] for r in self.t["gsc_rows"] if r["search_type"] == "web"))
        first, last = datetime.date.fromisoformat(days[0]), datetime.date.fromisoformat(days[-1])
        self.assertEqual(last, self.today - datetime.timedelta(days=2))
        self.assertEqual(len(days), (last - first).days + 1)
        detail = self.out["detail_from"]
        self.assertTrue(all(r["device"] and r["country"] for r in self.t["gsc_rows"] if r["search_type"] == "web" and r["date"] >= detail))
        self.assertTrue(all(not r["device"] and not r["country"] for r in self.t["gsc_rows"] if r["date"] < detail))
        self.assertTrue(all(not r["city"] for r in self.t["ga4_rows"] if r["date"] < detail))
        self.assertEqual(set(r["city"] for r in self.t["ga4_rows"] if r["city"]) & set(dw.CITIES), set(dw.CITIES))

    def test_clicks_never_exceed_impressions(self):
        self.assertTrue(all(0 <= r["clicks"] <= r["impressions"] for r in self.t["gsc_rows"]))
        self.assertTrue(all(r["key_events"] <= r["sessions"] and r["engaged_sessions"] <= r["sessions"] for r in self.t["ga4_rows"]))

    def test_page_totals_exceed_query_rows(self):
        q = sum(r["clicks"] for r in self.t["gsc_rows"] if r["search_type"] == "web")
        p = sum(r["clicks"] for r in self.t["gsc_page_totals"])
        self.assertTrue(0.05 < 1 - q / float(p) < 0.2)

    def test_hourly_week_has_one_grain_per_date(self):
        hourly = set(r["date"] for r in self.t["ga4_rows"] if r["hour"] is not None)
        daily = set(r["date"] for r in self.t["ga4_rows"] if r["hour"] is None)
        self.assertEqual(len(hourly), demofirst.HOURLY_DAYS)
        self.assertFalse(hourly & daily)

    def test_key_event_reconciles(self):
        rows = sum(r["key_events"] for r in self.t["ga4_rows"])
        pages = sum(r["key_events"] for r in self.t["ga4_pages"])
        events = sum(r["count"] for r in self.t["ga4_events"] if r["event_name"] == demofirst.KEY_EVENT)
        self.assertTrue(rows > 0)
        self.assertEqual(rows, pages)
        self.assertEqual(rows, events)
        self.assertTrue(all(r["is_key_event"] == (r["event_name"] == demofirst.KEY_EVENT) for r in self.t["ga4_events"]))

    def test_paths(self):
        p = self.t["ga4_paths"]
        for landing in set(r["landing_page"] for r in p):
            step1 = [r for r in p if r["landing_page"] == landing and r["step"] == 1]
            self.assertTrue(all(r["from_page"] == landing for r in step1))
        dead = [r for r in p if r["landing_page"] == "/guides/ev-subsidy" and r["step"] == 1]
        self.assertGreater([r for r in dead if r["to_page"] == "(exit)"][0]["sessions"] / float(sum(r["sessions"] for r in dead)), 0.9)
        self.assertTrue(all(r["conversions"] <= r["sessions"] for r in p))
        self.assertGreater(demofirst.conv_after("/s2/price"), demofirst.conv_after("/guides/ev-subsidy"))

    def test_ai_referrals_grow(self):
        ai = [r for r in self.t["ga4_rows"] if r["source_medium"].split(" ")[0] in ("chatgpt.com", "perplexity.ai", "gemini.google.com", "copilot.microsoft.com", "claude.ai")]
        mid = (self.today - datetime.timedelta(days=100)).isoformat()
        old = sum(r["sessions"] for r in ai if r["date"] < mid)
        new = sum(r["sessions"] for r in ai if r["date"] >= mid)
        self.assertTrue(new > old > 0)


if __name__ == "__main__":
    unittest.main()
