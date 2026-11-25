"""Structured-data checks in code: validate the JSON-LD found on a page against the properties schema.org and the
engines' rich-result documentation require, decide which types a page type should carry, and write the ready
JSON-LD for a missing one — filled from the page's own crawled values, with every value the crawl could not
know marked "REPLACE: …" so nobody ships a made-up price, rating or address.
"""
import json
import re

# type → (required, recommended). "a|b" = either satisfies it.
RULES = {
    "Organization": (["name", "url"], ["logo", "sameAs", "contactPoint"]),
    "WebSite": (["name", "url"], ["potentialAction"]),
    "BreadcrumbList": (["itemListElement"], []),
    "Product": (["name", "offers|review|aggregateRating"], ["image", "description", "brand", "sku"]),
    "Offer": (["price|priceSpecification", "priceCurrency|priceSpecification"], ["availability", "url"]),
    "AggregateOffer": (["lowPrice", "priceCurrency"], ["highPrice", "offerCount"]),
    "Review": (["reviewRating", "author"], ["datePublished", "itemReviewed"]),
    "AggregateRating": (["ratingValue", "ratingCount|reviewCount"], ["bestRating"]),
    "FAQPage": (["mainEntity"], []),
    "Article": (["headline"], ["image", "datePublished", "dateModified", "author"]),
    "BlogPosting": (["headline"], ["image", "datePublished", "dateModified", "author"]),
    "NewsArticle": (["headline"], ["image", "datePublished", "dateModified", "author"]),
    "LocalBusiness": (["name", "address"], ["telephone", "openingHoursSpecification", "geo", "url"]),
    "Service": (["name"], ["provider", "areaServed", "description"]),
    "VideoObject": (["name", "thumbnailUrl", "uploadDate"], ["description", "contentUrl|embedUrl", "duration"]),
    "Event": (["name", "startDate", "location"], ["endDate", "eventStatus", "offers", "organizer"]),
}
LOCAL_SUBTYPES = {"Store", "AutoDealer", "MotorcycleDealer", "AutomotiveBusiness", "Restaurant", "Dentist", "MedicalBusiness", "ProfessionalService", "FinancialService", "RealEstateAgent", "LodgingBusiness", "HomeAndConstructionBusiness", "HealthAndBeautyBusiness", "AutoRepair", "ElectronicsStore", "FurnitureStore", "ClothingStore"}
ARTICLE_TYPES = {"Article", "BlogPosting", "NewsArticle", "TechArticle", "Report"}
ORG_TYPES = {"Organization", "Corporation", "OnlineStore", "OnlineBusiness"} | LOCAL_SUBTYPES | {"LocalBusiness"}
NESTED_CHECKED = {"Offer", "AggregateOffer", "AggregateRating", "Review"}
PLACEHOLDER = "REPLACE: "


def _nodes(data):
    """Every typed node in a JSON-LD document, nested ones included."""
    out = []
    def walk(n):
        if isinstance(n, list):
            for x in n:
                walk(x)
        elif isinstance(n, dict):
            if "@type" in n:
                out.append(n)
            for k, v in n.items():
                if isinstance(v, (dict, list)):
                    walk(v)
    walk(data)
    return out


def _has(node, spec):
    return any(node.get(k) not in (None, "", [], {}) for k in spec.split("|"))


def validate_blocks(blocks):
    """→ [{type, severity: "error"|"warning", error, detail}] for the parsed JSON-LD blocks of one page."""
    issues = []
    for b in blocks or []:
        if isinstance(b, dict) and b.get("_trimmed"):
            continue
        tops = b if isinstance(b, list) else [b]
        for top in tops:
            if not isinstance(top, dict):
                issues.append({"type": "", "severity": "error", "error": "JSON-LD block is not an object", "detail": ""})
                continue
            ctx = top.get("@context")
            if not ctx or "schema.org" not in json.dumps(ctx):
                issues.append({"type": str(top.get("@type") or ""), "severity": "error", "error": "@context is missing or is not schema.org", "detail": ""})
            if "@type" not in top and "@graph" not in top:
                issues.append({"type": "", "severity": "error", "error": "top-level node has no @type", "detail": ""})
        top_ids = set()
        for top in tops:
            if isinstance(top, dict):
                top_ids.add(id(top))
                g = top.get("@graph")
                for n in (g if isinstance(g, list) else []):
                    top_ids.add(id(n))
        for node in _nodes(b):
            # a nested Organization / Person / Brand is a reference, not the entity's own markup: only the types that are
            # always nested (Offer, rating, review) are held to their rules below the top level
            nested = id(node) not in top_ids
            types = node.get("@type")
            types = types if isinstance(types, list) else [types]
            for t in types:
                if not isinstance(t, str):
                    continue
                rule_type = "LocalBusiness" if t in LOCAL_SUBTYPES else t
                if rule_type not in RULES or (nested and rule_type not in NESTED_CHECKED):
                    continue
                req, rec = RULES[rule_type]
                miss = [r for r in req if not _has(node, r)]
                if miss:
                    issues.append({"type": t, "severity": "error", "error": "%s is missing required %s" % (t, ", ".join(m.replace("|", " or ") for m in miss)), "detail": ""})
                soft = [r for r in rec if not _has(node, r)]
                if soft:
                    issues.append({"type": t, "severity": "warning", "error": "%s has no %s (recommended for the rich result)" % (t, ", ".join(s.replace("|", " or ") for s in soft)), "detail": ""})
                if rule_type == "BreadcrumbList":
                    items = node.get("itemListElement")
                    items = items if isinstance(items, list) else [items] if items else []
                    for i, it in enumerate(items):
                        if not isinstance(it, dict) or it.get("position") in (None, "") or not (it.get("name") or (isinstance(it.get("item"), dict) and it["item"].get("name"))):
                            issues.append({"type": t, "severity": "error", "error": "BreadcrumbList item %d needs position and name" % (i + 1), "detail": ""})
                            break
                if rule_type == "FAQPage":
                    qs = node.get("mainEntity")
                    qs = qs if isinstance(qs, list) else [qs] if qs else []
                    for q in qs:
                        ans = q.get("acceptedAnswer") if isinstance(q, dict) else None
                        ans = ans[0] if isinstance(ans, list) and ans else ans
                        if not isinstance(q, dict) or not q.get("name") or not isinstance(ans, dict) or not ans.get("text"):
                            issues.append({"type": t, "severity": "error", "error": "FAQPage question needs name and acceptedAnswer.text", "detail": ""})
                            break
                if rule_type == "AggregateRating":
                    try:
                        v = float(str(node.get("ratingValue")).replace(",", "."))
                        hi = float(str(node.get("bestRating") or 5))
                        if v > hi or v < 0:
                            issues.append({"type": t, "severity": "error", "error": "ratingValue %s is outside 0–%s" % (node.get("ratingValue"), node.get("bestRating") or 5), "detail": ""})
                    except (TypeError, ValueError):
                        pass
    return issues


def expected_types(page):
    """Schema types a page should carry, from its page type and what was found on it.
    → [(type, why)]. `page` is a crawl record (page_type, depth, faq_pairs, videos, url)."""
    pt = page.get("page_type") or "other"
    exp = []
    if pt == "home":
        exp.append(("Organization", "The home page is where engines and AI assistants read who the brand is; Organization markup feeds the knowledge panel and entity matching."))
        exp.append(("WebSite", "WebSite markup names the site in results and makes the sitelinks search box eligible."))
    else:
        exp.append(("BreadcrumbList", "Breadcrumb markup replaces the raw URL in the result with the page's place in the site and tells engines the hierarchy."))
    if pt == "product":
        exp.append(("Product", "Product markup with an Offer makes price and availability eligible to show in the result and in merchant listings."))
    if pt == "article":
        exp.append(("Article", "Article markup carries the headline, dates and author that engines use for freshness and E-E-A-T signals."))
    if pt == "faq" or len(page.get("faq_pairs") or []) >= 3:
        exp.append(("FAQPage", "The page already answers questions in a question-and-answer layout; FAQPage markup makes those answers machine-readable for AI answers and assistants."))
    if pt == "location":
        exp.append(("LocalBusiness", "A location page needs LocalBusiness markup (name, address, phone, hours) so it matches the Business Profile and the local pack."))
    if pt == "service":
        exp.append(("Service", "Service markup states what is offered, by whom and where."))
    if (page.get("videos") or 0) > 0:
        exp.append(("VideoObject", "The page embeds a video; VideoObject markup makes it eligible for video results and key moments."))
    if re.search(r"/(events?|webinars?|launch(es)?|expo|workshops?)(/|$)", page.get("url") or "", re.I):
        exp.append(("Event", "An event page needs Event markup (name, start date, place) to show in event results."))
    return exp


def has_type(found, wanted):
    f = set(found or [])
    if wanted == "LocalBusiness":
        return bool(f & (LOCAL_SUBTYPES | {"LocalBusiness"}))
    if wanted == "Article":
        return bool(f & ARTICLE_TYPES)
    if wanted == "Organization":
        return bool(f & ORG_TYPES)
    return wanted in f


def _crumbs(url, title):
    from urllib.parse import urlparse
    p = urlparse(url)
    root = "%s://%s" % (p.scheme, p.netloc)
    segs = [s for s in p.path.split("/") if s]
    items = [{"@type": "ListItem", "position": 1, "name": "Home", "item": root + "/"}]
    acc = ""
    for i, s in enumerate(segs):
        acc += "/" + s
        last = i == len(segs) - 1
        name = (title if last and title else s.replace("-", " ").replace("_", " ").title())
        it = {"@type": "ListItem", "position": i + 2, "name": name}
        if not last:
            it["item"] = root + acc
        items.append(it)
    return items


def build_jsonld(schema_type, page, brand="", site_url=""):
    """Ready JSON-LD for `schema_type`, filled from the page's crawled values. Values the crawl cannot know are
    written as "REPLACE: what goes here" — they must be replaced with the true value or the property removed."""
    R = PLACEHOLDER
    url = page.get("url") or ""
    name = (page.get("h1") or (page.get("title") or "").split("|")[0].split(" – ")[0]).strip()
    desc = (page.get("meta_description") or (page.get("text_excerpt") or "")[:200]).strip()
    img = ((page.get("og") or {}).get("image") or next((s["src"] for s in page.get("image_samples") or [] if s.get("src")), "")) or R + "absolute URL of the main image"
    site = site_url.rstrip("/") or re.match(r"https?://[^/]+", url or "https://example.com").group(0)
    brand = brand or R + "brand name"
    if schema_type == "Organization":
        d = {"@context": "https://schema.org", "@type": "Organization", "@id": site + "/#organization", "name": brand, "url": site + "/",
             "logo": R + "absolute URL of the logo (square, at least 112×112 px)", "sameAs": [R + "official profile URLs — LinkedIn, Instagram, YouTube, X, Wikipedia if it exists"],
             "contactPoint": {"@type": "ContactPoint", "telephone": R + "customer-care number in +91… format", "contactType": "customer service", "areaServed": R + "country code, e.g. IN"}}
    elif schema_type == "WebSite":
        d = {"@context": "https://schema.org", "@type": "WebSite", "@id": site + "/#website", "name": brand, "url": site + "/", "publisher": {"@id": site + "/#organization"},
             "potentialAction": {"@type": "SearchAction", "target": {"@type": "EntryPoint", "urlTemplate": R + "site search URL with {search_term_string}, e.g. " + site + "/search?q={search_term_string} — remove potentialAction if the site has no search"}, "query-input": "required name=search_term_string"}}
    elif schema_type == "BreadcrumbList":
        d = {"@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": _crumbs(url, name)}
    elif schema_type == "Product":
        d = {"@context": "https://schema.org", "@type": "Product", "name": name or R + "product name", "description": desc or R + "one or two sentences describing the product", "image": [img],
             "brand": {"@type": "Brand", "name": brand}, "sku": R + "model / variant code",
             "offers": {"@type": "Offer", "url": url, "priceCurrency": R + "ISO currency, e.g. INR", "price": R + "the price shown on this page, digits only", "availability": "https://schema.org/InStock", "itemCondition": "https://schema.org/NewCondition"},
             "aggregateRating": {"@type": "AggregateRating", "ratingValue": R + "average rating shown on this page — delete aggregateRating if the page shows no customer ratings", "reviewCount": R + "number of reviews shown on this page"}}
    elif schema_type == "Article":
        d = {"@context": "https://schema.org", "@type": "Article", "headline": (name or R + "headline")[:110], "description": desc or R + "summary", "image": [img],
             "datePublished": page.get("date_published") or R + "first published date, ISO 8601 (2026-01-15)", "dateModified": page.get("date_modified") or R + "last substantive update, ISO 8601",
             "author": {"@type": "Person", "name": R + "the named author", "url": R + "author profile page URL"},
             "publisher": {"@type": "Organization", "name": brand, "logo": {"@type": "ImageObject", "url": R + "logo URL"}}, "mainEntityOfPage": url}
    elif schema_type == "FAQPage":
        pairs = page.get("faq_pairs") or []
        ents = [{"@type": "Question", "name": p["q"], "acceptedAnswer": {"@type": "Answer", "text": p["a"]}} for p in pairs[:10]]
        if not ents:
            ents = [{"@type": "Question", "name": R + "the question exactly as written on the page", "acceptedAnswer": {"@type": "Answer", "text": R + "the answer exactly as written on the page"}}]
        d = {"@context": "https://schema.org", "@type": "FAQPage", "mainEntity": ents}
    elif schema_type == "LocalBusiness":
        d = {"@context": "https://schema.org", "@type": "LocalBusiness", "@id": url + "#location", "name": name or brand, "url": url, "image": img, "parentOrganization": {"@id": site + "/#organization"},
             "telephone": R + "this location's phone number, +91… format",
             "address": {"@type": "PostalAddress", "streetAddress": R + "street address", "addressLocality": R + "city", "addressRegion": R + "state", "postalCode": R + "PIN code", "addressCountry": R + "country code, e.g. IN"},
             "geo": {"@type": "GeoCoordinates", "latitude": R + "latitude", "longitude": R + "longitude"},
             "openingHoursSpecification": [{"@type": "OpeningHoursSpecification", "dayOfWeek": ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"], "opens": R + "opening time, 24h (10:00)", "closes": R + "closing time, 24h (19:00)"}]}
    elif schema_type == "Service":
        d = {"@context": "https://schema.org", "@type": "Service", "name": name or R + "service name", "description": desc or R + "what the service is", "url": url,
             "provider": {"@id": site + "/#organization"}, "areaServed": R + "cities / country served", "serviceType": R + "plain-language category of the service"}
    elif schema_type == "VideoObject":
        d = {"@context": "https://schema.org", "@type": "VideoObject", "name": name or R + "video title", "description": desc or R + "what the video shows",
             "thumbnailUrl": [R + "absolute URL of the video thumbnail"], "uploadDate": R + "upload date, ISO 8601 with timezone", "duration": R + "ISO 8601 duration, e.g. PT2M30S",
             "embedUrl": R + "the embed URL of the player on this page"}
    elif schema_type == "Event":
        d = {"@context": "https://schema.org", "@type": "Event", "name": name or R + "event name", "description": desc or R + "what the event is", "startDate": R + "start, ISO 8601 with timezone",
             "endDate": R + "end, ISO 8601 with timezone", "eventStatus": "https://schema.org/EventScheduled", "eventAttendanceMode": "https://schema.org/OfflineEventAttendanceMode",
             "location": {"@type": "Place", "name": R + "venue name", "address": {"@type": "PostalAddress", "streetAddress": R + "street", "addressLocality": R + "city", "addressCountry": R + "country code"}},
             "organizer": {"@id": site + "/#organization"}}
    elif schema_type in ("Offer", "Review"):
        return build_jsonld("Product", page, brand, site_url)
    else:
        raise ValueError("no JSON-LD builder for %s" % schema_type)
    body = json.dumps(d, indent=2, ensure_ascii=False)
    return '<script type="application/ld+json">\n%s\n</script>' % body


def placeholders(jsonld):
    return len(re.findall(re.escape(PLACEHOLDER), jsonld))
