"""Slice B1 — the performance statistics commands. No network, deterministic."""
import math
import os
import tempfile
import unittest

from bmm.perf import COMMANDS, MIN, concentration, export_xlsx, significance, trend


class Significance(unittest.TestCase):
    def test_ctr_clear_difference(self):
        rows = [{"key": "a", "label": "A", "impressions": 100000, "clicks": 2000, "conversions": 0, "spend": 1},
                {"key": "b", "label": "B", "impressions": 100000, "clicks": 1000, "conversions": 0, "spend": 1}]
        out = significance({"rows": rows, "metric": "ctr"})
        a, b = out["rows"]
        self.assertAlmostEqual(a["value"], 0.02)
        self.assertAlmostEqual(a["rest_value"], 0.01)
        self.assertAlmostEqual(a["diff"], 0.01)
        self.assertTrue(a["low"] > 0 and a["high"] > a["low"])
        self.assertEqual((a["verdict"], b["verdict"]), ("better", "worse"))
        self.assertTrue(a["significant"] and a["sample_ok"])
        self.assertEqual(out["minimums"], MIN["ctr"])
        self.assertIn("Wilson", out["method"])

    def test_ctr_no_real_difference_and_thin(self):
        rows = [{"key": "a", "impressions": 50000, "clicks": 500}, {"key": "b", "impressions": 50000, "clicks": 505}, {"key": "c", "impressions": 300, "clicks": 9}]
        out = {r["key"]: r for r in significance({"rows": rows, "metric": "ctr"})["rows"]}
        self.assertEqual(out["a"]["verdict"], "same")
        self.assertFalse(out["a"]["significant"])
        self.assertTrue(out["a"]["low"] < 0 < out["a"]["high"])
        self.assertEqual(out["c"]["verdict"], "thin")
        self.assertFalse(out["c"]["sample_ok"])
        self.assertIsNone(out["c"]["significant"])

    def test_zero_denominator_is_none(self):
        out = significance({"rows": [{"key": "a", "impressions": 0, "clicks": 0}, {"key": "b", "impressions": 0, "clicks": 0}], "metric": "ctr"})
        self.assertIsNone(out["rows"][0]["value"])
        self.assertEqual(out["rows"][0]["verdict"], "thin")

    def test_cvr(self):
        rows = [{"key": "a", "clicks": 5000, "conversions": 400}, {"key": "b", "clicks": 5000, "conversions": 200}]
        a = significance({"rows": rows, "metric": "cvr"})["rows"][0]
        self.assertAlmostEqual(a["value"], 0.08)
        self.assertEqual(a["verdict"], "better")

    def test_cpa_poisson_lower_is_better(self):
        rows = [{"key": "cheap", "spend": 100000, "conversions": 400}, {"key": "dear", "spend": 100000, "conversions": 100}, {"key": "tiny", "spend": 900, "conversions": 2}]
        res = significance({"rows": rows, "metric": "cpa"})
        out = {r["key"]: r for r in res["rows"]}
        self.assertAlmostEqual(out["cheap"]["value"], 250.0)
        self.assertEqual(out["cheap"]["verdict"], "better")
        self.assertEqual(out["dear"]["verdict"], "worse")
        self.assertTrue(out["dear"]["rel_diff"] > 0 and out["dear"]["low"] > 0)
        self.assertEqual(out["tiny"]["verdict"], "thin")
        self.assertIn("Poisson", res["method"])

    def test_cpa_bootstrap_over_days(self):
        daily = []
        for d in range(40):
            date = "2026-06-%02d" % (d + 1) if d < 30 else "2026-07-%02d" % (d - 29)
            daily.append({"key": "a", "date": date, "spend": 1000 + (d % 5) * 10, "conversions": 10 + d % 3})
            daily.append({"key": "b", "date": date, "spend": 1000 + (d % 4) * 10, "conversions": 4 + d % 2})
        rows = [{"key": k, "spend": sum(x["spend"] for x in daily if x["key"] == k), "conversions": sum(x["conversions"] for x in daily if x["key"] == k)} for k in ("a", "b")]
        res = significance({"rows": rows, "metric": "cpa", "daily": daily})
        out = {r["key"]: r for r in res["rows"]}
        self.assertEqual(out["a"]["verdict"], "better")
        self.assertEqual(out["b"]["verdict"], "worse")
        self.assertTrue(out["b"]["low"] > 0)
        self.assertIn("bootstrap", res["method"])
        again = significance({"rows": rows, "metric": "cpa", "daily": daily})
        self.assertEqual(res, again)

    def test_single_row_and_bad_metric(self):
        out = significance({"rows": [{"key": "a", "impressions": 99999, "clicks": 999}], "metric": "ctr"})
        self.assertEqual(out["rows"][0]["verdict"], "thin")
        with self.assertRaises(ValueError):
            significance({"rows": [], "metric": "roas"})


class Trend(unittest.TestCase):
    def _rows(self, n=60, slope=10.0, spike_at=None):
        rows = []
        for i in range(n):
            wk = [0, 20, 10, -10, -20, 30, -30][i % 7]
            spend = 1000 + slope * i + wk
            if spike_at == i:
                spend += 2500
            rows.append({"date": "2026-%02d-%02d" % (6 + i // 30, 1 + i % 30), "spend": spend, "impressions": 100000, "clicks": 1000 + i, "conversions": 50})
        return rows

    def test_direction_and_anomaly(self):
        out = {m["metric"]: m for m in trend({"rows": self._rows(spike_at=33)})["metrics"]}
        self.assertEqual(out["spend"]["direction"], "up")
        self.assertTrue(9 < out["spend"]["slope"] < 11)
        self.assertTrue(out["spend"]["slope_low"] > 0)
        self.assertEqual([a["date"] for a in out["spend"]["anomalies"]][:1], ["2026-07-04"])
        self.assertEqual(out["spend"]["anomalies"][0]["direction"], "high")
        self.assertTrue(2000 < out["spend"]["anomalies"][0]["size"] < 3000)
        self.assertEqual(out["impressions"]["direction"], "flat")
        self.assertEqual(out["conversions"]["anomalies"], [])
        self.assertEqual(out["cpa"]["direction"], "up")

    def test_flat_and_thin(self):
        out = {m["metric"]: m for m in trend({"rows": self._rows(slope=0)})["metrics"]}
        self.assertEqual(out["spend"]["direction"], "flat")
        thin = trend({"rows": self._rows(n=9)})
        self.assertTrue(all(m["direction"] == "thin" for m in thin["metrics"]))
        self.assertEqual(thin["min_days"], 14)
        self.assertEqual(trend({"rows": []})["metrics"][0]["direction"], "thin")

    def test_zero_denominator_days_are_skipped(self):
        rows = self._rows(n=30)
        for r in rows[:20]:
            r["conversions"] = 0
        out = {m["metric"]: m for m in trend({"rows": rows})["metrics"]}
        self.assertEqual(out["cpa"]["direction"], "thin")
        self.assertEqual(out["cpa"]["n"], 10)


class Concentration(unittest.TestCase):
    def test_shares(self):
        out = concentration({"rows": [{"key": "a", "spend": 50}, {"key": "b", "spend": 30}, {"key": "c", "spend": 20}, {"key": "z", "spend": 0}]})
        self.assertEqual(out["n"], 3)
        self.assertAlmostEqual(out["top1_share"], 0.5)
        self.assertAlmostEqual(out["top3_share"], 1.0)
        self.assertAlmostEqual(out["hhi"], 0.38)
        self.assertAlmostEqual(out["effective_n"], 1 / 0.38)
        self.assertEqual(out["level"], "concentrated")
        self.assertEqual(out["top"][0]["key"], "a")

    def test_spread_and_empty(self):
        out = concentration({"rows": [{"key": str(i), "spend": 10} for i in range(10)]})
        self.assertAlmostEqual(out["effective_n"], 10.0)
        self.assertEqual(out["level"], "spread")
        empty = concentration({"rows": []})
        self.assertIsNone(empty["hhi"])
        self.assertEqual(empty["level"], "thin")


class Export(unittest.TestCase):
    def test_workbook(self):
        import openpyxl
        path = os.path.join(tempfile.mkdtemp(), "t.xlsx")
        try:
            out = export_xlsx({"path": path, "title": "By platform", "subtitle": "1 Jun – 30 Nov", "currency": "INR",
                               "columns": [{"key": "label", "label": "Platform", "unit": "text"}, {"key": "spend", "label": "Spend", "unit": "money"}, {"key": "ctr", "label": "CTR", "unit": "pct"}],
                               "rows": [{"label": "Meta Ads", "spend": 1234.5, "ctr": 0.0123}, {"label": "Google Ads", "spend": 10, "ctr": None}], "total": {"label": "Total", "spend": 1244.5, "ctr": 0.01}, "notes": ["a note"]})
            self.assertEqual(out["rows"], 2)
            ws = openpyxl.load_workbook(path)["Table"]
            self.assertEqual(ws["A1"].value, "By platform")
            self.assertEqual(ws["A5"].value, "Meta Ads")
            self.assertAlmostEqual(ws["B5"].value, 1234.5)
            self.assertEqual(ws["C6"].value, "—")
            self.assertEqual(ws["A7"].value, "Total")
        finally:
            os.remove(path)
            os.rmdir(os.path.dirname(path))

    def test_registered(self):
        self.assertEqual(sorted(COMMANDS), ["perf_concentration", "perf_export_xlsx", "perf_significance", "perf_trend"])
        self.assertTrue(math.isfinite(MIN["cpa"]["conversions"]))


if __name__ == "__main__":
    unittest.main()
