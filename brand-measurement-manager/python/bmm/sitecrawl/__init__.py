"""Reading the brand's own site: what each page visitors land on is (type), what a visitor wants there (intent) and
what it is about (topic). The rows go to `site_pages`; content affinity and intent read them.

  sitecrawl_read   {urls[] | {site, paths[]}, max_pages=150, budget_s=180, selenium=true, brand_terms[]}
                   Scrapy first (bmm.fastcrawl: robots.txt obeyed, at most two requests a second to the host); Selenium
                   only for pages whose body is empty without rendering. A page that cannot be read is still typed, from
                   its URL, and its row says method = path_rules.
  sitecrawl_demo   {paths[]?}  — the demo brand's pages, built from bmm.demoworld without any network. The same parser,
                   typing rules and topic clustering run on generated HTML; rows say method = demo.
"""
from bmm.util import log

THIN_WORDS = 40          # a 200 page with fewer words than this is taken to need rendering
MAX_RENDER = 25          # pages opened in the browser at most (each takes seconds)


def _rows(pages, info, notes, gaps):
    keep = ("page_path", "url", "status", "title", "h1", "word_count", "page_type", "topic", "intent", "has_form", "has_price", "method")
    seen, rows = set(), []
    for p in pages:
        if p["page_path"] in seen:
            continue
        seen.add(p["page_path"])
        rows.append(dict((k, p.get(k)) for k in keep))
    counts = {}
    for r in rows:
        counts[r["page_type"]] = counts.get(r["page_type"], 0) + 1
    methods = {}
    for r in rows:
        methods[r["method"]] = methods.get(r["method"], 0) + 1
    return {"rows": rows, "topics": info, "types": counts, "methods": methods, "notes": notes, "gaps": gaps}


def _render(pages_thin, budget_s):
    """Open thin pages in headless Chrome and parse the rendered document. → (n rendered, reason it stopped or None)"""
    import time
    from bmm.fastcrawl import open_chrome, wait_rendered, host_turn, robots_allows
    from bmm.sitecrawl.parse import parse_html
    driver, why = open_chrome(page_timeout=20)
    if driver is None:
        return 0, why
    done, t0 = 0, time.time()
    try:
        for p in pages_thin[:MAX_RENDER]:
            if time.time() - t0 > budget_s:
                return done, "the time budget for rendering ran out"
            url = p.get("final_url") or p["url"]
            if not robots_allows(url):
                continue
            host_turn(url, 0.6)
            try:
                driver.get(url)
                wait_rendered(driver)
                html = driver.page_source
            except Exception:
                continue
            r = parse_html(html, p["url"], p.get("status") or 200)
            if (r.get("word_count") or 0) > (p.get("word_count") or 0):
                r["method"] = "selenium"
                r["final_url"] = url
                p.clear()
                p.update(r)
                done += 1
    finally:
        try:
            driver.quit()
        except Exception:
            pass
    return done, None


def read(inp):
    import time
    from bmm.fastcrawl import run_spider
    from bmm.sitecrawl.parse import by_path_only, norm_path
    from bmm.sitecrawl.topics import assign_topics
    t0 = time.time()
    urls = [u for u in (inp.get("urls") or []) if u]
    site = str(inp.get("site") or "").strip().rstrip("/")
    if site and "://" not in site:
        site = "https://" + site
    if not urls and site:
        seen = set()
        for p in inp.get("paths") or []:
            q = norm_path(p)
            if q in seen or q.startswith("/(") or "(not set)" in q or "(other)" in q:
                continue
            seen.add(q)
            urls.append(site + q)
    if not urls:
        raise ValueError("sitecrawl_read needs urls, or a site and the paths to read")
    max_pages = max(1, min(500, int(inp.get("max_pages") or 150)))
    budget = max(20, min(900, int(inp.get("budget_s") or 180)))
    notes, gaps = [], []
    if len(urls) > max_pages:
        notes.append("%d pages were asked for; the %d most visited were read (the page cap)." % (len(urls), max_pages))
        urls_left = urls[max_pages:]
        urls = urls[:max_pages]
    else:
        urls_left = []
    log("reading %d pages of %s with Scrapy (robots.txt obeyed, at most two requests a second)" % (len(urls), site or urls[0].split("/")[2]))

    def recover(spooled):
        return {"pages": spooled.get("page", []), "failures": spooled.get("failure", []), "stats": {"finish_reason": "stopped from outside"}}

    data, err, partial = run_spider("bmm.sitecrawl.spider", {"urls": urls, "max_pages": max_pages, "min_delay": inp.get("min_delay") or 0}, budget, recover,
                                    log_if=lambda s: "crawled" in s or "slow down" in s or "429" in s)
    if err:
        gaps.append("The site could not be read (%s). Every page is typed from its URL instead; topics come from URL words." % err)
        data = {"pages": [], "failures": [], "stats": {}}
    pages = list(data.get("pages") or [])
    failures = list(data.get("failures") or [])
    stats = data.get("stats") or {}
    if partial:
        notes.append("The read was stopped before it finished; the %d pages read by then are kept." % len(pages))
    if stats.get("finish_reason") == "site_said_stop":
        gaps.append("The site answered “too many requests” (HTTP 429) three times, so the read stopped. Pages not reached are typed from their URL. Run it again later.")
    elif stats.get("finish_reason") == "closespider_timeout":
        notes.append("The time budget of %d s ended the read; pages not reached are typed from their URL." % budget)

    thin = [p for p in pages if (p.get("word_count") or 0) < THIN_WORDS]
    if thin and inp.get("selenium", True):
        log("%d pages came back almost empty without rendering — opening them in headless Chrome" % len(thin))
        n, why = _render(thin, max(20, budget - int(time.time() - t0)))
        if n:
            notes.append("%d pages needed a browser to render and were read with Selenium." % n)
        if why:
            gaps.append("%d pages render in the browser only and could not be opened (%s); they are typed from their URL and what little markup they sent." % (len(thin) - n, why))
    elif thin:
        gaps.append("%d pages came back almost empty without rendering and the browser pass was switched off; they are typed from their URL." % len(thin))

    got = set(p["url"] for p in pages)
    fail_by = dict((f["url"], f) for f in failures)
    blocked = 0
    for u in urls + urls_left:
        if u in got:
            continue
        f = fail_by.get(u) or {}
        if "robots" in str(f.get("reason") or ""):
            blocked += 1
        pages.append(by_path_only(u, u, f.get("status")))
    n_rules = sum(1 for p in pages if p.get("method") == "path_rules")
    if blocked:
        gaps.append("robots.txt disallows %d of the pages, so they were not read; they are typed from their URL." % blocked)
    other = n_rules - blocked - len(urls_left)
    if other > 0 and not err:
        reasons = {}
        for f in failures:
            if "robots" not in str(f.get("reason") or ""):
                reasons[f["reason"]] = reasons.get(f["reason"], 0) + 1
        top = ", ".join("%s × %d" % (k, v) for k, v in sorted(reasons.items(), key=lambda kv: -kv[1])[:3])
        gaps.append("%d pages could not be read%s; they are typed from their URL." % (other, (" (%s)" % top) if top else ""))
    info = assign_topics(pages, inp.get("brand_terms"))
    log("typed %d pages (%d read, %d from the URL alone); topics: %s" % (len(pages), len(pages) - n_rules, n_rules, info["method"]))
    out = _rows(pages, info, notes, gaps)
    out["stats"] = dict(stats, asked=len(urls) + len(urls_left), read=len(pages) - n_rules, path_rules=n_rules, seconds=round(time.time() - t0, 1))
    out["failures"] = failures[:40]
    return out


# ───────────── demo ─────────────
# What each page of the demo site says. (title, h1, schema.org type or '', body sentences, has a form?, prices shown)
_DEMO_COPY = {
    "/": ("Voltra Motors — electric scooters built for Indian cities", "Ride electric. Ride Voltra.", "Organization",
          "Voltra Motors designs and builds electric scooters in Bengaluru. Meet the brand, the people and the idea behind a quieter city. Our story started with one prototype and a promise to make electric riding simple. Discover the Voltra family, our showrooms in five cities and the community of owners.", False, []),
    "/s2": ("Voltra S2 electric scooter — design, range and features", "The Voltra S2", "Product",
            "The S2 is our flagship electric scooter. A 151 km certified range, a 6 kW motor, a 34 litre boot, five colours and a touchscreen dashboard with navigation. Fast acceleration, regenerative braking, ride modes and connected features through the app. Design details, colours, features and accessories of the S2 scooter.", False, []),
    "/s2/specs": ("Voltra S2 specifications — motor, battery, dimensions", "S2 specifications", "Product",
                  "Full specifications of the S2 scooter: motor power 6 kW, torque 26 Nm, top speed 90 km/h, acceleration, battery capacity 3.9 kWh, kerb weight, wheelbase, seat height, ground clearance, tyres, brakes, suspension, boot space and dashboard features. Compare variants by specification and features.", False, []),
    "/s2/price": ("Voltra S2 price — on-road price, EMI and subsidy", "S2 price in your city", "",
                  "On-road price of the S2 in Bengaluru, Chennai, Hyderabad, Pune and Kochi. Ex-showroom price, state subsidy, insurance, registration and EMI plans. Finance from leading banks with low down payment. Calculate your monthly EMI and see the price after subsidy.", False, ["₹1,24,999", "₹1,39,999", "₹3,499"]),
    "/technology/battery-range": ("How far does the S2 go? Battery and range explained", "Battery and range", "Article",
                                  "How we test range: the 151 km certified figure, real-world city range, and what changes it — speed, load, temperature and ride mode. Battery chemistry, the battery management system, charging cycles, battery life and the eight-year battery warranty. Tips to get more range from every charge.", False, []),
    "/compare": ("Compare electric scooters — Voltra S2 vs the rest", "Compare the S2", "",
                 "Compare the S2 with other electric scooters on range, price, top speed, charging time, boot space and warranty. Electric scooter versus petrol scooter: running cost per kilometre, service cost and five-year cost of ownership. Side by side comparison tables.", False, []),
    "/exchange-offer": ("Exchange offer — swap your petrol scooter for an S2", "Exchange your old scooter", "",
                        "Exchange your old petrol scooter and get an exchange bonus on the S2. How the exchange offer works: valuation of your old scooter, the exchange bonus, documents needed and offer terms. Limited period offer at all showrooms.", True, ["₹15,000", "₹1,24,999"]),
    "/dealers": ("Voltra showrooms and dealers near you", "Find a showroom", "AutoDealer",
                 "Find a Voltra showroom or dealer near you in Bengaluru, Chennai, Hyderabad, Pune and Kochi. Showroom addresses, opening hours, phone numbers and directions. Call the showroom or message us on WhatsApp. Service centres and experience centres in every city.", False, []),
    "/s2/test-ride": ("Book a test ride of the Voltra S2", "Book a test ride", "",
                      "Book a free test ride of the S2 at a showroom near you or at your doorstep. Choose your city, date and time.", True, []),
    "/s2/test-ride/thank-you": ("Thank you — your test ride is booked", "Your test ride is booked", "",
                                "Thank you. Your test ride request has been received. Our showroom will call you to confirm the time.", False, []),
    "/charging": ("Charging your Voltra — home charging and fast charging", "Charging", "FAQPage",
                  "How to charge the scooter at home with the portable charger, charging time from zero to eighty percent, fast charging at public stations, charging cost per charge and how to install a home charging point. Frequently asked questions about charging, chargers and electricity use.", False, []),
    "/blog/electric-scooter-buying-guide": ("Electric scooter buying guide: what to check before you buy", "The electric scooter buying guide", "BlogPosting",
                                            "A buying guide for first-time electric scooter buyers: how much range you really need, battery warranty, charging at home, running cost, subsidy, service network and resale value. A checklist of questions to ask at the showroom and mistakes to avoid when choosing an electric scooter. " * 3, False, []),
}


def _demo_html(path, copy):
    title, h1, schema, body, form, prices = copy
    ld = ('<script type="application/ld+json">{"@context":"https://schema.org","@type":"%s","name":"%s"}</script>' % (schema, h1)) if schema else ""
    price_html = "".join('<p class="price">%s</p>' % p for p in prices)
    form_html = '<form action="/lead"><input type="text" name="name"><input type="tel" name="phone"><select name="city"><option>Bengaluru</option></select><button type="submit">Send</button></form>' if form else ""
    return ("<!doctype html><html><head><title>%s</title>%s</head><body><header><nav><a href='/'>Home</a><a href='/s2'>S2</a><a href='/dealers'>Showrooms</a></nav></header>"
            "<main><h1>%s</h1><p>%s</p>%s%s</main><footer>© Voltra Motors</footer></body></html>") % (title, ld, h1, body, price_html, form_html)


def demo(inp):
    """site_pages rows for the demo brand: every page the demo world's GA4 data mentions. No network."""
    from bmm import demoworld as W
    from bmm.sitecrawl.parse import parse_html, by_path_only, norm_path
    from bmm.sitecrawl.topics import assign_topics
    paths = [p for p, _t, _r in W.SITE_PAGES]
    for p in inp.get("paths") or []:
        q = norm_path(p)
        if q not in paths and not q.startswith("/("):
            paths.append(q)
    pages = []
    for p in paths:
        copy = _DEMO_COPY.get(p)
        if copy:
            r = parse_html(_demo_html(p, copy), W.SITE + p, 200)
            r["method"] = "demo"
        else:
            r = by_path_only(p, W.SITE + p, None)
        pages.append(r)
    info = assign_topics(pages, W.BRAND_TERMS + [W.BRAND])
    log("demo site: %d pages typed; topics by %s" % (len(pages), info["method"]))
    return _rows(pages, info, ["Demo brand: the pages are generated from the demo world, not fetched. The same parser, typing rules and topic clustering ran on them."], [])


COMMANDS = {"sitecrawl_read": read, "sitecrawl_demo": demo}
