"""Shared pieces of the SEO achievements package: the input bundle, windows, deltas, position bands.

The server (src/server/measure/seo/index.ts) hands every command the same bundle — the "pack":

  period, compare, baseline, yoy          {from, to} inclusive ISO dates (compare / baseline / yoy may be null)
  compare_mode                            prev | yoy | none
  brief                                   {start, end}
  brand, brand_terms, currency, ads_currency
  paths                                   temp CSVs written by exportCsv (read once, then removed):
     site_daily   date, segment, clicks, impressions, position          seo_site_daily (one source)
     gsc_daily    date, is_brand, clicks, impressions, posw             gsc_rows, web search, summed per day
     gsc_dims     w, dim, key, clicks, impressions, posw                device / country, per window
     gsc_qp       w, query, page, is_brand, clicks, impressions, posw   query x page, per window (now | before | base)
     pages        w, page, clicks, impressions, posw                    page totals, per window
     page_first   page, first_click                                     first stored day a page earned a click
     page_daily   page, date, clicks, impressions, posw                 only the pages named in the work log
     ga4_daily    date, organic, sessions, engaged_sessions, key_events, revenue, new_users, users, leads
     ranks        keyword, date, position, url, source                  seo_rank_history (or the implicit GSC set)
     paid_terms   term, kind, is_brand, spend, clicks, cpc_min, cpc_max the brand's own Google Ads terms
  keywords, authority, ai, work, users, market, coverage, site_source, pages_source, implicit_keywords

Every figure is computed here from those rows. A ratio with a zero denominator is None, never 0.
"""
import datetime, math, os

from bmm.util import safe_div

BANDS = [("top3", "Top 3", 0.5, 3.5), ("p4_10", "4–10", 3.5, 10.5), ("p11_20", "11–20", 10.5, 20.5), ("p21_50", "21–50", 20.5, 50.5), ("p51_100", "51–100", 50.5, 100.5)]
NOT_RANKING = ("not_ranking", "Not ranking")
PAGE_ONE = 10.5
TOP3 = 3.5
SOURCE_ORDER = ["dataforseo", "import", "demo", "gsc"]      # a tracker reading beats a Search Console average
START_LOOKBACK = 28      # days before the period's first week a reading may date from and still describe the start
END_LOOKBACK = 27
MIN_DAYS_SIG = 14        # days on each side before a change gets a significance read

GRAIN_NOTE = ("Clicks, impressions and position are read from Search Console's site totals — the grain Google measures them at. "
              "Query rows are used only for splits, because Google hides rare queries and their sum undercounts. "
              "A Search Console position is an average over the searches where the site was shown, not a rank for every searcher.")


def d(v):
    """ISO string / date → date (None stays None)."""
    if v is None or v == "":
        return None
    if isinstance(v, datetime.datetime):
        return v.date()
    if isinstance(v, datetime.date):
        return v
    try:
        return datetime.date(*[int(x) for x in str(v)[:10].split("-")])
    except Exception:
        return None


def iso(v):
    return v.isoformat() if v else None


def win(p):
    """{from, to} → (date, date) or None."""
    if not p:
        return None
    a, b = d(p.get("from")), d(p.get("to"))
    return (a, b) if a and b and a <= b else None


def ndays(w):
    return (w[1] - w[0]).days + 1 if w else 0


def num(v):
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) else None


def delta(now, before):
    """The shared Delta shape: change is a fraction, None when either side is missing or the base is zero."""
    a, b = num(now), num(before)
    return {"now": a, "before": b, "change": (a - b) / abs(b) if a is not None and b is not None and b != 0 else None}


def band_of(pos):
    p = num(pos)
    if p is None or p < 0.5:
        return NOT_RANKING[0]
    for key, _label, lo, hi in BANDS:
        if lo <= p < hi:
            return key
    return NOT_RANKING[0]


def fmt_day(v):
    x = d(v)
    return "%d %s %d" % (x.day, x.strftime("%b"), x.year) if x else ""


def fmt_int(v):
    """Indian digit grouping, as the app prints counts (12,40,000)."""
    n = num(v)
    if n is None:
        return "—"
    n = int(round(n))
    s, neg = str(abs(n)), n < 0
    if len(s) > 3:
        head, tail = s[:-3], s[-3:]
        parts = []
        while len(head) > 2:
            parts.insert(0, head[-2:])
            head = head[:-2]
        if head:
            parts.insert(0, head)
        s = ",".join(parts + [tail])
    return ("-" if neg else "") + s


def fmt_pct(v, digits=1):
    n = num(v)
    return "—" if n is None else ("%+.*f%%" % (digits, n * 100))


class Pack(object):
    """The bundle, with each CSV read once (pandas) and removed."""

    def __init__(self, inp):
        self.inp = inp or {}
        self.period = win(self.inp.get("period"))
        self.compare = win(self.inp.get("compare"))
        self.baseline = win(self.inp.get("baseline"))
        self.yoy = win(self.inp.get("yoy"))
        self.compare_mode = self.inp.get("compare_mode") or "none"
        self.brand = self.inp.get("brand") or "the brand"
        self.currency = self.inp.get("currency") or "INR"
        self._frames = {}
        if not self.period:
            raise ValueError("the bundle carries no period")

    COLS = {
        "site_daily": ["date", "segment", "clicks", "impressions", "position"],
        "gsc_daily": ["date", "is_brand", "clicks", "impressions", "posw"],
        "gsc_dims": ["w", "dim", "key", "clicks", "impressions", "posw"],
        "gsc_qp": ["w", "query", "page", "is_brand", "clicks", "impressions", "posw"],
        "pages": ["w", "page", "clicks", "impressions", "posw"],
        "page_first": ["page", "first_click"],
        "page_daily": ["page", "date", "clicks", "impressions", "posw"],
        "ga4_daily": ["date", "organic", "sessions", "engaged_sessions", "key_events", "revenue", "new_users", "users", "leads"],
        "ranks": ["keyword", "date", "position", "url", "source"],
        "paid_terms": ["term", "kind", "is_brand", "spend", "clicks", "cpc_min", "cpc_max"],
    }
    TEXT = {"segment", "w", "dim", "key", "query", "page", "keyword", "url", "source", "term", "kind"}

    def frame(self, name):
        """The named table as a DataFrame (empty, with its columns, when the server sent none)."""
        if name in self._frames:
            return self._frames[name]
        import pandas as pd
        cols = self.COLS[name]
        rows = self.inp.get(name)
        path = (self.inp.get("paths") or {}).get(name)
        df = None
        if isinstance(rows, list):
            df = pd.DataFrame(rows)
        elif path and os.path.exists(path):
            try:
                if os.path.getsize(path) > 2:
                    df = pd.read_csv(path, dtype={c: str for c in cols if c in self.TEXT}, keep_default_na=False, na_values=[""])
            finally:
                if not self.inp.get("keep_files"):
                    try:
                        os.remove(path)
                    except OSError:
                        pass
        if df is None or df.empty:
            df = pd.DataFrame({c: [] for c in cols})
        for c in cols:
            if c not in df.columns:
                df[c] = None
        for c in df.columns:
            if c in ("date", "first_click"):
                df[c] = pd.to_datetime(df[c], errors="coerce").dt.date
            elif c in self.TEXT:
                df[c] = df[c].fillna("").astype(str)
            elif c in cols:
                df[c] = pd.to_numeric(df[c], errors="coerce")
        self._frames[name] = df
        return df

    def cleanup(self):
        """Remove any CSV no block read."""
        if self.inp.get("keep_files"):
            return
        for name, path in (self.inp.get("paths") or {}).items():
            if name not in self._frames and path and os.path.exists(path):
                try:
                    os.remove(path)
                except OSError:
                    pass

    # ── site-level daily series: the authoritative grain, else the query rows ──
    def daily(self):
        """→ (DataFrame[date, clicks, impressions, posw, brand_clicks, brand_impressions, non_brand_clicks,
        non_brand_impressions], meta{source, note, split}). One row per day that has data."""
        if "_daily" in self._frames:
            return self._frames["_daily"]
        import pandas as pd
        site, gsc = self.frame("site_daily"), self.frame("gsc_daily")
        g = pd.DataFrame({"date": [], "brand_clicks": [], "brand_impressions": [], "nb_clicks": [], "nb_impressions": [], "q_posw": []})
        if len(gsc):
            x = gsc.assign(b=gsc["is_brand"].fillna(0).astype(int))
            br = x[x["b"] == 1].groupby("date")[["clicks", "impressions"]].sum().rename(columns={"clicks": "brand_clicks", "impressions": "brand_impressions"})
            nb = x[x["b"] == 0].groupby("date")[["clicks", "impressions"]].sum().rename(columns={"clicks": "nb_clicks", "impressions": "nb_impressions"})
            pw = x.groupby("date")[["posw"]].sum().rename(columns={"posw": "q_posw"})
            g = br.join(nb, how="outer").join(pw, how="outer").fillna(0.0).reset_index()
        tot = site[site["segment"] == "total"] if len(site) else site
        if len(tot):
            t = tot.groupby("date").agg(clicks=("clicks", "sum"), impressions=("impressions", "sum"), position=("position", "mean")).reset_index()
            t["posw"] = t["position"] * t["impressions"]
            segs = set(site["segment"].unique())
            if "brand" in segs and "non_brand" in segs:
                b = site[site["segment"] == "brand"].groupby("date")[["clicks", "impressions"]].sum().rename(columns={"clicks": "brand_clicks", "impressions": "brand_impressions"})
                n = site[site["segment"] == "non_brand"].groupby("date")[["clicks", "impressions"]].sum().rename(columns={"clicks": "non_brand_clicks", "impressions": "non_brand_impressions"})
                out = t.set_index("date").join(b).join(n).reset_index()
                # the two segments are made to add up to the site total: what neither segment carries is non-brand
                out["brand_clicks"] = out["brand_clicks"].fillna(0.0).clip(upper=out["clicks"])
                out["brand_impressions"] = out["brand_impressions"].fillna(0.0).clip(upper=out["impressions"])
                out["non_brand_clicks"] = out["clicks"] - out["brand_clicks"]
                out["non_brand_impressions"] = out["impressions"] - out["brand_impressions"]
                split = "site totals by segment"
            else:
                out = t.merge(g[["date", "brand_clicks", "brand_impressions"]], on="date", how="left")
                out["brand_clicks"] = out["brand_clicks"].fillna(0.0).clip(upper=out["clicks"])
                out["brand_impressions"] = out["brand_impressions"].fillna(0.0).clip(upper=out["impressions"])
                out["non_brand_clicks"] = out["clicks"] - out["brand_clicks"]
                out["non_brand_impressions"] = out["impressions"] - out["brand_impressions"]
                split = "brand = listed brand queries; non-brand = site total minus brand (so it includes the queries Google hides)"
            meta = {"source": "site_totals", "label": "Search Console site totals", "note": GRAIN_NOTE, "split": split}
        elif len(g):
            out = g.rename(columns={"nb_clicks": "non_brand_clicks", "nb_impressions": "non_brand_impressions", "q_posw": "posw"})
            out["clicks"] = out["brand_clicks"] + out["non_brand_clicks"]
            out["impressions"] = out["brand_impressions"] + out["non_brand_impressions"]
            meta = {"source": "query_rows", "label": "from query rows — undercounts rare queries",
                    "note": "Site totals are not stored yet, so these figures are the sum of Search Console's query rows. Google hides rare queries, so the true totals are higher. They are replaced by the site totals after the next data refresh.",
                    "split": "brand and non-brand by the brief's brand terms, on query rows"}
        else:
            out = pd.DataFrame({c: [] for c in ["date", "clicks", "impressions", "posw", "brand_clicks", "brand_impressions", "non_brand_clicks", "non_brand_impressions"]})
            meta = {"source": "none", "label": "no Search Console data", "note": "", "split": ""}
        out = out[["date", "clicks", "impressions", "posw", "brand_clicks", "brand_impressions", "non_brand_clicks", "non_brand_impressions"]].sort_values("date").reset_index(drop=True)
        self._frames["_daily"] = (out, meta)
        return self._frames["_daily"]

    def daily_in(self, w):
        df, _ = self.daily()
        if not w or not len(df):
            return df.iloc[0:0]
        return df[(df["date"] >= w[0]) & (df["date"] <= w[1])]

    def coverage_line(self, what, key):
        """A gap sentence naming the dates that exist, for a period with no rows. key: gsc | ga4 (the bundle's coverage dates)."""
        cov = self.inp.get("coverage") or {}
        lo, hi = cov.get(key + "_from"), cov.get(key + "_to")
        if key == "gsc" and cov.get("site_from"):
            lo, hi = min(lo or cov["site_from"], cov["site_from"]), max(hi or cov["site_to"], cov["site_to"])
        if not lo or not hi:
            return "%s: nothing is stored for this brand yet. Connect the account and run Refresh data." % what
        return "%s: no rows between %s and %s. Data is stored from %s to %s — pick a period inside it." % (what, fmt_day(self.period[0]), fmt_day(self.period[1]), fmt_day(d(lo)), fmt_day(d(hi)))


def totals(df):
    """Sums of a daily slice → dict with ctr and impression-weighted position (None when not computable)."""
    if df is None or not len(df):
        return {"clicks": None, "impressions": None, "ctr": None, "position": None, "brand_clicks": None, "brand_impressions": None, "non_brand_clicks": None, "non_brand_impressions": None, "days": 0}
    s = df[["clicks", "impressions", "posw", "brand_clicks", "brand_impressions", "non_brand_clicks", "non_brand_impressions"]].sum()
    return {"clicks": float(s["clicks"]), "impressions": float(s["impressions"]), "ctr": safe_div(s["clicks"], s["impressions"]), "position": safe_div(s["posw"], s["impressions"]),
            "brand_clicks": float(s["brand_clicks"]), "brand_impressions": float(s["brand_impressions"]), "non_brand_clicks": float(s["non_brand_clicks"]), "non_brand_impressions": float(s["non_brand_impressions"]),
            "days": int(df["date"].nunique())}


def sig(before, now, min_days=MIN_DAYS_SIG):
    """Day-level bootstrap of the relative change in the daily mean (bmm.stats.delta_ci). → a read with its verdict."""
    from bmm.stats import delta_ci
    a = [float(x) for x in before if x is not None and math.isfinite(float(x))]
    b = [float(x) for x in now if x is not None and math.isfinite(float(x))]
    out = {"n_now": len(b), "n_before": len(a), "delta": None, "low": None, "high": None, "significant": None, "verdict": "too little data"}
    if len(a) < min_days or len(b) < min_days:
        out["note"] = "Needs %d days on each side; has %d and %d." % (min_days, len(b), len(a))
        return out
    r = delta_ci(a, b, stat="mean", relative=True, n=1000)
    out.update(delta=r.get("delta"), low=r.get("low"), high=r.get("high"), significant=r.get("significant"))
    if r.get("significant") is None:
        out["verdict"] = "too little data"
    elif not r["significant"]:
        out["verdict"] = "not significant"
    else:
        out["verdict"] = "up" if (r.get("delta") or 0) > 0 else "down"
    return out
