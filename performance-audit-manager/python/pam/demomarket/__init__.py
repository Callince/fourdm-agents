"""The demo brand's public market (slice D): competitor ad libraries, organic posts, comments, search presence, and a
synthetic calibration panel of 14 other "client" brands so the spend model can be fitted and validated in demo mode.

Deterministic: the same brief → the same rows. Everything is keyed off the competitor NAMES in the brief (a name the
designer did not anticipate gets a footprint derived from its hash). Every row this builds is stored with is_demo = true
and is never read for a real brand.

One generating process (`spend_per_ad_day_log`) links footprint to spend for the calibration panel, so the model has a
real relationship to recover — with brand-level and month-level noise, so its accuracy is something to measure.
"""
import datetime
import hashlib
import math
import random
import re

from pam.util import log

PANEL_BRANDS = 14
PANEL_CATEGORIES = ["electric-two-wheelers", "electric-two-wheelers", "electric-two-wheelers", "electric-two-wheelers", "footwear", "footwear", "footwear",
                    "dairy", "dairy", "coffee", "coffee", "tmt-bars", "tmt-bars", "consumer-finance"]
CAT_EFFECT = {"electric-two-wheelers": 0.30, "footwear": -0.15, "dairy": -0.40, "coffee": -0.10, "tmt-bars": 0.12, "consumer-finance": 0.45}
SEARCH_BIAS = {"electric-two-wheelers": 1.25, "footwear": 0.85, "dairy": 1.6, "coffee": 1.1, "tmt-bars": 1.9, "consumer-finance": 0.7}


def slug(s):
    return re.sub(r"(^-|-$)", "", re.sub(r"[^a-z0-9]+", "-", (s or "").lower()))


def category_key(s):
    """The same normalisation the TypeScript side uses for calibration_points.category_key."""
    t = (s or "").lower()
    if re.search(r"electric|\bev\b|scooter|two[- ]wheel", t):
        return "electric-two-wheelers"
    return slug(re.sub(r"\(.*?\)", "", t))[:60]


def rng(*parts):
    return random.Random(int(hashlib.sha256("|".join(str(p) for p in parts).encode()).hexdigest()[:12], 16))


def spend_per_ad_day_log(active, run_days, new_pw, video_share, carousel_share, placements, cat, platform, brand_eff, eps):
    base = 6.25 + (0.42 if platform == "google" else 0.0)
    return (base + CAT_EFFECT.get(cat, 0.0) - 0.16 * math.log(max(active, 1)) + 0.20 * math.log1p(run_days) - 0.10 * math.log1p(new_pw)
            + 0.55 * video_share + 0.10 * carousel_share + 0.14 * math.log1p(placements) + brand_eff + eps)


# ───────────── designed competitors ─────────────

DESIGN = [
    # match, model, meta active, google active, video, carousel, new/wk, median run days, placements, themes, followers (ig, fb, yt), organic clicks/mo, strength
    ("ola", "S1 Pro", 118, 46, 0.46, 0.18, 9.0, 24, 3.6, {"price_offer": .34, "finance_emi": .20, "launch_new": .16, "performance": .14, "festive_seasonal": .10, "social_proof": .06}, (912000, 1450000, 486000), 420000, 0.93),
    ("ather", "450X", 84, 38, 0.56, 0.16, 5.5, 36, 3.1, {"features_tech": .30, "performance": .24, "trial_demo": .18, "availability_network": .12, "quality_trust": .08, "social_proof": .08}, (538000, 402000, 351000), 310000, 0.86),
    ("tvs", "iQube", 66, 30, 0.38, 0.22, 3.5, 44, 2.8, {"quality_trust": .28, "availability_network": .20, "savings": .20, "finance_emi": .16, "festive_seasonal": .16}, (1210000, 3900000, 1020000), 260000, 0.80),
    ("bajaj|chetak", "Chetak", 41, 18, 0.34, 0.24, 2.0, 58, 2.4, {"brand_story": .30, "quality_trust": .25, "price_offer": .20, "launch_new": .15, "exchange_upgrade": .10}, (268000, 610000, 144000), 150000, 0.68),
    ("vida|hero", "V2", 29, 14, 0.42, 0.14, 1.5, 49, 2.2, {"finance_emi": .25, "availability_network": .25, "trial_demo": .20, "price_offer": .20, "savings": .10}, (121000, 233000, 88000), 90000, 0.57),
]
BRAND_DESIGN = ("voltra", "S2", 22, 9, 0.40, 0.20, 1.5, 41, 2.5, {"trial_demo": .35, "exchange_upgrade": .25, "performance": .25, "launch_new": .15}, (46000, 71000, 19000), 38000, 0.42)


def design_for(name, is_brand=False):
    n = (name or "").lower()
    if is_brand:
        return BRAND_DESIGN
    for d in DESIGN:
        if re.search(d[0], n):
            return d
    r = rng("design", n)
    themes = ["price_offer", "performance", "features_tech", "quality_trust", "finance_emi", "trial_demo", "launch_new"]
    r.shuffle(themes)
    w = [0.34, 0.26, 0.2, 0.2]
    return (n, (name or "Model").split()[-1], r.randint(18, 70), r.randint(8, 28), r.uniform(0.25, 0.55), r.uniform(0.1, 0.25), r.uniform(1, 5), r.randint(25, 60), r.uniform(2, 3.5),
            dict(zip(themes[:4], w)), (r.randint(30000, 400000), r.randint(50000, 700000), r.randint(10000, 200000)), r.randint(40000, 200000), r.uniform(0.4, 0.75))


CITIES = ["Bengaluru", "Chennai", "Hyderabad", "Pune", "Kochi"]
COPY = {
    "price_offer": [("Flat ₹{amt} off on the {model}", "Festive price drop on the {brand} {model}. Offer valid till stocks last — book online today."),
                    ("{model} now starting at ₹{price}", "The best deal of the season. Get benefits worth ₹{amt} when you book this week."),
                    ("Sirf ₹{price} mein {model}", "Kam daam, zyada dum. Limited period offer in {city} — hurry."),
                    ("Save ₹{amt} this month", "Cashback and discount on every {brand} scooter. Offer ends soon.")],
    "finance_emi": [("EMI from ₹{emi} per month", "Own the {model} with zero down payment and no-cost EMI. Loan approval in minutes."),
                    ("Zero down payment. Easy EMI.", "Ride home the {brand} {model} today — finance from leading banks, instalments from ₹{emi}/month."),
                    ("{model} at ₹{emi}/month", "0% interest for 12 months on select variants. Apply for a loan online.")],
    "exchange_upgrade": [("Exchange your old scooter", "Trade-in your petrol two-wheeler and upgrade to the {model}. Exchange bonus on every swap."),
                         ("Purani scooter badlo, {model} le jao", "Upgrade today with an exchange offer in {city}."),
                         ("Upgrade to electric", "Bring your old bike, exchange it in 30 minutes at our store.")],
    "performance": [("{km} km range. One charge.", "The {model} goes further — top speed 90 kmph, 0 to 40 in 3.3 seconds."),
                    ("0-40 in 3.3 seconds", "Pick up that leaves traffic behind. {km} km certified range, fast charging."),
                    ("Range that lasts the week", "More torque, more power, more km. This is performance, electrified.")],
    "features_tech": [("A scooter with a touchscreen dashboard", "Navigation, Bluetooth calls and OTA software updates on the {brand} {model}. Smart features, every ride."),
                      ("Your scooter, now connected", "The {brand} app shows charge, range and ride stats. Tech that keeps getting better."),
                      ("Smart. Connected. Yours.", "Cruise control, hill-hold and a 7-inch display — features you will actually use.")],
    "trial_demo": [("Book a test ride in {city}", "Feel the {model} before you decide. Free home test ride — pick a slot that suits you."),
                   ("Test ride the {model} today", "Chala ke dekho. Book your ride online in 30 seconds."),
                   ("Try it this weekend", "Book a demo at your nearest {brand} experience centre.")],
    "availability_network": [("Now in {city}", "New {brand} showroom open near you. Service network across 120+ cities."),
                             ("1,400+ fast charging points", "Our charging grid keeps growing. Find a station near you on the app."),
                             ("A dealer near you", "Sales, service and spares — available across {city}. Visit the experience centre.")],
    "savings": [("Stop paying for petrol", "Running cost of just 25 paise per km. Save up to ₹{amt} a year on fuel."),
                ("Petrol ka kharcha? Bhool jao.", "Paisa vasool ride — bachat every single day with the {model}."),
                ("Save more every km", "Lower cost of ownership than any petrol scooter. Do the maths.")],
    "sustainability": [("Zero emission rides", "A cleaner ride for a greener city. Go electric with {brand}."),
                       ("Clean air starts here", "Eco-friendly, silent and sustainable — the {model}.")],
    "quality_trust": [("8-year battery warranty", "Built to last with a metal body and IP67-rated battery. Safety you can trust."),
                      ("Bharosa that rides with you", "Reliable, durable and certified. Extended warranty on the {model}."),
                      ("Trusted by Indian families", "Quality engineering, 5 years of warranty and a service promise.")],
    "launch_new": [("Introducing the all-new {model}", "Meet the {brand} {model}. Bookings open now."),
                   ("The new {model} is here", "Just launched — pre-book yours online today."),
                   ("Naya {model}. Naya andaaz.", "Unveiling the next generation. Now available in {city}.")],
    "festive_seasonal": [("Diwali comes early", "Festive benefits on the {model} this Dussehra and Diwali. Celebrate with a new ride."),
                         ("Onam special in {city}", "Festival offers for the season of new beginnings."),
                         ("Year-end celebration", "Ring in the new year on a {brand}.")],
    "social_proof": [("5 lakh+ riders and counting", "India's favourite electric scooter. Rated 4.6 by owners."),
                     ("No. 1 in customer reviews", "See why customers love the {model}. Award-winning design.")],
    "brand_story": [("Made in India. Made for you.", "A legacy of engineering, an iconic design — the {brand} story continues."),
                    ("Feel the freedom", "Style that turns heads. The {model} is more than a ride, it is a statement."),
                    ("Since 1972, reimagined", "Heritage meets the future. Proud to be yours.")],
}
# Copy the lexicons cannot place: these are what the ladder should send down a rung.
VAGUE = [("Some rides stay with you", "{brand} {model}."), ("It is time", "You know what to do."), ("Monday, sorted", "{model}. That is all."), ("Hello, {city}", "See you on the road."),
         ("Aaj kuch alag", "{brand} ke saath."), ("Two wheels, one plan", "{model} from {brand}."), ("Ready when you are", "The {model}."), ("The quiet one", "{brand}.")]
CTAS = {"trial_demo": "Book Now", "price_offer": "Get Offer", "finance_emi": "Apply Now", "launch_new": "Learn More", "availability_network": "Get Directions", "exchange_upgrade": "Get Quote"}
COMMENTS = [("Mast scooter hai, range bhi badhiya", 1), ("Bahut accha experience, service bhi sahi", 1), ("Love the design, booked mine yesterday", 1), ("Best decision, saving so much on petrol", 1),
            ("Zabardast pickup 🔥", 1), ("Price kitna hai on road?", 0), ("Showroom in Kochi available?", 0), ("EMI details please", 0), ("When is delivery starting in Pune", 0),
            ("Service bilkul bekar hai, 3 hafte se scooter showroom me pada hai", -1), ("Worst after sales, nobody picks the call", -1), ("Battery issue within 2 months, very disappointed", -1),
            ("Software update ke baad problem aa rahi hai", -1), ("Ghatiya build quality, paisa barbaad", -1), ("Not good, range is not what they claim", -1), ("Accha nahi hai, mat lo", -1),
            ("Good scooter but service is slow", 0), ("Nice", 1), ("Delivery delayed again 😡", -1), ("Paisa vasool, family loves it ❤️", 1)]
KEYWORDS = [("electric scooter", 301000), ("best electric scooter in india", 74000), ("electric scooter price", 110000), ("electric scooter range", 22000), ("electric scooter showroom near me", 40500),
            ("ev scooter emi", 9900), ("electric scooter with highest range", 18100), ("electric scooty for ladies", 27100), ("electric scooter under 1 lakh", 49500), ("electric scooter charging time", 8100),
            ("electric scooter subsidy", 14800), ("electric scooter test ride", 5400), ("electric bike vs petrol bike", 6600), ("best ev scooter 2026", 33100), ("electric scooter battery warranty", 4400),
            ("fast charging electric scooter", 3600), ("electric scooter exchange offer", 2900), ("family electric scooter", 12100), ("electric scooter top speed", 9900), ("electric scooter on road price bangalore", 8100)]


def _iso(d):
    return d.isoformat()


def _fill(tpl, brand, model, r):
    amt = r.choice(["5,000", "8,000", "10,000", "12,500", "15,000", "20,000"])
    return tpl.format(brand=brand, model=model, city=r.choice(CITIES), amt=amt, price=r.choice(["79,999", "94,999", "1,09,999", "1,24,999"]), emi=r.choice(["1,999", "2,499", "2,999", "3,499"]), km=r.choice(["110", "126", "151", "161"]))


def _ads(ent, d, end, r):
    _, model, n_meta, n_google, video, carousel, new_pw, run_med, plc, themes, _, _, _ = d
    keys, weights = list(themes.keys()), list(themes.values())
    out = []
    surfaces = ["facebook", "instagram", "audience_network", "messenger"]

    def one(platform, i, active):
        vague = r.random() < 0.11
        theme = r.choices(keys, weights)[0]
        head, body = r.choice(VAGUE) if vague else r.choice(COPY[theme])
        if active:
            run = r.randint(1, 27) if r.random() < min(0.85, new_pw * 4.0 / max(n_meta if platform == "meta" else n_google, 1)) else int(28 + r.lognormvariate(math.log(max(run_med, 5)), 0.45))
            first, last = end - datetime.timedelta(days=min(run, 400)), end
        else:
            stop = end - datetime.timedelta(days=r.randint(8, 170))
            first, last = stop - datetime.timedelta(days=r.randint(6, 70)), stop
        x = r.random()
        if platform == "meta":
            fmt = "video" if x < video else "carousel" if x < video + carousel else "image"
            k = max(1, min(4, int(round(r.gauss(plc, 0.7)))))
            place = surfaces[:2][:k] if k <= 2 else surfaces[:k]
        else:
            fmt = "video" if x < video * 0.5 else "image" if x < video * 0.5 + 0.3 else "text"
            place = ["youtube"] if fmt == "video" else ["search"] if fmt == "text" else ["display", "youtube"]
        return {
            "competitor_key": ent["key"], "competitor": ent["name"], "platform": platform, "ad_id": "demo-%s-%s-%04d%s" % (slug(ent["name"]), platform, i, "" if active else "x"),
            "first_seen": _iso(first), "last_seen": _iso(last), "active": bool(active), "format": fmt, "placements": place,
            "headline": _fill(head, ent["name"].split()[0] if len(ent["name"].split()) > 1 else ent["name"], model, r), "body": _fill(body, ent["name"], model, r),
            "cta": "Learn More" if vague else CTAS.get(theme, "Learn More"), "landing_url": "https://%s/%s" % (ent.get("domain") or (slug(ent["name"]) + ".example"), slug(model)),
            "media_urls": [], "regions": ["IN"], "raw": {"designed_theme": None if vague else theme, "demo": True},
        }
    for i in range(n_meta):
        out.append(one("meta", i + 1, True))
    for i in range(int(n_meta * 0.45)):
        out.append(one("meta", i + 1, False))
    for i in range(n_google):
        out.append(one("google", i + 1, True))
    for i in range(int(n_google * 0.4)):
        out.append(one("google", i + 1, False))
    return out


def _posts(ent, d, end, r):
    followers, strength = d[10], d[12]
    out = []
    for platform, fol, n, er in (("instagram", followers[0], int(26 + 30 * strength), 0.012), ("facebook", followers[1], int(18 + 22 * strength), 0.0035), ("youtube", followers[2], int(6 + 12 * strength), 0.02)):
        for i in range(n):
            day = end - datetime.timedelta(days=int(i * 182.0 / n) + r.randint(0, 3))
            theme = r.choices(list(d[9].keys()), list(d[9].values()))[0]
            head, body = r.choice(COPY[theme])
            eng = fol * er * r.lognormvariate(0, 0.5) * (0.7 + 0.6 * strength)
            ptype = "video" if platform == "youtube" else r.choice(["reel", "reel", "image", "carousel"]) if platform == "instagram" else r.choice(["video", "image", "link"])
            views = eng * r.uniform(14, 40) if ptype in ("video", "reel") else None
            out.append({"competitor_key": ent["key"], "competitor": ent["name"], "platform": platform, "post_id": "demo-%s-%s-%03d" % (slug(ent["name"]), platform[:2], i + 1), "date": _iso(day),
                        "post_type": ptype, "text": _fill(head + ". " + body, ent["name"], d[1], r), "url": "https://%s.example/%s/%d" % (platform, slug(ent["name"]), i + 1),
                        "likes": round(eng * 0.86), "comments": round(eng * 0.09), "shares": round(eng * 0.05) if platform != "youtube" else None, "views": round(views) if views else None, "followers": fol})
    return out


def _comments(ent, posts, r):
    out = []
    fb = [p for p in posts if p["platform"] == "facebook"][:4]
    lean = {"ola": -0.25, "ather": 0.2, "tvs": 0.15}.get(ent["name"].split()[0].lower(), 0.0)
    for p in fb:
        for j in range(5):
            pool = [c for c in COMMENTS if (c[1] >= 0 if r.random() < 0.6 + lean else c[1] <= 0)]
            text, _ = r.choice(pool)
            out.append({"competitor_key": ent["key"], "platform": "facebook", "post_id": p["post_id"], "comment_id": "%s-c%d" % (p["post_id"], j + 1), "date": p["date"], "text": text})
    return out


def _months(end, n=6):
    out, y, m = [], end.year, end.month
    for _ in range(n):
        out.append("%04d-%02d-01" % (y, m))
        y, m = (y, m - 1) if m > 1 else (y - 1, 12)
    return out[::-1]


def _seo(ent, d, months, r):
    out = []
    clicks = d[11]
    for i, mo in enumerate(months):
        true = clicks * (0.9 + 0.035 * i) * r.lognormvariate(0, 0.05)
        kws = true / 38.0
        for src, bias in (("demo:dataforseo", 1 / 1.25), ("demo:ahrefs", 1 / 0.95), ("demo:semrush", 1 / 0.72)):
            est = true * bias * r.lognormvariate(0, 0.12)
            out.append({"competitor_key": ent["key"], "domain": ent.get("domain") or "", "geo": "IN", "month": mo, "source": src, "est_traffic": round(est), "keywords": round(kws * r.uniform(0.9, 1.1)),
                        "top3": round(kws * 0.08 * d[12]), "top10": round(kws * 0.26 * d[12])})
    return out


def _serp(ents, designs, end):
    out = []
    for kw, vol in KEYWORDS:
        scored = []
        for e, d in zip(ents, designs):
            r = rng("serp", kw, e["key"])
            scored.append((d[12] * r.uniform(0.55, 1.25), e))
        scored.sort(key=lambda x: -x[0])
        pos = 0
        for score, e in scored:
            pos += rng("gap", kw, e["key"]).randint(1, 4)
            if score < 0.3 or pos > 30 or not e.get("domain"):
                continue
            out.append({"keyword": kw, "geo": "IN", "date": _iso(end), "domain": e["domain"], "position": pos, "url": "https://%s/%s" % (e["domain"], slug(kw)), "volume": vol})
    return out


def panel(months, seed="panel"):
    """The synthetic calibration panel: 14 anonymous client brands × the window's months × (meta, google, search)."""
    pts = []
    for b in range(PANEL_BRANDS):
        r = rng(seed, "brand", b)
        key = hashlib.sha256(("demo-panel-brand-%d" % b).encode()).hexdigest()
        cat = PANEL_CATEGORIES[b % len(PANEL_CATEGORIES)]
        size = r.lognormvariate(math.log(34), 1.0)
        eff = {"meta": r.gauss(0, 0.10), "google": r.gauss(0, 0.10)}
        video, carousel, run_med, plc = r.uniform(0.15, 0.6), r.uniform(0.08, 0.3), r.uniform(18, 70), r.uniform(1.6, 3.8)
        clicks = r.lognormvariate(math.log(60000), 0.9)
        for mo in months:
            y, m = int(mo[:4]), int(mo[5:7])
            days = (datetime.date(y + (m == 12), (m % 12) + 1, 1) - datetime.date(y, m, 1)).days
            for platform in ("meta", "google"):
                active = max(2, int(round(size * (0.42 if platform == "google" else 1.0) * r.lognormvariate(0, 0.14))))
                new_pw = max(0.2, active * r.uniform(0.03, 0.09))
                run = run_med * r.lognormvariate(0, 0.12)
                v, c = min(0.9, max(0.0, video + r.gauss(0, 0.04))), min(0.6, max(0.0, carousel + r.gauss(0, 0.03)))
                y_log = spend_per_ad_day_log(active, run, new_pw, v, c, plc, cat, platform, eff[platform], r.gauss(0, 0.07))
                pts.append({"brand_key": key, "category_key": cat, "geo": "IN", "platform": platform, "month": mo, "truth": round(math.exp(y_log) * active * days), "truth_unit": "INR",
                            "footprint": {"active_ads": active, "run_days": round(run, 1), "new_creatives_per_week": round(new_pw, 2), "video_share": round(v, 3), "carousel_share": round(c, 3), "placements": round(plc, 2),
                                          "format_mix": {"video": round(v, 3), "carousel": round(c, 3), "image": round(max(0.0, 1 - v - c), 3)}}})
            true = clicks * r.lognormvariate(0, 0.06)
            bias = SEARCH_BIAS[cat] * math.exp(r.gauss(0, 0.01))
            brand_bias = math.exp(rng(seed, "sb", b).gauss(0, 0.16))
            pts.append({"brand_key": key, "category_key": cat, "geo": "IN", "platform": "search", "month": mo, "truth": round(true), "truth_unit": "clicks",
                        "footprint": {"est_traffic": {"dataforseo": round(true / (bias * brand_bias) * r.lognormvariate(0, 0.08)), "ahrefs": round(true / (bias * brand_bias * 0.8) * r.lognormvariate(0, 0.1)),
                                                      "semrush": round(true / (bias * brand_bias * 0.62) * r.lognormvariate(0, 0.1))}}})
    return pts


def build(inp):
    """{brand:{name,key,domain}, competitors:[{name,key,domain}], end:'YYYY-MM-DD'} → {ads, posts, comments, seo, serp, calibration, summary}"""
    end = datetime.date.fromisoformat(str(inp.get("end"))[:10]) if inp.get("end") else datetime.date.today()
    months = _months(end)
    ents = [dict(inp["brand"], is_brand=True)] if inp.get("brand") else []
    ents += [dict(c, is_brand=False) for c in inp.get("competitors") or []]
    ads, posts, comments, seo, designs = [], [], [], [], []
    for e in ents:
        d = design_for(e["name"], e.get("is_brand"))
        designs.append(d)
        r = rng("market", e["name"])
        a = _ads(e, d, end, r)
        ads += a
        if not e.get("is_brand"):       # the brand's own posts come from its connected accounts (first-party), not from here
            p = _posts(e, d, end, r)
            posts += p
            comments += _comments(e, p, r)
        seo += _seo(e, d, months, r)
    cal = panel(months)
    log("demo market: %d ads, %d posts, %d comments, %d search rows for %d brand(s); calibration panel of %d synthetic client brands (%d points)" % (
        len(ads), len(posts), len(comments), len(seo), len(ents), PANEL_BRANDS, len(cal)))
    return {"ads": ads, "posts": posts, "comments": comments, "seo": seo, "serp": _serp(ents, designs, end), "calibration": cal, "months": months,
            "summary": {"ads": len(ads), "posts": len(posts), "comments": len(comments), "seo": len(seo), "calibration": len(cal)}}


COMMANDS = {"demomarket_build": build}
