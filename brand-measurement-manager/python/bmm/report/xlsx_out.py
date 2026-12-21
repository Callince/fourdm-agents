"""The workbook (xlsxwriter): every fact of every section, the findings, the gaps and the scorecard."""
from bmm.report import model
from bmm.report.model import clean


def build(doc, out):
    import datetime
    import xlsxwriter
    wb = xlsxwriter.Workbook(out, {"strings_to_numbers": False, "strings_to_formulas": False, "strings_to_urls": False})
    gen = clean(doc.get("generated"))
    try:
        stamp = datetime.datetime.strptime(gen[:10], "%Y-%m-%d")
    except ValueError:
        stamp = datetime.datetime(2000, 1, 1)
    wb.set_properties({"title": "Brand measurement report: %s" % clean(doc.get("brand")), "author": "Brand Measurement Manager", "created": stamp})
    head = wb.add_format({"bold": True, "bg_color": "#0F766E", "font_color": "#FFFFFF", "border": 1, "valign": "top"})
    wrap = wb.add_format({"text_wrap": True, "valign": "top"})
    top = wb.add_format({"valign": "top"})
    bold = wb.add_format({"bold": True, "valign": "top"})
    names = []

    def sheet(name, headers, rows, widths):
        base = "".join(ch for ch in clean(name) if ch not in "[]:*?/\\")[:31] or "Sheet"
        nm, k = base, 2
        while nm.lower() in [n.lower() for n in names]:
            nm = "%s %d" % (base[:28], k)
            k += 1
        names.append(nm)
        ws = wb.add_worksheet(nm)
        for j, h in enumerate(headers):
            ws.write_string(0, j, h, head)
            ws.set_column(j, j, widths[j] if j < len(widths) else 16, wrap if (widths[j] if j < len(widths) else 16) >= 40 else top)
        for i, r in enumerate(rows, 1):
            for j, v in enumerate(r):
                if v is None or v == "":
                    continue
                if isinstance(v, bool):
                    ws.write_string(i, j, "yes" if v else "no")
                elif isinstance(v, (int, float)):
                    if model.num(v) is not None:
                        ws.write_number(i, j, v)
                else:
                    ws.write_string(i, j, clean(v))
        ws.freeze_panes(1, 0)
        if rows:
            ws.autofilter(0, 0, len(rows), len(headers) - 1)
        return ws

    period, cmp_, ov = doc.get("period") or {}, doc.get("compare"), doc.get("overview") or {}
    about = [["Brand", clean(doc.get("brand"))], ["Measurement brief", clean(doc.get("brief_name"))], ["Period", "%s to %s" % (period.get("from"), period.get("to"))],
             ["Compared with", "%s to %s" % (cmp_.get("from"), cmp_.get("to")) if cmp_ else "no comparison period"], ["Generated", gen], ["Currency", clean(doc.get("currency"))],
             ["Demo brand (synthetic figures)", "yes" if doc.get("is_demo") else "no"], ["Headline", clean(ov.get("headline"))], ["Headline source", model.source_line(ov, "read of the whole picture")]]
    about += [["Method", n] for n in model.method_notes(doc)]
    ws = wb.add_worksheet("About")
    names.append("About")
    ws.set_column(0, 0, 30, bold)
    ws.set_column(1, 1, 120, wrap)
    for i, (a, b) in enumerate(about):
        ws.write_string(i, 0, a)
        ws.write_string(i, 1, b)

    rows = []
    for g in doc.get("scorecard") or []:
        if not g.get("tiles"):
            rows.append([g.get("part"), g.get("title"), "Not measured", None, None, None, None, None, None, None, clean(g.get("error") or g.get("note"))])
        for t in g.get("tiles") or []:
            rows.append([g.get("part"), g.get("title"), t.get("label"), t.get("now"), t.get("before"), t.get("change"), t.get("basis") or "observed",
                         model.num(t.get("now_value")), model.num(t.get("before_value")), model.num(t.get("change_value")), clean(t.get("note"))])
    sheet("Scorecard", ["Part", "Area", "Measure", "This period", "Comparison", "Change", "Basis", "This period (number)", "Comparison (number)", "Change (fraction)", "Note"],
          rows, [6, 24, 44, 16, 16, 12, 12, 18, 18, 16, 60])

    frows, grows = [], []
    for s in doc.get("sections") or []:
        facts = model.facts_of(s)
        sheet(s.get("title") or s.get("key"), ["Id", "Group", "Label", "Display", "Value (number)", "Unit", "Basis", "Source"],
              [[f["id"], clean(f.get("group")), clean(f.get("label")), clean(f.get("display")), model.num(f.get("value")), clean(f.get("unit")), model.basis_of(f), clean(f.get("source"))] for f in facts],
              [30, 22, 64, 22, 16, 10, 12, 28])
        src = "council" if s.get("source") == "council" else "rules"
        for f in s.get("findings") or []:
            frows.append([clean(s.get("title")), src, model.KIND.get(f.get("kind"), "Learning"), clean(f.get("title")), clean(f.get("body")), clean(f.get("action")), clean(f.get("confidence")),
                          model.HORIZON.get(f.get("horizon"), ""), int(f["agree"]) if model.num(f.get("of")) else None, int(f["of"]) if model.num(f.get("of")) else None,
                          ", ".join(clean(e) for e in f.get("evidence") or [])])
    sheet("Findings", ["Section", "Read by", "Kind", "Title", "Body", "Recommended action", "Confidence", "Horizon", "Analysts agreeing", "Analysts answering", "Evidence (fact ids)"],
          frows, [22, 10, 12, 44, 80, 60, 12, 10, 12, 12, 40])
    for where, g in model.all_gaps(doc):
        grows.append([where, g])
    sheet("Gaps", ["Section", "What could not be measured, and why"], grows, [24, 140])
    drows = [[i, x] for i, x in enumerate(ov.get("decisions") or [], 1)] if ov.get("source") == "council" else []
    if drows:
        sheet("Decisions", ["No.", "Decision for the team"], drows, [6, 140])
    wb.close()
    return {"path": out, "sheets": names}
