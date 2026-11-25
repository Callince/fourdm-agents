"""leads_ingest — read a leads database out of .xlsx / .csv / .docx / .pptx / .pdf, write a clean CSV, profile it.

Nothing here is guessed silently: which sheet / table was used, where the header row was found, how many lines of
a PDF could not be placed in the table, and every assumption (e.g. day-first dates) is returned in `source` / `warnings`.
"""
import datetime
import os
import re

from pcm.util import log
from .common import (clean_series, infer_kinds, is_na, mask, norm_columns, parse_dates, to_number, best_created_col)

LEAD_HEADER_RE = re.compile(r"(lead|name|email|mail|phone|mobile|status|stage|source|campaign|city|enquir|created|date|product|budget|qualif|outcome)", re.I)

TARGET_NAME_RE = re.compile(r"(status|stage|outcome|result|disposition|qualif|convert|conversion|(^|_)won(_|$)|label|target|(^|_)class(_|$)|quality|(^|_)closed(_|$)|(^|_)(sql|mql)(_|$)|interested|success|booked|purchased|enrol|admitted|is_customer)")
POS_RE = re.compile(r"\b(won|win|convert(ed)?|conversion|qualif(ied|y)|sale|sold|booked|booking|purchas\w*|success\w*|customer|closed[ _-]?won|deal|sql|hot|positive|good|paid|enrol\w*|admitted|admission|delivered|retail(ed)?)\b", re.I)
NEGATED_RE = re.compile(r"(\b(not|non|no|never)\b|^(un|dis|non)[a-z])", re.I)
NEG_RE = re.compile(r"\b(lost|loss|junk|spam|reject\w*|dead|invalid|fake|duplicate|dropp?ed|drop|cold|closed[ _-]?lost|negative|bad|dnd|wrong|cancel\w*|fail\w*|churn\w*|unqualified|disqualified|not interested)\b", re.I)
OPEN_RE = re.compile(r"\b(new|open|in[ _-]?progress|contacted|follow\w*|pending|working|nurtur\w*|attempt\w*|unknown|call ?back|assigned|untouched|wip|in[ _-]?process|on[ _-]?hold|hold|no response|ringing|rnr|warm|tbd|fresh|scheduled|visit planned|not (yet )?contacted|not reachable|unreachable)\b", re.I)


def classify_value(v):
    """Suggest what an outcome value means: positive / negative / open (outcome not known yet)."""
    s = str(v).strip()
    if s.lower() in ("yes", "y", "true", "1", "1.0"):
        return "positive"
    if s.lower() in ("no", "n", "false", "0", "0.0"):
        return "negative"
    if OPEN_RE.search(s):
        return "open"
    if POS_RE.search(s) and not NEGATED_RE.search(s):
        return "positive"
    if NEG_RE.search(s) or NEGATED_RE.search(s):
        return "negative"
    return "negative_guess"


# ───────────────────────── readers: every one returns a list of candidate tables ─────────────────────────

def _cell(v):
    if v is None:
        return None
    if isinstance(v, float):
        if v != v:
            return None
        if v.is_integer() and abs(v) < 1e15:
            return str(int(v))
        return repr(v)
    if isinstance(v, datetime.datetime):
        if v.hour == 0 and v.minute == 0 and v.second == 0:
            return v.strftime("%Y-%m-%d")
        return v.strftime("%Y-%m-%d %H:%M:%S")
    if isinstance(v, datetime.date):
        return v.isoformat()
    if isinstance(v, datetime.time):
        return v.strftime("%H:%M:%S")
    if isinstance(v, bool):
        return "Yes" if v else "No"
    s = str(v).replace(" ", " ").strip()
    return None if is_na(s) else s


def _read_excel(path):
    import pandas as pd
    ext = os.path.splitext(path)[1].lower()
    if ext == ".xls":
        try:
            import xlrd  # noqa: F401
        except Exception:
            raise ValueError("Old-format .xls workbooks can't be read here (the xlrd library is not installed). Save the file as .xlsx or .csv and upload it again.")
    sheets = pd.read_excel(path, sheet_name=None, header=None, dtype=object, engine=None if ext == ".xls" else "openpyxl")
    out = []
    for name, df in sheets.items():
        rows = [[_cell(v) for v in r] for r in df.itertuples(index=False, name=None)]
        out.append({"label": "sheet “%s”" % name, "rows": rows})
    return out, {"kind": "excel", "sheets": len(sheets)}


def _read_csv(path):
    import csv
    with open(path, "rb") as fh:
        raw = fh.read()
    text = None
    for enc in ("utf-8-sig", "utf-16", "cp1252", "latin-1"):
        try:
            text = raw.decode(enc)
            break
        except Exception:
            continue
    if text is None:
        raise ValueError("Couldn't decode this text file.")
    sample = text[:20000]
    try:
        dialect = csv.Sniffer().sniff(sample, delimiters=",;\t|")
        delim = dialect.delimiter
    except Exception:
        first = sample.split("\n", 1)[0]
        delim = max([",", ";", "\t", "|"], key=lambda d: first.count(d))
    rows = [[_cell(c) for c in r] for r in csv.reader(text.splitlines(), delimiter=delim)]
    return [{"label": "the file", "rows": rows}], {"kind": "csv", "delimiter": {"\t": "tab"}.get(delim, delim)}


def _group_tables(tables):
    """Tables that share a header (a table continued over pages / slides) are joined."""
    groups, order = {}, []
    for t in tables:
        rows = [r for r in t["rows"] if any(c is not None for c in r)]
        if len(rows) < 2:
            continue
        key = tuple((c or "").strip().lower() for c in rows[0])
        if key in groups:
            groups[key]["rows"].extend(rows[1:])
            groups[key]["parts"] += 1
        else:
            groups[key] = {"label": t["label"], "rows": list(rows), "parts": 1}
            order.append(key)
    out = []
    for k in order:
        g = groups[k]
        if g["parts"] > 1:
            g["label"] += " (+%d continuation table%s with the same header)" % (g["parts"] - 1, "" if g["parts"] == 2 else "s")
        out.append(g)
    return out


def _read_docx(path):
    import docx
    d = docx.Document(path)
    tables = []
    for i, t in enumerate(d.tables):
        rows = []
        for r in t.rows:
            cells, prev = [], None
            for c in r.cells:
                if c._tc is prev:          # horizontally merged cell repeats
                    continue
                prev = c._tc
                cells.append(_cell(c.text))
            rows.append(cells)
        tables.append({"label": "table %d" % (i + 1), "rows": rows})
    if not tables:
        n = sum(1 for p in d.paragraphs if p.text.strip())
        raise ValueError("No table found in this Word document (it has %d paragraphs of text). The leads must be in a table — or export them as .xlsx / .csv." % n)
    return _group_tables(tables), {"kind": "docx", "tables": len(tables)}


def _read_pptx(path):
    from pptx import Presentation
    prs = Presentation(path)
    tables = []

    def walk(shapes, slide_no):
        for sh in shapes:
            if getattr(sh, "shape_type", None) == 6 and hasattr(sh, "shapes"):   # group
                walk(sh.shapes, slide_no)
            elif getattr(sh, "has_table", False):
                rows = [[_cell(c.text) for c in r.cells] for r in sh.table.rows]
                tables.append({"label": "table on slide %d" % slide_no, "rows": rows})

    for i, slide in enumerate(prs.slides):
        walk(slide.shapes, i + 1)
    if not tables:
        raise ValueError("No table found on any of the %d slides. The leads must be in a PowerPoint table (not a picture of one) — or export them as .xlsx / .csv." % len(prs.slides))
    return _group_tables(tables), {"kind": "pptx", "slides": len(prs.slides), "tables": len(tables)}


def _split_line(line, mode):
    if mode == "pipe":
        parts = [p.strip() for p in line.strip().strip("|").split("|")]
    elif mode == "tab":
        parts = [p.strip() for p in line.split("\t")]
    elif mode == "comma":
        import csv
        parts = [p.strip() for p in next(csv.reader([line]))]
    else:
        parts = [p.strip() for p in re.split(r"\s{2,}", line.strip())]
    return [(_cell(p)) for p in parts]


def _read_pdf(path):
    from pypdf import PdfReader
    reader = PdfReader(path)
    lines = []
    for page in reader.pages:
        try:
            t = page.extract_text(extraction_mode="layout") or ""
        except Exception:
            t = page.extract_text() or ""
        lines.extend(l for l in t.splitlines() if l.strip())
    pages = len(reader.pages)
    if not lines:
        raise ValueError("This PDF has no text layer (%d page%s) — it is probably a scan or an image. No table can be extracted; export the leads as .xlsx / .csv instead." % (pages, "" if pages == 1 else "s"))
    best = None
    for mode in ("pipe", "tab", "comma", "spaces"):
        split = [_split_line(l, mode) for l in lines]
        counts = {}
        for r in split:
            if len(r) >= 3:
                counts[len(r)] = counts.get(len(r), 0) + 1
        if not counts:
            continue
        width, n = max(counts.items(), key=lambda kv: (kv[1], kv[0]))
        if best is None or n > best[0]:
            best = (n, width, mode, split)
    if best is None or best[0] < 4:
        raise ValueError("No extractable table in this PDF: %d lines of text were read from %d page%s, but they don't line up into columns (at least 3 columns and 3 data rows are needed). Export the leads as .xlsx / .csv instead." % (len(lines), pages, "" if pages == 1 else "s"))
    n, width, mode, split = best
    rows = [r for r in split if len(r) == width]
    skipped = len(lines) - len(rows)
    meta = {"kind": "pdf", "pages": pages, "lines": len(lines), "rows_matched": len(rows), "lines_skipped": skipped, "separator": mode, "columns": width}
    return [{"label": "the table reconstructed from PDF text", "rows": rows}], meta


READERS = {".xlsx": _read_excel, ".xlsm": _read_excel, ".xls": _read_excel, ".csv": _read_csv, ".tsv": _read_csv, ".txt": _read_csv,
           ".docx": _read_docx, ".pptx": _read_pptx, ".pdf": _read_pdf}


# ───────────────────────── header row + table choice ─────────────────────────

def _is_num(s):
    try:
        float(str(s).replace(",", ""))
        return True
    except Exception:
        return False


def find_header(rows):
    """Index of the header row within the first 50 rows, or None. A header is a row of distinct, mostly
    non-numeric labels that is about as wide as the rows below it."""
    limit = min(len(rows), 50)
    for i in range(limit):
        cells = [c for c in rows[i] if c is not None]
        if len(cells) < 2:
            continue
        below = [sum(1 for c in r if c is not None) for r in rows[i + 1:i + 21]]
        below = [b for b in below if b > 0]
        if not below:
            continue
        typical = sorted(below)[len(below) // 2]
        if len(cells) < max(2, 0.6 * typical):
            continue
        texty = sum(1 for c in cells if not _is_num(c)) / float(len(cells))
        distinct = len(set(c.lower() for c in cells)) / float(len(cells))
        if texty >= 0.8 and distinct >= 0.9:
            return i
    return None


def table_frame(rows):
    """rows (list of lists) → (DataFrame with normalised columns, header info)."""
    import pandas as pd
    rows = [list(r) for r in rows]
    h = find_header(rows)
    width = max((len(r) for r in rows), default=0)
    if h is None:
        header, data, found = [None] * width, rows, False
    else:
        header, data, found = rows[h], rows[h + 1:], True
    header = list(header) + [None] * (width - len(header))
    data = [list(r) + [None] * (width - len(r)) for r in data]
    df = pd.DataFrame(data, columns=range(width), dtype=object)
    keep = [j for j in range(width) if df[j].notna().any()]
    df = df[keep]
    originals = [header[j] if header[j] is not None else "" for j in keep]
    cols = norm_columns(originals)
    df.columns = cols
    df = df[df.notna().any(axis=1)]
    # a header repeated on every page / slide is not a lead
    hdr_l = [str(o).strip().lower() for o in originals]
    if found and len(df):
        rep = df.apply(lambda r: [("" if v is None else str(v).strip().lower()) for v in r.tolist()] == hdr_l, axis=1)
        df = df[~rep]
    df = df.reset_index(drop=True)
    for c in df.columns:
        df[c] = clean_series(df[c])
    return df, {"header_row": (h + 1) if found else None, "header_found": found, "originals": dict(zip(cols, [o or c for o, c in zip(originals, cols)]))}


def _score_table(df, info):
    if df.shape[0] < 1 or df.shape[1] < 2:
        return 0.0
    hits = sum(1 for o in info["originals"].values() if LEAD_HEADER_RE.search(str(o)))
    return df.shape[0] * min(df.shape[1], 40) * (1.0 + 0.5 * hits) * (1.0 if info["header_found"] else 0.5)


def load_table(path):
    """→ (DataFrame, source dict, warnings list). Used by ingest and by scoring uploads."""
    ext = os.path.splitext(path)[1].lower()
    if ext not in READERS:
        raise ValueError("Unsupported file type %r — upload .xlsx, .csv, .docx, .pptx or .pdf." % ext)
    if not os.path.exists(path):
        raise ValueError("File not found: %s" % os.path.basename(path))
    cands, meta = READERS[ext](path)
    scored = []
    for c in cands:
        df, info = table_frame(c["rows"])
        scored.append((_score_table(df, info), c["label"], df, info))
    scored.sort(key=lambda t: -t[0])
    if not scored or scored[0][0] <= 0:
        raise ValueError("No table with at least two columns and one row of data was found in this file.")
    _, label, df, info = scored[0]
    warnings = []
    source = dict(meta)
    source.update({"used": label, "header_row": info["header_row"], "originals": info["originals"],
                   "candidates": [{"label": l, "rows": int(d.shape[0]), "columns": int(d.shape[1]), "used": i == 0} for i, (s, l, d, _) in enumerate(scored)][:12]})
    if not info["header_found"]:
        warnings.append("No header row was recognised — columns are named col_1, col_2 … Add a first row with column names.")
    if meta["kind"] == "pdf":
        warnings.append("PDF tables are reconstructed from text positions (best effort): %d of %d text lines fitted the %d-column layout; %d did not (titles, wrapped cells or rows with blank cells) and were left out. Check the row count against the source — a spreadsheet export is more reliable."
                        % (meta["rows_matched"], meta["lines"], meta["columns"], meta["lines_skipped"]))
    if len(scored) > 1:
        warnings.append("%d tables/sheets were found; %s was used (the largest one that looks like a leads table)." % (len(scored), label))
    return df, source, warnings


# ───────────────────────── profile ─────────────────────────

def profile_frame(df):
    import pandas as pd
    n = int(len(df))
    kinds = infer_kinds(df)
    cols = []
    for c in df.columns:
        s = df[c]
        k = kinds[c]
        nn = s.dropna()
        col = {"name": c, "type": k["type"], "pii": k["pii"], "missing_pct": round(100.0 * (1 - len(nn) / float(n)), 2) if n else None,
               "cardinality": int(nn.nunique()), "examples": []}
        seen = []
        for v in nn.head(200).tolist():
            m = mask(v, k["pii"])
            if m is not None and m not in seen:
                seen.append(m)
            if len(seen) >= 3:
                break
        col["examples"] = seen
        if k["type"] == "numeric":
            x = to_number(nn).dropna()
            if len(x):
                col["stats"] = {"min": float(x.min()), "median": float(x.median()), "max": float(x.max()), "mean": float(x.mean())}
        elif k["type"] == "categorical":
            vc = nn.astype(str).value_counts().head(8)
            col["top"] = [{"value": str(i), "count": int(v)} for i, v in vc.items()]
        elif k["type"] == "datetime":
            dt, dayfirst = parse_dates(nn)
            dt = dt.dropna()
            if len(dt):
                col["range"] = {"from": dt.min().strftime("%Y-%m-%d"), "to": dt.max().strftime("%Y-%m-%d")}
                col["dayfirst"] = bool(dayfirst)
        cols.append(col)

    # candidate outcome columns
    targets = []
    for c in df.columns:
        k = kinds[c]
        if k["type"] in ("pii", "id", "empty", "datetime", "text"):
            continue
        nn = df[c].dropna().astype(str)
        nun = nn.nunique()
        if nun < 2 or nun > 15:
            continue
        vc = nn.value_counts()
        cls = {str(v): classify_value(v) for v in vc.index}
        has_pos = any(x == "positive" for x in cls.values())
        has_neg = any(x == "negative" for x in cls.values())
        score = 0.0
        if TARGET_NAME_RE.search(c):
            score += 3.0
        if has_pos and has_neg:
            score += 2.0
        elif has_pos:
            score += 1.0
        if nun <= 8:
            score += 1.0
        if len(nn) / float(max(n, 1)) >= 0.7:
            score += 0.5
        values = [{"value": str(v), "count": int(cnt), "share": round(cnt / float(len(nn)), 4), "suggest": cls[str(v)].replace("_guess", ""), "guess": cls[str(v)].endswith("_guess")} for v, cnt in vc.items()]
        targets.append({"column": c, "score": round(score, 2), "candidate": bool(TARGET_NAME_RE.search(c)) and nun <= 12, "values": values,
                        "positive": [v["value"] for v in values if v["suggest"] == "positive"],
                        "negative": [v["value"] for v in values if v["suggest"] == "negative"],
                        "open": [v["value"] for v in values if v["suggest"] == "open"],
                        "missing": int(n - len(nn))})
    targets.sort(key=lambda t: (not t["candidate"], -t["score"]))

    dup_rows = int(df.duplicated().sum())
    dups = {"exact_rows": dup_rows}
    for c in df.columns:
        if kinds[c]["pii"] in ("email", "phone"):
            nn = df[c].dropna().astype(str).str.lower()
            dups[c] = int(nn.duplicated().sum())
    created = best_created_col(df, kinds)
    date_range = None
    if created:
        dt, _ = parse_dates(df[created])
        dt = dt.dropna()
        if len(dt):
            date_range = {"column": created, "from": dt.min().strftime("%Y-%m-%d"), "to": dt.max().strftime("%Y-%m-%d"), "days": int((dt.max() - dt.min()).days)}
    type_counts = {}
    for c in cols:
        type_counts[c["type"]] = type_counts.get(c["type"], 0) + 1
    return {"rows": n, "n_columns": len(cols), "columns": cols, "targets": targets, "duplicates": dups, "date_range": date_range, "type_counts": type_counts}


def ingest(inp):
    path = inp.get("path")
    out_csv = inp.get("out_csv")
    if not path:
        raise ValueError("path is required")
    log("Reading %s" % os.path.basename(path))
    df, source, warnings = load_table(path)
    log("Found %s: %d rows × %d columns (header on row %s)" % (source["used"], df.shape[0], df.shape[1], source["header_row"] or "—"))
    prof = profile_frame(df)
    if not any(t["candidate"] for t in prof["targets"]):
        warnings.append("No outcome column was found (something like Status / Stage / Qualified with a handful of values). A classifier can only learn from leads whose result is recorded — add that column, or pick the right one manually.")
    if prof["targets"] and prof["targets"][0]["candidate"]:
        t = prof["targets"][0]
        log("Outcome column candidate: %s (%s)" % (t["column"], ", ".join("%s=%d" % (v["value"], v["count"]) for v in t["values"][:6])))
    if prof["duplicates"]["exact_rows"]:
        warnings.append("%d exact duplicate rows — they are removed before training." % prof["duplicates"]["exact_rows"])
    for c in prof["columns"]:
        if c["type"] == "datetime" and c.get("dayfirst"):
            warnings.append("Dates in “%s” were read day-first (dd/mm/yyyy)." % c["name"])
            break
    if out_csv:
        d = os.path.dirname(out_csv)
        if d:
            os.makedirs(d, exist_ok=True)
        df.to_csv(out_csv, index=False)
        log("Wrote normalised CSV (%d rows)" % len(df))
    prof.update({"source": source, "warnings": warnings, "file": os.path.basename(path), "csv": out_csv})
    return prof
