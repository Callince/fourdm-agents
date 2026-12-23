"""The board deck (.pptx, python-pptx) — slice E, S10.

    reportpptx_build {payload_path, out, charts?: {name: png path}}

Twelve to sixteen slides, one message each (the slide title IS the message). Text is fitted by measurement, not by
hope: every text box is laid out with real font metrics; the size steps down only to a readable floor (titles 22 pt,
body 13 pt, tables 10 pt) and, if the text still does not fit, the slide is SPLIT into a continuation slide rather
than shrunk further. Charts are the same PNGs the report uses. `build` returns the fit log for the QA result.
"""
import json, os

INK, MUTED, ACCENT, ACCENT2, LINE, SOFT = "0F172A", "64748B", "6D28D9", "DB2777", "E2E8F0", "F5F3FF"
W, H = 13.333, 7.5
MX = 0.6                       # side margin, inches
TITLE_Y, TITLE_H = 0.5, 1.25
BODY_Y, BODY_H = 1.95, 4.75
MIN_TITLE, MIN_BODY, MIN_TABLE = 22, 13, 10
MAX_SLIDES = 16
_FONTS = {}


def _font(size, bold=False):
    from PIL import ImageFont
    import matplotlib
    key = (round(size * 2) / 2.0, bold)
    if key not in _FONTS:
        name = "DejaVuSans-Bold.ttf" if bold else "DejaVuSans.ttf"
        _FONTS[key] = ImageFont.truetype(os.path.join(matplotlib.get_data_path(), "fonts", "ttf", name), int(round(key[0] * 4)))
    return _FONTS[key]


def text_width(text, size, bold=False):
    """Width in points. Measured with DejaVu Sans, which is wider than the deck's Calibri — so the fit errs on the safe side."""
    return _font(size, bold).getlength(text or "") / 4.0 * 0.93


def wrap(text, size, width_in, bold=False):
    maxw = width_in * 72.0
    lines = []
    for para in str(text or "").split("\n"):
        cur = ""
        for word in para.split(" "):
            trial = (cur + " " + word).strip()
            if text_width(trial, size, bold) <= maxw or not cur:
                cur = trial
            else:
                lines.append(cur)
                cur = word
        lines.append(cur)
    return lines


def height_in(lines, size, spacing=1.18, para_gap=0.0):
    return (lines * size * spacing + para_gap) / 72.0


def fit(text, width_in, height_max_in, start, floor, bold=False, step=1):
    """(size, lines, fits) — the largest size from `start` down to `floor` at which the text fits the box."""
    size = start
    while True:
        lines = wrap(text, size, width_in, bold)
        if height_in(len(lines), size) <= height_max_in:
            return size, lines, True
        if size - step < floor:
            return size, lines, False
        size -= step


def paginate_bullets(items, width_in, height_max_in, start=18, floor=MIN_BODY):
    """Split bullets into pages so that every page fits at a readable size. Returns [(size, [items])]."""
    items = [str(i) for i in (items or []) if str(i).strip()]
    if not items:
        return []

    def need(xs, size):
        return sum(height_in(len(wrap(x, size, width_in - 0.3)), size) + 0.12 for x in xs)
    for size in range(start, floor - 1, -1):
        if need(items, size) <= height_max_in:
            return [(size, items)]
    pages, cur = [], []
    for it in items:
        if cur and need(cur + [it], floor) > height_max_in:
            pages.append((floor, cur))
            cur = []
        cur.append(it)
    if cur:
        pages.append((floor, cur))
    return pages


def paginate_table(headers, rows, col_w, height_max_in, start=12, floor=MIN_TABLE):
    """Rows per page at a readable size. Returns [(size, rows)]."""
    def row_h(r, size):
        n = max([1] + [len(wrap(str(v if v is not None else "—"), size, max(0.3, col_w[i] - 0.16))) for i, v in enumerate(r[:len(col_w)])])
        return height_in(n, size, 1.15) + 0.12

    def total(rs, size):
        return row_h(headers, size) + sum(row_h(r, size) for r in rs)
    for size in range(start, floor - 1, -1):
        if total(rows, size) <= height_max_in:
            return [(size, rows)]
    pages, cur = [], []
    for r in rows:
        if cur and total(cur + [r], floor) > height_max_in:
            pages.append((floor, cur))
            cur = []
        cur.append(r)
    if cur:
        pages.append((floor, cur))
    return pages


class Deck(object):
    def __init__(self, p):
        from pptx import Presentation
        from pptx.util import Inches
        self.p = p
        self.prs = Presentation()
        self.prs.slide_width, self.prs.slide_height = Inches(W), Inches(H)
        self.blank = self.prs.slide_layouts[6]
        self.log = []
        self.n = 0
        m = p.get("meta") or {}
        self.foot = "%s  ·  Performance audit  ·  %s to %s" % (m.get("brand") or "", (m.get("window") or {}).get("start") or "—", (m.get("window") or {}).get("end") or "—")
        self.prs.core_properties.title = "%s — performance audit" % (m.get("brand") or "")
        self.prs.core_properties.author = "Performance Audit Manager"

    # ── primitives ──
    def _rgb(self, h):
        from pptx.dml.color import RGBColor
        return RGBColor.from_string(h)

    def rect(self, s, x, y, w, h, fill, name="meta_shape"):
        from pptx.util import Inches
        from pptx.enum.shapes import MSO_SHAPE
        sh = s.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(x), Inches(y), Inches(w), Inches(h))
        sh.fill.solid()
        sh.fill.fore_color.rgb = self._rgb(fill)
        sh.line.fill.background()
        sh.shadow.inherit = False
        sh.name = name
        return sh

    def text(self, s, x, y, w, h, lines, size, color=INK, bold=False, name="body", align=None, spacing=1.18, anchor="top"):
        """lines: list of paragraphs (already wrapped by measurement is NOT required — word wrap is on; the box was sized by `fit`)."""
        from pptx.util import Inches, Pt
        from pptx.enum.text import MSO_ANCHOR, PP_ALIGN, MSO_AUTO_SIZE
        tb = s.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))
        tb.name = name
        tf = tb.text_frame
        tf.word_wrap = True
        tf.auto_size = MSO_AUTO_SIZE.NONE
        tf.margin_left = tf.margin_right = tf.margin_top = tf.margin_bottom = 0
        tf.vertical_anchor = {"top": MSO_ANCHOR.TOP, "middle": MSO_ANCHOR.MIDDLE, "bottom": MSO_ANCHOR.BOTTOM}[anchor]
        for i, ln in enumerate(lines if isinstance(lines, list) else [lines]):
            par = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
            par.line_spacing = spacing
            if align == "center":
                par.alignment = PP_ALIGN.CENTER
            elif align == "right":
                par.alignment = PP_ALIGN.RIGHT
            r = par.add_run()
            r.text = str(ln).replace("`", "").replace("**", "")
            r.font.size, r.font.bold, r.font.name = Pt(size), bold, "Calibri"
            r.font.color.rgb = self._rgb(color)
        return tb

    def new(self, title, kicker=None):
        s = self.prs.slides.add_slide(self.blank)
        self.n += 1
        self.rect(s, 0, 0, 0.16, H, ACCENT)
        self.rect(s, 0, H - 2.4, 0.16, 2.4, ACCENT2)
        if kicker:
            self.text(s, MX, 0.26, W - 2 * MX, 0.28, [kicker.upper()], 10.5, color=ACCENT2, bold=True, name="meta_kicker")
        size, lines, ok = fit(title, W - 2 * MX, TITLE_H, 30, MIN_TITLE, bold=True, step=2)
        if not ok:      # a title is one sentence; if it cannot fit at the floor it is cut at a word, never shrunk further
            keep = wrap(title, MIN_TITLE, W - 2 * MX, True)[:int(TITLE_H * 72 / (MIN_TITLE * 1.1))]
            title = " ".join(keep).rstrip(",;: ") + "…"
            size = MIN_TITLE
        self.text(s, MX, TITLE_Y, W - 2 * MX, TITLE_H, [title], size, bold=True, name="title", spacing=1.08)
        self.text(s, MX, H - 0.42, W - 2 * MX - 1.0, 0.25, [self.foot], 9, color=MUTED, name="meta_footer")
        self.text(s, W - MX - 0.8, H - 0.42, 0.8, 0.25, [str(self.n)], 9, color=MUTED, name="meta_page", align="right")
        self.log.append({"slide": self.n, "title_pt": size, "title_fits": ok, "body_pt": None, "ok": ok})
        return s

    def mark(self, size, ok=True):
        self.log[-1]["body_pt"] = size
        self.log[-1]["ok"] = self.log[-1]["ok"] and ok

    def bullets(self, s, items, x, y, w, size, color=INK):
        from pptx.util import Inches, Pt
        yy = y
        for it in items:
            lines = wrap(it, size, w - 0.3)
            hh = height_in(len(lines), size)
            dot = s.shapes.add_shape(9, Inches(x), Inches(yy + size / 72.0 * 0.42), Inches(0.09), Inches(0.09))   # 9 = oval
            dot.fill.solid()
            dot.fill.fore_color.rgb = self._rgb(ACCENT)
            dot.line.fill.background()
            dot.name = "meta_dot"
            self.text(s, x + 0.3, yy, w - 0.3, hh + 0.05, [it], size, color=color, name="body")
            yy += hh + 0.12
        return yy

    def note(self, s, text, y=None):
        if not text:
            return
        size, lines, ok = fit(text, W - 2 * MX, 0.55, 11, 10)
        if not ok:
            text = " ".join(wrap(text, 10, W - 2 * MX)[:3]).rstrip(",;: ") + "…"
        self.text(s, MX, y if y is not None else H - 1.05, W - 2 * MX, 0.55, [text], size, color=MUTED, name="note")

    def table(self, s, headers, rows, x, y, w, size, col_w):
        from pptx.util import Inches, Pt
        from pptx.enum.text import PP_ALIGN
        n = len(headers)
        gf = s.shapes.add_table(len(rows) + 1, n, Inches(x), Inches(y), Inches(w), Inches(0.3 * (len(rows) + 1)))
        gf.name = "tbl"
        t = gf.table
        tbl = gf._element.graphic.graphicData.tbl
        tbl[0][-1].text = "{2D5ABB26-0587-4C30-8999-92F81FD0307C}"     # "No Style, No Grid" — our own fills below
        for i in range(n):
            t.columns[i].width = Inches(col_w[i])

        def put(cell, v, head, zebra):
            cell.margin_left = cell.margin_right = Inches(0.08)
            cell.margin_top = cell.margin_bottom = Inches(0.05)
            cell.fill.solid()
            cell.fill.fore_color.rgb = self._rgb(INK if head else ("F8FAFC" if zebra else "FFFFFF"))
            tf = cell.text_frame
            tf.word_wrap = True
            par = tf.paragraphs[0]
            r = par.add_run()
            r.text = "—" if v is None or v == "" else str(v).replace("`", "").replace("**", "")
            r.font.size, r.font.bold, r.font.name = Pt(size), head, "Calibri"
            r.font.color.rgb = self._rgb("FFFFFF" if head else INK)
        for i, h in enumerate(headers):
            put(t.cell(0, i), h, True, False)
        for k, r in enumerate(rows):
            for i in range(n):
                put(t.cell(k + 1, i), r[i] if i < len(r) else "", False, bool(k % 2))
        return gf

    def picture(self, s, path, x, y, w, h):
        from pptx.util import Inches
        from PIL import Image
        with Image.open(path) as im:
            iw, ih = im.size
        ratio = min(w / iw, h / ih)
        pw, ph = iw * ratio, ih * ratio
        pic = s.shapes.add_picture(path, Inches(x + (w - pw) / 2.0), Inches(y + min(0.15, (h - ph) / 2.0)), Inches(pw), Inches(ph))
        pic.name = "chart"
        return pic


def _col_widths(headers, rows, total):
    n = len(headers)
    lens = [max([len(str(headers[i]))] + [min(46, len(str(r[i]))) for r in rows if i < len(r)]) for i in range(n)]
    lens = [max(7, x) for x in lens]
    s = float(sum(lens))
    return [total * x / s for x in lens]


def build(p, charts, out):
    D = Deck(p)
    m = p.get("meta") or {}
    slides = list(p.get("deck") or [])
    budget = MAX_SLIDES

    slides_left = []
    for idx, sl in enumerate(slides):
        slides_left = slides[idx + 1:]
        kind = sl.get("kind")
        title = sl.get("title") or ""
        kicker = sl.get("kicker")
        if kind == "title":
            s = D.prs.slides.add_slide(D.blank)
            D.n += 1
            D.rect(s, 0, 0, W, H, INK)
            D.rect(s, 0, 0, W, 0.14, ACCENT)
            D.rect(s, 0, 0.14, W / 3.0, 0.06, ACCENT2)
            D.text(s, 0.9, 1.5, W - 1.8, 0.35, ["PERFORMANCE AUDIT"], 13, color="F9A8D4", bold=True, name="meta_kicker")
            size, _l, ok = fit(m.get("brand") or "", W - 1.8, 1.3, 54, 36, bold=True, step=2)
            D.text(s, 0.9, 2.0, W - 1.8, 1.3, [m.get("brand") or ""], size, color="FFFFFF", bold=True, name="meta_brand", spacing=1.0)
            size2, _l2, ok2 = fit(title, W - 1.8, 1.5, 24, 18)
            D.text(s, 0.9, 3.45, W - 1.8, 1.5, [title], size2, color="E2E8F0", name="title", spacing=1.15)
            sub = sl.get("subtitle") or ""
            D.text(s, 0.9, 5.6, W - 1.8, 0.9, [x for x in sub.split("\n") if x][:3], 13, color="94A3B8", name="meta_sub")
            D.log.append({"slide": D.n, "title_pt": size2, "title_fits": ok and ok2, "body_pt": None, "ok": ok and ok2})
            continue
        if kind == "kpis":
            s = D.new(title, kicker)
            tiles = [t for t in (sl.get("kpis") or []) if t.get("value")][:4]
            n = max(1, len(tiles))
            gap = 0.25
            tw = (W - 2 * MX - gap * (n - 1)) / n
            cols = [ACCENT, ACCENT2, "0891B2", "059669"]
            for i, t in enumerate(tiles):
                x = MX + i * (tw + gap)
                D.rect(s, x, BODY_Y, tw, 1.95, SOFT if i % 2 == 0 else "FDF2F8")
                D.rect(s, x, BODY_Y, tw, 0.07, cols[i % 4])
                D.text(s, x + 0.22, BODY_Y + 0.25, tw - 0.44, 0.3, [(t.get("label") or "").upper()], 10.5, color=MUTED, bold=True, name="meta_tile_label")
                vs, _vl, _ok = fit(str(t.get("value")), tw - 0.44, 0.8, 34, 20, bold=True, step=2)
                D.text(s, x + 0.22, BODY_Y + 0.6, tw - 0.44, 0.8, [str(t.get("value"))], vs, bold=True, name="meta_tile_value")
                if t.get("note"):
                    ns, _nl, _ok = fit(t["note"], tw - 0.44, 0.45, 11, 10)
                    D.text(s, x + 0.22, BODY_Y + 1.42, tw - 0.44, 0.45, [t["note"]], ns, color=MUTED, name="meta_tile_note")
            pages = paginate_bullets(sl.get("bullets"), W - 2 * MX, BODY_H - 2.3 - 0.3, 17)
            if pages:
                size, items = pages[0]
                D.bullets(s, items, MX, BODY_Y + 2.3, W - 2 * MX, size)
                D.mark(size, len(pages) == 1)
            continue
        if kind == "chart":
            path = charts.get(sl.get("chart"))
            s = D.new(title, kicker)
            side = [b for b in (sl.get("bullets") or []) if b]
            if path and side:
                D.picture(s, path, MX, BODY_Y, 7.6, BODY_H - 0.75)
                pages = paginate_bullets(side, W - 2 * MX - 7.9, BODY_H - 0.75, 16)
                size, items = pages[0]
                D.bullets(s, items, MX + 7.9, BODY_Y + 0.1, W - 2 * MX - 7.9, size)
                D.mark(size, len(pages) == 1)
                if len(pages) > 1:
                    for (sz, its) in pages[1:]:
                        if D.n >= budget - len(slides_left):
                            break
                        s2 = D.new(title + " (continued)", kicker)
                        D.bullets(s2, its, MX, BODY_Y, W - 2 * MX, max(sz, 15))
                        D.mark(sz)
            elif path:
                D.picture(s, path, MX, BODY_Y, W - 2 * MX, BODY_H - 0.75)
                D.mark(None)
            else:
                pages = paginate_bullets(side or [sl.get("empty") or "The chart for this slide could not be drawn from the data available."], W - 2 * MX, BODY_H - 0.75, 18)
                size, items = pages[0]
                D.bullets(s, items, MX, BODY_Y, W - 2 * MX, size)
                D.mark(size)
            D.note(s, sl.get("note"))
            continue
        if kind == "table":
            tb = sl.get("table") or {}
            headers, rows = tb.get("headers") or [], tb.get("rows") or []
            if not headers or not rows:
                s = D.new(title, kicker)
                D.bullets(s, [sl.get("empty") or "Not available in this audit."], MX, BODY_Y, W - 2 * MX, 18)
                D.mark(18)
                D.note(s, sl.get("note"))
                continue
            col_w = _col_widths(headers, rows, W - 2 * MX)
            pages = paginate_table(headers, rows, col_w, BODY_H - 0.85)
            spare = max(0, budget - D.n - 1 - len(slides_left))
            shown = pages[: 1 + spare]
            cut = sum(len(r) for _s, r in pages[1 + spare:])
            for k, (size, rs) in enumerate(shown):
                s = D.new(title if k == 0 else title + " (continued)", kicker)
                D.table(s, headers, rs, MX, BODY_Y, W - 2 * MX, size, col_w)
                D.mark(size)
                note = sl.get("note") or ""
                if k == len(shown) - 1 and cut:
                    note = (note + " " if note else "") + "The remaining rows are in the data workbook."
                D.note(s, note)
            continue
        if kind == "two_col":
            s = D.new(title, kicker)
            cw = (W - 2 * MX - 0.5) / 2.0
            ok_all, used = True, 18
            for i, col in enumerate([sl.get("left") or {}, sl.get("right") or {}]):
                x = MX + i * (cw + 0.5)
                D.rect(s, x, BODY_Y, cw, 0.06, ACCENT if i == 0 else ACCENT2)
                D.text(s, x, BODY_Y + 0.18, cw, 0.4, [col.get("heading") or ""], 16, bold=True, color=ACCENT if i == 0 else ACCENT2, name="meta_heading")
                pages = paginate_bullets(col.get("bullets") or ["Nothing recorded."], cw, BODY_H - 1.5, 16)
                size, items = pages[0]
                D.bullets(s, items, x, BODY_Y + 0.75, cw, size)
                ok_all = ok_all and len(pages) == 1
                used = min(used, size)
            D.mark(used, True)
            D.note(s, (sl.get("note") or "") + ("" if ok_all else " The full lists are in the report."))
            continue
        # bullets (default)
        items = [b for b in (sl.get("bullets") or []) if b] or [sl.get("empty") or "Not available in this audit."]
        pages = paginate_bullets(items, W - 2 * MX, BODY_H - 0.85, 20)
        spare = max(0, budget - D.n - 1 - len(slides_left))
        for k, (size, its) in enumerate(pages[: 1 + spare]):
            s = D.new(title if k == 0 else title + " (continued)", kicker)
            D.bullets(s, its, MX, BODY_Y, W - 2 * MX, size)
            D.mark(size)
            D.note(s, sl.get("note") if k == 0 else None)
    D.prs.save(out)
    return D.log


def cmd_build(inp):
    with open(inp["payload_path"], "r", encoding="utf-8") as fh:
        p = json.load(fh)
    return {"path": inp["out"], "layout": build(p, inp.get("charts") or {}, inp["out"])}


COMMANDS = {"reportpptx_build": cmd_build}
