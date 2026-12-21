"""Narratives: verdicts against the rest of the platform and stage, minimum samples, fatigue."""
import datetime
import unittest

from bmm import narratives as N

D0 = datetime.date(2026, 6, 1)


def rows(theme, cvr, days=30, clicks=400, imps=20000, platform="meta", stage="conversion", spend=5000.0, views=0.0):
    out = []
    for i in range(days):
        wob = 1 + ((i % 5) - 2) * 0.04
        out.append({"theme": theme, "platform": platform, "stage": stage, "date": (D0 + datetime.timedelta(days=i)).isoformat(), "spend": spend, "impressions": imps, "clicks": clicks,
                    "link_clicks": clicks, "conversions": round(clicks * cvr * wob), "video_views": views, "engagements": clicks * 2})
    return out


def cell(out, key, platform="meta"):
    return next(c for c in out["theme"]["cells"] if c["key"] == key and c["platform"] == platform)


class Verdicts(unittest.TestCase):
    def test_flip(self):
        good = cell(N.verdicts({"rows": rows("a", 0.08) + rows("b", 0.04), "fatigue": False}), "a")
        bad = cell(N.verdicts({"rows": rows("a", 0.02) + rows("b", 0.04), "fatigue": False}), "a")
        self.assertEqual(good["verdict"], "working")
        self.assertEqual(bad["verdict"], "not_working")
        self.assertEqual(good["lead"]["metric"], "cvr")
        self.assertGreater(good["lead"]["low"], 0)
        self.assertLess(bad["lead"]["high"], 0)
        self.assertAlmostEqual(good["lead"]["delta"], 1.0, delta=0.08)
        self.assertEqual(good["metrics"]["cpa"]["outcome"], "better")          # a lower cost is better
        self.assertLess(good["metrics"]["cpa"]["delta"], 0)

    def test_no_difference_is_not_a_win(self):
        c = cell(N.verdicts({"rows": rows("a", 0.04) + rows("b", 0.04), "fatigue": False}), "a")
        self.assertEqual(c["verdict"], "mixed")
        self.assertIn("No clear difference", c["reason"])

    def test_thin(self):
        small = [dict(r, impressions=300, clicks=6, conversions=1, spend=50.0) for r in rows("a", 0.1, days=5)]
        c = cell(N.verdicts({"rows": small + rows("b", 0.04), "fatigue": False}), "a")
        self.assertEqual(c["verdict"], "thin")
        self.assertEqual(c["metrics"]["cvr"]["outcome"], "thin")
        alone = cell(N.verdicts({"rows": rows("a", 0.08), "fatigue": False}), "a")
        self.assertEqual(alone["verdict"], "thin")
        self.assertIn("No other narrative", alone["reason"])

    def test_compared_inside_the_platform_and_stage_only(self):
        r = rows("a", 0.08) + rows("b", 0.04) + rows("a", 0.02, platform="google_ads") + rows("b", 0.04, platform="google_ads") + rows("c", 0.5, stage="retargeting")
        out = N.verdicts({"rows": r, "fatigue": False})
        self.assertEqual(cell(out, "a", "meta")["verdict"], "working")
        self.assertEqual(cell(out, "a", "google_ads")["verdict"], "not_working")
        self.assertEqual(cell(out, "c")["verdict"], "thin")                      # alone in its stage
        self.assertTrue(N.demo_check({"cells": out["theme"]["cells"]})["ok"])
        self.assertFalse(N.demo_check({"cells": [{"key": "a", "platform": "meta", "verdict": "working"}]})["ok"])

    def test_stage_decides_the_metric(self):
        aw = rows("a", 0.0, stage="awareness", views=8000.0) + rows("b", 0.0, stage="awareness", views=4000.0)
        c = cell(N.verdicts({"rows": aw, "fatigue": False}), "a")
        self.assertEqual(c["primary"], ["view_rate", "engagement_rate"])
        self.assertEqual(c["metrics"]["view_rate"]["outcome"], "better")
        self.assertEqual(c["verdict"], "working")                                # view rate better, engagement similar
        self.assertEqual(N.stage_verdict(["better", "worse"]), "mixed")
        self.assertEqual(N.stage_verdict(["thin", "thin"]), "thin")
        self.assertEqual(N.stage_verdict(["worse", "thin"]), "not_working")

    def test_totals_add_up(self):
        r = rows("a", 0.08) + rows("b", 0.04) + rows("a", 0.03, stage="awareness", views=100.0)
        out = N.verdicts({"rows": r, "fatigue": False})
        self.assertAlmostEqual(sum(c["totals"]["spend"] for c in out["theme"]["cells"]), sum(x["spend"] for x in r))
        a = cell(out, "a")
        self.assertEqual(len(a["stages"]), 2)


class Fatigue(unittest.TestCase):
    def weeks(self, ctrs, imps=50000):
        return [{"week": (D0 + datetime.timedelta(days=7 * i)).isoformat(), "impressions": imps, "clicks": imps * c} for i, c in enumerate(ctrs)]

    def test_statuses(self):
        self.assertEqual(N.fatigue_of(self.weeks([0.030, 0.028, 0.027, 0.025, 0.023, 0.022, 0.020, 0.019]))["status"], "fatiguing")
        self.assertEqual(N.fatigue_of(self.weeks([0.020, 0.021, 0.020, 0.019, 0.020, 0.021, 0.020, 0.020]))["status"], "steady")
        self.assertEqual(N.fatigue_of(self.weeks([0.010, 0.012, 0.013, 0.015, 0.016, 0.018, 0.020]))["status"], "improving")
        self.assertEqual(N.fatigue_of(self.weeks([0.03, 0.02, 0.01]))["status"], "thin")
        self.assertEqual(N.fatigue_of(self.weeks([0.03, 0.028, 0.026, 0.024, 0.022, 0.02, 0.018], imps=200))["status"], "thin")
        f = N.fatigue_of(self.weeks([0.030, 0.028, 0.027, 0.025, 0.023, 0.022, 0.020, 0.019]))
        self.assertLess(f["high"], 0)
        self.assertAlmostEqual(f["change"], -0.37, delta=0.05)

    def test_command(self):
        r = []
        for w, ctr in enumerate([0.030, 0.028, 0.027, 0.025, 0.023, 0.022, 0.020, 0.019]):
            for d in range(7):
                r.append({"theme": "a", "platform": "meta", "stage": "consideration", "date": (D0 + datetime.timedelta(days=7 * w + d)).isoformat(), "impressions": 10000, "clicks": 10000 * ctr})
        out = N.fatigue({"rows": r})["fatigue"]["a"]
        self.assertEqual(out["status"], "fatiguing")
        self.assertEqual(out["platforms"]["meta"]["status"], "fatiguing")
        self.assertEqual(len(out["weeks"]), 8)


if __name__ == "__main__":
    unittest.main()
