"""The achievements workbook: seowins_export {out, result, meta{brand, period, compare, currency}} → {path, sheets}."""


def _d(x, key="vs_compare"):
    return (x or {}).get(key) or {}


def export(inp):
    import xlsxwriter
    res, meta, out = inp.get("result") or {}, inp.get("meta") or {}, inp["out"]
    wb = xlsxwriter.Workbook(out)
    head = wb.add_format({"bold": True, "bg_color": "#0F766E", "font_color": "#FFFFFF", "border": 1})
    pct = wb.add_format({"num_format": "0.0%"})
    num = wb.add_format({"num_format": "#,##0"})
    dec = wb.add_format({"num_format": "0.0"})
    wrap = wb.add_format({"text_wrap": True, "valign": "top"})
    names = []

    def sheet(name, headers, rows, widths=None, fmts=None):
        ws = wb.add_worksheet(name[:31])
        names.append(name)
        for j, h in enumerate(headers):
            ws.write(0, j, h, head)
            ws.set_column(j, j, (widths or {}).get(j, 16), (fmts or {}).get(j))
        for i, r in enumerate(rows, 1):
            for j, v in enumerate(r):
                if v is None:
                    continue
                ws.write(i, j, v)
        ws.freeze_panes(1, 0)
        return ws

    vis, rk, tv, au, ai, pg, at, ms, bi = (res.get(k) or {} for k in ("visibility", "rankings", "traffic_value", "authority", "ai", "pages", "attribution", "milestones", "brand_impact"))
    rows = [["Brand", meta.get("brand")], ["Period", meta.get("period")], ["Compared with", meta.get("compare") or "no comparison"], ["Clicks and impressions from", vis.get("source_label")], [], ["Achievement", "This period", "Comparison", "Change", "Basis"]]

    def line(label, dl, basis="observed"):
        rows.append([label, dl.get("now"), dl.get("before"), dl.get("change"), basis])
    t = vis.get("totals") or {}
    line("Organic clicks", _d(t.get("clicks")))
    line("Organic impressions", _d(t.get("impressions")))
    line("Non-brand clicks", _d((vis.get("non_brand") or {}).get("clicks")))
    line("Brand clicks", _d((vis.get("brand") or {}).get("clicks")))
    line("Tracked keywords on page one (start → end of period)", {"now": (rk.get("page_one") or {}).get("now"), "before": (rk.get("page_one") or {}).get("before"), "change": (rk.get("page_one") or {}).get("change")})
    line("Tracked keywords in the top 3 (start → end of period)", rk.get("top3") or {})
    o = tv.get("organic") or {}
    line("Organic sessions", _d(o.get("sessions")))
    line("Organic key events", _d(o.get("key_events")))
    mv = tv.get("media_value") or {}
    rows.append(["Equivalent media value (%s)" % (mv.get("currency") or ""), mv.get("value"), mv.get("before"), mv.get("change"), "estimated; range %s – %s" % (round(mv["low"]) if mv.get("low") is not None else "—", round(mv["high"]) if mv.get("high") is not None else "—")])
    rows.append(["Referring domains gained (net)", au.get("net"), (au.get("net_delta") or {}).get("before"), (au.get("net_delta") or {}).get("change"), "third-party index"])
    ov = ai.get("overall") or {}
    rows.append(["AI answers: mention rate", ov.get("mention_rate"), None, None, "n = %s answers" % ov.get("n") if ov else "not measured"])
    sheet("Summary", ["", "", "", "", ""], rows, {0: 52, 1: 18, 2: 18, 3: 12, 4: 40}, {3: pct})
    sheet("Daily", ["Date", "Clicks", "Impressions", "Position", "Brand clicks", "Non-brand clicks", "Comparison clicks"],
          [[s.get("date"), s.get("clicks"), s.get("impressions"), s.get("position"), s.get("brand_clicks"), s.get("non_brand_clicks"), s.get("cmp_clicks")] for s in vis.get("series") or []], {0: 12}, {3: dec})
    sheet("Position bands", ["Band", "Start of period", "End of period"], [[b.get("label"), b.get("start"), b.get("end")] for b in rk.get("bands") or []], {0: 18})
    krow = lambda r: [r.get("keyword"), r.get("cluster"), r.get("source"), r.get("before"), r.get("after"), r.get("change"), r.get("before_date"), r.get("after_date"), r.get("url")]
    kh = ["Keyword", "Cluster", "Position source", "Position at start", "Position at end", "Places gained (+) / lost (-)", "Start reading", "End reading", "URL"]
    sheet("Keywords", kh, [krow(r) for r in rk.get("rows") or []], {0: 40, 1: 22, 8: 50})
    mrows = []
    for key, label in (("entered_top3", "Entered top 3"), ("entered_top10", "Entered page one"), ("new_rankings", "New ranking"), ("climbers", "Climbed"), ("fell", "Fell back")):
        for r in (rk.get("movers") or {}).get(key) or []:
            mrows.append([label] + krow(r))
    sheet("Movers", ["Movement"] + kh, mrows, {0: 18, 1: 40, 2: 22, 9: 50})
    sheet("Pages that won", ["Page", "Clicks", "Clicks before", "Gain", "Impressions", "Impressions before"],
          [[p.get("page"), p["clicks"].get("now"), p["clicks"].get("before"), p.get("gain"), p["impressions"].get("now"), p["impressions"].get("before")] for p in pg.get("gainers") or []], {0: 60}, {1: num, 2: num, 3: num, 4: num, 5: num})
    sheet("AI answers", ["Engine", "Answers (n)", "Mentions", "Mention rate", "Citations", "Citation rate", "Change first → last run (points)", "Read"],
          [[e.get("label"), e.get("n"), e.get("mentions"), e.get("mention_rate"), e.get("cited"), e.get("citation_rate"), e.get("change_points"), e.get("verdict")] for e in (ai.get("engines") or [])], {0: 20, 6: 30, 7: 24}, {3: pct, 5: pct, 6: dec})
    sheet("Work shipped", ["Date", "Workstream", "Item", "Page", "Clicks 28 days before", "Clicks 28 days after", "Change", "Rest of site change", "Read"],
          [[i.get("done_on"), i.get("workstream"), i.get("title"), i.get("page"), (i.get("clicks") or {}).get("before"), (i.get("clicks") or {}).get("now"), (i.get("clicks") or {}).get("change"), (i.get("site") or {}).get("change"), i.get("sentence")]
           for i in at.get("items") or []], {2: 50, 3: 44, 8: 70}, {6: pct, 7: pct})
    sheet("Milestones", ["Date", "Milestone", "Detail"], [[m.get("date"), m.get("title"), m.get("detail")] for m in ms.get("items") or []], {1: 56, 2: 80})
    grows = []
    for k, b in (("Visibility", vis), ("Rankings", rk), ("Pages", pg), ("Business outcome", tv), ("Authority", au), ("AI answers", ai), ("Brand impact", bi), ("Work shipped", at), ("Milestones", ms)):
        grows.append([k, "Method", b.get("method")])
        for g in b.get("gaps") or []:
            grows.append([k, "Not measured", g])
    ws = sheet("How this is measured", ["Block", "", "Text"], grows, {0: 20, 1: 14, 2: 140})
    ws.set_column(2, 2, 140, wrap)
    wb.close()
    return {"path": out, "sheets": names}
