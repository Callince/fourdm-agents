"""Every assumption the competitor spend estimate rests on, in one place, so it can be shown to
the user verbatim. None of these is a measurement. They are deliberately wide ranges.

Delivery per ad-day: how many impressions (or, for search, clicks) one live ad plausibly serves in
a day for a mid-sized advertiser. Ad libraries publish *that* an ad ran and for how long — never
how much it delivered — so this is the weakest link and is why every estimate is a range.
"""

# impressions per ad per live day (low, high); search uses clicks per ad per live day
DELIVERY = {
    "meta": {"unit": "impressions", "low": 1500, "high": 12000},
    "google:search": {"unit": "clicks", "low": 5, "high": 60},
    "google:youtube": {"unit": "impressions", "low": 2000, "high": 18000},
    "google:display": {"unit": "impressions", "low": 2500, "high": 20000},
    "google:shopping": {"unit": "clicks", "low": 5, "high": 50},
    "google:maps": {"unit": "clicks", "low": 4, "high": 40},
    "google": {"unit": "impressions", "low": 2000, "high": 15000},
    "linkedin": {"unit": "impressions", "low": 400, "high": 4000},
    "tiktok": {"unit": "impressions", "low": 2000, "high": 15000},
    "other": {"unit": "impressions", "low": 1000, "high": 10000},
}

# Category-agnostic cost assumptions used ONLY when the brand has no measured cost of its own for
# that platform. INR, India, 2025–26 auction levels for consumer categories; scaled by FX otherwise.
ASSUMED_COST_INR = {
    "meta": {"cpm": (90.0, 320.0), "cpc": (6.0, 28.0)},
    "google:search": {"cpm": (None, None), "cpc": (14.0, 85.0)},
    "google:youtube": {"cpm": (70.0, 260.0), "cpc": (8.0, 40.0)},
    "google:display": {"cpm": (35.0, 160.0), "cpc": (4.0, 22.0)},
    "google:shopping": {"cpm": (None, None), "cpc": (8.0, 45.0)},
    "google:maps": {"cpm": (None, None), "cpc": (12.0, 60.0)},
    "google": {"cpm": (60.0, 260.0), "cpc": (10.0, 60.0)},
    "linkedin": {"cpm": (550.0, 1800.0), "cpc": (90.0, 420.0)},
    "tiktok": {"cpm": (60.0, 240.0), "cpc": (5.0, 25.0)},
    "other": {"cpm": (60.0, 300.0), "cpc": (8.0, 50.0)},
}
# Conversion of the INR table for non-INR briefs = exchange rate × a market cost-level factor (auctions in
# USD/EUR/GBP markets clear at roughly 3–4× India's level). Coarse on purpose; rows using it are labelled "assumed".
FX_FROM_INR = {"INR": 1.0, "USD": 1 / 84.0 * 4.0, "EUR": 1 / 90.0 * 4.0, "GBP": 1 / 106.0 * 4.0, "AED": 1 / 23.0 * 3.0, "SGD": 1 / 62.0 * 4.0, "AUD": 1 / 55.0 * 4.0}

# How far a competitor's real cost may sit from the brand's own measured cost on the same platform.
OWN_ANCHOR_SPREAD = (0.7, 1.4)

LONG_RUN_DAYS = 60   # an ad kept live this long is treated as a "kept because it worked" proxy
SHORT_RUN_DAYS = 14  # an ad that ended inside this many days is treated as a "tested and dropped" proxy


def delivery_key(platform, medium):
    p = (platform or "").lower()
    m = (medium or "").lower()
    if p == "google":
        for k in ("search", "youtube", "display", "shopping", "maps"):
            if k in m:
                return "google:" + k
        return "google"
    return p if p in DELIVERY else "other"


def assumed_cost(key, currency):
    fx = FX_FROM_INR.get((currency or "INR").upper(), None)
    base = ASSUMED_COST_INR.get(key) or ASSUMED_COST_INR["other"]
    if fx is None:
        fx = 1.0
    sc = lambda t: (None if t[0] is None else t[0] * fx, None if t[1] is None else t[1] * fx)
    return {"cpm": sc(base["cpm"]), "cpc": sc(base["cpc"]), "fx_known": (currency or "INR").upper() in FX_FROM_INR}
