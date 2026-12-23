"""The segment list as a workbook (openpyxl) — what a person recreates in GA4 Audiences / the ad platforms."""
import json


def segments_xlsx(inp):
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    names = dict((s["key"], s["name"]) for s in inp.get("segments", []))
    wb = Workbook()
    ws = wb.active
    ws.title = "Segments"
    head = ["Segment", "Definition", "Estimated size", "Size basis", "Recency (days)", "Destination", "Use in the next campaign", "Exclusions (zero spillover)", "Where to build it", "Definition (structured)"]
    ws.append(["%s — segments to build next · data depth: %s · recommend-only, nothing is pushed to any platform" % (inp.get("brand", ""), inp.get("depth", ""))])
    ws.append(head)
    for s in inp.get("segments", []):
        d = s.get("ga4_definition") or {}
        ws.append([s.get("name"), s.get("definition"), s.get("size"), s.get("size_basis"), s.get("recency_days"), s.get("destination"), s.get("use_next"),
                   ", ".join(names.get(k, k) for k in s.get("exclusions", [])), d.get("tool", ""), json.dumps(d, ensure_ascii=False)])
    ov = wb.create_sheet("Overlap")
    ov.append(["Segment A", "Segment B", "Overlap % (of the smaller)", "Basis", "Rule"])
    for o in inp.get("overlap", []):
        ov.append([names.get(o["a"], o["a"]), names.get(o["b"], o["b"]), None if o.get("pct") is None else round(o["pct"], 1), o.get("basis"), o.get("rule") or ""])
    for sheet, row, widths in ((ws, 2, [26, 44, 14, 60, 12, 20, 40, 30, 40, 80]), (ov, 1, [26, 26, 16, 60, 80])):
        for c in sheet[row]:
            c.font = Font(bold=True, color="FFFFFF")
            c.fill = PatternFill("solid", fgColor="2563EB")
        for i, w in enumerate(widths):
            sheet.column_dimensions[chr(65 + i)].width = w
        for r in sheet.iter_rows(min_row=row + 1):
            for c in r:
                c.alignment = Alignment(wrap_text=True, vertical="top")
    ws["A1"].font = Font(bold=True)
    wb.save(inp["out_path"])
    return {"path": inp["out_path"], "rows": len(inp.get("segments", []))}
