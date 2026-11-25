#!/usr/bin/env python3
"""Tables out of an uploaded influencer database, whatever the format.

  .xlsx/.xlsm/.xls  every sheet; the header row is FOUND (first row with ≥ 2
                    text cells among the first 15), not assumed to be row 1
  .csv/.tsv/.txt    delimiter sniffed (comma, semicolon, tab, pipe)
  .json             a list of objects, or the first list found inside an object
  .docx             every table in the document
  .pptx             every table on every slide
  .pdf              text only (tables in PDFs are left to the model reading the text)
Also returns the document's plain text, so the importer can fall back to
reading it when there is no table.

usage: table.py --file PATH --out OUT.json
→ {"tables":[{"name","columns":[…],"rows":[[…]],"total":n}], "text":"…", "kind":"xlsx"}
"""
import argparse, csv, io, json, os


def norm(v):
    if v is None:
        return ''
    if isinstance(v, float) and v.is_integer():
        v = int(v)
    return str(v).strip()


def with_header(name, grid):
    grid = [[norm(c) for c in r] for r in grid if any(norm(c) for c in r)]
    if not grid:
        return None
    h = 0
    for i, r in enumerate(grid[:15]):
        texty = [c for c in r if c and not c.replace(',', '').replace('.', '').isdigit()]
        if len(texty) >= 2:
            h = i
            break
    cols = grid[h]
    width = max(len(r) for r in grid)
    cols = [c or f'column {i + 1}' for i, c in enumerate(cols + [''] * (width - len(cols)))]
    rows = [r + [''] * (width - len(r)) for r in grid[h + 1:]]
    return {'name': name, 'columns': cols, 'rows': rows[:50000], 'total': len(rows)}


def xlsx(path):
    import openpyxl
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    out = []
    for ws in wb.worksheets:
        t = with_header(ws.title, [list(r) for r in ws.iter_rows(values_only=True)])
        if t:
            out.append(t)
    return out


def xls(path):
    import xlrd
    wb = xlrd.open_workbook(path)
    return [t for t in (with_header(s.name, [s.row_values(i) for i in range(s.nrows)]) for s in wb.sheets()) if t]


def delimited(path):
    raw = open(path, 'rb').read(30_000_000)
    for enc in ('utf-8-sig', 'utf-16', 'latin-1'):
        try:
            text = raw.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    # The delimiter that splits the most lines into the SAME number (≥ 2) of
    # columns wins — title lines and notes above the header do not fool it.
    from collections import Counter
    sample = [l for l in text.splitlines()[:400] if l.strip()]
    best, score = ',', -1
    for d in (',', ';', '\t', '|'):
        counts = Counter(len(r) for r in csv.reader(io.StringIO('\n'.join(sample)), delimiter=d) if len(r) >= 2)
        if counts:
            n, k = counts.most_common(1)[0]
            if k * 10 + n > score:
                best, score = d, k * 10 + n
    t = with_header(os.path.basename(path), list(csv.reader(io.StringIO(text), delimiter=best)))
    return ([t] if t and len(t['columns']) >= 2 else []), text


def jsonf(path):
    d = json.load(open(path, encoding='utf-8', errors='replace'))
    def first_list(x):
        if isinstance(x, list):
            return x
        if isinstance(x, dict):
            for v in x.values():
                r = first_list(v)
                if r:
                    return r
        return None
    lst = [o for o in (first_list(d) or []) if isinstance(o, dict)]
    if not lst:
        return [], json.dumps(d)[:200000]
    cols = []
    for o in lst[:500]:
        for k in o:
            if k not in cols:
                cols.append(k)
    rows = [[norm(json.dumps(o.get(k)) if isinstance(o.get(k), (dict, list)) else o.get(k)) for k in cols] for o in lst]
    return [{'name': os.path.basename(path), 'columns': cols, 'rows': rows[:50000], 'total': len(rows)}], ''


def docx(path):
    import docx as d
    doc = d.Document(path)
    tables = [t for t in (with_header(f'table {i + 1}', [[c.text for c in r.cells] for r in tb.rows]) for i, tb in enumerate(doc.tables)) if t]
    return tables, '\n'.join(p.text for p in doc.paragraphs)


def pptx(path):
    from pptx import Presentation
    prs = Presentation(path)
    tables, text = [], []
    for si, s in enumerate(prs.slides, 1):
        for sh in s.shapes:
            if getattr(sh, 'has_table', False) and sh.has_table:
                t = with_header(f'slide {si}', [[c.text for c in r.cells] for r in sh.table.rows])
                if t:
                    tables.append(t)
            elif sh.has_text_frame:
                text.append(sh.text_frame.text)
    return tables, '\n'.join(text)


def pdf(path):
    from pypdf import PdfReader
    return [], '\n'.join((p.extract_text() or '') for p in PdfReader(path).pages)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--file', required=True)
    ap.add_argument('--out', required=True)
    a = ap.parse_args()
    ext = os.path.splitext(a.file)[1].lower().lstrip('.')
    tables, text = [], ''
    try:
        if ext in ('xlsx', 'xlsm'):
            tables = xlsx(a.file)
        elif ext == 'xls':
            tables = xls(a.file)
        elif ext in ('csv', 'tsv', 'txt', 'md'):
            tables, text = delimited(a.file)
        elif ext == 'json':
            tables, text = jsonf(a.file)
        elif ext == 'docx':
            tables, text = docx(a.file)
        elif ext == 'pptx':
            tables, text = pptx(a.file)
        elif ext == 'pdf':
            tables, text = pdf(a.file)
        else:
            text = open(a.file, 'rb').read(4_000_000).decode('utf-8', 'replace')
        res = {'tables': tables, 'text': text[:600000], 'kind': ext}
    except Exception as e:
        res = {'tables': [], 'text': '', 'kind': ext, 'error': f'{type(e).__name__}: {e}'}
    with open(a.out, 'w') as f:
        json.dump(res, f)
    print(json.dumps({'done': True, 'tables': len(res['tables'])}))


if __name__ == '__main__':
    main()
