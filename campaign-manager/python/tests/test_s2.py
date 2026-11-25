"""S2 — past analysis, budget allocator, cost benchmarks. Hand-checked maths, no network.
Run:  cd python && ../.venv/bin/python -m unittest tests.test_s2 -v
"""
import datetime
import time
import unittest

from pcm.past.analyze import analyze, weighted_median, objective_class
from pcm.budget.plan import plan, largest_remainder, controlled_round, ipf
from pcm.budget import calendar as cal
from pcm.budget import mediums as M
from pcm.benchmarks.build import build, blend, eff_cost, feasibility

LOOSE = {"min_spend_share": 0.0, "min_days": 1, "min_clicks": 1}


def row(campaign, spend, impressions, clicks, leads, date="2026-06-01", platform="meta", medium="Facebook Feed", objective="Leads", adset="AS1", audience="Aud 1", narrative="N1"):
    return {"platform": platform, "medium": medium, "campaign": campaign, "campaign_objective": objective, "adset": adset, "audience": audience, "ad": "ad",
            "narrative": narrative, "date": date, "spend": spend, "impressions": impressions, "clicks": clicks, "leads": leads, "conversions": leads, "revenue": 0}


SMALL = [
    row("A", 1000, 100000, 1000, 50, narrative="N1"),
    row("B", 3000, 100000, 500, 30, narrative="N2", adset="AS2", audience="Aud 2"),
    row("C", 1000, 50000, 200, 0, narrative="N3", adset="AS3", audience="Aud 3"),
    row("D", 500, 0, 0, 0, narrative="N4", adset="AS4", audience=""),
]


class PastMaths(unittest.TestCase):
    def setUp(self):
        self.out = analyze({"rows": SMALL, "currency": "INR", "thresholds": LOOSE})
        self.c = {r["campaign"]: r for r in self.out["campaigns"]}

    def test_totals_by_hand(self):
        t = self.out["totals"]
        self.assertEqual(t["spend"], 5500)
        self.assertEqual(t["impressions"], 250000)
        self.assertEqual(t["clicks"], 1700)
        self.assertEqual(t["leads"], 80)
        self.assertAlmostEqual(t["cpm"], 5500 / 250000 * 1000)   # 22.0
        self.assertAlmostEqual(t["cpc"], 5500 / 1700.0)
        self.assertAlmostEqual(t["ctr"], 1700 / 250000.0)
        self.assertAlmostEqual(t["cvr"], 80 / 1700.0)
        self.assertAlmostEqual(t["cpl"], 68.75)

    def test_campaign_metrics(self):
        a = self.c["A"]
        self.assertAlmostEqual(a["cpm"], 10.0)
        self.assertAlmostEqual(a["cpc"], 1.0)
        self.assertAlmostEqual(a["ctr"], 0.01)
        self.assertAlmostEqual(a["cvr"], 0.05)
        self.assertAlmostEqual(a["cpl"], 20.0)
        self.assertAlmostEqual(self.c["B"]["cpl"], 100.0)

    def test_zero_denominators_are_null_not_zero(self):
        self.assertIsNone(self.c["C"]["cpl"])        # clicks but no leads
        self.assertAlmostEqual(self.c["C"]["cvr"], 0.0)  # 0 leads / 200 clicks is a real zero
        d = self.c["D"]
        for k in ("cpm", "cpc", "ctr", "cvr", "cpl"):
            self.assertIsNone(d[k], k)                # nothing delivered: every ratio is absent
        self.assertIsNone(self.out["totals"]["roas"])

    def test_spend_weighted_median_and_verdicts(self):
        # A: CPL 20 on 1000 · B: CPL 100 on 3000 → half of the 4000 spend is reached inside B → median 100
        self.assertAlmostEqual(self.out["benchmarks"]["cost_per_outcome_median"], 100.0)
        self.assertEqual(self.c["A"]["verdict"], "continue")   # 20 / 100 = 0.20 ≤ 0.85
        self.assertAlmostEqual(self.c["A"]["vs_median"], 0.2)
        self.assertEqual(self.c["B"]["verdict"], "fix")        # 1.00 inside 0.85–1.40
        self.assertEqual(self.c["C"]["verdict"], "drop")       # 1000 spent, 0 leads, ≥ 3 x 100
        self.assertEqual(self.c["D"]["verdict"], "insufficient")  # no clicks at all
        self.assertIn("20", self.c["A"]["reason"])
        self.assertIn("100", self.c["A"]["reason"])
        self.assertIn("without a single lead", self.c["C"]["reason"])

    def test_thin_data_is_not_a_verdict(self):
        out = analyze({"rows": SMALL, "currency": "INR"})      # default thresholds: 7 days, 100 clicks
        self.assertTrue(all(r["verdict"] == "insufficient" for r in out["campaigns"]))
        self.assertTrue(all(r["reason"].startswith("Insufficient data") for r in out["campaigns"]))
        self.assertEqual(out["continue"], [])
        self.assertEqual(out["drop"], [])

    def test_shares_and_final_table(self):
        p = self.out["by_platform"][0]
        self.assertAlmostEqual(p["spend_share"], 1.0)
        a = self.c["A"]
        self.assertAlmostEqual(a["spend_share"], 1000 / 5500.0, places=5)
        self.assertAlmostEqual(a["outcome_share"], 50 / 80.0, places=5)
        ft = self.out["final_table"]
        self.assertEqual(len(ft), 4)
        self.assertEqual(sum(r["spend"] for r in ft), 5500)
        self.assertEqual(set(["platform", "medium", "campaign", "adset", "narrative", "spend", "cpm", "cpc", "cpl", "leads"]) - set(ft[0]), set())
        self.assertEqual(self.out["audiences_saved"][0]["audience"], "Aud 1")

    def test_weighted_median(self):
        self.assertEqual(weighted_median([1, 2, 3], [1, 1, 10]), 3)
        self.assertEqual(weighted_median([3, 1, 2], [1, 1, 1]), 2)
        self.assertIsNone(weighted_median([float("nan")], [1]))
        self.assertIsNone(weighted_median([], []))

    def test_reach_campaign_is_not_judged_on_cpl(self):
        rows = SMALL + [row("Reach", 2000, 400000, 400, 1, objective="Awareness (reach)", medium="Instagram Reels", narrative="Film")]
        out = analyze({"rows": rows, "currency": "INR", "thresholds": LOOSE})
        r = [c for c in out["campaigns"] if c["campaign"] == "Reach"][0]
        self.assertEqual(objective_class("Awareness (reach)"), "awareness")
        self.assertEqual(r["verdict"], "insufficient")
        self.assertIn("Not benchmarked", r["reason"])
        self.assertAlmostEqual(out["benchmarks"]["cost_per_outcome_median"], 100.0)  # the reach campaign does not move the lead benchmark

    def test_empty_input(self):
        for payload in ({}, {"rows": []}, {"columns": ["platform"], "data": []}):
            out = analyze(payload)
            self.assertFalse(out["has_data"])
            self.assertIsNone(out["totals"]["cpl"])
            self.assertEqual(out["campaigns"], [])
            self.assertEqual(out["final_table"], [])
            self.assertTrue(out["message"])

    def test_fatigue_detected(self):
        rows = []
        d0 = datetime.date(2026, 1, 5)  # a Monday
        for w in range(10):
            for day in range(7):
                date = (d0 + datetime.timedelta(days=w * 7 + day)).isoformat()
                rows.append(row("Tired", 1000, 100000, int(1000 * (1 - 0.06 * w)), int(50 * (1 - 0.08 * w)), date=date))
                rows.append(row("Steady", 1000, 100000, 1000, 50, date=date, adset="S", narrative="S"))
        out = analyze({"rows": rows, "currency": "INR"})
        c = {r["campaign"]: r for r in out["campaigns"]}
        self.assertTrue(c["Tired"]["fatigue"])
        self.assertLess(c["Tired"]["ctr_slope"], -0.03)
        self.assertGreater(c["Tired"]["cpo_slope"], 0.03)
        self.assertFalse(c["Steady"]["fatigue"])
        self.assertAlmostEqual(c["Steady"]["ctr_slope"], 0.0, places=6)
        self.assertEqual(len(out["day_of_week"]), 7)
        self.assertAlmostEqual(sum(d["spend_share"] for d in out["day_of_week"]), 1.0, places=4)

    def test_200k_rows_fast(self):
        import numpy as np
        rng = np.random.default_rng(7)
        n = 200000
        days = np.array([(datetime.date(2026, 1, 1) + datetime.timedelta(days=int(i))).isoformat() for i in range(300)])
        camp = rng.integers(0, 60, n)
        ads = rng.integers(0, 6, n)
        imp = rng.integers(100, 20000, n).astype(float)
        clicks = np.floor(imp * 0.01)
        leads = np.floor(clicks * 0.05)
        spend = imp * 0.2
        cols = ["platform", "medium", "campaign", "campaign_objective", "adset", "audience", "ad", "narrative", "date", "spend", "impressions", "clicks", "leads", "conversions"]
        data = [[("meta", "google_ads", "dv360")[c % 3], ("Feed", "Search", "Display")[c % 3], "Campaign %d" % c, "Leads", "Adset %d-%d" % (c, a), "Audience %d" % a, "Ad %d" % a,
                 "Narrative %d" % (a % 4), d, s, i, k, l, l] for c, a, d, s, i, k, l in zip(camp.tolist(), ads.tolist(), days[rng.integers(0, 300, n)].tolist(), spend.tolist(), imp.tolist(), clicks.tolist(), leads.tolist())]
        t0 = time.time()
        out = analyze({"columns": cols, "data": data, "currency": "INR"})
        took = time.time() - t0
        self.assertLess(took, 30, "200k rows took %.1fs" % took)
        self.assertAlmostEqual(out["totals"]["spend"], float(spend.sum()), delta=1.0)
        self.assertEqual(out["totals"]["leads"], float(leads.sum()))
        self.assertEqual(out["counts"]["campaigns"], 60)
        self.assertLessEqual(len(out["final_table"]), 300)
        import json
        from pcm.util import to_jsonable
        self.assertLess(len(json.dumps(to_jsonable(out))), 150000)
        self.assertEqual(out["truncated"]["adsets"]["total"], 360)


MEDIUMS = [{"platform": "Meta", "sub": "Facebook Feed"}, {"platform": "Meta", "sub": "Instagram Reels"}, {"platform": "Meta", "sub": "Lead forms (Instant Forms)"},
           {"platform": "Google", "sub": "Search"}, {"platform": "Google", "sub": "Performance Max"}, {"platform": "Google", "sub": "YouTube (Demand Gen)"},
           {"platform": "Programmatic", "sub": "CTV / OTT"}]
BRIEF = {"currency": "INR", "total": 4500000, "start_date": "2026-11-01", "end_date": "2027-01-31", "mediums": MEDIUMS, "category": "Electric two-wheelers (scooters)",
         "geography": "India — Bengaluru, Chennai, Hyderabad, Pune, Kochi", "objective_text": "Generate 6,000 qualified test-ride leads at a blended CPL under ₹750."}


def amt(rows):
    return sum(r["amount"] for r in rows)


class Budget(unittest.TestCase):
    def check_sums(self, out):
        total = out["total"]
        self.assertEqual(amt(out["by_platform"]), total)
        self.assertEqual(amt(out["by_medium"]), total)
        self.assertEqual(amt(out["by_month"]), total)
        self.assertEqual(amt(out["by_platform_month"]), total)
        self.assertEqual(amt(out["by_medium_month"]), total)
        for m in out["by_month"]:
            self.assertEqual(amt([x for x in out["by_platform_month"] if x["month"] == m["month"]]), m["amount"])
        for p in out["by_platform"]:
            self.assertEqual(amt([x for x in out["by_platform_month"] if x["platform"] == p["platform"]]), p["amount"])
        for x in out["by_medium_month"]:
            self.assertGreaterEqual(x["amount"], 0)
            self.assertEqual(x["amount"], int(x["amount"]))
        self.assertAlmostEqual(sum(p["share"] for p in out["by_platform"]), 1.0)
        self.assertAlmostEqual(amt(out["funnel"]), total)

    def test_sums_exactly_no_history(self):
        out = plan(dict(BRIEF))
        self.check_sums(out)
        self.assertEqual(out["total"], 4500000)
        self.assertEqual(out["objective_type"], "lead_gen")
        self.assertEqual(out["reserve"]["share"], 0.15)          # no history → larger reserve
        self.assertTrue(all(m["basis"] == "assumed" and m["efficiency"] == 1.0 for m in out["by_medium"]))
        self.assertFalse(out["user_split"])
        self.assertEqual([m["month"] for m in out["by_month"]], ["2026-11", "2026-12", "2027-01"])

    def test_awkward_totals_still_sum(self):
        for total in (1234567, 999, 100001, 7, 250000.4):
            for end in ("2026-11-20", "2027-03-31"):
                out = plan(dict(BRIEF, total=total, end_date=end))
                self.check_sums(out)
                self.assertEqual(out["total"], round(total))

    def test_user_monthly_split_is_never_overridden(self):
        monthly = [{"month": "2026-11", "amount": 1200000}, {"month": "2026-12", "amount": 1800000}, {"month": "2027-01", "amount": 1500000}]
        out = plan(dict(BRIEF, monthly=monthly, user_split=True))
        self.check_sums(out)
        self.assertEqual([m["amount"] for m in out["by_month"]], [1200000, 1800000, 1500000])
        self.assertTrue(all(m["source"] == "user" and m["comment"] for m in out["by_month"]))
        # a lopsided split is kept and commented on, not corrected
        lop = [{"month": "2026-11", "amount": 4000000}, {"month": "2026-12", "amount": 250000}, {"month": "2027-01", "amount": 250000}]
        out = plan(dict(BRIEF, monthly=lop, user_split=True))
        self.assertEqual([m["amount"] for m in out["by_month"]], [4000000, 250000, 250000])
        self.assertIn("Kept as typed", out["by_month"][0]["comment"])
        self.check_sums(out)

    def test_monthly_mismatch_follows_typed_months_and_warns(self):
        monthly = [{"month": "2026-11", "amount": 1000000}, {"month": "2026-12", "amount": 1000000}, {"month": "2027-01", "amount": 1000000}]
        out = plan(dict(BRIEF, monthly=monthly, user_split=True))
        self.assertEqual(out["total"], 3000000)
        self.assertEqual(out["total_stated"], 4500000)
        self.assertTrue(any("add up to" in w for w in out["warnings"]))
        self.check_sums(out)

    def test_own_history_moves_budget_towards_the_cheaper_medium(self):
        past = {"has_data": True, "totals": {"cpl": 500.0, "cpc": 20.0, "cpm": 200.0}, "window": {"from": "2026-01-01", "to": "2026-10-31"},
                "by_medium": [{"platform": "meta", "medium": "Lead forms (Instant Forms)", "spend": 1000000, "impressions": 4000000, "clicks": 50000, "leads": 5000},   # CPL 200
                              {"platform": "google_ads", "medium": "Search", "spend": 1000000, "impressions": 1000000, "clicks": 50000, "leads": 1000}],                 # CPL 1000
                "by_platform": []}
        base = {m["medium"]: m for m in plan(dict(BRIEF))["by_medium"]}
        out = plan(dict(BRIEF, past=past))
        got = {m["medium"]: m for m in out["by_medium"]}
        self.assertGreater(got["Lead forms (Instant Forms)"]["amount"], base["Lead forms (Instant Forms)"]["amount"])
        self.assertLess(got["Search"]["amount"], base["Search"]["amount"])
        # sqrt(500/200) = 1.58, shrunk by 5000/(5000+30)
        self.assertAlmostEqual(got["Lead forms (Instant Forms)"]["efficiency"], 1 + ((500 / 200.0) ** 0.5 - 1) * (5000 / 5030.0), places=6)
        # sqrt(500/1000) = 0.707, clamped at ≥ 0.6, shrunk by 1000/1030
        self.assertAlmostEqual(got["Search"]["efficiency"], 1 + ((0.5) ** 0.5 - 1) * (1000 / 1030.0), places=6)
        self.assertEqual(got["Search"]["basis"], "observed")
        self.assertEqual(out["reserve"]["share"], 0.10)
        self.check_sums(out)

    def test_cap_and_minimum_viable_warning(self):
        out = plan(dict(BRIEF, total=200000))
        self.assertTrue(all(m["share"] <= 0.45 + 1e-9 for m in out["by_medium"]))
        ctv = [m for m in out["by_medium"] if m["archetype"] == "ctv"][0]
        self.assertTrue(ctv["warning"] and "Below the minimum viable budget" in ctv["warning"])
        self.assertTrue(any("CTV" in w for w in out["warnings"]))

    def test_rounding_helpers(self):
        self.assertEqual(sum(largest_remainder([1, 1, 1], 100)), 100)
        self.assertEqual(largest_remainder([1, 1, 1], 100), [34, 33, 33])
        self.assertEqual(largest_remainder([0.5, 0.3, 0.2], 1000, 100), [500, 300, 200])
        self.assertEqual(sum(largest_remainder([0.123, 0.456, 0.421], 4500000, 1000)), 4500000)
        rows, cols = [70, 30], [50, 25, 25]
        fit = ipf([[1, 1, 1], [1, 1, 1]], rows, cols)
        self.assertAlmostEqual(fit[0][0], 35.0, places=6)
        r = controlled_round([[33.4, 16.3, 20.3], [16.6, 8.7, 4.7]], rows, cols)
        self.assertEqual([sum(x) for x in r], rows)
        self.assertEqual([r[0][j] + r[1][j] for j in range(3)], cols)

    def test_errors_are_clear(self):
        with self.assertRaises(ValueError):
            plan(dict(BRIEF, total=0))
        with self.assertRaises(ValueError):
            plan(dict(BRIEF, mediums=[]))
        with self.assertRaises(ValueError):
            plan(dict(BRIEF, start_date=None, end_date=None))


class Calendar(unittest.TestCase):
    def by(self, year, name):
        return [e for e in cal.EVENTS if e["name"].startswith(name) and e["start"].startswith(str(year))][0]

    def test_every_entry_is_well_formed(self):
        for e in cal.EVENTS:
            self.assertIn(e["confidence"], ("fixed", "high", "to_confirm", "season"), e["name"])
            s, t = datetime.date.fromisoformat(e["start"]), datetime.date.fromisoformat(e["end"])
            self.assertLessEqual(s, t, e["name"])
            self.assertIn(s.year, cal.COVERED_YEARS)
            self.assertTrue(0 <= e["demand"] <= 0.5 and 0 <= e["cpm"] <= 0.5)
            if e["confidence"] == "to_confirm":
                self.assertTrue(e["note"], "%s needs a note saying why the date is unsure" % e["name"])

    def test_rule_computed_dates(self):
        for y in cal.COVERED_YEARS:
            sundays = [datetime.date(y, 5, d) for d in range(1, 32) if datetime.date(y, 5, d).weekday() == 6]
            self.assertEqual(self.by(y, "Mother's Day")["start"], sundays[1].isoformat())
            thursdays = [datetime.date(y, 11, d) for d in range(1, 31) if datetime.date(y, 11, d).weekday() == 3]
            self.assertEqual(self.by(y, "Black Friday")["start"], (thursdays[3] + datetime.timedelta(days=1)).isoformat())
            self.assertEqual(self.by(y, "Black Friday")["end"], (thursdays[3] + datetime.timedelta(days=4)).isoformat())
            self.assertEqual(self.by(y, "Republic Day")["start"], "%d-01-26" % y)
            self.assertEqual(self.by(y, "Independence Day")["start"], "%d-08-15" % y)

    def test_lunar_dates_for_2027_are_flagged_not_asserted(self):
        for name in ("Diwali", "Holi", "Navratri", "Ganesh", "Onam", "Raksha", "Akshaya", "Eid al-Fitr", "Eid al-Adha"):
            self.assertEqual(self.by(2027, name)["confidence"], "to_confirm", name)
        ev = cal.events_between("2027-10-01", "2027-11-15", "Electric two-wheelers", "India")
        diwali = [e for e in ev if e["name"].startswith("Diwali")][0]
        self.assertIsNone(diwali["date"])
        self.assertIn("date to confirm", diwali["date_label"])
        self.assertEqual(self.by(2026, "Diwali")["confidence"], "high")
        self.assertEqual(self.by(2026, "Diwali")["start"], "2026-11-06")

    def test_relevance_and_region(self):
        ev = cal.events_between("2026-08-01", "2026-09-30", "Electric two-wheelers (scooters)", "India — Delhi, Mumbai")
        self.assertFalse(any(e["name"] == "Onam" for e in ev))             # Kerala only
        ev = cal.events_between("2026-08-01", "2026-09-30", "Electric two-wheelers (scooters)", "India — Bengaluru, Kochi")
        onam = [e for e in ev if e["name"] == "Onam"][0]
        self.assertEqual(onam["relevance"], 0.5)                            # relevant category, one region of several
        self.assertEqual(cal.category_tags("Electric two-wheelers (scooters)"), ["auto"])
        self.assertNotIn("auto", cal.category_tags("Personal care and skincare"))
        v = [e for e in cal.events_between("2026-02-01", "2026-02-28", "Electric two-wheelers", "India") if e["name"].startswith("Valentine")][0]
        self.assertEqual(v["relevance"], cal.GENERAL_RELEVANCE)

    def test_month_index(self):
        ev = cal.events_between("2026-06-01", "2026-07-31", "SaaS", "India")
        ix = cal.month_index("2026-07", [e for e in ev if e["confidence"] != "season"], "2026-06-01", "2026-07-31")
        self.assertEqual(ix["demand"], 1.0)                                # nothing happens in July
        self.assertEqual(ix["days"], 31)
        ev = cal.events_between("2026-11-01", "2026-11-30", "Electric two-wheelers", "India")
        ix = cal.month_index("2026-11", ev, "2026-11-01", "2026-11-30")
        self.assertGreater(ix["demand"], 1.1)
        self.assertGreater(ix["cpm"], 1.1)
        self.assertLessEqual(ix["demand"], 1.6)


class Vocabulary(unittest.TestCase):
    def test_archetypes_and_families(self):
        self.assertEqual(M.archetype("Meta", "Lead forms (Instant Forms)"), "lead_form")
        self.assertEqual(M.archetype("google_ads", "Search"), "search")
        self.assertEqual(M.archetype("Google", "Performance Max"), "pmax")
        self.assertEqual(M.archetype("Google", "YouTube (Demand Gen)"), "video")
        self.assertEqual(M.archetype("Programmatic", "CTV / OTT"), "ctv")
        self.assertEqual(M.archetype("WhatsApp", "Click-to-WhatsApp ads"), "whatsapp")
        self.assertEqual(M.family("google_ads"), "google")
        self.assertEqual(M.family("WhatsApp"), "meta")
        self.assertEqual(M.family("dv360"), "programmatic")
        self.assertEqual(M.family("Digital OOH"), "digital ooh")

    def test_objective_type(self):
        self.assertEqual(M.objective_type("Generate 6,000 qualified test-ride leads")[0], "lead_gen")
        self.assertEqual(M.objective_type("Grow online revenue at 4x ROAS")[0], "sales")
        self.assertEqual(M.objective_type("Build awareness of the new range")[0], "awareness")
        self.assertEqual(M.objective_type("whatever", {"type": "Awareness"})[0], "awareness")
        self.assertEqual(M.objective_type("")[0], "lead_gen")

    def test_parse_targets(self):
        t = M.parse_targets("Generate 6,000 qualified test-ride leads for the Voltra S2 at a blended CPL under ₹750, and lift branded search by 25%.")
        self.assertEqual((t["leads"], t["cpl"]), (6000.0, 750.0))
        t = M.parse_targets("Drive 2.5 lakh sign-ups at a cost per lead of Rs. 120")
        self.assertEqual((t["leads"], t["cpl"]), (250000.0, 120.0))
        t = M.parse_targets("10k leads, CPL below 1.2k")
        self.assertEqual((t["leads"], t["cpl"]), (10000.0, 1200.0))
        t = M.parse_targets("Build awareness in 5 cities by 25%")
        self.assertEqual((t["leads"], t["cpl"]), (None, None))


class Benchmarks(unittest.TestCase):
    def test_blend(self):
        self.assertAlmostEqual(blend(100.0, 400.0, 0.5), 200.0)            # geometric mean
        self.assertEqual(blend(None, 400.0, 0.0), 400.0)
        self.assertAlmostEqual(blend(100.0, 400.0, 1.0), 100.0)
        self.assertIsNone(blend(None, None, 0.0))
        self.assertIsNone(blend(5.0, None, 0.2))                             # thin own data, no prior → absent
        self.assertEqual(blend(5.0, None, 0.9), 5.0)

    def test_scale_curve(self):
        self.assertAlmostEqual(eff_cost(100.0, 1000.0, 1000.0), 100.0)
        self.assertAlmostEqual(eff_cost(100.0, 32000.0, 1000.0), 160.0)     # 32^0.2 = 2 → clamped at 1.6x
        self.assertAlmostEqual(eff_cost(100.0, 2000.0, 1000.0), 100.0 * 2 ** 0.2)
        self.assertAlmostEqual(eff_cost(100.0, 10.0, 1000.0), 85.0)         # floor 0.85x
        self.assertIsNone(eff_cost(None, 10.0, 1000.0))

    def test_no_history_is_all_assumed(self):
        out = build(dict(BRIEF))
        self.assertEqual(len(out["benchmarks"]), len(MEDIUMS))
        for r in out["benchmarks"]:
            self.assertEqual(r["basis"]["own"], "none")
            self.assertEqual(r["basis"]["market"], "assumed")
            self.assertEqual(r["basis"]["market_note"], M.MARKET_NOTE)
            self.assertEqual(r["basis_label"], "assumed")
            self.assertEqual(r["confidence"], "low")
            if r["cpc"] is not None:
                self.assertAlmostEqual(r["cpc"], r["cpm"] / (1000 * r["ctr"]))
            if r["cpl"] is not None:
                self.assertAlmostEqual(r["cpl"], r["cpc"] / r["cvr"])
                self.assertLess(r["range"]["low"], r["cpl"])
                self.assertGreater(r["range"]["high"], r["cpl"])
        ctv = [r for r in out["benchmarks"] if r["archetype"] == "ctv"][0]
        self.assertIsNone(ctv["cpl"])                                       # no click path → absent, never 0
        self.assertIsNone(ctv["cpc"])
        self.assertEqual(ctv["range"]["metric"], "cpm")
        self.assertTrue(any("No past campaign data" in n for n in out["notes"]))
        self.assertEqual(out["coverage"]["assumed"], len(MEDIUMS))

    def test_own_history_weight(self):
        past = {"has_data": True, "totals": {"cpl": 500.0}, "window": {"from": "2026-01-01", "to": "2026-10-31", "days": 300},
                "by_medium": [{"platform": "google_ads", "medium": "Search", "spend": 1000000, "impressions": 1000000, "clicks": 50000, "leads": 1000}], "by_platform": []}
        out = build(dict(BRIEF, past=past))
        s = [r for r in out["benchmarks"] if r["medium"] == "Search"][0]
        w = (1000000 / 1200000.0 + 50000 / 50300.0 + 1000 / 1050.0) / 3
        self.assertAlmostEqual(s["basis"]["own_weight"], w, places=9)
        self.assertEqual(s["basis"]["own"], "measured")
        self.assertEqual(s["basis_label"], "measured")
        self.assertAlmostEqual(s["basis"]["own_detail"]["cpl"], 1000.0)
        pm = [r for r in out["benchmarks"] if r["medium"] == "Performance Max"][0]   # same platform, different medium → half weight
        self.assertEqual(pm["basis"]["own_level"], "platform")
        self.assertLessEqual(pm["basis"]["own_weight"], 0.5)

    def test_forecast_and_feasibility(self):
        out = build(dict(BRIEF))
        fc = out["forecast"]
        self.assertEqual(fc["spend"], 4500000)
        self.assertAlmostEqual(fc["leads"], sum(m["outcomes"] for m in fc["by_medium"]))
        self.assertAlmostEqual(fc["cpl"], fc["spend"] / fc["leads"])
        self.assertTrue(fc["low"] < fc["leads"] < fc["high"])
        self.assertTrue(fc["cpl_low"] < fc["cpl"] < fc["cpl_high"])
        self.assertEqual(out["feasibility"]["target_leads"], 6000)
        self.assertEqual(out["feasibility"]["target_cpl"], 750)
        self.assertGreaterEqual(fc["least_cost"]["leads"], fc["leads"] * 0.999)        # least-cost never forecasts fewer
        self.assertAlmostEqual(sum(r["least_cost_amount"] for r in out["least_cost_path"]), 4500000, delta=len(MEDIUMS))
        costs = [r["expected_cost"] for r in out["least_cost_path"] if r["expected_cost"] is not None]
        self.assertEqual(costs, sorted(costs))                                           # ranked cheapest first

    def test_unachievable_target_is_said_plainly(self):
        out = build(dict(BRIEF, total=100000))
        f = out["feasibility"]
        self.assertEqual(f["status"], "not_achievable")
        self.assertIn("NOT achievable", f["statement"])
        self.assertTrue(any(c["metric"] == "volume" and c["status"] == "not_achievable" for c in f["checks"]))
        fc = {"leads": 1000.0, "low": 800.0, "high": 1300.0, "cpl": 100.0, "cpl_low": 77.0, "cpl_high": 125.0}
        self.assertEqual(feasibility({"leads": 700, "cpl": None}, fc, 100000, "INR", "lead")["status"], "achievable")
        self.assertEqual(feasibility({"leads": 900, "cpl": None}, fc, 100000, "INR", "lead")["status"], "tight")
        self.assertEqual(feasibility({"leads": 1200, "cpl": None}, fc, 100000, "INR", "lead")["status"], "stretch")
        self.assertEqual(feasibility({"leads": 2000, "cpl": None}, fc, 100000, "INR", "lead")["status"], "not_achievable")
        self.assertEqual(feasibility({"leads": 700, "cpl": 90}, fc, 100000, "INR", "lead")["status"], "stretch")   # worst of the two checks
        self.assertEqual(feasibility({"leads": None, "cpl": None}, fc, 100000, "INR", "lead")["status"], "no_target")
        q = feasibility({"leads": 700, "cpl": None}, fc, 100000, "INR", "lead", qualified=True)
        self.assertAlmostEqual(q["qualification"]["min_rate"], 0.7)

    def test_competitor_pressure_and_algorithm_directives(self):
        comp = {"competitors": [{"name": "A", "mediums": [{"platform": "Google", "medium": "Search"}]}, {"name": "B", "mediums": ["Google · Search", "Meta · Facebook Feed"]}]}
        alg = {"platforms": [{"platform": "Google", "medium": "Search", "directives": ["Use broad match only with smart bidding"]}]}
        base = {r["medium"]: r for r in build(dict(BRIEF))["benchmarks"]}
        out = build(dict(BRIEF, competitors=comp, algorithms=alg))
        s = [r for r in out["benchmarks"] if r["medium"] == "Search"][0]
        self.assertEqual(s["basis"]["competitor"], "estimated")
        self.assertEqual(s["basis"]["competitors_active"], 2)
        self.assertAlmostEqual(s["cpm"], base["Search"]["cpm"] * 1.06)
        self.assertTrue(any("broad match" in o for o in out["optimisations"]))
        self.assertTrue(any(d["source"] == "platform algorithm agent" for d in out["optimisation_detail"]))


if __name__ == "__main__":
    unittest.main()
