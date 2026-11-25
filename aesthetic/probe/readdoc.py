#!/usr/bin/env python3
"""Read an uploaded brand guideline document.

A brand guideline is the one HARD constraint in this whole application: it says
which typeface, which colours, which logo rules the design must obey. So it is
parsed rather than summarised — the text comes out verbatim, and the typefaces
and colour values it names are extracted explicitly so the agents cannot
overlook them.

    readdoc.py --in guide.pdf --out guide.json

PDF (pypdf), DOCX (python-docx) and plain text are read directly. An image or a
PDF with no text layer returns `needsVision: true` and Aesthetic+ sends it to a
vision model instead.
"""
import argparse
import json
import os
import re
import sys

# Typeface names are hard to spot generically, so two signals are used: a
# labelled line ("Primary typeface: Söhne"), and a known-family match.
FONT_LABEL = re.compile(
    r'(?:primary|secondary|heading|headline|display|body|text|brand|corporate|accent|logo)?\s*'
    r'(?:type\s?face|typography|font(?:\s?family)?)[ \t]*[:\-–][ \t]*'
    r'([A-Z][\w\'\-]+(?:[ \t][A-Z0-9][\w\'\-]*){0,3})', re.I)
KNOWN_FONTS = ('Helvetica', 'Neue Haas', 'Arial', 'Futura', 'Avenir', 'Gotham', 'Proxima', 'Montserrat',
               'Poppins', 'Inter', 'Roboto', 'Open Sans', 'Lato', 'Source Sans', 'Work Sans', 'Nunito',
               'Raleway', 'Playfair', 'Merriweather', 'Georgia', 'Garamond', 'Baskerville', 'Didot',
               'Bodoni', 'Caslon', 'Times', 'Söhne', 'Sohne', 'Suisse', 'Graphik', 'Circular', 'Aktiv',
               'Founders', 'GT ', 'Söhne', 'Archivo', 'DM Sans', 'Space Grotesk', 'Satoshi', 'General Sans',
               'Clash', 'Cabinet', 'Switzer', 'Manrope', 'Outfit', 'Sora', 'Figtree', 'Instrument',
               'Libre', 'Fraunces', 'Recoleta', 'Canela', 'Tiempos', 'Untitled Sans', 'ABC ', 'Neue Montreal')
HEX = re.compile(r'#([0-9a-fA-F]{6})\b')
CMYK = re.compile(r'\bC[:\s]?(\d{1,3})\s*[/,]?\s*M[:\s]?(\d{1,3})\s*[/,]?\s*Y[:\s]?(\d{1,3})\s*[/,]?\s*K[:\s]?(\d{1,3})', re.I)
RGB = re.compile(r'\bR[:\s]?(\d{1,3})\s*[/,]?\s*G[:\s]?(\d{1,3})\s*[/,]?\s*B[:\s]?(\d{1,3})\b', re.I)
PANTONE = re.compile(r'\bPantone\s+([0-9]{2,4}\s?[CUPcup]{0,2})', re.I)


def read_pdf(path):
    from pypdf import PdfReader
    r = PdfReader(path)
    pages = []
    for p in r.pages:
        try:
            pages.append(p.extract_text() or '')
        except Exception:
            pages.append('')
    return '\n\n'.join(pages), len(r.pages)


def read_docx(path):
    import docx
    d = docx.Document(path)
    parts = [p.text for p in d.paragraphs]
    for t in d.tables:
        for row in t.rows:
            parts.append(' | '.join(c.text for c in row.cells))
    return '\n'.join(parts), len(d.paragraphs)


def extract(text):
    fonts, seen = [], set()
    for m in FONT_LABEL.finditer(text):
        name = ' '.join(m.group(1).split())[:40].strip(' .,-')
        if len(name) > 2 and name.lower() not in seen:
            seen.add(name.lower())
            fonts.append({'name': name, 'use': (m.group(0).split(':')[0] or '').strip()[:40], 'source': 'labelled'})
    for k in KNOWN_FONTS:
        if re.search(r'\b' + re.escape(k.strip()) + r'\b', text, re.I) and k.strip().lower() not in seen:
            seen.add(k.strip().lower())
            fonts.append({'name': k.strip(), 'use': '', 'source': 'named in the document'})
    colours, cseen = [], set()
    for m in HEX.finditer(text):
        h = '#' + m.group(1).lower()
        if h not in cseen:
            cseen.add(h)
            start = max(0, m.start() - 60)
            colours.append({'hex': h, 'context': ' '.join(text[start:m.start()].split())[-60:]})
    for m in RGB.finditer(text):
        try:
            h = '#%02x%02x%02x' % tuple(min(255, int(x)) for x in m.groups())
        except Exception:
            continue
        if h not in cseen:
            cseen.add(h)
            colours.append({'hex': h, 'context': 'from RGB ' + m.group(0)})
    cmyks = [{'cmyk': m.group(0)} for m in CMYK.finditer(text)][:20]
    pantones = sorted({m.group(0) for m in PANTONE.finditer(text)})[:20]
    rules = []
    for line in text.split('\n'):
        s = line.strip()
        if 20 < len(s) < 300 and re.search(r'\b(must|never|always|do not|don\'t|only|minimum|clear space|exclusion zone|at least|no smaller)\b', s, re.I):
            rules.append(s[:280])
    return {'fonts': fonts[:14], 'colours': colours[:40], 'cmyk': cmyks, 'pantone': pantones, 'rules': rules[:50]}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--in', dest='src', required=True)
    ap.add_argument('--out', required=True)
    args = ap.parse_args()
    ext = os.path.splitext(args.src)[1].lower()
    out = {'filename': os.path.basename(args.src), 'ext': ext, 'bytes': os.path.getsize(args.src)}
    try:
        if ext == '.pdf':
            text, pages = read_pdf(args.src)
            out['pages'] = pages
        elif ext in ('.docx', '.doc'):
            text, pages = read_docx(args.src)
            out['pages'] = pages
        elif ext in ('.txt', '.md', '.rtf'):
            text = open(args.src, encoding='utf-8', errors='replace').read()
            out['pages'] = 1
        elif ext in ('.png', '.jpg', '.jpeg', '.webp'):
            text = ''
            out['needsVision'] = True
        else:
            text = ''
            out['error'] = 'unsupported file type %s' % ext
        out['text'] = (text or '')[:400000]
        out['chars'] = len(out['text'])
        # A 60-page PDF that yields 200 characters is a deck of images.
        if ext == '.pdf' and out['chars'] < 200:
            out['needsVision'] = True
            out['note'] = 'This PDF has almost no text layer — it is a design document made of images.'
        out.update(extract(out['text']))
    except Exception as e:
        out['error'] = str(e)[:300]
        out.setdefault('text', '')
    with open(args.out, 'w', encoding='utf-8') as fh:
        json.dump(out, fh, ensure_ascii=False)
    print(json.dumps({'type': 'done', 'chars': out.get('chars', 0), 'fonts': len(out.get('fonts', [])),
                      'colours': len(out.get('colours', [])), 'needsVision': bool(out.get('needsVision'))}))
    return 0


if __name__ == '__main__':
    sys.exit(main())
