"""Brand name → official website.

    resolve_sites {items: [{name, hints?: [domain]}], category?, country_code?}
      → {sites: [{name, url|null, domain|null, confidence: "high"|"medium"|"low"|null, why, tried: [..]}]}

A website is never assumed: every candidate is OPENED and has to show the brand's own name before it is accepted.
Candidates come from (a) hints the caller already holds (a model's suggestion, an earlier answer), (b) the obvious
domains built from the name, (c) a public web search. Marketplaces, directories, social networks, encyclopaedias
and publishers are never accepted as a brand's own site. When nothing verifies, the answer is null — the brand
is then reported as "website not found", it is not guessed.
"""
import re

from scm.util import log

# Sites that carry many brands' names but are never a brand's own website.
NOT_A_BRAND_SITE = set("""
amazon flipkart myntra ajio nykaa meesho snapdeal bigbasket blinkit zepto swiggy zomato jiomart indiamart justdial tradeindia
ebay walmart etsy alibaba aliexpress facebook instagram twitter x linkedin youtube pinterest tiktok reddit quora medium
wikipedia wikidata wikimedia britannica crunchbase zaubacorp tofler glassdoor ambitionbox indeed naukri trustpilot mouthshut
healthline webmd medicalnewstoday verywellhealth mayoclinic nih forbes bloomberg economictimes indiatimes timesofindia
hindustantimes thehindu ndtv moneycontrol livemint businessinsider cnbc bbc cnn nytimes theguardian google bing yahoo duckduckgo
apple play microsoft github blogspot wordpress wix shopify tumblr yelp tripadvisor magicbricks 99acres carwale cardekho bikedekho
zigwheels 1mg pharmeasy netmeds practo bookmyshow makemytrip goibibo
""".split())
PARKED = re.compile(r"domain (is )?for sale|buy this domain|this domain (may be|is) (for sale|parked)|parked (free|domain)|hugedomains|sedo\.com|godaddy\.com/domainsearch|dan\.com", re.I)
STOP = set("the and of for pvt ltd limited private inc llc co company corporation corp group india international global official".split())


def tokens(name):
    return [t for t in re.findall(r"[a-z0-9]+", name.lower()) if t not in STOP and len(t) > 1]


def singular(word):
    """'tvsmotors' → 'tvsmotor'. Only for comparing a typed name with a domain or a page title."""
    return word[:-1] if len(word) > 4 and word.endswith("s") and not word.endswith("ss") else word


def label_of(domain):
    """The registrable label of a host: 'www.shop.levista.in' → 'levista'."""
    import tldextract
    try:
        return tldextract.extract(domain).domain.lower()
    except Exception:
        return domain.split(".")[0].lower()


def host_of(url):
    from urllib.parse import urlparse
    try:
        h = urlparse(url if "//" in url else "https://" + url).netloc.lower()
        return h[4:] if h.startswith("www.") else h
    except Exception:
        return ""


def guesses(name, country_code):
    """The obvious domains for a name, most likely first."""
    tk = tokens(name)
    if not tk:
        return []
    forms = []
    joined = "".join(tk)
    # A name is often typed with or without its final "s" ("Tvsmotors" for tvsmotor.com): try both spellings.
    for f in (joined, singular(joined), "-".join(tk), tk[0], "".join(tk[:2]), joined + "s"):
        if f and len(f) >= 3 and f not in forms:
            forms.append(f)
    cc = (country_code or "").lower()
    tlds = [".com"] + ({"in": [".in", ".co.in"], "gb": [".co.uk", ".uk"], "uk": [".co.uk"], "au": [".com.au"], "ae": [".ae"], "sg": [".sg", ".com.sg"], "us": []}.get(cc, ["." + cc] if cc else [])) + [".co", ".net", ".org"]
    out = []
    for f in forms[:4]:
        for t in tlds:
            d = f + t
            if d not in out:
                out.append(d)
    return out[:18]


def search_candidates(name, category, country_code):
    """Domains a public web search returns for the brand. Best effort: an unreachable search adds nothing."""
    import requests
    from urllib.parse import unquote
    q = " ".join(x for x in [name, category or "", "official website"] if x)
    try:
        r = requests.post("https://html.duckduckgo.com/html/", data={"q": q, "kl": ("%s-en" % country_code.lower()) if country_code else ""}, timeout=10,
                          headers={"User-Agent": __import__("scm.fastcrawl", fromlist=["USER_AGENT"]).USER_AGENT})
        if r.status_code != 200:
            return []
        out = []
        for m in re.finditer(r'class="result__a"[^>]*href="([^"]+)"', r.text):
            href = m.group(1)
            u = re.search(r"uddg=([^&]+)", href)
            d = host_of(unquote(u.group(1)) if u else href)
            if d and d not in out:
                out.append(d)
        return out[:8]
    except Exception:
        return []


def score(name, domain, html, category):
    """How strongly an opened page says 'this is <name>'s own site'. → (points, reasons[])"""
    from bs4 import BeautifulSoup
    tk = tokens(name)
    joined = "".join(tk)
    lab = label_of(domain)
    if lab in NOT_A_BRAND_SITE:
        return -10, ["%s is a marketplace, directory or publisher — never a brand's own site" % domain]
    soup = BeautifulSoup(html[:400000], "lxml")
    title = (soup.title.string if soup.title and soup.title.string else "") or ""
    site = ""
    for prop in ("og:site_name", "application-name", "og:title"):
        m = soup.find("meta", attrs={"property": prop}) or soup.find("meta", attrs={"name": prop})
        if m and m.get("content"):
            site += " " + m["content"]
    h1 = " ".join(h.get_text(" ", strip=True) for h in soup.find_all("h1")[:2])
    head = (title + " " + site + " " + h1).lower()
    text = soup.get_text(" ", strip=True)[:20000].lower()
    pts, why = 0, []
    if PARKED.search(text[:3000]) or len(text) < 120:
        return -5, ["%s is parked, for sale or empty" % domain]
    flat = re.sub(r"[^a-z0-9]", "", head)
    if lab == joined or lab == "-".join(tk):
        pts += 3; why.append("the domain is the brand name")
    elif joined and len(joined) >= 5 and singular(lab) == singular(joined):
        pts += 3; why.append("the domain is the brand name (singular / plural spelling)")
    elif joined and (joined in lab or lab in joined) and len(lab) >= 4:
        pts += 1.5; why.append("the domain contains the brand name")
    hits = [t for t in tk if re.search(r"(^|[^a-z0-9])%s([^a-z0-9]|$)" % re.escape(t), head)]
    if tk and len(hits) == len(tk):
        pts += 3; why.append("the page title or site name carries the brand name")
    elif hits:
        pts += 1; why.append("the page title carries part of the brand name")
    elif joined and (joined in flat or (len(joined) >= 5 and singular(joined) in flat)):
        pts += 2; why.append("the page title carries the brand name")
    cat = [w for w in re.findall(r"[a-z]{4,}", (category or "").lower()) if w not in STOP]
    if cat and any(w in text for w in cat):
        pts += 1; why.append("the page is about the category")
    if name.lower() in text:
        pts += 0.5
    return pts, why


def resolve_sites(inp):
    from scm.fastcrawl import fetch_many
    items = [i for i in (inp.get("items") or []) if (i.get("name") or "").strip()]
    category, cc = inp.get("category") or "", inp.get("country_code") or ""
    plan = []
    for it in items:
        name = it["name"].strip()
        cands = []
        for d in [host_of(h) for h in (it.get("hints") or []) if h] + guesses(name, cc):
            if d and d not in cands and label_of(d) not in NOT_A_BRAND_SITE:
                cands.append(d)
        plan.append({"name": name, "cands": cands, "searched": False})

    def verify(entries):
        urls, owner = [], []
        for e in entries:
            for d in e["cands"]:
                if d not in e.setdefault("seen", {}):
                    e["seen"][d] = None
                    urls.append("https://" + d)
                    owner.append((e, d))
        for (e, d), f in zip(owner, fetch_many(urls, workers=24, timeout=8, retries=1, max_bytes=600000)):
            if f["status"] == 200 and f["html"]:
                final = host_of(f["final_url"]) or d
                pts, why = score(e["name"], final, f["html"], category)
                e["seen"][d] = {"domain": final, "points": pts, "why": why, "url": f["final_url"]}
            else:
                e["seen"][d] = {"domain": d, "points": -1, "why": [f["error"] or "no answer"], "url": None}

    verify(plan)
    # A public search only for the names the obvious domains did not settle.
    weak = [e for e in plan if max([v["points"] for v in e["seen"].values() if v] or [-1]) < 4]
    for e in weak:
        found = [d for d in search_candidates(e["name"], category, cc) if label_of(d) not in NOT_A_BRAND_SITE and d not in e["seen"]]
        e["cands"] = found[:6]
        e["searched"] = True
    if weak:
        verify(weak)

    out = []
    for e in plan:
        ranked = sorted([v for v in e["seen"].values() if v and v["url"]], key=lambda v: -v["points"])
        best = ranked[0] if ranked else None
        tried = sorted(e["seen"].keys())
        if best and best["points"] >= 4:
            conf = "high" if best["points"] >= 6 else "medium"
            out.append({"name": e["name"], "url": "https://" + best["domain"], "domain": best["domain"], "confidence": conf, "why": "; ".join(best["why"]), "tried": tried, "searched": e["searched"]})
            log("%s → %s (%s: %s)" % (e["name"], best["domain"], conf, "; ".join(best["why"])))
        else:
            near = (" The closest was %s, which did not show the brand name clearly enough." % best["domain"]) if best and best["points"] > 0 else ""
            out.append({"name": e["name"], "url": None, "domain": None, "confidence": None,
                        "why": "No website could be verified as %s's own (%d candidates opened%s).%s" % (e["name"], len(tried), ", including a web search" if e["searched"] else "", near), "tried": tried, "searched": e["searched"]})
            log("%s → website not found (%d candidates opened)" % (e["name"], len(tried)))
    return {"sites": out}


COMMANDS = {"resolve_sites": resolve_sites}
