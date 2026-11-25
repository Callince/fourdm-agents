"""The technical checks. Each check returns pass / warn / fail / na with the affected URLs, the template, why it
matters and the exact change. Scores are computed from the checks that could be run."""
import re
import statistics
from collections import Counter, defaultdict
from urllib.parse import urlparse

from scm.util import log, safe_div
from scm.sitecrawl.load import load_pages
from scm.sitecrawl.schema import expected_types, has_type, build_jsonld, placeholders
from scm.technical import platform as plat

AREAS = ["Crawling & indexing", "Performance & page experience", "JavaScript", "Schema", "Code & templates", "Platform"]
AREA_WEIGHT = {"Crawling & indexing": 0.28, "Performance & page experience": 0.20, "JavaScript": 0.16, "Schema": 0.14, "Code & templates": 0.12, "Platform": 0.10}
SEV_W = {"critical": 5, "high": 3, "medium": 2, "low": 1}
DIRECTIVE_MAP = [
    (r"core web vitals|lcp|inp|cls|page experience|speed|performance|loading", "Performance & page experience", ["cwv", "response", "blocking", "weight"]),
    (r"mobile|viewport|responsive", "Performance & page experience", ["viewport"]),
    (r"https|secure|security|mixed content", "Performance & page experience", ["https", "mixed", "headers"]),
    (r"javascript|render|client-side|hydrat|dynamic", "JavaScript", ["js_content", "js_links", "js_head", "js_schema"]),
    (r"structured data|schema|rich result|json-ld|markup", "Schema", ["schema_valid", "schema_missing"]),
    (r"crawl|index|sitemap|robots|canonical|redirect|404|broken|duplicate|orphan|noindex|budget", "Crawling & indexing", ["robots", "robots_block", "sitemap", "sitemap_clean", "broken", "chains", "canonical", "noindex", "orphans", "depth", "dupes"]),
    (r"heading|title|html|semantic|accessib|alt text|breadcrumb|hreflang|internal link", "Code & templates", ["title_tag", "h1", "headings", "alt", "breadcrumb", "lang", "hreflang"]),
]


def _u(p):
    return urlparse(p["url"]).path + (("?" + urlparse(p["url"]).query) if urlparse(p["url"]).query else "") or "/"


def _tpl(pages):
    c = Counter(p.get("template") or "" for p in pages if p.get("template"))
    if not c:
        return ""
    top = c.most_common(3)
    return ", ".join("%s (%d)" % (t, n) for t, n in top)


class Register:
    def __init__(self):
        self.checks = []

    def add(self, key, area, check, status, severity="medium", pages=None, urls=None, why="", fix="", effort=None, risk="low", template=None, note="", measured=None, basis="crawl"):
        urls = urls if urls is not None else [p["url"] for p in (pages or [])]
        self.checks.append({"key": key, "area": area, "check": check, "status": status, "severity": severity, "urls_affected": len(urls), "sample_urls": urls[:10],
                            "template": template if template is not None else _tpl(pages or []), "why": why, "fix": fix, "effort_hours": effort, "risk": risk, "note": note,
                            "measured": measured, "basis": basis})


def _med(xs):
    xs = [x for x in xs if x is not None]
    return statistics.median(xs) if xs else None


def audit(inp):
    pages = load_pages(inp.get("pages_csv"), keep=bool(inp.get("keep_csv")))
    site = inp.get("site_info") or {}
    summary = site.get("summary") or {}
    brand, brand_url = inp.get("brand") or "", (inp.get("brand_url") or "").rstrip("/")
    own = [p for p in pages if p["is_own"]]
    comp = [p for p in pages if not p["is_own"] and p["status"] == 200]
    ok = [p for p in own if p["status"] == 200 and not (p["facts"].get("non_html"))]
    idx = [p for p in ok if p["indexable"]]
    by_url = {p["url"].rstrip("/"): p for p in own}
    R = Register()
    log("technical: %d own pages (%d returned HTML, %d indexable), %d competitor pages" % (len(own), len(ok), len(idx), len(comp)))
    if not ok:
        # nothing could be read: every check is "not assessed" — a blocked site is never scored, and no fix is invented for it
        why = "no page of the site could be read" + (" (robots.txt answered HTTP %s)" % site.get("robots_status") if site.get("robots_status") not in (None, 200) else "")
        know = plat.knowledge(None)
        return {"score": None, "areas": [{"area": a, "score": None, "pass": 0, "warn": 0, "fail": 0, "not_assessed": 1} for a in AREAS], "issues": [], "wins": [],
                "not_assessed": [{"area": a, "check": "All %s checks" % a.lower(), "why": why} for a in AREAS], "schema": {"found": [], "missing": [], "errors": []},
                "js": {"templates": [], "rendered": 0, "note": why}, "cwv": {"field": None, "lab": [], "source": None, "basis": None, "note": why},
                "platform": {"cms": None, "detected_by": why, "limits": know["limits"], "suggestions": [], "signs": [], "matches_brief": None, "brief_cms": inp.get("cms_brief") or None, "server": None, "how": {}},
                "vs_competitors": [], "directives": [], "templates": [],
                "crawl": {"pages": len(own), "html_pages": 0, "indexable": 0, "rendered": 0, "method": summary.get("method"), "capped": False, "max_pages": summary.get("max_pages"), "status": summary.get("status") or {}, "redirects": 0,
                          "orphans": 0, "max_depth": None, "competitor_pages": len(comp), "sitemap_urls": site.get("sitemap_url_count"), "robots_status": site.get("robots_status"), "elapsed_s": summary.get("elapsed_s")},
                "counts": {"critical": 0, "high": 0, "medium": 0, "low": 0, "effort_hours": 0}}
    pf = plat.detect(ok, inp.get("cms_brief") or "")
    cms = pf["cms"]
    C, P, J, S, K, PL = AREAS
    root = brand_url or (re.match(r"https?://[^/]+", ok[0]["url"]).group(0) if ok else "")

    # ───────────────────────── Crawling & indexing ─────────────────────────
    rs = site.get("robots_status")
    robots = site.get("robots") or {}
    if not site:
        R.add("robots", C, "robots.txt is reachable and valid", "na", note="The site files were not read in this crawl.")
    elif rs == 200 and not robots.get("errors"):
        R.add("robots", C, "robots.txt is reachable and valid", "pass", "high", note="%d rule line(s), no syntax errors." % (robots.get("lines") or 0), measured=rs)
    elif rs == 200:
        R.add("robots", C, "robots.txt is reachable and valid", "warn", "medium", urls=[root + "/robots.txt"], why="Lines an engine cannot parse are ignored, so the file may not do what it was written to do.",
              fix="Open %s/robots.txt and correct these lines: %s. %s" % (root, "; ".join(robots["errors"][:5]), plat.how(cms, "robots")), effort=0.5, measured=rs)
    elif rs and rs >= 500:
        R.add("robots", C, "robots.txt is reachable and valid", "fail", "critical", urls=[root + "/robots.txt"], why="When robots.txt answers with a server error Google treats the whole site as disallowed and stops crawling until it recovers.",
              fix="Make %s/robots.txt return HTTP 200 with a valid file (or 404 if there are no rules). Check the server / CDN rule that handles this path." % root, effort=1, risk="low", measured=rs)
    else:
        R.add("robots", C, "robots.txt is reachable and valid", "warn", "low", urls=[root + "/robots.txt"], why="Without a robots.txt engines crawl everything they find, and there is no place to declare the sitemap.",
              fix="Create %s/robots.txt with:\n\nUser-agent: *\nDisallow:\n\nSitemap: %s/sitemap.xml\n\n%s" % (root, root, plat.how(cms, "robots")), effort=0.5, measured=rs)
    blocked = [p for p in own if p["facts"].get("robots_blocked")]
    all_blocked = any(g for g in robots.get("groups") or [] if "*" in g.get("agents", []) and "/" in g.get("disallow", []))
    if site:
        if all_blocked:
            R.add("robots_block", C, "robots.txt does not block pages that should rank", "fail", "critical", urls=[root + "/robots.txt"], why="`Disallow: /` for all crawlers removes the whole site from crawling.",
                  fix="Remove the line `Disallow: /` from the `User-agent: *` group in %s/robots.txt (keep only the specific private paths)." % root, effort=0.5, risk="low")
        elif blocked:
            rules = sorted(set(b.get("rule") or "" for b in summary.get("blocked_by_robots") or []) - {""})
            R.add("robots_block", C, "robots.txt does not block pages that should rank", "fail", "high", pages=blocked, why="These URLs are linked internally or listed in the sitemap but robots.txt forbids crawling them, so their content cannot be read or refreshed.",
                  fix="In %s/robots.txt remove or narrow the rule(s) %s so these URLs are crawlable; if a page really must stay out of search, allow crawling and use a noindex tag instead." % (root, ", ".join("`Disallow: %s`" % r for r in rules) or "that match them"), effort=1, risk="medium")
        else:
            R.add("robots_block", C, "robots.txt does not block pages that should rank", "pass", "high", note="No crawled or sitemap URL is disallowed.")
    sms = site.get("sitemaps") or []
    sm_ok = [s for s in sms if s.get("status") == 200 and s.get("kind") in ("urlset", "index")]
    sm_urls = set(u.rstrip("/") for u in site.get("sitemap_urls") or [])
    if site:
        if not sm_ok:
            R.add("sitemap", C, "An XML sitemap exists and parses", "fail", "medium", urls=[s["url"] for s in sms][:3] or [root + "/sitemap.xml"], why="The sitemap is how engines learn about every indexable URL and its last change, especially pages that are deep or weakly linked.",
                  fix="Publish an XML sitemap at %s/sitemap.xml listing every indexable, canonical URL with <lastmod>. %s" % (root, plat.how(cms, "sitemap")), effort=2)
        else:
            R.add("sitemap", C, "An XML sitemap exists and parses", "pass", "medium", note="%d sitemap file(s), %d URL(s) in scope." % (len(sm_ok), site.get("sitemap_url_count") or len(sm_urls)))
            if not any(s.get("declared_in_robots") for s in sm_ok):
                R.add("sitemap_decl", C, "The sitemap is declared in robots.txt", "warn", "low", urls=[root + "/robots.txt"], why="Engines other than Google (Bing, Yandex, AI crawlers) discover the sitemap only through the Sitemap line in robots.txt.",
                      fix="Add this line to %s/robots.txt:\n\nSitemap: %s\n\n%s" % (root, sm_ok[0]["url"], plat.how(cms, "robots")), effort=0.25)
            else:
                R.add("sitemap_decl", C, "The sitemap is declared in robots.txt", "pass", "low")
            bad = [p for p in own if p["url"].rstrip("/") in sm_urls and (p["status"] != 200 or not p["indexable"])]
            if bad:
                kinds = Counter("redirect" if p["redirect_to"] else "HTTP %s" % p["status"] if p["status"] != 200 else "noindex" if p["facts"].get("noindex") else "canonical points elsewhere" if p["facts"].get("canonical_self") is False else "blocked" for p in bad)
                share = safe_div(len(bad), len(sm_urls))
                R.add("sitemap_clean", C, "The sitemap lists only indexable, canonical URLs", "fail" if (share or 0) > 0.1 else "warn", "medium", pages=bad,
                      why="A sitemap that lists redirects, errors or canonicalised pages (%s) sends mixed signals: the engine is asked to index a URL the page itself says not to index." % ", ".join("%d × %s" % (n, k) for k, n in kinds.most_common()),
                      fix="Remove these URLs from the sitemap (list the final, canonical URL instead of a redirect). %s" % plat.how(cms, "sitemap"), effort=1.5, measured=share)
            else:
                R.add("sitemap_clean", C, "The sitemap lists only indexable, canonical URLs", "pass", "medium")
            missing = [p for p in idx if p["url"].rstrip("/") not in sm_urls]
            if missing and sm_urls:
                R.add("sitemap_missing", C, "Every indexable page is in the sitemap", "warn", "low" if len(missing) < 0.1 * max(1, len(idx)) else "medium", pages=missing,
                      why="Indexable pages left out of the sitemap are discovered only through links and are re-crawled less often.", fix="Add these URLs to the sitemap. %s" % plat.how(cms, "sitemap"), effort=1,
                      measured=safe_div(len(missing), len(idx)))
            elif sm_urls:
                R.add("sitemap_missing", C, "Every indexable page is in the sitemap", "pass", "low")
    errs5 = [p for p in own if (p["status"] or 0) >= 500]
    R.add("server_errors", C, "No page returns a server error (5xx)", "fail" if errs5 else ("pass" if own else "na"), "critical", pages=errs5,
          why="Repeated 5xx answers make engines slow their crawling and drop the affected URLs from the index.", fix="Check the application / server log for these URLs and fix the error; each must return 200 (or a deliberate 301/404).", effort=3, risk="medium")
    broken = [p for p in own if 400 <= (p["status"] or 0) < 500 and (p["inlinks"] or 0) > 0]
    if broken:
        srcs = defaultdict(list)
        for p in ok:
            for b in p["facts"].get("broken_out") or []:
                srcs[b["to"].rstrip("/")].append((p["url"], b.get("anchor") or ""))
        lines = []
        for b in broken[:12]:
            s = srcs.get(b["url"].rstrip("/"), [])
            lines.append("%s (HTTP %s) — linked from %s" % (b["url"], b["status"], "; ".join("%s%s" % (u, " [anchor “%s”]" % a if a else "") for u, a in s[:3]) or "%d page(s)" % (b["inlinks"] or 0)))
        R.add("broken", C, "Internal links do not point at missing pages (4xx)", "fail", "high", pages=broken, why="A broken internal link wastes the authority the linking page passes and sends visitors to a dead end.",
              fix="For each target either restore the page, 301 it to the closest live page, or change the link on the source page:\n" + "\n".join("- " + l for l in lines), effort=max(1, round(len(broken) * 0.25, 1)), risk="low")
    else:
        R.add("broken", C, "Internal links do not point at missing pages (4xx)", "pass" if ok else "na", "high")
    chains = summary.get("chains") or []
    loops = [c for c in chains if c.get("loop")]
    if chains:
        R.add("chains", C, "Redirects go straight to the final URL (no chains or loops)", "fail", "high" if loops else "medium", urls=[c["from"] for c in chains],
              why="Every extra hop slows the visitor, costs crawl budget and loses some link signal%s." % ("; a loop never resolves at all" if loops else ""),
              fix="Point each first URL directly at the final URL with one 301:\n%s\n%s" % ("\n".join("- %s → %s (now %d hops: %s)" % (c["from"], c["final"], len(c["hops"]), " → ".join(str(s) for s in c.get("statuses") or [])) for c in chains[:15]), plat.how(cms, "redirect")),
              effort=max(1, round(len(chains) * 0.3, 1)), risk="low", template="")
    else:
        R.add("chains", C, "Redirects go straight to the final URL (no chains or loops)", "pass" if own else "na", "medium")
    to_redirect = [(p, r) for p in ok for r in (p["facts"].get("redirect_out") or [])]
    if to_redirect:
        tgt = Counter((r["to"], r["final"]) for _p, r in to_redirect)
        nav_like = [k for k, n in tgt.items() if n >= 0.6 * len(ok)]
        R.add("links_to_redirects", C, "Internal links point at final URLs, not redirects", "warn", "medium", urls=sorted(set(p["url"] for p, _r in to_redirect)),
              why="%d internal link(s) on %d page(s) go through a redirect. Link straight to the destination so authority and crawlers arrive in one step." % (len(to_redirect), len(set(p["url"] for p, _ in to_redirect))),
              fix="Change the href of these links:\n%s%s\n%s" % ("\n".join("- %s → %s (%d page(s))" % (a, b, n) for (a, b), n in tgt.most_common(12)),
                                                              ("\nThe link(s) %s sit in the shared navigation or footer — one template edit fixes every page." % ", ".join(a for a, _b in nav_like[:4])) if nav_like else "", plat.how(cms, "redirect")),
              effort=1 if nav_like else max(1, round(len(tgt) * 0.2, 1)), template="shared navigation / footer" if nav_like else None, pages=[p for p, _ in to_redirect][:50])
    else:
        R.add("links_to_redirects", C, "Internal links point at final URLs, not redirects", "pass" if ok else "na", "medium")
    multi_canon = [p for p in ok if (p["facts"].get("canonical_count") or 0) > 1]
    no_canon = [p for p in ok if not p["canonical"] and not p["facts"].get("noindex")]
    bad_canon = []
    for p in ok:
        if p["canonical"] and p["facts"].get("canonical_self") is False:
            t = by_url.get(p["canonical"].rstrip("/"))
            if t is not None and (t["status"] != 200 or t["redirect_to"]):
                bad_canon.append(p)
    if multi_canon or bad_canon:
        R.add("canonical", C, "Canonical tags are present, single and point at a live page", "fail", "high", pages=bad_canon + multi_canon,
              why="A canonical that points at a redirect or an error, or two canonical tags on one page, is ignored — the engine then picks the canonical itself.",
              fix="Print exactly one <link rel=\"canonical\"> per page, pointing at a URL that returns 200. %s" % plat.how(cms, "meta"), effort=2)
    elif no_canon and len(no_canon) > 0.05 * max(1, len(ok)):
        R.add("canonical", C, "Canonical tags are present, single and point at a live page", "warn", "low", pages=no_canon, why="Without a self-referencing canonical, parameter and tracking variants of the URL can be indexed as duplicates.",
              fix="Add `<link rel=\"canonical\" href=\"(the page's own clean URL)\">` to the <head> of these templates. %s" % plat.how(cms, "meta"), effort=1.5)
    else:
        R.add("canonical", C, "Canonical tags are present, single and point at a live page", "pass" if ok else "na", "high")
    away = [p for p in ok if p["canonical"] and p["facts"].get("canonical_self") is False and p not in bad_canon]
    distinct = []
    for p in away:
        t = by_url.get(p["canonical"].rstrip("/"))
        if t and (p["h1"] and p["h1"] != t["h1"]) and (p["word_count"] or 0) >= 150:
            distinct.append(p)
    if distinct:
        R.add("canonical_away", C, "Pages with their own content are not canonicalised to another URL", "fail", "high", pages=distinct,
              why="These pages have their own heading and copy but declare another URL as canonical, so they are excluded from the index and cannot rank for their own topic.",
              fix="Change the canonical on each of these pages to its own URL (self-referencing). Sample: %s currently declares %s. %s" % (distinct[0]["url"], distinct[0]["canonical"], plat.how(cms, "template")), effort=1.5, risk="medium")
    elif ok:
        R.add("canonical_away", C, "Pages with their own content are not canonicalised to another URL", "pass", "high", note="%d page(s) canonicalise elsewhere, all near-duplicates of their target." % len(away) if away else "")
    noidx = [p for p in ok if p["facts"].get("noindex")]
    risky = [p for p in noidx if p["url"].rstrip("/") in sm_urls or p["page_type"] in ("product", "category", "service", "location", "article", "home")]
    if risky:
        R.add("noindex", C, "No commercial or content page is set to noindex", "fail", "high", pages=risky, why="A noindex page is removed from search however good it is. These are page types that normally should rank%s." % (", and some are also in the sitemap" if any(p["url"].rstrip("/") in sm_urls for p in risky) else ""),
              fix="Confirm with the site owner that each page should be hidden. If not, remove `noindex` from the robots meta tag / X-Robots-Tag header of the template. Found: %s. %s" % ("; ".join("%s → “%s”" % (_u(p), p["robots"]) for p in risky[:5]), plat.how(cms, "meta")), effort=1, risk="medium")
    else:
        R.add("noindex", C, "No commercial or content page is set to noindex", "pass" if ok else "na", "high", note="%d utility page(s) carry noindex." % len(noidx) if noidx else "")
    orph = [p for p in ok if p["facts"].get("orphan")]
    if orph:
        R.add("orphans", C, "Every page is reachable through internal links", "fail", "medium", pages=orph, why="These pages are in the sitemap but no crawled page links to them. Without internal links they receive no internal authority and are rarely re-crawled.",
              fix="Link to each page from its parent or hub page (the architecture agent lists the exact from → to → anchor), or remove it from the sitemap if it is not meant to rank.", effort=max(1, round(len(orph) * 0.2, 1)))
    else:
        R.add("orphans", C, "Every page is reachable through internal links", "pass" if ok else "na", "medium", note="" if sm_urls else "No sitemap was available, so only link-discovered pages were seen — orphans cannot be detected.")
    deep = [p for p in idx if (p["depth"] or 0) > 3]
    if deep:
        R.add("depth", C, "Indexable pages are within three clicks of the home page", "warn", "medium", pages=sorted(deep, key=lambda p: -(p["depth"] or 0)), why="The deeper a page sits, the less internal authority reaches it and the less often it is crawled.",
              fix="Add links to these pages from hub or category pages one or two clicks from home (see the architecture agent's link list).", effort=2, measured=max(p["depth"] for p in deep))
    else:
        R.add("depth", C, "Indexable pages are within three clicks of the home page", "pass" if idx else "na", "medium", measured=summary.get("max_depth"))
    groups = defaultdict(list)
    for p in idx:
        u = urlparse(p["url"])
        groups[(u.netloc.lower().replace("www.", ""), u.path.rstrip("/").lower())].append(p)
    dup_urls = [p for g in groups.values() if len(g) > 1 for p in g]
    params = [p for p in idx if "?" in p["url"]]
    if dup_urls or params:
        R.add("dupes", C, "One URL per page (no case, slash or parameter duplicates in the index)", "warn", "medium", pages=dup_urls + [p for p in params if p not in dup_urls],
              why="The same content indexable under several URLs splits ranking signals between them.",
              fix="Pick one form (lower-case, no trailing slash or always trailing slash), 301 the others to it, and make parameter URLs canonicalise to the clean URL. %s" % plat.how(cms, "redirect"), effort=2)
    else:
        R.add("dupes", C, "One URL per page (no case, slash or parameter duplicates in the index)", "pass" if idx else "na", "medium",
              note="%d parameter URL(s) were skipped by the crawler after two variants per path." % summary.get("skipped_param_urls") if summary.get("skipped_param_urls") else "")
    paged = [p for p in ok if p["facts"].get("rel_next") or p["facts"].get("rel_prev") or re.search(r"/page/\d+|[?&]page=\d+", p["url"])]
    if paged:
        bad = [p for p in paged if p["facts"].get("canonical_self") is False or p["facts"].get("noindex")]
        R.add("pagination", C, "Paginated pages are crawlable and self-canonical", "warn" if bad else "pass", "low", pages=bad,
              why="Page 2+ of a list that is noindexed or canonicalised to page 1 hides the items listed only there from crawlers.",
              fix="Give each paginated URL a self-referencing canonical and keep it indexable; link pages with plain <a href> links.", effort=1)

    # ───────────────────────── Performance & page experience ─────────────────────────
    cwv = inp.get("cwv") or {}
    rows = cwv.get("rows") or []
    if rows:
        def worst(metric, good, poor):
            vals = [(r.get(metric), r) for r in rows if r.get(metric) is not None]
            if not vals:
                return None
            bad = [r for v, r in vals if v > poor]
            mid = [r for v, r in vals if good < v <= poor]
            return ("fail" if bad else "warn" if mid else "pass", bad or mid, max(v for v, _ in vals))
        for metric, label, good, poor, unit, fixtext in (
            ("lcp", "Largest Contentful Paint is 2.5 s or less", 2500, 4000, "ms", "Find the LCP element in PageSpeed Insights for the sample URL. Serve it early: preload the hero image (`<link rel=\"preload\" as=\"image\">`), size and compress it (WebP/AVIF), do not lazy-load it, and remove render-blocking scripts above it. " + plat.how(cms, "perf")),
            ("inp", "Interaction to Next Paint is 200 ms or less", 200, 500, "ms", "Break up long JavaScript tasks, defer third-party tags until after interaction, and avoid heavy work in click / input handlers. " + plat.how(cms, "perf")),
            ("cls", "Cumulative Layout Shift is 0.1 or less", 0.1, 0.25, "", "Reserve space for images, embeds and banners: set width and height (or aspect-ratio) on every <img>/<iframe>, and do not inject content above existing content after load."),
            ("ttfb", "Server responds (TTFB) within 0.8 s", 800, 1800, "ms", "Cache the HTML at the CDN / server, remove slow back-end calls from the request path, and render content pages statically where the data allows. " + plat.how(cms, "perf")),
        ):
            w = worst(metric, good, poor)
            if not w:
                R.add("cwv_" + metric, P, label, "na", note="%s was not measured (%s)." % (metric.upper(), cwv.get("source") or "no lab or field data"), basis=cwv.get("basis") or "lab")
                continue
            st, who, mx = w
            R.add("cwv_" + metric, P, label, st, "high" if metric in ("lcp", "inp") else "medium", urls=[r["url"] for r in who], template=", ".join(sorted(set(r.get("template") or "" for r in who) - {""}))[:160],
                  why="%s — %s. Worst value %s%s on the sampled templates. Page experience is a ranking input and a slow page loses visitors before they read it." % (cwv.get("source") or "lab", cwv.get("note") or "lab measurement", round(mx, 3) if metric == "cls" else int(mx), unit),
                  fix=fixtext, effort=6 if metric in ("lcp", "inp") else 3, risk="medium", measured=mx, basis=cwv.get("basis") or "lab")
    else:
        R.add("cwv", P, "Core Web Vitals (LCP, INP, CLS)", "na", note=cwv.get("note") or "No PageSpeed, CrUX or browser lab data was available for this run, so Core Web Vitals are not assessed.")
    by_t = defaultdict(list)
    for p in ok:
        if p["load_ms"] is not None:
            by_t[p["template"] or _u(p)].append(p)
    slow = [(t, _med([p["load_ms"] for p in ps]), ps) for t, ps in by_t.items()]
    slow_bad = [(t, m, ps) for t, m, ps in slow if m is not None and m > 600]
    if slow:
        worst_m = max(m for _t, m, _ps in slow if m is not None)
        if slow_bad:
            R.add("response", P, "HTML is delivered quickly (crawl timing, median per template ≤ 600 ms)", "fail" if any(m > 1200 for _t, m, _ps in slow_bad) else "warn", "medium", pages=[p for _t, _m, ps in slow_bad for p in ps],
                  template=", ".join("%s (%d ms)" % (t, m) for t, m, _ps in sorted(slow_bad, key=lambda x: -x[1])[:5]),
                  why="Time to download the HTML measured by the crawler from this machine — a crawl measurement, not a Core Web Vital. Slow HTML delays everything else on the page and limits how many pages engines crawl per visit.",
                  fix="Cache the HTML of these templates (CDN or full-page cache), and move slow data calls out of the request. " + plat.how(cms, "perf"), effort=6, risk="medium", measured=worst_m, basis="crawl")
        else:
            R.add("response", P, "HTML is delivered quickly (crawl timing, median per template ≤ 600 ms)", "pass", "medium", measured=worst_m, note="Slowest template median %d ms (crawl timing, not a Core Web Vital)." % worst_m)
    heavy = [p for p in ok if (p["bytes"] or 0) > 400000]
    if ok:
        R.add("weight", P, "HTML documents are under 400 KB", "warn" if heavy else "pass", "low", pages=heavy, why="Very large HTML (inline data, inline SVG, repeated markup) is slow to parse on phones, and engines read only the first part of a very large page.",
              fix="Move inline JSON/state and large inline SVG out of the HTML, and paginate long lists.", effort=3)
    blocking = [p for p in ok if (p["facts"].get("scripts_blocking") or 0) >= 3]
    if ok:
        mx = max((p["facts"].get("scripts_blocking") or 0) for p in ok)
        R.add("blocking", P, "Few render-blocking scripts in the <head> (fewer than 3)", "fail" if mx >= 6 else "warn" if blocking else "pass", "medium", pages=blocking,
              why="Scripts in the <head> without async or defer stop the page from painting until each one has downloaded and run (up to %d on one page here)." % mx,
              fix="Add `defer` (or `async` for independent tags) to these <script> tags, or load them at the end of <body>. " + plat.how(cms, "perf"), effort=2, risk="medium", measured=mx)
    no_vp = [p for p in ok if p["facts"].get("viewport") is False]
    if ok:
        R.add("viewport", P, "Every page has a mobile viewport tag", "fail" if no_vp else "pass", "high", pages=no_vp, why="Without the viewport tag a phone renders the desktop layout zoomed out; engines index the mobile version first.",
              fix="Add `<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">` to the <head> of the template. " + plat.how(cms, "template"), effort=0.5)
    if ok:
        http = [p for p in ok if p["url"].startswith("http://")]
        R.add("https", P, "All pages are served over HTTPS", "fail" if http else "pass", "high", pages=http, why="HTTP pages are marked not secure by browsers, and HTTPS is a ranking signal.", fix="Install a certificate and 301 every http:// URL to its https:// version.", effort=2)
        mixed = [p for p in ok if (p["facts"].get("mixed_content") or 0) > 0]
        R.add("mixed", P, "No mixed content (http:// resources on https pages)", "fail" if mixed else "pass", "medium", pages=mixed, why="Browsers block or warn on insecure resources inside a secure page, which can break images and scripts.",
              fix="Change the src/href of the http:// resources on these pages to https:// (or a relative URL).", effort=0.5)
        with_h = [p for p in ok if p["facts"].get("security")]
        if with_h:
            no_hsts = [p for p in with_h if not p["facts"]["security"].get("hsts")]
            other = Counter(k for p in with_h for k, v in p["facts"]["security"].items() if not v and k != "hsts")
            R.add("headers", P, "Security headers are set (HSTS first)", "warn" if len(no_hsts) > 0.5 * len(with_h) else "pass", "low", pages=no_hsts if len(no_hsts) > 0.5 * len(with_h) else [], template="all (server / CDN configuration)" if no_hsts else "",
                  why="HSTS tells browsers to use HTTPS only, removing the insecure first request. %s" % ("Also missing on most pages: %s." % ", ".join(k.replace("_", "-") for k, n in other.items() if n > 0.5 * len(with_h)) if other else ""),
                  fix="Send this response header from the server or CDN on every page:\n\nStrict-Transport-Security: max-age=31536000; includeSubDomains\n\nThen add X-Content-Type-Options: nosniff and a Referrer-Policy.", effort=1, risk="low")
            nostore = [p for p in with_h if re.search(r"no-store|private", p["facts"].get("cache_control") or "")]
            if len(nostore) > 0.8 * len(with_h):
                R.add("cache", P, "HTML can be cached by the CDN", "warn", "low", pages=nostore[:50], template="all (server / CDN configuration)", why="`Cache-Control: %s` on public pages forces every request back to the origin server, which is the usual cause of slow server response." % (nostore[0]["facts"].get("cache_control") or "")[:60],
                      fix="For pages that are the same for every visitor send e.g. `Cache-Control: public, s-maxage=600, stale-while-revalidate=86400` and let the CDN cache them. " + plat.how(cms, "perf"), effort=3, risk="medium")
            else:
                R.add("cache", P, "HTML can be cached by the CDN", "pass", "low")
        imgs = sum(p["images"] or 0 for p in ok)
        nodim = sum(p["facts"].get("images_no_dimensions") or 0 for p in ok)
        if imgs:
            share = safe_div(nodim, imgs)
            pp = [p for p in ok if (p["facts"].get("images_no_dimensions") or 0) > 0]
            R.add("img_dims", P, "Images declare width and height", "warn" if (share or 0) > 0.3 else "pass", "low", pages=pp if (share or 0) > 0.3 else [], why="%d of %d images have no width/height, so the layout jumps as they load (the cause of most layout shift)." % (nodim, imgs),
                  fix="Add width and height attributes (the image's real pixel size) or a CSS aspect-ratio to every <img>.", effort=2, measured=share)

    # ───────────────────────── JavaScript ─────────────────────────
    rendered = [p for p in ok if p["render_diff"]]
    js_rows = []
    for p in rendered:
        d = p["render_diff"]
        wr, wn = d.get("words_raw") or 0, d.get("words_rendered") or 0
        lr, ln = d.get("links_raw") or 0, d.get("links_rendered") or 0
        risk = "high" if (wn - wr >= 100 and wr < 0.5 * wn) or d.get("canonical_changed") or d.get("noindex_changed") else "medium" if (wn - wr >= 80 and wr < 0.8 * wn) or (ln - lr >= 3) or d.get("title_changed") or d.get("schema_only_rendered") else "low"
        js_rows.append({"template": p["template"] or _u(p), "sample_url": p["url"], "words_raw": wr, "words_rendered": wn, "links_raw": lr, "links_rendered": ln, "risk": risk,
                        "schema_only_rendered": d.get("schema_only_rendered") or [], "title_changed": bool(d.get("title_changed")), "pages": len([x for x in ok if x["template"] == p["template"]]) if p["template"] else 1,
                        "links_only_rendered": (d.get("links_only_rendered") or [])[:6]})
    js_rows.sort(key=lambda r: ({"high": 0, "medium": 1, "low": 2}[r["risk"]], -r["pages"]))
    if not rendered:
        why_na = summary.get("render_error") or "no page was opened in a browser in this crawl"
        for k, label in (("js_content", "Main content is in the raw HTML (not only after JavaScript)"), ("js_links", "Internal links are in the raw HTML"), ("js_head", "Title, canonical and robots tags are the same before and after JavaScript")):
            R.add(k, J, label, "na", note="Not assessed: %s." % why_na)
    else:
        def tpl_pages(rows_):
            return [p for p in ok if any(p["template"] == r["template"] or p["url"] == r["sample_url"] for r in rows_)]
        c_bad = [r for r in js_rows if r["words_rendered"] - r["words_raw"] >= 80 and r["words_raw"] < 0.8 * r["words_rendered"]]
        c_fail = [r for r in c_bad if r["words_raw"] < 0.5 * r["words_rendered"]]
        R.add("js_content", J, "Main content is in the raw HTML (not only after JavaScript)", "fail" if c_fail else "warn" if c_bad else "pass", "high", pages=tpl_pages(c_bad),
              template=", ".join("%s (%d → %d words)" % (r["template"], r["words_raw"], r["words_rendered"]) for r in c_bad[:5]),
              why="On these templates most of the copy appears only after JavaScript runs. Google renders JavaScript in a second, delayed pass; Bing renders less; and the crawlers of AI assistants (GPTBot, ClaudeBot, PerplexityBot) do not run JavaScript at all — to them the page is nearly empty.",
              fix="Deliver the copy in the first HTML response. Sample: %s has %d words in the raw HTML and %d after rendering. %s" % (c_bad[0]["sample_url"], c_bad[0]["words_raw"], c_bad[0]["words_rendered"], plat.how(cms, "js")) if c_bad else "", effort=12, risk="medium",
              note="%d template(s) rendered; raw and rendered copy match." % len(rendered) if not c_bad else "")
        l_bad = [r for r in js_rows if r["links_rendered"] - r["links_raw"] >= 3]
        R.add("js_links", J, "Internal links are in the raw HTML", "fail" if l_bad else "pass", "high", pages=tpl_pages(l_bad), template=", ".join("%s (%d → %d links)" % (r["template"], r["links_raw"], r["links_rendered"]) for r in l_bad[:5]),
              why="Links that exist only after JavaScript are followed late or not at all, so the pages they point to receive less internal authority and can look deeper or orphaned than they are.",
              fix="Render these links as plain <a href> in the server HTML. Links found only after rendering on %s: %s. %s" % (l_bad[0]["sample_url"], ", ".join(l_bad[0]["links_only_rendered"]), plat.how(cms, "js")) if l_bad else "", effort=6, risk="medium")
        h_bad = [p for p in rendered if p["render_diff"].get("title_changed") or p["render_diff"].get("canonical_changed") or p["render_diff"].get("noindex_changed") or p["render_diff"].get("description_changed")]
        crit = [p for p in h_bad if p["render_diff"].get("canonical_changed") or p["render_diff"].get("noindex_changed")]
        R.add("js_head", J, "Title, canonical and robots tags are the same before and after JavaScript", "fail" if crit else "warn" if h_bad else "pass", "high" if crit else "medium", pages=h_bad,
              why="When JavaScript rewrites head tags the engine sees two different instructions; it may index the page with the raw title, or follow the raw canonical / robots tag.",
              fix="Print the final title, description, canonical and robots tag in the server HTML and do not change them in the browser. Sample: %s raw title “%s” → rendered “%s”. %s" % (h_bad[0]["url"], h_bad[0]["render_diff"].get("title_raw"), h_bad[0]["render_diff"].get("title_rendered"), plat.how(cms, "meta")) if h_bad else "", effort=4)
        s_bad = [r for r in js_rows if r["schema_only_rendered"]]
        R.add("js_schema", J, "Structured data is in the raw HTML", "warn" if s_bad else "pass", "medium", pages=tpl_pages(s_bad), why="Schema injected by JavaScript (often through a tag manager) is read only after rendering and is missed by crawlers that do not render.",
              fix="Print the JSON-LD in the server HTML. Types found only after rendering: %s. %s" % (", ".join(sorted(set(t for r in s_bad for t in r["schema_only_rendered"]))), plat.how(cms, "schema")) if s_bad else "", effort=3)
    if ok:
        hosts = Counter(h for p in ok for h in (p["facts"].get("third_party_hosts") or []))
        many = [p for p in ok if len(p["facts"].get("third_party_hosts") or []) >= 8]
        R.add("third_party", J, "Third-party scripts are kept in check (fewer than 8 hosts per page)", "warn" if many else "pass", "low", pages=many, why="Each third-party tag adds download and main-thread time that the site cannot optimise; together they are the usual cause of poor INP.",
              fix="Review these hosts with marketing and remove tags no longer used; load the rest after interaction or through a consent-gated tag manager: %s." % ", ".join(h for h, _n in hosts.most_common(10)), effort=3,
              note="Third-party hosts seen: %s." % ", ".join("%s (%d pages)" % (h, n) for h, n in hosts.most_common(5)) if hosts and not many else "")

    # ───────────────────────── Schema ─────────────────────────
    found = Counter()
    for p in ok:
        for t in p["schema_types"]:
            found[t] += 1
    err_pages = [(p, [e for e in p["schema_errors"] if e.get("severity") == "error"]) for p in ok]
    err_pages = [(p, e) for p, e in err_pages if e]
    warn_pages = [(p, [e for e in p["schema_errors"] if e.get("severity") == "warning"]) for p in ok]
    warn_pages = [(p, e) for p, e in warn_pages if e]
    errors_out = [{"url": p["url"], "template": p["template"], "type": e.get("type") or "", "severity": e.get("severity"), "error": e.get("error")} for p, es in (err_pages + warn_pages) for e in es][:80]
    if ok:
        if err_pages:
            R.add("schema_valid", S, "Structured data on the site is valid", "fail", "high", pages=[p for p, _ in err_pages], why="Markup with a missing required property or broken JSON is ignored entirely — the page loses the rich result it was written for.",
                  fix="Correct the JSON-LD on these pages:\n%s\nValidate each page in Google's Rich Results Test after the change. %s" % ("\n".join("- %s: %s" % (_u(p), "; ".join(sorted(set(e["error"] for e in es)))) for p, es in err_pages[:12]), plat.how(cms, "schema")), effort=max(1, round(len(err_pages) * 0.4, 1)))
        elif found:
            R.add("schema_valid", S, "Structured data on the site is valid", "warn" if warn_pages else "pass", "low", pages=[p for p, _ in warn_pages], why="The markup is valid but lacks recommended properties, which limits the rich result.",
                  fix="Add the recommended properties:\n%s" % "\n".join("- %s: %s" % (_u(p), "; ".join(sorted(set(e["error"] for e in es)))) for p, es in warn_pages[:12]) if warn_pages else "", effort=1.5)
        else:
            R.add("schema_valid", S, "Structured data on the site is valid", "na", note="No structured data was found on any crawled page.")
    missing = defaultdict(lambda: {"pages": [], "why": ""})
    loc_urls = [p["url"].rstrip("/") for p in ok if p["page_type"] == "location"]
    loc_parents = set(u for u in loc_urls if len([v for v in loc_urls if v.startswith(u + "/")]) >= 2)
    for p in idx:
        fx = dict(p["facts"], url=p["url"], page_type=p["page_type"])
        for t, why in expected_types(fx):
            if not has_type(p["schema_types"], t):
                if t == "LocalBusiness" and p["url"].rstrip("/") in loc_parents:
                    continue  # a list of locations is not itself one business location
                key = (t, "pages with a question-and-answer section" if t == "FAQPage" and p["page_type"] != "faq" else "pages with an embedded video" if t == "VideoObject" else "all pages below the home page" if t == "BreadcrumbList" else p["page_type"])
                missing[key]["pages"].append(p)
                missing[key]["why"] = why
    sev_of = {"Product": "high", "LocalBusiness": "high", "Organization": "medium", "Article": "medium", "FAQPage": "medium", "BreadcrumbList": "low", "WebSite": "low", "Service": "low", "VideoObject": "medium", "Event": "medium"}
    schema_missing = []
    for (t, ptype), v in sorted(missing.items(), key=lambda kv: ({"high": 0, "medium": 1, "low": 2}[sev_of.get(kv[0][0], "low")], -len(kv[1]["pages"]))):
        sample = sorted(v["pages"], key=lambda p: -(p["inlinks"] or 0))[0]
        rec = dict(sample["facts"], url=sample["url"], h1=sample["h1"], title=sample["title"], meta_description=sample["meta_description"], text_excerpt=sample["text_excerpt"], image_samples=sample["image_samples"])
        jsonld = build_jsonld(t, rec, brand, root)
        schema_missing.append({"type": t, "page_type": ptype, "why": v["why"], "jsonld": jsonld, "pages": len(v["pages"]), "sample_url": sample["url"], "urls": [p["url"] for p in v["pages"]][:25],
                               "template": _tpl(v["pages"]), "placeholders": placeholders(jsonld), "severity": sev_of.get(t, "low")})
        R.add("schema_missing:%s:%s" % (t, ptype), S, "%s markup on %s" % (t, ptype if ptype.startswith(("all", "pages")) else "%s pages" % ptype), "fail" if sev_of.get(t) in ("high", "medium") else "warn", sev_of.get(t, "low"), pages=v["pages"], why=v["why"],
              fix="Add this JSON-LD to the template, filled per page from the page's own data (shown here for %s). Every value starting with “REPLACE:” must be replaced with the true value or the property removed — never ship a placeholder, an invented price or an invented rating. %s\n\n%s" % (sample["url"], plat.how(cms, "schema"), jsonld),
              effort={"Product": 4, "LocalBusiness": 4, "Article": 3, "FAQPage": 2, "Organization": 1.5, "WebSite": 1, "BreadcrumbList": 2, "Service": 2, "VideoObject": 3, "Event": 3}.get(t, 2), risk="low")
    if idx and not missing:
        R.add("schema_missing", S, "Each page type carries the schema it should", "pass", "medium")
    for t in ("Organization", "WebSite", "BreadcrumbList", "Product", "Article", "FAQPage", "LocalBusiness", "Service"):
        have = [p for p in idx if has_type(p["schema_types"], t)]
        if have and not any(k[0] == t for k in missing):
            R.add("schema_have:" + t, S, "%s markup is in place" % t, "pass", sev_of.get(t, "low"), note="On %d page(s)." % len(have))

    # ───────────────────────── Code & templates ─────────────────────────
    if ok:
        no_title = [p for p in ok if not p["title"]]
        multi_title = [p for p in ok if (p["facts"].get("title_count") or 0) > 1]
        R.add("title_tag", K, "Every page has exactly one <title>", "fail" if no_title or multi_title else "pass", "high", pages=no_title + multi_title, why="The title is the strongest on-page relevance signal and the headline of the search result; a missing or duplicated tag leaves the engine to invent one.",
              fix="Print one <title> in the <head> of these templates. " + plat.how(cms, "meta"), effort=1)
        no_h1 = [p for p in idx if (p["facts"].get("h1_count") or (1 if p["h1"] else 0)) == 0]
        multi_h1 = [p for p in idx if (p["facts"].get("h1_count") or 0) > 1]
        R.add("h1", K, "Every indexable page has one H1", "warn" if no_h1 or multi_h1 else "pass", "medium" if no_h1 else "low", pages=no_h1 + multi_h1,
              why="%d page(s) have no H1 and %d have more than one. The H1 tells engines and screen-reader users what the page is about." % (len(no_h1), len(multi_h1)),
              fix="In the template make the page's main heading the only <h1>; demote the others to <h2>. %s%s" % ("No H1: %s. " % ", ".join(_u(p) for p in no_h1[:6]) if no_h1 else "", "Several H1s: %s." % ", ".join(_u(p) for p in multi_h1[:6]) if multi_h1 else ""), effort=1)
        skips = [p for p in idx if (p["facts"].get("heading_skips") or 0) > 0]
        R.add("headings", K, "Heading levels do not skip (H1 → H2 → H3)", "warn" if len(skips) > 0.2 * len(idx) else "pass", "low", pages=skips if len(skips) > 0.2 * len(idx) else [], why="Skipped levels (an H4 directly under an H2) break the outline that engines and assistive technology read.",
              fix="Use heading tags for structure, not for font size: fix the heading levels in the affected template components and style with CSS classes.", effort=2)
        no_lang = [p for p in ok if not p["facts"].get("lang")]
        R.add("lang", K, "The <html> tag declares the language", "warn" if no_lang else "pass", "low", pages=no_lang, why="The lang attribute helps engines and screen readers choose the right language, and it is the base for hreflang.",
              fix="Add the language to the root tag of the layout, e.g. `<html lang=\"en-IN\">`.", effort=0.25)
        no_doc = [p for p in ok if p["facts"].get("doctype") is False or p["facts"].get("charset") is False]
        R.add("doctype", K, "Pages declare a doctype and character set", "warn" if no_doc else "pass", "low", pages=no_doc, why="Without `<!doctype html>` browsers fall into quirks mode; without a charset special characters can be mis-read.",
              fix="Start every document with `<!doctype html>` and put `<meta charset=\"utf-8\">` first in the <head>.", effort=0.25)
        dup_head = [p for p in ok if (p["facts"].get("desc_count") or 0) > 1 or (p["facts"].get("canonical_count") or 0) > 1]
        R.add("head_dupes", K, "No duplicated head tags (description, canonical)", "fail" if dup_head else "pass", "medium", pages=dup_head, why="Two description or canonical tags usually mean the theme and a plugin both print one; engines may use either or neither.",
              fix="Remove the second source so each tag is printed once. " + plat.how(cms, "meta"), effort=1)
        imgs = sum(p["images"] or 0 for p in ok)
        miss = sum(p["images_missing_alt"] or 0 for p in ok)
        if imgs:
            share = safe_div(miss, imgs)
            pp = sorted([p for p in ok if (p["images_missing_alt"] or 0) > 0], key=lambda p: -(p["images_missing_alt"] or 0))
            R.add("alt", K, "Images have alt text", "fail" if (share or 0) > 0.3 else "warn" if miss else "pass", "medium", pages=pp, why="%d of %d images (%.0f%%) have no alt text. Alt text is how image search and screen-reader users understand a picture." % (miss, imgs, 100 * (share or 0)),
                  fix="Add a descriptive alt attribute to each content image (the on-page agent supplies the alt text per image); use alt=\"\" only for purely decorative images. Make the alt field required in the CMS image component.", effort=max(1, round(miss * 0.05, 1)), measured=share)
        deepish = [p for p in idx if (p["depth"] or 0) >= 2 and not p["facts"].get("breadcrumb")]
        cand = [p for p in idx if (p["depth"] or 0) >= 2]
        if cand:
            R.add("breadcrumb", K, "Deep pages show a breadcrumb trail", "warn" if len(deepish) > 0.5 * len(cand) else "pass", "low", pages=deepish if len(deepish) > 0.5 * len(cand) else [], why="Breadcrumbs give every deep page links back up the hierarchy and show engines where the page belongs.",
                  fix="Add a breadcrumb component (Home › Section › Page) to these templates with plain links, and mark it up with BreadcrumbList (JSON-LD in the schema section).", effort=3)
        no_og = [p for p in idx if not (p["facts"].get("og") or {}).get("title")]
        R.add("og", K, "Open Graph tags are present", "warn" if len(no_og) > 0.2 * max(1, len(idx)) else "pass", "low", pages=no_og if len(no_og) > 0.2 * max(1, len(idx)) else [], why="Open Graph tags decide how a shared link looks on WhatsApp, LinkedIn and in some AI answers; without them the preview is empty or wrong.",
              fix="Print og:title, og:description, og:image (1200×630) and og:url in the <head> of these templates. " + plat.how(cms, "meta"), effort=1.5)
        generic = sum(p["facts"].get("generic_anchors") or 0 for p in ok)
        gp = [p for p in ok if (p["facts"].get("generic_anchors") or 0) > 0]
        R.add("anchors", K, "Internal links use descriptive anchor text", "warn" if generic else "pass", "low", pages=gp, why="%d internal link(s) use “click here”, “read more” or similar. Anchor text tells engines what the linked page is about." % generic,
              fix="Rewrite these anchors to name the destination (the architecture agent's link list gives the anchor for each target).", effort=max(0.5, round(generic * 0.1, 1)))
        hl = [p for p in ok if p["hreflang"]]
        if hl:
            bad = [p for p in hl if any(not re.match(r"^(x-default|[a-z]{2,3}(-[A-Za-z]{2,4})?(-[A-Z]{2}|-\d{3})?)$", h.get("lang") or "") for h in p["hreflang"]) or not any((h.get("href") or "").rstrip("/") == p["url"].rstrip("/") for h in p["hreflang"])]
            R.add("hreflang", K, "hreflang tags are valid and self-referencing", "fail" if bad else "pass", "medium", pages=bad, why="An hreflang set that has an invalid code or does not include the page itself is ignored.",
                  fix="Use ISO 639-1 language and ISO 3166-1 region codes (en-IN, not en_IN) and include a self-referencing entry on every page (details in the international agent).", effort=2)

    # ───────────────────────── Platform ─────────────────────────
    know = plat.knowledge(cms)
    if ok:
        R.add("platform_id", PL, "The platform is identified", "pass" if cms else "warn", "low", note="%s — %s." % (cms, pf["detected_by"]) if cms else "", why="No known CMS or framework signature was found, so platform-specific advice is generic.",
              fix="Confirm the CMS / framework in the brief so the fixes can name the exact plugin, setting or template.", effort=0.25, template="")
        if cms in plat.JS_FRAMEWORKS:
            high = [r for r in js_rows if r["risk"] == "high"]
            if rendered:
                R.add("platform_ssr", PL, "%s routes are server-rendered" % cms, "fail" if high else "pass", "high", urls=[r["sample_url"] for r in high], template=", ".join(r["template"] for r in high),
                      why="%s can render on the server or in the browser per route. These routes send an almost empty HTML shell and build the page in the browser." % cms, fix=plat.how(cms, "js"), effort=12, risk="medium",
                      note="All %d rendered templates deliver their content in the server HTML." % len(rendered) if not high else "")
            else:
                R.add("platform_ssr", PL, "%s routes are server-rendered" % cms, "na", note="Not assessed — no page was rendered in a browser.")
            nb = [g for g in robots.get("groups") or [] if any(re.match(r"^/(_next|_nuxt|static)/?", d or "") for d in g.get("disallow") or [])]
            R.add("platform_assets", PL, "Framework asset folders are crawlable", "fail" if nb else "pass", "high", urls=[root + "/robots.txt"] if nb else [], why="Engines must fetch the framework's JavaScript and CSS to render the page; blocking the asset folder makes rendered content invisible.",
                  fix="Remove the Disallow rule for /_next/ (or /_nuxt/, /static/) from robots.txt.", effort=0.25, template="")
        if cms == "WordPress":
            arch = [p for p in idx if re.search(r"/(tag|author)/|/\d{4}/\d{2}/|[?&](p|attachment_id)=\d+", p["url"])]
            R.add("platform_wp_archives", PL, "WordPress archive and attachment URLs are kept out of the index", "warn" if arch else "pass", "medium", pages=arch, why="Tag, author, date and attachment archives duplicate post content under thin URLs.",
                  fix="In the SEO plugin set tag, author, date archives and media attachment pages to noindex (or redirect attachments to the file / parent post).", effort=1)
        if cms == "Shopify":
            coll = [p for p in ok if re.search(r"/collections/[^/]+/products/", p["url"])]
            bad = [p for p in coll if p["facts"].get("canonical_self") is not False]
            R.add("platform_shopify_dupes", PL, "Shopify collection-path product URLs canonicalise to /products/", "fail" if bad else "pass", "medium", pages=bad, why="Shopify serves each product under every collection path; without the canonical these are duplicates.",
                  fix="In the theme's product-card snippet link to `{{ product.url }}` without the `within: collection` filter, and keep the default canonical in theme.liquid.", effort=1.5)
        if pf.get("matches_brief") is False:
            R.add("platform_brief", PL, "The detected platform matches the brief", "warn", "low", note="", why="The brief says “%s” but the crawl shows %s (%s). Platform advice follows what the crawl shows." % (inp.get("cms_brief"), cms, pf["detected_by"]),
                  fix="Confirm which is right in the brief form (Platform and capacity).", effort=0.1, template="")

    # ───────────────────────── scores, directives, competitors ─────────────────────────
    checks = R.checks
    areas = []
    for a in AREAS:
        cs = [c for c in checks if c["area"] == a and c["status"] != "na"]
        tot = sum(SEV_W[c["severity"]] for c in cs)
        got = sum(SEV_W[c["severity"]] * (1 if c["status"] == "pass" else 0.5 if c["status"] == "warn" else 0) for c in cs)
        areas.append({"area": a, "score": round(100 * got / tot) if tot else None, "pass": len([c for c in cs if c["status"] == "pass"]), "warn": len([c for c in cs if c["status"] == "warn"]),
                      "fail": len([c for c in cs if c["status"] == "fail"]), "not_assessed": len([c for c in checks if c["area"] == a and c["status"] == "na"])})
    scored = [(x["score"], AREA_WEIGHT[x["area"]]) for x in areas if x["score"] is not None]
    score = round(sum(s * w for s, w in scored) / sum(w for _s, w in scored)) if scored else None
    order = {"critical": 0, "high": 1, "medium": 2, "low": 3}
    area_order = {C: 0, J: 1, P: 2, S: 3, K: 4, PL: 5}  # what stops crawling and rendering comes before markup and hygiene
    issues = sorted([c for c in checks if c["status"] in ("fail", "warn")], key=lambda c: (order[c["severity"]], 0 if c["status"] == "fail" else 1, area_order[c["area"]], -c["urls_affected"]))
    for i, c in enumerate(issues):
        c["id"] = "TI-%03d" % (i + 1)
    wins = [{"area": c["area"], "title": c["check"], "note": c.get("note") or ""} for c in checks if c["status"] == "pass"]
    not_assessed = [{"area": c["area"], "check": c["check"], "why": c.get("note") or ""} for c in checks if c["status"] == "na"]
    directives = []
    for d in inp.get("directives") or []:
        text = d if isinstance(d, str) else (d.get("directive") or d.get("text") or d.get("title") or "") if isinstance(d, dict) else ""
        if not text:
            continue
        hit = next(((area, keys) for rx, area, keys in DIRECTIVE_MAP if re.search(rx, text, re.I)), None)
        if not hit:
            directives.append({"directive": text[:300], "area": None, "status": "not mapped", "checks": []})
            continue
        cs = [c for c in checks if c["area"] == hit[0] and any(c["key"].startswith(k) for k in hit[1])]
        live = [c for c in cs if c["status"] != "na"]
        st = "not assessed" if not live else "fail" if any(c["status"] == "fail" for c in live) else "warn" if any(c["status"] == "warn" for c in live) else "pass"
        directives.append({"directive": text[:300], "area": hit[0], "status": st, "checks": [{"check": c["check"], "status": c["status"]} for c in cs][:8]})

    vs = []
    if comp and idx:
        def share(ps, fn):
            return safe_div(len([p for p in ps if fn(p)]), len(ps))
        by_dom = defaultdict(list)
        for p in comp:
            by_dom[p["site"]].append(p)
        content = [p for p in idx if p["page_type"] in ("product", "category", "article", "service", "faq", "location")] or idx
        metrics = [
            ("Pages with a meta description", "%", lambda ps: share(ps, lambda p: bool(p["meta_description"])), True),
            ("Pages with valid structured data", "%", lambda ps: share(ps, lambda p: bool(p["schema_types"]) and not any(e.get("severity") == "error" for e in p["schema_errors"])), True),
            ("Schema types per page (median)", "count", lambda ps: _med([len(set(p["schema_types"]) - {"ListItem", "Question", "Answer", "Person", "Offer", "ImageObject"}) for p in ps]), True),
            ("Words per page (median)", "count", lambda ps: _med([p["word_count"] for p in ps]), True),
            ("Images with alt text", "%", lambda ps: safe_div(sum((p["images"] or 0) - (p["images_missing_alt"] or 0) for p in ps), sum(p["images"] or 0 for p in ps)), True),
            ("HTML response time (median, crawl)", "ms", lambda ps: _med([p["load_ms"] for p in ps]), False),
            ("Pages with a canonical tag", "%", lambda ps: share(ps, lambda p: bool(p["canonical"])), True),
        ]
        for label, unit, fn, higher_better in metrics:
            b = fn(content)
            doms = {d: fn(ps) for d, ps in by_dom.items()}
            vals = [v for v in doms.values() if v is not None]
            m = _med(vals)
            verdict = None
            if b is not None and m is not None:
                tol = 0.05 * max(abs(m), 1e-9)
                verdict = "level" if abs(b - m) <= tol else ("ahead" if (b > m) == higher_better else "behind")
            vs.append({"check": label, "unit": unit, "brand": b, "competitor_median": m, "by_domain": doms, "verdict": verdict, "basis": "crawl", "brand_pages": len(content), "competitor_pages": len(comp)})

    cwv_out = {"field": cwv.get("field"), "lab": rows, "source": cwv.get("source"), "basis": cwv.get("basis"), "note": cwv.get("note")}
    tpl_table = []
    for t, n in Counter(p["template"] for p in ok if p["template"]).most_common(25):
        ps = [p for p in ok if p["template"] == t]
        tpl_table.append({"template": t, "pages": n, "page_type": Counter(p["page_type"] for p in ps).most_common(1)[0][0], "sample_url": sorted(ps, key=lambda p: -(p["inlinks"] or 0))[0]["url"],
                          "issues": len([c for c in issues if t in (c.get("template") or "")]), "median_words": _med([p["word_count"] for p in ps]), "median_ms": _med([p["load_ms"] for p in ps])})
    for c in checks:
        c.pop("key", None)
    return {
        "score": score, "areas": areas, "issues": issues, "wins": wins, "not_assessed": not_assessed,
        "schema": {"found": [{"type": t, "pages": n} for t, n in found.most_common(30) if t not in ("ListItem", "Question", "Answer")], "missing": schema_missing, "errors": errors_out},
        "js": {"templates": js_rows, "rendered": len(rendered), "note": None if rendered else (summary.get("render_error") or "No page was rendered in a browser.")},
        "cwv": cwv_out,
        "platform": {"cms": cms, "detected_by": pf["detected_by"], "limits": know["limits"], "suggestions": [], "signs": pf["all_signs"], "matches_brief": pf.get("matches_brief"), "brief_cms": inp.get("cms_brief") or None, "server": pf.get("server"),
                     "how": {k: plat.how(cms, k) for k in ("meta", "schema", "sitemap", "robots", "redirect", "js", "perf", "template")}},
        "vs_competitors": vs, "directives": directives, "templates": tpl_table,
        "crawl": {"pages": len(own), "html_pages": len(ok), "indexable": len(idx), "rendered": len(rendered), "method": summary.get("method"), "capped": bool(summary.get("capped")), "max_pages": summary.get("max_pages"),
                  "status": summary.get("status") or dict(Counter("%dxx" % ((p["status"] or 0) // 100) if p["status"] else "failed" for p in own)), "redirects": len([p for p in own if p["redirect_to"]]),
                  "orphans": len(orph), "max_depth": summary.get("max_depth"), "competitor_pages": len(comp), "sitemap_urls": site.get("sitemap_url_count"), "robots_status": rs, "elapsed_s": summary.get("elapsed_s")},
        "counts": {"critical": len([c for c in issues if c["severity"] == "critical"]), "high": len([c for c in issues if c["severity"] == "high"]), "medium": len([c for c in issues if c["severity"] == "medium"]),
                   "low": len([c for c in issues if c["severity"] == "low"]), "effort_hours": round(sum(c["effort_hours"] or 0 for c in issues), 1)},
    }
