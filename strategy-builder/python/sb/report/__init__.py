"""Downloads (python-docx · python-pptx · openpyxl).

    sb_report {kind: docx | pptx | xlsx, out, title, client, period, read_on,
               docs:[{key, label, group, markdown}], actions:[{id,discipline,brand,title,owner,when,kpi,target,priority}],
               tables:[{sheet, columns, rows}]}

Nothing is recomputed: the files lay out the documents and tables the agents stored.
"""
import re

from sb.util import log
from sb.report.md import blocks, plain, runs

INK, MUTED, ACCENT, LINE = "0F172A", "64748B", "7C3AED", "E2E8F0"
NOTE = "This document recommends; it has changed nothing on any website, account or platform. Figures are as read from public sources on the date shown. Search volumes and projections are third-party or statistical estimates. [data needed] marks a figure that was not available."


def _shade(cell, hex_):
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn
    tcPr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), hex_)
    tcPr.append(shd)


def _runs(par, text, size=None, color=None):
    from docx.shared import Pt, RGBColor
    for t, b, i, code in runs(text):
        r = par.add_run(t)
        r.bold, r.italic = b, i
        if code:
            r.font.name = "Consolas"
        if size:
            r.font.size = Pt(size)
        if color:
            r.font.color.rgb = RGBColor.from_string(color)


def _table(doc, headers, rows, size=8.5):
    from docx.shared import Pt, RGBColor
    t = doc.add_table(rows=1, cols=max(1, len(headers)))
    t.style = "Table Grid"
    for j, h in enumerate(headers):
        c = t.rows[0].cells[j]
        c.text = ""
        r = c.paragraphs[0].add_run(plain(str(h)))
        r.bold, r.font.size, r.font.color.rgb = True, Pt(size), RGBColor(255, 255, 255)
        _shade(c, ACCENT)
    for row in rows:
        cells = t.add_row().cells
        for j, v in enumerate(row[:len(headers)]):
            cells[j].text = ""
            _runs(cells[j].paragraphs[0], "" if v is None else str(v), size=size)
    doc.add_paragraph()


def _md(doc, md, shift=1):
    from docx.shared import Pt
    for b in blocks(md):
        if b[0] == "h":
            doc.add_heading(plain(b[2]), level=max(1, min(4, b[1] + shift)))
        elif b[0] == "p":
            _runs(doc.add_paragraph(), b[1])
        elif b[0] in ("ul", "ol"):
            for it in b[1]:
                _runs(doc.add_paragraph(style="List Bullet" if b[0] == "ul" else "List Number"), it)
        elif b[0] == "table":
            _table(doc, b[1], b[2])
        elif b[0] == "quote":
            p = doc.add_paragraph()
            p.paragraph_format.left_indent = Pt(14)
            _runs(p, b[1], color=MUTED)
        elif b[0] == "code":
            r = doc.add_paragraph().add_run(b[1])
            r.font.name, r.font.size = "Consolas", Pt(8.5)


def _strip_title(md):
    return re.sub(r"^# .*\n+", "", md or "", count=1)


def docx(inp):
    from docx import Document
    from docx.enum.text import WD_BREAK
    from docx.shared import Cm, Pt, RGBColor
    doc = Document()
    for s in doc.sections:
        s.left_margin = s.right_margin = Cm(2)
        s.top_margin = s.bottom_margin = Cm(1.8)
    st = doc.styles["Normal"]
    st.font.name, st.font.size = "Calibri", Pt(10.5)
    for lvl, size in ((1, 20), (2, 15), (3, 12.5), (4, 11)):
        h = doc.styles["Heading %d" % lvl]
        h.font.name, h.font.size, h.font.color.rgb = "Calibri", Pt(size), RGBColor.from_string(ACCENT if lvl <= 2 else INK)
    for _ in range(6):
        doc.add_paragraph()
    r = doc.add_paragraph().add_run(inp.get("title") or "Strategy")
    r.bold, r.font.size, r.font.color.rgb = True, Pt(30), RGBColor.from_string(ACCENT)
    r = doc.add_paragraph().add_run(inp.get("client") or "")
    r.bold, r.font.size = True, Pt(18)
    r = doc.add_paragraph().add_run(" · ".join(x for x in [inp.get("period"), ("Evidence read on %s" % inp["read_on"]) if inp.get("read_on") else None] if x))
    r.font.size, r.font.color.rgb = Pt(11), RGBColor.from_string(MUTED)
    doc.add_paragraph()
    _runs(doc.add_paragraph(), NOTE, size=9, color=MUTED)
    docs = [d for d in (inp.get("docs") or []) if (d.get("markdown") or "").strip()]
    doc.add_paragraph().add_run().add_break(WD_BREAK.PAGE)
    doc.add_heading("Contents", level=1)
    group = None
    for d in docs:
        if d.get("group") != group:
            group = d.get("group")
            rr = doc.add_paragraph().add_run(group or "")
            rr.bold, rr.font.color.rgb = True, RGBColor.from_string(MUTED)
        doc.add_paragraph(d["label"], style="List Number")
    for d in docs:
        doc.add_paragraph().add_run().add_break(WD_BREAK.PAGE)
        doc.add_heading(d["label"], level=1)
        _md(doc, _strip_title(d["markdown"]), shift=0)
    doc.save(inp["out"])
    log("Word document written: %d sections" % len(docs))
    return {"out": inp["out"], "sections": len(docs)}


def xlsx(inp):
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter
    wb = Workbook()
    first = True

    def sheet(name, columns, rows, widths=None):
        nonlocal first
        ws = wb.active if first else wb.create_sheet()
        first = False
        ws.title = re.sub(r"[\[\]:*?/\\]", " ", name)[:31]
        ws.append(columns)
        for c in ws[1]:
            c.font, c.fill, c.alignment = Font(bold=True, color="FFFFFF"), PatternFill("solid", fgColor=ACCENT), Alignment(vertical="center", wrap_text=True)
        for r in rows:
            ws.append([("" if v is None else (v if isinstance(v, (int, float)) else str(v))) for v in r])
        for j, col in enumerate(columns):
            w = (widths or {}).get(col) or min(60, max(10, max([len(str(col))] + [len(str(r[j])) for r in rows[:200] if j < len(r) and r[j] is not None]) + 2))
            ws.column_dimensions[get_column_letter(j + 1)].width = w
        for row in ws.iter_rows(min_row=2):
            for c in row:
                c.alignment = Alignment(vertical="top", wrap_text=True)
        ws.freeze_panes = "A2"
        ws.auto_filter.ref = ws.dimensions
    acts = inp.get("actions") or []
    sheet("Action plan", ["#", "Discipline", "Brand", "Action", "Owner", "When", "KPI", "Target", "Priority", "Status", "Notes"],
          [[a.get("id"), a.get("discipline_label") or a.get("discipline"), a.get("brand"), a.get("title"), a.get("owner"), a.get("when"), a.get("kpi"), a.get("target"), a.get("priority"), "", ""] for a in acts],
          {"Action": 70, "KPI": 30, "Target": 26, "Notes": 30})
    for t in inp.get("tables") or []:
        if t.get("rows"):
            sheet(t["sheet"], t["columns"], t["rows"])
    wb.save(inp["out"])
    log("Workbook written: %d actions, %d other sheets" % (len(acts), len([t for t in inp.get("tables") or [] if t.get("rows")])))
    return {"out": inp["out"], "actions": len(acts)}


def pptx(inp):
    from pptx import Presentation
    from pptx.dml.color import RGBColor
    from pptx.util import Inches, Pt
    prs = Presentation()
    prs.slide_width, prs.slide_height = Inches(13.333), Inches(7.5)
    blank = prs.slide_layouts[6]
    acc, ink, mut = RGBColor.from_string(ACCENT), RGBColor.from_string(INK), RGBColor.from_string(MUTED)

    def text(slide, x, y, w, h, s, size, bold=False, color=ink):
        tb = slide.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))
        tf = tb.text_frame
        tf.word_wrap = True
        r = tf.paragraphs[0].add_run()
        r.text, r.font.size, r.font.bold, r.font.color.rgb = s, Pt(size), bold, color
        return tf

    def bar(slide):
        sh = slide.shapes.add_shape(1, 0, 0, prs.slide_width, Inches(0.18))
        sh.fill.solid()
        sh.fill.fore_color.rgb = acc
        sh.line.fill.background()
    s = prs.slides.add_slide(blank)
    bar(s)
    text(s, 0.8, 2.3, 11.5, 1.4, inp.get("title") or "Strategy", 44, True, acc)
    text(s, 0.8, 3.8, 11.5, 0.8, inp.get("client") or "", 26, True)
    text(s, 0.8, 4.7, 11.5, 0.6, " · ".join(x for x in [inp.get("period"), ("Evidence read on %s" % inp["read_on"]) if inp.get("read_on") else None] if x), 14, False, mut)
    n = 1
    for d in [d for d in (inp.get("docs") or []) if (d.get("markdown") or "").strip()]:
        sd = prs.slides.add_slide(blank)
        bar(sd)
        text(sd, 0.8, 2.8, 11.5, 1.2, d["label"], 38, True, acc)
        text(sd, 0.8, 4.0, 11.5, 0.6, d.get("group") or "", 16, False, mut)
        n += 1
        head, items, table = None, [], None

        def flush():
            nonlocal head, items, table, n
            if head is None or not (items or table):
                head, items, table = None, [], None
                return
            sl = prs.slides.add_slide(blank)
            bar(sl)
            text(sl, 0.6, 0.45, 12.1, 0.9, head[:110], 26, True, acc)
            text(sl, 0.6, 7.0, 12.1, 0.3, "%s · %s" % (inp.get("client") or "", d["label"]), 10, False, mut)
            if table:
                hdr, rows = table
                hdr, rows = hdr[:6], [r[:6] for r in rows[:7]]
                gt = sl.shapes.add_table(len(rows) + 1, len(hdr), Inches(0.6), Inches(1.5), Inches(12.1), Inches(0.4 * (len(rows) + 1))).table
                for j, h in enumerate(hdr):
                    c = gt.cell(0, j)
                    c.text = plain(str(h))[:40] or " "
                    for p in c.text_frame.paragraphs:
                        for rn in p.runs:
                            rn.font.size, rn.font.bold = Pt(11), True
                for i, r in enumerate(rows):
                    for j in range(len(hdr)):
                        c = gt.cell(i + 1, j)
                        c.text = plain(str(r[j] if j < len(r) else ""))[:150]
                        for p in c.text_frame.paragraphs:
                            for rn in p.runs:
                                rn.font.size = Pt(10)
            else:
                tf = text(sl, 0.6, 1.5, 12.1, 5.3, "", 16)
                tf.paragraphs[0].text = ""
                firstp = True
                for it in items[:7]:
                    p = tf.paragraphs[0] if firstp else tf.add_paragraph()
                    firstp = False
                    r = p.add_run()
                    r.text = "•  " + (it if len(it) <= 260 else it[:257] + "…")
                    r.font.size, r.font.color.rgb = Pt(15 if len(items) <= 5 else 13), ink
                    p.space_after = Pt(9)
            n += 1
            head, items, table = None, [], None
        for b in blocks(_strip_title(d["markdown"])):
            if b[0] == "h" and b[1] <= 2:
                flush()
                head = plain(b[2])
            elif head is None:
                continue
            elif b[0] == "p":
                # the first two sentences of a paragraph carry its point
                sents = re.split(r"(?<=[.!?])\s+", plain(b[1]))
                items.append(" ".join(sents[:2]))
            elif b[0] in ("ul", "ol"):
                items.extend(plain(x) for x in b[1])
            elif b[0] == "table" and table is None and not items:
                table = (b[1], b[2])
            if len(items) >= 7:
                flush()
        flush()
    prs.save(inp["out"])
    log("Presentation written: %d slides" % n)
    return {"out": inp["out"], "slides": n}


def sb_report(inp):
    kind = inp.get("kind")
    if not inp.get("out"):
        raise ValueError("out path is required")
    if kind == "docx":
        return docx(inp)
    if kind == "xlsx":
        return xlsx(inp)
    if kind == "pptx":
        return pptx(inp)
    raise ValueError("unknown report kind %r" % kind)


COMMANDS = {"sb_report": sb_report}
