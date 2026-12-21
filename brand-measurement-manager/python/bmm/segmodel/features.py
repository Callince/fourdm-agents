"""Feature building for behavioural segments.

Two units of analysis:
  cell  — a group of similar visits: landing page x channel x device x city x campaign x part of week, summed over the
          period and weighted by its sessions. These are groups of visits, never individuals.
  user  — one pseudonymous user (only with the GA4 BigQuery export).

Scaling ("robust-standardised"): skewed measures are log-transformed, every continuous feature is clipped to its
1st-99th percentile, centred on the median and divided by IQR / 1.349 (an SD-equivalent), then clipped to +-4.
Category flags are centred on their weighted mean, divided by their weighted SD and multiplied by FLAG_WEIGHT so that
a flag never outweighs a behavioural measure.
"""
import re

FLAG_WEIGHT = 0.6
CLIP = 4.0
TIER1 = {"mumbai", "delhi", "new delhi", "bengaluru", "bangalore", "hyderabad", "chennai", "kolkata", "pune", "ahmedabad", "gurugram", "gurgaon", "noida"}
PAID_CHANNELS = {"Paid Search", "Paid Social", "Display", "Paid Video", "Cross-network", "Paid Shopping"}
PAID_RE = re.compile(r"(cpc|ppc|paid|paidsocial|paid_social|display|cpm|video)", re.I)
NOT_CAMPAIGN = {"", "(organic)", "(direct)", "(not set)", "(referral)", "(none)"}

CHANNEL_GROUPS = [
    ("organic_search", "Organic search", "from organic search"), ("paid_search", "Paid search", "from paid search"),
    ("paid_social", "Paid social", "from paid social"), ("direct", "Direct", "arriving direct"),
    ("organic_social", "Organic social", "from organic social"), ("referral", "Referral", "from referral sites"),
    ("email", "Email", "from email"), ("display_video", "Display and video", "from display and video ads"), ("other", "Other", "from other sources"),
]
CHANNEL_LABEL = {k: l for k, l, _ in CHANNEL_GROUPS}
PAGE_TYPES = [
    ("home", "Home page", "landing on the home page"), ("product", "Product pages", "landing on product pages"),
    ("pricing", "Pricing pages", "landing on pricing pages"), ("compare", "Comparison pages", "landing on comparison pages"),
    ("form", "Enquiry and booking pages", "landing on enquiry or booking pages"), ("locator", "Dealer and store pages", "landing on dealer or store pages"),
    ("article", "Articles and guides", "landing on articles and guides"), ("other", "Other pages", "landing on other pages"),
]
PAGE_LABEL = {k: l for k, l, _ in PAGE_TYPES}
INTENT_OF = {"home": "brand", "product": "consider", "pricing": "buy", "compare": "compare", "form": "buy", "locator": "buy", "article": "learn", "other": "learn"}


def channel_group(channel, source_medium=""):
    c, sm = str(channel or "").strip().lower(), str(source_medium or "").lower()
    if c == "organic search" or sm.endswith("/ organic"):
        return "organic_search"
    if c in ("paid search", "paid shopping") or re.search(r"/ (cpc|ppc)$", sm):
        return "paid_search"
    if c == "paid social" or "paid_social" in sm or "paidsocial" in sm:
        return "paid_social"
    if c == "direct" or sm.startswith("(direct)"):
        return "direct"
    if c == "organic social" or sm.endswith("/ social"):
        return "organic_social"
    if c == "referral" or sm.endswith("/ referral"):
        return "referral"
    if c == "email" or sm.endswith("/ email"):
        return "email"
    if c in ("display", "paid video", "cross-network", "organic video") or re.search(r"/ (display|video|cpm)$", sm):
        return "display_video"
    return "other"


def page_type_of(path, pages=None):
    """Page type from the crawled page map when it has the path, else from path rules (named in the gaps)."""
    p = str(path or "").split("?")[0].lower()
    hit = (pages or {}).get(p) or (pages or {}).get(p.rstrip("/") or "/")
    if hit:
        t = str(hit.get("page_type") or "").lower()
        if t in ("pricing", "compare", "form", "locator", "home", "product", "article"):
            return t
        if t in ("category",):
            return "product"
        if str(hit.get("intent") or "") == "buy":
            return "form" if hit.get("has_form") else "pricing"
        if t:
            return "other"
    if p in ("", "/"):
        return "home"
    if re.search(r"(test-?ride|book|enquir|contact|quote|apply|signup|sign-up|register|checkout|cart|demo|offer)", p):
        return "form"
    if re.search(r"(price|pricing|emi|finance|plans?)(/|$|-)", p):
        return "pricing"
    if re.search(r"(compare|comparison|-vs-)", p):
        return "compare"
    if re.search(r"(dealer|locator|store|showroom|branch)", p):
        return "locator"
    if re.search(r"(blog|guide|article|news|learn|technology|how-to|faq|charging|review|stories)", p):
        return "article"
    if p.count("/") <= 2:
        return "product"
    return "other"


def city_tier(city):
    c = str(city or "").strip().lower()
    if c in ("", "(not set)", "(other)", "unknown"):
        return "unknown"
    return "metro" if c in TIER1 else "other_city"


def _spec_cont(key, label, fmt, log=False):
    return {"key": key, "label": label, "kind": "cont", "fmt": fmt, "log": log}


def _spec_flag(key, label, phrase):
    return {"key": key, "label": label, "kind": "flag", "fmt": "pct", "phrase": phrase}


def build_cells(df, pages=None):
    """Daily GA4 rows -> one row per cell with its sums, dims and raw feature columns. Returns (units, specs, notes)."""
    import numpy as np
    import pandas as pd
    notes = []
    d = df.copy()
    for c in ("landing_page", "channel", "source_medium", "device", "city", "campaign"):
        if c not in d.columns:
            d[c] = ""
        d[c] = d[c].fillna("").astype(str)
    for c in ("sessions", "engaged_sessions", "users", "new_users", "views", "key_events", "engagement_seconds"):
        d[c] = pd.to_numeric(d[c], errors="coerce").fillna(0.0) if c in d.columns else 0.0
    dates = pd.to_datetime(d["date"])
    d["daypart"] = np.where(dates.dt.dayofweek >= 5, "weekend", "weekday")
    has_hour = "hour" in d.columns and pd.to_numeric(d["hour"], errors="coerce").notna().mean() > 0.8
    if has_hour:
        h = pd.to_numeric(d["hour"], errors="coerce")
        d["evening_s"] = np.where((h >= 18) & (h <= 23), d["sessions"], 0.0)
        d["work_s"] = np.where((h >= 9) & (h <= 17), d["sessions"], 0.0)
    else:
        notes.append("Hour of day is not in the GA4 pull, so the time profile is weekday against weekend only.")
    keys = ["landing_page", "channel", "device", "city", "campaign", "daypart"]
    sums = ["sessions", "engaged_sessions", "users", "new_users", "views", "key_events", "engagement_seconds"] + (["evening_s", "work_s"] if has_hour else [])
    agg = {c: "sum" for c in sums}
    agg["source_medium"] = "first"
    u = d.groupby(keys, as_index=False, sort=True).agg(agg)
    u = u[u["sessions"] > 0].reset_index(drop=True)
    s = u["sessions"].to_numpy(float)
    u["w"] = s
    u["conv_n"] = s
    u["conv_k"] = np.minimum(u["key_events"].to_numpy(float), s)
    u["channel_group"] = [channel_group(c, sm) for c, sm in zip(u["channel"], u["source_medium"])]
    u["page_type"] = [page_type_of(p, pages) for p in u["landing_page"]]
    u["city_tier"] = [city_tier(c) for c in u["city"]]
    u["paid"] = [(1.0 if (c in PAID_CHANNELS or PAID_RE.search(sm or "")) else 0.0) for c, sm in zip(u["channel"], u["source_medium"])]
    with np.errstate(divide="ignore", invalid="ignore"):
        u["f_engaged_rate"] = np.clip(u["engaged_sessions"] / s, 0, 1)
        u["f_secs"] = u["engagement_seconds"] / s
        u["f_views"] = u["views"] / s
        u["f_ker"] = u["conv_k"] / s
        nu = np.where(u["users"] > 0, u["new_users"] / u["users"].replace(0, np.nan), np.nan)
        u["f_new_share"] = np.clip(pd.Series(nu).fillna(pd.Series(nu).median() if np.isfinite(nu).any() else 0.5), 0, 1)
    specs = [
        _spec_cont("f_engaged_rate", "Engaged-session rate", "pct"),
        _spec_cont("f_secs", "Engagement time per session", "secs", log=True),
        _spec_cont("f_views", "Pages per session", "num", log=True),
        _spec_cont("f_ker", "Key-event rate", "pct2"),
        _spec_cont("f_new_share", "New-visitor share", "pct"),
    ]
    if has_hour:
        u["f_evening"] = u["evening_s"] / s
        u["f_work"] = u["work_s"] / s
        specs += [_spec_cont("f_evening", "Share of visits in the evening", "pct"), _spec_cont("f_work", "Share of visits in working hours", "pct")]
    u["f_weekend"] = (u["daypart"] == "weekend").astype(float)
    specs.append(_spec_flag("f_weekend", "Weekend visits", "at the weekend"))
    u["f_mobile"] = (u["device"].str.lower() == "mobile").astype(float)
    specs.append(_spec_flag("f_mobile", "Mobile visits", "on mobile"))
    u["f_paid"] = u["paid"]
    specs.append(_spec_flag("f_paid", "Paid traffic", "from paid media"))
    u["f_metro"] = (u["city_tier"] == "metro").astype(float)
    specs.append(_spec_flag("f_metro", "Metro cities", "in metro cities"))
    for k, label, phrase in CHANNEL_GROUPS:
        col = "f_ch_" + k
        u[col] = (u["channel_group"] == k).astype(float)
        if float((u[col] * s).sum()) / max(float(s.sum()), 1.0) >= 0.01:
            specs.append(_spec_flag(col, label, phrase))
    for k, label, phrase in PAGE_TYPES:
        col = "f_pt_" + k
        u[col] = (u["page_type"] == k).astype(float)
        if float((u[col] * s).sum()) / max(float(s.sum()), 1.0) >= 0.01:
            specs.append(_spec_flag(col, label, phrase))
    return u, specs, notes


def build_users(df):
    """ga4_users rows -> units (weight 1 each), specs, notes."""
    import numpy as np
    import pandas as pd
    notes = ["User-level rows have no landing page, so segments are profiled on behaviour, first source, device and city."]
    u = df.copy().reset_index(drop=True)
    for c in ("first_source_medium", "first_campaign", "device", "city"):
        if c not in u.columns:
            u[c] = ""
        u[c] = u[c].fillna("").astype(str)
    for c in ("sessions", "engaged_sessions", "engagement_seconds", "pages", "days_active", "key_events", "n_touch"):
        u[c] = pd.to_numeric(u[c], errors="coerce").fillna(0.0) if c in u.columns else 0.0
    conv = u["converted"] if "converted" in u.columns else (u["key_events"] > 0)
    u["converted"] = conv.astype(str).str.lower().isin(["true", "t", "1", "1.0"]).astype(float) if conv.dtype == object else conv.astype(float)
    u = u[u["sessions"] > 0].reset_index(drop=True)
    s = u["sessions"].to_numpy(float)
    u["w"] = 1.0
    u["conv_n"] = 1.0
    u["conv_k"] = u["converted"]
    u["channel"] = u["first_source_medium"]
    u["campaign"] = u["first_campaign"]
    u["channel_group"] = [channel_group("", sm) for sm in u["first_source_medium"]]
    u["city_tier"] = [city_tier(c) for c in u["city"]]
    u["paid"] = [1.0 if PAID_RE.search(sm or "") else 0.0 for sm in u["first_source_medium"]]
    u["f_sessions"] = s
    u["f_engaged_rate"] = np.clip(u["engaged_sessions"] / s, 0, 1)
    u["f_secs"] = u["engagement_seconds"] / s
    u["f_views"] = u["pages"] / s
    u["f_days"] = u["days_active"]
    u["f_key_events"] = u["key_events"]
    specs = [
        _spec_cont("f_sessions", "Sessions per user", "num", log=True), _spec_cont("f_engaged_rate", "Engaged-session rate", "pct"),
        _spec_cont("f_secs", "Engagement time per session", "secs", log=True), _spec_cont("f_views", "Pages per session", "num", log=True),
        _spec_cont("f_days", "Days active", "num", log=True), _spec_cont("f_key_events", "Key events per user", "num2", log=True),
    ]
    if float(u["n_touch"].sum()) > 0:
        u["f_touch"] = u["n_touch"]
        specs.append(_spec_cont("f_touch", "Touchpoints before the end of the window", "num", log=True))
    u["f_mobile"] = (u["device"].str.lower() == "mobile").astype(float)
    specs.append(_spec_flag("f_mobile", "Mobile users", "on mobile"))
    u["f_paid"] = u["paid"]
    specs.append(_spec_flag("f_paid", "First visit from paid media", "first arriving from paid media"))
    u["f_metro"] = (u["city_tier"] == "metro").astype(float)
    specs.append(_spec_flag("f_metro", "Metro cities", "in metro cities"))
    for k, label, phrase in CHANNEL_GROUPS:
        col = "f_ch_" + k
        u[col] = (u["channel_group"] == k).astype(float)
        if float(u[col].mean()) >= 0.01:
            specs.append(_spec_flag(col, label, "first arriving " + phrase))
    return u, specs, notes


def _wstats(x, w):
    import numpy as np
    sw = float(w.sum())
    if sw <= 0:
        return 0.0, 1.0
    m = float((x * w).sum() / sw)
    sd = float(np.sqrt(((x - m) ** 2 * w).sum() / sw))
    return m, sd


def fit_scaler(units, specs):
    """Fit the scaling parameters on the units; they are stored with the model and reused for the comparison period."""
    import numpy as np
    w = units["w"].to_numpy(float)
    out = []
    for sp in specs:
        x = units[sp["key"]].to_numpy(float)
        p = dict(sp)
        if sp["kind"] == "cont":
            t = np.log1p(np.maximum(x, 0)) if sp.get("log") else x
            lo, hi = (float(v) for v in np.quantile(t, [0.01, 0.99]))
            t = np.clip(t, lo, hi)
            q1, med, q3 = (float(v) for v in np.quantile(t, [0.25, 0.5, 0.75]))
            scale = (q3 - q1) / 1.349
            if scale <= 1e-9:
                scale = float(t.std()) or 1.0
            p.update({"lo": lo, "hi": hi, "center": med, "scale": scale})
        else:
            m, sd = _wstats(x, w)
            p.update({"center": m, "scale": sd if sd > 1e-9 else 1.0})
        # for the plain-words profile: overall weighted mean / sd on the raw scale
        m, sd = _wstats(x, w)
        p.update({"overall": m, "overall_sd": sd})
        out.append(p)
    return out


def transform(units, scaler):
    import numpy as np
    cols = []
    for p in scaler:
        x = units[p["key"]].to_numpy(float) if p["key"] in units.columns else np.zeros(len(units))
        if p["kind"] == "cont":
            t = np.log1p(np.maximum(x, 0)) if p.get("log") else x
            t = (np.clip(t, p["lo"], p["hi"]) - p["center"]) / p["scale"]
            cols.append(np.clip(t, -CLIP, CLIP))
        else:
            cols.append(np.clip((x - p["center"]) / p["scale"], -CLIP, CLIP) * FLAG_WEIGHT)
    return np.column_stack(cols) if cols else np.zeros((len(units), 0))
