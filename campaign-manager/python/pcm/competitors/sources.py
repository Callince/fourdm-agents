"""Public ad-transparency sources → normalised ad rows.

  Meta Ad Library                 token: Apify `apify/facebook-ads-scraper`        no token: Selenium, best effort
  Google Ads Transparency Center  token: Apify `silva95gustavo/google-ads-scraper` no token: Selenium, best effort

What these sources publish: that an ad ran, its creative, where it pointed, and when. What they do
NOT publish for ordinary commercial ads: spend, impressions, targeting, results. Rows therefore
carry spend/impression ranges only in the rare cases the source prints them (political / EU ads).

Row shape (matches table competitor_ads):
  competitor, platform, medium, ad_id, first_seen, last_seen, active, format, headline, body, cta,
  landing_url, spend_low, spend_high, impressions_low, impressions_high, basis, source, raw
"""
import datetime
import re
import time
from urllib.parse import quote, urlparse

from pcm.util import log

META_ACTOR = "apify/facebook-ads-scraper"
GOOGLE_ACTOR = "silva95gustavo/google-ads-scraper"

COUNTRIES = {
    "india": "IN", "united states": "US", "usa": "US", "u.s.": "US", "united kingdom": "GB", "uk": "GB", "uae": "AE", "united arab emirates": "AE",
    "singapore": "SG", "australia": "AU", "canada": "CA", "germany": "DE", "france": "FR", "indonesia": "ID", "malaysia": "MY", "saudi": "SA",
    "sri lanka": "LK", "bangladesh": "BD", "nepal": "NP", "south africa": "ZA", "netherlands": "NL", "spain": "ES", "italy": "IT", "japan": "JP",
}
INDIAN = ("bengaluru", "bangalore", "mumbai", "delhi", "chennai", "hyderabad", "pune", "kolkata", "kochi", "ahmedabad", "kerala", "karnataka", "tamil nadu", "maharashtra", "gujarat", "telangana")


def country_code(geography):
    g = (geography or "").lower()
    for k, v in COUNTRIES.items():
        if re.search(r"\b%s\b" % re.escape(k), g):
            return v
    if any(c in g for c in INDIAN):
        return "IN"
    return None


def _g(d, *keys):
    """First present key among snake/camel variants."""
    if not isinstance(d, dict):
        return None
    for k in keys:
        for kk in (k, re.sub(r"_([a-z])", lambda m: m.group(1).upper(), k), k.replace("ID", "Id")):
            if kk in d and d[kk] not in (None, "", [], {}):
                return d[kk]
    return None


def _date(v):
    """unix seconds / ms / ISO / '12 Sep 2026' → 'YYYY-MM-DD' or None."""
    if v in (None, "", 0):
        return None
    try:
        if isinstance(v, (int, float)) or (isinstance(v, str) and v.isdigit()):
            n = float(v)
            if n > 1e11:
                n /= 1000.0
            return datetime.datetime.utcfromtimestamp(n).date().isoformat()
        s = str(v).strip()
        m = re.match(r"(\d{4})-(\d{2})-(\d{2})", s)
        if m:
            return "%s-%s-%s" % m.groups()
        for fmt in ("%d %b %Y", "%b %d, %Y", "%d %B %Y", "%B %d, %Y", "%d/%m/%Y", "%m/%d/%Y"):
            try:
                return datetime.datetime.strptime(s, fmt).date().isoformat()
            except ValueError:
                continue
    except Exception:
        return None
    return None


def _num(v):
    try:
        if v in (None, ""):
            return None
        return float(str(v).replace(",", ""))
    except Exception:
        return None


def _range(v):
    """{'lower_bound':..,'upper_bound':..} | {'lowerBound':..} | '1K-5K' → (low, high)"""
    if isinstance(v, dict):
        lo = _num(_g(v, "lower_bound", "lowerBound", "min", "low"))
        hi = _num(_g(v, "upper_bound", "upperBound", "max", "high"))
        return lo, (hi if hi is not None else lo)
    if isinstance(v, str):
        m = re.findall(r"(\d[\d,.]*)\s*([KkMm]?)", v)
        vals = []
        for n, u in m[:2]:
            x = _num(n)
            if x is not None:
                vals.append(x * (1e3 if u.lower() == "k" else 1e6 if u.lower() == "m" else 1))
        if len(vals) == 2:
            return vals[0], vals[1]
    return None, None


def _txt(v, n=600):
    if isinstance(v, dict):
        v = v.get("text") or v.get("markup") or ""
    s = re.sub(r"\s+", " ", str(v or "")).strip()
    return "" if re.fullmatch(r"\{\{[\w.]+\}\}", s) else s[:n]


def meta_medium(platforms):
    p = [str(x).lower() for x in (platforms or [])]
    fb, ig = "facebook" in p, "instagram" in p
    if fb and ig:
        return "Facebook + Instagram"
    if ig:
        return "Instagram"
    if fb:
        return "Facebook"
    if "messenger" in p:
        return "Messenger"
    if "audience_network" in p:
        return "Audience Network"
    if "threads" in p:
        return "Threads"
    return "Meta (placement not published)"


def normalise_meta(item, competitor, source):
    snap = _g(item, "snapshot") or {}
    cards = snap.get("cards") or []
    card = cards[0] if cards and isinstance(cards[0], dict) else {}
    fmt = str(_g(snap, "display_format") or "").lower()
    if not fmt:
        fmt = "video" if (snap.get("videos") or card.get("video_hd_url") or card.get("videoHdUrl")) else "carousel" if len(cards) > 1 else "image" if (snap.get("images") or card) else ""
    fmt = {"dco": "dynamic creative", "dpa": "catalogue", "multi_images": "carousel", "multi_videos": "carousel"}.get(fmt, fmt)
    first = _date(_g(item, "start_date_formatted", "start_date"))
    last = _date(_g(item, "end_date_formatted", "end_date"))
    active = _g(item, "is_active")
    if active is None and "isActive" in item:
        active = item["isActive"]
    sp_lo, sp_hi = _range(_g(item, "spend"))
    im = _g(item, "impressions_with_index") or {}
    im_lo, im_hi = _range(im.get("impressions_text") or im.get("impressionsText") if isinstance(im, dict) else None)
    ad_id = str(_g(item, "ad_archive_id", "adArchiveID", "ad_id", "id") or "")
    return {
        "competitor": competitor, "platform": "meta", "medium": meta_medium(_g(item, "publisher_platform")), "ad_id": ad_id,
        "first_seen": first, "last_seen": None if active else last, "active": bool(active) if active is not None else None, "format": fmt,
        # dynamic / carousel ads carry "{{product.name}}" placeholders at the top level — the real copy is on the cards
        "headline": _txt(_g(snap, "title"), 200) or _txt(card.get("title"), 200), "body": _txt(_g(snap, "body")) or _txt(card.get("body")),
        "cta": _txt(_g(snap, "cta_text"), 60) or _txt(_g(card, "cta_text"), 60), "landing_url": str(_g(snap, "link_url") or _g(card, "link_url") or "")[:500],
        "spend_low": sp_lo, "spend_high": sp_hi, "impressions_low": im_lo, "impressions_high": im_hi, "basis": "observed", "source": source,
        "raw": {"page_name": _g(item, "page_name") or _g(snap, "page_name"), "versions": _g(item, "collation_count"), "currency": _g(item, "currency"),
                "library_url": ("https://www.facebook.com/ads/library/?id=%s" % ad_id) if ad_id else None, "cards": len(cards) or None},
    }


SURFACES = {"SEARCH": "Search", "YOUTUBE": "YouTube", "SHOPPING": "Shopping", "MAPS": "Maps", "PLAY": "Google Play", "DISPLAY": "Display", "GMAIL": "Gmail / Discover"}
FORMAT_MEDIUM = {"text": "Search", "video": "YouTube", "image": "Display"}


def normalise_google(item, competitor, source):
    fmt = str(_g(item, "format", "ad_format") or "").lower()
    var = (_g(item, "variations") or [{}])[0] if isinstance(_g(item, "variations"), list) else {}
    regions = _g(item, "region_stats") or []
    surf, im_lo, im_hi = [], None, None
    for r in regions if isinstance(regions, list) else []:
        lo, hi = _range(_g(r, "impressions"))
        if lo is not None:
            im_lo, im_hi = (im_lo or 0) + lo, (im_hi or 0) + (hi or lo)
        for s in _g(r, "surface_serving_stats") or []:
            code = str(_g(s, "surface_code", "surface") or "").upper()
            if code and SURFACES.get(code, code.title()) not in surf:
                surf.append(SURFACES.get(code, code.title()))
    medium = " + ".join(surf[:3]) if surf else FORMAT_MEDIUM.get(fmt, "Google (surface not published)")
    last = _date(_g(item, "last_shown", "last_shown_date"))
    today = datetime.date.today()
    active = None
    if last:
        active = (today - datetime.date.fromisoformat(last)).days <= 3  # the centre's "last shown" lags a day or two
    ad_id = str(_g(item, "creative_id", "ad_id", "id") or "")
    return {
        "competitor": competitor, "platform": "google", "medium": medium, "ad_id": ad_id,
        "first_seen": _date(_g(item, "first_shown", "first_shown_date")), "last_seen": None if active else last, "active": active, "format": fmt,
        "headline": _txt(_g(var, "headline", "title"), 200), "body": _txt(_g(var, "description", "body", "text")),
        "cta": _txt(_g(var, "cta", "call_to_action"), 60), "landing_url": str(_g(var, "click_url", "url", "destination_url") or "")[:500],
        "spend_low": None, "spend_high": None, "impressions_low": im_lo, "impressions_high": im_hi, "basis": "observed", "source": source,
        "raw": {"advertiser": _g(item, "advertiser_name"), "advertiser_id": _g(item, "advertiser_id"), "transparency_url": _g(item, "url", "ad_url"),
                "medium_basis": "published surface" if surf else "inferred from creative format", "regions": len(regions) if isinstance(regions, list) else None},
    }


def meta_library_url(name, country, since=None):
    u = ("https://www.facebook.com/ads/library/?active_status=all&ad_type=all&country=%s&is_targeted_country=false&media_type=all&q=%s&search_type=keyword_unordered"
         % (country or "ALL", quote(name)))
    if since:
        u += "&start_date[min]=%s" % since
    return u


def _name_tokens(name):
    return [t for t in re.split(r"[^a-z0-9]+", (name or "").lower()) if len(t) > 2 and t not in ("the", "and", "pvt", "ltd", "inc", "india", "motors", "energy", "electric")] or [(name or "").lower()]


def _is_advertiser(row_page_name, competitor):
    pn = (row_page_name or "").lower()
    return any(t in pn for t in _name_tokens(competitor))


def meta_via_apify(token, competitor, country, since, limit=150):
    """→ (rows, note). Keyword search returns other advertisers' ads too; only pages whose name
    carries the competitor's name are kept (the number dropped is reported)."""
    from pcm.crawl.apify import run_actor
    items = run_actor(token, META_ACTOR, {
        "startUrls": [{"url": meta_library_url(competitor, country, since)}],
        "resultsLimit": int(limit),
        "activeStatus": "",
        "onlyAdsNewerThan": since,
        "isDetailsPerAd": False,
        "includeAboutPage": False,
    }, timeout_s=240, max_items=limit)
    rows, dropped = [], 0
    for it in items:
        if it.get("error") or not (_g(it, "ad_archive_id", "adArchiveID") or _g(it, "snapshot")):
            continue
        r = normalise_meta(it, competitor, "apify:" + META_ACTOR)
        if not _is_advertiser(r["raw"].get("page_name"), competitor):
            dropped += 1
            continue
        rows.append(r)
    note = "%d ads from pages named like “%s”%s" % (len(rows), competitor, ("; %d ads from other advertisers matching the keyword were discarded" % dropped) if dropped else "")
    return rows, note


def google_via_apify(token, competitor, domain, country, since, until, limit=150):
    from pcm.crawl.apify import run_actor
    inp = {"domains": [domain], "resultsLimit": int(limit), "startDate": since, "endDate": until, "skipDetails": False, "shouldDownloadAssets": False, "shouldDownloadPreviews": False, "ocr": False}
    inp["region"] = country or "ANYWHERE"
    items = run_actor(token, GOOGLE_ACTOR, inp, timeout_s=240, max_items=limit)
    rows = [normalise_google(it, competitor, "apify:" + GOOGLE_ACTOR) for it in items if _g(it, "creative_id", "advertiser_id")]
    return rows, "%d creatives shown for %s" % (len(rows), domain)


# ── Selenium best effort (no token). Both sites are JS apps that change often and rate-limit
#    automation; anything not read is returned as a reason, never guessed. ──

CARD_SPLIT = re.compile(r"Library ID:\s*(\d{8,20})")
RUN_RE = re.compile(r"Started running on\s+([\w ,]+?\d{4})|(\d{1,2} \w{3} \d{4})\s*[-–]\s*(\d{1,2} \w{3} \d{4})|(\w{3} \d{1,2}, \d{4})\s*[-–]\s*(\w{3} \d{1,2}, \d{4})")
CTA_WORDS = ("Learn more", "Learn More", "Shop now", "Shop Now", "Book now", "Book Now", "Sign up", "Sign Up", "Get quote", "Get Quote", "Apply now", "Apply Now", "Contact us",
             "Send message", "Send WhatsApp message", "WhatsApp", "Download", "Get offer", "Get Offer", "Order now", "Subscribe", "Watch more", "Call now", "Get directions")


def parse_meta_library_text(text, competitor, source="meta_ad_library"):
    """The Ad Library results page as plain text → rows. Each card starts at its 'Library ID'."""
    rows, parts = [], CARD_SPLIT.split(text or "")
    for i in range(1, len(parts) - 1, 2):
        ad_id, chunk = parts[i], parts[i + 1][:2500]
        prev = parts[i - 1][-80:] if i >= 1 else ""
        lines = [l.strip() for l in chunk.split("\n") if l.strip()]
        first, last = None, None
        m = RUN_RE.search(chunk)
        if m:
            if m.group(1):
                first = _date(m.group(1).strip())
            else:
                first, last = _date(m.group(2) or m.group(4)), _date(m.group(3) or m.group(5))
        active = True if re.search(r"\bActive\b", prev + chunk[:60]) and not last else False if (re.search(r"\bInactive\b", prev + chunk[:60]) or last) else None
        page, body, cta, headline = "", "", "", ""
        if "Sponsored" in lines:
            k = lines.index("Sponsored")
            page = lines[k - 1] if k > 0 else ""
            rest = lines[k + 1:]
            body = rest[0] if rest else ""
            for j, l in enumerate(rest):
                if l in CTA_WORDS:
                    cta = l
                    headline = rest[j - 1] if j >= 1 and rest[j - 1] != body else (rest[j - 2] if j >= 2 else "")
                    break
        if not _is_advertiser(page, competitor):
            continue
        rows.append({"competitor": competitor, "platform": "meta", "medium": "Meta (placement not published)", "ad_id": ad_id, "first_seen": first, "last_seen": None if active else last,
                     "active": active, "format": "", "headline": _txt(headline, 200), "body": _txt(body), "cta": cta, "landing_url": "",
                     "spend_low": None, "spend_high": None, "impressions_low": None, "impressions_high": None, "basis": "observed", "source": source,
                     "raw": {"page_name": page, "method": "selenium page text", "library_url": "https://www.facebook.com/ads/library/?id=%s" % ad_id}})
    return rows


def meta_via_selenium(driver, competitor, country, since, max_scrolls=8):
    url = meta_library_url(competitor, country, since)
    try:
        driver.get(url)
        time.sleep(4)
        for label in ("Decline optional cookies", "Only allow essential cookies"):
            try:
                els = driver.find_elements("xpath", "//*[self::button or @role='button'][contains(., '%s')]" % label)
                if els:
                    els[0].click()
                    time.sleep(1.5)
                    break
            except Exception:
                pass
        last_len = 0
        for _ in range(max_scrolls):
            driver.execute_script("window.scrollTo(0, document.body.scrollHeight)")
            time.sleep(1.6)
            n = len(driver.find_element("tag name", "body").text)
            if n == last_len:
                break
            last_len = n
        text = driver.find_element("tag name", "body").text
    except Exception as e:
        return [], "the Ad Library page did not load in the browser (%s)" % type(e).__name__
    low = text.lower()
    if "log in" in low[:400] and "library id" not in low:
        return [], "the Ad Library asked for a login instead of showing results"
    rows = parse_meta_library_text(text, competitor)
    if not rows:
        if "library id" not in low:
            return [], "the Ad Library page showed no ad cards (no ads, or the page layout blocked automated reading)"
        return [], "ad cards were shown but none came from a page named like “%s”" % competitor
    return rows, None


GOOGLE_CREATIVE_RE = re.compile(r"/advertiser/(AR\d+)/creative/(CR\d+)")


def google_via_selenium(driver, competitor, domain, country, max_details=10, budget_s=60):
    t0 = time.time()
    url = "https://adstransparency.google.com/?region=%s&domain=%s" % (country or "anywhere", quote(domain))
    try:
        driver.get(url)
        time.sleep(5)
        for _ in range(4):
            driver.execute_script("window.scrollTo(0, document.body.scrollHeight)")
            time.sleep(1.2)
        html = driver.page_source or ""
        text = driver.find_element("tag name", "body").text
    except Exception as e:
        return [], "the Ads Transparency Center did not load in the browser (%s)" % type(e).__name__
    ids = []
    for m in GOOGLE_CREATIVE_RE.finditer(html):
        if m.groups() not in ids:
            ids.append(m.groups())
    if not ids:
        return [], ("the Ads Transparency Center lists no ads for %s" % domain) if re.search(r"\b0 ads\b|no ads", text, re.I) else "the Ads Transparency Center results could not be read by the browser"
    rows = []
    for k, (ar, cr) in enumerate(ids[:60]):
        row = {"competitor": competitor, "platform": "google", "medium": "Google (surface not published)", "ad_id": cr, "first_seen": None, "last_seen": None, "active": None, "format": "",
               "headline": "", "body": "", "cta": "", "landing_url": "", "spend_low": None, "spend_high": None, "impressions_low": None, "impressions_high": None,
               "basis": "observed", "source": "google_ads_transparency",
               "raw": {"advertiser_id": ar, "method": "selenium", "transparency_url": "https://adstransparency.google.com/advertiser/%s/creative/%s?region=%s" % (ar, cr, country or "anywhere")}}
        if k < max_details and time.time() - t0 < budget_s:
            try:
                driver.get(row["raw"]["transparency_url"])
                time.sleep(2.5)
                t = driver.find_element("tag name", "body").text
                m = re.search(r"Last shown:?\s*([\w ,]+?\d{4})", t)
                if m:
                    row["last_seen"] = _date(m.group(1).strip())
                    row["active"] = (datetime.date.today() - datetime.date.fromisoformat(row["last_seen"])).days <= 3 if row["last_seen"] else None
                    if row["active"]:
                        row["last_seen"] = None
                m = re.search(r"First shown:?\s*([\w ,]+?\d{4})", t)
                if m:
                    row["first_seen"] = _date(m.group(1).strip())
                m = re.search(r"Format:?\s*(Text|Image|Video)", t)
                if m:
                    row["format"] = m.group(1).lower()
                    row["medium"] = FORMAT_MEDIUM.get(row["format"], row["medium"])
                    row["raw"]["medium_basis"] = "inferred from creative format"
            except Exception:
                pass
        rows.append(row)
    return rows, None


def domain_of(url):
    h = urlparse(url if "://" in url else "https://" + url).hostname or ""
    return h[4:] if h.startswith("www.") else h
