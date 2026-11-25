"""Shared vocabulary for the budget and benchmark engines: platform families, medium archetypes, objective types
and the HOUSE PLANNING PRIORS that stand in until the brand's own data replaces them.

Everything in PRIORS / AFFINITY / MIN_VIABLE is a house planning assumption — NOT a measurement and NOT a quote of
any published benchmark. Outputs that use them carry basis "assumed" and the note MARKET_NOTE.
"""
import re

MARKET_NOTE = "house planning assumption — replace with measured data"

# ───────────── platform families (brief label / ad_rows.platform → family) ─────────────
FAMILY_KEYWORDS = [
    ("meta", ["meta", "facebook", "instagram", "whatsapp"]),
    ("google", ["google", "youtube", "adwords", "pmax", "gdn"]),
    ("programmatic", ["programmatic", "dv360", "dv 360", "ttd", "trade desk", "ctv", "ott", "dsp", "hotstar", "jiocinema", "display & video"]),
    ("linkedin", ["linkedin"]),
    ("microsoft", ["bing", "microsoft"]),
    ("tiktok", ["tiktok"]),
    ("x", ["twitter", "x ads", "x (twitter)"]),
    ("snapchat", ["snap"]),
    ("pinterest", ["pinterest"]),
    ("amazon", ["amazon"]),
    ("reddit", ["reddit"]),
    ("quora", ["quora"]),
    ("flipkart", ["flipkart"]),
]


def family(platform):
    p = (platform or "").strip().lower().replace("_", " ")
    if p in ("x",):
        return "x"
    for fam, kws in FAMILY_KEYWORDS:
        if any(k in p for k in kws):
            return fam
    return p or "other"


# ───────────── medium archetypes ─────────────
# (archetype, keywords matched against "<platform> <sub>" lower-cased; first match wins — order matters)
ARCHETYPE_RULES = [
    ("whatsapp", ["whatsapp"]),
    ("lead_form", ["lead form", "instant form", "lead gen form", "lead ads", "leadgen"]),
    ("ctv", ["ctv", "ott", "connected tv", "hotstar", "jiocinema", "zee5", "sonyliv"]),
    ("shopping", ["shopping", "catalog", "catalogue", "sponsored product", "marketplace", "advantage+ shopping"]),
    ("pmax", ["performance max", "pmax", "advantage+", "smart campaign"]),
    ("local", ["maps", "local", "store visit", "gmb", "business profile"]),
    ("search", ["search", "rsa", "keyword", "bing"]),
    ("short_video", ["reel", "shorts", "tiktok", "story", "stories", "spotlight", "moj", "josh"]),
    ("video", ["youtube", "video", "demand gen", "in-stream", "instream", "bumper", "trueview"]),
    ("display", ["display", "gdn", "banner", "native", "discovery", "audience network", "programmatic"]),
    ("messaging", ["message", "messenger", "conversation", "inmail", "dm "]),
    ("social_feed", ["feed", "facebook", "instagram", "meta", "linkedin", "twitter", "sponsored content", "carousel", "pinterest", "snap", "reddit", "quora", "x "]),
]

STAGE = {
    "search": "lower", "lead_form": "lower", "whatsapp": "lower", "shopping": "lower", "local": "lower", "pmax": "lower", "messaging": "lower",
    "social_feed": "mid", "short_video": "mid", "display": "mid",
    "video": "upper", "ctv": "upper",
    "other": "mid",
}
ARCHETYPE_LABEL = {
    "search": "Search", "lead_form": "Native lead form", "whatsapp": "Click-to-WhatsApp", "shopping": "Shopping / catalogue", "local": "Maps / local",
    "pmax": "Automated cross-network (PMax-type)", "messaging": "Messaging", "social_feed": "Social feed", "short_video": "Short video",
    "display": "Display / native", "video": "Online video", "ctv": "Connected TV / OTT", "other": "Other",
}


def archetype(platform, sub=""):
    text = " %s %s " % ((platform or "").lower().replace("_", " "), (sub or "").lower())
    sub_l = " %s " % (sub or "").lower()
    # the sub-placement decides first; the platform name is only the fallback
    for src in (sub_l, text):
        for arch, kws in ARCHETYPE_RULES:
            if any(k in src for k in kws):
                return arch
    return "other"


# ───────────── objective type ─────────────
OBJECTIVE_KEYWORDS = [
    ("lead_gen", ["lead", "enquir", "inquir", "test ride", "test-ride", "test drive", "booking", "sign-up", "signup", "sign up", "registration", "appointment", "demo request", "cpl", "form fill", "application", "admission", "site visit"]),
    ("sales", ["sale", "purchase", "revenue", "roas", "order", "transaction", "checkout", "e-commerce", "ecommerce", "cpa", "aov", "sell "]),
    ("traffic", ["traffic", "visit", "session", "click", "cpc", "footfall", "store visit"]),
    ("awareness", ["awareness", "reach", "recall", "consideration", "views", "brand lift", "salience", "launch awareness", "impression", "cpm"]),
]


def objective_type(text, objective_output=None):
    """(type, how). A structured objective-agent output wins when it names a type; else keywords in the brief text,
    weighted by where they first appear (the primary goal is normally stated first)."""
    o = objective_output or {}
    for k in ("type", "objective_type", "primary_type", "primary_objective", "primary_kpi", "kpi"):
        v = o.get(k) if isinstance(o, dict) else None
        if isinstance(v, dict):
            v = v.get("name") or v.get("type") or v.get("metric")
        if isinstance(v, str) and v.strip():
            vl = v.lower().replace("-", "_").replace(" ", "_")
            for t in ("lead_gen", "sales", "traffic", "awareness"):
                if t in vl or t.replace("_", "") in vl:
                    return t, "objective agent (%s)" % k
            for t, kws in OBJECTIVE_KEYWORDS:
                if any(kw.strip() in v.lower() for kw in kws):
                    return t, "objective agent (%s)" % k
    t = (text or "").lower()
    best, pos = None, 10 ** 9
    for typ, kws in OBJECTIVE_KEYWORDS:
        hits = [t.find(k) for k in kws if k in t]
        if hits and min(hits) < pos:
            best, pos = typ, min(hits)
    if best:
        return best, "keywords in the brief objective"
    return "lead_gen", "default — the objective text names no recognisable goal"


OUTCOME_LABEL = {"lead_gen": "lead", "sales": "conversion", "traffic": "click", "awareness": "thousand impressions"}
COST_METRIC = {"lead_gen": "cpl", "sales": "cpl", "traffic": "cpc", "awareness": "cpm"}

# ───────────── house planning priors (India, INR) ─────────────
# cpm in INR, ctr and cvr (click → lead/outcome) as fractions. ctr None = no click path worth planning on.
PRIORS = {
    "search":      {"cpm": 900.0, "ctr": 0.045, "cvr": 0.060},
    "pmax":        {"cpm": 260.0, "ctr": 0.012, "cvr": 0.035},
    "shopping":    {"cpm": 320.0, "ctr": 0.010, "cvr": 0.025},
    "local":       {"cpm": 400.0, "ctr": 0.020, "cvr": 0.050},
    "lead_form":   {"cpm": 240.0, "ctr": 0.011, "cvr": 0.070},
    "whatsapp":    {"cpm": 210.0, "ctr": 0.012, "cvr": 0.080},
    "messaging":   {"cpm": 220.0, "ctr": 0.010, "cvr": 0.060},
    "social_feed": {"cpm": 190.0, "ctr": 0.010, "cvr": 0.022},
    "short_video": {"cpm": 140.0, "ctr": 0.006, "cvr": 0.012},
    "display":     {"cpm": 90.0,  "ctr": 0.004, "cvr": 0.008},
    "video":       {"cpm": 170.0, "ctr": 0.005, "cvr": 0.008},
    "ctv":         {"cpm": 450.0, "ctr": None,  "cvr": None},
    "other":       {"cpm": 200.0, "ctr": 0.008, "cvr": 0.015},
}
# family multipliers on CPM (assumed): professional and premium inventories cost more
FAMILY_CPM = {"linkedin": 4.0, "microsoft": 0.8, "x": 0.9, "amazon": 1.2, "pinterest": 0.9, "snapchat": 0.8, "tiktok": 0.9, "reddit": 0.8, "quora": 0.8}
# category multipliers (assumed): considered purchases convert fewer clicks and face richer auctions
CATEGORY_ADJ = {
    "auto":        {"cpm": 1.15, "cvr": 0.75},
    "realestate":  {"cpm": 1.30, "cvr": 0.55},
    "bfsi":        {"cpm": 1.35, "cvr": 0.70},
    "education":   {"cpm": 1.10, "cvr": 0.85},
    "jewellery":   {"cpm": 1.15, "cvr": 0.70},
    "electronics": {"cpm": 1.05, "cvr": 0.90},
    "travel":      {"cpm": 1.05, "cvr": 0.85},
    "fmcg":        {"cpm": 0.90, "cvr": 1.00},
    "fashion":     {"cpm": 0.95, "cvr": 1.05},
    "beauty":      {"cpm": 0.95, "cvr": 1.05},
    "ecommerce":   {"cpm": 1.00, "cvr": 1.00},
}
# media-cost index of a market relative to India (assumed, coarse) and static planning FX (units of currency per INR)
MARKET_INDEX = [(["united states", "usa", " us ", "canada"], 7.0), (["united kingdom", " uk ", "europe", "germany", "france", "australia"], 5.5),
                (["uae", "dubai", "saudi", "gcc", "qatar", "singapore"], 4.0), (["malaysia", "indonesia", "thailand", "vietnam", "philippines"], 1.4)]
FX_PER_INR = {"INR": 1.0, "USD": 1 / 84.0, "EUR": 1 / 91.0, "GBP": 1 / 107.0, "AED": 1 / 22.9}


def market_index(geography):
    g = " %s " % (geography or "").lower()
    if "india" in g:
        return 1.0, "India"
    for kws, idx in MARKET_INDEX:
        if any(k in g for k in kws):
            return idx, "non-India market (coarse cost index x%.1f — assumed)" % idx
    return 1.0, "India (geography not recognised — India costs assumed)"


def prior_for(arch, fam, tags, geography="", currency="INR"):
    """House prior for one medium in the brief's currency: {cpm, ctr, cvr, cpc, cpl} (None where there is no click path)."""
    p = dict(PRIORS.get(arch, PRIORS["other"]))
    cpm = p["cpm"] * FAMILY_CPM.get(fam, 1.0)
    cvr = p["cvr"]
    for t in tags:
        adj = CATEGORY_ADJ.get(t)
        if adj:
            cpm *= adj["cpm"]
            cvr = cvr * adj["cvr"] if cvr is not None else None
            break  # first matching category tag only — multipliers must not compound
    idx, market = market_index(geography)
    cpm *= idx * FX_PER_INR.get(currency, 1.0)
    ctr = p["ctr"]
    cpc = cpm / (1000.0 * ctr) if ctr else None
    cpl = cpc / cvr if (cpc is not None and cvr) else None
    return {"cpm": cpm, "ctr": ctr, "cvr": cvr, "cpc": cpc, "cpl": cpl, "market": market,
            "fx_note": None if currency == "INR" else ("converted from INR at a static planning rate — %s" % ("assumed" if currency in FX_PER_INR else "currency not in the FX table, INR figures shown unconverted"))}


# objective × archetype affinity (0-10, assumed): how much of a plan for that objective the archetype usually earns
AFFINITY = {
    "lead_gen":  {"search": 9, "lead_form": 9, "whatsapp": 6, "pmax": 7, "local": 4, "social_feed": 6, "short_video": 4, "display": 2, "video": 3, "ctv": 1.5, "shopping": 2, "messaging": 5, "other": 2},
    "sales":     {"search": 9, "shopping": 9, "pmax": 9, "social_feed": 6, "short_video": 4, "display": 3, "video": 3, "ctv": 1.5, "lead_form": 2, "whatsapp": 4, "local": 4, "messaging": 3, "other": 2},
    "traffic":   {"search": 8, "social_feed": 7, "short_video": 6, "display": 5, "pmax": 5, "video": 4, "ctv": 1, "lead_form": 1, "whatsapp": 3, "local": 5, "shopping": 5, "messaging": 2, "other": 3},
    "awareness": {"video": 9, "ctv": 8, "short_video": 9, "social_feed": 6, "display": 5, "search": 3, "pmax": 2, "lead_form": 1, "whatsapp": 1, "local": 2, "shopping": 1, "messaging": 1, "other": 3},
}
# guideline funnel split by objective (assumed) — a guide the plan is compared with, not a constraint
STAGE_GUIDE = {
    "lead_gen": {"upper": 0.15, "mid": 0.25, "lower": 0.60},
    "sales": {"upper": 0.15, "mid": 0.25, "lower": 0.60},
    "traffic": {"upper": 0.20, "mid": 0.45, "lower": 0.35},
    "awareness": {"upper": 0.60, "mid": 0.30, "lower": 0.10},
}
# learning-phase style minimums (assumed rules of thumb, stated in each warning)
MIN_VIABLE = {
    "meta": {"events_per_week": 50, "rule": "about 50 optimisation events per ad set per week to leave the learning phase"},
    "google": {"events_per_month": 30, "rule": "about 30 conversions a month for conversion-based smart bidding to stabilise"},
    "default": {"events_per_month": 30, "rule": "about 30 outcomes a month for automated bidding to learn"},
}
# CTV / premium video is bought against reach: a floor on monthly spend in INR (assumed)
MIN_MONTHLY_INR = {"ctv": 300000.0, "video": 100000.0}


def num(v):
    try:
        if v is None or isinstance(v, bool):
            return None
        f = float(v)
        return f if f == f and abs(f) != float("inf") else None
    except Exception:
        return None


_UNITS = {"cr": 1e7, "crore": 1e7, "crores": 1e7, "l": 1e5, "lac": 1e5, "lacs": 1e5, "lakh": 1e5, "lakhs": 1e5, "k": 1e3, "m": 1e6, "mn": 1e6, "million": 1e6}
_NUM = r"(\d(?:[\d,]*\d)?(?:\.\d+)?)\s*(crores?|cr|lakhs?|lacs?|l|k|mn|million|m)?\b"


def _amount(m):
    n = float(m.group(1).replace(",", ""))
    return n * _UNITS.get((m.group(2) or "").lower(), 1.0)


def parse_targets(text):
    """Pull the stated targets out of the objective text in code: '6,000 qualified test-ride leads', 'CPL under ₹750'.
    Returns {leads, cpl, cpa, roas, uplift_pct, found[]} — a key is None when the text does not state it."""
    t = text or ""
    out = {"leads": None, "cpl": None, "roas": None, "found": []}
    lead_words = r"(?:qualified\s+|new\s+|test[- ]ride\s+|test[- ]drive\s+|sales\s+|marketing\s+|[a-z\-]+\s+){0,3}(leads?|enquir(?:y|ies)|inquir(?:y|ies)|bookings?|sign[- ]?ups?|registrations?|orders?|purchases?|conversions?|applications?|admissions?|test[- ]rides?|test[- ]drives?|appointments?|installs?)"
    m = re.search(_NUM + r"\s+" + lead_words, t, re.I)
    if m:
        out["leads"] = _amount(m)
        out["found"].append("%s %s" % (m.group(1) + (m.group(2) or ""), m.group(3)))
    m = re.search(r"\b(cpl|cpa|cost per (?:lead|acquisition|enquiry|booking|order|conversion))\b[^.\d]{0,30}?(?:₹|rs\.?|inr|\$|usd|aed|£|€)?\s*" + _NUM, t, re.I)
    if not m:
        m2 = re.search(r"(?:₹|rs\.?|inr|\$|usd|aed|£|€)\s*" + _NUM + r"\s*(?:per lead|per enquiry|per booking|per conversion|cpl|cpa|a lead)", t, re.I)
        if m2:
            out["cpl"] = _amount(m2)
            out["found"].append("cost per outcome %s" % m2.group(1))
    else:
        mm = re.search(_NUM, t[m.end(1):], re.I)
        if mm:
            out["cpl"] = _amount(mm)
            out["found"].append("%s %s" % (m.group(1).upper() if len(m.group(1)) <= 3 else m.group(1), mm.group(1) + (mm.group(2) or "")))
    m = re.search(r"\broas\b[^.\d]{0,20}(\d+(?:\.\d+)?)\s*x?", t, re.I) or re.search(r"(\d+(?:\.\d+)?)\s*x\s+roas", t, re.I)
    if m:
        out["roas"] = float(m.group(1))
        out["found"].append("ROAS %s" % m.group(1))
    return out
