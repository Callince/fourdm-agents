"""Custom reports — the report the user asked for in their own words (src/server/reports/custom.ts).

    reports_build {payload_path, out, kind}   kind: custom_docx | custom_pdf | custom_pptx | custom_xlsx
    reports_custom_check {markdown, data | data_path, brief_numbers}   → which figures in the report trace to the data it was written from

The text is written upstream (by the model, or from the computed figures when no model is available); nothing is
recomputed here. Each file carries the request, how it was read, the data it was written from and the number trace.
"""
import re

from scm.reports import ACCENT, INK, LINE, MUTED, RECOMMEND, _docx_base, _docx_md, _docx_runs, _docx_table, _esc, _pdf_font, _rl
from scm.reports.md import blocks, plain


def _body(md):
    """The report without its own first-level title (the file prints the title itself)."""
    return re.sub(r"^\s*#\s+.*\n", "", (md or "").lstrip(), count=1)


def _check_line(r):
    ch = r.get("checks") or {}
    if not ch:
        return "Not run."
    bad = ch.get("untraceable") or []
    return "%s figure(s) checked against the data the report was written from; %s could not be traced%s." % (
        ch.get("numbers_checked", 0), ch.get("untraceable_total", len(bad)), " — listed at the end" if bad else "")


def _facts(p):
    c, r = p.get("campaign") or {}, p.get("report") or {}
    q = r.get("request") or {}
    facts = [("Brand", c.get("brand")), ("Website", c.get("brand_url")), ("Period", "%s to %s" % (c.get("start_date") or "not set", c.get("end_date") or "not set")), ("Geography", c.get("geography")),
             ("What was asked", q.get("prompt") or "—"), ("Topics ticked", ", ".join(q.get("focus_labels") or []) or "—"), ("Written for", q.get("audience_label") or "—"),
             ("How the request was read", r.get("understood_as") or "—"), ("Written from", ", ".join(r.get("sources") or []) or "—"),
             ("Written by", r.get("model") if r.get("mode") == "llm" else "The computed figures alone — no language model was available"),
             ("Accuracy check", _check_line(r))]
    if c.get("is_demo"):
        facts.append(("Demo data", "This is the demo brand — every figure is synthetic."))
    facts.append(("Generated", p.get("generated_at")))
    return facts


def _flags(r):
    ch = r.get("checks") or {}
    return [(x.get("text"), x.get("line")) for x in (ch.get("untraceable") or [])[:40]]


def _sections(md):
    """[(heading, [blocks])] split at second-level headings; text before the first one is 'Summary'."""
    out, cur = [], ("Summary", [])
    for b in blocks(_body(md)):
        if b[0] == "h" and b[1] <= 2:
            if cur[1]:
                out.append(cur)
            cur = (plain(b[2]), [])
        else:
            cur[1].append(b)
    if cur[1]:
        out.append(cur)
    return out


# ───────────────────────── .docx ─────────────────────────

def custom_docx(p, out, tmp):
    c, r = p.get("campaign") or {}, p.get("report") or {}
    doc = _docx_base(r.get("title") or "Custom report", "%s · %s" % (c.get("brand") or "", c.get("name") or ""))
    _docx_table(doc, ["", ""], [[k, v] for k, v in _facts(p)], widths=[4, 13])
    _docx_md(doc, _body(r.get("markdown")) or "_The report is empty._", shift=-1)
    fl = _flags(r)
    if fl:
        doc.add_heading("Figures that could not be traced", level=1)
        _docx_runs(doc.add_paragraph(), "These figures are in the text above but not in the data the report was written from. Do not rely on them until checked.", color=MUTED)
        _docx_table(doc, ["Figure", "Where"], [[t, l] for t, l in fl], widths=[3, 14])
    _docx_runs(doc.add_paragraph(), RECOMMEND, size=8.5, color=MUTED)
    doc.save(out)
    return {"sections": len(_sections(r.get("markdown")))}


# ───────────────────────── .pdf ─────────────────────────

def custom_pdf(p, out, tmp):
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.lib.units import mm
    from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle
    f, fb, fm = _pdf_font()
    c, r = p.get("campaign") or {}, p.get("report") or {}
    S = lambda name, **kw: ParagraphStyle(name, fontName=kw.pop("font", f), **kw)
    body = S("b", fontSize=9.4, leading=13.4, textColor=colors.HexColor("#" + INK), spaceAfter=5)
    small = S("s", fontSize=7.8, leading=10.2, textColor=colors.HexColor("#" + INK))
    muted = S("m", fontSize=8.4, leading=11.5, textColor=colors.HexColor("#" + MUTED), spaceAfter=4)
    hs = {1: S("h1", font=fb, fontSize=15, leading=19, textColor=colors.HexColor("#" + ACCENT), spaceBefore=10, spaceAfter=6), 2: S("h2", font=fb, fontSize=12, leading=15.5, textColor=colors.HexColor("#" + INK), spaceBefore=8, spaceAfter=4),
          3: S("h3", font=fb, fontSize=10.5, leading=14, textColor=colors.HexColor("#" + INK), spaceBefore=6, spaceAfter=3), 4: S("h4", font=fb, fontSize=9.5, leading=13, textColor=colors.HexColor("#" + MUTED), spaceBefore=5, spaceAfter=3)}
    W = A4[0] - 36 * mm

    def table(headers, rows):
        n = max(1, len(headers))
        data = [[Paragraph("<b>%s</b>" % _esc(plain(str(h))), S("th", font=fb, fontSize=7.8, leading=10, textColor=colors.white)) for h in headers]]
        for row in rows[:300]:
            data.append([Paragraph(_rl("" if v is None else str(v)[:900], fm), small) for v in (list(row) + [""] * n)[:n]])
        lens = [max([len(plain(str(h)))] + [min(60, len(str(x[j]))) for x in rows[:60] if j < len(x)]) + 2 for j, h in enumerate(headers)]
        tot = float(sum(lens)) or 1.0
        t = Table(data, colWidths=[max(W * 0.06, W * l / tot) for l in lens], repeatRows=1)
        cw = sum(t._colWidths)
        if cw > W:
            t._colWidths = [w * W / cw for w in t._colWidths]
            t._argW = t._colWidths
        t.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#" + ACCENT)), ("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#" + LINE)), ("VALIGN", (0, 0), (-1, -1), "TOP"),
                               ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#F8FAFC")]), ("LEFTPADDING", (0, 0), (-1, -1), 3), ("RIGHTPADDING", (0, 0), (-1, -1), 3), ("TOPPADDING", (0, 0), (-1, -1), 2.5), ("BOTTOMPADDING", (0, 0), (-1, -1), 2.5)]))
        return t

    story = [Spacer(1, 18 * mm), Paragraph(_esc(r.get("title") or "Custom report"), S("t", font=fb, fontSize=24, leading=29, textColor=colors.HexColor("#" + ACCENT), spaceAfter=6)),
             Paragraph(_esc("%s · %s" % (c.get("brand") or "", c.get("name") or "")), S("st", fontSize=12, leading=16, textColor=colors.HexColor("#" + MUTED), spaceAfter=12)), table(["", ""], [[k, v] for k, v in _facts(p)]), Spacer(1, 6)]
    for b in blocks(_body(r.get("markdown")) or "_The report is empty._"):
        if b[0] == "h":
            story.append(Paragraph(_rl(b[2], fm), hs[max(1, min(4, b[1] - 1))]))
        elif b[0] == "p":
            story.append(Paragraph(_rl(b[1], fm), body))
        elif b[0] in ("ul", "ol"):
            for i, it in enumerate(b[1], 1):
                story.append(Paragraph(("• " if b[0] == "ul" else "%d. " % i) + _rl(it, fm), S("li", fontSize=9.4, leading=13.4, leftIndent=10, spaceAfter=2, textColor=colors.HexColor("#" + INK))))
            story.append(Spacer(1, 3))
        elif b[0] == "table":
            story += [table(b[1], b[2]), Spacer(1, 7)]
        elif b[0] == "quote":
            story.append(Paragraph(_rl(b[1], fm), S("q", fontSize=9, leading=12.4, leftIndent=10, textColor=colors.HexColor("#" + MUTED), spaceAfter=5)))
        elif b[0] == "code":
            story.append(Paragraph(_esc(b[1][:3000]).replace("\n", "<br/>"), S("c", font=fm, fontSize=7.4, leading=9.5, spaceAfter=5)))
    fl = _flags(r)
    if fl:
        story += [Paragraph("Figures that could not be traced", hs[1]), Paragraph("These figures are in the text above but not in the data the report was written from. Do not rely on them until checked.", muted), table(["Figure", "Where"], [[t, l] for t, l in fl])]
    story += [Spacer(1, 8), Paragraph(_esc(RECOMMEND), muted)]

    def foot(canvas, doc_):
        canvas.saveState()
        canvas.setFont(f, 7.5)
        canvas.setFillColor(colors.HexColor("#" + MUTED))
        canvas.drawString(18 * mm, 10 * mm, ("%s — %s" % (c.get("brand") or "", r.get("title") or "Custom report"))[:110])
        canvas.drawRightString(A4[0] - 18 * mm, 10 * mm, "Page %d" % doc_.page)
        canvas.restoreState()

    SimpleDocTemplate(out, pagesize=A4, leftMargin=18 * mm, rightMargin=18 * mm, topMargin=16 * mm, bottomMargin=17 * mm, title=r.get("title") or "Custom report").build(story, onFirstPage=foot, onLaterPages=foot)
    return {"sections": len(_sections(r.get("markdown")))}


# ───────────────────────── .pptx ─────────────────────────

def _clip(s, n):
    s = plain(str(s))
    return s if len(s) <= n else s[:n - 1].rsplit(" ", 1)[0] + "…"


def custom_pptx(p, out, tmp):
    from pptx import Presentation
    from pptx.dml.color import RGBColor
    from pptx.util import Inches, Pt
    c, r = p.get("campaign") or {}, p.get("report") or {}
    prs = Presentation()
    prs.slide_width, prs.slide_height = Inches(13.333), Inches(7.5)
    blank = prs.slide_layouts[6]
    rgb = lambda h: RGBColor.from_string(h)

    def text(slide, x, y, w, h, lines, size=14, bold=False, color=INK):
        tf = slide.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h)).text_frame
        tf.word_wrap = True
        for i, it in enumerate(lines):
            par = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
            run = par.add_run()
            run.text = str(it)
            run.font.size, run.font.bold, run.font.color.rgb, run.font.name = Pt(size), bold, rgb(color), "Calibri"
            par.space_after = Pt(6)

    def slide(title, sub=None):
        s = prs.slides.add_slide(blank)
        bar = s.shapes.add_shape(1, 0, 0, prs.slide_width, Inches(0.16))
        bar.fill.solid()
        bar.fill.fore_color.rgb = rgb(ACCENT)
        bar.line.fill.background()
        text(s, 0.6, 0.4, 12.1, 0.8, [_clip(title, 90)], size=28, bold=True)
        if sub:
            text(s, 0.6, 1.12, 12.1, 0.5, [_clip(sub, 170)], size=13, color=MUTED)
        return s

    def table(s, y, headers, rows, size=10):
        rows = rows[:12]
        t = s.shapes.add_table(len(rows) + 1, len(headers), Inches(0.6), Inches(y), Inches(12.1), Inches(0.36 * (len(rows) + 1))).table
        for j, h in enumerate(headers):
            cell = t.cell(0, j)
            cell.text = _clip(h, 60)
            cell.fill.solid()
            cell.fill.fore_color.rgb = rgb(ACCENT)
            for par in cell.text_frame.paragraphs:
                for run in par.runs:
                    run.font.size, run.font.bold, run.font.color.rgb, run.font.name = Pt(size), True, RGBColor(255, 255, 255), "Calibri"
        for i, row in enumerate(rows, 1):
            for j, v in enumerate((list(row) + [""] * len(headers))[:len(headers)]):
                cell = t.cell(i, j)
                cell.text = _clip("" if v is None else v, 160)
                for par in cell.text_frame.paragraphs:
                    for run in par.runs:
                        run.font.size, run.font.name = Pt(size), "Calibri"

    s = prs.slides.add_slide(blank)
    bg = s.shapes.add_shape(1, 0, 0, prs.slide_width, prs.slide_height)
    bg.fill.solid()
    bg.fill.fore_color.rgb = rgb(ACCENT)
    bg.line.fill.background()
    text(s, 0.8, 2.2, 11.7, 1.6, [_clip(r.get("title") or "Custom report", 110)], size=40, bold=True, color="FFFFFF")
    text(s, 0.8, 4.0, 11.7, 0.8, [c.get("brand") or ""], size=24, color="FFFFFF")
    text(s, 0.8, 6.4, 11.7, 0.5, ["%s · generated %s%s" % (c.get("name") or "", str(p.get("generated_at") or "")[:10], " · DEMO DATA — synthetic brand" if c.get("is_demo") else "")], size=13, color="FFFFFF")
    n = 1
    q = r.get("request") or {}
    s = slide("What this report answers")
    text(s, 0.6, 1.6, 12.1, 5.4, ["What was asked: " + _clip(q.get("prompt") or "—", 400), "How it was read: " + _clip(r.get("understood_as") or "—", 500),
                                  "Written from: " + _clip(", ".join(r.get("sources") or []) or "—", 400), "Accuracy check: " + _check_line(r)], size=15)
    n += 1
    for head, bl in _sections(r.get("markdown")):
        pts = []
        for b in bl:
            if b[0] in ("p", "quote"):
                pts.append(b[1])
            elif b[0] in ("ul", "ol"):
                pts += b[1]
            elif b[0] == "h":
                pts.append(b[2])
        chunks = [pts[i:i + 6] for i in range(0, len(pts), 6)][:3] or ([] if any(b[0] == "table" for b in bl) else [["—"]])
        for k, ch_ in enumerate(chunks):
            s = slide(head if k == 0 else "%s (continued)" % head)
            text(s, 0.6, 1.5, 12.1, 5.6, ["• " + _clip(x, 260) for x in ch_], size=15 if len(ch_) <= 4 else 13)
            n += 1
        for b in [b for b in bl if b[0] == "table"][:2]:
            s = slide(head, "Table")
            table(s, 1.6, b[1], b[2], size=10 if len(b[1]) <= 5 else 9)
            n += 1
    fl = _flags(r)
    s = slide("Accuracy check", "Every figure in the text is traced to the data the report was written from")
    text(s, 0.6, 1.8, 12.1, 5.0, [_check_line(r)] + ["Not traced: “%s” — %s" % (t, _clip(l, 150)) for t, l in fl[:6]] + [RECOMMEND], size=14)
    n += 1
    prs.save(out)
    return {"slides": n}


# ───────────────────────── .xlsx ─────────────────────────

def _cell(v):
    s = plain(str(v)).strip()
    t = re.sub(r"[,₹$€£\s]", "", s)
    if re.match(r"^-?\d+(\.\d+)?$", t) and len(t) < 16:
        return float(t) if "." in t else int(t)
    return s


def custom_xlsx(p, out, tmp):
    from scm.planxlsx import Book
    c, r = p.get("campaign") or {}, p.get("report") or {}
    b = Book(r.get("title") or "Custom report", "%s · %s" % (c.get("brand") or "", c.get("name") or ""))
    for k, v in _facts(p):
        b.fact(k, v)
    b.fact("Note", RECOMMEND)
    rows, tables = [], []
    for head, bl in _sections(r.get("markdown")):
        for x in bl:
            if x[0] in ("p", "quote"):
                rows.append([head, "text", plain(x[1])])
            elif x[0] in ("ul", "ol"):
                rows += [[head, "point" if x[0] == "ul" else "step %d" % i, plain(it)] for i, it in enumerate(x[1], 1)]
            elif x[0] == "h":
                rows.append([head, "sub-heading", plain(x[2])])
            elif x[0] == "table":
                tables.append((head, x[1], x[2]))
                rows.append([head, "table", "See sheet “T%d”" % len(tables)])
            elif x[0] == "code":
                rows.append([head, "code", x[1]])
    b.sheet("Report", ["Section", "Kind", "Text"], rows, widths={0: 30, 1: 12, 2: 110}, empty="The report is empty.")
    for i, (head, hs, rs) in enumerate(tables, 1):
        b.sheet("T%d %s" % (i, head), [plain(h) for h in hs], [[_cell(v) for v in row] for row in rs])
    b.sheet("Accuracy check", ["Figure not traced", "Where it appears"], [[t, l] for t, l in _flags(r)], widths={0: 22, 1: 120}, empty=_check_line(r))
    return {"sheets": b.save(out), "tables": len(tables)}


# ───────────────────────── number trace ─────────────────────────

def check(inp):
    """Every figure in the report against every number in the data it was written from (the auditor's own matcher)."""
    import json, os
    from scm.audit import _match, _md_numbers, _pool
    md = inp.get("markdown") or ""
    data = inp.get("data")
    if inp.get("data_path"):
        with open(inp["data_path"], "r", encoding="utf-8") as fh:
            data = json.load(fh)
        try:
            os.remove(inp["data_path"])
        except OSError:
            pass
    pool = _pool(data, inp.get("brief_numbers") or [])
    nums, skipped = _md_numbers(md)
    bad, near, seen = [], [], set()
    for n in nums:
        status, v = _match(pool, n)
        if status == "ok" or (n["text"], n["line"]) in seen:
            continue
        seen.add((n["text"], n["line"]))
        (near if status == "near" else bad).append({"text": n["text"], "line": n["line"], "nearest": v})
    return {"numbers_checked": len(nums), "small_numbers_not_checked": skipped, "untraceable": bad[:60], "untraceable_total": len(bad), "near": near[:40]}


KINDS = {"custom_docx": custom_docx, "custom_pdf": custom_pdf, "custom_pptx": custom_pptx, "custom_xlsx": custom_xlsx}
