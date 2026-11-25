"""Read the stored crawl (a CSV export of crawl_pages written by ctx.csv) back into plain dicts.
Shared by the technical, on-page, architecture and international commands."""
import json
import os

JSON_COLS = ["headings", "hreflang", "schema_types", "schema_raw", "schema_errors", "links", "image_samples", "render_diff", "facts"]
INT_COLS = ["status", "depth", "word_count", "inlinks", "outlinks", "images", "images_missing_alt", "load_ms", "bytes"]
BOOL_COLS = ["is_own", "indexable"]
TEXT_COLS = ["url", "site", "page_type", "template", "title", "meta_description", "h1", "canonical", "robots", "text_excerpt", "redirect_to"]


def load_pages(path, keep=True):
    """→ [page dict]. JSON columns decoded, ints as int|None, booleans as bool, text as '' when empty.
    The temp file is removed unless keep=True."""
    import pandas as pd
    if not path or not os.path.exists(path):
        return []
    try:
        df = pd.read_csv(path, dtype=str, keep_default_na=False, na_values=[])
    except Exception:
        df = None
    finally:
        if not keep:
            try:
                os.remove(path)
            except OSError:
                pass
    if df is None or df.empty:
        return []
    out = []
    for row in df.to_dict(orient="records"):
        p = {}
        for c in TEXT_COLS:
            p[c] = row.get(c) or ""
        for c in INT_COLS:
            v = row.get(c)
            try:
                p[c] = int(float(v)) if v not in (None, "") else None
            except ValueError:
                p[c] = None
        for c in BOOL_COLS:
            p[c] = str(row.get(c)).lower() in ("true", "t", "1")
        for c in JSON_COLS:
            v = row.get(c)
            try:
                p[c] = json.loads(v) if v not in (None, "") else None
            except ValueError:
                p[c] = None
        p["facts"] = p["facts"] if isinstance(p["facts"], dict) else {}
        for c in ("headings", "hreflang", "schema_types", "schema_errors", "links", "image_samples"):
            p[c] = p[c] if isinstance(p[c], list) else []
        p["redirect_to"] = p["redirect_to"] or None
        out.append(p)
    return out


def read_csv(path, keep=False):
    """A plain tabular export (GSC / GA4 aggregates) → DataFrame; empty frame when the file is missing or empty."""
    import pandas as pd
    if not path or not os.path.exists(path):
        return pd.DataFrame()
    try:
        df = pd.read_csv(path)
    except Exception:
        df = pd.DataFrame()
    finally:
        if not keep:
            try:
                os.remove(path)
            except OSError:
                pass
    return df


def path_of(url):
    from urllib.parse import urlparse
    p = urlparse(url)
    return (p.path or "/") if p.scheme else (url or "/")


def norm_path(p):
    """Compare a GA4 page path / GSC page URL / crawl URL on the same footing: path only, no trailing slash, lower-case."""
    p = path_of(p or "/").split("?")[0].split("#")[0]
    p = p.rstrip("/").lower()
    return p or "/"


def rows_to_csv(rows, path):
    """Write crawl rows in the same CSV shape ctx.csv produces from crawl_pages (used by the tests and the demo check)."""
    import csv
    cols = TEXT_COLS + INT_COLS + BOOL_COLS + JSON_COLS
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(cols)
        for r in rows:
            w.writerow(["" if r.get(c) is None else (json.dumps(r[c]) if c in JSON_COLS else ("true" if r[c] else "false") if c in BOOL_COLS else r[c]) for c in cols])
    return path
