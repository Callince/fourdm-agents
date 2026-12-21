"""Reading one page of the brand's own site: what it is (page type), what a visitor wants there (intent) and the
text a topic can be drawn from. Pure functions — no network — so the typing rules are testable on saved HTML.

Page types   home | category | product | article | pricing | compare | locator | form | support | about | other
Intents      learn | compare | buy | support | brand

The type comes from the URL pattern first where the pattern is unambiguous (a /compare page is a compare page whatever
markup it carries), then from what the page says about itself (schema.org types, Open Graph type), then from the wider
URL patterns, then from page signals (a short page that is mostly a form is a form). `type_by_path` is the URL part on
its own: it is what a page that could not be fetched is typed with, and the row then says method = path_rules.
"""
import json
import re

PAGE_TYPES = ["home", "category", "product", "article", "pricing", "compare", "locator", "form", "support", "about", "other"]
INTENTS = ["learn", "compare", "buy", "support", "brand"]

# URL patterns, most specific first. Each is matched against the lower-cased path with a leading and trailing slash.
_STRONG = [
    ("form", r"/(thank-?you|thanks|success|confirmation|confirmed)(/|$)"),
    ("compare", r"(/compare|/comparison|-vs-|/versus)"),
    ("pricing", r"/(price|prices|pricing|plans?|emi|finance|financing|loan|offers?|deals?|exchange-offer|quote|on-road-price)(-[a-z0-9-]+)?(/|$)"),
    ("locator", r"/(dealers?|dealer-locator|store-?locator|stores?|showrooms?|locations?|branches|find-a-[a-z-]+|near-me|outlets?|service-cent(re|er)s?)(/|$)"),
    ("form", r"/(test-?ride|test-?drive|book(ing)?|book-[a-z-]+|contact(-us)?|enquir[ey]|inquir[ey]|sign-?up|register|apply|request-[a-z-]+|get-[a-z-]*quote|callback|demo|lead|subscribe)(/|$)"),
]
_WEAK = [
    ("article", r"/(blog|blogs|news|articles?|stories|story|guides?|learn|insights|resources|technology|tech|magazine|press|media|reviews?|journal)(/|$)"),
    ("support", r"/(support|help|faqs?|service|services|warranty|charging|manuals?|returns?|shipping|track(-order)?|care|owners?|how-to)(/|$)"),
    ("about", r"/(about(-us)?|company|careers?|team|our-story|sustainability|investors?|leadership|privacy(-policy)?|terms(-and-conditions)?|legal)(/|$)"),
    ("category", r"/(category|categories|collections?|shop|products|models|range|catalogue|catalog|all-[a-z-]+|c)(/|$)"),
    ("product", r"/(product|products/[^/]+|p|item|items/[^/]+|models/[^/]+|collections/[^/]+/products/[^/]+)(/|$)"),
]
_STRONG_RE = [(t, re.compile(p)) for t, p in _STRONG]
_WEAK_RE = [(t, re.compile(p)) for t, p in _WEAK]

SCHEMA_TYPE = {
    "product": "product", "vehicle": "product", "car": "product", "motorcycle": "product", "productgroup": "product", "softwareapplication": "product",
    "article": "article", "blogposting": "article", "newsarticle": "article", "techarticle": "article", "howto": "article",
    "faqpage": "support", "qapage": "support",
    "store": "locator", "localbusiness": "locator", "autodealer": "locator", "automotivebusiness": "locator",
    "itemlist": "category", "collectionpage": "category", "offercatalog": "category",
    "aboutpage": "about", "contactpage": "form",
}
INTENT_OF = {"home": "brand", "about": "brand", "article": "learn", "category": "compare", "compare": "compare", "product": "compare",
             "pricing": "buy", "locator": "buy", "form": "buy", "support": "support", "other": "learn"}

_PRICE_RE = re.compile(r"(₹|rs\.?\s?|inr\s?|\$|€|£|usd\s?|aed\s?)\s?\d[\d,]*(\.\d+)?", re.I)
_WORD_RE = re.compile(r"[A-Za-zÀ-ɏऀ-ॿ][A-Za-zÀ-ɏऀ-ॿ'’-]*")


def norm_path(path):
    """'/S2/Price/?utm=x#top' → '/s2/price' ('/' stays '/'). Query strings and fragments are not part of a page."""
    p = str(path or "").strip()
    if "://" in p:
        from urllib.parse import urlparse
        p = urlparse(p).path
    p = p.split("#")[0].split("?")[0].strip()
    if not p.startswith("/"):
        p = "/" + p
    p = re.sub(r"/{2,}", "/", p)
    if len(p) > 1 and p.endswith("/"):
        p = p[:-1]
    return p


def type_by_path(path):
    """Page type from the URL alone. Never fails; an unknown pattern is 'other'."""
    p = norm_path(path).lower()
    if p in ("/", "/index.html", "/index.php", "/home", "/en", "/en-in", "/in"):
        return "home"
    q = p + "/"
    for t, rx in _STRONG_RE:
        if rx.search(q):
            return t
    for t, rx in _WEAK_RE:
        if rx.search(q):
            return t
    return "other"


def _strong_type(path):
    q = norm_path(path).lower() + "/"
    for t, rx in _STRONG_RE:
        if rx.search(q):
            return t
    return None


def intent_of(page_type, has_form=False, has_price=False):
    """What a visitor on this kind of page is trying to do."""
    if page_type == "product" and has_price and has_form:
        return "buy"
    return INTENT_OF.get(page_type, "learn")


def _schema_types(soup):
    out = []

    def walk(o):
        if isinstance(o, dict):
            t = o.get("@type")
            for x in (t if isinstance(t, list) else [t]):
                if isinstance(x, str):
                    out.append(x.strip().lower())
            for v in o.values():
                walk(v)
        elif isinstance(o, list):
            for v in o:
                walk(v)
    for s in soup.find_all("script", attrs={"type": re.compile("ld\\+json", re.I)}):
        try:
            walk(json.loads(s.string or s.get_text() or ""))
        except Exception:
            continue
    for el in soup.find_all(attrs={"itemtype": True}):
        out.append(str(el.get("itemtype")).rstrip("/").split("/")[-1].lower())
    return out


def _has_form(soup):
    """A form a visitor fills in: at least two typed fields, and not the site search or a newsletter box."""
    for f in soup.find_all("form"):
        role = " ".join([str(f.get("role") or ""), str(f.get("id") or ""), " ".join(f.get("class") or []), str(f.get("action") or "")]).lower()
        if "search" in role:
            continue
        fields = [i for i in f.find_all(["input", "select", "textarea"])
                  if str(i.get("type") or "text").lower() not in ("hidden", "submit", "button", "search", "image", "reset")]
        if len(fields) >= 2:
            return True
    return False


def _has_price(soup, text, schema):
    if soup.find(attrs={"itemprop": re.compile("^(price|lowprice|highprice)$", re.I)}):
        return True
    if soup.find("meta", attrs={"property": re.compile("^(product:price:amount|og:price:amount)$", re.I)}):
        return True
    if any(t in ("offer", "aggregateoffer") for t in schema):
        return True
    if soup.find(class_=re.compile(r"(^|[-_ ])(price|pricing|amount|mrp)([-_ ]|$)", re.I)) and _PRICE_RE.search(text):
        return True
    return len(_PRICE_RE.findall(text)) >= 2


def parse_html(html, url="", status=200):
    """One fetched page → the row for site_pages plus the text a topic is drawn from.
    → {page_path, url, status, title, h1, word_count, has_form, has_price, page_type, intent, schema[], text, type_from}"""
    from bs4 import BeautifulSoup
    soup = BeautifulSoup(html or "", "lxml")
    title = (soup.title.get_text(" ", strip=True) if soup.title else "")[:300]
    h1el = soup.find("h1")
    h1 = (h1el.get_text(" ", strip=True) if h1el else "")[:300]
    schema = _schema_types(soup)
    og = soup.find("meta", attrs={"property": "og:type"})
    og_type = str(og.get("content") or "").strip().lower() if og else ""
    has_form = _has_form(soup)
    for junk in soup(["script", "style", "noscript", "template", "svg", "iframe"]):
        junk.decompose()
    full_text = soup.get_text(" ", strip=True)
    for chrome in soup(["nav", "header", "footer", "aside"]):
        chrome.decompose()
    main = soup.find("main") or soup.find(attrs={"role": "main"}) or soup.find("article") or soup.body or soup
    text = re.sub(r"\s+", " ", main.get_text(" ", strip=True))
    words = len(_WORD_RE.findall(text))
    has_price = _has_price(soup, full_text, schema)
    path = norm_path(url)

    ptype, why = None, ""
    if type_by_path(path) == "home":
        ptype, why = "home", "url"
    if not ptype:
        st = _strong_type(path)
        if st:
            ptype, why = st, "url"
    if not ptype:
        for t in schema:
            if t in SCHEMA_TYPE:
                ptype, why = SCHEMA_TYPE[t], "schema.org " + t
                break
    if not ptype and og_type in ("article", "product"):
        ptype, why = og_type, "og:type"
    if not ptype:
        t = type_by_path(path)
        if t != "other":
            ptype, why = t, "url"
    if not ptype:
        if has_form and words < 250:
            ptype, why = "form", "a form on a short page"
        elif has_price and words < 1200:
            ptype, why = "product", "price markup"
        elif words >= 600:
            ptype, why = "article", "long text"
        else:
            ptype, why = "other", "no signal"
    return {
        "page_path": path, "url": url, "status": int(status) if status is not None else None, "title": title, "h1": h1, "word_count": int(words),
        "has_form": bool(has_form), "has_price": bool(has_price), "page_type": ptype, "intent": intent_of(ptype, has_form, has_price),
        "schema": sorted(set(schema))[:12], "text": text[:6000], "type_from": why,
    }


def by_path_only(path, url="", status=None):
    """The row for a page that could not be read: typed from its URL, nothing else known."""
    p = norm_path(path)
    t = type_by_path(p)
    return {"page_path": p, "url": url, "status": status, "title": "", "h1": "", "word_count": None, "has_form": False, "has_price": False,
            "page_type": t, "intent": intent_of(t), "schema": [], "text": "", "type_from": "url", "method": "path_rules"}


def path_words(path):
    """'/technology/battery-range' → 'technology battery range' (a last resort for a topic)."""
    return " ".join(w for w in re.split(r"[^a-z0-9]+", norm_path(path).lower()) if w and not w.isdigit())
