"""The demo brand's world — ONE deterministic source every slice's demo data derives from, so the ad accounts, GA4,
Search Console, the lead sheet, organic social and the competitor set all describe the same synthetic brand.

"Voltra Motors": electric scooters, objective LEADS (test-ride enquiries), INR. The audit window is the six full months
that ended last month; the six months before it are the brand's own history. Twelve ad campaigns, each with a designed
character the audit should find (`CAMPAIGNS[i]["expect"]`).

Everything here is synthetic and is only ever used for an audit with is_demo = true.
No randomness without a seed: the same call always returns the same value. Standard library only at module top.

What other slices use:
    window(start=None, end=None, today=None)  → the audit window, the history before it and the 12 month starts
    CAMPAIGNS / campaign(name_or_key)         → the twelve campaigns: structure, designed economics, GA4 and CRM behaviour
    active(c, date, w), params(c, date, w)    → is it live that day; the designed (noise-free) CPM / CTR / CVR … that day
    planned_spend(c, date, w)                 → designed spend that day (0 when not live)
    brand_lift(date, w)                       → multiplier on brand search demand from the awareness flights (adstock)
    SEARCH_TERMS, KEYWORDS, IMPRESSION_SHARE  → Google Ads search detail per campaign key
    GSC_QUERIES, SITE_PAGES, CHANNELS, SOCIAL → Search Console, site and organic-social definitions
    COMPETITORS                               → the five competitors of the demo brief
    rnd(*key), seed(*key)                     → deterministic uniform [0,1) / a 32-bit seed
"""
import datetime, hashlib, math

BRAND = "Voltra Motors"
DOMAIN = "voltramotors.example"
SITE = "https://" + DOMAIN
CATEGORY = "Electric two-wheelers (scooters)"
CURRENCY = "INR"
TIMEZONE = "Asia/Kolkata"
BRAND_TERMS = ["voltra", "voltra motors", "voltra s2", "voltra s1"]
CITIES = ["Bengaluru", "Chennai", "Hyderabad", "Pune", "Kochi"]
CITY_CODE = {"BLR": "Bengaluru", "CHN": "Chennai", "HYD": "Hyderabad", "PUN": "Pune", "KOC": "Kochi"}
ACCOUNTS = {
    "meta": {"id": "act_2026550017", "name": "Voltra Motors — Meta Ads (demo)"},
    "google_ads": {"id": "481-220-9917", "name": "Voltra Motors — Google Ads (demo)"},
}
GA4_PROPERTY = "properties/400000017"
GSC_SITE = "sc-domain:" + DOMAIN
KEY_EVENTS = ["generate_lead", "whatsapp_click", "click_to_call"]

# The brief's five competitors. `scale` = relative size of the public ad footprint (the brand itself = 1.0);
# `themes` = what their public ads lean on. Slice D derives the market stores from these.
COMPETITORS = [
    {"name": "Ather Energy", "domain": "atherenergy.com", "key": "atherenergy.com", "scale": 1.9, "themes": ["performance", "tech", "fast charging"], "ig": "atherenergy", "yt": "@AtherEnergy"},
    {"name": "Ola Electric", "domain": "olaelectric.com", "key": "olaelectric.com", "scale": 2.6, "themes": ["price", "festive offer", "range"], "ig": "olaelectric", "yt": "@OlaElectric"},
    {"name": "TVS iQube", "domain": "tvsmotor.com", "key": "tvsmotor.com", "scale": 1.5, "themes": ["trust", "family", "service network"], "ig": "tvsiqube", "yt": "@tvsmotorcompany"},
    {"name": "Bajaj Chetak", "domain": "chetak.com", "key": "chetak.com", "scale": 1.1, "themes": ["heritage", "build quality", "exchange offer"], "ig": "chetak_official", "yt": "@ChetakOfficial"},
    {"name": "Hero Vida", "domain": "vidaworld.com", "key": "vidaworld.com", "scale": 0.8, "themes": ["removable battery", "price", "test ride"], "ig": "vidadotworld", "yt": "@VidaWorld"},
]


# ───────────── determinism ─────────────
def _h(*key):
    return int(hashlib.sha256("|".join(str(k) for k in key).encode("utf8")).hexdigest()[:13], 16)


def rnd(*key):
    """Deterministic uniform in [0, 1) for a key."""
    return _h(*key) / float(16 ** 13)


def seed(*key):
    """Deterministic 32-bit seed for numpy generators."""
    return _h(*key) % (2 ** 32)


def iso(d):
    return d.isoformat()


def _date(v):
    if isinstance(v, datetime.datetime):
        return v.date()
    if isinstance(v, datetime.date):
        return v
    return datetime.date(*[int(x) for x in str(v)[:10].split("-")])


def _add_months(d, n):
    m = d.month - 1 + n
    return datetime.date(d.year + m // 12, m % 12 + 1, 1)


# ───────────── the window ─────────────
def window(start=None, end=None, today=None):
    """The audit window and its history. Pass the brief's start/end (the app does); otherwise it is derived from
    today (UTC) exactly as src/server/demo/brief.ts does: the six full months that ended last month."""
    if start and end:
        s, e = _date(start), _date(end)
    else:
        t = _date(today) if today else datetime.datetime.utcnow().date()
        e = datetime.date(t.year, t.month, 1) - datetime.timedelta(days=1)
        s = _add_months(datetime.date(e.year, e.month, 1), -5)
    hs = _add_months(datetime.date(s.year, s.month, 1), -6)
    he = s - datetime.timedelta(days=1)
    months, m = [], hs
    while m <= e:
        months.append(m)
        m = _add_months(m, 1)
    return {
        "start": s, "end": e, "history_start": hs, "history_end": he,
        "days": (e - s).days + 1, "history_days": (he - hs).days + 1, "total_days": (e - hs).days + 1,
        "months": months, "history_months": [x for x in months if x < s], "window_months": [x for x in months if x >= s],
    }


def in_window(d, w):
    return w["start"] <= d <= w["end"]


# ───────────── the twelve campaigns ─────────────
# Placement tuples: (label, share of spend, CPM factor, CTR factor). Ad set tuples: (name, audience, audience_type,
# share, cpm factor, cvr factor). Creative tuples: (name, format, headline, share, ctr factor, cvr factor).
# Economics are the WINDOW's designed means; `hist` multiplies them in the six months before (the brand's own benchmark).
# `ga4`: how the campaign shows up on site — campaign string as GA4 has it, how it ties back to the platform name
# (exact | normalised | unmatched), sessions per link click, engaged share, pages and seconds per session, share of
# sessions with a key event. `crm`: share of platform leads that reach the sheet, and how many are qualified / won.
_META, _GADS = "meta", "google_ads"
_FB_PS = "facebook / paid_social"
_IG_PS = "instagram / paid_social"
_G_CPC = "google / cpc"


def _adsets_exchange():
    cities = [("HYD", 0.52), ("PUN", 0.48)]
    auds = [("Broad-25-44", "broad"), ("Broad-18-24", "broad"), ("Int-TwoWheeler", "interest"), ("Int-Commuters", "interest"), ("Int-PetrolPrice", "interest"), ("LAL-5pc", "lookalike"), ("Broad-Women", "broad")]
    out = []
    for ci, (code, cs) in enumerate(cities):
        for ai, (a, t) in enumerate(auds):
            share = cs * (0.9 + 0.6 * rnd("exch-share", code, a)) / len(auds)
            out.append(("%s_%s" % (code, a), "%s · %s" % (CITY_CODE[code], a.replace("-", " ")), t, share, 0.9 + 0.25 * rnd("exch-cpm", code, a), 0.75 + 0.5 * rnd("exch-cvr", code, a)))
    return out


CAMPAIGNS = [
    {
        "key": "tofu_video", "name": "VM_TOFU_Awareness_S2-Launch-Video_Broad_IN-5Cities", "platform": _META, "ext_id": "120210000000101",
        "campaign_type": "social", "objective": "OUTCOME_AWARENESS", "funnel": "awareness", "audience_type": "broad", "geo": CITIES, "medium": "Meta",
        "schedule": "flights", "window_spend": 750000, "history_spend": 240000,
        "cpm": 58.0, "ctr": 0.0046, "link_ratio": 0.52, "cvr": 0.0, "view_rate": 0.36, "thru_rate": 0.115, "eng_rate": 0.014, "daily_freq": 1.32,
        "hist": {"cpm": 0.95},
        "placements": [("Instagram Reels", 0.46, 0.88, 1.1), ("Facebook Feed", 0.30, 1.18, 1.0), ("Instagram Stories", 0.24, 1.02, 0.8)],
        "adsets": [("Broad_18-34_5Cities", "All genders 18–34, five cities", "broad", 0.58, 0.96, 1.0), ("Broad_35-50_5Cities", "All genders 35–50, five cities", "broad", 0.42, 1.06, 1.0)],
        "creatives": [("S2-Launch-Film-30s", "video", "The Voltra S2 is here. 151 km on one charge.", 0.5, 1.1, 1.0), ("S2-Launch-Cutdown-15s", "video", "Meet the S2 — quiet, quick, 151 km range.", 0.32, 1.0, 1.0), ("S2-Launch-Reel-6s", "video", "S2. Charged for the whole week.", 0.18, 0.8, 1.0)],
        "ga4": {"campaign": "VM_TOFU_Awareness_S2-Launch-Video_Broad_IN-5Cities", "match": "exact", "source_medium": _IG_PS, "channel": "Paid Social", "landing": "/s2", "session_ratio": 0.70, "engaged": 0.34, "pages": 1.5, "secs": 31, "key_rate": 0.004},
        "crm": {"capture": 0.9, "qualified": 0.30, "won": 0.05},
        "reach": {"pool": 5200000, "k": 1.0},
        "expect": {"verdict": None, "note": "Healthy reach; frequency saturates late in each flight; brand search rises during the flights."},
    },
    {
        "key": "mofu_traffic", "name": "VM_MOFU_Traffic_S2-Range_Interest-EV_BLR-CHN", "platform": _META, "ext_id": "120210000000102",
        "campaign_type": "social", "objective": "OUTCOME_TRAFFIC", "funnel": "consideration", "audience_type": "interest", "geo": ["Bengaluru", "Chennai"], "medium": "Meta",
        "schedule": "always", "window_spend": 450000, "history_spend": 380000,
        "cpm": 118.0, "ctr": 0.0235, "link_ratio": 0.80, "cvr": 0.0052, "view_rate": 0.08, "thru_rate": 0.02, "eng_rate": 0.02, "daily_freq": 1.22,
        "hist": {"cpm": 0.96, "ctr": 0.97},
        "placements": [("Instagram Feed", 0.55, 1.0, 1.0), ("Facebook Feed", 0.45, 0.95, 1.08)],
        "adsets": [("Int-EV-Enthusiasts_BLR", "Interest: electric vehicles, Bengaluru", "interest", 0.40, 1.0, 1.1), ("Int-EV-Enthusiasts_CHN", "Interest: electric vehicles, Chennai", "interest", 0.34, 0.94, 0.95), ("Int-Commute-Fuel_BLR-CHN", "Interest: commuting, fuel prices", "interest", 0.26, 1.08, 0.9)],
        "creatives": [("Range-Carousel-151km", "carousel", "151 km. Bengaluru to Mysuru on one charge.", 0.34, 1.15, 1.1), ("Range-Image-Week", "image", "Charge on Sunday. Ride till Friday.", 0.28, 1.0, 1.0), ("Range-Video-Test", "video", "We rode the S2 until it stopped. 151 km.", 0.24, 0.95, 1.05), ("Range-Image-Cost", "image", "₹0.25 a km. The S2 pays for itself.", 0.14, 0.85, 0.9)],
        "ga4": {"campaign": "VM_MOFU_Traffic_S2-Range_Interest-EV_BLR-CHN", "match": "exact", "source_medium": _FB_PS, "channel": "Paid Social", "landing": "/technology/battery-range", "session_ratio": 0.88, "engaged": 0.69, "pages": 3.4, "secs": 96, "key_rate": 0.012},
        "crm": {"capture": 0.94, "qualified": 0.46, "won": 0.07},
        "expect": {"verdict": None, "note": "Good CTR; sessions are mostly evaluating — the feeder for retargeting."},
    },
    {
        "key": "bofu_lal", "name": "VM_BOFU_Leads_TestRide_LAL-1pc_BLR", "platform": _META, "ext_id": "120210000000103",
        "campaign_type": "lead_form", "objective": "OUTCOME_LEADS", "funnel": "conversion", "audience_type": "lookalike", "geo": ["Bengaluru"], "medium": "Meta",
        "schedule": "always", "window_spend": 700000, "history_spend": 560000,
        "cpm": 262.0, "ctr": 0.0132, "link_ratio": 0.86, "cvr": 0.0605, "view_rate": 0.05, "thru_rate": 0.012, "eng_rate": 0.011, "daily_freq": 1.25,
        "hist": {"cpm": 0.94, "cvr": 0.96},
        "placements": [("Facebook Feed", 0.52, 1.04, 1.0), ("Instagram Feed", 0.48, 0.96, 1.0)],
        "adsets": [("LAL-1pc-TestRiders_BLR", "1% lookalike of completed test rides, Bengaluru", "lookalike", 1.0, 1.0, 1.0)],
        "creatives": [("TestRide-Image-BookToday", "image", "Book a free S2 test ride in Bengaluru.", 0.34, 1.05, 1.1), ("TestRide-Carousel-Steps", "carousel", "Three steps to your S2 test ride.", 0.28, 1.0, 1.0), ("TestRide-Video-Owner", "video", "\"I stopped counting petrol bills.\" — Anitha, Indiranagar", 0.24, 0.95, 1.05), ("TestRide-Image-Doorstep", "image", "We bring the S2 to your door. Free test ride.", 0.14, 0.92, 0.85)],
        "ga4": {"campaign": "VM_BOFU_Leads_TestRide_LAL-1pc_BLR", "match": "exact", "source_medium": _FB_PS, "channel": "Paid Social", "landing": "/s2/test-ride", "session_ratio": 0.90, "engaged": 0.66, "pages": 2.6, "secs": 84, "key_rate": 0.068},
        "crm": {"capture": 0.96, "qualified": 0.58, "won": 0.115},
        "expect": {"verdict": "continue", "note": "Best cost per lead and the highest qualified rate."},
    },
    {
        "key": "bofu_rtg", "name": "VM_BOFU_Leads_TestRide_RTG-30d_All", "platform": _META, "ext_id": "120210000000104",
        "campaign_type": "lead_form", "objective": "OUTCOME_LEADS", "funnel": "retargeting", "audience_type": "retargeting", "geo": CITIES, "medium": "Meta",
        "schedule": "always", "window_spend": 220000, "history_spend": 180000,
        "cpm": 338.0, "ctr": 0.0236, "link_ratio": 0.84, "cvr": 0.0415, "view_rate": 0.04, "thru_rate": 0.01, "eng_rate": 0.012, "daily_freq": 2.05,
        "hist": {"cpm": 0.95},
        "placements": [("Facebook Feed", 0.5, 1.05, 1.0), ("Instagram Stories", 0.5, 0.95, 0.95)],
        "adsets": [("RTG-30d-SiteVisitors_All", "Website visitors, last 30 days, all cities", "retargeting", 1.0, 1.0, 1.0)],
        "creatives": [("RTG-Image-StillThinking", "image", "Still thinking about the S2? Ride it first.", 0.42, 1.05, 1.05), ("RTG-Carousel-Colours", "carousel", "Five colours. One test ride. Yours.", 0.33, 1.0, 1.0), ("RTG-Image-EMI", "image", "S2 from ₹2,999 a month. Book a test ride.", 0.25, 0.95, 0.95)],
        # Untagged: the ads carry no UTM, so GA4 sees paid Facebook traffic with no campaign name.
        "ga4": {"campaign": "(not set)", "match": "unmatched", "source_medium": _FB_PS, "channel": "Paid Social", "landing": "/s2/test-ride", "session_ratio": 0.92, "engaged": 0.72, "pages": 2.9, "secs": 92, "key_rate": 0.051},
        "crm": {"capture": 0.95, "qualified": 0.53, "won": 0.10, "utm_campaign": ""},
        "reach": {"pool": 46000, "k": 1.0},
        "expect": {"verdict": "continue", "note": "Efficient but small; frequency is high — raise the budget carefully. Its GA4 sessions carry no campaign name (untagged)."},
    },
    {
        "key": "bofu_exchange", "name": "VM_BOFU_Leads_Exchange-Offer_Broad_HYD-PUN", "platform": _META, "ext_id": "120210000000105",
        "campaign_type": "lead_form", "objective": "OUTCOME_LEADS", "funnel": "conversion", "audience_type": "broad", "geo": ["Hyderabad", "Pune"], "medium": "Meta",
        "schedule": "always", "window_spend": 600000, "history_spend": 150000, "history_from_month": 4,
        "cpm": 190.0, "ctr": 0.0112, "link_ratio": 0.82, "cvr": 0.0290, "view_rate": 0.03, "thru_rate": 0.008, "eng_rate": 0.009, "daily_freq": 1.2,
        "hist": {"cpm": 0.97},
        "placements": [("Facebook Feed", 0.56, 1.03, 1.0), ("Instagram Feed", 0.44, 0.97, 0.98)],
        "adsets": _adsets_exchange(), "history_adsets": 5,
        "creatives": [("Exchange-Image-OldForNew", "image", "Exchange your petrol scooter. Get ₹15,000 off the S2.", 0.42, 1.04, 1.0), ("Exchange-Carousel-HowItWorks", "carousel", "Old scooter in. Voltra S2 out. Here's how.", 0.34, 1.0, 1.02), ("Exchange-Video-Valuation", "video", "Get your scooter valued in 2 minutes.", 0.24, 0.94, 0.97)],
        # utm_campaign was typed by hand: lower-case with underscores — matches only after normalising.
        "ga4": {"campaign": "vm_bofu_leads_exchange_offer_broad_hyd_pun", "match": "normalised", "source_medium": _FB_PS, "channel": "Paid Social", "landing": "/exchange-offer", "session_ratio": 0.84, "engaged": 0.52, "pages": 2.0, "secs": 58, "key_rate": 0.031},
        "crm": {"capture": 0.94, "qualified": 0.36, "won": 0.045, "utm_campaign": "vm_bofu_leads_exchange_offer_broad_hyd_pun"},
        "cpm_step": {"from_day": 68, "to_day": 96, "factor": 1.58},   # CPM rises mid-window (days counted from the window start)
        "expect": {"verdict": "fix", "lever": "cpm", "note": "14 ad sets on a small budget — most never leave learning; CPM rose mid-window and explains most of the rise in cost per lead."},
    },
    {
        "key": "mofu_reels", "name": "VM_MOFU_Engagement_Reels_Students_KOC", "platform": _META, "ext_id": "120210000000106",
        "campaign_type": "social", "objective": "OUTCOME_ENGAGEMENT", "funnel": "consideration", "audience_type": "interest", "geo": ["Kochi"], "medium": "Meta",
        "schedule": "always", "window_spend": 380000, "history_spend": 0, "window_from_day": 31,
        "cpm": 47.0, "ctr": 0.0352, "link_ratio": 0.46, "cvr": 0.00115, "view_rate": 0.52, "thru_rate": 0.09, "eng_rate": 0.058, "daily_freq": 1.6,
        "hist": {},
        "placements": [("Instagram Reels", 0.78, 0.96, 1.05), ("Audience Network", 0.22, 0.62, 1.6)],
        "adsets": [("Students-18-22_KOC", "College students 18–22, Kochi", "interest", 0.62, 0.95, 1.0), ("Int-Campus-Events_KOC", "Interest: campus events, Kochi", "interest", 0.38, 1.08, 0.9)],
        "creatives": [("Reels-CampusRide-Trend", "video", "POV: your first ride to college on an S2.", 0.6, 1.08, 1.0), ("Reels-Meme-PetrolPrice", "video", "Petrol at ₹108? Couldn't be us.", 0.4, 0.9, 0.9)],
        "ga4": {"campaign": "VM_MOFU_Engagement_Reels_Students_KOC", "match": "exact", "source_medium": _IG_PS, "channel": "Paid Social", "landing": "/s2", "session_ratio": 0.29, "engaged": 0.16, "pages": 1.15, "secs": 9, "key_rate": 0.0025},
        "crm": {"capture": 0.9, "qualified": 0.08, "won": 0.0},
        "expect": {"verdict": "drop", "note": "Cheap clicks that mostly never become sessions; the sessions bounce; the few leads are unqualified."},
    },
    {
        "key": "search_brand", "name": "VM_Search_Brand_Exact_IN", "platform": _GADS, "ext_id": "21500000201",
        "campaign_type": "search", "objective": "LEADS", "funnel": "conversion", "audience_type": "keyword", "geo": CITIES, "medium": "Search",
        "schedule": "always", "window_spend": 320000, "history_spend": 250000,
        "cpc": 9.2, "ctr": 0.262, "link_ratio": 1.0, "cvr": 0.0465, "view_rate": 0.0, "thru_rate": 0.0, "eng_rate": 0.0, "daily_freq": 1.0,
        "hist": {"cpc": 0.95},
        "placements": [("mobile", 0.74, 0.96, 1.0), ("desktop", 0.26, 1.12, 1.05)],
        "adsets": [("Brand_Core_Exact", "voltra, voltra motors", "keyword", 0.56, 0.94, 1.0), ("Brand_S2_Exact", "voltra s2, voltra s2 price", "keyword", 0.44, 1.07, 1.05)],
        "creatives": [("RSA_Brand_Official", "text", "Voltra Motors® Official Site | Book an S2 Test Ride", 0.6, 1.05, 1.0), ("RSA_Brand_Offer", "text", "Voltra S2 — 151 km Range | EMI from ₹2,999", 0.4, 0.93, 1.0)],
        "ga4": {"campaign": "VM_Search_Brand_Exact_IN", "match": "exact", "source_medium": _G_CPC, "channel": "Paid Search", "landing": "/", "session_ratio": 0.95, "engaged": 0.78, "pages": 3.6, "secs": 118, "key_rate": 0.055},
        "crm": {"capture": 0.97, "qualified": 0.62, "won": 0.13},
        "expect": {"verdict": None, "note": "High Quality Score and impression share — keep."},
    },
    {
        "key": "search_nonbrand", "name": "VM_Search_NonBrand_EV-Scooter_IN-5Cities", "platform": _GADS, "ext_id": "21500000202",
        "campaign_type": "search", "objective": "LEADS", "funnel": "conversion", "audience_type": "keyword", "geo": CITIES, "medium": "Search",
        "schedule": "always", "window_spend": 900000, "history_spend": 720000,
        "cpc": 31.5, "ctr": 0.046, "link_ratio": 1.0, "cvr": 0.0325, "view_rate": 0.0, "thru_rate": 0.0, "eng_rate": 0.0, "daily_freq": 1.0,
        "hist": {"cpc": 0.93},
        "placements": [("mobile", 0.68, 0.95, 0.98), ("desktop", 0.32, 1.1, 1.05)],
        "adsets": [("EV-Scooter_Generic", "electric scooter, e scooter", "keyword", 0.30, 1.1, 0.8), ("EV-Scooter_Price", "electric scooter price, on road price", "keyword", 0.24, 0.98, 1.1), ("EV-Scooter_Range", "long range electric scooter", "keyword", 0.16, 0.92, 1.0), ("EV-Scooter_Near-Me", "electric scooter showroom near me", "keyword", 0.16, 1.02, 1.3), ("EV-Scooter_Best", "best electric scooter in india", "keyword", 0.14, 0.95, 0.95)],
        "creatives": [("RSA_NonBrand_Range", "text", "151 km Range Electric Scooter | Book a Free Test Ride", 0.55, 1.04, 1.0), ("RSA_NonBrand_Price", "text", "Electric Scooter from ₹1.25 Lakh | Voltra S2", 0.45, 0.95, 1.0)],
        "ga4": {"campaign": "VM_Search_NonBrand_EV-Scooter_IN-5Cities", "match": "exact", "source_medium": _G_CPC, "channel": "Paid Search", "landing": "/s2", "session_ratio": 0.93, "engaged": 0.55, "pages": 2.3, "secs": 66, "key_rate": 0.037},
        "crm": {"capture": 0.95, "qualified": 0.44, "won": 0.075},
        "waste_share": 0.25,
        "expect": {"verdict": "fix", "lever": "cvr", "note": "About a quarter of spend goes to irrelevant search terms with no conversions; impression share is lost to rank."},
    },
    {
        "key": "search_conquest", "name": "VM_Search_Competitor_Conquest_IN", "platform": _GADS, "ext_id": "21500000203",
        "campaign_type": "search", "objective": "LEADS", "funnel": "conversion", "audience_type": "keyword", "geo": CITIES, "medium": "Search",
        "schedule": "always", "window_spend": 300000, "history_spend": 230000,
        "cpc": 47.0, "ctr": 0.021, "link_ratio": 1.0, "cvr": 0.0158, "view_rate": 0.0, "thru_rate": 0.0, "eng_rate": 0.0, "daily_freq": 1.0,
        "hist": {"cpc": 0.92},
        "placements": [("mobile", 0.7, 0.96, 1.0), ("desktop", 0.3, 1.1, 1.0)],
        "adsets": [("Conquest_Ather-Ola", "ather 450x, ola s1 pro", "keyword", 0.62, 1.04, 1.0), ("Conquest_TVS-Bajaj-Vida", "tvs iqube, bajaj chetak, vida v1", "keyword", 0.38, 0.94, 1.0)],
        "creatives": [("RSA_Conquest_Compare", "text", "Comparing Electric Scooters? See the Voltra S2", 0.6, 1.0, 1.0), ("RSA_Conquest_Range", "text", "More Range for Less | Voltra S2 151 km", 0.4, 1.0, 1.0)],
        "ga4": {"campaign": "VM_Search_Competitor_Conquest_IN", "match": "exact", "source_medium": _G_CPC, "channel": "Paid Search", "landing": "/compare", "session_ratio": 0.92, "engaged": 0.41, "pages": 1.8, "secs": 44, "key_rate": 0.018},
        "crm": {"capture": 0.94, "qualified": 0.30, "won": 0.04},
        "expect": {"verdict": "drop", "note": "Low Quality Score and a cost per lead several times the account's — drop or rebuild."},
    },
    {
        "key": "pmax", "name": "VM_PMax_Leads_TestRide_IN", "platform": _GADS, "ext_id": "21500000204",
        "campaign_type": "pmax", "objective": "LEADS", "funnel": "conversion", "audience_type": "automated", "geo": CITIES, "medium": "PMax",
        "schedule": "always", "window_spend": 800000, "history_spend": 300000, "history_from_month": 3,
        "cpm": 158.0, "ctr": 0.0162, "link_ratio": 1.0, "cvr": 0.0236, "view_rate": 0.12, "thru_rate": 0.0, "eng_rate": 0.0, "daily_freq": 1.3,
        "hist": {"cpm": 0.95, "cvr": 0.94},
        "placements": [("mobile", 0.81, 0.95, 1.0), ("desktop", 0.19, 1.25, 1.0)],
        "adsets": [("AssetGroup_TestRide-Core", "Asset group: test ride", "automated", 0.5, 1.0, 1.05), ("AssetGroup_Range", "Asset group: range", "automated", 0.3, 0.97, 0.98), ("AssetGroup_Exchange", "Asset group: exchange offer", "automated", 0.2, 1.05, 0.9)],
        "creatives": [("PMax_Assets_Mixed", "responsive", "Book Your Voltra S2 Test Ride Today", 1.0, 1.0, 1.0)],
        "ga4": {"campaign": "VM_PMax_Leads_TestRide_IN", "match": "exact", "source_medium": _G_CPC, "channel": "Cross-network", "landing": "/s2/test-ride", "session_ratio": 0.78, "engaged": 0.44, "pages": 1.9, "secs": 47, "key_rate": 0.026},
        "crm": {"capture": 0.93, "qualified": 0.27, "won": 0.035},
        "expect": {"verdict": None, "note": "Volume at a fair cost per lead, but lead quality is well below the Meta lookalike campaign."},
    },
    {
        "key": "youtube", "name": "VM_YouTube_Awareness_Instream_IN-5Cities", "platform": _GADS, "ext_id": "21500000205",
        "campaign_type": "video", "objective": "AWARENESS", "funnel": "awareness", "audience_type": "broad", "geo": CITIES, "medium": "YouTube",
        "schedule": "flights", "flight_lag": 5, "window_spend": 350000, "history_spend": 110000,
        "cpm": 96.0, "ctr": 0.0031, "link_ratio": 1.0, "cvr": 0.0, "view_rate": 0.31, "thru_rate": 0.31, "eng_rate": 0.004, "daily_freq": 1.4,
        "hist": {"cpm": 0.95},
        "placements": [("mobile", 0.62, 0.95, 1.0), ("tv", 0.24, 1.15, 0.3), ("desktop", 0.14, 1.05, 1.3)],
        "adsets": [("Instream_Affinity-Auto_5Cities", "Affinity: auto enthusiasts", "interest", 0.55, 1.04, 1.0), ("Instream_InMarket-TwoWheelers_5Cities", "In-market: two-wheelers", "interest", 0.45, 0.96, 1.0)],
        "creatives": [("YT-S2-Film-30s", "video", "Voltra S2 — The Long Way Home", 0.6, 1.0, 1.0), ("YT-S2-Bumper-6s", "video", "151 km. One charge. Voltra S2.", 0.25, 0.8, 1.0), ("YT-S2-Film-15s", "video", "Voltra S2 — Quiet is the new fast", 0.15, 1.1, 1.0)],
        "ga4": {"campaign": "VM_YouTube_Awareness_Instream_IN-5Cities", "match": "exact", "source_medium": "youtube / video", "channel": "Paid Video", "landing": "/s2", "session_ratio": 0.72, "engaged": 0.36, "pages": 1.6, "secs": 35, "key_rate": 0.005},
        "crm": {"capture": 0.9, "qualified": 0.3, "won": 0.05},
        "reach": {"pool": 3400000, "k": 1.0},
        "expect": {"verdict": None, "note": "Reach, and brand search rises while it runs."},
    },
    {
        "key": "display_rtg", "name": "VM_Display_RTG_30d_IN", "platform": _GADS, "ext_id": "21500000206",
        "campaign_type": "display", "objective": "LEADS", "funnel": "retargeting", "audience_type": "retargeting", "geo": CITIES, "medium": "Display",
        "schedule": "always", "window_spend": 200000, "history_spend": 170000,
        "cpm": 72.0, "ctr": 0.0062, "link_ratio": 1.0, "cvr": 0.0142, "view_rate": 0.0, "thru_rate": 0.0, "eng_rate": 0.0, "daily_freq": 2.6,
        "hist": {"ctr": 0.84},
        "placements": [("mobile", 0.72, 0.92, 1.05), ("desktop", 0.28, 1.2, 0.9)],
        "adsets": [("RTG-30d_AllVisitors", "All site visitors, 30 days", "retargeting", 0.64, 1.0, 1.0), ("RTG-30d_TestRidePage", "Test-ride page visitors, 30 days", "retargeting", 0.36, 1.1, 1.3)],
        "creatives": [("Display_RDA_S2-Hero", "responsive", "The S2 is waiting. Book a test ride.", 0.4, 1.05, 1.0), ("Display_Banner_Range", "image", "151 km on one charge", 0.25, 1.0, 1.0), ("Display_Banner_EMI", "image", "S2 from ₹2,999 a month", 0.2, 0.96, 1.0), ("Display_Banner_Exchange", "image", "₹15,000 off on exchange", 0.15, 0.93, 1.0)],
        "ga4": {"campaign": "VM_Display_RTG_30d_IN", "match": "exact", "source_medium": "google / display", "channel": "Display", "landing": "/s2", "session_ratio": 0.74, "engaged": 0.38, "pages": 1.7, "secs": 36, "key_rate": 0.011},
        "crm": {"capture": 0.92, "qualified": 0.33, "won": 0.05},
        "fatigue": {"floor": 0.30, "half_life_days": 48},   # the same creatives run the whole window: CTR decays with cumulative frequency
        "reach": {"pool": 52000, "k": 1.0},
        "expect": {"verdict": "fix", "lever": "ctr", "note": "Creative fatigue: CTR falls as cumulative frequency builds; nothing was refreshed in the window."},
    },
]
_BY = {}
for _c in CAMPAIGNS:
    _BY[_c["key"]] = _c
    _BY[_c["name"]] = _c
    _BY[_c["name"].lower()] = _c


def campaign(name_or_key):
    """The campaign by key or by its platform name (case-insensitive). None when unknown."""
    return _BY.get(name_or_key) or _BY.get(str(name_or_key).lower())


def entity_key(c, adset="", ad=""):
    """dim_entity.entity_key: platform|campaign|adset|ad, lower-case."""
    return "|".join([c["platform"], c["name"], adset, ad]).lower()


# ───────────── when a campaign is live ─────────────
def flights(c, w):
    """Contiguous live ranges [(start, end)] inside the 12 months."""
    hs, s, e = w["history_start"], w["start"], w["end"]
    day = datetime.timedelta(days=1)
    if c["schedule"] == "flights":
        lag = datetime.timedelta(days=c.get("flight_lag", 0))
        m = w["window_months"]
        hm = w["history_months"]
        out = [(hm[2] + lag, _add_months(hm[2], 1) - day)]                                   # one history flight: its 3rd month
        out.append((m[0] + lag, m[1] + datetime.timedelta(days=14)))                         # flight A: 45 days from the window start
        out.append((m[3] + lag, m[4] + datetime.timedelta(days=9)))                          # flight B: 40 days from the 4th month
        return out
    out = []
    if c.get("history_spend", 0) > 0:
        out.append((w["history_months"][c.get("history_from_month", 0)], w["history_end"]))
    out.append((s + datetime.timedelta(days=c.get("window_from_day", 0)), e))
    if len(out) == 2 and out[0][1] + day == out[1][0]:
        return [(out[0][0], out[1][1])]
    return out


def active(c, d, w):
    return any(a <= d <= b for a, b in flights(c, w))


def _live_days(c, w, window_part):
    n = 0
    for a, b in flights(c, w):
        lo = max(a, w["start"] if window_part else w["history_start"])
        hi = min(b, w["end"] if window_part else w["history_end"])
        if hi >= lo:
            n += (hi - lo).days + 1
    return n


def _dow_factor(c, d):
    wd = d.weekday()
    if c["campaign_type"] == "search":
        return [1.05, 1.06, 1.05, 1.03, 1.0, 0.9, 0.91][wd]
    return [0.97, 0.96, 0.97, 0.99, 1.02, 1.05, 1.04][wd]


def planned_spend(c, d, w):
    """Designed spend on a day (account currency): the period's spend spread over its live days with a weekday shape."""
    if not active(c, d, w):
        return 0.0
    win = in_window(d, w)
    total = c["window_spend"] if win else c.get("history_spend", 0)
    days = _live_days(c, w, win)
    if not days or not total:
        return 0.0
    return total / days * _dow_factor(c, d) * (0.94 + 0.12 * rnd("spend", c["key"], iso(d)))


def params(c, d, w):
    """The designed, noise-free economics of a campaign on a day: {cpm, ctr, cvr, link_ratio, view_rate, thru_rate,
    eng_rate, daily_freq}. CPM is always present (for search it is derived from CPC × CTR)."""
    win = in_window(d, w)
    h = {} if win else c.get("hist", {})
    ctr = c["ctr"] * h.get("ctr", 1.0)
    if "cpc" in c:
        cpc = c["cpc"] * h.get("cpc", 1.0)
        cpm = cpc * ctr * 1000.0
    else:
        cpm = c["cpm"] * h.get("cpm", 1.0)
    cvr = c["cvr"] * h.get("cvr", 1.0)
    freq = c.get("daily_freq", 1.2)
    day_n = (d - w["start"]).days
    # mild market drift so the series are not flat (±3% over the year), the same for everybody
    cpm *= 1.0 + 0.03 * math.sin((d - w["history_start"]).days / 58.0)
    step = c.get("cpm_step")
    if step and win:
        x = (day_n - (step["from_day"] + step["to_day"]) / 2.0) / max(1.0, (step["to_day"] - step["from_day"]) / 6.0)
        cpm *= 1.0 + (step["factor"] - 1.0) / (1.0 + math.exp(-x))
    fat = c.get("fatigue")
    if fat and win:
        ctr *= fat["floor"] + (1.0 - fat["floor"]) * math.exp(-math.log(2.0) * day_n / fat["half_life_days"])
    if c["schedule"] == "flights":
        # late in a flight the same people are reached again: frequency climbs and each rupee buys less new reach
        for a, b in flights(c, w):
            if a <= d <= b:
                t = (d - a).days / float(max(1, (b - a).days))
                freq *= 1.0 + 1.5 * t ** 1.6
                cpm *= 1.0 + 0.10 * t
    return {"cpm": cpm, "ctr": ctr, "cvr": cvr, "link_ratio": c.get("link_ratio", 1.0), "view_rate": c.get("view_rate", 0.0),
            "thru_rate": c.get("thru_rate", 0.0), "eng_rate": c.get("eng_rate", 0.0), "daily_freq": freq}


def adsets_on(c, d, w):
    """The ad sets live that day (the exchange campaign ran 5 ad sets before the window and 14 inside it)."""
    n = c.get("history_adsets")
    return c["adsets"] if in_window(d, w) or not n else c["adsets"][:n]


def brand_lift(d, w):
    """Multiplier (≥ 1) on brand search demand from the awareness flights: adstocked spend of the two awareness
    campaigns, 12-day half-life, scaled so a flight at full weight adds about 45%."""
    decay = 0.5 ** (1.0 / 12.0)
    acc, norm = 0.0, 0.0
    aw = [c for c in CAMPAIGNS if c["funnel"] == "awareness"]
    per_day = sum(c["window_spend"] for c in aw) / 85.0
    for k in range(0, 60):
        dd = d - datetime.timedelta(days=k)
        wgt = decay ** k
        norm += wgt
        if dd >= w["history_start"]:
            acc += wgt * sum(planned_spend(c, dd, w) for c in aw)
    return 1.0 + 0.45 * min(1.4, acc / (norm * per_day))


# ───────────── Google Ads search detail ─────────────
# (search term, match type, ad group, share of the campaign's spend, relevant?, cvr factor)
_IRRELEVANT = ["electric scooter for kids", "electric scooter toy", "kick scooter price", "hoverboard price", "electric cycle price", "e rickshaw price",
               "second hand scooty", "activa 6g on road price", "petrol scooty price", "electric scooter repair near me", "ola scooter service centre",
               "electric scooter spare parts", "electric scooter battery wholesale", "ev charging station franchise", "electric scooter dealership apply",
               "electric scooter jobs", "how electric scooter works", "electric scooter drawing"]
_NB_RELEVANT = [("electric scooter", "EV-Scooter_Generic", 9.0, 0.7), ("e scooter", "EV-Scooter_Generic", 4.0, 0.6), ("electric scooty", "EV-Scooter_Generic", 5.0, 0.75), ("ev scooter", "EV-Scooter_Generic", 3.0, 0.8),
                ("electric scooter price", "EV-Scooter_Price", 7.5, 1.1), ("electric scooter on road price", "EV-Scooter_Price", 3.5, 1.3), ("electric scooter emi", "EV-Scooter_Price", 2.0, 1.2), ("electric scooter under 1.5 lakh", "EV-Scooter_Price", 2.5, 1.15),
                ("long range electric scooter", "EV-Scooter_Range", 4.0, 1.05), ("electric scooter 150 km range", "EV-Scooter_Range", 3.0, 1.25), ("electric scooter range", "EV-Scooter_Range", 3.0, 0.9),
                ("electric scooter showroom near me", "EV-Scooter_Near-Me", 5.5, 1.5), ("electric scooter showroom in bangalore", "EV-Scooter_Near-Me", 2.5, 1.6), ("electric scooter test ride", "EV-Scooter_Near-Me", 2.0, 2.2), ("electric scooter dealers in chennai", "EV-Scooter_Near-Me", 1.5, 1.4),
                ("best electric scooter in india", "EV-Scooter_Best", 5.0, 0.95), ("best electric scooter 2026", "EV-Scooter_Best", 3.0, 1.0), ("top electric scooters", "EV-Scooter_Best", 2.0, 0.85), ("best electric scooter for daily use", "EV-Scooter_Best", 2.0, 1.1)]


def _search_terms():
    out = {"search_brand": [], "search_nonbrand": [], "search_conquest": []}
    for t, g, s in [("voltra", "Brand_Core_Exact", 30), ("voltra motors", "Brand_Core_Exact", 16), ("voltra scooter", "Brand_Core_Exact", 8), ("voltra showroom near me", "Brand_Core_Exact", 5),
                    ("voltra s2", "Brand_S2_Exact", 18), ("voltra s2 price", "Brand_S2_Exact", 10), ("voltra s2 on road price bangalore", "Brand_S2_Exact", 4), ("voltra s2 test ride", "Brand_S2_Exact", 4), ("voltra s2 range", "Brand_S2_Exact", 3), ("voltra s2 review", "Brand_S2_Exact", 2)]:
        out["search_brand"].append({"term": t, "match_type": "EXACT", "adgroup": g, "share": s / 100.0 * 0.95, "relevant": True, "cvr_f": 1.4 if "test ride" in t else 1.0})
    rel_total = sum(x[2] for x in _NB_RELEVANT)
    for t, g, s, f in _NB_RELEVANT:                                                            # 68% of spend on relevant terms
        out["search_nonbrand"].append({"term": t, "match_type": "PHRASE" if s < 4 else "BROAD", "adgroup": g, "share": 0.68 * s / rel_total, "relevant": True, "cvr_f": f})
    wts = [0.6 + rnd("waste", t) for t in _IRRELEVANT]
    for t, x in zip(_IRRELEVANT, wts):                                                         # 25% on irrelevant terms that never convert
        out["search_nonbrand"].append({"term": t, "match_type": "BROAD", "adgroup": "EV-Scooter_Generic" if rnd("wg", t) < 0.7 else "EV-Scooter_Price", "share": 0.25 * x / sum(wts), "relevant": False, "cvr_f": 0.0})
    for t, g, s, f in [("ather 450x", "Conquest_Ather-Ola", 20, 0.9), ("ather 450x price", "Conquest_Ather-Ola", 12, 1.2), ("ola s1 pro", "Conquest_Ather-Ola", 16, 0.8), ("ola s1 pro price", "Conquest_Ather-Ola", 9, 1.1), ("ather rizta", "Conquest_Ather-Ola", 5, 1.0),
                       ("tvs iqube", "Conquest_TVS-Bajaj-Vida", 13, 0.9), ("tvs iqube price", "Conquest_TVS-Bajaj-Vida", 7, 1.2), ("bajaj chetak", "Conquest_TVS-Bajaj-Vida", 9, 0.9), ("bajaj chetak electric price", "Conquest_TVS-Bajaj-Vida", 4, 1.1), ("vida v1", "Conquest_TVS-Bajaj-Vida", 3, 1.0)]:
        out["search_conquest"].append({"term": t, "match_type": "PHRASE", "adgroup": g, "share": s / 98.0 * 0.92, "relevant": True, "cvr_f": f})
    return out


# The share left over in each campaign (5–8%) is what Google reports as "other search terms" — not listed.
SEARCH_TERMS = _search_terms()

# (keyword, match type, ad group, share of campaign spend, quality score, expected CTR, ad relevance, landing page experience)
_A, _AV, _B = "ABOVE_AVERAGE", "AVERAGE", "BELOW_AVERAGE"
KEYWORDS = {
    "search_brand": [("voltra", "EXACT", "Brand_Core_Exact", 0.34, 10, _A, _A, _A), ("voltra motors", "EXACT", "Brand_Core_Exact", 0.22, 10, _A, _A, _A), ("voltra s2", "EXACT", "Brand_S2_Exact", 0.26, 9, _A, _A, _AV), ("voltra s2 price", "EXACT", "Brand_S2_Exact", 0.18, 9, _A, _AV, _A)],
    "search_nonbrand": [("electric scooter", "BROAD", "EV-Scooter_Generic", 0.22, 5, _AV, _B, _AV), ("electric scooty", "BROAD", "EV-Scooter_Generic", 0.08, 5, _AV, _B, _AV),
                        ("electric scooter price", "PHRASE", "EV-Scooter_Price", 0.16, 6, _AV, _AV, _AV), ("electric scooter on road price", "PHRASE", "EV-Scooter_Price", 0.08, 7, _A, _AV, _AV),
                        ("long range electric scooter", "PHRASE", "EV-Scooter_Range", 0.10, 7, _AV, _A, _AV), ("electric scooter range", "PHRASE", "EV-Scooter_Range", 0.06, 6, _AV, _AV, _AV),
                        ("electric scooter showroom near me", "PHRASE", "EV-Scooter_Near-Me", 0.10, 6, _AV, _AV, _B), ("electric scooter test ride", "PHRASE", "EV-Scooter_Near-Me", 0.06, 8, _A, _A, _AV),
                        ("best electric scooter in india", "BROAD", "EV-Scooter_Best", 0.09, 4, _B, _AV, _B), ("best electric scooter", "BROAD", "EV-Scooter_Best", 0.05, 4, _B, _AV, _B)],
    "search_conquest": [("ather 450x", "PHRASE", "Conquest_Ather-Ola", 0.36, 3, _B, _B, _AV), ("ola s1 pro", "PHRASE", "Conquest_Ather-Ola", 0.26, 3, _B, _B, _B),
                        ("tvs iqube", "PHRASE", "Conquest_TVS-Bajaj-Vida", 0.20, 4, _B, _B, _AV), ("bajaj chetak", "PHRASE", "Conquest_TVS-Bajaj-Vida", 0.13, 3, _B, _B, _B), ("vida v1", "PHRASE", "Conquest_TVS-Bajaj-Vida", 0.05, 4, _B, _AV, _B)],
}
# Search impression share (fractions): share won, lost to budget, lost to rank, top-of-page, absolute top.
IMPRESSION_SHARE = {
    "search_brand": {"is": 0.92, "lost_budget": 0.02, "lost_rank": 0.06, "top": 0.94, "abs_top": 0.81},
    "search_nonbrand": {"is": 0.41, "lost_budget": 0.21, "lost_rank": 0.38, "top": 0.58, "abs_top": 0.22},
    "search_conquest": {"is": 0.17, "lost_budget": 0.12, "lost_rank": 0.71, "top": 0.36, "abs_top": 0.08},
}

# ───────────── the site, GA4 and Search Console ─────────────
# (path, page type, role in the funnel)
SITE_PAGES = [("/", "home", "browse"), ("/s2", "product", "browse"), ("/s2/specs", "product", "evaluate"), ("/s2/price", "product", "evaluate"), ("/technology/battery-range", "article", "evaluate"),
              ("/compare", "article", "evaluate"), ("/exchange-offer", "offer", "evaluate"), ("/dealers", "locator", "intent"), ("/s2/test-ride", "form", "intent"),
              ("/s2/test-ride/thank-you", "confirmation", "convert"), ("/charging", "service", "browse"), ("/blog/electric-scooter-buying-guide", "article", "browse")]
FUNNEL_EVENTS = [("page_view", False), ("scroll", False), ("view_item", False), ("dealer_locator", False), ("form_start", False), ("generate_lead", True), ("whatsapp_click", True), ("click_to_call", True)]
# Non-paid channels: (channel, source / medium, sessions a day, engaged share, pages, seconds, key-event share, landing pages with shares, follows brand lift?)
CHANNELS = [
    ("Organic Search", "google / organic", 1650, 0.64, 2.8, 88, 0.021, [("/", 0.36), ("/s2", 0.2), ("/s2/price", 0.14), ("/technology/battery-range", 0.12), ("/blog/electric-scooter-buying-guide", 0.1), ("/charging", 0.08)], 0.55),
    ("Direct", "(direct) / (none)", 720, 0.58, 2.5, 80, 0.024, [("/", 0.62), ("/s2", 0.22), ("/dealers", 0.16)], 0.45),
    ("Organic Social", "instagram / social", 230, 0.41, 1.7, 39, 0.006, [("/s2", 0.7), ("/", 0.3)], 0.2),
    ("Referral", "bikedekho.com / referral", 160, 0.55, 2.2, 70, 0.015, [("/s2", 0.55), ("/compare", 0.45)], 0.0),
    ("Email", "newsletter / email", 55, 0.71, 3.0, 104, 0.034, [("/s2", 0.5), ("/exchange-offer", 0.5)], 0.0),
    ("Unassigned", "(not set) / (not set)", 38, 0.2, 1.2, 12, 0.002, [("/", 1.0)], 0.0),
]
# Search Console queries: (query, page, daily impressions, position, brand?)
GSC_QUERIES = [
    ("voltra", "/", 2300, 1.1, True), ("voltra motors", "/", 1250, 1.0, True), ("voltra s2", "/s2", 1900, 1.2, True), ("voltra s2 price", "/s2/price", 1050, 1.3, True),
    ("voltra s2 review", "/s2", 560, 2.6, True), ("voltra showroom", "/dealers", 470, 1.4, True), ("voltra s2 range", "/technology/battery-range", 380, 1.5, True), ("voltra s2 test ride", "/s2/test-ride", 210, 1.2, True),
    ("electric scooter", "/s2", 9800, 14.2, False), ("electric scooty", "/s2", 4300, 16.5, False), ("best electric scooter in india", "/blog/electric-scooter-buying-guide", 3900, 9.4, False),
    ("electric scooter price", "/s2/price", 5200, 11.8, False), ("electric scooter on road price", "/s2/price", 1400, 8.2, False), ("electric scooter range", "/technology/battery-range", 2100, 6.4, False),
    ("longest range electric scooter", "/technology/battery-range", 1300, 5.1, False), ("electric scooter battery life", "/technology/battery-range", 900, 7.3, False),
    ("electric scooter charging time", "/charging", 760, 6.8, False), ("how to charge electric scooter at home", "/charging", 420, 4.4, False), ("electric scooter charging cost", "/charging", 510, 5.9, False),
    ("electric scooter showroom near me", "/dealers", 3100, 12.6, False), ("electric scooter dealers in bangalore", "/dealers", 640, 7.7, False), ("electric scooter test ride", "/s2/test-ride", 520, 5.2, False),
    ("electric scooter exchange offer", "/exchange-offer", 480, 4.1, False), ("exchange old scooter for electric", "/exchange-offer", 310, 3.6, False),
    ("ather vs ola", "/compare", 1500, 13.1, False), ("electric scooter comparison", "/compare", 820, 8.9, False), ("electric scooter vs petrol scooter", "/compare", 1100, 7.5, False),
    ("electric scooter buying guide", "/blog/electric-scooter-buying-guide", 590, 3.9, False), ("electric scooter emi", "/s2/price", 880, 9.6, False), ("electric scooter subsidy", "/s2/price", 1700, 15.4, False),
]
# Brand's own organic social: (platform, account id, name, followers at the start, followers gained a day, posts a week, post types with shares, reach per post as a share of followers, engagement rate on reach)
SOCIAL = [
    ("instagram", "17841400000017", "voltramotors", 46200, 34, 4.2, [("reel", 0.5), ("carousel", 0.3), ("image", 0.2)], 0.22, 0.041),
    ("facebook", "104000000000017", "Voltra Motors", 61800, 9, 3.0, [("video", 0.35), ("image", 0.45), ("link", 0.2)], 0.07, 0.018),
    ("youtube", "UCvoltra0000000000000017", "Voltra Motors", 11900, 12, 0.9, [("video", 0.7), ("short", 0.3)], 0.85, 0.032),
]
POST_THEMES = [("range", "151 km on one charge — here is how we tested it."), ("owner story", "Meet Anitha: 9,000 km on her S2 and counting."), ("test ride", "Test rides are open this weekend in all five cities."),
               ("charging", "Home charging, explained in 40 seconds."), ("exchange offer", "Swap your petrol scooter — ₹15,000 off the S2."), ("design", "Five colours. Which S2 is yours?"),
               ("service", "Doorstep service is now live in Pune."), ("festive", "This season, switch to quiet."), ("tech", "What regenerative braking actually does."), ("community", "Sunday ride-out: 60 S2s, one coast road.")]


def expected():
    """The designed conclusions, per campaign name — what a full demo audit should find (tests and reviewers use it).
    `verdict` is None where the design does not force one (awareness, feeder and keep-as-is campaigns)."""
    return {c["name"]: dict(c["expect"], platform=c["platform"], funnel=c["funnel"], key=c["key"]) for c in CAMPAIGNS}
