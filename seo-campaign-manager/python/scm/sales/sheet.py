"""The optional sales / enquiry sheet: detect its columns, keep organic rows, join to landing pages. Nothing is guessed:
the columns used are reported, and a sheet that cannot be joined is reported as such."""
import os
import re

from scm.past.common import norm_path, r

PATTERNS = {
    "landing": r"landing|first[ _-]?page|entry[ _-]?page|page[ _-]?url|^url$|^page$|source[ _-]?url|form[ _-]?url",
    "source": r"^source$|medium|channel|utm[ _-]?source|lead[ _-]?source|traffic|how did you",
    "first_touch": r"first[ _-]?(touch|source|channel)",
    "last_touch": r"last[ _-]?(touch|source|channel)|closing[ _-]?(source|channel)",
    "date": r"date|created|timestamp|submitted|enquiry[ _-]?time|^time$",
    "outcome": r"status|stage|outcome|result|won|converted|sale[ _-]?status|deal[ _-]?status|closed|purchased|booked",
    "value": r"amount|value|revenue|price|deal[ _-]?size|order[ _-]?value|invoice",
}
ORGANIC = re.compile(r"organic|seo|google\s*/\s*organic|bing\s*/\s*organic|natural search", re.I)
WON = re.compile(r"^(won|closed[ _-]?won|sale|sold|converted|purchased|booked|delivered|paid|yes|true|1|customer)$", re.I)


def read_sheet(path):
    import pandas as pd
    ext = os.path.splitext(path)[1].lower()
    if ext in (".xlsx", ".xlsm", ".xls"):
        return pd.read_excel(path)
    try:
        return pd.read_csv(path)
    except UnicodeDecodeError:
        return pd.read_csv(path, encoding="latin-1")


def detect(columns):
    used = {}
    for role, rx in PATTERNS.items():
        for c in columns:
            if c in used.values():
                continue
            if re.search(rx, str(c).strip(), re.I):
                used[role] = c
                break
    return used


def analyse_sheet(info, known_pages):
    """→ {filename, rows, columns, columns_used, organic_rows, joinable, joined_rows, join_rate, by_page{page: {leads, sales, revenue}}, assisted, notes[]}"""
    import pandas as pd
    out = {"filename": info.get("filename") or os.path.basename(info.get("path") or ""), "rows": 0, "columns": [], "columns_used": {}, "organic_rows": None, "joinable": False,
           "joined_rows": 0, "join_rate": None, "by_page": {}, "assisted": None, "has_outcome": False, "has_value": False, "notes": []}
    try:
        df = read_sheet(info["path"])
    except Exception as e:
        out["notes"].append("The sales sheet could not be opened (%s) — it was not used." % str(e)[:160])
        return out
    df = df.dropna(how="all")
    out["rows"], out["columns"] = int(len(df)), [str(c) for c in df.columns][:40]
    used = detect(list(df.columns))
    out["columns_used"] = {k: str(v) for k, v in used.items()}
    if not len(df):
        out["notes"].append("The sales sheet has no rows.")
        return out
    src_col = used.get("source") or used.get("first_touch") or used.get("last_touch")
    if src_col is not None:
        org = df[df[src_col].astype(str).str.contains(ORGANIC)]
        out["organic_rows"] = int(len(org))
        out["notes"].append("Organic rows are those whose “%s” column mentions organic / SEO: %d of %d." % (src_col, len(org), len(df)))
    else:
        org = df
        out["notes"].append("The sheet has no source / channel column, so its rows cannot be limited to organic search — every row is counted, which overstates organic.")
    won = None
    if "outcome" in used:
        won = org[used["outcome"]].astype(str).str.strip().map(lambda v: bool(WON.match(v)))
        out["has_outcome"] = True
        out["notes"].append("A row counts as a sale when “%s” is one of: won, closed won, sale, sold, converted, purchased, booked, delivered, paid, customer, yes." % used["outcome"])
    else:
        out["notes"].append("No status / outcome column was found — the sheet gives lead counts only, not sales.")
    val = None
    if "value" in used:
        val = pd.to_numeric(org[used["value"]].astype(str).str.replace(r"[^0-9.\-]", "", regex=True), errors="coerce").fillna(0.0)
        out["has_value"] = True
    out["totals"] = {"leads": int(len(org)), "sales": int(won.sum()) if won is not None else None,
                     "revenue": r(float(val[won].sum() if won is not None else val.sum()), 2) if val is not None else None}
    if "first_touch" in used and "last_touch" in used:
        ft, lt = df[used["first_touch"]].astype(str), df[used["last_touch"]].astype(str)
        a = df[ft.str.contains(ORGANIC) & ~lt.str.contains(ORGANIC)]
        out["assisted"] = {"available": True, "basis": "observed", "source": "sales sheet", "organic_first_touch_closed_elsewhere": int(len(a)),
                           "closing_channels": [{"channel": k, "rows": int(v)} for k, v in a[used["last_touch"]].astype(str).value_counts().head(6).items()]}
    if "landing" not in used:
        out["notes"].append("No landing-page column was found (looked for: landing page, first page, entry page, page URL, URL) — the sheet cannot be joined to landing pages; only its totals are used.")
        return out
    pages = org[used["landing"]].astype(str).map(norm_path)
    known = set(known_pages)
    hit = pages.isin(known)
    out["joinable"] = bool(hit.any())
    out["joined_rows"], out["join_rate"] = int(hit.sum()), r(float(hit.mean()), 3) if len(pages) else None
    if not out["joinable"]:
        out["notes"].append("The “%s” column holds no value matching an organic landing page in GA4 — the sheet cannot be joined." % used["landing"])
        return out
    g = pd.DataFrame({"page": pages, "won": won if won is not None else False, "val": val if val is not None else 0.0})[hit.values]
    for page, x in g.groupby("page"):
        out["by_page"][page] = {"leads": int(len(x)), "sales": int(x["won"].sum()) if won is not None else None,
                                "revenue": r(float(x.loc[x["won"], "val"].sum() if won is not None else x["val"].sum()), 2) if val is not None else None}
    out["notes"].append("Joined on “%s” (normalised to the page path): %d of %d rows match an organic landing page." % (used["landing"], out["joined_rows"], len(pages)))
    if "date" in used:
        d = pd.to_datetime(org[used["date"]], errors="coerce")
        if d.notna().any():
            out["date_range"] = {"from": d.min().date().isoformat(), "to": d.max().date().isoformat(), "column": str(used["date"])}
    return out
