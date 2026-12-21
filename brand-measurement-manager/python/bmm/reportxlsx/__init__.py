"""The data workbook (.xlsx, openpyxl) — slice E, S10.

    reportxlsx_build {payload_path, out}

Every index, campaign and segment table plus the full numbers register, as real numbers with number formats (so an
analyst can sort, filter and sum), from the same payload the report and the deck are built from.
Sheet spec: {name, title, note?, columns: [{header, fmt?, width?}], rows: [[…]]}
fmt: text | int | num | num2 | pct (value already in percent units) | currency | date
"""
import json, re

INK, ACCENT = "0F172A", "6D28D9"
SYM = {"INR": "₹", "USD": "$", "EUR": "€", "GBP": "£"}


def _fmt(fmt, cur):
    s = SYM.get(cur, "")
    if fmt == "currency":
        return ('"%s"#,##0' % s) if cur != "INR" else '[>=10000000]"₹"##\\,##\\,##\\,##0;[>=100000]"₹"##\\,##\\,##0;"₹"##,##0'
    return {"int": "#,##0", "num": "#,##0.0", "num2": "#,##0.00", "pct": '0.0"%"'}.get(fmt)


def build(p, out):
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
    from openpyxl.utils import get_column_letter
    wb = Workbook()
    wb.remove(wb.active)
    m = p.get("meta") or {}
    cur = m.get("currency") or "INR"
    head_fill, head_font = PatternFill("solid", fgColor=INK), Font(bold=True, color="FFFFFF", name="Calibri", size=10)
    thin = Side(style="thin", color="E2E8F0")
    used = set()
    wb.properties.title = "%s — performance audit data" % (m.get("brand") or "")
    wb.properties.creator = "Brand Measurement Manager"
    for sh in (p.get("workbook") or {}).get("sheets") or []:
        name = re.sub(r"[\[\]\*\?/\\:]", " ", sh.get("name") or "Sheet")[:31]
        base, k = name, 2
        while name in used:
            name = "%s %d" % (base[:28], k)
            k += 1
        used.add(name)
        ws = wb.create_sheet(name)
        cols = sh.get("columns") or []
        ws["A1"] = sh.get("title") or name
        ws["A1"].font = Font(bold=True, size=14, color=ACCENT, name="Calibri")
        ws["A2"] = sh.get("note") or ""
        ws["A2"].font = Font(italic=True, size=9, color="64748B", name="Calibri")
        ws["A2"].alignment = Alignment(wrap_text=False)
        hr = 4
        for i, c in enumerate(cols):
            cell = ws.cell(row=hr, column=i + 1, value=c.get("header"))
            cell.fill, cell.font = head_fill, head_font
            cell.alignment = Alignment(vertical="center", wrap_text=True, horizontal="left" if (c.get("fmt") or "text") == "text" else "right")
            cell.border = Border(bottom=thin)
        ws.row_dimensions[hr].height = 30
        rows = sh.get("rows") or []
        for r, row in enumerate(rows):
            for i, c in enumerate(cols):
                v = row[i] if i < len(row) else None
                if isinstance(v, (dict, list)):
                    v = json.dumps(v, ensure_ascii=False)[:500]
                if isinstance(v, str) and v[:1] in "=+-@" and not re.match(r"^[+-]?\d", v):
                    v = "'" + v                 # never let a text cell be read as a formula
                cell = ws.cell(row=hr + 1 + r, column=i + 1, value=v)
                f = _fmt(c.get("fmt"), cur)
                if f and isinstance(v, (int, float)) and not isinstance(v, bool):
                    cell.number_format = f
                    cell.alignment = Alignment(horizontal="right", vertical="top")
                else:
                    cell.alignment = Alignment(vertical="top", wrap_text=bool(c.get("wrap")))
                cell.font = Font(name="Calibri", size=10)
        for i, c in enumerate(cols):
            w = c.get("width")
            if not w:
                longest = max([len(str(c.get("header") or ""))] + [len(str(row[i])) for row in rows[:300] if i < len(row) and row[i] is not None] or [8])
                w = max(9, min(60, longest + 2))
            ws.column_dimensions[get_column_letter(i + 1)].width = w
        ws.freeze_panes = ws.cell(row=hr + 1, column=1 + int(sh.get("freeze_cols") or 1))
        if rows and cols:
            ws.auto_filter.ref = "A%d:%s%d" % (hr, get_column_letter(len(cols)), hr + len(rows))
        ws.sheet_view.showGridLines = False
        if sh.get("tab"):
            ws.sheet_properties.tabColor = sh["tab"]
    if not wb.sheetnames:
        wb.create_sheet("Read me")["A1"] = "No tables were available for this audit."
    wb.save(out)
    return out


def cmd_build(inp):
    with open(inp["payload_path"], "r", encoding="utf-8") as fh:
        p = json.load(fh)
    return {"path": build(p, inp["out"])}


COMMANDS = {"reportxlsx_build": cmd_build}
