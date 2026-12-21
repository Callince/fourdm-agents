"""Brand connect score: anchors, monotonicity, missing pillars, re-weighting. No network, deterministic."""
import datetime
import unittest

from bmm.brandscore import anchor_score, percentile_score, signal_score, compute, band_of, MIN_WINDOWS


def _rows(days, start="2026-01-01", **series):
    d0 = datetime.date.fromisoformat(start)
    out = []
    for i in range(days):
        d = (d0 + datetime.timedelta(days=i)).isoformat()
        for k, v in series.items():
            out.append((d, k, v(i) if callable(v) else v))
    return out


class BrandScoreTest(unittest.TestCase):
    def test_anchor_exact(self):
        # engaged-session rate: 30% -> 0, 70% -> 100, linear, clipped
        self.assertEqual(anchor_score(0.30, 0.30, 0.70), 0.0)
        self.assertEqual(anchor_score(0.70, 0.30, 0.70), 100.0)
        self.assertAlmostEqual(anchor_score(0.50, 0.30, 0.70), 50.0)
        self.assertAlmostEqual(anchor_score(0.40, 0.30, 0.70), 25.0)
        self.assertEqual(anchor_score(0.10, 0.30, 0.70), 0.0)
        self.assertEqual(anchor_score(0.95, 0.30, 0.70), 100.0)
        self.assertIsNone(anchor_score(None, 0.30, 0.70))

    def test_percentile_winsorised_and_needs_history(self):
        self.assertIsNone(percentile_score(1.0, [1.0] * (MIN_WINDOWS - 1)))
        d = list(range(10))
        self.assertEqual(percentile_score(9, d), 95.0)   # top of its own history is capped at 95
        self.assertEqual(percentile_score(0, d), 5.0)    # bottom is floored at 5
        self.assertAlmostEqual(percentile_score(5, d), 55.0)

    def test_blend_and_anchor_only(self):
        s, a, p = signal_score(0.50, 0.30, 0.70, None)
        self.assertAlmostEqual(s, 50.0)
        self.assertAlmostEqual(a, 50.0)
        self.assertIsNone(p)
        s, a, p = signal_score(0.50, 0.30, 0.70, [0.1 * i for i in range(10)])
        self.assertAlmostEqual(s, 0.5 * a + 0.5 * p)

    def test_hand_computed_case(self):
        # 14 days, sessions 100 a day, 50 engaged, 6000 s, 250 views, 3 key events: too little history -> anchor only.
        rows = _rows(14, sessions=100, engaged_sessions=50, engagement_seconds=6000, views=250, key_events=3)
        r = compute({"rows": rows, "period": {"from": "2026-01-01", "to": "2026-01-14"}, "compare": None, "n_boot": 50})
        p = {x["key"]: x for x in r["period"]["pillars"]}
        sig = {s["key"]: s for s in p["engagement"]["signals"]}
        self.assertAlmostEqual(sig["engaged_rate"]["score"], 50.0)                    # (0.5-0.3)/0.4
        self.assertAlmostEqual(sig["secs_per_session"]["score"], 40.0)                # (60-20)/100
        self.assertAlmostEqual(sig["pages_per_session"]["score"], (2.5 - 1.2) / 2.8 * 100)
        self.assertEqual(sig["engaged_rate"]["blend"], "anchor only")
        eng = (50.0 + 40.0 + (2.5 - 1.2) / 2.8 * 100) / 3
        self.assertAlmostEqual(p["engagement"]["score"], eng)
        intent = (0.03 - 0.005) / 0.045 * 100
        self.assertAlmostEqual(p["intent"]["score"], intent)
        # only engagement (0.20) and intent (0.20) exist: composite is their re-weighted mean, coverage 0.40
        self.assertAlmostEqual(r["period"]["coverage"], 0.40)
        self.assertAlmostEqual(r["period"]["score"], (eng + intent) / 2)
        for k in ("reach", "recall", "loyalty", "advocacy"):
            self.assertIsNone(p[k]["score"])
            self.assertTrue(p[k]["reason"])
        self.assertTrue(0 <= r["period"]["score"] <= 100)
        self.assertTrue(any("Reach is not available" in g for g in r["gaps"]))

    def test_monotonic(self):
        def run(engaged):
            rows = _rows(120, sessions=100, engaged_sessions=lambda i: 40 + (i % 7), engagement_seconds=5000, views=220, key_events=2)
            rows = [(d, m, (engaged if (m == "engaged_sessions" and d >= "2026-04-03") else v)) for d, m, v in rows]
            r = compute({"rows": rows, "period": {"from": "2026-04-03", "to": "2026-04-30"}, "compare": {"from": "2026-03-06", "to": "2026-04-02"}, "n_boot": 40})
            return {x["key"]: x for x in r["period"]["pillars"]}["engagement"]["score"], r
        lo, _ = run(45)
        hi, r = run(65)
        self.assertGreater(hi, lo)
        # a history of 28-day windows exists here, so the blend is used
        sig = {s["key"]: s for s in {x["key"]: x for x in r["period"]["pillars"]}["engagement"]["signals"]}
        self.assertEqual(sig["engaged_rate"]["blend"], "50% anchor + 50% own history")
        self.assertIsNotNone(r["compare"]["score"])
        self.assertIsNotNone(r["moved"])
        self.assertAlmostEqual(sum(s["contribution"] for s in r["moved"]["steps"]) + r["moved"]["other"], r["moved"]["delta"])

    def test_external_reach_and_interval(self):
        rows = _rows(60, sessions=lambda i: 100 + i % 5, engaged_sessions=lambda i: 50 + i % 3, engagement_seconds=6000, views=250, key_events=lambda i: 2 + i % 2,
                     users=80, new_users=50, direct_sessions=20)
        ext = {"now": {"fill": {"value": 0.30, "basis": "estimated", "note": ""}}}
        r = compute({"rows": rows, "period": {"from": "2026-02-01", "to": "2026-02-28"}, "compare": None, "external": ext, "n_boot": 60, "history": "weekly"})
        p = {x["key"]: x for x in r["period"]["pillars"]}
        self.assertAlmostEqual(p["reach"]["score"], 50.0)      # 0.30 of a 0-0.60 anchor
        self.assertEqual(p["reach"]["basis"], "estimated")
        self.assertIsNone(p["advocacy"]["score"])
        self.assertAlmostEqual(r["period"]["coverage"], 0.90)
        self.assertLessEqual(r["period"]["low"], r["period"]["score"])
        self.assertGreaterEqual(r["period"]["high"], r["period"]["score"])
        self.assertTrue(len(r["history"]) >= 4)
        self.assertEqual(band_of(81), "Strong connect")
        self.assertEqual(band_of(60), "Building")
        self.assertEqual(band_of(39.9), "Weak")

    def test_empty(self):
        r = compute({"rows": [], "period": {"from": "2026-02-01", "to": "2026-02-28"}, "compare": None})
        self.assertIsNone(r["period"]["score"])
        self.assertEqual(r["period"]["coverage"], 0.0)
        self.assertTrue(all(p["score"] is None and p["reason"] for p in r["period"]["pillars"]))


if __name__ == "__main__":
    unittest.main()
