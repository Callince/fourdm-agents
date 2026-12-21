"""The client-ready document (python-docx): cover, executive summary, the three parts, gaps, method."""
from bmm.report import model
from bmm.report.model import clean

TEAL, INK, MUTED, AMBER = "0F766E", "0F172A", "64748B", "B45309"


def _rgb(h):
    from docx.shared import RGBColor
    return RGBColor(int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16))


def _shade(cell, fill):
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn
    tcPr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), fill)
    tcPr.append(shd)


def _para(doc, text="", size=10.5, bold=False, italic=False, color=None, style=None, after=6, align=None):
    from docx.shared import Pt
    p = doc.add_paragraph(style=style)
    for piece, b in model.bold_runs(clean(text)) or [("", False)]:
        r = p.add_run(piece)
        r.font.size = Pt(size)
        r.bold = bold or b
        r.italic = italic
        if color:
            r.font.color.rgb = _rgb(color)
    p.paragraph_format.space_after = Pt(after)
    if align is not None:
        p.alignment = align
    return p


def _heading(doc, text, level):
    h = doc.add_heading(clean(text), level=level)
    for r in h.runs:
        r.font.color.rgb = _rgb(TEAL if level == 1 else INK)
        r.font.name = "Calibri"
    return h


def _table(doc, headers, rows, widths=None, head_fill=TEAL):
    from docx.shared import Pt, Inches
    t = doc.add_table(rows=1, cols=len(headers))
    t.style = "Table Grid"
    for j, h in enumerate(headers):
        c = t.rows[0].cells[j]
        c.text = ""
        r = c.paragraphs[0].add_run(clean(h))
        r.bold = True
        r.font.size = Pt(9)
        r.font.color.rgb = _rgb("FFFFFF")
        _shade(c, head_fill)
    for row in rows:
        cells = t.add_row().cells
        sub = isinstance(row, dict)
        vals = row["cells"] if sub else row
        for j, v in enumerate(vals):
            cells[j].text = ""
            r = cells[j].paragraphs[0].add_run(clean(v))
            r.font.size = Pt(9)
            if sub:
                r.bold = True
                _shade(cells[j], "F1F5F9")
            elif j > 0 and ("(estimated)" in clean(v) or "(assumed)" in clean(v) or clean(v) in ("estimated", "assumed")):
                r.font.color.rgb = _rgb(AMBER)
    if widths:
        for row in t.rows:
            for j, w in enumerate(widths):
                row.cells[j].width = Inches(w)
    doc.add_paragraph().paragraph_format.space_after = Pt(2)
    return t


def _md(doc, text):
    for kind, t in model.md_blocks(text):
        if kind == "h":
            _para(doc, t, size=11.5, bold=True, color=INK, after=3)
        elif kind == "li":
            _para(doc, t, style="List Bullet", after=2)
        else:
            _para(doc, t)


def _finding(doc, f, n):
    tags = [model.KIND.get(f.get("kind"), "Learning"), model.HORIZON.get(f.get("horizon"), "Do next"), "%s confidence" % clean(f.get("confidence") or "medium")]
    if model.num(f.get("of")):
        tags.append("%d of %d analysts agree" % (int(f.get("agree") or 0), int(f["of"])))
    _para(doc, "%d. %s" % (n, clean(f.get("title"))), size=11, bold=True, color=INK, after=1)
    _para(doc, u" · ".join(tags), size=8.5, color=MUTED, after=2)
    if clean(f.get("body")):
        _para(doc, f["body"], after=3)
    if clean(f.get("action")):
        _para(doc, "**Recommended:** " + clean(f["action"]), after=3)
    if clean(f.get("dissent")):
        _para(doc, "A different view: " + clean(f["dissent"]), size=9, italic=True, color=MUTED, after=3)
    doc.paragraphs[-1].paragraph_format.space_after = __import__("docx").shared.Pt(9)


def _tiles(doc, group):
    tiles = [t for t in (group or {}).get("tiles") or [] if clean(t.get("now")) and clean(t.get("now")) != u"—"]
    if not tiles:
        return
    _table(doc, ["Headline figure", "This period", "Comparison", "Change", "Basis"],
           [[t.get("label"), t.get("now"), t.get("before") or u"—", t.get("change") or u"—", t.get("basis") or "observed"] for t in tiles], [2.7, 1.1, 1.1, 0.8, 0.8])
    if clean(group.get("note")):
        _para(doc, group["note"], size=9, italic=True, color=MUTED)


def _section(doc, s, group, charts, bands):
    from docx.shared import Inches, Pt
    _heading(doc, s.get("title"), 2)
    if s.get("error") and not model.facts_of(s):
        _para(doc, "This module could not be measured for the period: %s" % clean(s["error"]), color=AMBER)
        return
    if clean(s.get("headline")):
        _para(doc, s["headline"], size=11.5, bold=True, color=INK, after=2)
    _para(doc, model.source_line(s), size=8.5, italic=True, color=MUTED)
    facts = model.facts_of(s)
    if not facts:
        _para(doc, "No figure could be measured for this section in the period. The reasons are listed under what could not be measured.", color=MUTED)
    _tiles(doc, group)
    band = (group or {}).get("band")
    if s.get("key") == "brand":
        _para(doc, "How to read the score", size=11, bold=True, color=INK, after=2)
        if band and clean(band.get("label")):
            _para(doc, "The score for this period sits in the band **%s**. %s" % (clean(band["label"]), clean(band.get("read"))))
        if bands:
            _table(doc, ["Score", "Band", "What it means"], [["%s and above" % b.get("min"), b.get("label"), b.get("read")] for b in bands], [1.0, 1.3, 4.2])
    tri = model.trios(facts)
    if tri:
        _para(doc, "Key figures against the comparison period", size=11, bold=True, color=INK, after=2)
        _table(doc, ["Measure", "This period", "Comparison", "Change", "Basis"],
               [[r["label"], clean(r["fact"].get("display")), clean((r["prev"] or {}).get("display")) or u"—", clean((r["change"] or {}).get("display")) or u"—", model.basis_of(r["fact"])] for r in tri[:24]],
               [2.7, 1.1, 1.1, 0.8, 0.8])
        if len(tri) > 24:
            _para(doc, "%d further comparison rows are in the workbook." % (len(tri) - 24), size=8.5, italic=True, color=MUTED)
    for c in charts:
        doc.add_picture(c["path"], width=Inches(6.2))
        _para(doc, "Chart: %s. Labels are the figures as measured." % clean(c["title"]), size=8.5, italic=True, color=MUTED)
    rest = model.singles(facts)
    if rest:
        _para(doc, "Detail", size=11, bold=True, color=INK, after=2)
        rows, last, shown = [], None, 0
        for f in rest:
            if shown >= 45:
                break
            g = clean(f.get("group")) or "Figures"
            if g != last:
                rows.append({"cells": [g, "", ""]})
                last = g
            rows.append([clean(f.get("label")), clean(f.get("display")), model.basis_of(f)])
            shown += 1
        _table(doc, ["Measure", "Figure", "Basis"], rows, [4.3, 1.4, 0.8])
        if len(rest) > shown:
            _para(doc, "%d further figures of this section are in the workbook." % (len(rest) - shown), size=8.5, italic=True, color=MUTED)
    fs = s.get("findings") or []
    if fs:
        _para(doc, "Findings", size=11, bold=True, color=INK, after=3)
        for i, f in enumerate(fs[:8], 1):
            _finding(doc, f, i)
    doc.paragraphs[-1].paragraph_format.space_after = Pt(12)


def build(doc_in, out, charts):
    """charts: {section key: [{path, title}]} → {path, headings, pictures}"""
    import datetime
    from docx import Document
    from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK
    from docx.shared import Mm, Pt
    d = Document()
    sec = d.sections[0]
    sec.page_width, sec.page_height = Mm(210), Mm(297)
    sec.left_margin = sec.right_margin = Mm(22)
    sec.top_margin = sec.bottom_margin = Mm(20)
    st = d.styles["Normal"]
    st.font.name = "Calibri"
    st.font.size = Pt(10.5)
    brand = clean(doc_in.get("brand")) or "Brand"
    period, cmp_ = doc_in.get("period") or {}, doc_in.get("compare")
    gen = clean(doc_in.get("generated"))
    try:
        stamp = datetime.datetime.strptime(gen[:10], "%Y-%m-%d")
    except ValueError:
        stamp = datetime.datetime(2000, 1, 1)
    cp = d.core_properties
    cp.title, cp.author, cp.subject = "Brand measurement report: %s" % brand, "Brand Measurement Manager", "%s to %s" % (period.get("from"), period.get("to"))
    cp.created = cp.modified = cp.last_printed = stamp
    cp.revision = 1

    # cover
    for _ in range(5):
        d.add_paragraph()
    _para(d, "Brand measurement report", size=30, bold=True, color=TEAL, after=4)
    _para(d, brand, size=22, bold=True, color=INK, after=14)
    _para(d, "Period: %s" % clean(doc_in.get("period_label") or "%s to %s" % (period.get("from"), period.get("to"))), size=12.5, after=2)
    _para(d, "Compared with: %s" % (clean(doc_in.get("compare_label") or "%s to %s" % (cmp_.get("from"), cmp_.get("to"))) if cmp_ else "no comparison period"), size=12.5, after=2)
    if clean(doc_in.get("brief_name")):
        _para(d, "Measurement brief: %s" % clean(doc_in["brief_name"]), size=12.5, after=2)
    _para(d, "Generated: %s" % clean(doc_in.get("generated_label") or gen), size=12.5, after=14)
    if doc_in.get("is_demo"):
        _para(d, "Demo brand: the figures in this report are synthetic.", size=11, bold=True, color=AMBER)
    _para(d, "Performance · Website audience · SEO achievements", size=11, color=MUTED)
    d.paragraphs[-1].add_run().add_break(WD_BREAK.PAGE)

    # executive summary
    ov = doc_in.get("overview") or {}
    _heading(d, "Executive summary", 1)
    _para(d, model.source_line(ov, "read of the whole picture"), size=8.5, italic=True, color=MUTED)
    if clean(ov.get("headline")):
        _para(d, ov["headline"], size=13, bold=True, color=INK)
    else:
        _para(d, "No headline could be written: nothing was measured for this period.", color=MUTED)
    if clean(ov.get("summary_md")):
        _md(d, ov["summary_md"])
    card = [g for g in doc_in.get("scorecard") or [] if g.get("tiles")]
    if card:
        _para(d, "The scorecard at a glance", size=11, bold=True, color=INK, after=2)
        rows = []
        for g in card:
            rows.append({"cells": [clean(g.get("title")), "", "", "", ""]})
            for t in g["tiles"]:
                rows.append([t.get("label"), t.get("now") or u"—", t.get("before") or u"—", t.get("change") or u"—", t.get("basis") or "observed"])
        _table(d, ["Measure", "This period", "Comparison", "Change", "Basis"], rows, [2.7, 1.1, 1.1, 0.8, 0.8])
    if ov.get("decisions"):
        _para(d, "Decisions for the team", size=11, bold=True, color=INK, after=2)
        for x in ov["decisions"]:
            _para(d, x, style="List Number", after=2)
    if ov.get("watchouts"):
        _para(d, "Read with care", size=11, bold=True, color=INK, after=2)
        for x in ov["watchouts"]:
            _para(d, x, style="List Bullet", after=2)

    # the three parts
    groups = {g.get("key"): g for g in doc_in.get("scorecard") or []}
    by_part = {}
    for s in doc_in.get("sections") or []:
        by_part.setdefault(int(s.get("part") or 1), []).append(s)
    pictures = 0
    for no, title, blurb in model.PARTS:
        d.add_page_break()
        _heading(d, title, 1)
        _para(d, blurb, italic=True, color=MUTED)
        if not by_part.get(no):
            _para(d, "Nothing was measured for this part in the period.", color=MUTED)
        for s in by_part.get(no, []):
            cs = charts.get(s.get("key")) or []
            pictures += len(cs)
            _section(d, s, groups.get(s.get("group") or s.get("key")), cs, doc_in.get("score_bands") if s.get("key") == "brand" else None)

    # gaps and method
    d.add_page_break()
    _heading(d, "What could not be measured", 1)
    gaps = model.all_gaps(doc_in)
    if not gaps:
        _para(d, "No gap was reported for this period.")
    else:
        _para(d, "Nothing below was filled in or estimated silently. Each line says what is missing and why.", italic=True, color=MUTED)
        last = None
        for where, g in gaps:
            if where != last:
                _para(d, where, size=10.5, bold=True, color=INK, after=1)
                last = where
            _para(d, g, style="List Bullet", after=2)
    _heading(d, "Method note", 1)
    for n in model.method_notes(doc_in):
        _para(d, n, style="List Bullet", after=3)
    v = ov.get("verification")
    if ov.get("source") == "council" and v:
        _para(d, "The council's findings on the whole picture were checked against the figures: %s checked, %s removed." % (v.get("checked"), v.get("rejected")), style="List Bullet", after=3)
    d.save(out)
    return {"path": out, "pictures": pictures}
