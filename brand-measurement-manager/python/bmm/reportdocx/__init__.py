"""The audit report (.docx, python-docx) — slice E, S10.

    reportdocx_build {payload_path, out, charts?: {name: png path}}

Built from the report payload the server assembled: nothing is computed or re-formatted here, so the report, the deck
and the workbook cannot disagree. Narrative paragraphs use the body styles; captions, the cover block and the source
list use "BMM …" styles so the QA read-back knows what is prose and what is not.
"""
import json

INK, MUTED, ACCENT, ACCENT2, LINE, SOFT = "0F172A", "64748B", "6D28D9", "DB2777", "E2E8F0", "F5F3FF"
TONE = {"info": ("EEF2FF", "4F46E5"), "warn": ("FFFBEB", "D97706"), "good": ("ECFDF5", "059669"), "bad": ("FFF1F2", "E11D48")}
MODELLED = "Modelled figures are estimates with a range, not measurements. Observed figures come from the brand's own accounts."


def _rgb(h):
    from docx.shared import RGBColor
    return RGBColor.from_string(h)


def _shade(cell, hex_):
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn
    tcPr = cell._tc.get_or_add_tcPr()
    for old in tcPr.findall(qn("w:shd")):
        tcPr.remove(old)
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), hex_)
    tcPr.append(shd)


def _borders(cell, **kw):
    """kw: left/right/top/bottom = (size_eighths, hex) or None to clear."""
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn
    tcPr = cell._tc.get_or_add_tcPr()
    b = tcPr.find(qn("w:tcBorders"))
    if b is None:
        b = OxmlElement("w:tcBorders")
        tcPr.append(b)
    for side in ("top", "left", "bottom", "right"):
        v = kw.get(side, "keep")
        if v == "keep":
            continue
        el = b.find(qn("w:" + side))
        if el is None:
            el = OxmlElement("w:" + side)
            b.append(el)
        if v is None:
            el.set(qn("w:val"), "nil")
        else:
            el.set(qn("w:val"), "single")
            el.set(qn("w:sz"), str(v[0]))
            el.set(qn("w:space"), "0")
            el.set(qn("w:color"), v[1])


def _cell_margins(cell, top=60, bottom=60, left=100, right=100):
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn
    tcPr = cell._tc.get_or_add_tcPr()
    m = OxmlElement("w:tcMar")
    for k, v in (("top", top), ("left", left), ("bottom", bottom), ("right", right)):
        e = OxmlElement("w:" + k)
        e.set(qn("w:w"), str(v))
        e.set(qn("w:type"), "dxa")
        m.append(e)
    tcPr.append(m)


def _fixed(table, widths):
    """Fixed layout with explicit column widths, so Word, Pages, Google Docs and previewers all draw the same table."""
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn
    tblPr = table._tbl.tblPr
    lay = OxmlElement("w:tblLayout")
    lay.set(qn("w:type"), "fixed")
    tblPr.append(lay)
    for old in tblPr.findall(qn("w:tblW")):
        tblPr.remove(old)
    w = OxmlElement("w:tblW")
    w.set(qn("w:w"), str(int(sum(x.twips for x in widths))))
    w.set(qn("w:type"), "dxa")
    tblPr.append(w)
    for i, col in enumerate(table.columns):
        if i < len(widths):
            col.width = widths[i]


def _repeat_header(row):
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn
    trPr = row._tr.get_or_add_trPr()
    el = OxmlElement("w:tblHeader")
    el.set(qn("w:val"), "true")
    trPr.append(el)
    cant = OxmlElement("w:cantSplit")
    cant.set(qn("w:val"), "true")
    trPr.append(cant)


def _field(par, instr):
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn
    r = par.add_run()
    for t, txt in (("begin", None), (None, instr), ("end", None)):
        if t:
            fc = OxmlElement("w:fldChar")
            fc.set(qn("w:fldCharType"), t)
            r._r.append(fc)
        else:
            it = OxmlElement("w:instrText")
            it.set(qn("xml:space"), "preserve")
            it.text = txt
            r._r.append(it)
    return r


def _runs(par, text, size=None, color=None, bold=None):
    """Write text with **bold** and `code` spans."""
    import re
    from docx.shared import Pt
    for part in re.split(r"(\*\*[^*]+\*\*|`[^`]+`)", text or ""):
        if not part:
            continue
        if part.startswith("**") and part.endswith("**"):
            r = par.add_run(part[2:-2])
            r.bold = True
        elif part.startswith("`") and part.endswith("`"):
            r = par.add_run(part[1:-1])
            r.font.name = "Courier New"
            r.font.size = Pt((size or 10.5) - 1)
        else:
            r = par.add_run(part)
            if bold:
                r.bold = True
        if size and not part.startswith("`"):
            r.font.size = Pt(size)
        if color:
            r.font.color.rgb = _rgb(color)
    return par


class Doc(object):
    def __init__(self, p):
        from docx import Document
        from docx.enum.style import WD_STYLE_TYPE
        from docx.shared import Pt, Cm
        self.p = p
        self.d = d = Document()
        sec = d.sections[0]
        sec.page_width, sec.page_height = Cm(21.0), Cm(29.7)
        sec.left_margin = sec.right_margin = Cm(2.0)
        sec.top_margin, sec.bottom_margin = Cm(2.0), Cm(1.9)
        self.width_cm = 17.0
        st = d.styles["Normal"]
        st.font.name, st.font.size = "Calibri", Pt(10.5)
        st.font.color.rgb = _rgb(INK)
        st.paragraph_format.space_after = Pt(6)
        st.paragraph_format.line_spacing = 1.12
        for name, size, color, before, after in (("Heading 1", 18, ACCENT, 18, 6), ("Heading 2", 13, INK, 12, 4), ("Heading 3", 11, INK, 8, 3)):
            h = d.styles[name]
            h.font.name, h.font.size, h.font.bold = "Calibri", Pt(size), True
            h.font.color.rgb = _rgb(color)
            h.paragraph_format.space_before, h.paragraph_format.space_after = Pt(before), Pt(after)
            h.paragraph_format.keep_with_next = True
        for name, size, color in (("BMM Meta", 10, MUTED), ("BMM Caption", 8.5, MUTED), ("BMM Source", 9, INK), ("BMM Cover", 30, ACCENT)):
            s = d.styles.add_style(name, WD_STYLE_TYPE.PARAGRAPH)
            s.base_style = d.styles["Normal"]
            s.font.name, s.font.size = "Calibri", Pt(size)
            s.font.color.rgb = _rgb(color)
        d.styles["BMM Source"].paragraph_format.space_after = Pt(2)
        d.styles["BMM Cover"].font.bold = True
        m = p.get("meta") or {}
        d.core_properties.title = m.get("title") or "Performance audit"
        d.core_properties.author = "Brand Measurement Manager"
        d.core_properties.subject = "Performance audit — %s" % (m.get("brand") or "")
        self._footer(sec, m)

    def _footer(self, sec, m):
        from docx.enum.text import WD_ALIGN_PARAGRAPH
        from docx.shared import Pt
        par = sec.footer.paragraphs[0]
        par.style = self.d.styles["BMM Meta"]
        par.alignment = WD_ALIGN_PARAGRAPH.CENTER
        r = par.add_run("%s · Performance audit · %s to %s · Page " % (m.get("brand") or "", (m.get("window") or {}).get("start") or "—", (m.get("window") or {}).get("end") or "—"))
        r.font.size = Pt(8)
        _field(par, "PAGE").font.size = Pt(8)

    # ── blocks ──
    def h1(self, text):
        return self.d.add_heading(text, level=1)

    def h2(self, text):
        return self.d.add_heading(text, level=2)

    def para(self, text, style=None, size=None, color=None, align=None, keep=False):
        par = self.d.add_paragraph(style=style)
        _runs(par, text, size=size, color=color)
        if align is not None:
            par.alignment = align
        if keep:
            par.paragraph_format.keep_with_next = True
        return par

    def bullets(self, items):
        for it in items or []:
            par = self.d.add_paragraph(style="List Bullet")
            _runs(par, it)

    def callout(self, text, kind="info"):
        from docx.shared import Pt, Cm
        fill, edge = TONE.get(kind, TONE["info"])
        t = self.d.add_table(rows=1, cols=1)
        t.autofit = False
        _fixed(t, [Cm(self.width_cm)])
        c = t.rows[0].cells[0]
        c.width = Cm(self.width_cm)
        _shade(c, fill)
        _borders(c, left=(24, edge), top=None, right=None, bottom=None)
        _cell_margins(c, 110, 110, 180, 160)
        par = c.paragraphs[0]
        par.paragraph_format.space_after = Pt(0)
        _runs(par, text, size=10)
        self.d.add_paragraph().paragraph_format.space_after = Pt(2)

    def table(self, b):
        from docx.shared import Pt, Cm
        from docx.enum.table import WD_TABLE_ALIGNMENT
        from docx.enum.text import WD_ALIGN_PARAGRAPH
        headers, rows = b.get("headers") or [], b.get("rows") or []
        if not headers or not rows:
            return
        if b.get("title"):
            par = self.para("**%s**" % b["title"], keep=True)
            par.paragraph_format.space_after = Pt(3)
        n = len(headers)
        t = self.d.add_table(rows=1, cols=n)
        t.alignment = WD_TABLE_ALIGNMENT.CENTER
        t.autofit = False
        w = b.get("widths") or []
        if len(w) != n:
            lens = [max([len(str(headers[i]))] + [min(60, len(str(r[i]))) for r in rows[:40] if i < len(r)]) for i in range(n)]
            lens = [max(6, min(48, x)) for x in lens]
            w = [x / float(sum(lens)) for x in lens]
        tot = float(sum(w))
        widths = [Cm(self.width_cm * x / tot) for x in w]
        align = b.get("align") or []
        size = 8.5 if n >= 7 else 9

        def fill(row, vals, head=False, zebra=False):
            for i in range(n):
                c = row.cells[i]
                c.width = widths[i]
                _cell_margins(c, 50, 50, 80, 80)
                _borders(c, top=None, left=None, right=None, bottom=(4, LINE))
                if head:
                    _shade(c, INK)
                elif zebra:
                    _shade(c, "F8FAFC")
                par = c.paragraphs[0]
                par.paragraph_format.space_after = Pt(0)
                par.paragraph_format.line_spacing = 1.0
                v = vals[i] if i < len(vals) else ""
                _runs(par, "—" if v is None or v == "" else str(v), size=size, color="FFFFFF" if head else None, bold=head)
                if i < len(align) and align[i] == "r":
                    par.alignment = WD_ALIGN_PARAGRAPH.RIGHT
        _fixed(t, widths)
        fill(t.rows[0], headers, head=True)
        _repeat_header(t.rows[0])
        for k, r in enumerate(rows):
            fill(t.add_row(), r, zebra=bool(k % 2))
        if b.get("note"):
            par = self.d.add_paragraph(style="BMM Caption")
            par.add_run(b["note"])
        else:
            self.d.add_paragraph().paragraph_format.space_after = Pt(0)

    def chart(self, b, charts):
        from docx.shared import Cm
        from docx.enum.text import WD_ALIGN_PARAGRAPH
        path = charts.get(b.get("name"))
        if not path:
            return
        par = self.d.add_paragraph()
        par.alignment = WD_ALIGN_PARAGRAPH.CENTER
        par.paragraph_format.keep_with_next = True
        par.add_run().add_picture(path, width=Cm(min(self.width_cm, float(b.get("width_cm") or 16.0))))
        if b.get("caption"):
            cap = self.d.add_paragraph(style="BMM Caption")
            cap.alignment = WD_ALIGN_PARAGRAPH.CENTER
            cap.add_run(b["caption"])

    def blocks(self, blocks, charts):
        for b in blocks or []:
            t = b.get("t")
            if t == "p" and b.get("text"):
                self.para(b["text"])
            elif t == "h" and b.get("text"):
                self.h2(b["text"])
            elif t == "bullets":
                self.bullets(b.get("items"))
            elif t == "table":
                self.table(b)
            elif t == "chart":
                self.chart(b, charts)
            elif t == "callout" and b.get("text"):
                self.callout(b["text"], b.get("kind") or "info")

    def tiles(self, items):
        from docx.shared import Pt, Cm
        from docx.enum.text import WD_ALIGN_PARAGRAPH
        items = [x for x in (items or []) if x.get("value")][:5]
        if not items:
            return
        t = self.d.add_table(rows=1, cols=len(items))
        t.autofit = False
        _fixed(t, [Cm(self.width_cm / len(items))] * len(items))
        cols = [ACCENT, ACCENT2, "0891B2", "D97706", "059669"]
        for i, it in enumerate(items):
            c = t.rows[0].cells[i]
            c.width = Cm(self.width_cm / len(items))
            _shade(c, SOFT if i % 2 == 0 else "FDF2F8")
            _borders(c, top=(18, cols[i % 5]), left=None, right=(8, "FFFFFF"), bottom=None)
            _cell_margins(c, 120, 120, 140, 120)
            p0 = c.paragraphs[0]
            p0.style = self.d.styles["BMM Meta"]
            p0.paragraph_format.space_after = Pt(2)
            r = p0.add_run((it.get("label") or "").upper())
            r.font.size = Pt(7.5)
            r.bold = True
            p1 = c.add_paragraph(style="BMM Meta")
            p1.paragraph_format.space_after = Pt(2)
            r = p1.add_run(str(it.get("value")))
            r.font.size, r.bold = Pt(17), True
            r.font.color.rgb = _rgb(INK)
            if it.get("note"):
                p2 = c.add_paragraph(style="BMM Meta")
                p2.paragraph_format.space_after = Pt(0)
                p2.add_run(it["note"]).font.size = Pt(8)
            p0.alignment = p1.alignment = WD_ALIGN_PARAGRAPH.LEFT
        self.d.add_paragraph(style="BMM Meta")


def build(p, charts, out):
    from docx.shared import Pt, Cm
    D = Doc(p)
    d = D.d
    m = p.get("meta") or {}
    win = m.get("window") or {}
    # ── cover ──
    for _ in range(3):
        d.add_paragraph(style="BMM Meta")
    k = d.add_paragraph(style="BMM Meta")
    r = k.add_run("PERFORMANCE AUDIT")
    r.bold, r.font.size = True, Pt(11)
    r.font.color.rgb = _rgb(ACCENT2)
    t = d.add_paragraph(style="BMM Cover")
    t.add_run(m.get("brand") or "Performance audit")
    t.paragraph_format.space_after = Pt(4)
    s = d.add_paragraph(style="BMM Meta")
    r = s.add_run(m.get("title") or "")
    r.font.size = Pt(14)
    r.font.color.rgb = _rgb(INK)
    rule = d.add_table(rows=1, cols=1)
    rule.autofit = False
    _fixed(rule, [Cm(6)])
    rc = rule.rows[0].cells[0]
    rc.width = Cm(6)
    _borders(rc, top=(24, ACCENT), left=None, right=None, bottom=None)
    for label, val in (("Audit window", "%s to %s" % (win.get("start") or "—", win.get("end") or "—")), ("Objective", m.get("objective") or m.get("objective_type")), ("Category", m.get("category")), ("Geography", m.get("geography")),
                       ("The question asked", m.get("audit_question")), ("Run depth", m.get("depth_label")), ("Prepared", m.get("generated"))):
        if not val:
            continue
        par = d.add_paragraph(style="BMM Meta")
        par.paragraph_format.space_after = Pt(3)
        a = par.add_run("%s   " % label)
        a.bold = True
        b = par.add_run(str(val))
        b.font.color.rgb = _rgb(INK)
    if m.get("is_demo"):
        d.add_paragraph(style="BMM Meta")
        par = d.add_paragraph(style="BMM Meta")
        r = par.add_run("Demo brand — every figure in this report is synthetic.")
        r.bold = True
        r.font.color.rgb = _rgb("B45309")
    par = d.add_paragraph(style="BMM Meta")
    par.add_run(MODELLED).font.size = Pt(9)

    # ── at a glance + summary ──
    D.h1("At a glance").paragraph_format.page_break_before = True
    D.tiles(p.get("glance"))
    sm = p.get("summary") or {}
    if sm.get("headline"):
        D.callout(sm["headline"], "info")
    D.h2("Executive summary")
    for para in sm.get("paragraphs") or []:
        D.para(para)
    if sm.get("actions"):
        D.para("**What to do first**", keep=True)
        D.bullets(sm["actions"])
    D.h2("What this report covers")
    for sct in p.get("sections") or []:
        par = d.add_paragraph(style="BMM Source")
        par.add_run("%s. %s" % (sct.get("n"), sct.get("title"))).bold = True
        if sct.get("lead"):
            par.add_run(" — %s" % sct["lead"]).font.color.rgb = _rgb(MUTED)

    # ── the eight questions, in the brief's order ──
    for sct in p.get("sections") or []:
        h = D.h1("%s. %s" % (sct.get("n"), sct.get("title")))
        h.paragraph_format.page_break_before = True
        D.blocks(sct.get("blocks"), charts)

    # ── how the audit was done ──
    for ap in p.get("appendix") or []:
        h = D.h1(ap.get("title") or "")
        if ap.get("page_break", True):
            h.paragraph_format.page_break_before = True
        D.blocks(ap.get("blocks"), charts)

    qa = p.get("qa") or {}
    if qa:
        D.h2("Quality check before export")
        D.table({"headers": ["Check", "Result"], "widths": [0.62, 0.38], "rows": [
            ["Every figure in the narrative matches a registered cell", "Passed" if qa.get("passed") else "Failed — the gate was overridden by a person; treat the figures listed in the app with care"],
            ["External claims without a source or a date", "None" if not qa.get("unsourced") else "See the list in the app"],
            ["Modelled figures without the label or range", "None" if not qa.get("modelled_unlabelled") else "See the list in the app"],
            ["Tone flags against the house style", "None" if not qa.get("tone") else "See the list in the app"],
            ["Charts left out (empty series or clipped labels)", "None" if all(c.get("ok") for c in qa.get("charts") or []) else ", ".join(c.get("name") or "" for c in qa.get("charts") or [] if not c.get("ok"))],
        ]})

    # ── sources ──
    h = D.h1("Sources")
    h.paragraph_format.page_break_before = True
    D.para("Every external claim in this report rests on one of the sources below, with the date it was pulled. First-party figures come from the brand's own connected accounts for the audit window.")
    src = p.get("sources") or []
    if not src:
        d.add_paragraph("No external source was used in this audit.", style="BMM Source")
    for srow in src:
        par = d.add_paragraph(style="BMM Source")
        par.paragraph_format.left_indent = Cm(0.4)
        par.add_run(srow.get("title") or "Untitled source").bold = True
        if srow.get("url"):
            par.add_run("  %s" % srow["url"]).font.color.rgb = _rgb("4F46E5")
        par.add_run("  ·  pulled %s" % (srow.get("pulled") or "date not recorded")).font.color.rgb = _rgb(MUTED)

    D.h1("Overridden gates and stale rules")
    og = p.get("overridden_gates") or []
    if og:
        D.table({"headers": ["Stage", "Gate", "Overridden by", "When"], "rows": [[x.get("stage"), x.get("gate"), x.get("by"), x.get("at")] for x in og], "widths": [0.12, 0.5, 0.2, 0.18]})
    else:
        d.add_paragraph("No gate was overridden in this run.", style="BMM Source")
    sr = p.get("stale_rules") or []
    if sr:
        D.table({"title": "Platform rules past their freshness limit", "headers": ["Platform", "Rule", "Last confirmed", "Source"], "rows": [[x.get("platform"), x.get("title"), x.get("as_of"), x.get("source_title")] for x in sr], "widths": [0.14, 0.46, 0.14, 0.26]})
    else:
        d.add_paragraph("No platform rule used in this audit is stale.", style="BMM Source")
    d.save(out)
    return out


def cmd_build(inp):
    with open(inp["payload_path"], "r", encoding="utf-8") as fh:
        p = json.load(fh)
    return {"path": build(p, inp.get("charts") or {}, inp["out"])}


COMMANDS = {"reportdocx_build": cmd_build}
