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


def focus_terms(competitor, page_name):
    """A competitor can be a MODEL, not an advertiser ("TVS Ronin", "Honda 350"): its ads run from the maker's page
    beside every other model. The words of the competitor's name that the advertiser's own name does not carry are the
    model words — an ad from that advertiser is only this competitor's if it mentions them.
    "Royal Enfield" on the page "Royal Enfield" → nothing to check; "TVS Ronin" on "TVS Motor Company" → ["ronin"]."""
    pn = re.sub(r"[^a-z0-9]+", " ", (page_name or "").lower())
    toks = _name_tokens(competitor)
    missing = [t for t in toks if t not in pn.replace(" ", "") and t not in pn.split()]
    # None of the name is in the advertiser's name: the page is simply called something else — not a model of it.
    return missing if len(missing) < len(toks) else []


def mentions(row, terms):
    """Does the ad's own copy, call to action or landing address carry every model word?"""
    if not terms:
        return True
    text = re.sub(r"[^a-z0-9]+", "", " ".join(str(row.get(k) or "") for k in ("headline", "body", "cta", "landing_url")).lower())
    return all(t in text for t in terms)


def facebook_pages(site_pages, competitor, extra=None, limit=3):
    """The competitor's own Facebook Page URL(s): given in the brief, or linked from its website (most-linked first).
    A Page URL lets the Ad Library be read for that advertiser itself instead of by keyword."""
    seen, out = {}, []
    for u in (extra or []):
        if u:
            out.append(str(u).strip().rstrip("/"))
    for p in site_pages or []:
        u = ((p.get("social") or {}).get("facebook") or "").split("?")[0].rstrip("/")
        m = re.match(r"https?://(?:www\.|m\.)?facebook\.com/(.+)$", u, re.I)
        if not m:
            continue
        path = m.group(1)
        if re.match(r"(sharer|share|dialog|plugins|tr|groups|events|hashtag|watch|login|help|policies|business|ads)(/|$|\.)", path, re.I):
            continue
        key = path.lower()
        seen[key] = (seen.get(key, (0, u))[0] + 1, "https://www.facebook.com/" + path)
    for _, u in sorted(seen.values(), key=lambda x: -x[0]):
        if u.lower() not in [o.lower() for o in out]:
            out.append(u)
    return out[:limit]


def _run_s(limit):
    return int(min(1500, 240 + 0.9 * int(limit)))


def meta_page_total(token, page_url):
    """Meta's own count of ads for a Page (one cheap call). None when it cannot be read."""
    from pcm.crawl.apify import run_actor
    try:
        items = run_actor(token, META_ACTOR, {"startUrls": [{"url": page_url}], "onlyTotal": True}, timeout_s=180, max_items=5)
    except Exception:
        return None
    for it in items:
        for k, v in it.items():
            if re.search(r"total|count", k, re.I) and isinstance(v, (int, float)) and not isinstance(v, bool):
                return int(v)
    return None


def meta_via_apify(token, competitor, country, since, limit=500, pages=None, until=None):
    """→ (rows, note, stats).

    1. The competitor's own Page(s), read as that advertiser: every ad active in the window, up to `limit` a page.
    2. A keyword search for the name, for ads run by OTHER pages that carry it (dealers, regional and product pages);
       only pages whose name carries the competitor's name are kept.
    Each row says which of the two it came from (raw.page_role). An ad seen by both is kept once."""
    from pcm.crawl.apify import run_actor
    rows, seen, parts = [], set(), []
    stats = {"pages": [], "own_page_ads": 0, "other_page_ads": 0, "keyword_discarded": 0, "library_total": None, "capped": False}
    # A period that ended in the past: only ads that were active on or before its last day.
    older = {"onlyAdsOlderThan": until} if until and until < datetime.date.today().isoformat() else {}

    def take(items, role, need_name):
        kept = dropped = 0
        for it in items:
            if it.get("error") or not (_g(it, "ad_archive_id", "adArchiveID") or _g(it, "snapshot")):
                continue
            r = normalise_meta(it, competitor, "apify:" + META_ACTOR)
            if need_name and not _is_advertiser(r["raw"].get("page_name"), competitor):
                dropped += 1
                continue
            terms = focus_terms(competitor, r["raw"].get("page_name"))
            if terms:
                stats["model_terms"] = sorted(set(stats.get("model_terms", []) + terms))
                if not mentions(r, terms):
                    stats["maker_other_ads"] = stats.get("maker_other_ads", 0) + 1
                    continue
            if r["ad_id"] and r["ad_id"] in seen:
                continue
            seen.add(r["ad_id"])
            r["raw"]["page_role"] = role
            rows.append(r)
            kept += 1
        return kept, dropped

    for page in (pages or [])[:3]:
        total = meta_page_total(token, page)
        try:
            items = run_actor(token, META_ACTOR, {"startUrls": [{"url": page}], "resultsLimit": int(limit), "activeStatus": "", "onlyAdsNewerThan": since,
                                                  "isDetailsPerAd": False, "includeAboutPage": False, **older}, timeout_s=_run_s(limit), max_items=limit)
        except Exception as e:  # one Page not read must not throw away the others
            parts.append("its own Page %s was not read (%s)" % (page.replace("https://www.", ""), e))
            continue
        kept, _ = take(items, "own page", False)
        stats["pages"].append({"page": page, "ads": kept, "read": len(items), "library_total": total})
        stats["own_page_ads"] += kept
        if total is not None:
            stats["library_total"] = (stats["library_total"] or 0) + total
        if len(items) >= int(limit):
            stats["capped"] = True
        parts.append("%d ads read from its own Page %s%s" % (kept, page.replace("https://www.", ""), (" (the library counts %d ads on it now)" % total) if total is not None else ""))

    kw = max(100, int(limit) // 2) if pages else int(limit)
    try:
        items = run_actor(token, META_ACTOR, {"startUrls": [{"url": meta_library_url(competitor, country, None)}], "resultsLimit": kw, "activeStatus": "", "onlyAdsNewerThan": since,
                                              "isDetailsPerAd": False, "includeAboutPage": False, **older}, timeout_s=_run_s(kw), max_items=kw)
        kept, dropped = take(items, "other page carrying the name", True)
        stats["other_page_ads"], stats["keyword_discarded"] = kept, dropped
        parts.append("%d more from other pages named like “%s” (keyword search%s)" % (kept, competitor, ("; %d ads from unrelated advertisers discarded" % dropped) if dropped else ""))
    except Exception as e:
        if not rows:
            raise
        parts.append("the keyword search for other pages failed (%s)" % e)
    if stats.get("model_terms"):
        parts.append("“%s” is a model of a larger advertiser: only ads whose copy or landing page mentions %s are counted — %d other ads by the same advertiser were read and left out (an ad that shows the model without naming it is missed)"
                     % (competitor, " + ".join("“%s”" % t for t in stats["model_terms"]), stats.get("maker_other_ads", 0)))
    if not pages:
        parts.append("its own Facebook Page was not identified (no Page link on its website) — add the Page URL to the competitor in the brief for a complete read")
    if stats["capped"]:
        parts.append("the read stopped at the limit of %d ads a page — the true number is higher" % int(limit))
    return rows, "; ".join(parts), stats


def google_via_apify(token, competitor, domain, country, since, until, limit=500):
    """→ (rows, note). Two searches, merged: ads that send people to the competitor's domain, and ads by advertiser
    accounts named like the competitor (which catches app, YouTube and other-domain campaigns)."""
    from pcm.crawl.apify import run_actor
    base = {"resultsLimit": int(limit), "startDate": since, "endDate": until, "skipDetails": False, "shouldDownloadAssets": False, "shouldDownloadPreviews": False, "ocr": False,
            "region": country or "ANYWHERE"}
    rows, seen, parts = [], set(), []
    model, other = set(), [0]

    def take(items, need_name):
        kept = 0
        for it in items:
            if not _g(it, "creative_id", "advertiser_id"):
                continue
            r = normalise_google(it, competitor, "apify:" + GOOGLE_ACTOR)
            if need_name and not _is_advertiser(r["raw"].get("advertiser"), competitor):
                continue
            terms = focus_terms(competitor, r["raw"].get("advertiser"))
            if terms:
                model.update(terms)
                if not mentions(r, terms):
                    other[0] += 1
                    continue
            if r["ad_id"] and r["ad_id"] in seen:
                continue
            seen.add(r["ad_id"])
            rows.append(r)
            kept += 1
        return kept

    if domain:
        try:
            k = take(run_actor(token, GOOGLE_ACTOR, dict(base, domains=[domain]), timeout_s=_run_s(limit), max_items=limit), False)
            parts.append("%d creatives shown for %s" % (k, domain))
        except Exception as e:  # the advertiser-name search below still runs
            parts.append("the search for %s failed (%s)" % (domain, e))
    try:
        k = take(run_actor(token, GOOGLE_ACTOR, dict(base, queries=[competitor], maxAdvertisersPerQuery=3), timeout_s=_run_s(limit), max_items=limit), True)
        parts.append("%d more from advertiser accounts named like “%s”" % (k, competitor))
    except Exception as e:
        if not rows:
            raise
        parts.append("the advertiser-name search failed (%s)" % e)
    if model:
        parts.append("only creatives whose text or landing page mentions %s are counted — %d other creatives by the same advertiser were read and left out" % (" + ".join("“%s”" % t for t in sorted(model)), other[0]))
    if len(rows) + other[0] >= int(limit):
        parts.append("the read stopped at the limit of %d creatives a search — the true number is higher" % int(limit))
    return rows, "; ".join(parts)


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


def meta_via_selenium(driver, competitor, country, since, max_scrolls=40):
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
