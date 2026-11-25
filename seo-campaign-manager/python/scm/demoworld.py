"""The demo brand's world — ONE deterministic source every slice's demo data derives from, so Search Console
rows, rankings, competitors, crawl, backlinks and AI probes all describe the same synthetic brand.

Everything here is synthetic and is only ever used for a campaign with is_demo = true.
No randomness without a seed: the same call always returns the same value.
"""
import hashlib, math

BRAND = "Voltra Motors"
DOMAIN = "voltramotors.example"
BRAND_TERMS = ["voltra", "voltra motors", "voltra s2", "voltra s1"]
COMPETITORS = [  # (name, domain, authority 0-100, strength 0-1 = how well it ranks overall)
    ("Ather Energy", "atherenergy.com", 68, 0.80),
    ("Ola Electric", "olaelectric.com", 71, 0.74),
    ("TVS iQube", "tvsmotor.com", 76, 0.66),
    ("Bajaj Chetak", "chetak.com", 55, 0.52),
    ("BikeDekho", "bikedekho.com", 82, 0.90),      # publisher / aggregator the user did not list
    ("ZigWheels", "zigwheels.com", 80, 0.85),
]
BRAND_AUTHORITY = 41
BRAND_STRENGTH = 0.42
CITIES = ["Bengaluru", "Chennai", "Hyderabad", "Pune", "Kochi"]
AI_ENGINES = ["chatgpt", "claude", "perplexity", "gemini", "copilot", "google_ai_overview"]

# cluster → (page path, page type, intent, brand affinity 0-1, [(keyword, monthly volume, difficulty 0-100, type)])
CLUSTERS = {
    "electric scooter (category)": ("/electric-scooters", "category", "commercial", 0.35, [
        ("electric scooter", 450000, 78, "category"), ("e scooter", 135000, 74, "category"), ("electric scooty", 201000, 72, "category"),
        ("best electric scooter in india", 90500, 70, "category"), ("electric two wheeler", 49500, 66, "secondary"), ("ev scooter", 60500, 69, "secondary"),
        ("electric scooter for women", 12100, 48, "long_tail"), ("electric scooter under 1 lakh", 33100, 55, "secondary"), ("top 10 electric scooters in india", 27100, 62, "secondary")]),
    "price & on-road cost": ("/s2/price", "product", "transactional", 0.55, [
        ("electric scooter price", 165000, 68, "category"), ("electric scooter on road price", 22200, 52, "secondary"), ("electric scooter emi", 9900, 41, "long_tail"),
        ("electric scooter price in india 2026", 14800, 50, "long_tail"), ("cheapest electric scooter", 18100, 49, "secondary"), ("electric scooter loan", 5400, 38, "long_tail")]),
    "range & battery": ("/technology/battery-range", "article", "informational", 0.60, [
        ("electric scooter range", 40500, 58, "secondary"), ("electric scooter battery life", 14800, 44, "long_tail"), ("electric scooter battery replacement cost", 9900, 40, "long_tail"),
        ("longest range electric scooter", 22200, 54, "secondary"), ("electric scooter with removable battery", 12100, 46, "long_tail"), ("how long does an electric scooter battery last", 6600, 35, "ai")]),
    "charging": ("/charging", "service", "informational", 0.65, [
        ("electric scooter charging", 18100, 47, "secondary"), ("ev charging station near me", 110000, 71, "location"), ("electric scooter charging time", 8100, 36, "long_tail"),
        ("electric scooter charging cost", 6600, 33, "long_tail"), ("how to charge electric scooter at home", 4400, 30, "ai"), ("fast charging electric scooter", 5400, 39, "long_tail")]),
    "subsidy & policy": ("/guides/ev-subsidy", "article", "informational", 0.50, [
        ("electric scooter subsidy", 33100, 51, "secondary"), ("pm e drive subsidy", 27100, 49, "secondary"), ("ev subsidy in karnataka", 5400, 34, "location"),
        ("ev subsidy in tamil nadu", 4400, 33, "location"), ("ev subsidy in maharashtra", 6600, 36, "location"), ("is there subsidy on electric scooter in 2026", 2900, 28, "ai")]),
    "comparisons": ("/compare", "article", "commercial", 0.45, [
        ("ather vs ola", 14800, 45, "secondary"), ("ola vs tvs iqube", 9900, 43, "secondary"), ("voltra s2 vs ather 450x", 1900, 22, "brand"), ("electric scooter vs petrol scooter", 12100, 42, "long_tail"),
        ("which electric scooter is best for daily use", 3600, 30, "ai"), ("electric scooter comparison", 8100, 44, "secondary")]),
    "test ride & buying": ("/s2/test-ride", "service", "transactional", 0.80, [
        ("electric scooter test ride", 6600, 35, "long_tail"), ("book electric scooter online", 5400, 37, "long_tail"), ("electric scooter showroom near me", 74000, 60, "location"),
        ("electric scooter dealers", 8100, 41, "citation"), ("electric scooter exchange offer", 4400, 32, "long_tail")]),
    "ownership & service": ("/owners/service", "service", "informational", 0.70, [
        ("electric scooter service", 9900, 40, "secondary"), ("electric scooter maintenance cost", 6600, 34, "long_tail"), ("electric scooter insurance", 12100, 46, "secondary"),
        ("electric scooter warranty", 3600, 31, "long_tail"), ("electric scooter service centre near me", 14800, 48, "location")]),
    "brand": ("/", "home", "navigational", 1.0, [
        ("voltra", 22200, 20, "brand"), ("voltra motors", 12100, 15, "brand"), ("voltra s2", 18100, 18, "brand"), ("voltra s2 price", 9900, 16, "brand"),
        ("voltra s2 review", 5400, 24, "brand"), ("voltra showroom", 4400, 14, "brand"), ("voltra s2 range", 3600, 15, "brand")]),
}
# Programmatic patterns: {city} × pattern → templated pages
PATTERNS = [("electric scooter showroom in {city}", 2400, 30, "/dealers/{slug}"), ("electric scooter price in {city}", 3600, 34, "/s2/price/{slug}"),
            ("electric scooter on rent in {city}", 1300, 26, None), ("ev charging station in {city}", 2900, 38, "/charging/{slug}")]

EXTRA_PAGES = [("/blog/electric-scooter-buying-guide", "article", "electric scooter (category)"), ("/blog/home-charging-setup", "article", "charging"),
               ("/blog/old-fame-subsidy-explained", "article", "subsidy & policy"), ("/s1", "product", "price & on-road cost"), ("/s2", "product", "price & on-road cost"),
               ("/dealers", "location", "test ride & buying"), ("/about", "other", "brand"), ("/contact", "other", "brand"), ("/faq", "faq", "ownership & service")]


def h(*parts):
    """Deterministic 0..1 from any values."""
    d = hashlib.sha256("|".join(str(p) for p in parts).encode()).digest()
    return int.from_bytes(d[:8], "big") / float(1 << 64)


def slug(s):
    return "".join(c if c.isalnum() else "-" for c in s.lower()).strip("-")


def keywords():
    """Every keyword in the demo universe: [{keyword, cluster, volume, difficulty, kw_type, intent, page}]."""
    out = []
    for cluster, (page, _ptype, intent, _aff, kws) in CLUSTERS.items():
        for kw, vol, diff, typ in kws:
            out.append({"keyword": kw, "cluster": cluster, "volume": vol, "difficulty": diff, "kw_type": typ, "intent": intent, "page": page})
    for pat, vol, diff, path in PATTERNS:
        for i, city in enumerate(CITIES):
            out.append({"keyword": pat.format(city=city.lower()), "cluster": "city pages (programmatic)", "volume": int(vol * (1.5 - 0.2 * i)), "difficulty": diff,
                        "kw_type": "programmatic", "intent": "transactional", "page": path.format(slug=slug(city)) if path else None})
    return out


def pages():
    """Brand site pages: [{path, page_type, cluster}]."""
    seen, out = set(), []
    for cluster, (page, ptype, _i, _a, _k) in CLUSTERS.items():
        if page not in seen:
            seen.add(page); out.append({"path": page, "page_type": ptype, "cluster": cluster})
    for path, ptype, cluster in EXTRA_PAGES:
        if path not in seen:
            seen.add(path); out.append({"path": path, "page_type": ptype, "cluster": cluster})
    for _pat, _v, _d, path in PATTERNS:
        if path:
            for city in CITIES:
                out.append({"path": path.format(slug=slug(city)), "page_type": "location", "cluster": "city pages (programmatic)"})
    return out


def domains():
    return [(DOMAIN, BRAND_AUTHORITY, BRAND_STRENGTH)] + [(d, a, s) for _n, d, a, s in COMPETITORS]


def position(domain, kw, days_ago=0):
    """Organic position (1-100) of `domain` for keyword dict `kw` on the day `days_ago` days before today, or None when
    it does not rank. Deterministic. The brand drifts: some clusters improve, 'subsidy & policy' decays (an outdated
    page), 'comparisons' is lost to aggregators ~40 days ago; brand terms sit at 1-2."""
    name = kw["keyword"]
    if domain == DOMAIN:
        if kw["kw_type"] == "brand":
            base = 1 + int(h("b", name) * 1.6)
        else:
            aff = CLUSTERS.get(kw["cluster"], (None, None, None, 0.5))[3]
            base = 3 + (1 - aff) * 30 + kw["difficulty"] * 0.28 + h("p", name) * 14 - 8
            if kw["kw_type"] == "programmatic":
                base = 6 + h("pp", name) * 22
            if h("nr", name) < 0.14 and kw["kw_type"] not in ("brand",):
                return None
        drift = 0.0
        t = max(0, 480 - days_ago) / 480.0            # 0 (16 months ago) → 1 (today)
        if kw["cluster"] in ("charging", "test ride & buying", "range & battery"):
            drift = -7.0 * t                          # steadily improving
        elif kw["cluster"] == "subsidy & policy":
            drift = 9.0 * t                           # decaying content
        elif kw["cluster"] == "comparisons" and days_ago < 40:
            drift = 6.5                               # recent loss
        elif kw["cluster"] == "ownership & service" and days_ago < 22:
            drift = -4.0                              # recent win
        wobble = (h("w", name, days_ago // 7) - 0.5) * 2.2
        return int(max(1, min(100, round(base + drift + wobble))))
    strength = dict((d, s) for d, _a, s in domains()).get(domain, 0.4)
    if kw["kw_type"] == "brand":
        return None if h("cb", domain, name) < 0.7 else int(4 + h("cb2", domain, name) * 12)
    if h("cnr", domain, name) > 0.55 + strength * 0.5:
        return None
    base = 1 + (1 - strength) * 26 + h("cp", domain, name) * 18 - 4
    if domain in ("bikedekho.com", "zigwheels.com") and kw["cluster"] == "comparisons" and days_ago < 40:
        base -= 6
    return int(max(1, min(100, round(base + (h("cw", domain, name, days_ago // 7) - 0.5) * 2))))


# Share of clicks by organic position (demo CTR curve; real brands measure theirs from Search Console).
CTR = {1: 0.285, 2: 0.157, 3: 0.11, 4: 0.08, 5: 0.072, 6: 0.051, 7: 0.04, 8: 0.032, 9: 0.028, 10: 0.025}


def ctr(pos):
    if pos is None:
        return 0.0
    if pos <= 10:
        return CTR[int(pos)]
    return max(0.001, 0.02 * math.exp(-(pos - 10) / 9.0))


def seasonality(month):
    """Demand multiplier by calendar month (1-12): festive lift Sep-Nov, dip in monsoon."""
    return {1: 0.96, 2: 0.94, 3: 1.02, 4: 1.0, 5: 0.97, 6: 0.9, 7: 0.88, 8: 0.95, 9: 1.08, 10: 1.22, 11: 1.15, 12: 1.0}[int(month)]
