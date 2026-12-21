"""The deck (python-pptx): the same story as the document in 12–18 slides."""
from bmm.report import model
from bmm.report.model import clean, cut

TEAL, INK, MUTED, AMBER, PANEL, GOOD, BAD = "0F766E", "0F172A", "64748B", "B45309", "F1F5F9", "047857", "B91C1C"
MAX_SLIDES = 18


class Deck(object):
    def __init__(self, doc):
        from pptx import Presentation
        from pptx.util import Inches
        self.doc = doc
        self.prs = Presentation()
        self.prs.slide_width, self.prs.slide_height = Inches(13.333), Inches(7.5)
        self.blank = self.prs.slide_layouts[6]
        period = doc.get("period") or {}
        self.foot = u"%s · %s" % (clean(doc.get("brand")) or "Brand", clean(doc.get("period_label") or "%s to %s" % (period.get("from"), period.get("to"))))
        if doc.get("is_demo"):
            self.foot += u" · demo brand, synthetic figures"
        self.n = 0
        self.titles = []

    def rgb(self, h):
        from pptx.dml.color import RGBColor
        return RGBColor(int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16))

    def text(self, slide, x, y, w, h, paras, size=12, color=INK, bold=False, italic=False, anchor=None):
        """paras: a string, or a list of strings / (text, {size, bold, color, italic, space}) tuples."""
        from pptx.util import Inches, Pt
        tb = slide.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))
        tf = tb.text_frame
        tf.word_wrap = True
        tf.margin_left = tf.margin_right = Inches(0.04)
        tf.margin_top = tf.margin_bottom = Inches(0.02)
        if anchor is not None:
            tf.vertical_anchor = anchor
        items = [paras] if not isinstance(paras, list) else paras
        for i, it in enumerate(items):
            t, o = (it, {}) if not isinstance(it, tuple) else it
            p = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
            if o.get("space") is not None:
                p.space_before = Pt(o["space"])
            for piece, b in model.bold_runs(clean(t)) or [("", False)]:
                r = p.add_run()
                r.text = piece
                r.font.size = Pt(o.get("size", size))
                r.font.bold = bool(o.get("bold", bold) or b)
                r.font.italic = bool(o.get("italic", italic))
                r.font.color.rgb = self.rgb(o.get("color", color))
                r.font.name = "Calibri"
        return tb

    def box(self, slide, x, y, w, h, fill=PANEL):
        from pptx.enum.shapes import MSO_SHAPE
        from pptx.util import Inches
        s = slide.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, Inches(x), Inches(y), Inches(w), Inches(h))
        s.adjustments[0] = 0.08
        s.fill.solid()
        s.fill.fore_color.rgb = self.rgb(fill)
        s.line.fill.background()
        s.shadow.inherit = False
        return s

    def slide(self, title, tag=""):
        s = self.prs.slides.add_slide(self.blank)
        self.n += 1
        self.titles.append(clean(title))
        bar = self.box(s, 0, 0, 0.18, 7.5, TEAL)
        bar.adjustments[0] = 0
        if tag:
            self.text(s, 0.55, 0.28, 12.2, 0.3, clean(tag).upper(), size=10, color=TEAL, bold=True)
        self.text(s, 0.55, 0.52, 12.2, 0.62, cut(title, 90), size=26, bold=True)
        self.text(s, 0.55, 7.05, 10.5, 0.3, self.foot, size=9, color=MUTED)
        self.text(s, 11.8, 7.05, 1.0, 0.3, str(self.n), size=9, color=MUTED)
        return s

    def picture(self, slide, path, x, y, w, h):
        """Fit inside the box, keep the shape of the image."""
        from pptx.util import Inches
        import matplotlib.image as mpimg
        try:
            ih, iw = mpimg.imread(path).shape[:2]
        except Exception:
            return False
        scale = min(w / float(iw), h / float(ih))
        pw, ph = iw * scale, ih * scale
        slide.shapes.add_picture(path, Inches(x + (w - pw) / 2.0), Inches(y), Inches(pw), Inches(ph))
        return True

    def callouts(self, slide, items, x, y, w, cols=3, ch=1.16):
        gap = 0.14
        cw = (w - gap * (cols - 1)) / cols
        for i, it in enumerate(items[:6]):
            cx, cy = x + (i % cols) * (cw + gap), y + (i // cols) * (ch + gap)
            self.box(slide, cx, cy, cw, ch)
            tone = {"good": GOOD, "bad": BAD}.get(it.get("tone"), MUTED)
            fig = clean(it.get("now")) + (" *" if it.get("basis") in ("estimated", "assumed") else "")
            paras = [(fig, {"size": 20 if len(fig) <= 11 else 15, "bold": True, "color": AMBER if it.get("basis") in ("estimated", "assumed") else INK}),
                     (cut(it.get("label"), 46), {"size": 9.5, "color": MUTED})]
            if clean(it.get("change")) and clean(it.get("change")) != u"—":
                paras.append(("%s against the comparison" % clean(it["change"]), {"size": 9.5, "color": tone, "bold": True}))
            self.text(slide, cx + 0.08, cy + 0.06, cw - 0.16, ch - 0.1, paras)
        return y + ((min(len(items), 6) + cols - 1) // cols) * (ch + gap)


def _callout_items(section, group):
    items = [t for t in (group or {}).get("tiles") or [] if clean(t.get("now")) and clean(t.get("now")) != u"—"]
    if len(items) >= 3:
        return items[:6]
    out = list(items)
    have = set(clean(t.get("label")) for t in out)
    facts = model.facts_of(section)
    for r in model.trios(facts):
        if len(out) >= 6:
            break
        if r["label"] in have:
            continue
        have.add(r["label"])
        out.append({"label": r["label"], "now": clean(r["fact"].get("display")), "change": clean((r["change"] or {}).get("display")), "basis": model.basis_of(r["fact"])})
    for f in model.singles(facts):
        if len(out) >= 6:
            break
        if model.display_class(f) == "text" or clean(f.get("label")) in have:
            continue
        have.add(clean(f.get("label")))
        out.append({"label": clean(f.get("label")), "now": clean(f.get("display")), "basis": model.basis_of(f)})
    return out


def _findings_paras(findings, n=3, body=210):
    paras = []
    for f in (findings or [])[:n]:
        tag = model.KIND.get(f.get("kind"), "Learning")
        if model.num(f.get("of")):
            tag += u" · %d of %d analysts" % (int(f.get("agree") or 0), int(f["of"]))
        paras.append((u"%s  (%s)" % (cut(f.get("title"), 95), tag), {"size": 11.5, "bold": True, "space": 7}))
        text = cut(f.get("body"), body)
        if text:
            paras.append((text, {"size": 10.5, "color": "334155"}))
    return paras


def build(doc, out, charts):
    import datetime
    d = Deck(doc)
    ov = doc.get("overview") or {}
    period, cmp_ = doc.get("period") or {}, doc.get("compare")
    brand = clean(doc.get("brand")) or "Brand"
    gen = clean(doc.get("generated"))
    try:
        stamp = datetime.datetime.strptime(gen[:10], "%Y-%m-%d")
    except ValueError:
        stamp = datetime.datetime(2000, 1, 1)
    cp = d.prs.core_properties
    cp.title, cp.author = "Brand measurement report: %s" % brand, "Brand Measurement Manager"
    cp.created = cp.modified = cp.last_printed = stamp
    cp.last_modified_by, cp.revision = "Brand Measurement Manager", 1

    # 1 title
    s = d.prs.slides.add_slide(d.blank)
    d.n += 1
    d.titles.append("Brand measurement report")
    band = d.box(s, 0, 0, 13.333, 7.5, TEAL)
    band.adjustments[0] = 0
    d.text(s, 0.9, 2.1, 11.5, 0.9, "Brand measurement report", size=40, bold=True, color="FFFFFF")
    d.text(s, 0.9, 3.05, 11.5, 0.7, brand, size=28, bold=True, color="CCFBF1")
    lines = ["Period: %s" % clean(doc.get("period_label") or "%s to %s" % (period.get("from"), period.get("to"))),
             "Compared with: %s" % (clean(doc.get("compare_label") or "%s to %s" % (cmp_.get("from"), cmp_.get("to"))) if cmp_ else "no comparison period"),
             "Generated: %s" % clean(doc.get("generated_label") or gen)]
    if doc.get("is_demo"):
        lines.append("Demo brand: the figures are synthetic.")
    d.text(s, 0.9, 4.1, 11.5, 1.6, [(l, {"size": 15, "color": "FFFFFF"}) for l in lines])

    # 2 headline
    s = d.slide("The headline", "Executive summary")
    d.text(s, 0.55, 1.35, 12.2, 1.7, cut(ov.get("headline") or "Nothing was measured for this period, so no headline could be written.", 330), size=22, bold=True, color=TEAL)
    body = [(cut(t, 330), {"size": 13, "space": 6}) for kind, t in model.md_blocks(ov.get("summary_md") or "")[:5] if kind != "h"]
    if not body:
        body = [(cut(x.get("headline"), 230), {"size": 13, "space": 6}) for x in (doc.get("sections") or []) if clean(x.get("headline"))][:5]
    d.text(s, 0.55, 3.1, 12.2, 3.3, body or [""])
    d.text(s, 0.55, 6.6, 12.2, 0.35, model.source_line(ov, "read of the whole picture"), size=10, italic=True, color=MUTED)

    # 3 scorecard
    s = d.slide("The scorecard at a glance", "Executive summary")
    groups = {g.get("key"): g for g in doc.get("scorecard") or []}
    card = [g for g in doc.get("scorecard") or []]
    y = 1.4
    if not card:
        d.text(s, 0.55, y, 12.2, 0.5, "No scorecard could be measured for this period.", size=14, color=MUTED)
    for g in card[:7]:
        d.box(s, 0.55, y, 12.2, 0.7)
        d.text(s, 0.65, y + 0.06, 2.3, 0.6, [(clean(g.get("title")), {"size": 12, "bold": True}), ("Part %s" % g.get("part"), {"size": 9, "color": MUTED})])
        tiles = [t for t in g.get("tiles") or [] if clean(t.get("now")) and clean(t.get("now")) != u"—"][:4]
        if not tiles:
            d.text(s, 3.0, y + 0.16, 9.6, 0.4, cut("Not measured: %s" % clean(g.get("error") or g.get("note") or "no figures for this period"), 140), size=10.5, color=AMBER)
        for i, t in enumerate(tiles):
            fig = clean(t.get("now")) + (" *" if t.get("basis") in ("estimated", "assumed") else "")
            if clean(t.get("change")) and clean(t.get("change")) != u"—":
                fig += "  (%s)" % clean(t["change"])
            d.text(s, 3.0 + i * 2.42, y + 0.05, 2.36, 0.62, [(fig, {"size": 12.5, "bold": True}), (cut(t.get("label"), 42), {"size": 8.5, "color": MUTED})])
        y += 0.78
    d.text(s, 0.55, 6.72, 12.2, 0.3, "Change is against the comparison period.  * estimated or assumed figure.", size=9, italic=True, color=MUTED)

    # one slide per section, and a second for sections with a second chart while the deck has room
    sections = doc.get("sections") or []
    part_name = {no: title for no, title, _b in model.PARTS}
    fixed_after = 3
    extra_room = MAX_SLIDES - (3 + len(sections) + fixed_after)
    for sec in sections:
        cs = charts.get(sec.get("key")) or []
        tag = part_name.get(int(sec.get("part") or 1), "")
        s = d.slide(sec.get("title"), tag)
        facts = model.facts_of(sec)
        if sec.get("error") and not facts:
            d.text(s, 0.55, 1.5, 12.2, 1.2, cut("This module could not be measured for the period: %s" % clean(sec["error"]), 400), size=16, color=AMBER)
            continue
        d.text(s, 0.55, 1.13, 12.2, 0.55, cut(sec.get("headline") or "No figure could be measured for this section in the period.", 230), size=12.5, italic=True, color="334155")
        items = _callout_items(sec, groups.get(sec.get("group") or sec.get("key")))
        bottom = d.callouts(s, items, 0.55, 1.8, 6.0) if items else 1.8
        fp = _findings_paras(sec.get("findings"), 3, 200) if bottom < 3.5 else _findings_paras(sec.get("findings"), 2, 170)
        if fp:
            d.text(s, 0.55, bottom, 6.0, 6.55 - bottom, fp)
        if cs and d.picture(s, cs[0]["path"], 6.85, 1.8, 6.0, 4.55):
            d.text(s, 6.85, 6.42, 6.0, 0.3, cut("Chart: %s" % clean(cs[0]["title"]), 110), size=9, italic=True, color=MUTED)
        else:
            rows = [f for f in model.singles(facts) if model.display_class(f) != "text"][:9]
            if rows:
                d.box(s, 6.85, 1.8, 6.0, 4.6)
                d.text(s, 7.0, 1.9, 5.7, 4.4, [(u"%s:  **%s**" % (cut(f.get("label"), 70), model.marked(f)), {"size": 10.5, "space": 5}) for f in rows])
        d.text(s, 0.55, 6.72, 12.2, 0.3, model.source_line(sec), size=9, italic=True, color=MUTED)
        if len(cs) > 1 and extra_room > 0:
            extra_room -= 1
            s2 = d.slide(u"%s, in detail" % clean(sec.get("title")), tag)
            d.picture(s2, cs[1]["path"], 0.55, 1.35, 8.1, 5.3)
            d.text(s2, 0.55, 6.72, 8.1, 0.3, cut("Chart: %s" % clean(cs[1]["title"]), 130), size=9, italic=True, color=MUTED)
            more = (sec.get("findings") or [])[3:6] or (sec.get("findings") or [])[:3]
            acts = [(u"**%s**  %s" % (cut(f.get("title"), 90), cut(f.get("action"), 170)), {"size": 10.5, "space": 8}) for f in more if clean(f.get("action"))]
            if acts:
                d.text(s2, 8.9, 1.35, 3.95, 5.3, [("Recommended actions", {"size": 12, "bold": True, "color": TEAL})] + acts)

    # decisions
    s = d.slide("Decisions for the team", "What to do")
    if ov.get("source") == "council" and ov.get("decisions"):
        d.text(s, 0.55, 1.4, 7.6, 5.2, [(u"%d.  %s" % (i, cut(x, 230)), {"size": 13, "space": 8}) for i, x in enumerate(ov["decisions"][:7], 1)])
        if ov.get("watchouts"):
            d.box(s, 8.45, 1.4, 4.4, 5.1)
            d.text(s, 8.6, 1.5, 4.1, 4.9, [("Read with care", {"size": 12, "bold": True, "color": AMBER})] + [(u"• " + cut(x, 190), {"size": 10.5, "space": 6}) for x in ov["watchouts"][:5]])
        d.text(s, 0.55, 6.72, 12.2, 0.3, model.source_line(ov, "read of the whole picture"), size=9, italic=True, color=MUTED)
    else:
        acts, seen = [], set()
        for horizon in ("now", "next", "later"):
            for sec in sections:
                for f in sec.get("findings") or []:
                    a = clean(f.get("action"))
                    if a and a not in seen and (f.get("horizon") or "next") == horizon and len(acts) < 8:
                        seen.add(a)
                        acts.append((u"**%s · %s:**  %s" % (model.HORIZON[horizon], clean(sec.get("title")), cut(a, 210)), {"size": 12, "space": 7}))
        d.text(s, 0.55, 1.4, 12.2, 5.2, acts or [("No finding of this period carries a recommended action.", {"size": 14, "color": MUTED})])
        d.text(s, 0.55, 6.72, 12.2, 0.3, "The recommended actions of the findings, most urgent first. No council decision list exists for this period.", size=9, italic=True, color=MUTED)

    # gaps
    s = d.slide("What could not be measured", "Read with care")
    gaps = model.all_gaps(doc)
    if gaps:
        d.text(s, 0.55, 1.4, 12.2, 5.2, [(u"• **%s:**  %s" % (w, cut(g, 220)), {"size": 11, "space": 5}) for w, g in gaps[:9]])
        if len(gaps) > 9:
            d.text(s, 0.55, 6.72, 12.2, 0.3, "%d further gaps are listed in the document and the workbook." % (len(gaps) - 9), size=9, italic=True, color=MUTED)
    else:
        d.text(s, 0.55, 1.4, 12.2, 1.0, "No gap was reported for this period.", size=14, color=MUTED)

    # method
    s = d.slide("How this was measured", "Method")
    d.text(s, 0.55, 1.4, 12.2, 5.3, [(u"• " + cut(n, 300), {"size": 12, "space": 7}) for n in model.method_notes(doc)[:8]])
    d.prs.save(out)
    return {"path": out, "slides": d.n, "titles": d.titles}
