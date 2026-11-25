"""Seasonality calendar — Indian festivals and retail events plus the global retail dates, 2026-2027.

HONESTY NOTES (read before editing)
* `confidence`:
    "fixed"       — a civil-calendar date that never moves (Republic Day, Christmas) or one computed from a rule
                    (Mother's Day = 2nd Sunday of May, Black Friday = day after the 4th Thursday of November).
    "high"        — a lunar/solar festival date for that specific year that we are sure of.
    "to_confirm"  — the festival moves with the lunar calendar or a moon sighting, or the schedule has not been
                    announced, and we are NOT sure of the day for that year. `start`/`end` are then only an
                    APPROXIMATE WINDOW (never shown as the date) and every output carries "date to confirm".
    "season"      — a broad season with no single day (wedding season); the window is indicative.
* `demand` and `cpm` are HOUSE PLANNING ASSUMPTIONS (fractional uplift at the peak of the event for a category the
  event matters to) — not measured, not quoted from a published study. They are replaced by the brand's own
  history wherever that exists. Outputs label them basis "assumed".
* `categories`: category tags the event matters most to. Other categories get GENERAL_RELEVANCE of the uplift.
* `lead_days`: days before the event in which demand and auction pressure build (the window that actually matters
  for media) — the event window used for weighting is [start - lead_days, end].
"""
import datetime

GENERAL_RELEVANCE = 0.4

# tag -> keywords found in the brief's category text
CATEGORY_TAGS = {
    "auto": ["auto", " car ", " cars ", "scooter", "two-wheeler", "two wheeler", " 2w ", " bike", "motor", "vehicle", " ev ", "electric two", "electric vehicle", "electric scooter", "electric car"],
    "jewellery": ["jewel", "gold", "diamond"],
    "fashion": ["fashion", "apparel", "cloth", "ethnic", "saree", "footwear", "lifestyle"],
    "electronics": ["electronic", "mobile", "phone", "appliance", "laptop", "gadget", "durables", " tv "],
    "fmcg": ["fmcg", "food", "beverage", "snack", "grocery", "dairy", "sweets", "personal care"],
    "bfsi": ["bank", "insurance", "loan", "mutual fund", "fintech", "finance", "credit", "invest", "broker"],
    "realestate": ["real estate", "property", "housing", "apartment", "villa", "builder"],
    "travel": ["travel", "hotel", "flight", "holiday", "tourism", "resort"],
    "education": ["education", "edtech", "course", "college", "school", "coaching", "university"],
    "beauty": ["beauty", "cosmetic", "skincare", "salon", "grooming"],
    "gifting": ["gift", "flowers", "chocolate", "cake"],
    "home": ["furniture", "home decor", "furnishing", "mattress", "kitchen"],
    "ecommerce": ["e-commerce", "ecommerce", "marketplace", "d2c", "retail", "store"],
}

RETAIL = ["ecommerce", "fashion", "electronics", "home", "beauty", "gifting"]


def _e(name, start, end, confidence, demand, cpm, categories, lead_days=7, region="India", note=""):
    return {"name": name, "start": start, "end": end, "confidence": confidence, "demand": demand, "cpm": cpm,
            "categories": categories, "lead_days": lead_days, "region": region, "note": note}


EVENTS = [
    # ───────────── 2026 ─────────────
    _e("New Year", "2026-01-01", "2026-01-01", "fixed", 0.10, 0.08, ["travel", "fmcg", "gifting"], 5, "Global"),
    _e("Makar Sankranti / Pongal", "2026-01-14", "2026-01-17", "high", 0.15, 0.08, ["auto", "fmcg", "fashion", "jewellery", "home"], 7, "India (strongest in TN, AP, TS, KA, MH, GJ)",
       "Sankranti 14 Jan; Pongal 14-17 Jan."),
    _e("Republic Day sales", "2026-01-26", "2026-01-26", "fixed", 0.20, 0.15, RETAIL + ["auto"], 6, "India", "Marketplace sale events usually run in the week before 26 Jan — sale dates vary by retailer."),
    _e("Valentine's Day", "2026-02-14", "2026-02-14", "fixed", 0.15, 0.10, ["gifting", "jewellery", "beauty", "fashion", "travel", "fmcg"], 7, "Global"),
    _e("Holi", "2026-03-04", "2026-03-04", "high", 0.12, 0.08, ["fmcg", "fashion", "beauty", "electronics"], 7, "India (strongest in the North and West)"),
    _e("Eid al-Fitr", "2026-03-19", "2026-03-22", "to_confirm", 0.12, 0.08, ["fashion", "fmcg", "gifting", "beauty", "jewellery"], 10, "India",
       "Depends on the moon sighting — expected around 20-21 March 2026."),
    _e("Financial year-end", "2026-03-15", "2026-03-31", "fixed", 0.18, 0.10, ["bfsi", "auto", "realestate", "electronics"], 0, "India",
       "Tax-saving deadline and year-end stock clearance; B2B budgets flush."),
    _e("IPL 2026", "2026-03-28", "2026-05-31", "to_confirm", 0.05, 0.12, ["fmcg", "electronics", "bfsi", "auto", "ecommerce"], 0, "India",
       "Season window as scheduled at the time of writing — confirm the fixture list. Raises video/CTV inventory prices and evening attention."),
    _e("Akshaya Tritiya", "2026-04-18", "2026-04-21", "to_confirm", 0.25, 0.12, ["jewellery", "auto", "realestate", "bfsi"], 7, "India",
       "Lunar date — expected around 19-20 April 2026."),
    _e("Summer wedding season", "2026-04-15", "2026-06-30", "season", 0.10, 0.05, ["jewellery", "fashion", "beauty", "travel", "home", "gifting"], 0, "India",
       "Muhurat dates differ by community and region."),
    _e("Mother's Day", "2026-05-10", "2026-05-10", "fixed", 0.10, 0.06, ["gifting", "jewellery", "beauty", "fashion"], 7, "Global", "Second Sunday of May."),
    _e("Eid al-Adha", "2026-05-26", "2026-05-29", "to_confirm", 0.06, 0.04, ["fashion", "fmcg"], 7, "India", "Depends on the moon sighting — expected around 27-28 May 2026."),
    _e("Independence Day sales", "2026-08-15", "2026-08-15", "fixed", 0.20, 0.15, RETAIL + ["auto"], 7, "India", "Sale events usually run in the week before 15 Aug — dates vary by retailer."),
    _e("Onam", "2026-08-26", "2026-08-26", "high", 0.30, 0.15, ["auto", "electronics", "jewellery", "fashion", "home", "fmcg"], 14, "Kerala",
       "Thiruvonam. The Onam buying season covers roughly the two weeks before it; only applies to Kerala."),
    _e("Raksha Bandhan", "2026-08-28", "2026-08-28", "high", 0.12, 0.08, ["gifting", "fashion", "jewellery", "fmcg", "ecommerce"], 7, "India"),
    _e("Ganesh Chaturthi", "2026-09-14", "2026-09-24", "high", 0.18, 0.10, ["auto", "electronics", "jewellery", "fmcg", "home"], 7, "India (strongest in MH, KA, TS, AP, GOA)"),
    _e("Navratri / Dussehra", "2026-10-11", "2026-10-20", "high", 0.30, 0.20, ["auto", "electronics", "fashion", "jewellery", "home", "realestate", "ecommerce"], 7, "India",
       "Navratri 11-19 Oct, Dussehra (Vijayadashami) 20 Oct. Marketplace festive sales usually open shortly before Navratri."),
    _e("Diwali (Dhanteras to Bhai Dooj)", "2026-11-06", "2026-11-11", "high", 0.40, 0.30, ["auto", "electronics", "jewellery", "fashion", "home", "gifting", "fmcg", "realestate", "bfsi", "ecommerce", "beauty"], 14, "India",
       "Dhanteras 6 Nov, Diwali (Lakshmi Puja) 8 Nov. The most expensive auction fortnight of the Indian year."),
    _e("Winter wedding season", "2026-11-15", "2027-02-28", "season", 0.12, 0.05, ["jewellery", "fashion", "beauty", "travel", "home", "gifting", "auto"], 0, "India",
       "Muhurat dates differ by community and region."),
    _e("Black Friday / Cyber Monday", "2026-11-27", "2026-11-30", "fixed", 0.15, 0.18, RETAIL + ["travel"], 5, "Global",
       "Day after the 4th Thursday of November through the following Monday. Smaller in India than in the US/UK, but global advertisers lift auction prices."),
    _e("Christmas / year-end", "2026-12-20", "2026-12-31", "fixed", 0.15, 0.12, ["travel", "gifting", "fmcg", "electronics", "auto", "fashion", "ecommerce"], 7, "Global",
       "Year-end clearance for vehicles and durables (model-year stock), holidays and gifting."),
    # ───────────── 2027 ─────────────
    _e("New Year", "2027-01-01", "2027-01-01", "fixed", 0.10, 0.08, ["travel", "fmcg", "gifting"], 5, "Global"),
    _e("Makar Sankranti / Pongal", "2027-01-14", "2027-01-17", "to_confirm", 0.15, 0.08, ["auto", "fmcg", "fashion", "jewellery", "home"], 7, "India (strongest in TN, AP, TS, KA, MH, GJ)",
       "Solar festival that falls on 14 or 15 January — confirm the day for 2027."),
    _e("Republic Day sales", "2027-01-26", "2027-01-26", "fixed", 0.20, 0.15, RETAIL + ["auto"], 6, "India", "Marketplace sale events usually run in the week before 26 Jan — sale dates vary by retailer."),
    _e("Valentine's Day", "2027-02-14", "2027-02-14", "fixed", 0.15, 0.10, ["gifting", "jewellery", "beauty", "fashion", "travel", "fmcg"], 7, "Global"),
    _e("Eid al-Fitr", "2027-03-08", "2027-03-12", "to_confirm", 0.12, 0.08, ["fashion", "fmcg", "gifting", "beauty", "jewellery"], 10, "India", "Depends on the moon sighting — expected around 9-10 March 2027."),
    _e("Holi", "2027-03-20", "2027-03-24", "to_confirm", 0.12, 0.08, ["fmcg", "fashion", "beauty", "electronics"], 7, "India (strongest in the North and West)", "Lunar date — expected around 22 March 2027."),
    _e("Financial year-end", "2027-03-15", "2027-03-31", "fixed", 0.18, 0.10, ["bfsi", "auto", "realestate", "electronics"], 0, "India",
       "Tax-saving deadline and year-end stock clearance; B2B budgets flush."),
    _e("IPL 2027", "2027-03-20", "2027-05-31", "to_confirm", 0.05, 0.12, ["fmcg", "electronics", "bfsi", "auto", "ecommerce"], 0, "India",
       "Schedule not announced at the time of writing — the window is indicative (late March to late May)."),
    _e("Akshaya Tritiya", "2027-05-01", "2027-05-12", "to_confirm", 0.25, 0.12, ["jewellery", "auto", "realestate", "bfsi"], 7, "India", "Lunar date — expected in the first half of May 2027."),
    _e("Summer wedding season", "2027-04-15", "2027-06-30", "season", 0.10, 0.05, ["jewellery", "fashion", "beauty", "travel", "home", "gifting"], 0, "India",
       "Muhurat dates differ by community and region."),
    _e("Mother's Day", "2027-05-09", "2027-05-09", "fixed", 0.10, 0.06, ["gifting", "jewellery", "beauty", "fashion"], 7, "Global", "Second Sunday of May."),
    _e("Eid al-Adha", "2027-05-15", "2027-05-19", "to_confirm", 0.06, 0.04, ["fashion", "fmcg"], 7, "India", "Depends on the moon sighting — expected around 16-17 May 2027."),
    _e("Independence Day sales", "2027-08-15", "2027-08-15", "fixed", 0.20, 0.15, RETAIL + ["auto"], 7, "India", "Sale events usually run in the week before 15 Aug — dates vary by retailer."),
    _e("Raksha Bandhan", "2027-08-15", "2027-08-19", "to_confirm", 0.12, 0.08, ["gifting", "fashion", "jewellery", "fmcg", "ecommerce"], 7, "India", "Lunar date — expected around 17 August 2027."),
    _e("Ganesh Chaturthi", "2027-09-02", "2027-09-15", "to_confirm", 0.18, 0.10, ["auto", "electronics", "jewellery", "fmcg", "home"], 7, "India (strongest in MH, KA, TS, AP, GOA)", "Lunar date — expected around 4 September 2027."),
    _e("Onam", "2027-09-08", "2027-09-14", "to_confirm", 0.30, 0.15, ["auto", "electronics", "jewellery", "fashion", "home", "fmcg"], 14, "Kerala", "Thiruvonam expected around 12 September 2027; only applies to Kerala."),
    _e("Navratri / Dussehra", "2027-09-29", "2027-10-11", "to_confirm", 0.30, 0.20, ["auto", "electronics", "fashion", "jewellery", "home", "realestate", "ecommerce"], 7, "India", "Lunar dates — Dussehra expected around 9 October 2027."),
    _e("Diwali (Dhanteras to Bhai Dooj)", "2027-10-26", "2027-11-01", "to_confirm", 0.40, 0.30, ["auto", "electronics", "jewellery", "fashion", "home", "gifting", "fmcg", "realestate", "bfsi", "ecommerce", "beauty"], 14, "India",
       "Lunar date — Diwali expected around 29 October 2027."),
    _e("Winter wedding season", "2027-11-15", "2027-12-31", "season", 0.12, 0.05, ["jewellery", "fashion", "beauty", "travel", "home", "gifting", "auto"], 0, "India",
       "Muhurat dates differ by community and region."),
    _e("Black Friday / Cyber Monday", "2027-11-26", "2027-11-29", "fixed", 0.15, 0.18, RETAIL + ["travel"], 5, "Global",
       "Day after the 4th Thursday of November through the following Monday."),
    _e("Christmas / year-end", "2027-12-20", "2027-12-31", "fixed", 0.15, 0.12, ["travel", "gifting", "fmcg", "electronics", "auto", "fashion", "ecommerce"], 7, "Global",
       "Year-end clearance for vehicles and durables, holidays and gifting."),
]

COVERED_YEARS = (2026, 2027)


def _d(s):
    return datetime.date.fromisoformat(s)


def category_tags(category):
    c = " %s " % "".join(ch if (ch.isalnum() or ch in "-+&") else " " for ch in (category or "").lower())
    c = " ".join(c.split()).join("  ")
    return [t for t, kws in CATEGORY_TAGS.items() if any(k in c for k in kws)]


def _region_applies(ev, geography):
    """Kerala-only events need Kerala (or a Kerala city) in the geography; an India event needs an Indian or unstated geography."""
    g = (geography or "").lower()
    if ev["region"] == "Kerala":
        return any(k in g for k in ["kerala", "kochi", "cochin", "trivandrum", "thiruvananthapuram", "kozhikode", "calicut", "thrissur"])
    if ev["region"].startswith("India"):
        if not g:
            return True
        foreign = any(k in g for k in ["usa", "united states", "uk", "united kingdom", "uae", "dubai", "singapore", "australia", "canada", "europe", "germany"])
        return ("india" in g) or not foreign
    return True


def events_between(start, end, category="", geography=""):
    """Events whose [start - lead_days, end] window overlaps the period. Each carries relevance for the category."""
    s, e = _d(start), _d(end)
    tags = set(category_tags(category))
    out = []
    for ev in EVENTS:
        es, ee = _d(ev["start"]), _d(ev["end"])
        ws = es - datetime.timedelta(days=ev["lead_days"])
        if ee < s or ws > e or not _region_applies(ev, geography):
            continue
        rel = 1.0 if tags & set(ev["categories"]) else GENERAL_RELEVANCE
        partial = ev["region"] == "Kerala" and not (geography or "").lower().strip().startswith("kerala")
        if partial:
            rel *= 0.5  # one region of several in the brief
        sure = ev["confidence"] in ("fixed", "high")
        item = dict(ev)
        item.update({
            "window_start": max(ws, s).isoformat(), "window_end": min(ee, e).isoformat(),
            "relevance": round(rel, 2),
            "date": ev["start"] if sure else None,
            "date_label": (ev["start"] if ev["start"] == ev["end"] else "%s to %s" % (ev["start"], ev["end"])) if sure
            else ("season, approx. %s to %s" % (ev["start"][:7], ev["end"][:7]) if ev["confidence"] == "season" else "date to confirm (approx. %s)" % ev["start"][:7]),
            "basis": "assumed",
        })
        out.append(item)
    out.sort(key=lambda x: x["start"])
    return out


def month_days(month, start=None, end=None):
    """(first, last) active day of a YYYY-MM month, clipped to the campaign period."""
    y, m = int(month[:4]), int(month[5:7])
    first = datetime.date(y, m, 1)
    last = (datetime.date(y + (m == 12), m % 12 + 1, 1) - datetime.timedelta(days=1))
    if start:
        first = max(first, _d(start))
    if end:
        last = min(last, _d(end))
    return first, last


def month_index(month, events, start=None, end=None):
    """Demand and CPM-pressure index for a month: 1 + sum(uplift x relevance x share of the month's active days in the event window).
    Overlapping events add, capped at +60% demand / +45% CPM so a crowded month cannot run away."""
    first, last = month_days(month, start, end)
    days = (last - first).days + 1
    if days <= 0:
        return {"month": month, "days": 0, "demand": 1.0, "cpm": 1.0, "events": []}
    demand, cpm, names = 0.0, 0.0, []
    for ev in events:
        ws = _d(ev["start"]) - datetime.timedelta(days=ev["lead_days"])
        we = _d(ev["end"])
        a, b = max(ws, first), min(we, last)
        overlap = (b - a).days + 1
        if overlap <= 0:
            continue
        # a one-day festival still shapes ~10 days of buying: floor the share at lead-window/length-of-month
        share = min(1.0, max(overlap, min(10, days)) / float(days)) if ev["confidence"] != "season" else overlap / float(days)
        demand += ev["demand"] * ev["relevance"] * share
        cpm += ev["cpm"] * (0.5 + 0.5 * ev["relevance"]) * share  # auctions heat up for everyone, more so in the event's own categories
        names.append({"name": ev["name"], "date_label": ev["date_label"], "confidence": ev["confidence"], "relevance": ev["relevance"]})
    return {"month": month, "days": days, "demand": round(1.0 + min(demand, 0.60), 4), "cpm": round(1.0 + min(cpm, 0.45), 4), "events": names}
