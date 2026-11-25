"""The demo brand's website, generated as HTML documents from scm.demoworld and pushed through the SAME parsers and
assembly as a live crawl (parse_html → assemble → render_diff). voltramotors.example does not exist on the web —
nothing here fetches anything. Synthetic, and only ever used for a campaign with is_demo = true.

The site is deliberately imperfect so every check has something real to find:
  missing meta descriptions · duplicate titles (/s1, /s2 and the city price pages) · a thin, outdated subsidy guide
  that competes with an old blog post · product pages whose copy, links and images exist only after JavaScript ·
  no Product / FAQPage / LocalBusiness schema · Article schema with a missing headline · orphan city charging pages
  (in the sitemap, linked from nowhere) · a redirect chain behind a navigation link · a broken internal link ·
  city price pages canonicalised away · images without alt text · no Sitemap line in robots.txt.
"""
import html as _html
import json

from scm import demoworld as W
from scm.sitecrawl.parse import parse_html, render_diff
from scm.sitecrawl.robots import parse_robots, parse_sitemap
from scm.sitecrawl.assemble import assemble, to_row

ROOT = "https://" + W.DOMAIN
ROBOTS_TXT = "User-agent: *\nDisallow: /api/\nDisallow: /search\nDisallow: /owners/account\n"
NAV = [("/", "Home"), ("/scooters", "Scooters"), ("/s2", "Voltra S2"), ("/s1", "Voltra S1"), ("/charging", "Charging"), ("/dealers", "Dealers"), ("/s2/test-ride", "Book a test ride")]
FOOT = [("/about", "About Voltra"), ("/contact", "Contact"), ("/faq", "FAQ"), ("/blog", "Blog"), ("/owners/service", "Service"), ("/compare", "Compare")]
SENT = [
    "Riders comparing an {a} usually start with {b} before they look at anything else.",
    "For daily city use in {city}, {a} matters more than the brochure suggests.",
    "The Voltra S2 was designed around {a}, and that shows when you look at {b}.",
    "If you are weighing {a} against {b}, begin with how far you actually ride each day.",
    "Most questions we hear in our {city} showroom are about {a}.",
    "A short test ride answers more about {a} than any specification sheet.",
    "Owners tell us that {b} was the reason they stopped worrying about {a}.",
    "Plan for {a} the same way you would plan a fuel budget, month by month.",
]


def _copy(seed, kws, n_words):
    """Deterministic body copy of about `n_words` words built around the cluster's keywords."""
    out, words, i = [], 0, 0
    kws = kws or ["electric scooter"]
    while words < n_words:
        s = SENT[int(W.h("s", seed, i) * len(SENT))].format(a=kws[i % len(kws)], b=kws[(i * 3 + 1) % len(kws)], city=W.CITIES[int(W.h("c", seed, i) * len(W.CITIES))])
        out.append(s)
        words += len(s.split())
        i += 1
    paras, step = [], 4
    for j in range(0, len(out), step):
        paras.append("<p>%s</p>" % " ".join(out[j:j + step]))
    return paras


def _doc(path, title, desc, body, schema=None, canonical="self", og=True, extra_head="", lang="en", main_class="page"):
    e = _html.escape
    head = ['<meta charset="utf-8">', '<meta name="viewport" content="width=device-width, initial-scale=1">']
    if title is not None:
        head.append("<title>%s</title>" % e(title))
    if desc:
        head.append('<meta name="description" content="%s">' % e(desc))
    if canonical == "self":
        head.append('<link rel="canonical" href="%s%s">' % (ROOT, path))
    elif canonical:
        head.append('<link rel="canonical" href="%s%s">' % (ROOT, canonical))
    if og and title:
        head.append('<meta property="og:title" content="%s"><meta property="og:image" content="%s/img/og-default.jpg">' % (e(title), ROOT))
    head.append('<link rel="stylesheet" href="/_next/static/css/app.css"><script src="/_next/static/chunks/main.js"></script><script src="/_next/static/chunks/framework.js"></script>'
                '<script src="https://www.googletagmanager.com/gtm.js?id=GTM-DEMO000" async></script>')
    for s in schema or []:
        head.append('<script type="application/ld+json">%s</script>' % (s if isinstance(s, str) else json.dumps(s)))
    head.append(extra_head)
    nav = "".join('<a href="%s">%s</a>' % (h, e(t)) for h, t in NAV)
    foot = "".join('<a href="%s">%s</a>' % (h, e(t)) for h, t in FOOT)
    return ('<!doctype html><html lang="%s"><head>%s</head><body><header class="site-header"><nav class="main-nav">%s</nav></header>'
            '<main class="%s">%s</main><footer class="site-footer"><nav class="foot-nav">%s</nav></footer>'
            '<script id="__NEXT_DATA__" type="application/json">{"props":{}}</script></body></html>') % (lang, "".join(head), nav, main_class, body, foot)


def _a(href, text):
    return '<a href="%s">%s</a>' % (href, _html.escape(text))


def _img(src, alt=None, dims=True):
    return '<img src="%s"%s%s loading="lazy">' % (src, "" if alt is None else ' alt="%s"' % _html.escape(alt), ' width="800" height="500"' if dims else "")


def _crumb_schema(path, name):
    return {"@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": [
        {"@type": "ListItem", "position": 1, "name": "Home", "item": ROOT + "/"}, {"@type": "ListItem", "position": 2, "name": name, "item": ROOT + path}]}


def build_site():
    """→ {path: {status, html, rendered_html, headers, redirect_to, load_ms, page_type}} + robots + sitemap xml."""
    kw_by_cluster = {c: [k[0] for k in v[4]] for c, v in W.CLUSTERS.items()}
    site = {}
    hdr = {"x-powered-by": "Next.js", "cache-control": "private, no-cache, no-store, max-age=0, must-revalidate", "content-type": "text/html; charset=utf-8"}

    def put(path, html, ptype, rendered=None, ms=None, status=200):
        base = {"product": 1380, "home": 610, "location": 420}.get(ptype, 260)
        site[path] = {"status": status, "html": html, "rendered_html": rendered or html, "headers": dict(hdr), "page_type": ptype, "load_ms": ms or int(base + W.h("ms", path) * 320)}

    cat = kw_by_cluster["electric scooter (category)"]
    # ── home: Organization without a logo, no WebSite; four of six images have no alt; "click here" anchor
    body = "<section class=\"hero\"><h1>Voltra Motors — electric scooters built for Indian cities</h1>%s%s</section>" % (_img("/img/home-hero.jpg"), _img("/img/IMG_2041.jpg"))
    body += "<section class=\"range\"><h2>The Voltra range</h2>%s%s%s%s%s%s</section>" % (
        _img("/img/s2-red-side.jpg", "Voltra S2 electric scooter in red, side view"), _img("/img/s1-blue-front.jpg", "Voltra S1 electric scooter in blue"), _img("/img/banner_final_v3.png"), _img("/img/charger-wallbox.jpg"),
        _a("/electric-scooters", "Explore electric scooters"), _a("/s2", "Voltra S2") + _a("/s1", "Voltra S1"))
    body += "<section class=\"copy\">%s<p>Subsidy rules changed — %s.</p></section>" % ("".join(_copy("home", cat, 380)), _a("/guides/ev-subsidy", "click here"))
    org = {"@context": "https://schema.org", "@type": "Organization", "name": "Voltra Motors", "url": ROOT + "/", "sameAs": ["https://www.instagram.com/voltramotors"]}
    put("/", _doc("/", "Voltra Motors | Electric Scooters", "Voltra Motors builds electric scooters for Indian cities. See the S1 and S2, prices, range and book a test ride.", body, [org], main_class="home"), "home")

    # ── category: title far too long
    body = "<h1>Electric scooters</h1><section class=\"list\"><h2>Choose your Voltra</h2>%s%s%s%s</section><section class=\"copy\"><h2>What to look for in an electric scooter</h2>%s</section>" % (
        _a("/s1", "Voltra S1"), _a("/s2", "Voltra S2"), _a("/s2/price", "S2 price and on-road cost"), _a("/compare", "Compare electric scooters"), "".join(_copy("cat", cat, 520)))
    put("/electric-scooters", _doc("/electric-scooters", "Electric Scooters in India – Best Electric Scooty, E Scooter and EV Scooter Range with Price | Voltra Motors",
                                   "Browse Voltra electric scooters: range, price and features for city riding.", body, [_crumb_schema("/electric-scooters", "Electric scooters")]), "category")

    # ── product pages: copy, links, reviews and images arrive only with JavaScript; duplicate titles; no Product schema
    for model, other in (("s2", "s1"), ("s1", "s2")):
        name = "Voltra %s" % model.upper()
        raw_body = "<div id=\"pdp-root\"><h1>%s</h1><p>Loading the %s experience…</p>%s</div>" % (name, name, _img("/img/%s-hero.jpg" % model))
        kws = kw_by_cluster["price & on-road cost"] + kw_by_cluster["range & battery"]
        full = "<div id=\"pdp-root\"><h1>%s</h1>%s<section class=\"specs\"><h2>%s specifications</h2>%s</section>" % (name, _img("/img/%s-hero.jpg" % model), name, "".join(_copy(model, kws, 420)))
        full += "<section class=\"gallery\">%s</section>" % "".join(_img("/img/%s-gallery-%d.jpg" % (model, i), None if i < 5 else "%s dashboard" % name, dims=False) for i in range(1, 7))
        full += "<section class=\"reviews\"><h2>What owners say</h2>%s</section>" % "".join(_copy(model + "r", ["range", "pickup", "service"], 160))
        full += "<section class=\"next\">%s%s%s%s%s%s%s</section></div>" % (_a("/s2/price", "On-road price"), _a("/s2/test-ride", "Book a test ride"), _a("/technology/battery-range", "Battery and range"),
                                                                       _a("/charging", "Charging"), _a("/compare", "Compare"), _a("/%s?color=red" % model, "Red"), _a("/%s?color=blue" % model, "Blue"))
        t, d = "Voltra Electric Scooter | Voltra Motors", "The %s electric scooter from Voltra Motors." % name
        put("/" + model, _doc("/" + model, t, d, raw_body, main_class="pdp"), "product", rendered=_doc("/" + model, t, d, full, main_class="pdp"))
        for colour in ("red", "blue"):
            p = "/%s?color=%s" % (model, colour)
            site[p] = dict(site["/" + model], hidden_from_raw=True)

    # ── price page + city price pages (canonicalised to the parent, same title and description)
    price = kw_by_cluster["price & on-road cost"]
    body = "<h1>Voltra S2 price and on-road cost</h1><section class=\"table\"><h2>Price by city</h2>%s</section><section class=\"copy\">%s%s%s</section>" % (
        "".join(_a("/s2/price/%s" % W.slug(c), "S2 price in %s" % c) for c in W.CITIES), "".join(_copy("price", price, 430)), _a("/s2/test-ride", "Book a test ride"), _a("/guides/ev-subsidy", "EV subsidy guide"))
    put("/s2/price", _doc("/s2/price", "Voltra S2 Price | Voltra Motors", "Voltra S2 ex-showroom and on-road price, EMI and offers.", body, [_crumb_schema("/s2/price", "S2 price")]), "product", ms=540)
    for c in W.CITIES:
        s = W.slug(c)
        body = "<h1>Voltra S2 price in %s</h1><section class=\"city\">%s%s%s</section>" % (c, "".join(_copy("p" + s, ["electric scooter price in %s" % c.lower()] + price[:3], 210)),
                                                                                         _a("/dealers/%s" % s, "Voltra showroom in %s" % c), _a("/s2/test-ride", "Book a test ride"))
        put("/s2/price/%s" % s, _doc("/s2/price/%s" % s, "Voltra S2 Price | Voltra Motors", "Voltra S2 ex-showroom and on-road price, EMI and offers.", body, canonical="/s2/price", main_class="city"), "location")

    # ── battery & range article: reachable only through the blog (the product pages link to it with JavaScript)
    rng = kw_by_cluster["range & battery"]
    body = "<article><h1>Electric scooter battery and range, explained</h1><h2>How far does the Voltra S2 go on one charge?</h2>%s<h2>How long does an electric scooter battery last?</h2>%s<h2>What does a battery replacement cost?</h2>%s%s</article>" % (
        "".join(_copy("r1", rng, 260)), "".join(_copy("r2", rng, 240)), "".join(_copy("r3", rng, 220)), _img("/img/battery-pack-cutaway.jpg", "Cutaway of the Voltra S2 removable battery pack"))
    art = {"@context": "https://schema.org", "@type": "Article", "headline": "Electric scooter battery and range, explained", "datePublished": "2026-03-04", "dateModified": "2026-08-19",
           "author": {"@type": "Person", "name": "Voltra Engineering"}, "image": ROOT + "/img/battery-pack-cutaway.jpg"}
    put("/technology/battery-range", _doc("/technology/battery-range", "Electric Scooter Range & Battery Life Explained | Voltra", "How far a Voltra goes on a charge, how long the battery lasts and what replacement costs.",
                                          body, [art, _crumb_schema("/technology/battery-range", "Battery and range")], main_class="article"), "article")

    # ── charging hub (no description, no Service schema) — does NOT link to its city pages, which are orphans
    chg = kw_by_cluster["charging"]
    body = "<h1>Charging your Voltra</h1><section class=\"copy\"><h2>Home charging</h2>%s<h2>Public fast charging</h2>%s%s</section>" % (
        "".join(_copy("c1", chg, 300)), "".join(_copy("c2", chg, 260)), _a("/blog/home-charging-setup", "Read more"))
    put("/charging", _doc("/charging", "Electric Scooter Charging – Home & Fast Charging | Voltra", "", body), "service")
    for c in W.CITIES:
        s = W.slug(c)
        body = "<h1>EV charging stations in %s</h1><section class=\"city\">%s%s</section>" % (c, "".join(_copy("ch" + s, ["ev charging station in %s" % c.lower()], 85)), _a("/charging", "Charging your Voltra"))
        put("/charging/%s" % s, _doc("/charging/%s" % s, "EV Charging Stations in %s | Voltra" % c, "Voltra fast-charging points in %s." % c, body, main_class="city"), "location")

    # ── subsidy guide: thin and outdated (still describes the old scheme)
    sub = [k for k in kw_by_cluster["subsidy & policy"] if not any(ch.isdigit() for ch in k)]  # the page never mentions a recent year: that is what makes it out of date
    body = "<article><h1>EV subsidy guide</h1><p>Updated March 2023. Under FAME II the subsidy on electric two-wheelers was revised in 2023.</p>%s</article>" % "".join(_copy("sub", sub, 105))
    put("/guides/ev-subsidy", _doc("/guides/ev-subsidy", "EV Subsidy Guide | Voltra Motors", "Electric scooter subsidy under FAME II.", body, og=False, main_class="article"), "article")

    # ── compare: two H1s
    cmp_ = kw_by_cluster["comparisons"]
    body = "<h1>Compare electric scooters</h1><h1>Voltra S2 vs the rest</h1><section class=\"copy\"><h2>Voltra S2 vs Ather 450X</h2>%s<h2>Electric scooter vs petrol scooter</h2>%s</section>" % (
        "".join(_copy("cmp1", cmp_, 330)), "".join(_copy("cmp2", cmp_, 300)))
    put("/compare", _doc("/compare", "Compare Electric Scooters – Voltra S2 vs Ather, Ola, TVS | Voltra", "Side-by-side comparison of the Voltra S2 with other electric scooters on range, price and features.", body), "article")

    # ── test ride: a good page (valid Service schema, breadcrumb) — a win
    tr = kw_by_cluster["test ride & buying"]
    svc = {"@context": "https://schema.org", "@type": "Service", "name": "Voltra S2 test ride", "provider": {"@type": "Organization", "name": "Voltra Motors"}, "areaServed": W.CITIES,
           "description": "Book a free test ride of the Voltra S2 at a showroom or at your doorstep."}
    body = "<h1>Book a Voltra S2 test ride</h1><section class=\"copy\"><h2>How a test ride works</h2>%s<h2>Where can I take a test ride?</h2>%s%s</section><form action=\"/api/test-ride\" method=\"post\"><input name=\"name\"><input name=\"phone\"><button>Book</button></form>" % (
        "".join(_copy("tr1", tr, 240)), "".join(_copy("tr2", tr, 200)), _a("/dealers", "Find a Voltra showroom"))
    put("/s2/test-ride", _doc("/s2/test-ride", "Book an Electric Scooter Test Ride – Voltra S2 | Voltra", "Book a free Voltra S2 test ride at a showroom near you or at your doorstep in five cities.",
                              body, [svc, _crumb_schema("/s2/test-ride", "Test ride")]), "service")

    # ── owners/service: no description
    own = kw_by_cluster["ownership & service"]
    body = "<h1>Service and maintenance</h1><section class=\"copy\"><h2>Service schedule</h2>%s<h2>Warranty</h2>%s%s</section>" % ("".join(_copy("o1", own, 280)), "".join(_copy("o2", own, 240)), _a("/faq", "Service FAQs"))
    put("/owners/service", _doc("/owners/service", "Electric Scooter Service & Maintenance | Voltra Motors", "", body, [_crumb_schema("/owners/service", "Service")]), "service")

    # ── blog index (two pages) and posts
    put("/blog", _doc("/blog", "Voltra Blog | Voltra Motors", "Guides and news from Voltra Motors.", "<h1>Voltra blog</h1><section class=\"posts\">%s%s%s</section>" % (
        _a("/blog/home-charging-setup", "Setting up home charging"), _a("/blog/old-fame-subsidy-explained", "FAME subsidy explained"), _a("/blog/page/2", "Older posts")), main_class="listing"), "other")
    put("/blog/page/2", _doc("/blog/page/2", "Voltra Blog – Page 2 | Voltra Motors", "Guides and news from Voltra Motors.", "<h1>Voltra blog</h1><section class=\"posts\">%s%s</section>" % (
        _a("/blog/electric-scooter-buying-guide", "Electric scooter buying guide"), _a("/blog", "Newer posts")), extra_head='<link rel="prev" href="%s/blog">' % ROOT, main_class="listing"), "other")
    body = "<article><h1>Electric scooter buying guide</h1><h2>Which electric scooter is best for daily use?</h2>%s<h2>What range do you really need?</h2>%s<h2>Is an electric scooter cheaper than petrol?</h2>%s%s%s%s%s</article>" % (
        "".join(_copy("bg1", cat, 300)), "".join(_copy("bg2", rng, 280)), "".join(_copy("bg3", cmp_, 260)), _img("/img/buying-guide-cover.jpg", "Rider comparing two electric scooters at a Voltra showroom"),
        _a("/electric-scooters", "electric scooters"), _a("/technology/battery-range", "electric scooter range and battery life"), _a("/compare", "compare electric scooters") + _a("/s2", "Voltra S2"))
    good = {"@context": "https://schema.org", "@type": "Article", "headline": "Electric scooter buying guide", "datePublished": "2026-05-12", "dateModified": "2026-09-30",
            "author": {"@type": "Person", "name": "Ananya Rao", "url": ROOT + "/about"}, "image": ROOT + "/img/buying-guide-cover.jpg"}
    put("/blog/electric-scooter-buying-guide", _doc("/blog/electric-scooter-buying-guide", "Electric Scooter Buying Guide 2026 | Voltra Motors", "How to choose an electric scooter: range, price, charging and service compared.",
                                                    body, [good, _crumb_schema("/blog/electric-scooter-buying-guide", "Buying guide")], main_class="article"), "article")
    bad = {"@context": "https://schema.org", "@type": "Article", "datePublished": "2025-11-02", "author": {"@type": "Organization", "name": "Voltra Motors"}}  # no headline
    body = "<article><h1>Setting up home charging for your electric scooter</h1><h2>How to charge an electric scooter at home</h2>%s<h2>What does home charging cost?</h2>%s%s%s</article>" % (
        "".join(_copy("hc1", chg, 290)), "".join(_copy("hc2", chg, 250)), _a("/charging", "Voltra charging"), _a("/charging/installation", "Book a wall-box installation"))
    put("/blog/home-charging-setup", _doc("/blog/home-charging-setup", "Home Charging Setup for Electric Scooters | Voltra", "What you need to charge an electric scooter at home and what it costs.", body, [bad], og=False, main_class="article"), "article")
    body = "<article><h1>FAME subsidy explained</h1><p>Published 2021. Updated 2022.</p><h2>How much is the FAME II subsidy?</h2>%s%s</article>" % ("".join(_copy("fame", sub, 330)), _a("/guides/ev-subsidy", "EV subsidy guide"))
    put("/blog/old-fame-subsidy-explained", _doc("/blog/old-fame-subsidy-explained", "FAME II Subsidy on Electric Scooters Explained | Voltra", "The FAME II subsidy for electric scooters, explained.", body, og=False, main_class="article"), "article")

    # ── dealers + city dealer pages (no description, no LocalBusiness schema)
    put("/dealers", _doc("/dealers", "Voltra Showrooms & Dealers | Voltra Motors", "Find a Voltra showroom in Bengaluru, Chennai, Hyderabad, Pune and Kochi.",
                         "<h1>Voltra showrooms</h1><section class=\"list\">%s</section><section class=\"copy\">%s</section>" % ("".join(_a("/dealers/%s" % W.slug(c), "Voltra showroom in %s" % c) for c in W.CITIES), "".join(_copy("dl", tr, 180))),
                         [_crumb_schema("/dealers", "Dealers")]), "location")
    for c in W.CITIES:
        s = W.slug(c)
        body = "<h1>Voltra showroom in %s</h1><section class=\"city\">%s%s%s%s</section>" % (c, _img("/img/showroom-%s.jpg" % s), "".join(_copy("d" + s, ["electric scooter showroom in %s" % c.lower()] + tr[:2], 190)),
                                                                                           _a("/s2/test-ride", "Book a test ride"), _a("/s2/price/%s" % s, "S2 price in %s" % c))
        put("/dealers/%s" % s, _doc("/dealers/%s" % s, "Electric Scooter Showroom in %s | Voltra Motors" % c, "", body, main_class="city"), "location")

    # ── about (no H1, an http:// image), contact, faq (eight questions, no FAQPage schema)
    put("/about", _doc("/about", "About Voltra Motors", "Voltra Motors designs and builds electric scooters in Bengaluru.", "<section class=\"copy\"><h2>Our story</h2>%s<img src=\"http://%s/img/factory.jpg\" alt=\"Voltra factory floor\"></section>" % ("".join(_copy("ab", ["voltra motors"], 260)), W.DOMAIN)), "other")
    put("/contact", _doc("/contact", "Contact Voltra Motors", "Call, write to or visit Voltra Motors.", "<h1>Contact us</h1><section class=\"copy\">%s</section>" % "".join(_copy("ct", ["voltra showroom"], 120))), "other")
    qs = ["How long does the Voltra S2 battery last?", "How long does a full charge take?", "What does a service cost?", "What warranty does Voltra give?", "Can I charge at home?",
          "Is there a subsidy on electric scooters in 2026?", "Where is the nearest Voltra service centre?", "Does Voltra offer an exchange offer?"]
    put("/faq", _doc("/faq", "Frequently Asked Questions | Voltra Motors", "Answers about Voltra battery life, charging, service, warranty and subsidy.",
                     "<h1>Frequently asked questions</h1><section class=\"faq\">%s</section>" % "".join("<h2>%s</h2>%s" % (q, "".join(_copy("fq%d" % i, own + chg, 55))) for i, q in enumerate(qs)), main_class="faq"), "faq")

    # ── redirects (the navigation still links the first hop) and a 404
    site["/scooters"] = {"status": 301, "redirect_to": "/electric-scooter", "load_ms": 90}
    site["/electric-scooter"] = {"status": 302, "redirect_to": "/electric-scooters", "load_ms": 95}
    site["/charging/installation"] = {"status": 404, "html": _doc("/charging/installation", "Page not found | Voltra Motors", "", "<h1>Page not found</h1>", canonical=None), "rendered_html": None, "headers": dict(hdr), "load_ms": 140, "page_type": ""}

    in_sitemap = [p for p in site if "?" not in p and site[p].get("status") == 200 and p not in ("/faq", "/compare", "/blog/page/2")] + ["/scooters"]
    sitemap = '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">%s</urlset>' % "".join(
        "<url><loc>%s%s</loc><lastmod>2026-%02d-%02d</lastmod></url>" % (ROOT, p, 1 + int(W.h("lm", p) * 10), 1 + int(W.h("ld", p) * 27)) for p in sorted(in_sitemap))
    return site, ROBOTS_TXT, sitemap


def competitor_pages():
    """Synthetic records for the competitor pages that rank for each cluster (two best domains per cluster)."""
    out = []
    kws_all = {k["keyword"]: k for k in W.keywords()}
    for cluster, (_page, ptype, _intent, _aff, kws) in W.CLUSTERS.items():
        if cluster == "brand":
            continue
        head = kws_all[kws[0][0]]
        ranked = sorted(((W.position(d, head) or 999, d, n) for n, d, _a2, _s in W.COMPETITORS), key=lambda x: x[0])[:2]
        names = [k[0] for k in kws]
        for pos, dom, name in ranked:
            if pos > 100:
                continue
            url = "https://www.%s/%s" % (dom, W.slug(names[0]))
            n_words = 900 + int(W.h("cw", dom, cluster) * 900)
            qs = [k for k in names if k.split()[0] in ("how", "is", "which", "what")] or ["what is the best %s?" % names[0]]
            body = "<article><h1>%s</h1>%s%s%s</article>" % (names[0].title(), "".join("<h2>%s</h2>%s" % (k.capitalize(), "".join(_copy(dom + k, names, n_words // max(4, len(names))))) for k in names[:6]),
                                                           "".join("<h3>%s?</h3><p>%s</p>" % (q.rstrip("?").capitalize(), " ".join(SENT[i % len(SENT)].format(a=names[0], b=names[-1], city="Pune") for i in range(2))) for q in qs[:4]),
                                                           "".join('<img src="/media/%s-%d.webp" alt="%s photo %d" width="800" height="450">' % (W.slug(names[0]), i, names[0], i) for i in range(1, 5)))
            schema = [{"@context": "https://schema.org", "@type": "Article" if ptype in ("article", "service") else "Product", "headline": names[0].title(), "name": names[0].title(), "datePublished": "2026-07-01",
                       "author": {"@type": "Organization", "name": name}, "image": "https://www.%s/media/cover.webp" % dom, "offers": {"@type": "Offer", "price": "109999", "priceCurrency": "INR"}},
                      {"@context": "https://schema.org", "@type": "FAQPage", "mainEntity": [{"@type": "Question", "name": q, "acceptedAnswer": {"@type": "Answer", "text": "See the guide above."}} for q in qs[:4]]},
                      {"@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": [{"@type": "ListItem", "position": 1, "name": "Home", "item": "https://www.%s/" % dom}]}]
            doc = ('<!doctype html><html lang="en-IN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>%s – %s</title>'
                   '<meta name="description" content="%s: prices, range, comparisons and expert answers from %s, updated for 2026."><link rel="canonical" href="%s">%s</head><body><header><nav><a href="/">Home</a></nav></header><main>%s</main></body></html>') % (
                names[0].title(), name, names[0].capitalize(), name, url, "".join('<script type="application/ld+json">%s</script>' % json.dumps(s) for s in schema), body)
            rec = parse_html(doc, url, 200, {"strict-transport-security": "max-age=63072000"})
            rec.update({"is_own": False, "load_ms": int(240 + W.h("cms", dom, cluster) * 500), "source": "demo",
                        "ranks_for": [{"keyword": k, "rank": W.position(dom, kws_all[k])} for k in names if (W.position(dom, kws_all[k]) or 999) <= 20]})
            out.append(rec)
    return out


def demo_crawl(_inp=None):
    """The demo crawl in the live crawl's output shape: {site, rows, site_info, summary, gaps, notes}."""
    site, robots_txt, sitemap_xml = build_site()
    robots = parse_robots(robots_txt)
    sm = parse_sitemap(sitemap_xml)
    sm_urls = [u["loc"] for u in sm["urls"]]
    recs = []
    for path, p in site.items():
        url = ROOT + path
        if p.get("redirect_to"):
            recs.append({"url": url, "status": p["status"], "is_own": True, "redirect_to": ROOT + p["redirect_to"], "links": [], "load_ms": p["load_ms"], "source": "demo"})
            continue
        r = parse_html(p["html"], url, p["status"], p["headers"])
        r.update({"is_own": True, "load_ms": p["load_ms"], "source": "demo", "content_type": "text/html"})
        if p.get("page_type"):
            r["page_type_hint"] = p["page_type"]
        r["_rendered"] = p.get("rendered_html")
        r["_hidden"] = bool(p.get("hidden_from_raw"))
        recs.append(r)
    # the ?color= variants are only linked from the JavaScript-rendered product page: a link crawl of the raw HTML never
    # finds them, exactly as a real crawler would not — so they are left out of the crawl.
    recs = [r for r in recs if not r.pop("_hidden", False)]
    rendered = {r["url"]: r.pop("_rendered", None) for r in recs}
    recs = recs + competitor_pages()
    recs, summary = assemble(recs, ROOT + "/", robots, sm_urls)
    n = 0
    seen_templates = set()
    for r in sorted([x for x in recs if x.get("is_own") and x.get("status") == 200], key=lambda x: (-(x.get("inlinks") or 0), x["url"])):
        if r["template"] in seen_templates or not rendered.get(r["url"]):
            continue
        seen_templates.add(r["template"])
        r["render_diff"] = render_diff(r, parse_html(rendered[r["url"]], r["url"], 200, {}))
        # synthetic lab timings for the demo brand (a real brand gets PageSpeed, or this machine's headless Chrome)
        slow = r.get("page_type_hint") == "product" and (r["render_diff"]["words_rendered"] > 2 * max(1, r["render_diff"]["words_raw"]))
        hv = W.h("lab", r["url"])
        r["lab"] = {"lcp": int(4300 + hv * 900) if slow else int(1500 + hv * 1400), "cls": round(0.19 + hv * 0.08, 3) if slow else round(0.01 + hv * 0.07, 3),
                    "ttfb": int(r.get("load_ms") or 300), "inp": int(310 + hv * 120) if slow else int(90 + hv * 90), "source": "demo"}
        n += 1
    summary.update({"rendered": n, "render_error": None, "capped": False, "max_pages": len(recs), "elapsed_s": 0, "method": "demo site (generated documents) through the live parsers", "stats": {}, "skipped_param_urls": 0})
    for r in recs:
        r.pop("page_type_hint", None)
    return {"site": W.DOMAIN, "start_url": ROOT + "/", "rows": [to_row(r, W.DOMAIN if r.get("is_own", True) else r["url"].split("/")[2].replace("www.", "")) for r in recs],
            "site_info": {"robots_url": ROOT + "/robots.txt", "robots_status": 200, "robots_txt": robots_txt, "robots": robots,
                          "sitemaps": [{"url": ROOT + "/sitemap.xml", "status": 200, "kind": sm["kind"], "urls": len(sm_urls), "declared_in_robots": False, "error": None}],
                          "sitemap_urls": sm_urls, "sitemap_url_count": len(sm_urls)},
            "summary": summary, "gaps": [], "notes": ["Demo brand: the site is synthetic (generated from the demo world); it was parsed and assembled by the same code as a live crawl."]}
