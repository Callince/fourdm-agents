#!/usr/bin/env python3
"""influencer++ report renderer: one report model → .docx / .pptx / .xlsx / .pdf.

The model (built in Node, art-directed by the Report Designer agent) is a list
of sections, each a list of blocks: kpis · chart · table · text · bullets ·
callout · findings. Charts are drawn once with matplotlib in the designer's
palette and reused by every format; the PDF is an HTML rendering printed by
Chrome (Selenium + DevTools Page.printToPDF), so it is real typography, not a
text dump.

usage: report.py --model model.json --format docx|pptx|xlsx|pdf --out FILE
"""
import argparse, base64, html, io, json, os, re, sys, tempfile

import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt

HEX = re.compile(r'^#[0-9a-fA-F]{6}$')
BAD_CHARS = re.compile(r'[\ud800-\udfff\x00-\x08\x0b\x0c\x0e-\x1f]')


def clean_text(x):
    """Strip half emoji (lone surrogates from text cut mid-character) and control
    characters Excel / Word refuse — one bad caption must not fail a report."""
    if isinstance(x, str):
        return BAD_CHARS.sub('', x)
    if isinstance(x, list):
        return [clean_text(v) for v in x]
    if isinstance(x, dict):
        return {k: clean_text(v) for k, v in x.items()}
    return x


def rgb(h):
    h = h.lstrip('#')
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def lum(h):
    def ch(c):
        c = c / 255
        return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4
    r, g, b = rgb(h)
    return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b)


def on(h):
    """Text colour that passes contrast on background h."""
    return '#FFFFFF' if (1.05 / (lum(h) + 0.05)) >= ((lum(h) + 0.05) / 0.05) else '#111111'


class Theme:
    def __init__(self, t):
        d = {'primary': '#1F3A93', 'accent': '#F2994A', 'dark': '#14213D', 'light': '#F4F6FB', 'positive': '#2E9D6B', 'negative': '#D64545', 'neutral': '#8A94A6',
             'font_heading': 'Calibri', 'font_body': 'Calibri'}
        d.update({k: v for k, v in (t or {}).items() if v and (k.startswith('font') or HEX.match(str(v)))})
        self.__dict__.update(d)
        self.series = [self.primary, self.accent, self.neutral, self.positive, self.negative, '#6C5CE7', '#00A8CC', '#B8860B', '#7F8C8D']
        self.sev = {'critical': self.negative, 'high': '#E67E22', 'medium': '#F1C40F', 'low': self.neutral, 'info': '#BDC3C7',
                    'celebrity': '#AF52DE', 'macro': '#007AFF', 'micro': '#34C759', 'nano': '#FF9500', 'emerging': '#FF2D55'}

    def tone(self, t):
        return {'positive': self.positive, 'negative': self.negative, 'accent': self.accent, 'neutral': self.neutral}.get(t or '', self.primary)


# ---------------------------------------------------------------- charts
def chart_png(c, T, width=9.0, height=4.2, dpi=170):
    kind = c.get('kind', 'bar')
    cats = [str(x) for x in c.get('categories', [])]
    series = c.get('series', [])
    plt.rcParams.update({'font.family': 'DejaVu Sans', 'font.size': 9, 'axes.edgecolor': '#CCCCCC', 'axes.labelcolor': '#333333',
                         'xtick.color': '#444444', 'ytick.color': '#444444', 'axes.spines.top': False, 'axes.spines.right': False})
    fig, ax = plt.subplots(figsize=(width, height), dpi=dpi)
    cols = T.series
    unit = c.get('unit', '')
    if not cats or not series:
        ax.text(0.5, 0.5, 'No data measured for this chart', ha='center', va='center', color='#888888')
        ax.axis('off')
    elif kind == 'donut':
        vals = [max(0, v or 0) for v in series[0]['values']]
        if sum(vals) == 0:
            vals = [1] * len(vals)
        w, _ = ax.pie(vals, colors=cols[:len(vals)], startangle=90, wedgeprops={'width': 0.38, 'edgecolor': 'white'})
        ax.legend(w, [f'{a} — {b:g}{unit}' for a, b in zip(cats, series[0]['values'])], loc='center left', bbox_to_anchor=(1, 0.5), frameon=False)
        ax.set_aspect('equal')
    elif kind == 'line':
        for i, s in enumerate(series):
            ax.plot(cats, s['values'], marker='o', lw=2.4 if i == 0 else 1.6, color=cols[i % len(cols)], ls='-' if i == 0 else '--', label=s['name'])
            if i == 0:
                for x, y in zip(cats, s['values']):
                    ax.annotate(f'{y:g}{unit}', (x, y), textcoords='offset points', xytext=(0, 7), ha='center', fontsize=8, color=cols[0])
        ax.legend(frameon=False)
        ax.grid(axis='y', color='#EEEEEE')
    elif kind in ('barh', 'grouped_barh'):
        n = len(series)
        h = 0.8 / n
        for i, s in enumerate(series):
            ys = [j + (i - (n - 1) / 2) * h for j in range(len(cats))]
            bars = ax.barh(ys, s['values'], height=h * 0.92, color=cols[i % len(cols)], label=s['name'])
            for b, v in zip(bars, s['values']):
                ax.text(b.get_width(), b.get_y() + b.get_height() / 2, f' {v:,.0f}', va='center', fontsize=7, color='#333333')
        ax.set_yticks(range(len(cats)))
        ax.set_yticklabels(cats)
        ax.invert_yaxis()
        if c.get('max'):
            ax.set_xlim(0, c['max'] * 1.08)
        if n > 1:
            ax.legend(frameon=False, loc='lower right')
        ax.grid(axis='x', color='#EEEEEE')
    elif kind == 'stacked_bar':
        bottom = [0] * len(cats)
        for i, s in enumerate(series):
            ax.bar(cats, s['values'], bottom=bottom, color=cols[i % len(cols)], label=s['name'], width=0.65)
            bottom = [a + (b or 0) for a, b in zip(bottom, s['values'])]
        ax.legend(frameon=False)
        ax.grid(axis='y', color='#EEEEEE')
    else:  # bar / grouped_bar
        n = len(series)
        w = 0.8 / n
        for i, s in enumerate(series):
            xs = [j + (i - (n - 1) / 2) * w for j in range(len(cats))]
            colour = cols[i % len(cols)]
            bars = ax.bar(xs, s['values'], width=w * 0.92, color=colour, label=s['name'])
            if c.get('highlight') is not None and n == 1:
                for j, b in enumerate(bars):
                    b.set_color(T.primary if j == c['highlight'] else T.neutral)
            for b, v in zip(bars, s['values']):
                ax.text(b.get_x() + b.get_width() / 2, b.get_height(), f'{v:g}{unit}' if unit == '%' else f'{v:,.0f}', ha='center', va='bottom', fontsize=7)
        ax.set_xticks(range(len(cats)))
        ax.set_xticklabels(cats, rotation=20 if max(len(x) for x in cats) > 10 else 0, ha='right' if max(len(x) for x in cats) > 10 else 'center')
        if n > 1:
            ax.legend(frameon=False)
        ax.grid(axis='y', color='#EEEEEE')
    if c.get('title'):
        ax.set_title(c['title'], loc='left', fontsize=11, color=T.dark, fontweight='bold', pad=12)
    fig.tight_layout()
    buf = io.BytesIO()
    fig.savefig(buf, format='png', facecolor='white')
    plt.close(fig)
    return buf.getvalue()


# ---------------------------------------------------------------- DOCX
def render_docx(M, out):
    from docx import Document
    from docx.shared import Pt, RGBColor, Inches, Cm
    from docx.enum.text import WD_ALIGN_PARAGRAPH
    from docx.enum.section import WD_ORIENT
    from docx.oxml.ns import qn
    from docx.oxml import OxmlElement
    T = Theme(M.get('theme'))
    doc = Document()
    sec = doc.sections[0]
    sec.left_margin = sec.right_margin = Cm(2)
    sec.top_margin = sec.bottom_margin = Cm(1.8)
    if M.get('landscape'):
        sec.orientation = WD_ORIENT.LANDSCAPE
        sec.page_width, sec.page_height = sec.page_height, sec.page_width
        sec.left_margin = sec.right_margin = Cm(1.2)
    CAP = int(M.get('row_cap') or 60)
    st = doc.styles['Normal']
    st.font.name = T.font_body
    st.font.size = Pt(10)
    for lvl, size in [(1, 20), (2, 13), (3, 11)]:
        s = doc.styles[f'Heading {lvl}']
        s.font.name = T.font_heading
        s.font.size = Pt(size)
        s.font.color.rgb = RGBColor(*rgb(T.dark if lvl > 1 else T.primary))
        s.font.bold = True

    def shade(cell, hexc):
        tcPr = cell._tc.get_or_add_tcPr()
        shd = OxmlElement('w:shd')
        shd.set(qn('w:val'), 'clear')
        shd.set(qn('w:color'), 'auto')
        shd.set(qn('w:fill'), hexc.lstrip('#'))
        tcPr.append(shd)

    def cell_text(cell, text, bold=False, color=None, size=9, align=None):
        cell.text = ''
        p = cell.paragraphs[0]
        r = p.add_run(str(text))
        r.font.size = Pt(size)
        r.bold = bold
        if color:
            r.font.color.rgb = RGBColor(*rgb(color))
        if align:
            p.alignment = align

    def table(b):
        cols = b['columns']
        rows = b['rows'][:CAP]
        if b.get('title'):
            doc.add_heading(b['title'], 3)
        t = doc.add_table(rows=1 + len(rows), cols=len(cols))
        t.style = 'Table Grid'
        for i, c in enumerate(cols):
            shade(t.rows[0].cells[i], T.primary)
            cell_text(t.rows[0].cells[i], c, True, on(T.primary), 8.5)
        for r, row in enumerate(rows, 1):
            for i, v in enumerate(row):
                cell_text(t.rows[r].cells[i], v if v is not None else '', size=8)
                if r % 2 == 0:
                    shade(t.rows[r].cells[i], T.light)
                if str(v).lower() in T.sev and i < 3:
                    shade(t.rows[r].cells[i], T.sev[str(v).lower()])
                    cell_text(t.rows[r].cells[i], v, True, on(T.sev[str(v).lower()]), 8)
        if len(b['rows']) > CAP:
            doc.add_paragraph(f'+ {len(b["rows"]) - CAP} more rows in the Excel workbook.').runs[0].italic = True
        doc.add_paragraph()

    def kpis(b):
        items = b['items'][:5]
        t = doc.add_table(rows=1, cols=len(items))
        for i, k in enumerate(items):
            c = t.rows[0].cells[i]
            colour = T.tone(k.get('tone'))
            shade(c, colour)
            c.text = ''
            p = c.paragraphs[0]
            r = p.add_run(str(k.get('value', '')))
            r.font.size = Pt(18)
            r.bold = True
            r.font.color.rgb = RGBColor(*rgb(on(colour)))
            p2 = c.add_paragraph()
            r2 = p2.add_run(k.get('label', ''))
            r2.font.size = Pt(8.5)
            r2.font.color.rgb = RGBColor(*rgb(on(colour)))
            if k.get('sub'):
                r3 = c.add_paragraph().add_run(k['sub'])
                r3.font.size = Pt(7.5)
                r3.font.color.rgb = RGBColor(*rgb(on(colour)))
        doc.add_paragraph()

    # Cover.
    cover = M['sections'][0]
    band = doc.add_table(rows=1, cols=1)
    shade(band.rows[0].cells[0], T.primary)
    c = band.rows[0].cells[0]
    c.text = ''
    for txt, size, bold in [('influencer++', 12, True), (cover.get('title', ''), 30, True), (cover.get('subtitle', ''), 14, False), (cover.get('tagline', ''), 11, False)]:
        p = c.add_paragraph()
        r = p.add_run(txt)
        r.font.size = Pt(size)
        r.bold = bold
        r.font.color.rgb = RGBColor(*rgb(on(T.primary)))
    for m in cover.get('meta', []):
        doc.add_paragraph(m).runs[0].font.color.rgb = RGBColor(*rgb(T.neutral))
    doc.add_page_break()

    for s in M['sections'][1:]:
        doc.add_heading(s['title'], 1)
        if s.get('headline'):
            p = doc.add_paragraph()
            r = p.add_run(s['headline'])
            r.font.size = Pt(12.5)
            r.bold = True
            r.font.color.rgb = RGBColor(*rgb(T.accent))
        for b in s.get('blocks', []):
            t = b['type']
            if t == 'text':
                doc.add_paragraph(b['text'])
            elif t == 'callout':
                ct = doc.add_table(rows=1, cols=1)
                shade(ct.rows[0].cells[0], T.light)
                cell_text(ct.rows[0].cells[0], '▶ ' + b['text'], True, T.dark, 10)
                doc.add_paragraph()
            elif t == 'bullets':
                if b.get('title'):
                    doc.add_heading(b['title'], 3)
                for it in b['items']:
                    doc.add_paragraph(str(it), style='List Bullet')
            elif t == 'kpis':
                kpis(b)
            elif t == 'chart':
                doc.add_picture(io.BytesIO(chart_png(b['chart'], T)), width=Inches(6.4))
            elif t == 'table':
                table(b)
            elif t == 'creators':
                if b.get('title'):
                    doc.add_heading(b['title'], 2)
                for f in b['items']:
                    h = doc.add_paragraph()
                    r = h.add_run(f"{str(f.get('tier', '')).upper()}  ")
                    r.bold = True
                    r.font.color.rgb = RGBColor(*rgb(T.sev.get(f.get('tier'), T.neutral)))
                    r2 = h.add_run(f"{f['title']}")
                    r2.bold = True
                    if f.get('score') is not None:
                        r3 = h.add_run(f"   correlation {f['score']}/100")
                        r3.font.color.rgb = RGBColor(*rgb(T.positive))
                    if f.get('subtitle'):
                        sp = doc.add_paragraph()
                        sr = sp.add_run(f['subtitle'])
                        sr.italic = True
                    if f.get('synopsis'):
                        doc.add_paragraph(f['synopsis'])
                    for x in f.get('facts', []):
                        doc.add_paragraph(str(x), style='List Bullet')
                    if f.get('ideas'):
                        ip = doc.add_paragraph()
                        ip.add_run('Content ideas: ').bold = True
                        ip.add_run(' · '.join(f['ideas']))
                    if f.get('url'):
                        doc.add_paragraph(f['url']).runs[0].font.size = Pt(8)
            elif t == 'findings':
                doc.add_heading('Remedies', 2)
                for f in b['items']:
                    h = doc.add_paragraph()
                    r = h.add_run(f"{f['id']}  ")
                    r.bold = True
                    r.font.color.rgb = RGBColor(*rgb(T.sev.get(f['severity'], T.neutral)))
                    r2 = h.add_run(f"[{f['severity'].upper()}] {f['title']}")
                    r2.bold = True
                    if f.get('diagnosis'):
                        doc.add_paragraph(f['diagnosis'])
                    for i, stp in enumerate(f.get('steps', []), 1):
                        doc.add_paragraph(f'{i}. {stp}')
                    if f.get('code'):
                        ct = doc.add_table(rows=1, cols=1)
                        shade(ct.rows[0].cells[0], '#F5F5F5')
                        cc = ct.rows[0].cells[0]
                        cc.text = ''
                        rr = cc.paragraphs[0].add_run(f['code']['snippet'])
                        rr.font.name = 'Consolas'
                        rr.font.size = Pt(7.5)
                    meta = ' · '.join(x for x in [f"Owner {f.get('owner', '')}", f"Effort {f.get('effort', '')} h", f.get('impact', ''), ('Verify: ' + f['validation']) if f.get('validation') else ''] if x)
                    mp = doc.add_paragraph()
                    mr = mp.add_run(meta)
                    mr.italic = True
                    mr.font.size = Pt(8.5)
                    mr.font.color.rgb = RGBColor(*rgb(T.neutral))
        doc.add_page_break()
    # Footer with page label.
    footer = doc.sections[0].footer.paragraphs[0]
    footer.text = f"influencer++ · {M['brand']} · {M['domain']}"
    footer.runs[0].font.size = Pt(8)
    doc.save(out)


# ---------------------------------------------------------------- PPTX
def render_pptx(M, out):
    from pptx import Presentation
    from pptx.util import Inches, Pt, Emu
    from pptx.dml.color import RGBColor as PR
    from pptx.enum.text import PP_ALIGN, MSO_ANCHOR
    from pptx.enum.shapes import MSO_SHAPE
    T = Theme(M.get('theme'))
    prs = Presentation()
    prs.slide_width, prs.slide_height = Inches(13.333), Inches(7.5)
    blank = prs.slide_layouts[6]
    W, H = prs.slide_width, prs.slide_height
    C = lambda h: PR(*rgb(h))

    def box(sl, x, y, w, h, fill, line=None, shape=MSO_SHAPE.RECTANGLE):
        s = sl.shapes.add_shape(shape, x, y, w, h)
        s.fill.solid()
        s.fill.fore_color.rgb = C(fill)
        if line:
            s.line.color.rgb = C(line)
        else:
            s.line.fill.background()
        s.shadow.inherit = False
        return s

    def text(sl, x, y, w, h, t, size=14, bold=False, color=None, align=PP_ALIGN.LEFT, font=None, anchor=MSO_ANCHOR.TOP):
        tb = sl.shapes.add_textbox(x, y, w, h)
        tf = tb.text_frame
        tf.word_wrap = True
        tf.vertical_anchor = anchor
        lines = t if isinstance(t, list) else [t]
        for i, ln in enumerate(lines):
            p = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
            p.alignment = align
            r = p.add_run()
            r.text = str(ln)
            r.font.size = Pt(size)
            r.font.bold = bold
            r.font.name = font or T.font_body
            r.font.color.rgb = C(color or T.dark)
        return tb

    def header(sl, title, headline, n):
        box(sl, 0, 0, W, Inches(0.12), T.primary)
        text(sl, Inches(0.5), Inches(0.3), Inches(10), Inches(0.4), title.upper(), 11, True, T.primary, font=T.font_heading)
        text(sl, Inches(0.5), Inches(0.62), Inches(12.3), Inches(0.9), headline or title, 24, True, T.dark, font=T.font_heading)
        text(sl, Inches(11.6), Inches(7.05), Inches(1.4), Inches(0.3), f'influencer++  ·  {n}', 9, False, T.neutral, PP_ALIGN.RIGHT)

    slide_no = [0]

    def new(title, headline):
        slide_no[0] += 1
        sl = prs.slides.add_slide(blank)
        header(sl, title, headline, slide_no[0])
        return sl

    def kpi_row(sl, items, y=Inches(1.7)):
        items = items[:5]
        gap = Inches(0.2)
        w = int((W - Inches(1.0) - gap * (len(items) - 1)) / len(items))
        for i, k in enumerate(items):
            x = Inches(0.5) + i * (w + gap)
            colour = T.tone(k.get('tone'))
            box(sl, x, y, w, Inches(1.45), colour, shape=MSO_SHAPE.ROUNDED_RECTANGLE).adjustments[0] = 0.08
            text(sl, x + Inches(0.15), y + Inches(0.1), w - Inches(0.3), Inches(0.7), k.get('value', ''), 28, True, on(colour), font=T.font_heading)
            text(sl, x + Inches(0.15), y + Inches(0.78), w - Inches(0.3), Inches(0.3), k.get('label', ''), 11, True, on(colour))
            if k.get('sub'):
                text(sl, x + Inches(0.15), y + Inches(1.06), w - Inches(0.3), Inches(0.35), k['sub'], 9, False, on(colour))

    def table_slide(title, headline, b):
        rows = b['rows']
        per = 11
        for start in range(0, max(1, min(len(rows), 44)), per):
            sl = new(title, (headline or b.get('title') or title) + (f'  ({start // per + 1})' if len(rows) > per else ''))
            chunk = rows[start:start + per]
            cols = b['columns']
            shape = sl.shapes.add_table(len(chunk) + 1, len(cols), Inches(0.5), Inches(1.65), W - Inches(1.0), Inches(0.4) * (len(chunk) + 1))
            tb = shape.table
            widths = b.get('widths') or [1] * len(cols)
            tot = sum(widths)
            for i, wd in enumerate(widths[:len(cols)]):
                tb.columns[i].width = int((W - Inches(1.0)) * wd / tot)
            for i, c in enumerate(cols):
                cell = tb.cell(0, i)
                cell.fill.solid()
                cell.fill.fore_color.rgb = C(T.primary)
                cell.text = str(c)
                for p in cell.text_frame.paragraphs:
                    for r in p.runs:
                        r.font.size = Pt(10.5)
                        r.font.bold = True
                        r.font.color.rgb = C(on(T.primary))
            for ri, row in enumerate(chunk, 1):
                for ci, v in enumerate(row):
                    cell = tb.cell(ri, ci)
                    cell.fill.solid()
                    sv = str(v).lower()
                    fill = T.sev[sv] if sv in T.sev and ci < 3 else (T.light if ri % 2 == 0 else '#FFFFFF')
                    cell.fill.fore_color.rgb = C(fill)
                    cell.text = str(v if v is not None else '')[:180]
                    for p in cell.text_frame.paragraphs:
                        for r in p.runs:
                            r.font.size = Pt(9.5)
                            r.font.color.rgb = C(on(fill))

    # Cover.
    cv = M['sections'][0]
    sl = prs.slides.add_slide(blank)
    box(sl, 0, 0, W, H, T.primary)
    box(sl, 0, int(H * 0.72), W, int(H * 0.28), T.dark)
    box(sl, Inches(0.7), Inches(1.3), Inches(0.12), Inches(2.6), T.accent)
    text(sl, Inches(1.05), Inches(1.2), Inches(11), Inches(0.5), 'influencer++', 16, True, on(T.primary))
    text(sl, Inches(1.05), Inches(1.7), Inches(11.5), Inches(1.4), cv.get('title', ''), 44, True, on(T.primary), font=T.font_heading)
    text(sl, Inches(1.05), Inches(3.1), Inches(11), Inches(0.6), cv.get('subtitle', ''), 20, False, on(T.primary))
    text(sl, Inches(1.05), Inches(3.6), Inches(11), Inches(0.5), cv.get('tagline', ''), 14, False, on(T.primary))
    text(sl, Inches(1.05), Inches(5.6), Inches(11.5), Inches(1.6), cv.get('meta', []), 12, False, on(T.dark))

    for s in M['sections'][1:]:
        blocks = s.get('blocks', [])
        k = next((b for b in blocks if b['type'] == 'kpis'), None)
        charts = [b for b in blocks if b['type'] == 'chart']
        texts = [b for b in blocks if b['type'] in ('text', 'callout')]
        # Section opener: KPIs + the first paragraph. With no KPIs, the text
        # captions the first chart instead of sitting alone on an empty slide.
        caption = ''
        if not k and charts and texts:
            caption = ' '.join(b['text'] for b in texts[:2])[:420]
            texts = []
        if k or texts:
            sl = new(s['title'], s.get('headline'))
            y = Inches(1.7)
            if k:
                kpi_row(sl, k['items'])
                y = Inches(3.45)
            if texts:
                body = ' '.join(b['text'] for b in texts[:2])
                text(sl, Inches(0.5), y, W - Inches(1.0), H - y - Inches(0.6), body[:1100], 15 if len(body) < 500 else 13, False, T.dark)
        for ci, ch in enumerate(charts):
            sl = new(s['title'], s.get('headline') or ch['chart'].get('title'))
            cap = caption if ci == 0 else ''
            png = chart_png(ch['chart'], T, width=12.0, height=4.4 if cap else 5.0)
            sl.shapes.add_picture(io.BytesIO(png), Inches(0.6), Inches(1.6), width=W - Inches(1.2))
            if cap:
                text(sl, Inches(0.6), Inches(6.35), W - Inches(1.2), Inches(0.7), cap, 10.5, False, T.neutral)
        for b in blocks:
            if b['type'] == 'table' and b['rows']:
                table_slide(s['title'], b.get('title') or s.get('headline'), b)
            elif b['type'] == 'bullets':
                sl = new(s['title'], b.get('title') or s['title'])
                text(sl, Inches(0.6), Inches(1.7), W - Inches(1.2), Inches(5.2), ['•  ' + str(i) for i in b['items'][:10]], 15, False, T.dark)
            elif b['type'] == 'creators':
                for f in b['items'][:12]:
                    sl = new(s['title'], f"{f['title']}"[:110])
                    colour = T.sev.get(f.get('tier'), T.neutral)
                    box(sl, Inches(0.5), Inches(1.65), Inches(1.9), Inches(0.42), colour, shape=MSO_SHAPE.ROUNDED_RECTANGLE)
                    text(sl, Inches(0.5), Inches(1.68), Inches(1.9), Inches(0.4), str(f.get('tier', '')).upper(), 12, True, on(colour), PP_ALIGN.CENTER)
                    text(sl, Inches(2.6), Inches(1.68), Inches(7.5), Inches(0.4), f.get('subtitle', ''), 12, False, T.neutral)
                    if f.get('score') is not None:
                        box(sl, Inches(10.6), Inches(1.5), Inches(2.2), Inches(0.75), T.positive, shape=MSO_SHAPE.ROUNDED_RECTANGLE)
                        text(sl, Inches(10.6), Inches(1.55), Inches(2.2), Inches(0.7), f"{f['score']}/100 fit", 16, True, on(T.positive), PP_ALIGN.CENTER)
                    text(sl, Inches(0.5), Inches(2.3), Inches(6.6), Inches(4.4), ([f.get('synopsis', '')] if f.get('synopsis') else []) + ['Ideas: ' + ' · '.join(f.get('ideas', []))] if f.get('ideas') else [f.get('synopsis', '')], 12, False, T.dark)
                    text(sl, Inches(7.3), Inches(2.3), Inches(5.6), Inches(4.4), ['•  ' + str(x) for x in f.get('facts', [])[:9]], 11, False, T.dark)
                    if f.get('url'):
                        text(sl, Inches(0.5), Inches(6.7), Inches(12.3), Inches(0.35), f['url'], 9, False, T.neutral)
            elif b['type'] == 'findings':
                for f in b['items'][:8]:
                    sl = new(s['title'], f"{f['id']} · {f['title']}"[:120])
                    colour = T.sev.get(f['severity'], T.neutral)
                    box(sl, Inches(0.5), Inches(1.65), Inches(1.6), Inches(0.42), colour, shape=MSO_SHAPE.ROUNDED_RECTANGLE)
                    text(sl, Inches(0.5), Inches(1.68), Inches(1.6), Inches(0.4), f['severity'].upper(), 12, True, on(colour), PP_ALIGN.CENTER)
                    text(sl, Inches(2.3), Inches(1.68), Inches(10.5), Inches(0.4), f.get('impact', ''), 13, True, T.positive)
                    text(sl, Inches(0.5), Inches(2.25), Inches(6.2), Inches(4.6), ([f.get('diagnosis', '')] if f.get('diagnosis') else []) + [f'{i}. {x}' for i, x in enumerate(f['steps'][:6], 1)], 12, False, T.dark)
                    if f.get('code'):
                        box(sl, Inches(6.95), Inches(2.25), Inches(5.9), Inches(4.4), '#1E1E1E')
                        text(sl, Inches(7.1), Inches(2.35), Inches(5.6), Inches(4.2), f['code']['snippet'][:1400], 9, False, '#E6E6E6', font='Consolas')
                    text(sl, Inches(0.5), Inches(6.7), Inches(12.3), Inches(0.35), f"Owner {f.get('owner', '')} · Effort {f.get('effort', '')} h" + (f" · Verify: {f['validation']}" if f.get('validation') else ''), 10, False, T.neutral)
    prs.save(out)


# ---------------------------------------------------------------- XLSX
def render_xlsx(M, out):
    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
    from openpyxl.chart import BarChart, Reference, PieChart, LineChart
    from openpyxl.formatting.rule import DataBarRule, ColorScaleRule, CellIsRule
    from openpyxl.utils import get_column_letter
    T = Theme(M.get('theme'))
    hexx = lambda h: h.lstrip('#').upper()
    wb = Workbook()
    ws = wb.active
    ws.title = 'Dashboard'
    head = PatternFill('solid', fgColor=hexx(T.primary))
    hfont = Font(bold=True, color=hexx(on(T.primary)), name=T.font_body)
    thin = Side(style='thin', color='DDDDDD')
    ws['A1'] = f"influencer++ · {M['brand']} · {M['domain']}"
    ws['A1'].font = Font(bold=True, size=18, color=hexx(T.primary), name=T.font_heading)
    ws.sheet_view.showGridLines = False
    row = 3
    col_w = {}
    for s in M['sections'][1:]:
        if s['key'] not in ('summary', 'mix', 'contacts', 'projection', 'sov', 'funnel', 'landscape', 'request', 'base', 'costs'):
            continue
        ws.cell(row, 1, s['title']).font = Font(bold=True, size=13, color=hexx(T.dark), name=T.font_heading)
        if s.get('headline'):
            ws.cell(row + 1, 1, s['headline']).font = Font(italic=True, color=hexx(T.accent))
            row += 1
        row += 1
        for b in s['blocks']:
            if b['type'] == 'kpis':
                for i, k in enumerate(b['items'][:6]):
                    c1 = ws.cell(row, 1 + i * 2, k.get('value'))
                    c1.font = Font(bold=True, size=16, color=hexx(on(T.tone(k.get('tone')))))
                    c1.fill = PatternFill('solid', fgColor=hexx(T.tone(k.get('tone'))))
                    c2 = ws.cell(row + 1, 1 + i * 2, k.get('label'))
                    c2.font = Font(size=9, color='555555')
                row += 3
            elif b['type'] == 'chart' and b['chart'].get('series'):
                ch = b['chart']
                start = row
                ws.cell(row, 1, 'Category').font = hfont
                ws.cell(row, 1).fill = head
                for j, sr in enumerate(ch['series']):
                    ws.cell(row, 2 + j, sr['name']).font = hfont
                    ws.cell(row, 2 + j).fill = head
                for i, cat in enumerate(ch['categories']):
                    ws.cell(row + 1 + i, 1, cat)
                    for j, sr in enumerate(ch['series']):
                        ws.cell(row + 1 + i, 2 + j, sr['values'][i] if i < len(sr['values']) else None)
                end = row + len(ch['categories'])
                kind = ch.get('kind')
                if kind == 'donut':
                    c = PieChart()
                elif kind == 'line':
                    c = LineChart()
                else:
                    c = BarChart()
                    c.type = 'bar' if 'barh' in kind else 'col'
                    if kind == 'stacked_bar':
                        c.grouping = 'stacked'
                        c.overlap = 100
                c.title = ch.get('title')
                c.height, c.width = 7.5, 16
                data = Reference(ws, min_col=2, max_col=1 + len(ch['series']), min_row=start, max_row=end)
                cats = Reference(ws, min_col=1, min_row=start + 1, max_row=end)
                c.add_data(data, titles_from_data=True)
                c.set_categories(cats)
                try:
                    for j, sr in enumerate(c.series):
                        sr.graphicalProperties.solidFill = hexx(T.series[j % len(T.series)])
                except Exception:
                    pass
                ws.add_chart(c, f'{get_column_letter(len(ch["series"]) + 3)}{start}')
                row = max(end + 2, start + 16)
            elif b['type'] == 'table':
                for j, cname in enumerate(b['columns']):
                    cell = ws.cell(row, 1 + j, cname)
                    cell.font = hfont
                    cell.fill = head
                for r_ in b['rows'][:25]:
                    row += 1
                    for j, v in enumerate(r_):
                        ws.cell(row, 1 + j, v)
                row += 2
        row += 1
    for c in range(1, 14):
        ws.column_dimensions[get_column_letter(c)].width = 22

    for sh in M.get('sheets', []):
        w = wb.create_sheet(sh['name'][:31])
        w.append(sh['columns'])
        for c in w[1]:
            c.font = hfont
            c.fill = head
            c.alignment = Alignment(vertical='center', wrap_text=True)
        for r_ in sh['rows'][:20000]:
            w.append([(v if not isinstance(v, (list, dict)) else json.dumps(v)) for v in r_])
        w.freeze_panes = 'A2'
        w.auto_filter.ref = w.dimensions
        n = len(sh['rows']) + 1
        for j, cname in enumerate(sh['columns'], 1):
            longest = max([len(str(cname))] + [len(str(r_[j - 1])) for r_ in sh['rows'][:300] if j - 1 < len(r_)])
            w.column_dimensions[get_column_letter(j)].width = min(60, max(9, longest * 0.9))
        if sh.get('severityCol') is not None:
            L = get_column_letter(sh['severityCol'] + 1)
            for sev, colr in T.sev.items():
                w.conditional_formatting.add(f'{L}2:{L}{n}', CellIsRule(operator='equal', formula=[f'"{sev}"'], fill=PatternFill('solid', fgColor=hexx(colr)), font=Font(bold=True, color=hexx(on(colr)))))
        if sh.get('barCol') is not None:
            L = get_column_letter(sh['barCol'] + 1)
            w.conditional_formatting.add(f'{L}2:{L}{n}', DataBarRule(start_type='min', end_type='max', color=hexx(T.primary)))
        if sh.get('positionCol') is not None:
            L = get_column_letter(sh['positionCol'] + 1)
            w.conditional_formatting.add(f'{L}2:{L}{n}', ColorScaleRule(start_type='num', start_value=1, start_color=hexx(T.positive), mid_type='num', mid_value=10, mid_color='FFF2CC', end_type='num', end_value=30, end_color=hexx(T.negative)))
    wb.save(out)


# ---------------------------------------------------------------- PDF (HTML → Chrome)
def render_html(M):
    T = Theme(M.get('theme'))
    e = lambda s: html.escape(str(s if s is not None else ''))
    img = lambda c: 'data:image/png;base64,' + base64.b64encode(chart_png(c, T, 9.5, 4.4)).decode()
    css = f"""
    @page {{ size: A4{' landscape' if M.get('landscape') else ''}; margin: 16mm 14mm 16mm 14mm; }}
    * {{ box-sizing: border-box; }}
    body {{ font-family: '{T.font_body}', 'Segoe UI', Helvetica, Arial, sans-serif; color: {T.dark}; font-size: 10pt; line-height: 1.45; margin: 0; }}
    .cover {{ height: 265mm; background: {T.primary}; color: {on(T.primary)}; padding: 40mm 18mm; position: relative; page-break-after: always; }}
    .cover .bar {{ width: 6px; height: 70mm; background: {T.accent}; position: absolute; left: 10mm; top: 38mm; }}
    .cover h1 {{ font-size: 34pt; margin: 6mm 0 4mm; line-height: 1.1; }}
    .cover .meta {{ position: absolute; bottom: 0; left: 0; right: 0; background: {T.dark}; color: {on(T.dark)}; padding: 10mm 18mm; font-size: 10pt; }}
    section {{ page-break-before: always; }}
    h2 {{ color: {T.primary}; font-size: 20pt; margin: 0 0 2mm; }}
    .headline {{ color: {T.accent}; font-weight: 700; font-size: 12.5pt; margin: 0 0 5mm; }}
    h3 {{ font-size: 11pt; margin: 6mm 0 2mm; color: {T.dark}; }}
    .kpis {{ display: flex; gap: 3mm; margin: 4mm 0 5mm; }}
    .kpi {{ flex: 1; border-radius: 3mm; padding: 4mm; }}
    .kpi b {{ display: block; font-size: 19pt; }}
    .kpi span {{ font-size: 8.5pt; display: block; }}
    .kpi i {{ font-size: 7.5pt; font-style: normal; opacity: .9; }}
    table {{ width: 100%; border-collapse: collapse; margin: 2mm 0 5mm; font-size: 8.2pt; page-break-inside: auto; }}
    th {{ background: {T.primary}; color: {on(T.primary)}; text-align: left; padding: 2mm; }}
    td {{ padding: 1.6mm 2mm; border-bottom: 1px solid #E5E7EB; vertical-align: top; }}
    tr:nth-child(even) td {{ background: {T.light}; }}
    tr {{ page-break-inside: avoid; }}
    .sev {{ font-weight: 700; padding: .5mm 2mm; border-radius: 2mm; }}
    img.chart {{ width: 100%; margin: 2mm 0 4mm; }}
    .callout {{ background: {T.light}; border-left: 4px solid {T.accent}; padding: 3mm 4mm; font-weight: 600; margin: 3mm 0; }}
    .finding {{ border: 1px solid #E5E7EB; border-radius: 2mm; padding: 3mm 4mm; margin: 3mm 0; page-break-inside: avoid; }}
    .finding .t {{ font-weight: 700; }}
    pre {{ background: #1E1E1E; color: #E6E6E6; padding: 3mm; border-radius: 2mm; font-size: 7.2pt; white-space: pre-wrap; word-break: break-word; }}
    .muted {{ color: {T.neutral}; font-size: 8.5pt; }}
    """
    out = [f'<!doctype html><html><head><meta charset="utf-8"><style>{css}</style></head><body>']
    cv = M['sections'][0]
    out.append(f'<div class="cover"><div class="bar"></div><div style="font-weight:700;letter-spacing:.1em">influencer++</div><h1>{e(cv.get("title"))}</h1>'
               f'<div style="font-size:15pt">{e(cv.get("subtitle"))}</div><div style="margin-top:3mm">{e(cv.get("tagline"))}</div>'
               f'<div class="meta">{"<br>".join(e(m) for m in cv.get("meta", []))}</div></div>')
    for s in M['sections'][1:]:
        out.append(f'<section><h2>{e(s["title"])}</h2>')
        if s.get('headline'):
            out.append(f'<p class="headline">{e(s["headline"])}</p>')
        for b in s.get('blocks', []):
            t = b['type']
            if t == 'text':
                out.append(f'<p>{e(b["text"])}</p>')
            elif t == 'callout':
                out.append(f'<div class="callout">{e(b["text"])}</div>')
            elif t == 'bullets':
                out.append((f'<h3>{e(b["title"])}</h3>' if b.get('title') else '') + '<ul>' + ''.join(f'<li>{e(i)}</li>' for i in b['items']) + '</ul>')
            elif t == 'kpis':
                out.append('<div class="kpis">' + ''.join(
                    f'<div class="kpi" style="background:{T.tone(k.get("tone"))};color:{on(T.tone(k.get("tone")))}"><b>{e(k.get("value"))}</b><span>{e(k.get("label"))}</span>'
                    + (f'<i>{e(k["sub"])}</i>' if k.get('sub') else '') + '</div>' for k in b['items'][:5]) + '</div>')
            elif t == 'chart':
                out.append(f'<img class="chart" src="{img(b["chart"])}">')
            elif t == 'table':
                rows = []
                for r_ in b['rows'][:int(M.get('row_cap') or 80)]:
                    cells = []
                    for i, v in enumerate(r_):
                        sv = str(v).lower()
                        if sv in T.sev and i < 3:
                            cells.append(f'<td><span class="sev" style="background:{T.sev[sv]};color:{on(T.sev[sv])}">{e(v)}</span></td>')
                        else:
                            cells.append(f'<td>{e(v)}</td>')
                    rows.append('<tr>' + ''.join(cells) + '</tr>')
                out.append((f'<h3>{e(b["title"])}</h3>' if b.get('title') else '') + '<table><thead><tr>' + ''.join(f'<th>{e(c)}</th>' for c in b['columns']) + '</tr></thead><tbody>' + ''.join(rows) + '</tbody></table>'
                           + (f'<p class="muted">+ {len(b["rows"]) - int(M.get("row_cap") or 80)} more rows in the Excel workbook.</p>' if len(b['rows']) > int(M.get('row_cap') or 80) else ''))
            elif t == 'creators':
                out.append(f'<h3>{e(b.get("title", ""))}</h3>' if b.get('title') else '')
                for f in b['items']:
                    col = T.sev.get(f.get('tier'), T.neutral)
                    out.append(f'<div class="finding"><div class="t"><span class="sev" style="background:{col};color:{on(col)}">{e(str(f.get("tier", "")).upper())}</span> {e(f["title"])}'
                               + (f' <span style="float:right;color:{T.positive}">correlation {e(f["score"])}/100</span>' if f.get('score') is not None else '') + '</div>'
                               + (f'<p class="muted">{e(f.get("subtitle"))}</p>' if f.get('subtitle') else '')
                               + (f'<p>{e(f["synopsis"])}</p>' if f.get('synopsis') else '')
                               + ('<ul>' + ''.join(f'<li>{e(x)}</li>' for x in f.get('facts', [])) + '</ul>' if f.get('facts') else '')
                               + (f'<p><b>Content ideas:</b> {e(" · ".join(f["ideas"]))}</p>' if f.get('ideas') else '')
                               + (f'<p class="muted">{e(f["url"])}</p>' if f.get('url') else '') + '</div>')
            elif t == 'findings':
                out.append('<h3>Remedies</h3>')
                for f in b['items']:
                    col = T.sev.get(f['severity'], T.neutral)
                    out.append(f'<div class="finding"><div class="t"><span class="sev" style="background:{col};color:{on(col)}">{e(f["severity"].upper())}</span> {e(f["id"])} — {e(f["title"])}</div>'
                               + (f'<p>{e(f["diagnosis"])}</p>' if f.get('diagnosis') else '')
                               + '<ol>' + ''.join(f'<li>{e(x)}</li>' for x in f.get('steps', [])) + '</ol>'
                               + (f'<pre>{e(f["code"]["snippet"])}</pre>' if f.get('code') else '')
                               + f'<p class="muted">Owner {e(f.get("owner"))} · Effort {e(f.get("effort"))} h · {e(f.get("impact"))}' + (f' · Verify: {e(f["validation"])}' if f.get('validation') else '') + '</p></div>')
        out.append('</section>')
    out.append('</body></html>')
    return ''.join(out)


def render_pdf(M, out):
    from selenium import webdriver
    from selenium.webdriver.chrome.options import Options
    page = render_html(M)
    tmp = tempfile.NamedTemporaryFile('w', suffix='.html', delete=False, encoding='utf8')
    tmp.write(page)
    tmp.close()
    o = Options()
    o.add_argument('--headless=new')
    o.add_argument('--allow-file-access-from-files')
    d = webdriver.Chrome(options=o)
    try:
        d.get('file://' + tmp.name)
        res = d.execute_cdp_cmd('Page.printToPDF', {'printBackground': True, 'preferCSSPageSize': True, 'displayHeaderFooter': True,
                                                     'headerTemplate': '<span></span>',
                                                     'footerTemplate': f'<div style="font-size:7pt;color:#888;width:100%;text-align:center">influencer++ · {html.escape(M["brand"])} · page <span class="pageNumber"></span> / <span class="totalPages"></span></div>',
                                                     'marginTop': 0.5, 'marginBottom': 0.6})
        with open(out, 'wb') as f:
            f.write(base64.b64decode(res['data']))
    finally:
        d.quit()
        os.unlink(tmp.name)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--model', required=True)
    ap.add_argument('--format', required=True)
    ap.add_argument('--out', required=True)
    a = ap.parse_args()
    M = json.load(open(a.model))
    M = clean_text(M)
    {'docx': render_docx, 'pptx': render_pptx, 'xlsx': render_xlsx, 'pdf': render_pdf}[a.format](M, a.out)
    print(json.dumps({'ok': True, 'out': a.out, 'bytes': os.path.getsize(a.out)}))


if __name__ == '__main__':
    main()
