"""Competitor intelligence.

    competitor_scan     {competitors:[{name,url}], geography?, months?, apify_token?, demo?, selenium?, max_pages?, max_ads?}
                        → {competitors:[{name,url,site}], ads:[rows], coverage:{sources[],gaps[]}, window}
    competitor_analyze  {ads:[rows], competitors:[{name,url,site?}], own?, currency?, window?, today?}
                        → pandas analysis (see analyze.py)

Sources per competitor, cheapest first:
  • own Scrapy crawl of their site (positioning, offers, landing pages, ad-platform tags)       — always
  • Meta Ad Library + Google Ads Transparency Center via Apify actors                          — with a token
  • the same two sites through headless Chrome, best effort                                     — without a token
Whatever is not obtained becomes a line in coverage.gaps. Nothing is filled in.
"""
import datetime
import json
import os
import re
import threading

from pcm.util import log

HERE = os.path.dirname(os.path.abspath(__file__))
FIXTURES = os.path.join(HERE, "fixtures")
OFFER_RX = re.compile(r"(offer|discount|cashback|% off|\boff\b|free\b|emi\b|exchange|bonus|save\b|subsid|warranty|₹|rs\.?\s?\d|\$\d)", re.I)


def site_summary(name, url, pages):
    """A competitor's site in literal facts: positioning lines, offers quoted from the page, landing pages, ad tags."""
    from pcm.crawl.facts import merge_tracking
    from pcm.crawl.parse import TAG_PLATFORM
    pages = [p for p in pages if p.get("status") == 200]
    if not pages:
        return {"pages_crawled": 0}
    core, other, _ = merge_tracking(pages)
    tags = sorted([k for k, v in core.items() if v is not None] + [o["name"] for o in other])
    home = pages[0]
    offers = []
    for p in pages:
        for sent in re.split(r"(?<=[.!?])\s+", p.get("text") or ""):
            s = sent.strip()
            if 25 <= len(s) <= 200 and OFFER_RX.search(s) and re.search(r"\d", s) and s not in offers:
                offers.append(s)
            if len(offers) >= 6:
                break
        if len(offers) >= 6:
            break
    landing = [{"url": p["url"], "kind": p["kind"], "title": p["title"][:100], "form_fields": max([f["field_count"] for f in p["forms"] if f["kind"] in ("lead", "signup")] or [0])}
               for p in pages if p["kind"] in ("lead", "pricing", "checkout") or any(f["kind"] in ("lead", "signup") for f in p["forms"])][:6]
    ctas = []
    for p in pages:
        for c in p["ctas"]:
            if c["text"] not in ctas and len(ctas) < 8:
                ctas.append(c["text"])
    prices = []
    for p in pages:
        for pr in p["prices"]:
            if len(prices) < 6 and pr["text"] not in prices:
                prices.append(pr["text"])
    return {"pages_crawled": len(pages), "title": home["title"], "meta_description": home["meta_description"], "h1": home["h1"][:2], "h2": home["h2"][:6],
            "offers": offers, "landing_pages": landing, "ctas": ctas, "prices": prices, "tags": tags,
            "platforms_tagged": sorted({TAG_PLATFORM[t] for t in tags if t in TAG_PLATFORM}),
            "tag_note": "A tag shows the site can track and retarget on that platform; it is not proof of current spend." + (" Tags inside Google Tag Manager are invisible to a crawl." if "gtm" in tags else "")}


def demo_rows(today=None):
    """The bundled synthetic ads, re-dated relative to today so they always sit in the 6-month window."""
    today = today or datetime.date.today()
    with open(os.path.join(FIXTURES, "demo_ads.json"), encoding="utf-8") as f:
        fx = json.load(f)
    rows = []
    for a in fx["ads"]:
        first = today - datetime.timedelta(days=int(a["start_days_ago"]))
        active = a.get("end_days_ago") is None
        last = None if active else today - datetime.timedelta(days=int(a["end_days_ago"]))
        rows.append({"competitor": a["competitor"], "platform": a["platform"], "medium": a["medium"], "ad_id": a["ad_id"], "first_seen": first.isoformat(),
                     "last_seen": last.isoformat() if last else None, "active": active, "format": a["format"], "headline": a["headline"], "body": a["body"], "cta": a["cta"],
                     "landing_url": a["landing_url"], "spend_low": None, "spend_high": None, "impressions_low": None, "impressions_high": None,
                     "basis": "observed", "source": "demo", "raw": {"synthetic": True, "note": fx["note"]}})
    return rows


def competitor_scan(inp):
    from pcm.competitors import sources as S
    comps = [c for c in (inp.get("competitors") or []) if c.get("name")]
    months = int(inp.get("months") or 6)
    today = datetime.date.today()
    since = (today - datetime.timedelta(days=int(round(months * 30.44)))).isoformat()
    until = today.isoformat()
    # The brief's own campaign period, when it has one that has started: competitors are read for exactly those dates.
    if re.match(r"\d{4}-\d{2}-\d{2}$", str(inp.get("from") or "")) and str(inp["from"]) <= until:
        since = str(inp["from"])
        if re.match(r"\d{4}-\d{2}-\d{2}$", str(inp.get("to") or "")) and since <= str(inp["to"]) < until:
            until = str(inp["to"])
        months = max(1, int(round((datetime.date.fromisoformat(until) - datetime.date.fromisoformat(since)).days / 30.44)))
    window = {"from": since, "to": until}
    coverage = {"sources": [], "gaps": []}
    if until < today.isoformat():
        coverage["gaps"].append("The period read (%s to %s) is in the past. For ordinary commercial advertisers outside the EU the Meta Ad Library generally lists only ads that are still running, so Meta ads that ran in the period and have since ended may be missing — the Meta counts are a floor for the period." % (since, until))
    if not comps:
        coverage["gaps"].append("The brief names no competitors — nothing was scanned.")
        return {"competitors": [], "ads": [], "coverage": coverage, "window": window}

    if inp.get("demo"):
        from pcm.crawl import load_fixture_pages, FIXTURES as CF
        with open(os.path.join(CF, "voltra", "manifest.json"), encoding="utf-8") as f:
            man = json.load(f)
        rows = demo_rows(today)
        log("Demo brand: using the bundled synthetic competitor ads (%d rows, source “demo”) instead of scanning ad libraries" % len(rows))
        out = []
        for c in comps:
            entries = (man.get("peers") or {}).get(c["name"])
            site = site_summary(c["name"], c.get("url") or "", load_fixture_pages(entries, os.path.join(CF, "voltra"))) if entries else {"pages_crawled": 0}
            site["source"] = "demo"
            out.append({"name": c["name"], "url": c.get("url") or "", "site": site})
            k = sum(1 for r in rows if r["competitor"] == c["name"])
            coverage["sources"].append({"competitor": c["name"], "source": "demo fixture", "method": "synthetic", "ads": k, "note": "Synthetic demo data — not this company's real advertising."})
        known = {c["name"] for c in comps}
        rows = [r for r in rows if r["competitor"] in known]
        coverage["gaps"].append("Demo mode: these ads are synthetic illustrations. No ad library was read.")
        return {"competitors": out, "ads": rows, "coverage": coverage, "window": window, "is_demo": True}

    token = inp.get("apify_token") or None
    country = S.country_code(inp.get("geography"))
    max_ads = int(inp.get("max_ads") or 500)
    use_selenium = inp.get("selenium", True)
    if not country:
        coverage["gaps"].append("Could not map the brief's geography to a country — ad libraries were searched across all countries, so some ads may be from other markets.")

    # 1) site crawls, in parallel (one Scrapy process each)
    from pcm.crawl import crawl_site
    sites = {}

    def site_job(c):
        u = c.get("url") or ""
        if not u:
            sites[c["name"]] = (None, ["%s: no website URL in the brief." % c["name"]])
            return
        u = u if u.startswith(("http://", "https://")) else "https://" + u
        r = crawl_site([u], max_pages=int(inp.get("max_pages") or 10), budget_s=40, label=c["name"], selenium=False)
        sites[c["name"]] = (r, r["gaps"])
    th = [threading.Thread(target=site_job, args=(c,), daemon=True) for c in comps]
    for t in th:
        t.start()

    # 2) ad libraries
    ads, lock = [], threading.Lock()

    def note(comp, source, method, n, msg):
        with lock:
            coverage["sources"].append({"competitor": comp, "source": source, "method": method, "ads": n, "note": msg})

    def gap(msg):
        with lock:
            coverage["gaps"].append(msg)

    if token:
        from pcm.crawl.apify import MAX_PARALLEL, seconds_left
        log("Reading Meta Ad Library and Google Ads Transparency Center through Apify for %d competitors (last %d months, up to %d Apify runs at a time)" % (len(comps), months, MAX_PARALLEL))

        by_name = dict(zip([c["name"] for c in comps], th))

        def meta_job(c):
            try:
                # The competitor's own Facebook Page is found on its website, so wait (briefly) for that crawl.
                by_name[c["name"]].join(timeout=75)
                site = (sites.get(c["name"]) or (None, None))[0]
                pages = S.facebook_pages((site or {}).get("pages"), c["name"], [c.get("facebook")] if c.get("facebook") else None)
                rows, msg, st = S.meta_via_apify(token, c["name"], country, since, max_ads, pages, until)
                with lock:
                    ads.extend(rows)
                    coverage.setdefault("meta", {})[c["name"]] = st
                note(c["name"], "Meta Ad Library", "apify:" + S.META_ACTOR, len(rows), msg)
                log("%s: Meta Ad Library → %d ads (%s)" % (c["name"], len(rows), msg[:160]))
                if st.get("capped"):
                    gap("%s: more Meta ads exist than the %d-a-page limit of this scan — counts for it are a floor, not the total." % (c["name"], max_ads))
                if not pages:
                    gap("%s: its own Facebook Page was not identified, so Meta ads were found by keyword only — add the Page URL to the brief for a complete read." % c["name"])
                if not rows:
                    gap("%s: Meta Ad Library returned no ads from a page with that name in the last %d months." % (c["name"], months))
            except Exception as e:
                gap("%s: Meta Ad Library not read — %s." % (c["name"], e))

        def google_job(c):
            dom = S.domain_of(c.get("url") or "")
            if not dom:
                gap("%s: no website domain in the brief — Google ads were searched by advertiser name only." % c["name"])
            try:
                rows, msg = S.google_via_apify(token, c["name"], dom, country, since, until, max_ads)
                with lock:
                    ads.extend(rows)
                note(c["name"], "Google Ads Transparency Center", "apify:" + S.GOOGLE_ACTOR, len(rows), msg)
                log("%s: Google Ads Transparency → %d creatives" % (c["name"], len(rows)))
                if not rows:
                    gap("%s: Google Ads Transparency Center lists no creatives for %s in the last %d months." % (c["name"], dom or c["name"], months))
            except Exception as e:
                gap("%s: Google Ads Transparency Center not read — %s." % (c["name"], e))
        # Every read starts now; pcm.crawl.apify lets only MAX_PARALLEL Apify runs go at once and none past this step's time limit.
        jobs = [threading.Thread(target=f, args=(c,), daemon=True) for c in comps for f in (meta_job, google_job)]
        for t in jobs:
            t.start()
        for t in jobs:
            left = seconds_left()
            t.join(timeout=max(1, left - 30) if left is not None else 2 * S._run_s(max_ads) * 2 + 300)
    elif use_selenium:
        log("No Apify token — trying the public ad libraries in headless Chrome (best effort; these pages resist automation)")
        from pcm.crawl.render import open_driver
        driver, err = open_driver(page_timeout=30)
        if not driver:
            gap("Meta Ad Library and Google Ads Transparency Center were not read — %s. Add an Apify token in Settings → Keys for reliable coverage." % err)
        else:
            try:
                try:
                    driver.set_script_timeout(15)
                except Exception:
                    pass
                import time as _time
                # Hard ceiling for the whole browser path: it is best-effort, and must never hold the build up.
                browser_deadline = _time.time() + float(inp.get("browser_budget_s") or 240)
                for ci, c in enumerate(comps):
                    if _time.time() > browser_deadline:
                        left = [x["name"] for x in comps[ci:]]
                        gap("Ad libraries not read for %s — the browser time limit for this step was reached. Add an Apify token in Settings → Keys to cover every competitor." % ", ".join(left))
                        log("Browser time limit reached — skipping the ad libraries for %d competitor(s)" % len(left))
                        break
                    rows, why = S.meta_via_selenium(driver, c["name"], country, since)
                    ads.extend(rows)
                    if rows:
                        note(c["name"], "Meta Ad Library", "selenium", len(rows), "Read from the public results page; formats, placements and landing URLs are not available this way.")
                    else:
                        gap("%s: Meta Ad Library not read — %s." % (c["name"], why))
                    log("%s: Meta Ad Library (browser) → %d ads" % (c["name"], len(rows)))
                    dom = S.domain_of(c.get("url") or "")
                    if not dom:
                        gap("%s: Google Ads Transparency not searched — no website domain in the brief." % c["name"])
                        continue
                    rows, why = S.google_via_selenium(driver, c["name"], dom, country)
                    ads.extend(rows)
                    if rows:
                        undated = sum(1 for r in rows if not r["first_seen"])
                        note(c["name"], "Google Ads Transparency Center", "selenium", len(rows), "Creative ids read from the results grid; %d of %d have no run dates (only the first few detail pages are opened) and ad copy is not available this way." % (undated, len(rows)))
                    else:
                        gap("%s: Google Ads Transparency Center not read — %s." % (c["name"], why))
                    log("%s: Google Ads Transparency (browser) → %d creatives" % (c["name"], len(rows)))
            finally:
                try:
                    driver.quit()
                except Exception:
                    pass
            gap("Ad libraries were read without Apify: coverage is partial (no placements, formats or landing pages for Meta; little copy or dating for Google). Add an Apify token for full rows.")
    else:
        gap("Ad libraries were not read (no Apify token and the browser path is switched off).")

    for t in th:
        t.join(timeout=90)
    out = []
    for c in comps:
        r, gaps = sites.get(c["name"], (None, ["%s: site crawl did not finish in time." % c["name"]]))
        site = site_summary(c["name"], c.get("url") or "", r["pages"]) if r else {"pages_crawled": 0}
        if r:
            coverage["sources"].append({"competitor": c["name"], "source": c.get("url") or "", "method": r["method"], "ads": 0, "note": "%d site pages read" % len(r["pages"])})
        if not site.get("pages_crawled"):
            coverage["gaps"].extend(gaps or ["%s: website could not be read." % c["name"]])
        out.append({"name": c["name"], "url": c.get("url") or "", "site": site})
    coverage["gaps"].append("Platforms with no public ad library for commercial ads (LinkedIn outside its own Ad Library, programmatic / DV360, CTV, affiliates, WhatsApp, marketplaces) are not covered — only site tags hint at them.")
    # one row per (competitor, platform, ad id)
    seen, uniq = set(), []
    for r in ads:
        k = (r["competitor"], r["platform"], r["ad_id"] or id(r))
        if k not in seen:
            seen.add(k)
            uniq.append(r)
    log("Scan finished: %d ad rows from %d source reads; %d gaps recorded" % (len(uniq), len([s for s in coverage["sources"] if s["ads"]]), len(coverage["gaps"])))
    return {"competitors": out, "ads": uniq, "coverage": coverage, "window": window, "is_demo": False, "country": country}


def competitor_analyze(inp):
    from pcm.competitors.analyze import analyze
    return analyze(inp)


COMMANDS = {"competitor_scan": competitor_scan, "competitor_analyze": competitor_analyze}
