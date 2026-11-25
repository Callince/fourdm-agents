"""International and multilingual audit (Agent 18) — runs only when more than one market is in scope.

    international_audit  {pages_csv, gsc_country_csv, countries[{name, code, language_code}], engines[], languages, brand_url}

Market structure is read from the crawl (folders, sub-domains, country domains, hreflang); Search Console clicks by
country are first-party. Nothing about a market is estimated here.
"""
import re
from collections import Counter
from urllib.parse import urlparse

CODE = re.compile(r"^(x-default|[a-z]{2,3}(-[A-Za-z]{4})?(-([A-Z]{2}|[a-z]{2}|\d{3}))?)$")
SEG = re.compile(r"^([a-z]{2})([-_]([a-z]{2}))?$", re.I)
NOT_MARKET = {"my", "us", "tv", "go", "id", "ai", "io", "me", "s1", "s2", "p", "c"}
ALPHA3 = {"IN": "IND", "US": "USA", "GB": "GBR", "AE": "ARE", "SG": "SGP", "AU": "AUS", "CA": "CAN", "DE": "DEU", "FR": "FRA", "SA": "SAU", "RU": "RUS", "CN": "CHN", "JP": "JPN"}
ENGINE_NOTES = {
    "yandex": "Yandex weighs the region set in Yandex Webmaster and behavioural signals heavily: register the site there, set the region per section, and publish Russian copy written for the market (not translated English).",
    "baidu": "Baidu favours Simplified Chinese pages on hosting that is fast from mainland China (an ICP licence is needed to host there), reads little JavaScript and ignores hreflang — use a separate section or domain with its own Baidu Webmaster verification.",
    "bing": "Bing reads the content-language meta tag and hreflang; submit each market section in Bing Webmaster Tools.",
    "yahoo": "Yahoo results are served by Bing in most markets (Yahoo! Japan uses Google) — no separate work beyond the engine behind it.",
}


def _audit(inp):
    from scm.util import log, safe_div
    from scm.sitecrawl.load import load_pages, read_csv
    from scm.sitecrawl.parse import registrable, bare_host

    pages = load_pages(inp.get("pages_csv"), keep=bool(inp.get("keep_csv")))
    own = [p for p in pages if p["is_own"] and p["status"] == 200 and not p["facts"].get("non_html")]
    by_url = {p["url"].rstrip("/"): p for p in pages if p["is_own"]}
    countries = inp.get("countries") or []
    brand_url = (inp.get("brand_url") or (own[0]["url"] if own else "")).rstrip("/")
    m0 = re.match(r"https?://[^/]+", brand_url)
    root = m0.group(0) if m0 else ""
    log("international: %d pages, %d market(s) in the brief" % (len(own), len(countries)))

    # ── structure today
    folders, subs, hosts = Counter(), Counter(), Counter()
    for p in own:
        u = urlparse(p["url"])
        hosts[u.netloc.lower()] += 1
        segs = [s for s in u.path.split("/") if s]
        if segs and SEG.match(segs[0]) and segs[0].lower() not in NOT_MARKET:
            folders[segs[0].lower()] += 1
        sub = bare_host(p["url"]).replace(registrable(p["url"]), "").strip(".")
        if sub and SEG.match(sub) and sub.lower() not in NOT_MARKET:
            subs[sub.lower()] += 1
    hl_pages = [p for p in own if p["hreflang"]]
    hl_langs = Counter((h.get("lang") or "").lower() for p in hl_pages for h in p["hreflang"])
    hl_domains = Counter(registrable(h["href"]) for p in hl_pages for h in p["hreflang"] if h.get("href"))
    cc = [d for d in hl_domains if brand_url and d != registrable(brand_url)]
    current = "country domains (separate domains per market)" if cc else "sub-domains per market" if subs else "folders per market" if folders else "one site, no market or language sections"
    langs_now = Counter((p["facts"].get("lang") or "(none)").lower() for p in own)

    # ── markets: first-party clicks by country
    g = read_csv(inp.get("gsc_country_csv"))
    by_c = {}
    if not g.empty and "country" in g.columns:
        import pandas as pd
        for c in ("clicks", "impressions"):
            g[c] = pd.to_numeric(g[c], errors="coerce").fillna(0.0)
        g["position"] = pd.to_numeric(g["position"], errors="coerce") if "position" in g.columns else float("nan")
        tot = float(g["clicks"].sum())
        for r in g.itertuples():
            by_c[str(r.country).upper()] = {"clicks": float(r.clicks), "impressions": float(r.impressions), "position": None if r.position != r.position else round(float(r.position), 1), "share": safe_div(float(r.clicks), tot)}
    markets = []
    for c in countries:
        code = (c.get("code") or "").upper()
        lang = (c.get("language_code") or "en").lower()
        st = by_c.get(code) or by_c.get(ALPHA3.get(code, ""))
        want = "%s-%s" % (lang, code.lower())
        sec = next((f for f in folders if f.replace("_", "-") in (want, code.lower(), lang)), None) or next((s for s in subs if s in (code.lower(), lang)), None)
        markets.append({"market": c.get("name"), "code": code, "language": lang, "hreflang_code": "%s-%s" % (lang, code), "clicks": st["clicks"] if st else None, "impressions": st["impressions"] if st else None,
                        "position": st["position"] if st else None, "share": st["share"] if st else None, "basis": "observed" if st else None, "has_section": bool(sec), "section": sec,
                        "has_hreflang": any(k in (want, lang) for k in hl_langs), "proposed_url": "%s/%s/" % (root, want)})
    known = set(m["code"] for m in markets) | set(ALPHA3.get(m["code"], "") for m in markets)
    other = sorted(((k, v) for k, v in by_c.items() if k not in known), key=lambda kv: -kv[1]["clicks"])[:8]

    # ── hreflang audit
    issues = []

    def add(issue, sev, urls, fix):
        issues.append({"issue": issue, "severity": sev, "pages": len(urls), "sample_urls": urls[:8], "fix": fix})

    def href(h):
        return (h.get("href") or "").rstrip("/")

    if not hl_pages:
        add("No hreflang tags anywhere on the site", "high", [p["url"] for p in own[:8]], "Once each market has its own URL, add a full hreflang set to every page (snippet in the plan), in the <head> or in the XML sitemap — one method only.")
    else:
        bad_code = [p["url"] for p in hl_pages if any(not CODE.match(h.get("lang") or "") for h in p["hreflang"])]
        if bad_code:
            add("Invalid hreflang codes", "high", bad_code, "Use ISO 639-1 language codes and optional ISO 3166-1 alpha-2 regions joined by a hyphen (en-IN, en-GB, de). “en_IN” and “en-UK” are invalid.")
        no_self = [p["url"] for p in hl_pages if not any(href(h) == p["url"].rstrip("/") for h in p["hreflang"])]
        if no_self:
            add("hreflang set does not include the page itself", "high", no_self, "Add a self-referencing entry: each page lists every version including its own URL.")
        no_ret = []
        for p in hl_pages:
            for h in p["hreflang"]:
                t = by_url.get(href(h))
                if t is not None and t is not p and t["status"] == 200 and not any(href(x) == p["url"].rstrip("/") for x in t["hreflang"]):
                    no_ret.append(p["url"])
                    break
        if no_ret:
            add("Missing return links (A points to B, B does not point back to A)", "high", no_ret, "hreflang only counts when it is reciprocal: add the missing entry on the other version, or generate every set from one shared table of equivalent URLs.")
        dead = [p["url"] for p in hl_pages if any((by_url.get(href(h)) or {}).get("status") not in (None, 200) or (by_url.get(href(h)) or {}).get("indexable") is False for h in p["hreflang"])]
        if dead:
            add("hreflang points at a redirect, an error or a non-indexable page", "medium", dead, "Point every hreflang URL at the final, indexable, self-canonical URL of that version.")
        no_xd = [p["url"] for p in hl_pages if not any((h.get("lang") or "").lower() == "x-default" for h in p["hreflang"])]
        if no_xd:
            add("No x-default entry", "low", no_xd, "Add hreflang=\"x-default\" pointing at the version shown to everyone else (the global page or a country selector).")
        mis = []
        for p in hl_pages:
            own_entry = [h for h in p["hreflang"] if href(h) == p["url"].rstrip("/") and (h.get("lang") or "").lower() != "x-default"]
            lang = (p["facts"].get("lang") or "").lower().split("-")[0]
            if own_entry and lang and not any((h.get("lang") or "").lower().split("-")[0] == lang for h in own_entry):
                mis.append(p["url"])
        if mis:
            add("<html lang> disagrees with the page's own hreflang", "medium", mis, "Make the lang attribute match the language of the page and of its self-referencing hreflang entry.")
        canon = [p["url"] for p in hl_pages if p["facts"].get("canonical_self") is False]
        if canon:
            add("Pages in an hreflang set canonicalise to another URL", "high", canon, "Each version must canonicalise to itself; a canonical to another market's page cancels the hreflang.")
        partial = [p["url"] for p in own if p["indexable"] and not p["hreflang"]]
        if partial:
            add("Only part of the site carries hreflang", "medium", partial, "Add the hreflang set to every indexable page that exists in more than one market.")
    no_lang = [p["url"] for p in own if not p["facts"].get("lang")]
    if no_lang:
        add("<html> has no lang attribute", "low", no_lang, "Set the language on the root tag of every market section, e.g. <html lang=\"en-IN\">.")

    # ── recommendation
    sections = ", ".join("/%s-%s/" % (m["language"], m["code"].lower()) for m in markets[:6])
    if current.startswith("country domains"):
        rec, why = "keep the country domains", "The site already runs on separate domains. Keep them, connect the versions with reciprocal hreflang and build links per domain — merging into one domain is a migration with its own risk."
    elif current.startswith("sub-domains"):
        rec, why = "keep sub-domains now; move to folders only in a planned rebuild", "Sub-domains work with hreflang but each one earns authority largely on its own. Folders on the main domain share it; change only with a full redirect map."
    else:
        rec, why = "folders per market on the main domain", "Folders (%s) inherit the main domain's authority, need no extra hosting or link building per market, and each can be targeted through hreflang and its own Search Console property. Country domains only pay off where a market expects a local domain or needs a separate engine (Baidu, Yandex)." % sections
    snippet = "\n".join('<link rel="alternate" hreflang="%s" href="%s" />' % (m["hreflang_code"], ("%s/%s/" % (root, m["section"])) if m["section"] in folders else m["proposed_url"]) for m in markets)
    if markets:
        snippet += '\n<link rel="alternate" hreflang="x-default" href="%s/" />' % root
    local = []
    for m in markets:
        notes = ["Research keywords for %s in %s separately — the same product is searched with different words, prices are in local currency and the competitors differ. Localise the portfolio; do not translate it." % (m["market"], m["language"])]
        if m["clicks"] is not None:
            notes.append("Search Console: %d clicks and %d impressions from %s in the last 90 days%s (first-party)." % (m["clicks"], m["impressions"], m["market"], ", %.0f%% of all clicks" % (100 * m["share"]) if m["share"] is not None else ""))
        else:
            notes.append("No Search Console rows for %s in the stored data — either no demand reaches the site from there yet, or the country split has not been pulled." % m["market"])
        if not m["has_section"]:
            notes.append("No section of the site is addressed to %s today; visitors there get the same pages as everyone else." % m["market"])
        local.append({"market": m["market"], "notes": notes})
    eng = [{"engine": e.get("engine"), "weight": e.get("weight"), "basis": e.get("basis") or "assumed", "note": ENGINE_NOTES.get(e.get("engine"))} for e in (inp.get("engines") or []) if e.get("engine") in ENGINE_NOTES and (e.get("weight") or 0) >= 0.03]
    plan = []
    if rec.startswith("folders") and len(markets) > 1 and not folders:
        plan.append({"title": "Create a section per market: %s" % sections, "detail": why, "kind": "structure", "effort_hours": 24 + 8 * len(markets),
                     "how_to": "1. Add the folders at the web root, one per market. 2. Publish the priority pages in each with local prices, currency, addresses and phone numbers. 3. Keep the current URLs for the home market or 301 them into its folder — never both. 4. Give every page a self-referencing canonical. 5. Add each folder as its own property in Search Console."})
    if markets:
        plan.append({"title": "Add reciprocal hreflang to every page that exists in more than one market", "detail": "%d of %d page(s) carry hreflang today; %d issue type(s) found." % (len(hl_pages), len(own), len(issues)), "kind": "hreflang", "effort_hours": 8,
                     "how_to": "Print this set in the <head> of the home page of every version (URLs of sections that do not exist yet are proposals), and the equivalent set on every other page, generated from one table of equivalent URLs:\n\n%s\n\nEvery version lists all versions including itself; every URL returns 200 and is self-canonical." % snippet})
    for i in issues:
        if i["severity"] in ("high", "medium") and not i["issue"].startswith("No hreflang tags"):
            plan.append({"title": "Fix: %s" % i["issue"], "detail": "%d page(s), e.g. %s" % (i["pages"], ", ".join(i["sample_urls"][:3])), "how_to": i["fix"], "effort_hours": 3, "kind": "hreflang"})
    for n, m in enumerate(markets[1:], 1):
        plan.append({"title": "Localise the keyword portfolio for %s (%s)" % (m["market"], m["language"]), "detail": local[n]["notes"][1], "kind": "localisation", "effort_hours": 16,
                     "how_to": "Run keyword research with the location set to %s and the language to %s; map each cluster to a page in %s; rewrite — do not machine-translate — titles, headings and copy; use local currency, units and examples." % (m["market"], m["language"], m["proposed_url"])})
    return {"in_scope": True, "markets": markets, "other_countries": [dict(country=k, **v) for k, v in other],
            "structure": {"current": current, "recommended": rec, "why": why, "languages": len(set(m["language"] for m in markets)),
                          "evidence": {"folders": dict(folders.most_common(10)), "subdomains": dict(subs.most_common(10)), "hosts": dict(hosts.most_common(6)), "hreflang_domains": dict(hl_domains.most_common(6)), "html_lang": dict(langs_now.most_common(6))}},
            "hreflang": {"found": len(hl_pages), "pages": len(own), "languages": [{"code": k, "pages": v} for k, v in hl_langs.most_common(20)], "issues": issues, "snippet": snippet},
            "localisation": local, "engines": eng, "plan": plan, "has_gsc_country": bool(by_c)}


COMMANDS = {"international_audit": _audit}
