"""A small report payload in the shape src/server/report/model.ts builds (slice E tests)."""


def cells():
    rows = [("S5.score", "Audit score", "61", "observed", None, None), ("S10.spend", "Spend", "₹58,40,000", "observed", None, None), ("S10.cpa", "Cost per lead", "₹642", "observed", None, None),
            ("S10.leads", "Leads", "9,096", "observed", None, None), ("S6.cpa.a", "CPA A", "₹418", "observed", None, None), ("S6.cpa.b", "CPA B", "₹1,960", "observed", None, None),
            ("S6.change.b", "CPA change B", "32%", "observed", None, None), ("S6.cpm.b", "CPM points B", "21", "observed", None, None), ("S6.save.b", "Could save B", "₹1,84,000", "modelled", 120000.0, 240000.0),
            ("S6.save.b.low", "low", "₹1,20,000", "modelled", None, None), ("S6.save.b.high", "high", "₹2,40,000", "modelled", None, None),
            ("S8.spend.ather", "Ather spend", "₹18,00,000–₹26,00,000", "modelled", 1800000.0, 2600000.0), ("S9.target.results", "Expected leads", "5,420", "modelled", 4900.0, 5900.0),
            ("S9.target.results.low", "low", "4,900", "modelled", None, None), ("S9.target.results.high", "high", "5,900", "modelled", None, None), ("S9.next.budget", "Budget", "₹33,00,000", "observed", None, None),
            ("S9.test.T1.n", "n", "3,841", "modelled", None, None), ("S9.plan.weeks", "weeks", "51", "observed", None, None)]
    return [{"cell_id": i, "stage": i.split(".")[0], "label": l, "display": d, "value": None, "unit": "", "basis": b, "low": lo, "high": hi, "source": "fixture", "as_of": "2026-11-26"} for i, l, d, b, lo, hi in rows]


def payload():
    camp = ["VM_BOFU_Leads_TestRide_LAL-1pc_BLR", "VM_BOFU_Leads_Exchange-Offer_Broad_HYD-PUN", "VM_MOFU_Engagement_Reels_Students_KOC"]
    narr = [
        {"where": "summary", "text": "Voltra Motors scored 61 out of a hundred. The account spent ₹58,40,000 for 9,096 leads at ₹642 each.", "cells_used": ["S5.score", "S10.spend", "S10.leads", "S10.cpa"]},
        {"where": "section 2", "text": "`%s` saw its cost per lead rise 32%%, of which CPM explains 21 points. Fixing it would have saved about ₹1,84,000 (modelled, range ₹1,20,000 to ₹2,40,000)." % camp[1], "cells_used": ["S6.change.b", "S6.cpm.b", "S6.save.b", "S6.save.b.low", "S6.save.b.high"]},
        {"where": "section 5", "text": "Ather Energy's Meta spend is modelled at ₹18,00,000–₹26,00,000 for the window; it is a range, not a measurement.", "cells_used": ["S8.spend.ather"]},
        {"where": "section 7", "text": "The plan puts ₹33,00,000 to work and is expected to return 5,420 leads (modelled, range 4,900 to 5,900). The first test needs 3,841 clicks per arm.", "cells_used": ["S9.next.budget", "S9.target.results", "S9.target.results.low", "S9.target.results.high", "S9.test.T1.n"]},
    ]
    table = {"t": "table", "title": "Campaigns ranked", "headers": ["Rank", "Campaign", "Platform", "Verdict", "Score", "Spend", "Cost per lead"], "align": ["l", "l", "l", "l", "r", "r", "r"],
             "rows": [[1, camp[0], "Meta Ads", "Scale", "84", "₹9,10,000", "₹418"], [2, camp[1], "Meta Ads", "Fix", "52", "₹7,40,000", "₹1,960"], [3, camp[2], "Meta Ads", "Stop", "23", "₹3,10,000", "—"]]}
    charts = [
        {"name": "scores", "type": "hbar", "title": "Campaign scores", "labels": camp, "values": [84, 52, 23], "colors": ["continue", "fix", "drop"], "legend": {"continue": "Continue", "fix": "Fix", "drop": "Drop"}},
        {"name": "split", "type": "group", "title": "Budget split", "unit": "%", "labels": ["Meta Ads · Conversion", "Google Ads · Conversion"], "series": [{"name": "Audit window", "values": [55, 45]}, {"name": "Recommended", "values": [61, 39]}]},
        {"name": "funnel", "type": "funnel", "title": "Funnel", "labels": ["Clicks", "Sessions", "Engaged", "Leads"], "values": [220000, 151000, 82000, 9096]},
        {"name": "empty", "type": "hbar", "title": "Nothing", "labels": ["a"], "values": [None]},
    ]
    sections = [{"id": "s%d" % i, "n": i, "title": t, "lead": "what this answers", "blocks": [{"t": "p", "text": narr[min(i - 1, 3)]["text"]}, table, {"t": "chart", "name": "scores", "caption": "Objective-weighted score by campaign"},
                                                                                         {"t": "bullets", "items": ["A strength of the account.", "A weakness of the account."]}, {"t": "callout", "kind": "warn", "text": "S7 ran on GA4 aggregates."}]}
                for i, t in enumerate(["Which campaigns worked, and why", "What could have been better", "Strengths and weaknesses", "How the audience behaved", "Competitors", "Course corrections to make now", "The next campaign", "Campaign management"], 1)]
    deck = [{"kind": "title", "title": "Which campaigns earned their budget, and how to split the next one", "subtitle": "2026-05-01 to 2026-10-31\nPrepared 2026-11-26"},
            {"kind": "kpis", "title": narr[0]["text"], "kpis": [{"label": "Audit score", "value": "61", "note": "out of a hundred"}, {"label": "Spend", "value": "₹58,40,000"}, {"label": "Leads", "value": "9,096"}, {"label": "Cost per lead", "value": "₹642"}], "bullets": ["One campaign to scale, one to fix, one to stop."]},
            {"kind": "chart", "title": "One campaign clearly earned its budget", "chart": "scores", "bullets": ["`%s` leads the ranking." % camp[0], "The engagement campaign should stop."]},
            {"kind": "table", "title": "The ranking, with the verdict on each campaign", "table": {"headers": table["headers"], "rows": table["rows"] * 9}},
            {"kind": "two_col", "title": "The account is well set up but leaks at the form", "left": {"heading": "Strengths", "bullets": ["Brand search is efficient."] * 3}, "right": {"heading": "Weaknesses", "bullets": ["Too many ad sets on a small budget."] * 4}},
            {"kind": "chart", "title": "The funnel loses most people between session and lead", "chart": "funnel"},
            {"kind": "chart", "title": "A chart that could not be drawn", "chart": "empty", "empty": "No competitor data was available."},
            {"kind": "chart", "title": "The next budget moves towards Meta conversion campaigns", "chart": "split", "note": "Modelled from response curves; ranges are in the report."},
            {"kind": "bullets", "title": "Weekly cadence, with rules that stop and scale", "bullets": ["Pause an ad set whose cost per lead stays above the pause line after a full week."] * 9},
            {"kind": "bullets", "title": "How this audit was done and what it cannot tell", "bullets": ["Every figure traces to the numbers register."]}]
    book = {"sheets": [{"name": "Campaigns", "title": "Campaigns", "note": "From S6", "columns": [{"header": "Campaign"}, {"header": "Spend", "fmt": "currency"}, {"header": "CTR", "fmt": "pct"}, {"header": "Leads", "fmt": "int"}],
                        "rows": [[camp[0], 910000, 1.92, 2177], [camp[1], 740000, 0.84, 378], ["=cmd|'/c calc'!A1", 12500000, None, 0]]},
                       {"name": "Numbers register", "title": "Numbers register", "columns": [{"header": "Cell"}, {"header": "Label"}, {"header": "Display"}, {"header": "Basis"}], "rows": [[c["cell_id"], c["label"], c["display"], c["basis"]] for c in cells()]}]}
    return {"meta": {"brand": "Voltra Motors", "title": "Voltra S2 — performance audit, last 6 months", "window": {"start": "2026-05-01", "end": "2026-10-31"}, "generated": "2026-11-26", "currency": "INR", "is_demo": True,
                     "objective": "Qualified test-ride enquiries", "category": "Electric two-wheelers", "geography": "India", "audit_question": "Which campaigns earned their budget?", "depth_label": "Standard"},
            "glance": [{"label": "Audit score", "value": "61", "note": "out of a hundred"}, {"label": "Spend", "value": "₹58,40,000"}, {"label": "Leads", "value": "9,096"}, {"label": "Cost per lead", "value": "₹642"}],
            "summary": {"headline": narr[0]["text"], "paragraphs": [n["text"] for n in narr], "actions": ["Stop the engagement campaign."]},
            "sections": sections, "appendix": [{"title": "How this audit was done", "blocks": [{"t": "p", "text": "Every figure in this report is computed in code and registered before it is printed."}]}],
            "sources": [{"title": "Meta Ad Library — Ather Energy", "url": "https://www.facebook.com/ads/library/?q=ather", "pulled": "2026-11-20"}, {"title": "About the learning phase (Meta Business Help Centre) — 50 optimisation events", "url": "https://www.facebook.com/business/help/112167992830700", "pulled": "2026-11-02"}],
            "overridden_gates": [], "stale_rules": [], "charts": charts, "deck": deck, "workbook": book, "cells": cells(), "narratives": narr, "allow": camp,
            "external_claims": [{"where": "section 5", "claim": "Ather Energy ran 143 ads on Meta", "url": "https://www.facebook.com/ads/library/?q=ather", "pulled": "2026-11-20"}]}
