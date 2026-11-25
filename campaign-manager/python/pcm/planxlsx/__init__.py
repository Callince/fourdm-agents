"""The downloadable media plan (.xlsx): Summary, Media plan, Monthly phasing, Funnel & audiences,
Benchmarks, Past learnings, Competitors, Objective, Assumptions. Built with openpyxl; every figure
comes from the stored plan and agent outputs — nothing is recomputed differently here."""
from pcm.util import log

BRAND = "5B21B6"
ACCENTS = {"Awareness": "DBEAFE", "Consideration": "FCE7F3", "Conversion": "DCFCE7", "Retention": "FEF3C7"}


def _styles():
    from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
    thin = Side(style="thin", color="E5E7EB")
    return {
        "title": Font(name="Calibri", size=18, bold=True, color=BRAND),
        "sub": Font(name="Calibri", size=11, color="6B7280"),
        "h": Font(name="Calibri", size=10, bold=True, color="FFFFFF"),
        "hfill": PatternFill("solid", fgColor=BRAND),
        "bold": Font(name="Calibri", size=10, bold=True),
        "cell": Font(name="Calibri", size=10),
        "wrap": Alignment(wrap_text=True, vertical="top"),
        "center": Alignment(horizontal="center", vertical="center", wrap_text=True),
        "border": Border(left=thin, right=thin, top=thin, bottom=thin),
        "total": PatternFill("solid", fgColor="EDE9FE"),
        "fill": lambda c: PatternFill("solid", fgColor=c),
    }


def _table(ws, top, headers, rows, st, widths=None, money_cols=(), int_cols=(), pct_cols=(), currency_fmt='#,##0', stage_col=None):
    from openpyxl.utils import get_column_letter
    for j, h in enumerate(headers, 1):
        c = ws.cell(row=top, column=j, value=h)
        c.font, c.fill, c.alignment, c.border = st["h"], st["hfill"], st["center"], st["border"]
    ws.row_dimensions[top].height = 30
    for i, r in enumerate(rows, top + 1):
        for j, v in enumerate(r, 1):
            c = ws.cell(row=i, column=j, value=v)
            c.font, c.alignment, c.border = st["cell"], st["wrap"], st["border"]
            if (j - 1) in money_cols and isinstance(v, (int, float)):
                c.number_format = currency_fmt
            elif (j - 1) in int_cols and isinstance(v, (int, float)):
                c.number_format = "#,##0"
            elif (j - 1) in pct_cols and isinstance(v, (int, float)):
                c.number_format = "0.0%"
        if stage_col is not None and len(r) > stage_col and r[stage_col] in ACCENTS:
            ws.cell(row=i, column=stage_col + 1).fill = st["fill"](ACCENTS[r[stage_col]])
    for j, _ in enumerate(headers, 1):
        w = (widths or {}).get(j - 1)
        if w is None:
            longest = max([len(str(headers[j - 1]))] + [len(str(r[j - 1])) for r in rows if len(r) >= j and r[j - 1] is not None] or [8])
            w = max(10, min(46, longest + 2))
        ws.column_dimensions[get_column_letter(j)].width = w
    return top + len(rows) + 1


def _lines(ws, top, title, items, st, width_cols=8):
    if not items:
        return top
    ws.cell(row=top, column=1, value=title).font = st["bold"]
    top += 1
    for it in items:
        txt = it if isinstance(it, str) else (it.get("text") or it.get("title") or it.get("name") or str(it))
        c = ws.cell(row=top, column=1, value="• " + str(txt))
        c.font, c.alignment = st["cell"], st["wrap"]
        ws.merge_cells(start_row=top, start_column=1, end_row=top, end_column=width_cols)
        ws.row_dimensions[top].height = max(15, 15 * (1 + len(str(txt)) // 110))
        top += 1
    return top + 1


def _num(v):
    return v if isinstance(v, (int, float)) else None


def plan_xlsx(inp):
    import openpyxl
    c = inp["campaign"]
    items = inp.get("items") or []
    ag = inp.get("agents") or {}
    cur = (c.get("budget") or {}).get("currency") or "INR"
    sym = {"INR": "₹", "USD": "$", "EUR": "€", "GBP": "£"}.get(cur, cur + " ")
    cfmt = '"%s"#,##0' % sym
    st = _styles()
    wb = openpyxl.Workbook()

    # ── Summary ──
    ws = wb.active
    ws.title = "Summary"
    ws["A1"] = "%s — digital performance / paid media plan" % c.get("brand", "")
    ws["A1"].font = st["title"]
    ws["A2"] = c.get("name", "")
    ws["A2"].font = st["sub"]
    total = sum(_num(i.get("budget")) or 0 for i in items)
    facts = [
        ("Brand", c.get("brand")), ("Category", c.get("category")), ("Period", "%s → %s" % (c.get("start_date") or "—", c.get("end_date") or "—")),
        ("Geography", c.get("geography")), ("Objective", c.get("objective")), ("Budget stated", (c.get("budget") or {}).get("total")),
        ("Budget planned", total), ("Line items", len(items)), ("Brand URL", c.get("brand_url")), ("Landing page", c.get("landing_url")),
        ("Competitors", ", ".join(x.get("name", "") for x in (c.get("competitors") or []))),
        ("Mediums selected", ", ".join("%s · %s" % (m.get("platform"), m.get("sub")) for m in (c.get("mediums") or []))),
        ("Generated", inp.get("generated_at")),
    ]
    n_edited = sum(1 for i in items if i.get("base_budget") is not None)
    if n_edited:
        facts.insert(7, ("Budgets edited", "%d line budget(s) were changed by the user after the architect built the plan; shares, phasing and projections are recalculated from the edited figures." % n_edited))
    leads_total = sum(_num(i.get("est_leads")) or 0 for i in items)
    conv = _num(c.get("sales_conversion_pct")) or 0
    if leads_total:
        extra = [("Projected leads", int(round(leads_total))), ("Overall plan CPL", "%s%s (plan budget ÷ projected leads)" % (sym, format(int(round(total / leads_total)), ",")))]
        if conv > 0:
            sales = leads_total * conv / 100.0
            extra += [("Sales conversion of leads", "%s%% (entered by the client team)" % ("%g" % conv)), ("Projected sales", int(round(sales))), ("Overall plan CPA", "%s%s (plan budget ÷ projected sales)" % (sym, format(int(round(total / sales)), ",")))]
        else:
            extra.append(("Overall plan CPA", "not worked out — the sales conversion % of leads has not been entered"))
        facts[7:7] = extra
    rv = ((inp.get("agents") or {}).get("architect") or {}).get("review") or {}
    for v in (rv.get("requirements") or [])[:20]:
        label = {"met": "Met", "addressed": "Addressed", "nearest": "Nearest possible", "not_achievable": "Not achievable", "needs_input": "Needs input", "recorded": "Recorded"}.get(v.get("status"), "")
        facts.append(("Review round %s — %s" % (rv.get("round"), label), "%s — %s" % (v.get("text") or "", v.get("explanation") or "")))
    stated = _num((c.get("budget") or {}).get("total")) or 0
    if stated and stated - total >= 1:
        facts.insert(7, ("Unallocated", "%s%s of the stated budget is held back and not yet placed on any line." % (sym, format(int(round(stated - total)), ","))))
    for i, (k, v) in enumerate(facts, 4):
        a = ws.cell(row=i, column=1, value=k)
        a.font = st["bold"]
        b = ws.cell(row=i, column=2, value=v)
        b.font, b.alignment = st["cell"], st["wrap"]
        if k.startswith("Budget") and isinstance(v, (int, float)):
            b.number_format = cfmt
    ws.column_dimensions["A"].width = 20
    ws.column_dimensions["B"].width = 100
    row = 4 + len(facts) + 1
    by_platform = {}
    for it in items:
        p = it.get("platform") or "—"
        d = by_platform.setdefault(p, {"budget": 0, "leads": 0, "n": 0})
        d["budget"] += _num(it.get("budget")) or 0
        d["leads"] += _num(it.get("est_leads")) or 0
        d["n"] += 1
    rows = [[p, d["n"], d["budget"], (d["budget"] / total) if total else None, d["leads"] or None, (d["budget"] / d["leads"]) if d["leads"] else None] for p, d in sorted(by_platform.items(), key=lambda kv: -kv[1]["budget"])]
    if rows:
        ws.cell(row=row, column=1, value="Budget by platform").font = st["bold"]
        _table(ws, row + 1, ["Platform", "Line items", "Budget", "Share", "Est. leads", "Est. CPL"], rows, st, widths={0: 20, 1: 100}, money_cols=(2, 5), int_cols=(1, 4), pct_cols=(3,), currency_fmt=cfmt)

    # ── Media plan ──
    ws = wb.create_sheet("Media plan")
    headers = ["#", "Platform", "Medium / placement", "Campaign", "Campaign type", "Funnel stage", "Audience", "Targeting", "Geography", "Communication narrative",
               "Formats", "Bidding", "Budget", "Share", "KPI", "KPI target", "Line objective", "Est. impressions", "Est. clicks", "Est. leads", "CPM", "CPC", "CPL",
               "Retargeting", "Funnel outcome", "Rationale"]
    rows = []
    for n, it in enumerate(items, 1):
        rows.append([n, it.get("platform"), it.get("medium"), it.get("campaign_name"), it.get("campaign_type"), it.get("funnel_stage"), it.get("audience"), it.get("targeting"),
                     it.get("geo"), it.get("narrative"), it.get("formats"), it.get("bidding"), _num(it.get("budget")), _num(it.get("share")), it.get("kpi"), it.get("kpi_target"),
                     it.get("objective"), _num(it.get("est_impressions")), _num(it.get("est_clicks")), _num(it.get("est_leads")), _num(it.get("cpm")), _num(it.get("cpc")),
                     _num(it.get("cpl")), "Yes" if it.get("is_retargeting") else "", it.get("funnel_outcome"), it.get("rationale")])
    w = {0: 5, 1: 14, 2: 22, 3: 30, 4: 18, 5: 14, 6: 34, 7: 34, 8: 20, 9: 44, 10: 22, 11: 22, 12: 14, 13: 8, 14: 14, 15: 20, 16: 28, 17: 14, 18: 12, 19: 11, 20: 10, 21: 10, 22: 10, 23: 11, 24: 30, 25: 46}
    end = _table(ws, 1, headers, rows, st, widths=w, money_cols=(12, 20, 21, 22), int_cols=(17, 18, 19), pct_cols=(13,), currency_fmt=cfmt, stage_col=5)
    if rows:
        t = ws.cell(row=end, column=4, value="TOTAL")
        t.font = st["bold"]
        for col in (13, 18, 19, 20):
            cc = ws.cell(row=end, column=col, value="=SUM(%s2:%s%d)" % (openpyxl.utils.get_column_letter(col), openpyxl.utils.get_column_letter(col), end - 1))
            cc.font, cc.fill = st["bold"], st["total"]
            cc.number_format = cfmt if col == 13 else "#,##0"
    ws.freeze_panes = "E2"
    ws.auto_filter.ref = "A1:%s%d" % (openpyxl.utils.get_column_letter(len(headers)), max(1, len(rows) + 1))

    # ── Monthly phasing ──
    months = [m.get("month") for m in ((c.get("budget") or {}).get("monthly") or [])]
    for it in items:
        for m in it.get("monthly") or []:
            if m.get("month") not in months:
                months.append(m.get("month"))
    if months:
        ws = wb.create_sheet("Monthly phasing")
        rows = []
        for it in items:
            mm = {m.get("month"): _num(m.get("amount")) or 0 for m in (it.get("monthly") or [])}
            rows.append([it.get("platform"), it.get("medium"), it.get("campaign_name")] + [mm.get(m, 0) for m in months] + [_num(it.get("budget"))])
        end = _table(ws, 1, ["Platform", "Medium", "Campaign"] + months + ["Total"], rows, st, widths={0: 14, 1: 22, 2: 32}, money_cols=tuple(range(3, 4 + len(months))), currency_fmt=cfmt)
        if rows:
            ws.cell(row=end, column=3, value="TOTAL").font = st["bold"]
            for col in range(4, 5 + len(months)):
                L = openpyxl.utils.get_column_letter(col)
                cc = ws.cell(row=end, column=col, value="=SUM(%s2:%s%d)" % (L, L, end - 1))
                cc.font, cc.fill, cc.number_format = st["bold"], st["total"], cfmt
        ws.freeze_panes = "D2"

    # ── Funnel & audiences ──
    ws = wb.create_sheet("Funnel & audiences")
    order = ["Awareness", "Consideration", "Conversion", "Retention"]
    rows = []
    for it in sorted(items, key=lambda i: (order.index(i.get("funnel_stage")) if i.get("funnel_stage") in order else 9, -(_num(i.get("budget")) or 0))):
        rows.append([it.get("funnel_stage"), it.get("platform"), it.get("campaign_name"), it.get("audience"), "Yes" if it.get("is_retargeting") else "", it.get("funnel_outcome"), _num(it.get("budget"))])
    end = _table(ws, 1, ["Funnel stage", "Platform", "Campaign", "Audience", "Retargeting", "Outcome at this stage / where the audience flows next", "Budget"], rows, st,
                 widths={0: 16, 1: 14, 2: 32, 3: 44, 4: 12, 5: 60, 6: 14}, money_cols=(6,), currency_fmt=cfmt, stage_col=0)
    arch = ag.get("architect") or {}
    end = _lines(ws, end + 1, "Audience flow", arch.get("audience_flow"), st, 7)
    _lines(ws, end, "Saved audiences to reuse", arch.get("saved_audiences"), st, 7)

    # ── Benchmarks ──
    b = (ag.get("benchmarks") or {}).get("benchmarks") or []
    if b:
        ws = wb.create_sheet("Benchmarks")
        rows = [[x.get("platform"), x.get("medium"), _num(x.get("cpm")), _num(x.get("cpc")), _num(x.get("ctr")), _num(x.get("cvr")), _num(x.get("cpl")),
                 _num((x.get("range") or {}).get("low")), _num((x.get("range") or {}).get("high")), x.get("confidence"),
                 "; ".join("%s: %s" % (k, v) for k, v in (x.get("basis") or {}).items() if v not in (None, "", False))] for x in b]
        end = _table(ws, 1, ["Platform", "Medium", "CPM", "CPC", "CTR", "CVR", "CPL", "CPL low", "CPL high", "Confidence", "Basis (measured / estimated / assumed)"], rows, st,
                     widths={0: 14, 1: 24, 10: 70}, money_cols=(2, 3, 6, 7, 8), pct_cols=(4, 5), currency_fmt=cfmt.replace("#,##0", "#,##0.00"))
        end = _lines(ws, end + 1, "Least-cost path", (ag.get("benchmarks") or {}).get("least_cost_path"), st, 11)
        _lines(ws, end, "Optimisations to apply", (ag.get("benchmarks") or {}).get("optimisations"), st, 11)

    # ── Past learnings ──
    p = ag.get("past") or {}
    if p.get("has_data"):
        ws = wb.create_sheet("Past learnings")
        rows = [[x.get("platform"), x.get("medium"), x.get("campaign"), x.get("adset"), x.get("narrative"), _num(x.get("spend")), _num(x.get("cpm")), _num(x.get("cpc")), _num(x.get("cpl")), _num(x.get("leads"))]
                for x in (p.get("final_table") or [])[:500]]
        end = _table(ws, 1, ["Platform", "Medium", "Campaign", "Ad set", "Narrative", "Spend", "CPM", "CPC", "CPL", "Leads"], rows, st,
                     widths={2: 34, 3: 30, 4: 40}, money_cols=(5, 6, 7, 8), int_cols=(9,), currency_fmt=cfmt)
        end = _lines(ws, end + 1, "Learnings", p.get("learnings"), st, 10)
        end = _lines(ws, end, "Continue", p.get("continue"), st, 10)
        end = _lines(ws, end, "Drop", p.get("drop"), st, 10)
        _lines(ws, end, "Optimisations", p.get("optimisations"), st, 10)
        ws.freeze_panes = "A2"

    # ── Competitors ──
    k = ag.get("competitors") or {}
    if k.get("final_table") or k.get("competitors"):
        ws = wb.create_sheet("Competitors")
        ws["A1"] = "Competitor spend and cost figures are ESTIMATES unless marked observed — ad platforms do not publish them."
        ws["A1"].font = st["bold"]
        rows = [[x.get("competitor"), x.get("platform"), x.get("medium"), x.get("campaign"), x.get("adset"), x.get("narrative"), _num(x.get("spend_low")), _num(x.get("spend_high")), x.get("cost_note"), x.get("outcome_note"), x.get("basis")]
                for x in (k.get("final_table") or [])[:500]]
        end = _table(ws, 3, ["Competitor", "Platform", "Medium", "Campaign", "Ad set", "Narrative", "Spend low", "Spend high", "Cost note", "Outcome note", "Basis"], rows, st,
                     widths={3: 30, 5: 44, 8: 30, 9: 30}, money_cols=(6, 7), currency_fmt=cfmt)
        _lines(ws, end + 1, "Learnings", k.get("learnings"), st, 11)

    # ── Objective / assumptions ──
    ws = wb.create_sheet("Objective & assumptions")
    ws.column_dimensions["A"].width = 30
    for col in "BCDEFGH":
        ws.column_dimensions[col].width = 22
    o = ag.get("objective") or {}
    r = 1
    ws.cell(row=r, column=1, value="Objective as stated").font = st["bold"]
    cc = ws.cell(row=r, column=2, value=c.get("objective"))
    cc.alignment = st["wrap"]
    ws.merge_cells(start_row=r, start_column=2, end_row=r, end_column=8)
    ws.row_dimensions[r].height = 45
    r += 2
    targets = o.get("targets") or []
    if targets:
        r = _table(ws, r, ["Target", "Value", "Unit", "By when", "Basis"], [[t.get("metric"), t.get("value"), t.get("unit"), t.get("by"), t.get("basis")] for t in targets], st, widths={0: 30}) + 1
    r = _lines(ws, r, "Success criteria", o.get("success_criteria"), st)
    r = _lines(ws, r, "Plan assumptions", arch.get("assumptions"), st)
    r = _lines(ws, r, "Budget assumptions", (ag.get("budget") or {}).get("assumptions"), st)
    r = _lines(ws, r, "Risks", (arch.get("risks") or []) + ((ag.get("budget") or {}).get("risks") or []), st)
    _lines(ws, r, "How each agent wrote its part", ["%s — %s" % (kk, vv) for kk, vv in (inp.get("provenance") or {}).items()], st)

    wb.save(inp["out"])
    log("Wrote %s (%d line items, %d sheets)" % (inp["out"], len(items), len(wb.sheetnames)))
    return {"path": inp["out"], "sheets": wb.sheetnames, "items": len(items), "total": total}


COMMANDS = {"plan_xlsx": plan_xlsx}
