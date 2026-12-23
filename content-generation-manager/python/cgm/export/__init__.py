"""Exports: Word, Excel, HTML and zip files built from the outputs' markdown. One small markdown parser (blocks + inline runs)
feeds every renderer, so a heading, a list or a link means the same thing in the .docx, the .xlsx body column and the HTML.

  export_docx     outputs → a Word file (cover, then one output per page: label, title, metadata table, body, FAQs, alt texts)
  export_md_docx  markdown sections → a report document
  export_xlsx     outputs → a workbook (Content; + Calendar for kind "calendar"; + Metadata for kind "meta")
  export_html     markdown → a complete minimal HTML document
  export_zip      files (text or paths) → a zip
"""
import os
import re

from cgm.util import log

_CTRL = re.compile(u"[\x00-\x08\x0b\x0c\x0e-\x1f￾￿]")
_INLINE = re.compile(
    r"!\[(?P<ialt>[^\]\n]*)\]\((?P<iurl>[^)\s]+)[^)\n]*\)"
    r"|\[(?P<ltext>[^\]\n]+)\]\((?P<lurl>[^)\s]+)[^)\n]*\)"
    r"|`(?P<code>[^`\n]+)`"
    r"|\*\*\*(?=\S)(?P<bi>.+?)(?<=\S)\*\*\*"
    r"|\*\*(?=\S)(?P<b1>.+?)(?<=\S)\*\*(?!\*)"
    r"|(?<!\w)__(?=\S)(?P<b2>.+?)(?<=\S)__(?!\w)"
    r"|(?<![\w*])\*(?=[^\s*])(?P<i1>.+?)(?<=[^\s*])\*(?![\w*])"
    r"|(?<!\w)_(?=[^\s_])(?P<i2>.+?)(?<=[^\s_])_(?!\w)"
    r"|(?P<url>https?://[^\s<>)\]]+[^\s<>)\].,;:!?])")

META_LABELS = [("meta_title", "Meta title"), ("meta_description", "Meta description"), ("slug", "URL slug"), ("h1", "H1"), ("platform", "Platform"),
               ("format", "Format"), ("scheduled_date", "Scheduled date"), ("hook", "Hook"), ("cta", "Call to action"),
               ("visual_direction", "Visual direction"), ("hashtags", "Hashtags")]
_META_SKIP = set(["faqs", "alt_texts"])


def _clean(s):
    return _CTRL.sub("", "" if s is None else str(s))


# ── markdown parser ────────────────────────────────────────────────────────────
def parse_inline(text, bold=False, italic=False, url=None):
    """→ [{text, bold, italic, code, url}]"""
    runs, pos = [], 0
    text = text or ""

    def plain(s):
        s = re.sub(r"\\([\\`*_{}\[\]()#+\-.!|>~])", r"\1", s)
        if s:
            runs.append({"text": s, "bold": bold, "italic": italic, "code": False, "url": url})
    for m in _INLINE.finditer(text):
        plain(text[pos:m.start()])
        pos = m.end()
        g = m.groupdict()
        if g["iurl"] is not None:
            alt = g["ialt"].strip()
            runs.append({"text": "[Image: %s]" % alt if alt else "[Image]", "bold": bold, "italic": True, "code": False, "url": url})
        elif g["lurl"] is not None:
            runs.extend(parse_inline(g["ltext"], bold, italic, g["lurl"]))
        elif g["code"] is not None:
            runs.append({"text": g["code"], "bold": bold, "italic": italic, "code": True, "url": url})
        elif g["bi"] is not None:
            runs.extend(parse_inline(g["bi"], True, True, url))
        elif g["b1"] is not None or g["b2"] is not None:
            runs.extend(parse_inline(g["b1"] if g["b1"] is not None else g["b2"], True, italic, url))
        elif g["i1"] is not None or g["i2"] is not None:
            runs.extend(parse_inline(g["i1"] if g["i1"] is not None else g["i2"], bold, True, url))
        elif g["url"] is not None:
            runs.append({"text": g["url"], "bold": bold, "italic": italic, "code": False, "url": url or g["url"]})
    plain(text[pos:])
    return runs


def _cells(line):
    s = line.strip()
    if s.startswith("|"):
        s = s[1:]
    if s.endswith("|") and not s.endswith("\\|"):
        s = s[:-1]
    return [c.strip().replace("\\|", "|") for c in re.split(r"(?<!\\)\|", s)]


def parse_blocks(md):
    """→ [{t: h|p|li|table|code|quote|hr, …}]"""
    blocks, buf, quote = [], [], []
    lines = (md or "").replace("\r\n", "\n").replace("\r", "\n").split("\n")

    def flush():
        if buf:
            blocks.append({"t": "p", "runs": parse_inline(" ".join(buf))})
            del buf[:]
        if quote:
            blocks.append({"t": "quote", "runs": parse_inline(" ".join(quote))})
            del quote[:]
    i = 0
    while i < len(lines):
        raw = lines[i]
        s = raw.strip()
        if s.startswith("```") or s.startswith("~~~"):
            flush()
            fence, code = s[:3], []
            i += 1
            while i < len(lines) and not lines[i].strip().startswith(fence):
                code.append(lines[i])
                i += 1
            blocks.append({"t": "code", "text": "\n".join(code)})
            i += 1
            continue
        if not s:
            flush()
            i += 1
            continue
        m = re.match(r"^(#{1,6})\s+(.*?)\s*#*$", s)
        if m:
            flush()
            blocks.append({"t": "h", "level": len(m.group(1)), "runs": parse_inline(m.group(2))})
            i += 1
            continue
        if re.match(r"^(?:-{3,}|\*{3,}|_{3,})$", s):
            flush()
            blocks.append({"t": "hr"})
            i += 1
            continue
        if s.startswith("|") and i + 1 < len(lines) and re.match(r"^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$", lines[i + 1]) and "-" in lines[i + 1]:
            flush()
            rows = [_cells(s)]
            i += 2
            while i < len(lines) and lines[i].strip().startswith("|"):
                rows.append(_cells(lines[i]))
                i += 1
            width = max(len(r) for r in rows)
            blocks.append({"t": "table", "header": True, "rows": [[parse_inline(c) for c in r + [""] * (width - len(r))] for r in rows]})
            continue
        if s.startswith("|"):
            flush()
            rows = []
            while i < len(lines) and lines[i].strip().startswith("|"):
                rows.append(_cells(lines[i]))
                i += 1
            width = max(len(r) for r in rows)
            blocks.append({"t": "table", "header": False, "rows": [[parse_inline(c) for c in r + [""] * (width - len(r))] for r in rows]})
            continue
        m = re.match(r"^(\s*)(?:([-*+•])|(\d+)[.)])\s+(.*)$", raw)
        if m:
            flush()
            indent = len(m.group(1).replace("\t", "    "))
            item = re.sub(r"^\[[ xX]\]\s+", "", m.group(4))
            blocks.append({"t": "li", "ordered": m.group(3) is not None, "num": int(m.group(3)) if m.group(3) else None,
                           "depth": min(3, indent // 2), "runs": parse_inline(item)})
            i += 1
            continue
        if s.startswith(">"):
            if buf:
                flush()
            quote.append(re.sub(r"^(?:>\s?)+", "", s))
            i += 1
            continue
        if quote:
            flush()
        if blocks and blocks[-1]["t"] == "li" and raw[:1] in (" ", "\t") and not buf:
            blocks[-1]["runs"].extend(parse_inline(" " + s))      # a wrapped list item
            i += 1
            continue
        buf.append(s)
        i += 1
    flush()
    return blocks


def _text(runs):
    return "".join(r["text"] for r in runs)


def md_plain(md):
    """Markdown → plain text for a spreadsheet cell (headings as lines, bullets with a dot)."""
    out, n = [], 0
    for b in parse_blocks(md):
        if b["t"] == "li":
            n = (b["num"] if b["num"] is not None and b["ordered"] else 0)
            out.append("%s%s %s" % ("  " * b["depth"], ("%d." % n) if b["ordered"] else u"•", _text(b["runs"])))
        elif b["t"] in ("h", "p", "quote"):
            if out:
                out.append("")
            out.append(_text(b["runs"]))
        elif b["t"] == "table":
            if out:
                out.append("")
            out.extend(" | ".join(_text(c) for c in row) for row in b["rows"])
        elif b["t"] == "code":
            out.append(b["text"])
    return _clean("\n".join(out)).strip()


# ── docx ───────────────────────────────────────────────────────────────────────
class _Docx(object):
    def __init__(self):
        import docx
        from docx.shared import Inches, Pt
        self.docx = docx
        self.doc = docx.Document()
        for s in self.doc.sections:
            s.left_margin = s.right_margin = Inches(1)
            s.top_margin = s.bottom_margin = Inches(1)
        st = self.doc.styles["Normal"]
        st.font.name = "Calibri"
        st.font.size = Pt(11)
        st.paragraph_format.space_after = Pt(8)

    def runs(self, par, runs):
        from docx.shared import Pt
        for r in runs:
            text = _clean(r["text"])
            if not text:
                continue
            if r.get("url"):
                self.link(par, r["url"], text, r["bold"], r["italic"])
                continue
            run = par.add_run(text)
            run.bold = True if r["bold"] else None
            run.italic = True if r["italic"] else None
            if r.get("code"):
                run.font.name = "Consolas"
                run.font.size = Pt(10)
        return par

    def link(self, par, url, text, bold=False, italic=False):
        from docx.opc.constants import RELATIONSHIP_TYPE as RT
        from docx.oxml import OxmlElement
        from docx.oxml.ns import qn
        url = _clean(url)
        if not re.match(r"^(?:https?:|mailto:|tel:|#|/)", url):
            url = "https://" + url if re.match(r"^[\w-]+(\.[\w-]+)+", url) else url
        h = OxmlElement("w:hyperlink")
        if url.startswith("#"):
            h.set(qn("w:anchor"), url[1:])
        else:
            h.set(qn("r:id"), par.part.relate_to(url, RT.HYPERLINK, is_external=True))
        r = OxmlElement("w:r")
        pr = OxmlElement("w:rPr")
        c = OxmlElement("w:color")
        c.set(qn("w:val"), "0563C1")
        u = OxmlElement("w:u")
        u.set(qn("w:val"), "single")
        pr.append(c)
        pr.append(u)
        if bold:
            pr.append(OxmlElement("w:b"))
        if italic:
            pr.append(OxmlElement("w:i"))
        r.append(pr)
        t = OxmlElement("w:t")
        t.text = text
        t.set(qn("xml:space"), "preserve")
        r.append(t)
        h.append(r)
        par._p.append(h)

    def shade(self, cell, fill):
        from docx.oxml import OxmlElement
        from docx.oxml.ns import qn
        tcPr = cell._tc.get_or_add_tcPr()
        shd = OxmlElement("w:shd")
        shd.set(qn("w:val"), "clear")
        shd.set(qn("w:color"), "auto")
        shd.set(qn("w:fill"), fill)
        tcPr.append(shd)

    def table(self, rows, header=True, widths=None, label_col=False):
        """rows: [[runs | str, …], …]"""
        from docx.shared import Inches
        if not rows:
            return None
        cols = max(len(r) for r in rows)
        t = self.doc.add_table(rows=len(rows), cols=cols)
        t.style = "Table Grid"
        for i, row in enumerate(rows):
            for j in range(cols):
                cell = t.cell(i, j)
                val = row[j] if j < len(row) else ""
                runs = parse_inline(val) if isinstance(val, str) else val
                par = cell.paragraphs[0]
                par.paragraph_format.space_after = 0
                strong = (header and i == 0) or (label_col and j == 0)
                self.runs(par, [dict(r, bold=True) for r in runs] if strong else runs)
                if strong:
                    self.shade(cell, "E7EBF0")
                if widths and j < len(widths):
                    cell.width = Inches(widths[j])
        self.doc.add_paragraph()
        return t

    def body(self, md, base_level=2, skip_title=None):
        from docx.shared import Inches, Pt
        blocks = parse_blocks(md)
        if skip_title and blocks and blocks[0]["t"] == "h" and _text(blocks[0]["runs"]).strip().lower() == skip_title.strip().lower():
            blocks = blocks[1:]
        levels = [b["level"] for b in blocks if b["t"] == "h"]
        top = min(levels) if levels else 1
        counters = {}
        prev_li = False
        for b in blocks:
            t = b["t"]
            if t != "li":
                counters, prev_li = {}, False
            if t == "h":
                h = self.doc.add_heading(level=max(1, min(6, base_level + b["level"] - top)))
                self.runs(h, b["runs"])
            elif t == "p":
                self.runs(self.doc.add_paragraph(), b["runs"])
            elif t == "quote":
                par = self.doc.add_paragraph()
                par.paragraph_format.left_indent = Inches(0.4)
                self.runs(par, [dict(r, italic=True) for r in b["runs"]])
            elif t == "code":
                par = self.doc.add_paragraph()
                par.paragraph_format.left_indent = Inches(0.3)
                run = par.add_run(_clean(b["text"]))
                run.font.name = "Consolas"
                run.font.size = Pt(9.5)
            elif t == "hr":
                par = self.doc.add_paragraph()
                par.add_run(u"⁂").font.size = Pt(9)
                par.alignment = 1
            elif t == "table":
                self.table(b["rows"], header=b["header"])
            elif t == "li":
                d = b["depth"]
                if b["ordered"]:
                    # numbers are written out: Word's automatic numbering would run on from the previous list in the document
                    for k in [k for k in counters if k > d]:
                        del counters[k]
                    counters[d] = counters[d] + 1 if d in counters else (b["num"] if b["num"] is not None else 1)
                    par = self.doc.add_paragraph()
                    par.paragraph_format.left_indent = Inches(0.35 + 0.3 * d)
                    par.paragraph_format.first_line_indent = Inches(-0.3)
                    par.paragraph_format.space_after = Pt(3)
                    par.add_run("%d.\t" % counters[d])
                    par.paragraph_format.tab_stops.add_tab_stop(Inches(0.35 + 0.3 * d))
                    self.runs(par, b["runs"])
                else:
                    style = "List Bullet" if d == 0 else "List Bullet %d" % min(3, d + 1)
                    try:
                        par = self.doc.add_paragraph(style=style)
                    except KeyError:
                        par = self.doc.add_paragraph(style="List Bullet")
                    par.paragraph_format.space_after = Pt(3)
                    self.runs(par, b["runs"])
                prev_li = True

    def small(self, text, color=(0x5F, 0x6B, 0x7A), size=9.5, caps=False, bold=False):
        from docx.shared import Pt, RGBColor
        par = self.doc.add_paragraph()
        run = par.add_run(_clean(text).upper() if caps else _clean(text))
        run.font.size = Pt(size)
        run.font.color.rgb = RGBColor(*color)
        run.bold = bold
        par.paragraph_format.space_after = Pt(2)
        return par

    def cover(self, title, brand, subtitle, facts):
        import datetime
        from docx.shared import Pt
        if brand:
            self.small(brand, caps=True, bold=True, size=10.5)
        self.doc.add_paragraph(_clean(title or "Content"), style="Title")
        if subtitle:
            par = self.doc.add_paragraph()
            run = par.add_run(_clean(subtitle))
            run.font.size = Pt(14)
        self.small(" · ".join([datetime.date.today().strftime("%d %B %Y")] + [f for f in facts if f]), size=10)

    def save(self, path):
        d = os.path.dirname(os.path.abspath(path))
        if not os.path.isdir(d):
            os.makedirs(d)
        self.doc.save(path)
        return os.path.getsize(path)


def _need_path(inp, ext):
    path = inp.get("path")
    if not path or not isinstance(path, str):
        raise ValueError("`path` is required (where to write the %s file)" % ext)
    return path


def _meta_rows(meta):
    rows, used = [], set(_META_SKIP)
    for key, label in META_LABELS:
        used.add(key)
        v = meta.get(key)
        if v in (None, "", [], {}):
            continue
        if key == "hashtags" and isinstance(v, (list, tuple)):
            v = " ".join(("#" + str(h).lstrip("#")) for h in v if h)
        elif isinstance(v, (list, tuple)):
            v = ", ".join(str(x) for x in v)
        text = _clean(v)
        if key in ("meta_title", "meta_description"):
            text += "  (%d characters)" % len(_clean(v))
        rows.append([label, [{"text": text, "bold": False, "italic": False, "code": False, "url": None}]])
    for key in sorted(k for k in meta if k not in used):
        v = meta[key]
        if isinstance(v, (str, int, float)) and not isinstance(v, bool) and str(v).strip():
            rows.append([key.replace("_", " ").capitalize(), [{"text": _clean(v), "bold": False, "italic": False, "code": False, "url": None}]])
        elif isinstance(v, (list, tuple)) and v and all(isinstance(x, (str, int, float)) for x in v):
            rows.append([key.replace("_", " ").capitalize(), [{"text": _clean(", ".join(str(x) for x in v)), "bold": False, "italic": False, "code": False, "url": None}]])
    return rows


def _count_words(md):
    return len(re.findall(r"[A-Za-z0-9À-ɏ][A-Za-z0-9À-ɏ'’-]*", md_plain(md)))


def export_docx(inp):
    inp = inp or {}
    path = _need_path(inp, "Word")
    outputs = inp.get("outputs")
    if not isinstance(outputs, list) or not outputs:
        raise ValueError("`outputs` must be a non-empty list")
    include_meta = inp.get("include_meta", True) is not False
    include_scores = bool(inp.get("include_scores", False))
    d = _Docx()
    total_words = sum(int(o.get("words") or _count_words(o.get("text_md") or "")) for o in outputs)
    d.cover(inp.get("title"), inp.get("brand"), inp.get("subtitle"),
            ["%d output%s" % (len(outputs), "" if len(outputs) == 1 else "s"), "%d words" % total_words])
    for o in outputs:
        d.doc.add_page_break()
        meta = o.get("meta") or {}
        label = o.get("label") or ("Output %s" % o.get("idx") if o.get("idx") is not None else "")
        words = int(o.get("words") or _count_words(o.get("text_md") or ""))
        d.small(" · ".join([x for x in [str(label), "%d words" % words] if x]), caps=True, bold=True)
        title = _clean(o.get("title") or label or "Untitled")
        d.doc.add_heading(title, level=1)
        if include_meta:
            rows = _meta_rows(meta)
            if rows:
                d.table(rows, header=False, widths=[1.7, 4.8], label_col=True)
        scores = o.get("scores") or {}
        if include_scores and scores:
            rows = [["Score", "Value"]]
            if scores.get("overall") is not None:
                rows.append(["Overall", str(scores.get("overall"))])
            for k, v in (scores.get("parts") or {}).items():
                rows.append([str(k).replace("_", " ").capitalize(), "not applicable" if v is None else str(v)])
            if len(rows) > 1:
                d.table(rows, header=True, widths=[2.2, 1.4])
        d.body(o.get("text_md") or "", base_level=2, skip_title=title)
        faqs = [f for f in (meta.get("faqs") or []) if isinstance(f, dict) and (f.get("q") or f.get("a"))]
        if faqs:
            d.doc.add_heading("FAQs", level=2)
            for f in faqs:
                q = d.doc.add_paragraph()
                d.runs(q, [dict(r, bold=True) for r in parse_inline(str(f.get("q") or ""))])
                q.paragraph_format.space_after = 0
                d.body(str(f.get("a") or ""), base_level=3)
        alts = [a for a in (meta.get("alt_texts") or []) if isinstance(a, dict) and (a.get("image") or a.get("alt"))]
        if alts:
            d.doc.add_heading("Image alt texts", level=2)
            d.table([["Image", "Alt text"]] + [[_clean(a.get("image")), _clean(a.get("alt"))] for a in alts], header=True, widths=[2.2, 4.3])
    size = d.save(path)
    log("export: Word file, %d outputs, %d bytes" % (len(outputs), size))
    return {"path": path, "bytes": size, "outputs": len(outputs)}


def export_md_docx(inp):
    inp = inp or {}
    path = _need_path(inp, "Word")
    sections = inp.get("sections")
    if not isinstance(sections, list) or not sections:
        raise ValueError("`sections` must be a non-empty list of {heading, markdown}")
    d = _Docx()
    d.cover(inp.get("title"), inp.get("brand"), inp.get("subtitle"), ["%d section%s" % (len(sections), "" if len(sections) == 1 else "s")])
    for s in sections:
        heading = _clean(s.get("heading") or "")
        if heading:
            d.doc.add_heading(heading, level=1)
        d.body(s.get("markdown") or "", base_level=2, skip_title=heading or None)
    size = d.save(path)
    return {"path": path, "bytes": size, "sections": len(sections)}


# ── xlsx ───────────────────────────────────────────────────────────────────────
def _sheet(wb, title, headers, widths, rows, first=False):
    from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
    from openpyxl.utils import get_column_letter
    ws = wb.active if first else wb.create_sheet()
    ws.title = title
    ws.append(headers)
    thin = Side(style="thin", color="D0D5DD")
    for j in range(1, len(headers) + 1):
        c = ws.cell(row=1, column=j)
        c.font = Font(bold=True, color="FFFFFF")
        c.fill = PatternFill("solid", fgColor="1F2937")
        c.alignment = Alignment(horizontal="left", vertical="center", wrap_text=True)
        c.border = Border(bottom=thin)
        ws.column_dimensions[get_column_letter(j)].width = widths[j - 1]
    ws.row_dimensions[1].height = 24
    for i, row in enumerate(rows, start=2):
        for j, v in enumerate(row, start=1):
            if isinstance(v, str):
                v = _clean(v)[:32000]
            c = ws.cell(row=i, column=j, value=v)
            if isinstance(v, str) and v[:1] in ("=", "+", "-", "@"):
                c.data_type = "s"          # text, never a formula
            c.alignment = Alignment(vertical="top", wrap_text=True)
    ws.freeze_panes = "A2"
    if rows:
        ws.auto_filter.ref = "A1:%s%d" % (get_column_letter(len(headers)), len(rows) + 1)
    return ws


def _tags(v):
    if isinstance(v, (list, tuple)):
        return " ".join("#" + str(h).lstrip("#") for h in v if h)
    return _clean(v) if v else ""


def export_xlsx(inp):
    import openpyxl
    inp = inp or {}
    path = _need_path(inp, "Excel")
    outputs = inp.get("outputs")
    if not isinstance(outputs, list):
        raise ValueError("`outputs` must be a list")
    kind = str(inp.get("kind") or "").lower()
    wb = openpyxl.Workbook()
    rows = []
    for n, o in enumerate(outputs, start=1):
        meta = o.get("meta") or {}
        scores = o.get("scores") or {}
        body = md_plain(o.get("text_md") or "")
        rows.append([o.get("idx") if o.get("idx") is not None else n, o.get("label") or "", o.get("title") or "",
                     int(o.get("words") or _count_words(o.get("text_md") or "")), meta.get("platform") or "", meta.get("format") or "",
                     meta.get("scheduled_date") or "", meta.get("hook") or "", body, _tags(meta.get("hashtags")), meta.get("cta") or "",
                     meta.get("meta_title") or "", meta.get("meta_description") or "", meta.get("slug") or "",
                     scores.get("overall"), (scores.get("parts") or {}).get("human")])
    _sheet(wb, "Content", ["#", "Label", "Title", "Words", "Platform", "Format", "Scheduled date", "Hook", "Body", "Hashtags", "CTA", "Meta title",
                           "Meta description", "Slug", "Overall score", "Human score"],
           [6, 22, 36, 9, 14, 14, 16, 36, 90, 30, 28, 36, 48, 26, 14, 14], rows, first=True)
    sheets = ["Content"]
    if kind == "calendar":
        dated = sorted(outputs, key=lambda o: (not (o.get("meta") or {}).get("scheduled_date"), str((o.get("meta") or {}).get("scheduled_date") or "")))
        cal = []
        for o in dated:
            meta = o.get("meta") or {}
            cal.append([meta.get("scheduled_date") or "not scheduled", meta.get("platform") or "", meta.get("format") or "", o.get("label") or "", o.get("title") or "",
                        meta.get("hook") or "", md_plain(o.get("text_md") or ""), _tags(meta.get("hashtags")), meta.get("cta") or "", meta.get("visual_direction") or ""])
        _sheet(wb, "Calendar", ["Date", "Platform", "Format", "Label", "Title", "Hook", "Body", "Hashtags", "CTA", "Visual direction"],
               [16, 14, 14, 22, 34, 36, 80, 30, 28, 40], cal)
        sheets.append("Calendar")
    if kind == "meta":
        mrows = []
        for o in outputs:
            meta = o.get("meta") or {}
            mt, mdsc = _clean(meta.get("meta_title") or ""), _clean(meta.get("meta_description") or "")
            alts = "\n".join("%s: %s" % (a.get("image") or "image", a.get("alt") or "") for a in (meta.get("alt_texts") or []) if isinstance(a, dict))
            mrows.append([o.get("label") or o.get("title") or "", mt, len(mt) if mt else None, mdsc, len(mdsc) if mdsc else None, meta.get("h1") or "", meta.get("slug") or "", alts])
        _sheet(wb, "Metadata", ["Page", "Meta title", "Title length", "Meta description", "Description length", "H1", "Slug", "Alt texts"],
               [30, 44, 12, 60, 16, 40, 28, 60], mrows)
        sheets.append("Metadata")
    d = os.path.dirname(os.path.abspath(path))
    if not os.path.isdir(d):
        os.makedirs(d)
    wb.save(path)
    return {"path": path, "bytes": os.path.getsize(path), "rows": len(rows), "sheets": sheets}


# ── html ───────────────────────────────────────────────────────────────────────
_CSS = ("body{font:17px/1.6 Georgia,'Times New Roman',serif;color:#1b1f24;max-width:44rem;margin:2.5rem auto;padding:0 1.25rem}"
        "h1,h2,h3,h4{font-family:-apple-system,'Segoe UI',Helvetica,Arial,sans-serif;line-height:1.25;margin:2em 0 .5em}h1{font-size:2em;margin-top:0}"
        "a{color:#0b57d0}table{border-collapse:collapse;width:100%;margin:1.5em 0;font-size:.92em}th,td{border:1px solid #d0d5dd;padding:.45em .6em;text-align:left;vertical-align:top}"
        "th{background:#f2f4f7}blockquote{margin:1.5em 0;padding-left:1em;border-left:3px solid #d0d5dd;color:#475467}"
        "pre{background:#f6f8fa;padding:1em;overflow:auto;font-size:.85em}code{font-family:Consolas,Menlo,monospace;font-size:.9em}hr{border:0;border-top:1px solid #d0d5dd;margin:2em 0}")


def _runs_html(runs):
    import html as H
    out = []
    for r in runs:
        t = H.escape(_clean(r["text"]))
        if r.get("code"):
            t = "<code>%s</code>" % t
        if r["italic"]:
            t = "<em>%s</em>" % t
        if r["bold"]:
            t = "<strong>%s</strong>" % t
        if r.get("url"):
            url = _clean(r["url"])
            if re.match(r"^\s*(?:javascript|data|vbscript):", url, re.I):
                url = "#"
            t = '<a href="%s">%s</a>' % (H.escape(url, quote=True), t)
        out.append(t)
    return "".join(out)


def blocks_html(blocks):
    import html as H
    out, stack = [], []          # stack of (tag, depth)

    def tail(s):
        out[-1] += s

    def close_to(depth):
        while stack and stack[-1][1] >= depth:
            tail("</li></%s>" % stack.pop()[0])
    for b in blocks:
        if b["t"] == "li":
            tag, d = ("ol" if b["ordered"] else "ul"), b["depth"]
            while stack and stack[-1][1] > d:
                tail("</li></%s>" % stack.pop()[0])
            if stack and stack[-1][1] == d and stack[-1][0] == tag:
                tail("</li>")
            else:
                if stack and stack[-1][1] == d:
                    tail("</li></%s>" % stack.pop()[0])
                start = ' start="%d"' % b["num"] if (tag == "ol" and b["num"] not in (None, 1)) else ""
                out.append("<%s%s>" % (tag, start))
                stack.append((tag, d))
            out.append("<li>%s" % _runs_html(b["runs"]))
            continue
        close_to(0)
        if b["t"] == "h":
            out.append("<h%d>%s</h%d>" % (b["level"], _runs_html(b["runs"]), b["level"]))
        elif b["t"] == "p":
            out.append("<p>%s</p>" % _runs_html(b["runs"]))
        elif b["t"] == "quote":
            out.append("<blockquote><p>%s</p></blockquote>" % _runs_html(b["runs"]))
        elif b["t"] == "code":
            out.append("<pre><code>%s</code></pre>" % H.escape(_clean(b["text"])))
        elif b["t"] == "hr":
            out.append("<hr>")
        elif b["t"] == "table":
            rows = b["rows"]
            out.append("<table>")
            body = rows
            if b["header"] and rows:
                out.append("<thead><tr>%s</tr></thead>" % "".join("<th>%s</th>" % _runs_html(c) for c in rows[0]))
                body = rows[1:]
            out.append("<tbody>%s</tbody>" % "".join("<tr>%s</tr>" % "".join("<td>%s</td>" % _runs_html(c) for c in r) for r in body))
            out.append("</table>")
    close_to(0)
    return "\n".join(out)


def export_html(inp):
    import html as H
    inp = inp or {}
    md = inp.get("text_md")
    if not isinstance(md, str):
        raise ValueError("`text_md` (markdown string) is required")
    blocks = parse_blocks(md)
    h1 = next((_text(b["runs"]) for b in blocks if b["t"] == "h" and b["level"] == 1), None)
    title = _clean(inp.get("title") or h1 or "Document")
    body = blocks_html(blocks)
    if h1 is None and inp.get("title"):
        body = "<h1>%s</h1>\n%s" % (H.escape(title), body)
    doc = ("<!DOCTYPE html>\n<html lang=\"%s\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n"
           "<title>%s</title>\n<style>%s</style>\n</head>\n<body>\n<main>\n<article>\n%s\n</article>\n</main>\n</body>\n</html>\n"
           % (H.escape(str(inp.get("lang") or "en"), quote=True), H.escape(title), _CSS, body))
    return {"html": doc, "title": title}


# ── zip ────────────────────────────────────────────────────────────────────────
def export_zip(inp):
    import zipfile
    inp = inp or {}
    path = _need_path(inp, "zip")
    files = inp.get("files")
    if not isinstance(files, list) or not files:
        raise ValueError("`files` must be a non-empty list of {name, text | path}")
    d = os.path.dirname(os.path.abspath(path))
    if not os.path.isdir(d):
        os.makedirs(d)
    names = []
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        for f in files:
            name = str(f.get("name") or "").replace("\\", "/").lstrip("/")
            if not name or ".." in name.split("/"):
                raise ValueError("bad file name in zip: %r" % f.get("name"))
            if name in names:
                stem, ext = os.path.splitext(name)
                k = 2
                while "%s-%d%s" % (stem, k, ext) in names:
                    k += 1
                name = "%s-%d%s" % (stem, k, ext)
            if f.get("text") is not None:
                z.writestr(name, str(f["text"]).encode("utf-8"))
            elif f.get("path"):
                if not os.path.isfile(f["path"]):
                    raise ValueError("file to zip does not exist: %s" % f["path"])
                z.write(f["path"], name)
            else:
                raise ValueError("zip entry %r needs `text` or `path`" % name)
            names.append(name)
    return {"path": path, "bytes": os.path.getsize(path), "files": len(names), "names": names}


COMMANDS = {"export_docx": export_docx, "export_md_docx": export_md_docx, "export_xlsx": export_xlsx, "export_html": export_html, "export_zip": export_zip}
