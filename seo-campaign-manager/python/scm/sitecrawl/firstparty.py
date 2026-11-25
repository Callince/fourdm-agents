"""First-party joins shared by the on-page and architecture commands: Search Console page × query aggregates and
GA4 page aggregates onto crawl URLs, the site's own CTR-by-position curve, and keyword cannibalisation.
All figures are sums of stored rows (basis: observed)."""
import re

from scm.util import safe_div
from scm.sitecrawl.load import read_csv, norm_path


def brand_rx(brand_terms):
    terms = [re.escape(t.lower()) for t in (brand_terms or []) if t and t.strip()]
    return re.compile(r"(^|[^a-z0-9])(%s)([^a-z0-9]|$)" % "|".join(terms)) if terms else None


def load_gsc(path, brand_terms=None):
    """CSV columns: page, query, clicks, impressions, position, clicks_prev, impressions_prev → DataFrame with `path`, `brand`."""
    import pandas as pd
    df = read_csv(path)
    cols = ["page", "query", "clicks", "impressions", "position", "clicks_prev", "impressions_prev"]
    if df.empty or "page" not in df.columns:
        return pd.DataFrame(columns=cols + ["path", "brand"])
    for c in cols[2:]:
        df[c] = pd.to_numeric(df.get(c), errors="coerce").fillna(0.0) if c in df.columns else 0.0
    df["query"] = df["query"].fillna("").astype(str).str.lower().str.strip()
    from scm import relevance
    # A query with no direct link to the brand never becomes a target, an anchor or a gap: its text is blanked, so the
    # page keeps every click and impression it earned while the query itself can no longer be picked up downstream.
    _uniq = [q for q in df["query"].unique().tolist() if q]
    _bad = set(q for q in _uniq if not relevance.on_topic(q))
    if _bad:
        df.loc[df["query"].isin(_bad), "query"] = ""
    df["path"] = df["page"].fillna("").astype(str).map(norm_path)
    rx = brand_rx(brand_terms)
    df["brand"] = df["query"].map(lambda q: bool(rx.search(q))) if rx is not None else False
    return df


def load_ga4(path):
    """CSV columns: page_path, sessions, engagement_seconds, key_events, views → {path: {...}}"""
    import pandas as pd
    df = read_csv(path)
    if df.empty or "page_path" not in df.columns:
        return {}
    df["path"] = df["page_path"].fillna("").astype(str).map(norm_path)
    for c in ("sessions", "engagement_seconds", "key_events", "views"):
        df[c] = pd.to_numeric(df.get(c), errors="coerce").fillna(0.0) if c in df.columns else 0.0
    g = df.groupby("path")[["sessions", "engagement_seconds", "key_events", "views"]].sum()
    return {p: {"sessions": float(r.sessions), "avg_engagement_s": safe_div(r.engagement_seconds, r.sessions), "key_events": float(r.key_events), "views": float(r.views),
                "cvr": safe_div(r.key_events, r.sessions)} for p, r in g.iterrows()}


def ctr_curve(gsc):
    """The site's own non-brand CTR by rounded position 1–20: {pos: ctr}. Positions with under 200 impressions are left out."""
    if gsc.empty:
        return {}
    d = gsc[(~gsc["brand"]) & (gsc["impressions"] > 0) & (gsc["position"] > 0)].copy()
    if d.empty:
        return {}
    d["pos"] = d["position"].round().clip(1, 20).astype(int)
    g = d.groupby("pos")[["clicks", "impressions"]].sum()
    return {int(p): float(r.clicks / r.impressions) for p, r in g.iterrows() if r.impressions >= 200}


def expected_ctr(curve, pos):
    if not curve or pos is None:
        return None
    p = int(min(20, max(1, round(pos))))
    if p in curve:
        return curve[p]
    near = sorted(curve, key=lambda k: abs(k - p))
    return curve[near[0]] if near and abs(near[0] - p) <= 2 else None


def page_stats(gsc):
    """{path: {clicks, impressions, position, ctr, clicks_prev, impressions_prev, change, queries[{query, clicks, impressions, position}]}}"""
    out = {}
    if gsc.empty:
        return out
    for path, d in gsc.groupby("path"):
        imp = float(d["impressions"].sum())
        clicks, prev = float(d["clicks"].sum()), float(d["clicks_prev"].sum())
        top = d[d["query"] != ""].sort_values(["impressions", "clicks"], ascending=False).head(8)
        nb = d[~d["brand"]]
        out[path] = {"clicks": clicks, "impressions": imp, "position": safe_div(float((d["position"] * d["impressions"]).sum()), imp), "ctr": safe_div(clicks, imp),
                     "clicks_prev": prev, "impressions_prev": float(d["impressions_prev"].sum()), "change": safe_div(clicks - prev, prev),
                     "nb_impressions": float(nb["impressions"].sum()), "nb_clicks": float(nb["clicks"].sum()), "nb_position": safe_div(float((nb["position"] * nb["impressions"]).sum()), float(nb["impressions"].sum())),
                     "queries": [{"query": r.query, "clicks": float(r.clicks), "impressions": float(r.impressions), "position": round(float(r.position), 1), "brand": bool(r.brand)} for r in top.itertuples()]}
    return out


def cannibalisation(gsc, min_impressions=50, min_share=0.2, known_paths=None):
    """Non-brand queries where two or more of the brand's pages each take at least `min_share` of the impressions.
    → [{keyword, impressions, clicks, urls[{path, clicks, impressions, position, share}]}], biggest first."""
    out = []
    if gsc.empty:
        return out
    d = gsc[(~gsc["brand"]) & (gsc["impressions"] > 0) & (gsc["query"] != "")]
    if known_paths is not None:
        d = d[d["path"].isin(set(known_paths))]
    tot = d.groupby("query")["impressions"].sum()
    cand = tot[tot >= min_impressions].index
    d = d[d["query"].isin(cand)]
    for q, g in d.groupby("query"):
        t = float(g["impressions"].sum())
        g2 = g.groupby("path").agg(clicks=("clicks", "sum"), impressions=("impressions", "sum"), wpos=("position", lambda s: float((s * g.loc[s.index, "impressions"]).sum())))
        g2["share"] = g2["impressions"] / t
        g2 = g2[g2["share"] >= min_share]
        if len(g2) < 2:
            continue
        urls = [{"path": p, "clicks": float(r.clicks), "impressions": float(r.impressions), "position": round(safe_div(r.wpos, r.impressions) or 0, 1), "share": round(float(r.share), 3)}
                for p, r in g2.sort_values(["clicks", "impressions"], ascending=False).iterrows()]
        out.append({"keyword": q, "impressions": t, "clicks": float(g["clicks"].sum()), "urls": urls})
    out.sort(key=lambda x: -x["impressions"])
    return out


def toks(s):
    return set(t for t in re.findall(r"[a-z0-9]+", (s or "").lower()) if len(t) > 2 and t not in STOP)


STOP = set("the and for with from that this your you are our how what which why when does can best top near vs into out has have was were will not all any more most a an of in on to is it at by or be as".split())
