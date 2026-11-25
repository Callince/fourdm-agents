"""Workbooks (.xlsx, openpyxl):

    planxlsx_build {payload_path, out, kind}   kind: workplan | keywords | issues | backlinks | conversion | changes

Every figure comes from the stored work plan and agent outputs — nothing is recomputed differently here. An empty source
gives a sheet that says so; it is never filled with placeholder rows.
"""
import json, os, re

from scm.util import log

BRAND = "7C3AED"
PRIORITY_FILL = {1: "FEE2E2", 2: "FEF3C7", 3: "E0F2FE", 4: "F1F5F9"}
OWNER = {"developer": "Developer", "writer": "Content writer", "seo": "SEO specialist", "pr": "PR / outreach", "designer": "Designer"}
RECOMMEND = "This application only recommends. Nothing has been changed on the website or in any account — a person carries out each change."


def _rows(v):
    return [x for x in (v or []) if isinstance(x, dict)] if isinstance(v, list) else []


def _g(d, *ks):
    for k in ks:
        if not isinstance(d, dict):
            return None
        d = d.get(k)
    return d


def _txt(v):
    if v is None:
        return None
    if isinstance(v, bool):
        return "yes" if v else "no"
    if isinstance(v, str):
        return re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", " ", v)[:32000]
    if isinstance(v, (int, float)):
        return v
    if isinstance(v, list):
        return "\n".join(str(_txt(x)) for x in v[:40])
    if isinstance(v, dict):
        return "; ".join("%s: %s" % (k, _txt(x)) for k, x in list(v.items())[:20])
    return str(v)


class Book(object):
    def __init__(self, title, sub):
        import openpyxl
        from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
        self.wb = openpyxl.Workbook()
        thin = Side(style="thin", color="E5E7EB")
        self.box = Border(left=thin, right=thin, top=thin, bottom=thin)
        self.hf, self.hfill = Font(name="Calibri", size=10, bold=True, color="FFFFFF"), PatternFill("solid", fgColor=BRAND)
        self.cell, self.bold = Font(name="Calibri", size=10), Font(name="Calibri", size=10, bold=True)
        self.wrap, self.center = Alignment(wrap_text=True, vertical="top"), Alignment(horizontal="center", vertical="center", wrap_text=True)
        self.fill = lambda c: PatternFill("solid", fgColor=c)
        ws = self.wb.active
        ws.title = "Summary"
        ws["A1"] = title
        ws["A1"].font = Font(name="Calibri", size=18, bold=True, color=BRAND)
        ws["A2"] = sub
        ws["A2"].font = Font(name="Calibri", size=11, color="6B7280")
        ws.column_dimensions["A"].width, ws.column_dimensions["B"].width = 30, 110
        self.summary, self.row = ws, 4

    def fact(self, k, v):
        a = self.summary.cell(row=self.row, column=1, value=k)
        a.font, a.alignment = self.bold, self.wrap
        b = self.summary.cell(row=self.row, column=2, value=_txt(v))
        b.font, b.alignment = self.cell, self.wrap
        self.row += 1

    def sheet(self, name, headers, rows, widths=None, pct=(), ints=(), dec=(), priority_col=None, empty=None):
        from openpyxl.utils import get_column_letter
        ws = self.wb.create_sheet(re.sub(r"[\[\]:*?/\\]", "-", str(name))[:31])
        for j, h in enumerate(headers, 1):
            c = ws.cell(row=1, column=j, value=h)
            c.font, c.fill, c.alignment, c.border = self.hf, self.hfill, self.center, self.box
        ws.row_dimensions[1].height = 30
        if not rows:
            c = ws.cell(row=2, column=1, value=empty or "No rows — the agent that fills this sheet has no finished run, or returned nothing.")
            c.font, c.alignment = self.cell, self.wrap
            ws.merge_cells(start_row=2, start_column=1, end_row=2, end_column=max(1, len(headers)))
            ws.row_dimensions[2].height = 32
        for i, r in enumerate(rows, 2):
            for j, v in enumerate(r, 1):
                c = ws.cell(row=i, column=j, value=_txt(v))
                c.font, c.alignment, c.border = self.cell, self.wrap, self.box
                if isinstance(v, (int, float)) and not isinstance(v, bool):
                    c.number_format = "0.0%" if (j - 1) in pct else "#,##0" if (j - 1) in ints else "#,##0.0#" if (j - 1) in dec else "General"
            if priority_col is not None and len(r) > priority_col and r[priority_col] in PRIORITY_FILL:
                ws.cell(row=i, column=priority_col + 1).fill = self.fill(PRIORITY_FILL[r[priority_col]])
        for j, h in enumerate(headers, 1):
            w = (widths or {}).get(j - 1)
            if w is None:
                longest = max([len(str(h))] + [len(str(r[j - 1])) for r in rows[:300] if len(r) >= j and r[j - 1] is not None])
                w = max(10, min(48, longest + 2))
            ws.column_dimensions[get_column_letter(j)].width = w
        ws.freeze_panes = "A2"
        if rows:
            ws.auto_filter.ref = "A1:%s%d" % (get_column_letter(len(headers)), len(rows) + 1)
        return ws

    def save(self, out):
        self.wb.save(out)
        return [ws.title for ws in self.wb.worksheets]


def _head(p, what):
    c = p.get("campaign") or {}
    b = Book("%s — %s" % (c.get("brand") or "", what), c.get("name") or "")
    b.fact("Brand", c.get("brand"))
    b.fact("Website", c.get("brand_url"))
    b.fact("Period", "%s → %s" % (c.get("start_date") or "not set", c.get("end_date") or "not set"))
    b.fact("Objective", c.get("objective"))
    if c.get("is_demo"):
        b.fact("Demo data", "This is the demo brand — every figure is synthetic.")
    return b, c


def _imp(i):
    i = i if isinstance(i, dict) else {}
    return i.get("metric"), i.get("value"), i.get("low"), i.get("high"), i.get("basis")


def _item_row(n, i):
    m, v, lo, hi, basis = _imp(i.get("impact"))
    return [n, i.get("workstream"), i.get("title"), i.get("page") or "site-wide / template", i.get("cluster"), ", ".join(i.get("keywords") or [])[:400], OWNER.get(i.get("owner"), i.get("owner")), i.get("effort_hours"), i.get("priority"),
            i.get("start_month"), i.get("end_month"), i.get("depends_on"), i.get("journey_stage"), i.get("kpi"), i.get("kpi_target"), m, v, lo, hi, basis, i.get("status"), i.get("detail"), i.get("how_to"),
            "%s %s" % (i.get("agent"), i.get("action_id")), " · ".join(": ".join(str(x) for x in (e.get("id"), e.get("ref")) if x) for e in _rows(i.get("evidence"))[:4])]


ITEM_HEAD = ["#", "Workstream", "Task", "Page / template", "Cluster", "Keywords", "Owner", "Effort (h)", "Priority", "Start month", "End month", "Depends on", "Journey stage", "KPI", "KPI target",
             "Impact metric", "Impact (expected)", "Impact low", "Impact high", "Impact basis", "Status", "Why (finding)", "How to do it", "Source action", "Evidence"]
ITEM_W = {2: 46, 3: 30, 5: 30, 11: 16, 13: 28, 14: 34, 21: 60, 22: 70, 24: 40}


def workplan(p, out):
    b, c = _head(p, "SEO work plan")
    plan = p.get("plan") or {}
    items = _rows(p.get("items"))
    fit, extra = [i for i in items if i.get("fits_capacity")], [i for i in items if not i.get("fits_capacity")]
    cap = plan.get("capacity") or {}
    b.fact("Capacity in the brief", "%s developer hour(s) and %s content piece(s) a month" % ("not given" if cap.get("dev_hours_per_month") is None else cap.get("dev_hours_per_month"), "not given" if cap.get("content_per_month") is None else cap.get("content_per_month")))
    b.fact("Items that fit", len(fit))
    b.fact("Hours in the plan that fits", round(sum(i.get("effort_hours") or 0 for i in fit), 1))
    b.fact("Needed for the objective, beyond capacity", len(extra))
    need = cap.get("would_need") or {}
    b.fact("Capacity that would fit everything", "%s developer hour(s) and %s content piece(s) a month" % (need.get("dev_hours_per_month"), need.get("content_per_month")))
    b.fact("Progress", "%d done · %d in progress · %d to do" % (sum(1 for i in fit if i.get("status") == "done"), sum(1 for i in fit if i.get("status") == "doing"), sum(1 for i in fit if i.get("status") == "todo")))
    b.fact("How the plan is built", plan.get("strategy"))
    b.fact("Note", RECOMMEND)
    b.fact("Generated", p.get("generated_at"))
    b.sheet("Work plan", ITEM_HEAD, [_item_row(n, i) for n, i in enumerate(fit, 1)], ITEM_W, ints=(16, 17, 18), dec=(7,), priority_col=8, empty="No work plan yet — run the campaign builder through to the SEO campaign architect.")
    months = [m.get("month") for m in _rows(plan.get("months"))]
    ws_names = [w.get("workstream") for w in _rows(plan.get("workstreams"))]
    grid = []
    for w in _rows(plan.get("workstreams")):
        row = [w.get("label")]
        for m in months:
            tot = 0.0
            for i in fit:
                if i.get("workstream") != w.get("workstream") or i.get("start_month") not in months:
                    continue
                s, e = months.index(i["start_month"]), months.index(i["end_month"]) if i.get("end_month") in months else months.index(i["start_month"])
                e = max(s, e)
                if s <= months.index(m) <= e:
                    tot += (i.get("effort_hours") or 0) / float(e - s + 1)
            row.append(round(tot, 1) if tot else None)
        row.append(w.get("effort_hours"))
        grid.append(row)
    b.sheet("Month view (hours)", ["Workstream"] + months + ["Total hours"], grid, {0: 32}, dec=tuple(range(1, len(months) + 2)))
    b.sheet("Capacity by month", ["Month", "Items starting", "Hours (all owners)", "Developer hours", "Developer capacity", "Content pieces", "Content capacity", "SEO hours", "PR hours", "Designer hours"],
            [[m.get("month"), m.get("items"), m.get("effort_hours"), m.get("dev_hours"), m.get("capacity_hours"), m.get("content_items"), m.get("content_capacity"), _g(m, "by_owner", "seo"), _g(m, "by_owner", "pr"), _g(m, "by_owner", "designer")] for m in _rows(plan.get("months"))], dec=(2, 3, 7, 8, 9))
    b.sheet("Beyond capacity", ITEM_HEAD, [_item_row(n, i) for n, i in enumerate(extra, 1)], ITEM_W, ints=(16, 17, 18), dec=(7,), priority_col=8, empty="Every item fits the capacity in the brief.")
    b.sheet("Workstreams", ["Workstream", "Items", "Hours", "Proves it is working", "Beyond capacity"], [[w.get("label"), w.get("items"), w.get("effort_hours"), w.get("kpi"), w.get("extra_items")] for w in _rows(plan.get("workstreams"))], {3: 60}, dec=(2,))
    b.sheet("Measurement plan", ["Workstream", "Metric", "Should start to show by", "Lag (months, assumed)", "Where to look"], [[m.get("label"), m.get("metric"), m.get("shows_by"), m.get("lag_months"), m.get("where")] for m in _rows(plan.get("measurement"))], {1: 56, 4: 50})
    b.sheet("Risks", ["Risk / guardrail"], [[r] for r in (plan.get("risks") or []) if isinstance(r, str)], {0: 140})
    _ = ws_names
    return b.save(out)


def keywords(p, out):
    b, c = _head(p, "keyword portfolio")
    o = _g(p, "agents", "keywords", "output") or {}
    port = _rows(o.get("portfolio"))
    b.fact("Portfolio keywords", len(port))
    b.fact("Tracked keywords", o.get("tracked"))
    b.fact("Win-probability model", "%s — %s" % (_g(o, "model", "status") or "not available", _txt(_g(o, "model", "metrics")) or "no measured metrics"))
    b.fact("Reading the numbers", "Volume and difficulty are third-party estimates. Position is from the brand's own tracking. Win probabilities come from the model above and are probabilities, not promises.")
    b.fact("Generated", p.get("generated_at"))
    b.sheet("Portfolio", ["Keyword", "Cluster", "Type", "Intent", "Volume (est.)", "Difficulty (est.)", "Position now", "P(top 3)", "P(top 10)", "Target position", "Target month", "Target page", "Page action", "Expected clicks / month", "Expected conversions / month", "Basis"],
            [[r.get("keyword"), r.get("cluster"), r.get("kw_type"), r.get("intent"), r.get("volume"), r.get("difficulty"), r.get("position"), r.get("win_prob_top3"), r.get("win_prob_top10"), r.get("target_position"), r.get("target_month"), r.get("target_page"),
              r.get("page_action"), r.get("exp_clicks"), r.get("exp_conversions"), r.get("basis")] for r in port], {0: 38, 1: 28, 11: 34}, pct=(7, 8), ints=(4, 13), dec=(5, 6, 14), empty="The keyword selection agent has no finished run.")
    b.sheet("Mix by type", ["Type", "Keywords", "Share", "Why"], [[r.get("kw_type"), r.get("count"), r.get("share"), r.get("why")] for r in _rows(o.get("mix"))], {3: 80}, pct=(2,))
    b.sheet("Clusters", ["Cluster", "Keywords", "Volume (est.)", "Target page", "Page action"], [[r.get("cluster"), r.get("keywords"), r.get("volume"), r.get("target_page"), r.get("page_action")] for r in _rows(o.get("clusters"))], {0: 34, 3: 40}, ints=(2,))
    b.sheet("Excluded", ["Keyword", "Why it was left out"], [[r.get("keyword"), r.get("why")] for r in _rows(o.get("excluded"))], {0: 40, 1: 90})
    an = _g(p, "agents", "analyser", "output") or {}
    for w in ("30", "60"):
        W = _g(an, "windows", w) or {}
        b.sheet("Status board %s days" % w, ["Keyword", "Cluster", "Status", "AI", "Sub-tags", "Position before", "Position now", "Change", "URL", "Clicks", "Impressions", "Reason", "Reason basis", "Action", "Strategy", "Priority"],
                [[r.get("keyword"), r.get("cluster"), r.get("status"), r.get("ai"), r.get("sub_tags"), r.get("pos_prev"), r.get("pos_now"), r.get("delta"), r.get("url"), r.get("clicks"), r.get("impressions"), r.get("reason"), r.get("reason_basis"), r.get("action"), r.get("strategy"), r.get("priority")]
                 for r in _rows(W.get("keywords"))], {0: 36, 8: 34, 11: 50, 13: 50, 14: 50}, ints=(9, 10), dec=(5, 6, 7), priority_col=15,
                empty="The keyword analyser has no finished run for the %s-day window." % w)
    return b.save(out)


def issues(p, out):
    b, c = _head(p, "technical issue register")
    o = _g(p, "agents", "technical", "output") or {}
    iss = _rows(o.get("issues"))
    b.fact("Technical health score", o.get("score"))
    b.fact("Issues", "%d (%s)" % (len(iss), ", ".join("%d %s" % (sum(1 for i in iss if i.get("severity") == s), s) for s in ("critical", "high", "medium", "low"))))
    b.fact("Crawl", _txt(o.get("crawl")))
    b.fact("Platform", _txt(_g(o, "platform", "cms")))
    b.fact("Note", RECOMMEND)
    b.fact("Generated", p.get("generated_at"))
    sev = {"critical": 1, "high": 2, "medium": 3, "low": 4}
    iss = sorted(iss, key=lambda i: sev.get(i.get("severity"), 9))
    b.sheet("Issue register", ["ID", "Area", "Check", "Severity", "Status", "URLs affected", "Sample URLs", "Template", "Why it matters", "Fix", "Effort (h)", "Risk", "Priority"],
            [[i.get("id"), i.get("area"), i.get("check"), i.get("severity"), i.get("status"), i.get("urls_affected"), i.get("sample_urls"), i.get("template"), i.get("why"), i.get("fix"), i.get("effort_hours"), i.get("risk"), sev.get(i.get("severity"))] for i in iss],
            {2: 40, 6: 46, 8: 50, 9: 60, 11: 30}, ints=(5,), dec=(10,), priority_col=12, empty="The technical agent has no finished run.")
    b.sheet("Areas", ["Area", "Score", "Pass", "Warn", "Fail"], [[a.get("area"), a.get("score"), a.get("pass"), a.get("warn"), a.get("fail")] for a in _rows(o.get("areas"))])
    b.sheet("Schema to add", ["Type", "Page type", "Why", "JSON-LD"], [[s.get("type"), s.get("page_type"), s.get("why"), s.get("jsonld") if isinstance(s.get("jsonld"), str) else json.dumps(s.get("jsonld"), indent=2) if s.get("jsonld") else None] for s in _rows(_g(o, "schema", "missing"))], {2: 50, 3: 90})
    b.sheet("Schema found", ["Type", "Pages"], [[s.get("type"), s.get("pages")] for s in _rows(_g(o, "schema", "found"))])
    b.sheet("JavaScript rendering", ["Template", "Sample URL", "Words (raw HTML)", "Words (rendered)", "Links (raw)", "Links (rendered)", "Risk"],
            [[t.get("template"), t.get("sample_url"), t.get("words_raw"), t.get("words_rendered"), t.get("links_raw"), t.get("links_rendered"), t.get("risk")] for t in _rows(_g(o, "js", "templates"))], {1: 44, 6: 40}, ints=(2, 3, 4, 5))
    b.sheet("Core Web Vitals (lab)", ["Template", "URL", "LCP", "INP", "CLS", "TTFB"], [[t.get("template"), t.get("url"), t.get("lcp"), t.get("inp"), t.get("cls"), t.get("ttfb")] for t in _rows(_g(o, "cwv", "lab"))], {1: 44})
    b.sheet("Where we win", ["Win"], [[_txt(w)] for w in (o.get("wins") or [])], {0: 120})
    return b.save(out)


def backlinks(p, out):
    b, c = _head(p, "backlink target list")
    o = _g(p, "agents", "backlinks", "output") or {}
    br = o.get("brand") if isinstance(o.get("brand"), dict) else {}
    b.fact("Referring domains (brand)", br.get("ref_domains"))
    b.fact("Domain rating (brand)", br.get("dr"))
    b.fact("Links needed per month", "%s (%s)" % (_g(o, "velocity", "needed_per_month"), _g(o, "velocity", "basis")))
    b.fact("Reading the numbers", "Referring domains and ratings come from a third-party link index — an estimate of the real link graph.")
    b.fact("Note", "Outreach is done by a person. The application sends nothing and contacts no one.")
    b.fact("Generated", p.get("generated_at"))
    b.sheet("Targets", ["Domain", "DR (est.)", "Relevance", "Why", "Method", "Priority"], [[t.get("domain"), t.get("dr"), t.get("relevance"), t.get("why"), t.get("method"), t.get("priority")] for t in _rows(o.get("targets"))],
            {0: 34, 3: 70, 4: 50}, priority_col=5, empty="The backlinks agent has no finished run (or backlinks are outside the scope selected in the brief).")
    b.sheet("Link intersect", ["Referring domain", "DR (est.)", "Links to"], [[t.get("ref_domain"), t.get("dr"), t.get("links_to")] for t in _rows(o.get("intersect"))], {0: 34, 2: 60})
    b.sheet("Competitors", ["Domain", "Referring domains", "DR (est.)", "Gap to the brand"], [[t.get("domain"), t.get("ref_domains"), t.get("dr"), t.get("gap")] for t in _rows(o.get("competitors"))], ints=(1, 3))
    b.sheet("Reclaim", ["Link to reclaim"], [[_txt(x)] for x in (br.get("reclaim") or [])], {0: 120})
    b.sheet("Toxic", ["Link to review"], [[_txt(x)] for x in (br.get("toxic") or [])], {0: 120})
    b.sheet("New and lost by month", ["Month", "New", "Lost"], [[m.get("month"), m.get("new"), m.get("lost")] for m in _rows(br.get("new_lost_monthly"))])
    b.sheet("Plan", ["Step"], [[_txt(x)] for x in (o.get("plan") or [])], {0: 140})
    return b.save(out)


def conversion(p, out):
    b, c = _head(p, "SEO to Conversion table")
    o = _g(p, "agents", "sales", "output") or {}
    b.fact("Conversions recorded", o.get("has_conversions"))
    b.fact("Value basis", o.get("value_basis"))
    b.fact("Limits", o.get("limits"))
    b.fact("Reading the numbers", "Clicks are from Search Console; sessions, key events and revenue from GA4. A rate with a zero denominator is left empty, never shown as 0.")
    b.fact("Generated", p.get("generated_at"))
    b.sheet("SEO to Conversion", ["Cluster", "Keyword group", "Landing page", "Clicks", "Sessions", "Engaged sessions", "Key events", "CVR", "Leads", "Sales", "Revenue", "Value per session", "Reasoning", "Action"],
            [[r.get("cluster"), r.get("keyword_group"), r.get("landing_page"), r.get("clicks"), r.get("sessions"), r.get("engaged_sessions"), r.get("key_events"), r.get("cvr"), r.get("leads"), r.get("sales"), r.get("revenue"), r.get("value_per_session"), r.get("reasoning"), r.get("action")]
             for r in _rows(o.get("table"))], {0: 30, 1: 30, 2: 36, 12: 60, 13: 60}, pct=(7,), ints=(3, 4, 5, 6, 8, 9, 10), dec=(11,), empty="The SEO to Sales agent has no finished run.")
    for key, name in (("high_traffic_low_cvr", "High traffic, low CVR"), ("low_traffic_high_cvr", "Low traffic, high CVR")):
        rows = _rows(_g(o, "quadrants", key))
        heads = sorted(set(k for r in rows for k in r.keys()))[:12]
        b.sheet(name, heads or ["Page"], [[r.get(h) for h in heads] for r in rows])
    for key, name in (("by_device", "By device"), ("by_location", "By location")):
        rows = _rows(o.get(key))
        heads = []
        for r in rows:
            for k in r.keys():
                if k not in heads:
                    heads.append(k)
        b.sheet(name, heads[:12] or ["—"], [[r.get(h) for h in heads[:12]] for r in rows])
    return b.save(out)


def changes(p, out):
    b, c = _head(p, "change document")
    ch = p.get("changes") or {}
    rows = _rows(ch.get("changes"))
    b.fact("What this is", RECOMMEND)
    b.fact("Changes", len(rows))
    for o in _rows(ch.get("by_owner")):
        b.fact(o.get("label"), "%s change(s)%s" % (o.get("changes"), "" if o.get("hours") is None else " · %s hour(s)" % o.get("hours")))
    for m in ch.get("missing") or []:
        b.fact("Missing", m)
    b.fact("How to read it", "One sheet per owner, sorted by page / template then priority (1 = do first). “Month” is the work-plan month; “beyond capacity” = needed for the objective but does not fit the team capacity in the brief. Effort marked “assumed” is a typical time for that kind of change.")
    b.fact("Generated", p.get("generated_at"))
    head = ["#", "Page / template", "Change type", "What to change", "Current value", "New value / how to do it", "Why", "Effort (h)", "Effort basis", "Priority", "Month", "Source", "Evidence", "Done? (tick by hand)"]
    width = {1: 40, 2: 20, 3: 40, 4: 46, 5: 70, 6: 56, 8: 24, 11: 24, 12: 40, 13: 14}
    owners = []
    for r in rows:
        if r.get("owner") not in owners:
            owners.append(r.get("owner"))
    row = lambda n, r: [n, r.get("page"), r.get("kind"), r.get("what"), r.get("current"), r.get("new_value"), r.get("why"), r.get("effort_hours"), r.get("effort_basis"), r.get("priority"), r.get("month"), r.get("source"), r.get("evidence"), None]
    b.sheet("All changes", ["Owner"] + head, [[OWNER.get(r.get("owner"), r.get("owner"))] + row(n, r) for n, r in enumerate(rows, 1)], dict((k + 1, v) for k, v in width.items()), dec=(8,), priority_col=10,
            empty="There is nothing to change yet: no agent has returned an action. Run the campaign builder first.")
    for o in owners:
        mine = [r for r in rows if r.get("owner") == o]
        b.sheet(OWNER.get(o, str(o)), head, [row(n, r) for n, r in enumerate(mine, 1)], width, dec=(7,), priority_col=9)
    return b.save(out)


KINDS = {"workplan": workplan, "keywords": keywords, "issues": issues, "backlinks": backlinks, "conversion": conversion, "changes": changes}


def build(inp):
    with open(inp["payload_path"], "r", encoding="utf-8") as fh:
        p = json.load(fh)
    try:
        os.remove(inp["payload_path"])
    except OSError:
        pass
    fn = KINDS.get(inp.get("kind"))
    if not fn:
        raise ValueError("unknown workbook kind %r" % inp.get("kind"))
    sheets = fn(p, inp["out"])
    log("workbook %s written: %d sheet(s), %d bytes" % (inp.get("kind"), len(sheets), os.path.getsize(inp["out"])))
    return {"path": inp["out"], "sheets": sheets, "bytes": os.path.getsize(inp["out"]), "kind": inp.get("kind")}


COMMANDS = {"planxlsx_build": build}
