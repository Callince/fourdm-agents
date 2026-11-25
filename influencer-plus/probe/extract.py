#!/usr/bin/env python3
"""Text out of an uploaded campaign file: PDF, Word, PowerPoint, Excel, CSV, text.

usage: extract.py --file PATH --out OUT.json
Writes {"text": "...", "pages": n, "kind": "pdf", "chars": n}. Never executes
anything inside the file; macros and embedded objects are ignored.
"""
import argparse, csv, json, os, sys


def pdf(path):
    from pypdf import PdfReader
    r = PdfReader(path)
    return '\n'.join((p.extract_text() or '') for p in r.pages), len(r.pages)


def docx(path):
    import docx as d
    doc = d.Document(path)
    parts = [p.text for p in doc.paragraphs]
    for t in doc.tables:
        for row in t.rows:
            parts.append(' | '.join(c.text.strip() for c in row.cells))
    return '\n'.join(parts), None


def pptx(path):
    from pptx import Presentation
    prs = Presentation(path)
    out = []
    for i, s in enumerate(prs.slides, 1):
        out.append(f'--- slide {i}')
        for sh in s.shapes:
            if sh.has_text_frame:
                out.append(sh.text_frame.text)
            if getattr(sh, 'has_table', False) and sh.has_table:
                for row in sh.table.rows:
                    out.append(' | '.join(c.text for c in row.cells))
        if s.has_notes_slide:
            out.append('notes: ' + s.notes_slide.notes_text_frame.text)
    return '\n'.join(out), len(prs.slides)


def xlsx(path):
    import openpyxl
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    out = []
    for ws in wb.worksheets:
        out.append(f'--- sheet {ws.title}')
        for n, row in enumerate(ws.iter_rows(values_only=True)):
            if n > 2000:
                break
            vals = [str(v) for v in row if v is not None]
            if vals:
                out.append(' | '.join(vals))
    return '\n'.join(out), len(wb.worksheets)


def xls(path):
    import xlrd
    wb = xlrd.open_workbook(path)
    return '\n'.join(f'--- sheet {sh.name}\n' + '\n'.join(' | '.join(str(v) for v in sh.row_values(i) if v != '') for i in range(min(sh.nrows, 2000))) for sh in wb.sheets()), wb.nsheets


def text(path):
    with open(path, 'rb') as f:
        raw = f.read(4_000_000)
    for enc in ('utf-8', 'utf-16', 'latin-1'):
        try:
            return raw.decode(enc), None
        except UnicodeDecodeError:
            continue
    return '', None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--file', required=True)
    ap.add_argument('--out', required=True)
    a = ap.parse_args()
    ext = os.path.splitext(a.file)[1].lower().lstrip('.')
    fn = {'pdf': pdf, 'docx': docx, 'pptx': pptx, 'xlsx': xlsx, 'xlsm': xlsx, 'xls': xls}.get(ext, text)
    try:
        if ext == 'csv':
            with open(a.file, newline='', encoding='utf-8', errors='replace') as f:
                body = '\n'.join(' | '.join(r) for r in csv.reader(f))
            pages = None
        else:
            body, pages = fn(a.file)
        res = {'text': body[:400000], 'pages': pages, 'kind': ext or 'txt', 'chars': len(body)}
    except Exception as e:  # unreadable / encrypted file
        res = {'text': '', 'error': f'{type(e).__name__}: {e}', 'kind': ext}
    with open(a.out, 'w') as f:
        json.dump(res, f)
    print(json.dumps({'done': True, 'chars': res.get('chars', 0)}))


if __name__ == '__main__':
    main()
