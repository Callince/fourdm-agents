"""Pure HTML → facts parsers. No network, no Scrapy: the spider, the Selenium renderer, the Apify
path, the demo fixture and the unit tests all go through these same functions.

Everything returned here is something that was literally found in the page. Nothing is inferred
beyond a URL/keyword classification, and classifications are named as such (`kind`).
"""
import json
import re
from urllib.parse import urljoin, urlparse, urldefrag

MAX_TEXT = 5000  # characters of body copy kept per page

CTA_RE = re.compile(
    r"\b(buy|book|order|shop|get|start|try|sign\s?up|register|enquir|inquir|contact|call|download|request|subscribe|apply|"
    r"test[\s-]?ride|test[\s-]?drive|demo|quote|find\s+(a|an|your)|locate|whatsapp|chat|join|reserve|pre[\s-]?book|"
    r"add\s+to\s+(cart|bag)|check|explore|compare|see\s+(offer|price|plan)|configure|schedule|talk\s+to|learn\s+more|know\s+more|view\s+(offer|price)|claim|avail)\b",
    re.I,
)
STRONG_CTA_RE = re.compile(
    r"\b(buy|book|order|sign\s?up|register|enquir|inquir|request|subscribe|apply|test[\s-]?ride|test[\s-]?drive|demo|quote|"
    r"whatsapp|reserve|pre[\s-]?book|add\s+to\s+(cart|bag)|check\s?out|schedule|talk\s+to|claim|call)\b",
    re.I,
)

PRICE_RE = re.compile(
    r"(?<![A-Za-z])(?P<cur>₹|Rs\.?|INR|US\$|\$|€|£|AED|SGD|AUD)\s?(?P<num>\d{1,3}(?:[,\s]\d{2,3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s?(?P<unit>lakhs?|lacs?|crores?|cr|k|L)?(?![\w])",
    re.I,
)
CUR = {"₹": "INR", "rs": "INR", "rs.": "INR", "inr": "INR", "$": "USD", "us$": "USD", "€": "EUR", "£": "GBP", "aed": "AED", "sgd": "SGD", "aud": "AUD"}

SOCIAL = {
    "facebook": re.compile(r"https?://(?:www\.|m\.)?facebook\.com/(?!sharer|share|tr\b|dialog|plugins)[\w.\-/]+", re.I),
    "instagram": re.compile(r"https?://(?:www\.)?instagram\.com/[\w.\-]+", re.I),
    "linkedin": re.compile(r"https?://(?:[a-z]{2,3}\.)?linkedin\.com/(?:company|school|showcase|in)/[\w.\-%]+", re.I),
    "youtube": re.compile(r"https?://(?:www\.)?youtube\.com/(?:@|c/|channel/|user/)[\w.\-@]+", re.I),
    "x": re.compile(r"https?://(?:www\.)?(?:twitter|x)\.com/(?!intent|share|home)[\w]+", re.I),
    "tiktok": re.compile(r"https?://(?:www\.)?tiktok\.com/@[\w.\-]+", re.I),
    "pinterest": re.compile(r"https?://(?:[a-z]{2}\.|www\.)?pinterest\.[a-z.]+/[\w.\-]+", re.I),
    "threads": re.compile(r"https?://(?:www\.)?threads\.net/@[\w.\-]+", re.I),
}
WHATSAPP_RE = re.compile(r"https?://(?:wa\.me/\+?\d+|(?:api|web)\.whatsapp\.com/send[^\s\"'<>]*)", re.I)

# name → (regex over the raw HTML, group index of the id or None). Order matters only for display.
TRACKERS = [
    ("ga4", re.compile(r"\b(G-(?=[A-Z0-9]*\d)[A-Z0-9]{8,12})\b"), 1),
    ("gtm", re.compile(r"\b(GTM-[A-Z0-9]{4,9})\b"), 1),
    ("google_ads", re.compile(r"\b(AW-\d{8,12})\b"), 1),
    ("google_ads", re.compile(r"googleadservices\.com/pagead/conversion(?:_async)?\.js|googleads\.g\.doubleclick\.net/pagead/viewthroughconversion/(\d+)"), 1),
    ("meta_pixel", re.compile(r"fbq\(\s*['\"]init['\"]\s*,\s*['\"]?(\d{8,18})"), 1),
    ("meta_pixel", re.compile(r"facebook\.com/tr\?(?:[^\"'\s>]*?&(?:amp;)?)?id=(\d{8,18})"), 1),
    ("meta_pixel", re.compile(r"connect\.facebook\.net/[\w_]+/fbevents\.js"), None),
    ("universal_analytics", re.compile(r"\b(UA-\d{4,10}-\d{1,3})\b"), 1),
    ("linkedin_insight", re.compile(r"_linkedin_partner_id\s*=\s*['\"](\d+)['\"]"), 1),
    ("linkedin_insight", re.compile(r"snap\.licdn\.com/li\.lms-analytics"), None),
    ("tiktok_pixel", re.compile(r"ttq\.load\(\s*['\"]([A-Z0-9]{12,24})['\"]"), 1),
    ("tiktok_pixel", re.compile(r"analytics\.tiktok\.com/i18n/pixel"), None),
    ("microsoft_clarity", re.compile(r"clarity\.ms/tag/([a-z0-9]{6,14})"), 1),
    ("microsoft_clarity", re.compile(r"\(window,\s*document,\s*['\"]clarity['\"],\s*['\"]script['\"],\s*['\"]([a-z0-9]{6,14})['\"]"), 1),
    ("hotjar", re.compile(r"hjid\s*:\s*(\d{5,9})"), 1),
    ("hotjar", re.compile(r"static\.hotjar\.com/c/hotjar-"), None),
    ("microsoft_ads_uet", re.compile(r"bat\.bing\.com/bat\.js"), None),
    ("x_pixel", re.compile(r"static\.ads-twitter\.com/uwt\.js"), None),
    ("snap_pixel", re.compile(r"sc-static\.net/scevent\.min\.js"), None),
    ("pinterest_tag", re.compile(r"s\.pinimg\.com/ct/core\.js"), None),
    ("floodlight_cm360", re.compile(r"\b(DC-\d{6,10})\b|fls\.doubleclick\.net/activityi"), 1),
    ("hubspot", re.compile(r"js\.hs-scripts\.com/(\d+)\.js"), 1),
    ("segment", re.compile(r"cdn\.segment\.com/analytics\.js"), None),
    ("mixpanel", re.compile(r"cdn\.mxpnl\.com/libs/mixpanel"), None),
    ("amplitude", re.compile(r"cdn\.amplitude\.com/"), None),
    ("moengage", re.compile(r"cdn\.moengage\.com/"), None),
    ("clevertap", re.compile(r"clevertap\.com/[\w/.\-]*clevertap\.min\.js|wzrk_"), None),
    ("webengage", re.compile(r"webengage\.co(?:m)?/js/"), None),
    ("criteo", re.compile(r"static\.criteo\.net/js/ld/ld\.js"), None),
    ("taboola", re.compile(r"cdn\.taboola\.com/libtrc"), None),
    ("outbrain", re.compile(r"amplify\.outbrain\.com/cp/obtp\.js"), None),
    ("adroll", re.compile(r"s\.adroll\.com/j/"), None),
    ("quora_pixel", re.compile(r"a\.quora\.com/qevents\.js"), None),
    ("reddit_pixel", re.compile(r"redditstatic\.com/ads/pixel\.js"), None),
    ("onetrust", re.compile(r"cdn\.cookielaw\.org/"), None),
    ("cookiebot", re.compile(r"consent\.cookiebot\.com/"), None),
    ("shopify", re.compile(r"cdn\.shopify\.com/"), None),
]
# Which paid platform a tag is evidence for (a tag proves the capability to track/retarget, not spend).
TAG_PLATFORM = {
    "meta_pixel": "Meta", "google_ads": "Google Ads", "linkedin_insight": "LinkedIn", "tiktok_pixel": "TikTok",
    "microsoft_ads_uet": "Microsoft Ads", "x_pixel": "X", "snap_pixel": "Snapchat", "pinterest_tag": "Pinterest",
    "floodlight_cm360": "DV360 / CM360", "criteo": "Criteo", "taboola": "Taboola", "outbrain": "Outbrain", "adroll": "AdRoll",
    "quora_pixel": "Quora", "reddit_pixel": "Reddit",
}

def _kr(alts):
    return re.compile(r"(?<![a-z])(?:%s)(?![a-z])" % alts, re.I)


KIND_RULES = [
    ("checkout", _kr(r"cart|checkout|basket|bag")),
    ("lead", _kr(r"test[-_]?rides?|test[-_]?drives?|book|booking|book[-_]?(?:a|an|now|online|your)[-_\w]*|demo|enquiry|enquire|inquiry|quote|get[-_]?a[-_]?quote|register|registration|sign[-_]?up|apply|apply[-_](?:now|online)|get[-_]started|request[-_]?(?:a[-_]|an[-_]|your[-_])?(?:demo|quote|callback|call|info|consultation|appointment|test[-_]?ride|test[-_]?drive)|callback|reserve|pre[-_]?book|free[-_]trial|trial")),
    ("store_locator", _kr(r"dealers?|dealer[-_]?locator|store[-_]?locator|stores?|locator|locate[-_\w]*|showrooms?|experience[-_]?cent(?:er|re)s?|find[-_]?(?:us|a)[-_\w]*|outlets?|branches|where[-_]to[-_]buy|service[-_]cent(?:er|re)s?")),
    ("pricing", _kr(r"pricing|prices?|plans?|emi|finance|offers?|deals?|subsidy")),
    ("contact", _kr(r"contact[-_\w]*|support|help|reach[-_]us|customer[-_]care")),
    ("blog", _kr(r"blogs?|news|press|stories|articles?|media|journal|insights?|resources|handbook|guides?|podcasts?|books?")),
    ("legal", _kr(r"privacy[-_\w]*|terms[-_\w]*|cookies?[-_\w]*|legal|disclaimer|refund[-_\w]*|policy|policies|sitemap")),
    ("careers", _kr(r"careers?|jobs?|join[-_]us|hiring")),
    ("about", _kr(r"about[-_\w]*|company|our[-_]story|team|investors?|sustainability")),
    ("product", _kr(r"products?|shop|collections?|catalog(?:ue)?|models?|range|scooters?|bikes?|cars?|vehicles?|p|pd|features|specs?|specifications?|variants?|compare|solutions?|services?")),
]
BLOG_ROOT = re.compile(r"blogs?|news|press|stories|articles?|journal|insights?|resources|guides?|podcasts?|books?|learn|academy|docs?|kb|faqs?", re.I)
KIND_PRIORITY = {"lead": 0, "product": 1, "pricing": 1, "store_locator": 2, "contact": 2, "checkout": 2, "home": 0, "about": 3, "other": 3, "blog": 5, "careers": 6, "legal": 7}

SKIP_EXT = re.compile(r"\.(?:jpe?g|png|gif|webp|svg|ico|css|js|mjs|json|xml|pdf|zip|gz|mp4|webm|mov|mp3|wav|woff2?|ttf|eot|docx?|xlsx?|pptx?|apk|dmg|exe)(?:$|\?)", re.I)


def clean(s):
    return re.sub(r"\s+", " ", s or "").strip()


def registered_domain(url_or_host):
    """Good-enough eTLD+1 without a public-suffix list (handles co.in, com.au, co.uk …)."""
    host = urlparse(url_or_host).hostname if "://" in (url_or_host or "") else (url_or_host or "")
    host = (host or "").lower().strip(".")
    if host.startswith("www."):
        host = host[4:]
    parts = host.split(".")
    if len(parts) <= 2:
        return host
    if len(parts[-1]) == 2 and parts[-2] in ("co", "com", "net", "org", "gov", "ac", "edu", "ind", "gen", "firm", "nic", "res"):
        return ".".join(parts[-3:])
    return ".".join(parts[-2:])


def same_site(url, root_domain):
    try:
        return registered_domain(url) == root_domain
    except Exception:
        return False


def norm_url(url):
    """Canonical form for the frontier: no fragment, no tracking params, no trailing slash noise."""
    u, _ = urldefrag(url or "")
    p = urlparse(u)
    if p.scheme not in ("http", "https"):
        return ""
    q = "&".join(sorted(kv for kv in p.query.split("&") if kv and not re.match(r"(utm_|fbclid|gclid|msclkid|ref=|_ga)", kv, re.I)))
    path = re.sub(r"/{2,}", "/", p.path or "/")
    if len(path) > 1 and path.endswith("/"):
        path = path[:-1]
    return "%s://%s%s%s" % (p.scheme, (p.netloc or "").lower(), path, ("?" + q) if q else "")


def page_kind(url, title="", schema_types=()):
    p = urlparse(url)
    path = (p.path or "/").lower()
    if path in ("", "/") or re.fullmatch(r"/(index|home)(\.\w+)?", path) or re.fullmatch(r"/(?:[a-z]{2}-[a-z]{2}|en|in|us|uk|hi|fr|de|es|ae|sg|au)/?", path):
        return "home"
    segs = [x for x in path.split("/") if x]
    if len(segs) > 1 and BLOG_ROOT.fullmatch(segs[0]):
        return "blog"  # an article about "booking a demo" is still an article
    for kind, rx in KIND_RULES:
        if rx.search(path):
            return kind
    if any(t in ("Product", "Vehicle", "Car", "Motorcycle", "ProductGroup") for t in schema_types or ()):
        return "product"
    t = (title or "").lower()
    for kind, rx in KIND_RULES:
        if kind in ("lead", "store_locator", "pricing", "contact") and rx.search(t.replace(" ", "-")):
            return kind
    return "other"


def parse_price(m):
    cur = CUR.get(m.group("cur").lower(), m.group("cur").upper())
    try:
        n = float(re.sub(r"[,\s]", "", m.group("num")))
    except ValueError:
        return None
    unit = (m.group("unit") or "").lower()
    if unit.startswith("la") or unit == "l":
        n *= 1e5
    elif unit.startswith("cr"):
        n *= 1e7
    elif unit == "k":
        n *= 1e3
    return {"text": clean(m.group(0)), "currency": cur, "value": n}


def find_prices(text, limit=12):
    out, seen = [], set()
    for m in PRICE_RE.finditer(text or ""):
        p = parse_price(m)
        if not p or p["value"] <= 0:
            continue
        k = (p["currency"], p["value"])
        if k in seen:
            continue
        seen.add(k)
        s = max(0, m.start() - 70)
        p["context"] = clean(text[s:m.end() + 50])
        out.append(p)
        if len(out) >= limit:
            break
    return out


CMS_RULES = [
    ("WordPress", re.compile(r"/wp-content/|/wp-includes/|<meta[^>]+generator[^>]+WordPress", re.I)),
    ("Shopify", re.compile(r"cdn\.shopify\.com/|Shopify\.theme", re.I)),
    ("Magento / Adobe Commerce", re.compile(r"/static/version\d+/frontend/|Magento_|mage/cookies", re.I)),
    ("Wix", re.compile(r"static\.wixstatic\.com|<meta[^>]+generator[^>]+Wix", re.I)),
    ("Squarespace", re.compile(r"static1\.squarespace\.com|<meta[^>]+generator[^>]+Squarespace", re.I)),
    ("Webflow", re.compile(r"data-wf-site=|assets\.website-files\.com|<meta[^>]+generator[^>]+Webflow", re.I)),
    ("Drupal", re.compile(r"/sites/default/files/|drupal-settings-json|<meta[^>]+generator[^>]+Drupal", re.I)),
    ("Next.js (headless)", re.compile(r"/_next/static/|__NEXT_DATA__")),
    ("Nuxt (headless)", re.compile(r"/_nuxt/|window\.__NUXT__")),
    ("Gatsby (headless)", re.compile(r"___gatsby")),
]


def detect_cms(html):
    """Platform signatures in the raw HTML → [names]. Empty = no known signature (not proof of a custom build)."""
    return [name for name, rx in CMS_RULES if rx.search(html or "")]


def detect_tracking(html):
    """{name: [ids…]} for every tag signature found in the raw HTML. An empty list = seen, id not exposed."""
    found = {}
    for name, rx, grp in TRACKERS:
        for m in rx.finditer(html or ""):
            ids = found.setdefault(name, [])
            v = m.group(grp) if grp and m.lastindex and m.group(grp) else None
            if v and v not in ids and len(ids) < 6:
                ids.append(v)
    return found


def _ld_types(node, types, products):
    if isinstance(node, list):
        for n in node:
            _ld_types(n, types, products)
        return
    if not isinstance(node, dict):
        return
    t = node.get("@type")
    for tt in (t if isinstance(t, list) else [t]):
        if isinstance(tt, str):
            types.add(tt)
            if tt in ("Product", "Vehicle", "Car", "Motorcycle", "Service", "SoftwareApplication", "Course") and node.get("name"):
                offer = node.get("offers")
                offer = offer[0] if isinstance(offer, list) and offer else offer
                price, cur = None, None
                if isinstance(offer, dict):
                    price = offer.get("price") or offer.get("lowPrice")
                    cur = offer.get("priceCurrency")
                try:
                    price = float(str(price).replace(",", "")) if price not in (None, "") else None
                except ValueError:
                    price = None
                products.append({"name": clean(str(node.get("name")))[:120], "price": price, "currency": cur, "source": "schema.org"})
    for v in node.values():
        if isinstance(v, (dict, list)):
            _ld_types(v, types, products)


def parse_page(html, url, status=200, depth=0):
    """One HTML document → a dict of literal page facts."""
    from bs4 import BeautifulSoup

    html = html or ""
    soup = BeautifulSoup(html, "lxml")
    tracking = detect_tracking(html)

    def meta(*names):
        for n in names:
            el = soup.find("meta", attrs={"name": re.compile("^%s$" % re.escape(n), re.I)}) or soup.find("meta", attrs={"property": re.compile("^%s$" % re.escape(n), re.I)})
            if el and el.get("content"):
                return clean(el["content"])
        return ""

    title = clean(soup.title.get_text()) if soup.title else ""
    types, ld_products = set(), []
    for s in soup.find_all("script", attrs={"type": re.compile("ld\\+json", re.I)}):
        try:
            _ld_types(json.loads(s.string or s.get_text() or ""), types, ld_products)
        except Exception:
            continue
    for el in soup.find_all(attrs={"itemtype": True}):
        types.add(str(el["itemtype"]).rstrip("/").split("/")[-1])

    # links before stripping chrome (nav/footer hold the store locator, socials and contact links)
    base = url
    b = soup.find("base", href=True)
    if b:
        base = urljoin(url, b["href"])
    root = registered_domain(url)
    internal, external, social, phones, emails, whatsapp = [], [], {}, [], [], []
    ctas = []
    for a in soup.find_all("a", href=True):
        href = a["href"].strip()
        text = clean(a.get_text(" "))[:80] or clean(a.get("aria-label") or a.get("title") or "")[:80]
        low = href.lower()
        if low.startswith("tel:"):
            ph = re.sub(r"[^\d+]", "", href[4:])
            if len(ph) >= 7 and ph not in phones:
                phones.append(ph)
            if text:
                ctas.append({"text": text, "href": href, "kind": "call"})
            continue
        if low.startswith("mailto:"):
            em = href[7:].split("?")[0].strip().lower()
            if "@" in em and em not in emails:
                emails.append(em)
            continue
        if low.startswith(("javascript:", "#", "data:")):
            if text and STRONG_CTA_RE.search(text) and len(text) <= 40:
                ctas.append({"text": text, "href": "", "kind": "button"})
            continue
        absu = urljoin(base, href)
        wm = WHATSAPP_RE.match(absu)
        if wm:
            if absu not in whatsapp:
                whatsapp.append(absu[:200])
            ctas.append({"text": text or "WhatsApp", "href": absu[:200], "kind": "whatsapp"})
            continue
        hit = False
        for name, rx in SOCIAL.items():
            m = rx.match(absu)
            if m:
                social.setdefault(name, m.group(0).rstrip("/"))
                hit = True
                break
        if hit:
            continue
        n = norm_url(absu)
        if not n or SKIP_EXT.search(n):
            continue
        if same_site(n, root):
            internal.append({"url": n, "text": text})
            cls = " ".join(a.get("class") or []).lower()
            if text and len(text) <= 40 and (STRONG_CTA_RE.search(text) or (CTA_RE.search(text) and re.search(r"btn|button|cta", cls))):
                ctas.append({"text": text, "href": n, "kind": "link"})
        else:
            external.append(n)
    for btn in soup.find_all(["button"]) + soup.find_all("input", attrs={"type": re.compile("^(submit|button)$", re.I)}):
        text = clean(btn.get_text(" ") if btn.name == "button" else (btn.get("value") or ""))[:60]
        if text and len(text) <= 40 and CTA_RE.search(text):
            ctas.append({"text": text, "href": "", "kind": "button"})
    seen, uniq = set(), []
    for c in ctas:
        k = (c["text"].lower(), c["href"])
        if k not in seen:
            seen.add(k)
            uniq.append(c)
    ctas = uniq[:20]

    forms = []
    for f in soup.find_all("form"):
        fields = []
        for el in f.find_all(["input", "select", "textarea"]):
            typ = (el.get("type") or ("select" if el.name == "select" else "textarea" if el.name == "textarea" else "text")).lower()
            if typ in ("hidden", "submit", "button", "image", "reset"):
                continue
            label = clean(el.get("name") or el.get("placeholder") or el.get("aria-label") or el.get("id") or "")[:40]
            fields.append({"name": label, "type": typ, "required": el.has_attr("required")})
        if not fields:
            continue
        sub = f.find("button") or f.find("input", attrs={"type": re.compile("^submit$", re.I)})
        submit = clean((sub.get_text(" ") if sub is not None and sub.name == "button" else (sub.get("value") if sub is not None else "")) or "")[:60]
        ftypes = [x["type"] for x in fields]
        names = " ".join(x["name"].lower() for x in fields)
        if "password" in ftypes:
            kind = "signup" if (len(fields) >= 3 or re.search(r"sign[-_]?up|register|create|join|trial", (f.get("action") or "") + " " + url, re.I)) else "login"
        elif len(fields) == 1 and (ftypes[0] == "search" or re.search(r"\b(q|s|search|query|keyword)\b", names)):
            kind = "search"
        elif len(fields) <= 2 and ("email" in ftypes or "email" in names) and not re.search(r"phone|mobile|name", names):
            kind = "newsletter"
        else:
            kind = "lead"
        forms.append({"kind": kind, "action": urljoin(base, f.get("action") or "")[:200], "method": (f.get("method") or "get").lower(),
                      "field_count": len(fields), "required_count": sum(1 for x in fields if x["required"]),
                      "fields": [x["name"] or x["type"] for x in fields][:20], "submit": submit})

    h = {}
    for tag in ("h1", "h2", "h3"):
        vals = []
        for el in soup.find_all(tag):
            t = clean(el.get_text(" "))[:160]
            if t and t not in vals:
                vals.append(t)
        h[tag] = vals[:12 if tag != "h1" else 6]

    viewport = bool(soup.find("meta", attrs={"name": re.compile("^viewport$", re.I)}))
    canonical = soup.find("link", rel=lambda v: v and "canonical" in (v if isinstance(v, list) else [v]))
    lang = (soup.html.get("lang") if soup.html else "") or ""
    n_scripts = len(soup.find_all("script"))
    spa_shell = bool(soup.find(id=re.compile(r"^(root|app|__next|__nuxt|___gatsby)$")) or "__NEXT_DATA__" in html or "window.__NUXT__" in html)

    body = soup.find("main") or soup.body or soup
    for el in body.find_all(["script", "style", "noscript", "svg", "template", "iframe", "nav", "footer", "header", "form"]):
        el.decompose()
    text = clean(body.get_text(" "))
    words = len(text.split())

    return {
        "url": norm_url(url) or url, "status": status, "depth": depth, "kind": page_kind(url, title, types),
        "title": title[:200], "meta_description": meta("description", "og:description")[:320], "og_site_name": meta("og:site_name")[:80],
        "h1": h["h1"], "h2": h["h2"], "h3": h["h3"], "text": text[:MAX_TEXT], "word_count": words,
        "ctas": ctas, "forms": forms, "prices": find_prices(text), "schema_types": sorted(types)[:20], "ld_products": ld_products[:20],
        "tracking": tracking, "social": social, "phones": phones[:5], "emails": emails[:5], "whatsapp": whatsapp[:3],
        "internal_links": internal[:300], "external_count": len(set(external)),
        "viewport": viewport, "canonical": (canonical.get("href") if canonical is not None else "") or "", "lang": lang[:12],
        "html_bytes": len(html.encode("utf-8", "ignore")), "scripts": n_scripts, "spa_shell": spa_shell, "cms": detect_cms(html),
    }


def looks_js_rendered(pages):
    """True when the static HTML carries almost no copy (client-rendered app) → worth one browser render."""
    ok = [p for p in pages if p.get("status") == 200]
    if not ok:
        return False
    words = sorted(p.get("word_count", 0) for p in ok)
    median = words[len(words) // 2]
    shell = sum(1 for p in ok if p.get("spa_shell")) >= max(1, len(ok) // 2)
    return median < 60 or (median < 140 and shell and len(ok) <= 3)


def looks_blocked(html):
    low = (html or "")[:6000].lower()
    return any(s in low for s in ("just a moment...", "attention required! | cloudflare", "verify you are human", "captcha", "access denied", "request unsuccessful. incapsula", "pardon our interruption"))
