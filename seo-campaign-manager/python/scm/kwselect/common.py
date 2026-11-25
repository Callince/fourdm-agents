"""Helpers shared by the Keywords slice (competitors, kwselect, analyser, serp, winprob). Pure code: no network, no model."""
import math, os, re

# Stated default click-through curve by organic position — used ONLY when the brand's own Search Console curve is
# not available, and always labelled basis = "assumed".
DEFAULT_CTR = {1: 0.28, 2: 0.155, 3: 0.11, 4: 0.08, 5: 0.065, 6: 0.05, 7: 0.04, 8: 0.032, 9: 0.027, 10: 0.023}

QUESTION = re.compile(r"^(how|what|which|why|when|where|who|is|are|can|does|do|should|will)\b")
TRANSACTIONAL = re.compile(r"\b(buy|price|prices|cost|book|booking|emi|loan|offer|offers|order|near me|showroom|dealer|dealers|test ride|on road|exchange|rent|quote|cheap|cheapest|discount)\b")
COMMERCIAL = re.compile(r"\b(best|top|vs|versus|review|reviews|compare|comparison|alternative|alternatives)\b")
CITATION = re.compile(r"\b(best|top \d+|top|dealers?|directory|list of|reviews?|vs|versus|comparison|alternatives?)\b")
LOCAL = re.compile(r"\b(near me|nearby|near)\b")


def read_csv(path, **kw):
    """Read a temp CSV written by ctx.csv and delete it. A missing / empty path gives an empty frame."""
    import pandas as pd
    if not path or not os.path.exists(path):
        return pd.DataFrame()
    try:
        df = pd.read_csv(path, keep_default_na=True, **kw)
    except Exception:
        df = pd.DataFrame()
    try:
        os.remove(path)
    except OSError:
        pass
    return df


def make_ctr(curve=None):
    """→ (fn(position) -> ctr, basis, note). `curve` = past.ctr_curve [{position, ctr, impressions}] measured on the
    brand's own Search Console data; otherwise the stated default curve (assumed)."""
    pts = {}
    for r in curve or []:
        try:
            p, c = int(round(float(r.get("position")))), float(r.get("ctr"))
        except (TypeError, ValueError, AttributeError):
            continue
        if 1 <= p <= 20 and 0 <= c <= 1 and math.isfinite(c):
            pts[p] = c
    if len([p for p in pts if p <= 10]) >= 5 and pts.get(1, 0) > 0:
        basis, note, table = "observed", "click-through curve measured on the brand's own Search Console data", pts
    else:
        basis, note, table = "assumed", "default click-through curve (assumed) - the brand's own Search Console curve was not available", dict(DEFAULT_CTR)
    known = sorted(table)

    def fn(pos):
        if pos is None:
            return 0.0
        try:
            pos = float(pos)
        except (TypeError, ValueError):
            return 0.0
        if not math.isfinite(pos) or pos < 1 or pos > 100:
            return 0.0
        p = int(round(pos))
        if p in table:
            return table[p]
        lower = [k for k in known if k < p]
        upper = [k for k in known if k > p]
        if lower and upper:
            a, b = lower[-1], upper[0]
            return table[a] + (table[b] - table[a]) * (p - a) / float(b - a)
        last = known[-1]
        return max(0.0005, table[last] * math.exp(-(p - last) / 9.0))
    return fn, basis, note


def is_brand(keyword, brand_terms):
    k = (keyword or "").lower()
    for b in brand_terms or []:
        b = (b or "").lower().strip()
        if b and re.search(r"(^|[^a-z0-9])%s([^a-z0-9]|$)" % re.escape(b), k):
            return True
    return False


def city_of(keyword, cities):
    k = (keyword or "").lower()
    for c in cities or []:
        c2 = (c or "").lower().strip()
        if c2 and re.search(r"(^|[^a-z0-9])%s([^a-z0-9]|$)" % re.escape(c2), k):
            return c
    return None


def intent_of(keyword, brand_terms=None, given=None):
    if given and str(given).lower() in ("transactional", "commercial", "informational", "navigational"):
        return str(given).lower()
    k = (keyword or "").lower()
    if is_brand(k, brand_terms) and not COMMERCIAL.search(k) and not TRANSACTIONAL.search(k):
        return "navigational"
    if TRANSACTIONAL.search(k):
        return "transactional"
    if COMMERCIAL.search(k):
        return "commercial"
    return "informational"


def assign_clusters(keywords, seeds=None, stored=None, brand_terms=None):
    """One cluster name per keyword, the same names every agent uses.
    seeds  = existing clusters from the past-performance agent (name -> example queries); they win.
    stored = {keyword: cluster} already saved with the rows (provider / demo); used as extra seeds."""
    from scm.cluster import cluster_keywords
    kws = sorted(set((k or "").strip().lower() for k in keywords if k and str(k).strip()))
    seeds2, member = {}, {}
    for name, ex in (seeds or {}).items():
        ex = [str(e).strip().lower() for e in (ex or []) if e and str(e).strip()]
        if name and ex:
            seeds2[str(name)] = ex
            for e in ex:
                member.setdefault(e, str(name))
    by_name = {}
    for k, c in (stored or {}).items():
        k = (k or "").strip().lower()
        if k and c and k not in member:
            by_name.setdefault(str(c), []).append(k)
    for name, ex in by_name.items():
        if name not in seeds2:
            seeds2[name] = ex[:40]
            for e in ex:
                member.setdefault(e, name)
        else:
            for e in ex:
                member.setdefault(e, name)
    out = {k: member[k] for k in kws if k in member}
    rest = [k for k in kws if k not in out]
    if rest:
        try:
            got = cluster_keywords(rest, seeds=seeds2 or None, brand_terms=brand_terms)
        except Exception:
            got = {}
        for k in rest:
            out[k] = got.get(k) or "other"
    return out


def page_type_of(url):
    """Page type read from the URL path alone. Returns "other" when the path does not say - never a guess."""
    u = (url or "").lower()
    if not u:
        return "other"
    path = re.sub(r"^https?://[^/]+", "", u).split("?")[0] or "/"
    if path in ("/", ""):
        return "home"
    if re.search(r"/(compare|comparison|comparisons|versus)(/|$|-)", path) or "-vs-" in path:
        return "comparison"
    if re.search(r"/(blog|blogs|guide|guides|news|article|articles|learn|magazine|stories|advice|resources)(/|$)", path):
        return "article"
    if re.search(r"/(dealer|dealers|store|stores|showroom|showrooms|location|locations|branches|near-me)(/|$)", path):
        return "location"
    if re.search(r"/(price|pricing|buy|book|test-ride|offers?|product|products|p|shop)(/|$)", path):
        return "product"
    if re.search(r"/(category|categories|c|collections?)(/|$)", path):
        return "category"
    if re.search(r"/(faq|faqs|help|support|service|services|tools?|calculator)(/|$)", path):
        return "service"
    if re.search(r"/(watch|video|videos)(/|$)", path):
        return "video"
    return "other"


def slugify(s):
    return re.sub(r"-+", "-", "".join(c if c.isalnum() else "-" for c in (s or "").lower())).strip("-")


def r(v, d=4):
    """Round for output; None / NaN stay None."""
    try:
        if v is None:
            return None
        f = float(v)
        return round(f, d) if math.isfinite(f) else None
    except (TypeError, ValueError):
        return None
