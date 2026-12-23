"""The brand's product catalogue, read from the site cache, and the products that fit each planned piece.

    products_catalog {cache_dir, brand_key="brand"}
    products_match   {cache_dir, brand_key="brand", items:[{idx, topic, keywords[]}], top=3, min_relevance=0.06}

Sources: schema.org products the pages declare (`ld_products`) and product-kind pages (title / H1 / first price / first
sentences). A price is only ever one the page states; a product without one has `price: null`.
"""
import re

from cgm.util import log

_LISTING_LAST = re.compile(r"^(?:products?|shop|store|collections?|catalog(?:ue)?|categor(?:y|ies)|all|range|product-category|services?|solutions?|models?)$", re.I)
_LISTING_PARENT = re.compile(r"^(?:collections?|categor(?:y|ies)|product-category|product-categories|c|range|shop-by|catalog(?:ue)?)$", re.I)
_PRODUCT_PARENT = re.compile(r"^(?:products?|p|pd|item|items|shop)$", re.I)
_SITE_SUFFIX = re.compile(r"\s+[|–—•·:-]\s+[^|–—•·]{2,40}$")


def _segs(url):
    from urllib.parse import urlparse
    return [s for s in (urlparse(url).path or "").split("/") if s]


def _is_listing(url):
    segs = _segs(url)
    if not segs:
        return True
    if _LISTING_LAST.match(segs[-1]):
        return True
    return len(segs) >= 2 and bool(_LISTING_PARENT.match(segs[-2])) and not any(_PRODUCT_PARENT.match(s) for s in segs[:-1] if s != segs[-2])


def _category(url):
    """The collection a product URL sits in ("/collections/green-tea/products/x" → "green tea"), or None."""
    segs = _segs(url)
    for i, s in enumerate(segs[:-1]):
        if _LISTING_PARENT.match(s):
            nxt = segs[i + 1]
            if i + 1 < len(segs) - 1 or len(segs) == i + 2:
                if not _PRODUCT_PARENT.match(nxt) and nxt.lower() not in ("all", "frontpage"):
                    return re.sub(r"[-_]+", " ", nxt).strip().lower() or None
    return None


def _clean_name(title, label):
    t = re.sub(r"\s+", " ", title or "").strip()
    for _ in range(2):  # "Name | Category | Brand"
        m = _SITE_SUFFIX.search(t)
        if m and len(t) - len(m.group(0)) >= 3:
            tail = m.group(0).lower()
            if (label and label.lower() in tail) or re.search(r"\b(?:buy|shop|online|store|official|price|india)\b", tail) or len(tail.split()) <= 4:
                t = t[:m.start()].strip()
                continue
        break
    t = re.sub(r"^(?:buy|shop)\s+", "", t, flags=re.I)
    t = re.sub(r"\s+(?:online|at best price)(?:\s+in\s+\w+)?$", "", t, flags=re.I)
    return t.strip(" -|–—")[:120]


def _describe(page, limit=240):
    from cgm.textstats import sentences
    md = re.sub(r"\s+", " ", page.get("meta_description") or "").strip()
    if len(md) >= 40:
        return md[:limit]
    out = ""
    for s in sentences((page.get("text") or "")[:900])[:6]:
        if len(s.split()) < 5:
            continue
        if len(out) + len(s) + 1 > limit:
            break
        out = (out + " " + s).strip()
        if len(out) >= 120:
            break
    return out or md[:limit]


def _price(page):
    for p in page.get("prices") or []:
        if isinstance(p, dict) and isinstance(p.get("value"), (int, float)) and p["value"] > 0:
            return float(p["value"]), p.get("currency") or None
    return None, None


def _norm_name(n):
    return re.sub(r"[^a-z0-9]+", " ", (n or "").lower()).strip()


def build_catalog(cache_dir, brand_key="brand"):
    from cgm.site import load_cache
    doc, gap = load_cache(cache_dir, brand_key)
    gaps = [gap] if gap else []
    label = doc.get("label") or ""
    found = []  # candidates, best sources first
    for page in doc["pages"]:
        url = page.get("url") or ""
        lds = [p for p in (page.get("ld_products") or []) if isinstance(p, dict) and (p.get("name") or "").strip()]
        own_page = len(lds) == 1 and not _is_listing(url)
        for p in lds:
            name = re.sub(r"\s+", " ", str(p["name"])).strip()[:120]
            purl, own = url, own_page
            if not own_page:  # several products declared on one page: use the page's link to each, when it has one
                for l in page.get("internal_links") or []:
                    if isinstance(l, dict) and _norm_name(l.get("text")) == _norm_name(name) and l.get("url"):
                        purl, own = l["url"], True
                        break
            price = p.get("price") if isinstance(p.get("price"), (int, float)) and p.get("price") > 0 else None
            cur = p.get("currency") or None
            if price is None and own_page:
                price, cur2 = _price(page)
                cur = cur or cur2
            found.append({"name": name, "url": purl, "price": price, "currency": cur if price is not None else None,
                          "description": _describe(page) if own_page else "", "category": _category(purl) or _category(url),
                          "source": "schema", "_own": own})
        if not lds and (page.get("kind") == "product") and not _is_listing(url):
            name = _clean_name((page.get("h1") or [""])[0] or page.get("title") or "", label)
            if not name or len(name) < 3:
                continue
            price, cur = _price(page)
            found.append({"name": name, "url": url, "price": price, "currency": cur, "description": _describe(page), "category": _category(url),
                          "source": "page", "_own": True})

    # de-duplicate by URL (entries that own their URL), then by name; the fuller entry wins
    def rank(p):
        return (0 if p["source"] == "schema" else 1, 0 if p["price"] is not None else 1, 0 if p["_own"] else 1, -len(p["description"]))
    by_url, rest = {}, []
    for p in found:
        if p["_own"]:
            k = p["url"].rstrip("/")
            if k not in by_url or rank(p) < rank(by_url[k]):
                by_url[k] = p
        else:
            rest.append(p)
    by_name, order = {}, []
    for p in list(by_url.values()) + rest:
        k = _norm_name(p["name"])
        if not k:
            continue
        if k not in by_name:
            by_name[k] = p
            order.append(k)
        else:
            old = by_name[k]
            best, other = (p, old) if rank(p) < rank(old) else (old, p)
            for f in ("price", "currency", "description", "category"):  # fill what the better entry lacks from the other
                if best.get(f) in (None, "") and other.get(f) not in (None, "") and (f != "currency" or best.get("price") is not None):
                    best[f] = other[f]
            by_name[k] = best
    products = []
    for k in order:
        p = by_name[k]
        products.append({"name": p["name"], "url": p["url"], "price": p["price"], "currency": p["currency"] if p["price"] is not None else None,
                         "description": p["description"], "category": p["category"], "source": p["source"]})
    sources = sorted(set(p["source"] for p in products), key=lambda s: 0 if s == "schema" else 1)
    if doc["pages"] and not products:
        kinds = sum(1 for p in doc["pages"] if p.get("kind") == "product")
        gaps.append("No product was found on the %d cached page(s): no page declares a schema.org product and %s." % (
            len(doc["pages"]), "the %d product-section page(s) are listings" % kinds if kinds else "none sits in a product section of the site"))
    unpriced = sum(1 for p in products if p["price"] is None)
    if unpriced:
        gaps.append("%d of %d product(s) show no price on the page that was read." % (unpriced, len(products)))
    return {"products": products, "count": len(products), "method": "+".join(sources) or "none", "gaps": gaps}


def products_catalog(inp):
    if not inp.get("cache_dir"):
        raise ValueError("products_catalog needs `cache_dir`.")
    out = build_catalog(inp["cache_dir"], inp.get("brand_key") or "brand")
    log("Catalogue: %d product(s) via %s" % (out["count"], out["method"]))
    return out


def products_match(inp):
    from cgm.site.common import content_terms, stem, stop_words
    if not inp.get("cache_dir"):
        raise ValueError("products_match needs `cache_dir`.")
    cat = build_catalog(inp["cache_dir"], inp.get("brand_key") or "brand")
    items = [i for i in (inp.get("items") or []) if isinstance(i, dict)]
    top = max(1, int(inp.get("top") or 3))
    floor = float(inp["min_relevance"]) if inp.get("min_relevance") is not None else 0.06
    gaps = list(cat["gaps"])
    products = cat["products"]
    matches = [{"idx": i.get("idx"), "products": []} for i in items]
    if not products or not items:
        if items and not products and not gaps:
            gaps.append("The catalogue is empty, so no product can be matched.")
        return {"matches": matches, "catalog_size": len(products), "gaps": gaps}

    def q(item):
        kws = item.get("keywords") or []
        kws = [kws] if isinstance(kws, str) else kws
        return " . ".join([str(item.get("topic") or "")] + [str(k) for k in kws if k]).strip(" .")
    # the name carries the product; it is repeated so a long description cannot drown it
    pdocs = [" . ".join([p["name"], p["name"], p["category"] or "", p["description"] or ""]) for p in products]
    queries = [q(i) for i in items]
    import warnings
    from sklearn.feature_extraction.text import TfidfVectorizer
    from sklearn.metrics.pairwise import linear_kernel
    vec = TfidfVectorizer(ngram_range=(1, 2), sublinear_tf=True, stop_words=sorted(stop_words()), token_pattern=r"(?u)\b[A-Za-zÀ-ɏ0-9][A-Za-zÀ-ɏ0-9'’-]+\b")
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            m = vec.fit_transform(pdocs + queries)
    except ValueError:
        gaps.append("Neither the products nor the items carry words to compare.")
        return {"matches": matches, "catalog_size": len(products), "gaps": gaps}
    sims = linear_kernel(m[len(pdocs):], m[:len(pdocs)])
    pstems = []
    for d in pdocs:
        pstems.append(dict((stem(t), t) for t in content_terms(d)))
    for qi, item in enumerate(items):
        if not queries[qi]:
            gaps.append("Item %s has no topic or keywords." % item.get("idx"))
            continue
        qterms = []
        for t in content_terms(queries[qi]):
            if stem(t) not in [s for s, _t in qterms]:
                qterms.append((stem(t), t))
        ranked = sorted(range(len(products)), key=lambda j: -sims[qi][j])
        for j in ranked[:top]:
            rel = float(sims[qi][j])
            if rel < floor:
                break
            p = products[j]
            matches[qi]["products"].append({"name": p["name"], "url": p["url"], "price": p["price"], "currency": p["currency"], "relevance": round(rel, 3),
                                            "shared_terms": [t for s, t in qterms if s in pstems[j]]})
    none = sum(1 for mt in matches if not mt["products"])
    if none:
        gaps.append("%d of %d item(s) have no product above the relevance floor of %s." % (none, len(items), floor))
    log("Products: %d item(s) matched against %d product(s)" % (len(items) - none, len(products)))
    return {"matches": matches, "catalog_size": len(products), "gaps": gaps}


COMMANDS = {"products_catalog": products_catalog, "products_match": products_match}
