"""Downloadable reports (python-docx · reportlab · python-pptx · matplotlib).

    reports_build {payload_path, out, kind}   kind: strategy_docx | strategy_pdf | pptx | changes_docx | custom_docx | custom_pdf | custom_pptx | custom_xlsx (custom.py)
    reports_custom_check {markdown, data, brief_numbers}   the number trace of a custom report (custom.py)

The payload is everything already stored for the campaign: each agent's document and computed output, the audit
verdicts, the work plan and the change list. Nothing is recomputed here — charts are drawn from the computed tables,
and a report that the auditor flagged carries its flags.
"""
import json, os, re, shutil, tempfile

from scm.util import log
from scm.reports import charts as ch
from scm.reports.md import blocks, plain, runs

INK, MUTED, ACCENT, GREEN, LINE = "0F172A", "64748B", "7C3AED", "059669", "E2E8F0"
VERDICT = {"passed": ("Audit: passed", "059669"), "corrected": ("Audit: corrected", "D97706"), "flagged": ("Audit: flagged", "E11D48")}
OWNER = {"developer": "Developer", "writer": "Content writer", "seo": "SEO specialist", "pr": "PR / outreach", "designer": "Designer"}
RECOMMEND = "This application only recommends. It has not changed the website, the CMS, the Business Profile or any account. Every change below is for a person to carry out by hand."


def _load(inp):
    with open(inp["payload_path"], "r", encoding="utf-8") as fh:
        p = json.load(fh)
    try:
        os.remove(inp["payload_path"])
    except OSError:
        pass
    return p


def _period(c):
    return "%s to %s" % (c.get("start_date") or "not set", c.get("end_date") or "not set")


def _facts(p):
    c = p.get("campaign") or {}
    t = p.get("audit_totals") or {}
    return [("Brand", c.get("brand")), ("Website", c.get("brand_url")), ("Category", c.get("category")), ("Period", _period(c)), ("Geography", c.get("geography")), ("Objective as written", c.get("objective")),
            ("Reports included", ", ".join((p["agents"][k].get("label") or k) for k in p.get("order") or [])),
            ("Not included", "; ".join("%s (%s)" % (x.get("label"), x.get("status")) for x in p.get("not_run") or []) or "—"),
            ("Accuracy audit", ("%s report(s) checked: %s passed, %s corrected, %s flagged" % (t.get("reports", 0), t.get("passed", 0), t.get("corrected", 0), t.get("flagged", 0))) if t else "The auditor has not run — figures in the written sections are unaudited."),
            ("Demo data", "This is the demo brand — every figure is synthetic.") if c.get("is_demo") else ("Data", "First-party figures come from the brand's Search Console and GA4. Search volumes, difficulty, competitor traffic and share of voice are third-party estimates."),
            ("Generated", p.get("generated_at"))]


# ───────────────────────── .docx ─────────────────────────

def _docx_base(title, subtitle):
    from docx import Document
    from docx.shared import Pt, RGBColor, Cm
    doc = Document()
    for s in doc.sections:
        s.left_margin = s.right_margin = Cm(2)
        s.top_margin = s.bottom_margin = Cm(1.8)
    st = doc.styles["Normal"]
    st.font.name, st.font.size = "Calibri", Pt(10.5)
    h = doc.add_paragraph()
    r = h.add_run(title)
    r.bold, r.font.size, r.font.color.rgb = True, Pt(24), RGBColor.from_string(ACCENT)
    s = doc.add_paragraph()
    r = s.add_run(subtitle)
    r.font.size, r.font.color.rgb = Pt(12), RGBColor.from_string(MUTED)
    return doc


def _shade(cell, hex_):
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn
    tcPr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), hex_)
    tcPr.append(shd)


def _docx_runs(par, text, size=None, color=None):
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


def _docx_table(doc, headers, rows, widths=None, size=8.5):
    from docx.shared import Pt, RGBColor, Cm
    t = doc.add_table(rows=1, cols=len(headers))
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
            _docx_runs(cells[j].paragraphs[0], "" if v is None else str(v), size=size)
    if widths:
        for row in t.rows:
            for j, w in enumerate(widths[:len(headers)]):
                row.cells[j].width = Cm(w)
    doc.add_paragraph()
    return t


def _docx_md(doc, md, shift=1):
    from docx.shared import Pt
    for b in blocks(md):
        if b[0] == "h":
            doc.add_heading(plain(b[2]), level=min(4, b[1] + shift))
        elif b[0] == "p":
            _docx_runs(doc.add_paragraph(), b[1])
        elif b[0] in ("ul", "ol"):
            for it in b[1]:
                _docx_runs(doc.add_paragraph(style="List Bullet" if b[0] == "ul" else "List Number"), it)
        elif b[0] == "table":
            _docx_table(doc, b[1], b[2])
        elif b[0] == "quote":
            p = doc.add_paragraph()
            p.paragraph_format.left_indent = Pt(14)
            _docx_runs(p, b[1], color=MUTED)
        elif b[0] == "code":
            p = doc.add_paragraph()
            r = p.add_run(b[1])
            r.font.name, r.font.size = "Consolas", Pt(8.5)


def _docx_audit(doc, a):
    from docx.shared import Pt, RGBColor
    if not a:
        return
    label, col = VERDICT.get(a.get("verdict"), ("Audit: not run", MUTED))
    p = doc.add_paragraph()
    r = p.add_run("%s — %s check(s), %s did not pass." % (label, a.get("checks", 0), a.get("failed", 0)))
    r.bold, r.font.size, r.font.color.rgb = True, Pt(9.5), RGBColor.from_string(col)
    for f in (a.get("flagged") or [])[:8]:
        q = doc.add_paragraph(style="List Bullet")
        _docx_runs(q, "Flagged: %s — %s" % (f.get("claim"), f.get("why")), size=8.5, color=MUTED)
    for f in (a.get("corrected") or [])[:5]:
        q = doc.add_paragraph(style="List Bullet")
        _docx_runs(q, "Corrected: %s → %s" % (f.get("claim"), f.get("to")), size=8.5, color=MUTED)


def strategy_docx(p, out, tmp):
    from docx.shared import Cm
    c = p.get("campaign") or {}
    doc = _docx_base("%s — SEO campaign strategy" % (c.get("brand") or ""), c.get("name") or "")
    _docx_table(doc, ["", ""], [[k, v] for k, v in _facts(p)], widths=[4, 13])
    n = 0
    for k in p.get("order") or []:
        a = p["agents"][k]
        doc.add_page_break()
        n += 1
        doc.add_heading("%d. %s" % (n, a.get("label") or k), level=1)
        _docx_runs(doc.add_paragraph(), a.get("blurb") or "", color=MUTED)
        _docx_audit(doc, (p.get("audit") or {}).get(k))
        img = ch.draw(k, a.get("output"), tmp)
        if img:
            doc.add_picture(img, width=Cm(16.5))
        md = re.sub(r"^\s*#\s+.*\n", "", a.get("markdown") or "", count=1)
        _docx_md(doc, md or "_This agent returned no written document._")
        if a.get("mode") == "rules":
            _docx_runs(doc.add_paragraph(), "Written from the computed numbers alone — no language model was available for this section.", size=8.5, color=MUTED)
    doc.save(out)
    return {"sections": n}


def changes_docx(p, out, tmp):
    from docx.shared import Pt
    c = p.get("campaign") or {}
    ch_ = p.get("changes") or {}
    rows = ch_.get("changes") or []
    doc = _docx_base("%s — change document" % (c.get("brand") or ""), "Everything to change by hand, by owner and page · %s" % (c.get("name") or ""))
    _docx_runs(doc.add_paragraph(), "**%s**" % RECOMMEND)
    for m in ch_.get("missing") or []:
        _docx_runs(doc.add_paragraph(style="List Bullet"), m, color="E11D48")
    _docx_table(doc, ["Owner", "Changes", "Hours"], [[o.get("label"), o.get("changes"), "—" if o.get("hours") is None else o.get("hours")] for o in ch_.get("by_owner") or []], widths=[7, 4, 4])
    _docx_runs(doc.add_paragraph(), "Priority 1 = do first. “Month” is the work-plan month; “beyond capacity” means the item is needed for the objective but does not fit the team capacity in the brief. Effort marked “assumed” is a typical time for that kind of change, not a measured one.", size=9, color=MUTED)
    n = 0
    owners = []
    for r in rows:
        if r.get("owner") not in owners:
            owners.append(r.get("owner"))
    for o in owners:
        doc.add_page_break()
        mine = [r for r in rows if r.get("owner") == o]
        doc.add_heading("%s — %d change(s)" % (OWNER.get(o, o), len(mine)), level=1)
        pages = []
        for r in mine:
            if r.get("page") not in pages:
                pages.append(r.get("page"))
        for pg in pages:
            doc.add_heading(str(pg), level=2)
            for r in [x for x in mine if x.get("page") == pg]:
                n += 1
                par = doc.add_paragraph()
                _docx_runs(par, "**%d. %s — %s**" % (n, r.get("kind"), r.get("what")))
                meta = "Priority %s · effort %s · %s · source: %s" % (r.get("priority"), ("%s h (%s)" % (r.get("effort_hours"), r.get("effort_basis"))) if r.get("effort_hours") is not None else "not estimated", ("month %s" % r.get("month")) if r.get("month") else "not scheduled", r.get("source"))
                _docx_runs(doc.add_paragraph(), meta, size=8.5, color=MUTED)
                t = doc.add_table(rows=0, cols=2)
                t.style = "Table Grid"
                for lab, val, mono in (("Current", r.get("current") or "—", False), ("Change to", r.get("new_value") or "—", r.get("kind") == "JSON-LD to add"), ("Why", r.get("why") or "—", False), ("Evidence", r.get("evidence") or "—", False)):
                    cells = t.add_row().cells
                    cells[0].text = ""
                    rr = cells[0].paragraphs[0].add_run(lab)
                    rr.bold, rr.font.size = True, Pt(9)
                    _shade(cells[0], "F1F5F9")
                    cells[1].text = ""
                    first = True
                    for line in str(val).split("\n"):
                        par2 = cells[1].paragraphs[0] if first else cells[1].add_paragraph()
                        first = False
                        rr = par2.add_run(line)
                        rr.font.size = Pt(8.5 if mono else 9.5)
                        if mono:
                            rr.font.name = "Consolas"
                from docx.shared import Cm
                for row in t.rows:
                    row.cells[0].width, row.cells[1].width = Cm(2.6), Cm(14.4)
                doc.add_paragraph()
    if not rows:
        _docx_runs(doc.add_paragraph(), "There is nothing to change yet: no agent has returned an action. Run the campaign builder first.")
    doc.save(out)
    return {"changes": n, "owners": len(owners)}


# ───────────────────────── .pdf ─────────────────────────

def _pdf_font():
    """A Unicode font (₹, →, “ ”): DejaVu Sans ships with matplotlib. Falls back to Helvetica if it cannot be found."""
    try:
        import matplotlib
        from reportlab.pdfbase import pdfmetrics
        from reportlab.pdfbase.ttfonts import TTFont
        base = os.path.join(os.path.dirname(matplotlib.__file__), "mpl-data", "fonts", "ttf")
        pdfmetrics.registerFont(TTFont("DJ", os.path.join(base, "DejaVuSans.ttf")))
        pdfmetrics.registerFont(TTFont("DJ-B", os.path.join(base, "DejaVuSans-Bold.ttf")))
        pdfmetrics.registerFont(TTFont("DJ-I", os.path.join(base, "DejaVuSans-Oblique.ttf")))
        pdfmetrics.registerFont(TTFont("DJ-M", os.path.join(base, "DejaVuSansMono.ttf")))
        from reportlab.lib.fonts import addMapping
        addMapping("DJ", 0, 0, "DJ"); addMapping("DJ", 1, 0, "DJ-B"); addMapping("DJ", 0, 1, "DJ-I"); addMapping("DJ", 1, 1, "DJ-B")
        return "DJ", "DJ-B", "DJ-M"
    except Exception:
        return "Helvetica", "Helvetica-Bold", "Courier"


def _esc(s):
    return str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def _rl(text, mono="Courier"):
    out = []
    for t, b, i, code in runs(text):
        s = _esc(t)
        if code:
            s = '<font face="%s">%s</font>' % (mono, s)
        if b:
            s = "<b>%s</b>" % s
        if i:
            s = "<i>%s</i>" % s
        out.append(s)
    return "".join(out)


def strategy_pdf(p, out, tmp):
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.lib.units import mm
    from reportlab.platypus import Image, PageBreak, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle
    f, fb, fm = _pdf_font()
    c = p.get("campaign") or {}
    S = lambda name, **kw: ParagraphStyle(name, fontName=kw.pop("font", f), **kw)
    body = S("b", fontSize=9.2, leading=13, textColor=colors.HexColor("#" + INK), spaceAfter=5)
    small = S("s", fontSize=7.6, leading=10, textColor=colors.HexColor("#" + INK))
    muted = S("m", fontSize=8.4, leading=11.5, textColor=colors.HexColor("#" + MUTED), spaceAfter=4)
    hs = {1: S("h1", font=fb, fontSize=17, leading=21, textColor=colors.HexColor("#" + ACCENT), spaceBefore=4, spaceAfter=8), 2: S("h2", font=fb, fontSize=12.5, leading=16, textColor=colors.HexColor("#" + INK), spaceBefore=9, spaceAfter=5),
          3: S("h3", font=fb, fontSize=10.5, leading=14, textColor=colors.HexColor("#" + INK), spaceBefore=7, spaceAfter=4), 4: S("h4", font=fb, fontSize=9.5, leading=13, textColor=colors.HexColor("#" + MUTED), spaceBefore=5, spaceAfter=3)}
    W = A4[0] - 36 * mm

    def table(headers, rows):
        n = max(1, len(headers))
        data = [[Paragraph("<b>%s</b>" % _esc(plain(str(h))), S("th", font=fb, fontSize=7.6, leading=10, textColor=colors.white)) for h in headers]]
        for r in rows[:400]:
            data.append([Paragraph(_rl("" if v is None else str(v)[:900], fm), small) for v in (list(r) + [""] * n)[:n]])
        lens = [max([len(plain(str(h)))] + [min(60, len(str(r[j]))) for r in rows[:60] if j < len(r)]) + 2 for j, h in enumerate(headers)]
        tot = float(sum(lens)) or 1.0
        t = Table(data, colWidths=[max(W * 0.06, W * l / tot) for l in lens], repeatRows=1)
        cw = sum(t._colWidths)
        if cw > W:
            t._colWidths = [w * W / cw for w in t._colWidths]
            t._argW = t._colWidths
        t.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#" + ACCENT)), ("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#" + LINE)), ("VALIGN", (0, 0), (-1, -1), "TOP"),
                               ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#F8FAFC")]), ("LEFTPADDING", (0, 0), (-1, -1), 3), ("RIGHTPADDING", (0, 0), (-1, -1), 3), ("TOPPADDING", (0, 0), (-1, -1), 2.5), ("BOTTOMPADDING", (0, 0), (-1, -1), 2.5)]))
        return t

    def md_flow(md, shift=1):
        fl = []
        for b in blocks(md):
            if b[0] == "h":
                fl.append(Paragraph(_rl(b[2], fm), hs[min(4, b[1] + shift)]))
            elif b[0] == "p":
                fl.append(Paragraph(_rl(b[1], fm), body))
            elif b[0] in ("ul", "ol"):
                for i, it in enumerate(b[1], 1):
                    fl.append(Paragraph(("• " if b[0] == "ul" else "%d. " % i) + _rl(it, fm), S("li", fontSize=9.2, leading=13, leftIndent=10, spaceAfter=2, textColor=colors.HexColor("#" + INK))))
                fl.append(Spacer(1, 3))
            elif b[0] == "table":
                fl += [table(b[1], b[2]), Spacer(1, 7)]
            elif b[0] == "quote":
                fl.append(Paragraph(_rl(b[1], fm), S("q", fontSize=8.8, leading=12, leftIndent=10, textColor=colors.HexColor("#" + MUTED), spaceAfter=5)))
            elif b[0] == "code":
                fl.append(Paragraph(_esc(b[1][:3000]).replace("\n", "<br/>"), S("c", font=fm, fontSize=7.4, leading=9.5, spaceAfter=5)))
        return fl

    story = [Spacer(1, 30 * mm), Paragraph(_esc("%s — SEO campaign strategy" % (c.get("brand") or "")), S("t", font=fb, fontSize=26, leading=31, textColor=colors.HexColor("#" + ACCENT), spaceAfter=6)),
             Paragraph(_esc(c.get("name") or ""), S("st", fontSize=12, leading=16, textColor=colors.HexColor("#" + MUTED), spaceAfter=14)), table(["", ""], [[k, v] for k, v in _facts(p)])]
    n = 0
    for k in p.get("order") or []:
        a = p["agents"][k]
        n += 1
        story += [PageBreak(), Paragraph(_esc("%d. %s" % (n, a.get("label") or k)), hs[1]), Paragraph(_esc(a.get("blurb") or ""), muted)]
        au = (p.get("audit") or {}).get(k)
        if au:
            label, col = VERDICT.get(au.get("verdict"), ("Audit: not run", MUTED))
            story.append(Paragraph("<b>%s</b> — %s check(s), %s did not pass." % (label, au.get("checks", 0), au.get("failed", 0)), S("au", font=fb, fontSize=8.6, leading=12, textColor=colors.HexColor("#" + col), spaceAfter=3)))
            for fl_ in (au.get("flagged") or [])[:8]:
                story.append(Paragraph("• Flagged: %s — %s" % (_esc(str(fl_.get("claim"))[:300]), _esc(fl_.get("why"))), S("af", fontSize=7.6, leading=10, leftIndent=8, textColor=colors.HexColor("#" + MUTED))))
            for fl_ in (au.get("corrected") or [])[:5]:
                story.append(Paragraph("• Corrected: %s → %s" % (_esc(str(fl_.get("claim"))[:300]), _esc(fl_.get("to"))), S("ac", fontSize=7.6, leading=10, leftIndent=8, textColor=colors.HexColor("#" + MUTED))))
            story.append(Spacer(1, 4))
        img = ch.draw(k, a.get("output"), tmp)
        if img:
            from PIL import Image as PI
            with PI.open(img) as im:
                iw, ih = im.size
            story += [Image(img, width=W, height=W * ih / float(iw)), Spacer(1, 6)]
        md = re.sub(r"^\s*#\s+.*\n", "", a.get("markdown") or "", count=1)
        story += md_flow(md or "_This agent returned no written document._")
        if a.get("mode") == "rules":
            story.append(Paragraph("Written from the computed numbers alone — no language model was available for this section.", muted))

    def foot(canvas, doc_):
        canvas.saveState()
        canvas.setFont(f, 7.5)
        canvas.setFillColor(colors.HexColor("#" + MUTED))
        canvas.drawString(18 * mm, 10 * mm, "%s — SEO campaign strategy · recommendations only, nothing has been changed on the site" % (c.get("brand") or ""))
        canvas.drawRightString(A4[0] - 18 * mm, 10 * mm, "Page %d" % doc_.page)
        canvas.restoreState()

    SimpleDocTemplate(out, pagesize=A4, leftMargin=18 * mm, rightMargin=18 * mm, topMargin=16 * mm, bottomMargin=17 * mm, title="%s — SEO campaign strategy" % (c.get("brand") or "")).build(story, onFirstPage=foot, onLaterPages=foot)
    return {"sections": n}


# ───────────────────────── .pptx ─────────────────────────

def pptx(p, out, tmp):
    from pptx import Presentation
    from pptx.dml.color import RGBColor
    from pptx.util import Inches, Pt
    c = p.get("campaign") or {}
    prs = Presentation()
    prs.slide_width, prs.slide_height = Inches(13.333), Inches(7.5)
    blank = prs.slide_layouts[6]
    rgb = lambda h: RGBColor.from_string(h)

    def text(slide, x, y, w, h, s, size=14, bold=False, color=INK, lines=None):
        tb = slide.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))
        tf = tb.text_frame
        tf.word_wrap = True
        items = lines if lines is not None else [s]
        for i, it in enumerate(items):
            par = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
            r = par.add_run()
            r.text = str(it)
            r.font.size, r.font.bold, r.font.color.rgb, r.font.name = Pt(size), bold, rgb(color), "Calibri"
            par.space_after = Pt(6)
        return tb

    def slide(title, sub=None):
        s = prs.slides.add_slide(blank)
        bar = s.shapes.add_shape(1, 0, 0, prs.slide_width, Inches(0.16))
        bar.fill.solid()
        bar.fill.fore_color.rgb = rgb(ACCENT)
        bar.line.fill.background()
        text(s, 0.6, 0.4, 12.1, 0.8, title, size=28, bold=True)
        if sub:
            text(s, 0.6, 1.12, 12.1, 0.5, sub, size=13, color=MUTED)
        return s

    def table(s, x, y, w, headers, rows, size=10, row_h=0.34):
        rows = rows[:14]
        sh = s.shapes.add_table(len(rows) + 1, len(headers), Inches(x), Inches(y), Inches(w), Inches(row_h * (len(rows) + 1)))
        t = sh.table
        for j, h in enumerate(headers):
            cell = t.cell(0, j)
            cell.text = str(h)
            cell.fill.solid()
            cell.fill.fore_color.rgb = rgb(ACCENT)
            for par in cell.text_frame.paragraphs:
                for r in par.runs:
                    r.font.size, r.font.bold, r.font.color.rgb, r.font.name = Pt(size), True, RGBColor(255, 255, 255), "Calibri"
        for i, row in enumerate(rows, 1):
            for j, v in enumerate(row[:len(headers)]):
                cell = t.cell(i, j)
                cell.text = "" if v is None else str(v)[:160]
                for par in cell.text_frame.paragraphs:
                    for r in par.runs:
                        r.font.size, r.font.name = Pt(size), "Calibri"
        return t

    def bullets_of(md, n=5, width=260):
        out_ = []
        for b in blocks(re.sub(r"^\s*#\s+.*\n", "", md or "", count=1)):
            if b[0] == "p":
                out_.append(plain(b[1]))
            elif b[0] in ("ul", "ol"):
                out_ += [plain(x) for x in b[1]]
            if len(out_) >= n:
                break
        return [x if len(x) <= width else x[:width - 3].rsplit(" ", 1)[0] + "…" for x in out_[:n]]

    # 1 — title
    s = prs.slides.add_slide(blank)
    bg = s.shapes.add_shape(1, 0, 0, prs.slide_width, prs.slide_height)
    bg.fill.solid()
    bg.fill.fore_color.rgb = rgb(ACCENT)
    bg.line.fill.background()
    text(s, 0.8, 2.3, 11.7, 1.4, "%s" % (c.get("brand") or ""), size=54, bold=True, color="FFFFFF")
    text(s, 0.8, 3.7, 11.7, 0.8, "SEO campaign strategy · %s" % _period(c), size=24, color="FFFFFF")
    text(s, 0.8, 6.4, 11.7, 0.5, "%s · generated %s%s" % (c.get("name") or "", str(p.get("generated_at") or "")[:10], " · DEMO DATA — synthetic brand" if c.get("is_demo") else ""), size=13, color="FFFFFF")
    n = 1
    # 2 — brief
    s = slide("The brief", "What the campaign is asked to do")
    table(s, 0.6, 1.8, 12.1, ["", ""], [[k, str(v)[:230]] for k, v in _facts(p)[:6]], size=12, row_h=0.6)
    n += 1
    plan = p.get("plan") or {}
    ag = p.get("agents") or {}
    # 3 — forecast
    fo = (ag.get("forecast") or {}).get("output") or {}
    if fo.get("monthly"):
        s = slide("What the campaign is expected to deliver", "Ranges, not promises — measured model error is shown in the report")
        img = ch.draw("forecast", fo, tmp)
        if img:
            s.shapes.add_picture(img, Inches(0.6), Inches(1.8), width=Inches(7.6))
        rows = [[r.get("month"), _i(r.get("baseline")), _i(r.get("expected")), "%s – %s" % (_i(r.get("low")), _i(r.get("high")))] for r in fo["monthly"][:12]]
        table(s, 8.5, 1.8, 4.3, ["Month", "Baseline", "Expected", "Range"], rows, size=9, row_h=0.3)
        n += 1
    # per agent
    for k in p.get("order") or []:
        a = ag[k]
        au = (p.get("audit") or {}).get(k) or {}
        s = slide(a.get("label") or k, (a.get("blurb") or "")[:170])
        img = ch.draw(k, a.get("output"), tmp) if k != "forecast" else None
        text(s, 0.6, 1.8, 6.2 if img else 12.1, 4.8, "", size=12 if img else 14, lines=(bullets_of(a.get("markdown"), 4, 200) if img else bullets_of(a.get("markdown"))) or ["This agent returned no written document."])
        if img:
            s.shapes.add_picture(img, Inches(7.0), Inches(1.9), width=Inches(5.9))
        if au.get("verdict"):
            lab, col = VERDICT.get(au["verdict"], ("Audit: not run", MUTED))
            text(s, 0.6, 6.85, 12.1, 0.4, "%s (%s check(s), %s did not pass)" % (lab, au.get("checks", 0), au.get("failed", 0)), size=10, bold=True, color=col)
        n += 1
    # work plan
    if plan.get("months"):
        s = slide("Work plan by month", "Sized to the capacity in the brief; hours by owner")
        img = ch.draw("architect", {"months": plan.get("months")}, tmp)
        if img:
            s.shapes.add_picture(img, Inches(0.6), Inches(1.8), width=Inches(7.2))
        table(s, 8.1, 1.8, 4.7, ["Month", "Items", "Hours", "Dev h", "Content"], [[m.get("month"), m.get("items"), m.get("effort_hours"), m.get("dev_hours"), m.get("content_items")] for m in plan["months"][:12]], size=9, row_h=0.3)
        n += 1
        cap = plan.get("capacity") or {}
        s = slide("Capacity", "The plan that fits, and what the objective needs beyond it")
        need = cap.get("would_need") or {}
        table(s, 0.6, 1.8, 12.1, ["", "In the brief", "Needed to fit everything"], [["Developer hours a month", _d(cap.get("dev_hours_per_month")), _d(need.get("dev_hours_per_month"))], ["Content pieces a month", _d(cap.get("content_per_month")), _d(need.get("content_per_month"))],
                                                                                 ["Items that fit", cap.get("fit_plan_items"), cap.get("objective_plan_items")], ["Items beyond capacity", cap.get("extra_items"), "—"]], size=14, row_h=0.6)
        n += 1
    if plan.get("workstreams"):
        s = slide("Workstreams and how each is measured")
        ms = dict((m.get("workstream"), m) for m in plan.get("measurement") or [] if isinstance(m, dict))
        table(s, 0.6, 1.6, 12.1, ["Workstream", "Items", "Hours", "Metric", "Shows by"], [[w.get("label"), w.get("items"), w.get("effort_hours"), w.get("kpi"), (ms.get(w.get("workstream")) or {}).get("shows_by", "—")] for w in plan["workstreams"]], size=10, row_h=0.5)
        n += 1
    if plan.get("risks"):
        s = slide("Risks and guardrails")
        text(s, 0.6, 1.6, 12.1, 5.4, "", size=13, lines=["• " + (r if len(r) <= 300 else r[:297] + "…") for r in plan["risks"][:7]])
        n += 1
    t = p.get("audit_totals") or {}
    s = slide("Accuracy audit", "Every report is checked by code before it is shown")
    text(s, 0.6, 1.8, 12.1, 4.5, "", size=16, lines=([
        "%s report(s) checked: %s passed · %s corrected · %s flagged" % (t.get("reports", 0), t.get("passed", 0), t.get("corrected", 0), t.get("flagged", 0)),
        "%s check(s) run; %s quoted figure(s) traced to the computed data" % (t.get("checks", 0), t.get("numbers_checked", 0)),
        "%s of %s consistency check(s) between reports passed" % (t.get("cross_passed", 0), t.get("cross_checks", 0)),
        RECOMMEND] if t else ["The auditor has not run for this campaign — figures in the written sections are unaudited.", RECOMMEND]))
    n += 1
    prs.save(out)
    return {"slides": n}


def _i(v):
    return "—" if not isinstance(v, (int, float)) else format(int(round(v)), ",")


def _d(v):
    return "not given" if v is None else v


def build(inp):
    p = _load(inp)
    kind, out = inp.get("kind"), inp["out"]
    tmp = tempfile.mkdtemp(prefix="scm-charts-")
    try:
        fn = {"strategy_docx": strategy_docx, "strategy_pdf": strategy_pdf, "pptx": pptx, "changes_docx": changes_docx}.get(kind)
        if not fn and str(kind).startswith("custom_"):
            from scm.reports.custom import KINDS
            fn = KINDS.get(kind)
        if not fn:
            raise ValueError("unknown report kind %r" % kind)
        info = fn(p, out, tmp)
        log("report %s written (%d bytes)" % (kind, os.path.getsize(out)))
        return dict(info, path=out, bytes=os.path.getsize(out), kind=kind)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def custom_check(inp):
    from scm.reports.custom import check
    return check(inp)


COMMANDS = {"reports_build": build, "reports_custom_check": custom_check}
