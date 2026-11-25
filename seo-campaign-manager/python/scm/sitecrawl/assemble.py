"""Turn fetched page records into the stored crawl: page types, templates, the internal link graph (inlinks, click
depth), redirect chains, broken links, orphans and indexability. Pure functions — the live crawl and the demo
site both end here.
"""
import re
from collections import Counter, defaultdict, deque
from urllib.parse import urlparse

from scm.sitecrawl.parse import norm_url, bare_host
from scm.sitecrawl.robots import robots_allows, blocking_rule
from scm.sitecrawl.schema import validate_blocks

TYPE_RULES = [
    ("faq", re.compile(r"/(faqs?|help|support/faq|frequently-asked)(/|$)", re.I)),
    ("article", re.compile(r"/(blog|blogs|news|articles?|guides?|insights|stories|learn|resources|magazine|press|journal|technology|how-to)(/|$)", re.I)),
    ("location", re.compile(r"/(dealers?|stores?|store-locator|locations?|branches|showrooms?|outlets?|near-me|cities|city|centres?|centers?)(/|$)", re.I)),
    ("product", re.compile(r"/(products?|p|item|shop|buy|models?|pdp)(/|$)", re.I)),
    ("category", re.compile(r"/(category|categories|collections?|c|range|catalogue|catalog|all-[a-z-]+)(/|$)", re.I)),
    ("service", re.compile(r"/(services?|solutions?|book|booking|test-ride|test-drive|appointment|charging|finance|insurance|warranty|owners?)(/|$)", re.I)),
]
UTILITY = re.compile(r"/(about|contact|privacy|terms|legal|careers?|login|account|cart|checkout|sitemap|cookie|disclaimer|refund|shipping)(-[a-z-]+)?(/|$)", re.I)


def same(a, b):
    return (a or "").rstrip("/") == (b or "").rstrip("/")


def classify_page_type(rec, start_url):
    """home | category | product | service | article | location | faq | other — from schema first, then the URL."""
    if rec.get("page_type_hint"):
        return rec["page_type_hint"]
    u = urlparse(rec["url"])
    path = u.path or "/"
    if same(rec["url"], start_url) or (path in ("", "/") and bare_host(rec["url"]) == bare_host(start_url)):
        return "home"
    types = set(rec.get("schema_types") or [])
    if types & {"Product", "ProductGroup", "Vehicle", "Car", "Motorcycle"}:
        return "product"
    if types & {"Article", "BlogPosting", "NewsArticle", "TechArticle"}:
        return "article"
    if "FAQPage" in types:
        return "faq"
    if types & {"LocalBusiness", "Store", "AutoDealer", "MotorcycleDealer", "Restaurant"} and path.count("/") >= 2:
        return "location"
    if types & {"CollectionPage", "ItemList", "OfferCatalog"}:
        return "category"
    if UTILITY.search(path):
        return "other"
    for name, rx in TYPE_RULES:
        if rx.search(path):
            return name
    if types & {"Service"}:
        return "service"
    if (rec.get("og") or {}).get("type") == "article":
        return "article"
    if (rec.get("og") or {}).get("type") == "product":
        return "product"
    return "other"


def path_patterns(urls, min_children=3):
    """url → path pattern. A last segment becomes `*` when its parent path has at least `min_children` different
    children (so /dealers/pune, /dealers/kochi … share /dealers/*); numeric and id-like segments become `{n}`."""
    kids = defaultdict(set)
    segs_of = {}
    for u in urls:
        p = urlparse(u)
        segs = [s for s in p.path.split("/") if s]
        segs = ["{n}" if re.match(r"^\d+$|^[0-9a-f]{8,}$", s) else s for s in segs]
        segs_of[u] = (p.netloc, segs)
        for i in range(len(segs)):
            kids[(p.netloc, "/".join(segs[:i]))].add(segs[i])
    out = {}
    for u, (hostname, segs) in segs_of.items():
        pat = []
        for i, s in enumerate(segs):
            parent = (hostname, "/".join(segs[:i]))
            wild = i > 0 and len(kids[parent]) >= min_children and s != "{n}" and (i == len(segs) - 1)
            pat.append("*" if wild else s)
        out[u] = "/" + "/".join(pat)
    return out


def assign_templates(recs):
    """Template = URL path pattern + DOM signature. Pages on a wildcard pattern share that pattern's template; other
    pages are grouped by identical DOM skeleton and named after their page type; a one-off page is its own template."""
    html = [r for r in recs if r.get("status") == 200 and r.get("dom_sig")]
    pats = path_patterns([r["url"] for r in html])
    by_sig = defaultdict(list)
    for r in html:
        by_sig[r["dom_sig"]].append(r)
    sig_rank = {}
    for r in html:
        pat = pats[r["url"]]
        if "*" in pat or "{n}" in pat:
            sigs = Counter(x["dom_sig"] for x in html if pats[x["url"]] == pat)
            main = sigs.most_common(1)[0][0]
            r["template"] = pat if r["dom_sig"] == main or sigs[r["dom_sig"]] < 2 else "%s (variant %s)" % (pat, r["dom_sig"][:4])
        elif len(by_sig[r["dom_sig"]]) >= 2:
            group = by_sig[r["dom_sig"]]
            pt, n_pt = Counter(x.get("page_type") or "other" for x in group).most_common(1)[0]
            if n_pt < 0.7 * len(group) or pt == "other":
                pt = "shared page"  # one layout used by several kinds of page
            key = (pt, r["dom_sig"])
            if key not in sig_rank:
                sig_rank[key] = len([k for k in sig_rank if k[0] == pt]) + 1
            r["template"] = "%s layout%s" % (pt, "" if sig_rank[key] == 1 else " %d" % sig_rank[key])
        else:
            r["template"] = urlparse(r["url"]).path or "/"
    for r in recs:
        r.setdefault("template", "")
    return recs


def resolve(url, redirects, limit=10):
    """Follow stored redirects. → (final_url, hops[], loop)"""
    hops, seen, cur = [], set(), url.rstrip("/")
    while cur in redirects and len(hops) < limit:
        if cur in seen:
            return cur, hops, True
        seen.add(cur)
        nxt = redirects[cur]
        hops.append(nxt)
        cur = nxt.rstrip("/")
    return (hops[-1] if hops else url), hops, False


def assemble(recs, start_url, robots=None, sitemap_urls=None, brand_site=None):
    """Finish the own-site records in place and return (records, summary). Competitor records (is_own False) only get
    their page type, indexability and schema validation — their link graph is not crawled."""
    start = norm_url(start_url) or start_url
    sm = set(u.rstrip("/") for u in (sitemap_urls or []))
    own = [r for r in recs if r.get("is_own", True)]
    by_url = {r["url"].rstrip("/"): r for r in own}
    redirects = {r["url"].rstrip("/"): r["redirect_to"] for r in own if r.get("redirect_to")}
    for r in recs:
        r["page_type"] = classify_page_type(r, start if r.get("is_own", True) else "") if r.get("status") == 200 else ""
        issues = validate_blocks(r.pop("schema_blocks", None) or [])
        r["schema_errors"] = [dict(e, severity="error", type="") for e in (r.get("schema_errors") or []) if "severity" not in e] + [e for e in (r.get("schema_errors") or []) if "severity" in e] + issues
        r["robots_blocked"] = bool(robots and r.get("is_own", True) and not robots_allows(robots, r["url"]))
        r["in_sitemap"] = r["url"].rstrip("/") in sm
        canon = r.get("canonical") or ""
        r["canonical_self"] = (not canon) or same(canon, r["url"])
        r["indexable"] = bool(r.get("status") == 200 and not r.get("noindex") and r["canonical_self"] and not r["robots_blocked"] and not r.get("non_html"))
    assign_templates(own)

    # link graph over pages that returned HTML
    inl = defaultdict(set)
    adj = defaultdict(set)
    for r in own:
        if r.get("status") != 200:
            continue
        src = r["url"].rstrip("/")
        broken, redir = [], []
        for l in r.get("links") or []:
            to = l["to"].rstrip("/")
            final, hops, loop = resolve(l["to"], redirects)
            tgt = final.rstrip("/")
            inl[to].add(src)
            if hops:
                inl[tgt].add(src)
                if len(redir) < 25:
                    redir.append({"to": l["to"], "final": final, "hops": len(hops), "anchor": l.get("anchor") or ""})
            t = by_url.get(tgt)
            if t is not None and (t.get("status") or 0) >= 400 and len(broken) < 25:
                broken.append({"to": l["to"], "status": t["status"], "anchor": l.get("anchor") or ""})
            if not l.get("nofollow"):
                adj[src].add(tgt)
        r["broken_out"], r["redirect_out"] = broken, redir
        r["outlinks"] = len(set(l["to"] for l in r.get("links") or []))
    depth = {}
    s0, _, _ = resolve(start, redirects)
    s0 = s0.rstrip("/")
    if s0 in by_url or start.rstrip("/") in by_url:
        q = deque([s0 if s0 in by_url else start.rstrip("/")])
        depth[q[0]] = 0
        while q:
            u = q.popleft()
            for v in adj.get(u, ()):
                if v not in depth and v in by_url:
                    depth[v] = depth[u] + 1
                    q.append(v)
    chains = []
    targets = set(v.rstrip("/") for v in redirects.values())
    for r in own:
        key = r["url"].rstrip("/")
        r["inlinks"] = len(inl.get(key, ()))
        r["depth"] = depth.get(key)
        r["orphan"] = bool(r.get("status") == 200 and not r.get("non_html") and r["inlinks"] == 0 and not same(r["url"], start) and key != s0)
        if r.get("redirect_to"):
            final, hops, loop = resolve(r["url"], redirects)
            r["chain"] = [r["url"]] + hops
            r["chain_loop"] = loop
            fin = by_url.get(final.rstrip("/"))
            r["chain_final_status"] = fin.get("status") if fin else None
            if key not in targets and (len(hops) >= 2 or loop):
                chains.append({"from": r["url"], "hops": hops, "final": final, "loop": loop, "statuses": [by_url.get(h.rstrip("/"), {}).get("status") for h in [r["url"]] + hops[:-1]], "inlinks": r["inlinks"]})
    ok = [r for r in own if r.get("status") == 200 and not r.get("non_html")]
    summary = {
        "pages": len(own), "html_200": len(ok), "indexable": len([r for r in ok if r["indexable"]]),
        "status": dict(Counter(str((r.get("status") or 0) // 100) + "xx" if r.get("status") else "failed" for r in own)),
        "redirects": len(redirects), "chains": chains[:60], "orphans": len([r for r in ok if r["orphan"]]),
        "broken_targets": len([r for r in own if (r.get("status") or 0) >= 400 and r["inlinks"] > 0]),
        "templates": dict(Counter(r["template"] for r in ok).most_common(40)),
        "page_types": dict(Counter(r["page_type"] for r in ok)),
        "max_depth": max([d for d in depth.values()] or [0]),
        "in_sitemap_not_crawled": 0,
        "blocked_by_robots": [{"url": r["url"], "rule": blocking_rule(robots, r["url"])} for r in own if r.get("robots_blocked")][:40] if robots else [],
        "competitor_pages": len([r for r in recs if not r.get("is_own", True)]),
    }
    return recs, summary


FACT_KEYS = ["title_count", "desc_count", "h1_count", "canonical_count", "canonical_self", "noindex", "nofollow", "lang", "og", "viewport", "charset", "doctype", "scripts", "scripts_external",
             "scripts_blocking", "third_party_hosts", "stylesheets", "mixed_content", "generator", "signs", "dom_sig", "forms", "videos", "pdf_links", "faq_pairs", "breadcrumb", "rel_next",
             "rel_prev", "heading_skips", "security", "server", "cache_control", "date_published", "date_modified", "years_mentioned", "external_links", "nofollow_links", "generic_anchors",
             "images_generic_alt", "images_no_dimensions", "images_lazy", "in_sitemap", "orphan", "robots_blocked", "broken_out", "redirect_out", "chain", "chain_loop", "chain_final_status",
             "content_type", "ranks_for", "non_html", "links_total", "has_nav", "fetch_error", "source", "lab", "microdata_types", "requested_url"]


def to_row(r, site):
    """Crawl record → the crawl_pages row (plus `facts` for everything the fixed columns do not hold)."""
    return {
        "site": site, "is_own": bool(r.get("is_own", True)), "url": r["url"], "status": r.get("status"), "depth": r.get("depth"), "indexable": bool(r.get("indexable")),
        "page_type": r.get("page_type") or "", "template": r.get("template") or "", "title": r.get("title") or "", "meta_description": r.get("meta_description") or "", "h1": r.get("h1") or "",
        "headings": r.get("headings") or [], "word_count": r.get("word_count"), "canonical": r.get("canonical") or "", "robots": r.get("robots") or "", "hreflang": r.get("hreflang") or [],
        "schema_types": r.get("schema_types") or [], "schema_raw": r.get("schema_raw") or [], "schema_errors": r.get("schema_errors") or [], "inlinks": r.get("inlinks"), "outlinks": r.get("outlinks"),
        "links": [{"to": l["to"], "anchor": l.get("anchor") or "", **({"nav": True} if l.get("nav") else {}), **({"nofollow": True} if l.get("nofollow") else {})} for l in (r.get("links") or [])],
        "images": r.get("images"), "images_missing_alt": r.get("images_missing_alt"), "image_samples": r.get("image_samples") or [], "render_diff": r.get("render_diff"),
        "load_ms": r.get("load_ms"), "bytes": r.get("bytes"), "text_excerpt": r.get("text_excerpt") or "", "redirect_to": r.get("redirect_to") or None,
        "facts": {k: r[k] for k in FACT_KEYS if k in r and r[k] not in (None, "", [], {})},
    }
