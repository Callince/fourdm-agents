"""Parsed pages → one compact, structured fact pack (what the agent stores and the model reads)."""
from collections import OrderedDict, deque

from scm.crawl.parse import KIND_PRIORITY, TAG_PLATFORM, norm_url, clean

PACK_CHARS = 30000  # body copy sent to the model (the whole prompt stays under ~40k chars)
CORE_TAGS = ("ga4", "gtm", "meta_pixel", "google_ads")


def _short(u, n=70):
    return u if len(u) <= n else u[: n - 1] + "…"


def merge_tracking(pages):
    ids, on_pages = OrderedDict(), {}
    for p in pages:
        for name, vals in (p.get("tracking") or {}).items():
            cur = ids.setdefault(name, [])
            for v in vals:
                if v not in cur:
                    cur.append(v)
            on_pages[name] = on_pages.get(name, 0) + 1
    out = {k: ids.get(k, []) if k in ids else None for k in CORE_TAGS}
    # None = not found; [] = signature found but id not exposed; [ids] = found with ids
    other = [{"name": k, "ids": v, "pages": on_pages.get(k, 0)} for k, v in ids.items() if k not in CORE_TAGS]
    return out, other, on_pages


def link_graph(pages):
    urls = {p["url"] for p in pages}
    inl, edges = {u: 0 for u in urls}, 0
    adj = {}
    for p in pages:
        outs = OrderedDict()
        for l in p.get("internal_links") or []:
            if l["url"] in urls and l["url"] != p["url"] and l["url"] not in outs:
                outs[l["url"]] = l.get("text") or ""
        adj[p["url"]] = outs
        for u in outs:
            inl[u] += 1
            edges += 1
    return adj, inl, edges


def bfs(adj, start):
    parent, dist = {start: None}, {start: 0}
    dq = deque([start])
    while dq:
        u = dq.popleft()
        for v in adj.get(u, {}):
            if v not in dist:
                dist[v] = dist[u] + 1
                parent[v] = u
                dq.append(v)
    return parent, dist


def landing_facts(page, requested_url, site_tracking_names):
    """Literal facts + code-checked issues for the campaign landing page."""
    if not page:
        return {"url": requested_url or "", "found": False, "h1": "", "title": "", "cta": [], "form_fields": None, "forms": 0,
                "word_count": None, "issues": ["The landing page could not be read by the crawl — nothing below is known about it."] if requested_url else ["No landing page URL was given in the brief."]}
    lead = [f for f in page["forms"] if f["kind"] in ("lead", "signup")]
    fields = max((f["field_count"] for f in lead), default=0)
    ctas = [c["text"] for c in page["ctas"]]
    issues = []
    if not page["h1"]:
        issues.append("No H1 heading on the landing page.")
    elif len(page["h1"]) > 1:
        issues.append("%d H1 headings — the page's single promise is unclear." % len(page["h1"]))
    if not ctas:
        issues.append("No call-to-action button or link was found in the page HTML.")
    if not lead and not page["whatsapp"] and not page["phones"]:
        if ctas:
            issues.append("No form, click-to-call or WhatsApp link on the page itself — converting needs a second step through “%s”." % ctas[0])
        else:
            issues.append("No lead form, click-to-call or WhatsApp link on the page — a paid click has nowhere to convert here.")
    if fields > 6:
        issues.append("Lead form asks for %d fields — every field beyond 4–5 typically costs completion rate." % fields)
    if not page["meta_description"]:
        issues.append("No meta description.")
    if len(page["title"]) > 65:
        issues.append("Title is %d characters (truncates in search results above ~60)." % len(page["title"]))
    if page["word_count"] < 120:
        issues.append("Only %d words of copy in the HTML%s." % (page["word_count"], " (page looks client-rendered)" if page.get("spa_shell") and not page.get("rendered") else ""))
    if not page["viewport"]:
        issues.append("No mobile viewport meta tag.")
    own = set((page.get("tracking") or {}).keys())
    missing = [t for t in ("ga4", "gtm", "meta_pixel", "google_ads") if t in site_tracking_names and t not in own]
    if not own:
        issues.append("No analytics or ad tag is present in the landing page HTML — conversions here cannot be attributed unless tags are injected another way.")
    elif missing and "gtm" not in own:
        issues.append("Tags present elsewhere on the site but not on the landing page: %s." % ", ".join(missing))
    if not page["prices"]:
        issues.append("No price is shown on the landing page.")
    if page["html_bytes"] > 900000:
        issues.append("HTML alone is %.1f MB — heavy for mobile data." % (page["html_bytes"] / 1e6))
    return {"url": page["url"], "found": True, "title": page["title"], "h1": page["h1"][0] if page["h1"] else "", "cta": ctas[:8],
            "form_fields": fields if lead else 0, "forms": len(lead), "form_field_names": lead[0]["fields"][:12] if lead else [],
            "word_count": page["word_count"], "tracking_on_page": sorted(own), "has_whatsapp": bool(page["whatsapp"]), "has_phone": bool(page["phones"]),
            "prices": [p["text"] for p in page["prices"][:4]], "issues": issues}


def build_pack(pages, brand_url, landing_url=None):
    pages = [p for p in pages if p.get("status") == 200]
    by_url = {p["url"]: p for p in pages}
    bn, ln = norm_url(brand_url or ""), norm_url(landing_url or "")
    home = by_url.get(bn) or next((p for p in pages if p.get("requested_url") and norm_url(p["requested_url"]) == bn), None) or next((p for p in pages if p["kind"] == "home"), None) or (pages[0] if pages else None)
    landing = (by_url.get(ln) or next((p for p in pages if p.get("requested_url") and norm_url(p["requested_url"]) == ln), None)) if ln else None

    core, other, on_pages = merge_tracking(pages)
    names = set(k for k, v in core.items() if v is not None) | set(o["name"] for o in other)
    ad_platforms = sorted(set(TAG_PLATFORM[n] for n in names if n in TAG_PLATFORM))
    tracking_notes = []
    if core.get("gtm") is not None:
        tracking_notes.append("Google Tag Manager is present: tags fired from inside the container are not visible to a crawl, so a tag listed as not found may still be running.")
    if not names and pages:
        tracking_notes.append("No analytics or advertising tag signature was found in any crawled page's HTML.")

    social, phones, emails, whatsapp = OrderedDict(), [], [], []
    for p in pages:
        for k, v in (p.get("social") or {}).items():
            social.setdefault(k, v)
        for src, dst in ((p.get("phones"), phones), (p.get("emails"), emails), (p.get("whatsapp"), whatsapp)):
            for v in src or []:
                if v not in dst and len(dst) < 6:
                    dst.append(v)

    key_pages = OrderedDict((k, []) for k in ("product", "pricing", "lead", "store_locator", "contact", "checkout", "blog"))
    for p in pages:
        if p["kind"] in key_pages and len(key_pages[p["kind"]]) < 10:
            key_pages[p["kind"]].append({"url": p["url"], "title": p["title"] or (p["h1"][0] if p["h1"] else "")})

    adj, inl, edges = link_graph(pages)
    parent, dist = bfs(adj, home["url"]) if home else ({}, {})

    def trail(u):
        steps, cur = [], u
        while cur is not None and len(steps) < 6:
            pg = by_url[cur]
            par = parent.get(cur)
            label = (adj.get(par, {}).get(cur) if par else "") or (pg["h1"][0] if pg["h1"] else pg["title"]) or cur
            steps.append("Home" if par is None and pg is home else clean(label)[:48])
            cur = par
        return list(reversed(steps))

    paths = []
    for p in pages:
        lead = [f for f in p["forms"] if f["kind"] in ("lead", "signup")]
        ends = []
        if lead:
            f = max(lead, key=lambda x: x["field_count"])
            ends.append(("form", "form: %d fields%s" % (f["field_count"], (", submit “%s”" % f["submit"]) if f["submit"] else ""), f["field_count"]))
        elif p["kind"] == "lead":
            ends.append(("page", "lead page — no HTML form found, it may be script-rendered", None))
        if p["kind"] == "checkout":
            ends.append(("checkout", "cart / checkout", None))
        if p["kind"] == "store_locator":
            ends.append(("store_locator", "dealer / store locator", None))
        for typ, desc, fields in ends:
            reach = p["url"] in dist
            st = trail(p["url"]) if reach else [clean(p["h1"][0] if p["h1"] else p["title"])[:48] or p["url"]]
            paths.append({"type": typ, "url": p["url"], "clicks_from_home": dist.get(p["url"]), "steps": st, "fields": fields,
                          "path": " → ".join(st) + " (%s)" % desc + ("" if reach else " — not linked from the pages crawled")})
    if whatsapp:
        n = sum(1 for p in pages if p.get("whatsapp"))
        paths.append({"type": "whatsapp", "url": whatsapp[0], "clicks_from_home": 0 if home and home.get("whatsapp") else None, "steps": ["WhatsApp chat"], "fields": None,
                      "path": "Click-to-WhatsApp link on %d of %d pages" % (n, len(pages))})
    if phones:
        n = sum(1 for p in pages if p.get("phones"))
        paths.append({"type": "call", "url": "tel:" + phones[0], "clicks_from_home": 0 if home and home.get("phones") else None, "steps": ["Phone call"], "fields": None,
                      "path": "Click-to-call (%s) on %d of %d pages" % (phones[0], n, len(pages))})
    order = {"form": 0, "page": 1, "checkout": 1, "whatsapp": 2, "call": 3, "store_locator": 4}
    paths.sort(key=lambda x: (order.get(x["type"], 9), x["clicks_from_home"] if x["clicks_from_home"] is not None else 99))
    paths = paths[:12]

    products, seen = [], set()
    for p in pages:
        for lp in p.get("ld_products") or []:
            k = lp["name"].lower()
            if k not in seen:
                seen.add(k)
                products.append({"name": lp["name"], "price": lp.get("price"), "currency": lp.get("currency"), "url": p["url"], "source": "schema.org markup"})
    for p in pages:
        if p["kind"] == "product" and len(products) < 16:
            name = clean(p["h1"][0] if p["h1"] else p["title"].split("|")[0].split(" - ")[0])[:90]
            if name and name.lower() not in seen:
                seen.add(name.lower())
                pr = p["prices"][0] if p["prices"] else None
                products.append({"name": name, "price": pr["value"] if pr else None, "currency": pr["currency"] if pr else None, "price_text": pr["text"] if pr else None,
                                 "url": p["url"], "source": "product page heading"})
    prices = []
    for p in pages:
        for pr in p["prices"]:
            if len(prices) < 24 and not any(x["currency"] == pr["currency"] and x["value"] == pr["value"] for x in prices):
                prices.append(dict(pr, url=p["url"]))
    band = {}
    priced = [{"currency": x.get("currency") or "", "value": x["price"]} for x in products if x.get("price")]
    kind_of = {p["url"]: p["kind"] for p in pages}
    shelf = [x for x in prices if kind_of.get(x.get("url")) in ("pricing", "product", "checkout")]
    band_basis = "product prices" if priced else "prices printed on pricing / product pages" if shelf else None
    for pr in (priced or shelf):
        b = band.setdefault(pr["currency"], {"currency": pr["currency"], "min": pr["value"], "max": pr["value"], "n": 0})
        b["min"], b["max"], b["n"] = min(b["min"], pr["value"]), max(b["max"], pr["value"]), b["n"] + 1

    schema_types = sorted({t for p in pages for t in p.get("schema_types") or []})
    forms = [dict(f, url=p["url"]) for p in pages for f in p["forms"]]
    lead_forms = [f for f in forms if f["kind"] in ("lead", "signup")]
    cta_count = {}
    for p in pages:
        for c in p["ctas"]:
            k = c["text"].strip()
            cta_count[k] = cta_count.get(k, 0) + 1
    top_ctas = [{"text": k, "pages": v} for k, v in sorted(cta_count.items(), key=lambda kv: (-kv[1], kv[0]))[:14]]

    # copy for the model: most decision-relevant pages first, each trimmed
    ranked = sorted(pages, key=lambda p: (0 if p is home else 0 if p is landing else 1 + KIND_PRIORITY.get(p["kind"], 3), p.get("depth", 0), -p["word_count"]))
    budget, parts = PACK_CHARS, []
    for i, p in enumerate(ranked):
        if budget < 400:
            break
        cap = 3200 if i < 2 else 1800 if i < 8 else 900
        block = "## [%s] %s — %s\n" % (p["kind"], p["title"] or "(no title)", p["url"])
        if p["meta_description"]:
            block += "Meta: %s\n" % p["meta_description"]
        if p["h1"]:
            block += "H1: %s\n" % " | ".join(p["h1"][:3])
        if p["h2"]:
            block += "H2: %s\n" % " | ".join(p["h2"][:8])
        if p["ctas"]:
            block += "CTAs: %s\n" % ", ".join(c["text"] for c in p["ctas"][:8])
        block += (p["text"] or "")[: min(cap, budget)] + "\n"
        parts.append(block)
        budget -= len(block)
    text_pack = "\n".join(parts)

    compact = [{
        "url": p["url"], "kind": p["kind"], "depth": p.get("depth", 0), "title": p["title"], "meta_description": p["meta_description"],
        "h1": p["h1"][:3], "h2": p["h2"][:8], "h3": p["h3"][:6], "word_count": p["word_count"], "ctas": [c["text"] for c in p["ctas"][:8]],
        "forms": [{"kind": f["kind"], "field_count": f["field_count"], "fields": f["fields"][:10], "submit": f["submit"]} for f in p["forms"]],
        "prices": [x["text"] for x in p["prices"][:4]], "schema_types": p["schema_types"][:8], "tracking": sorted((p.get("tracking") or {}).keys()),
        "inlinks": inl.get(p["url"], 0), "outlinks": len(adj.get(p["url"], {})), "rendered": bool(p.get("rendered")),
    } for p in ranked]

    cms_count = {}
    for p in pages:
        for c in p.get("cms") or []:
            cms_count[c] = cms_count.get(c, 0) + 1
    cms = [{"name": k, "pages": v} for k, v in sorted(cms_count.items(), key=lambda kv: -kv[1])]

    return {
        "pages_crawled": len(pages),
        "home": {"url": home["url"], "title": home["title"], "meta_description": home["meta_description"], "h1": home["h1"][:2], "og_site_name": home.get("og_site_name", "")} if home else None,
        "pages": compact,
        "site": {
            "tracking": dict(core, other=other), "tracking_pages": on_pages, "tracking_notes": tracking_notes, "ad_platforms_tagged": ad_platforms,
            "social": dict(social), "contact": {"phones": phones, "emails": emails, "whatsapp": whatsapp},
            "key_pages": {k: v for k, v in key_pages.items()}, "conversion_paths": paths,
            "forms": {"total": len(forms), "lead": len(lead_forms), "median_lead_fields": sorted(f["field_count"] for f in lead_forms)[len(lead_forms) // 2] if lead_forms else None,
                      "max_lead_fields": max((f["field_count"] for f in lead_forms), default=None)},
            "top_ctas": top_ctas, "schema_types": schema_types, "prices": prices[:16], "price_band": [dict(b, basis=band_basis) for b in band.values()] if band_basis else [],
            "link_graph": {"pages": len(pages), "edges": edges, "max_depth": max(dist.values()) if dist else None,
                           "unreachable_from_home": len([p for p in pages if p["url"] not in dist]),
                           "top_linked": [{"url": u, "inlinks": n, "kind": by_url[u]["kind"]} for u, n in sorted(inl.items(), key=lambda kv: -kv[1])[:8] if n > 0]},
            "cms": cms,
            "languages": sorted({p["lang"] for p in pages if p.get("lang")})[:6],
            "words_total": sum(p["word_count"] for p in pages),
        },
        "landing_page": landing_facts(landing, landing_url, names),
        "products": products[:16],
        "text_pack": text_pack,
        "sources": [{"url": p["url"], "title": p["title"] or p["url"]} for p in ranked[:40]],
    }


def peer_summary(name, url, pages):
    """A category peer in a few literal lines (home page + up to two more)."""
    pages = [p for p in pages if p.get("status") == 200]
    if not pages:
        return {"name": name, "url": url, "pages_crawled": 0}
    core, other, _ = merge_tracking(pages)
    home = pages[0]
    prices = []
    for p in pages:
        for pr in p["prices"]:
            if len(prices) < 8:
                prices.append({"text": pr["text"], "currency": pr["currency"], "value": pr["value"]})
    ctas = []
    for p in pages:
        for c in p["ctas"]:
            if c["text"] not in ctas and len(ctas) < 8:
                ctas.append(c["text"])
    return {"name": name, "url": url, "pages_crawled": len(pages), "title": home["title"], "meta_description": home["meta_description"],
            "h1": home["h1"][:2], "h2": home["h2"][:6], "ctas": ctas, "prices": prices,
            "tags": sorted([k for k, v in core.items() if v is not None] + [o["name"] for o in other]),
            "lead_forms": sum(1 for p in pages for f in p["forms"] if f["kind"] in ("lead", "signup")),
            "has_store_locator": any(p["kind"] == "store_locator" or any("dealer" in (l.get("text") or "").lower() or "store" in (l.get("text") or "").lower() for l in p["internal_links"][:200]) for p in pages)}
