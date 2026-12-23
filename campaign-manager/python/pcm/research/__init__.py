"""Online brand research — run by the Brand agent when no brand & strategy document was uploaded.

    brand_research  {brand, category?, geography?, brand_url?, demo?, budget_s?}

Sources, all public: the brand's Wikipedia article, recent news headlines (Google News RSS) and its App Store
listings. Every page is fetched by Scrapy with robots.txt obeyed (pcm.research.fetch); a web page that refuses
the crawler is opened once in headless Chrome through Selenium, with robots.txt checked again and bot walls never
bypassed. A source that could not be read is listed in `gaps` with the reason — nothing is filled in.
The demo brand reads bundled synthetic pages through the same parsers.
"""
import json
import os
import re
import subprocess
import sys
import time
from urllib.parse import quote, urlparse

from pcm.util import log

HERE = os.path.dirname(os.path.abspath(__file__))
FIXTURES = os.path.join(HERE, "fixtures")
GENERIC = {"the", "and", "ltd", "pvt", "private", "limited", "inc", "india", "group", "company", "corp", "technologies", "motors", "llp"}


def _clean(s, n=400):
    return re.sub(r"\s+", " ", s or "").strip()[:n]


def _tokens(s):
    return [t for t in re.findall(r"[a-z0-9]+", (s or "").lower()) if len(t) >= 3]


def mentions(text, brand):
    """True when the distinctive words of the brand name (not 'Motors', 'Ltd' …) all appear in the text."""
    toks = [t for t in _tokens(brand) if t not in GENERIC] or _tokens(brand) or [(brand or "").lower().strip()]
    low = (text or "").lower()
    return all(re.search(r"\b%s" % re.escape(t), low) for t in toks if t)


# ── parsers (pure; tested on saved pages) ──
def parse_wikipedia(html, url):
    from bs4 import BeautifulSoup
    soup = BeautifulSoup(html or "", "lxml")
    for s in soup.select("sup.reference, .mw-editsection, style, script"):
        s.decompose()
    h1 = soup.find("h1")
    body = soup.select_one("div.mw-parser-output") or soup
    paras = []
    for p in body.find_all("p"):
        if p.find_parent("table"):
            continue
        t = _clean(p.get_text(" ", strip=True), 900)
        if len(t) >= 40:
            paras.append(t)
        if len(paras) == 3:
            break
    lead = " ".join(paras)[:1800]
    infobox, website = {}, None
    box = soup.select_one("table.infobox")
    if box:
        for tr in box.find_all("tr"):
            th, td = tr.find("th"), tr.find("td")
            if not th or not td:
                continue
            k, v = _clean(th.get_text(" ", strip=True), 60), _clean(td.get_text(" ", strip=True), 240)
            if k and v and len(infobox) < 20:
                infobox[k] = v
            if k.lower() == "website":
                a = td.find("a", href=True)
                if a and a["href"].startswith(("http://", "https://", "//")):
                    website = ("https:" + a["href"]) if a["href"].startswith("//") else a["href"]
    disamb = bool(soup.select_one("#disambigbox, .dmbox-disambig")) or "may refer to" in lead.lower()[:300]
    return {"title": _clean(h1.get_text(" ", strip=True) if h1 else "", 200), "url": url, "lead": lead, "infobox": infobox, "website": website, "disambiguation": disamb}


def relevant_wiki(w, brand, category="", domain=""):
    """→ (is this article about the brand?, why not)."""
    if not w.get("title") or not w.get("lead"):
        return False, "has no readable article text"
    if w.get("disambiguation"):
        return False, "is a disambiguation page"
    if not mentions(w["title"] + " " + w["lead"], brand):
        return False, "does not name the brand"
    if domain and w.get("website") and domain in w["website"]:
        return True, None
    text = (w["title"] + " " + w["lead"] + " " + " ".join(w["infobox"].values())).lower()
    stems = [t[:5] for t in _tokens(category) if t not in GENERIC and len(t) >= 4]
    if stems and not any(s in text for s in stems):
        return False, "does not mention the category (%s)" % category
    return True, None


def parse_rss(xml_text, brand, limit=15):
    import xml.etree.ElementTree as ET
    from email.utils import parsedate_to_datetime
    try:
        root = ET.fromstring((xml_text or "").encode("utf-8"))
    except ET.ParseError:
        return []
    items, seen = [], set()
    for it in root.iter("item"):
        title, link = _clean(it.findtext("title"), 240), _clean(it.findtext("link"), 500)
        el = it.find("source")
        source = _clean(el.text if el is not None else "", 80)
        if source and title.endswith(" - " + source):
            title = title[: -len(source) - 3].strip()
        key = re.sub(r"[^a-z0-9]+", "", title.lower())
        if not title or key in seen or not mentions(title, brand):
            continue
        seen.add(key)
        try:
            date = parsedate_to_datetime(it.findtext("pubDate") or "").date().isoformat()
        except Exception:
            date = None
        items.append({"title": title, "source": source or urlparse(link).netloc, "date": date, "url": link})
    items.sort(key=lambda x: x["date"] or "", reverse=True)
    return items[:limit]


def parse_appstore(text, brand, limit=5):
    try:
        j = json.loads(text or "{}")
    except ValueError:
        return []
    apps = []
    for r in j.get("results") or []:
        name, seller = r.get("trackName") or "", r.get("sellerName") or r.get("artistName") or ""
        if not mentions(name + " " + seller, brand):
            continue
        rating, count = r.get("averageUserRating"), r.get("userRatingCount")
        apps.append({
            "store": "App Store", "name": _clean(name, 120), "seller": _clean(seller, 120), "genre": r.get("primaryGenreName"),
            "rating": round(float(rating), 2) if isinstance(rating, (int, float)) else None, "ratings": count if isinstance(count, int) else None,
            "updated": (r.get("currentVersionReleaseDate") or "")[:10] or None, "description": _clean(r.get("description"), 400), "url": r.get("trackViewUrl"),
        })
    return apps[:limit]


# ── fetching ──
def plan(brand, geography=""):
    from pcm.competitors.sources import country_code
    cc = country_code(geography) or "IN"
    wiki = lambda t: "https://en.wikipedia.org/wiki/" + quote(t.replace(" ", "_"))
    return [
        ("wikipedia", "Wikipedia", "html", wiki(brand)),
        ("wikipedia", "Wikipedia", "html", wiki(brand + " (company)")),
        ("news", "Google News", "xml", "https://news.google.com/rss/search?q=%s&hl=en-%s&gl=%s&ceid=%s:en" % (quote('"%s"' % brand), cc, cc, cc)),
        ("apps", "App Store", "json", "https://itunes.apple.com/search?term=%s&entity=software&country=%s&limit=10" % (quote(brand), cc.lower())),
    ]


def _run_fetch(urls, budget_s):
    """Scrapy in a child process with a hard time budget. → (results, error|None)"""
    root = os.path.dirname(os.path.dirname(HERE))
    env = dict(os.environ, PYTHONUNBUFFERED="1", PYTHONWARNINGS="ignore")
    env["PYTHONPATH"] = root + os.pathsep + env.get("PYTHONPATH", "")
    try:
        p = subprocess.Popen([sys.executable, "-m", "pcm.research.fetch"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env, cwd=root)
    except Exception as e:
        return {}, "could not start Scrapy (%s)" % e
    try:
        out, _ = p.communicate(json.dumps({"urls": urls, "budget_s": budget_s}).encode(), timeout=budget_s + 30)
    except subprocess.TimeoutExpired:
        p.kill()
        return {}, "Scrapy exceeded its %ds time budget and was stopped" % budget_s
    try:
        j = json.loads(out.decode("utf-8", "replace") or "{}")
    except Exception:
        return {}, "Scrapy returned no result (exit %s)" % p.returncode
    if not j.get("ok"):
        return {}, j.get("error") or "Scrapy failed"
    return j["data"], None


def _refused(r):
    """Worth one try in a real browser: the server refused or rate-limited the crawler (not robots.txt, not a 404)."""
    if not r:
        return True
    if r.get("error"):
        return "robots" not in r["error"]
    return r.get("status") in (401, 403, 429, 503)


def _why(r):
    if not r:
        return "not fetched"
    if r.get("error"):
        return r["error"]
    return "no page under that title" if r.get("status") == 404 else "HTTP %s" % r.get("status")


def _browser(urls, budget_s=30):
    """Pages Scrapy could not get, opened once in headless Chrome. robots.txt is checked again; bot walls are not bypassed."""
    from pcm.crawl.render import open_driver, robots_allows
    from pcm.crawl.parse import looks_blocked
    got, notes = {}, []
    driver, err = open_driver()
    if not driver:
        return got, [err]
    t0 = time.time()
    try:
        for u in urls:
            if time.time() - t0 > budget_s:
                notes.append("browser time budget used up before %s" % u)
                break
            if not robots_allows(u):
                notes.append("robots.txt disallows %s — not opened" % u)
                continue
            try:
                driver.get(u)
                time.sleep(1.5)
                html = driver.page_source or ""
            except Exception as e:
                notes.append("the browser could not open %s (%s)" % (u, type(e).__name__))
                continue
            if looks_blocked(html) and len(html) < 60000:
                notes.append("%s answered with a bot/captcha wall — not bypassed" % u)
                continue
            got[u] = {"status": 200, "url": driver.current_url or u, "ctype": "text/html", "body": html}
    finally:
        try:
            driver.quit()
        except Exception:
            pass
    return got, notes


def _fixture(key, n):
    name = {"wikipedia": "wikipedia.html", "news": "news.xml", "apps": "appstore.json"}[key]
    if key == "wikipedia" and n > 0:
        return {"status": 404}
    with open(os.path.join(FIXTURES, "voltra", name), encoding="utf-8") as f:
        return {"status": 200, "body": f.read()}


def brand_research(inp):
    brand = (inp.get("brand") or "").strip()
    category, geography, brand_url = inp.get("category") or "", inp.get("geography") or "", (inp.get("brand_url") or "").strip()
    res = {"ran": False, "brand": brand, "sources": [], "wikipedia": None, "news": [], "apps": [], "official_site": None, "gaps": [], "notes": [], "is_demo": bool(inp.get("demo"))}
    if not brand:
        res["gaps"].append("The brief has no brand name, so nothing could be researched online.")
        return res
    if os.environ.get("PCM_RESEARCH") == "off" and not inp.get("demo"):
        res["gaps"].append("Online research is switched off on this server (PCM_RESEARCH=off), so nothing was read from the wider web.")
        return res
    domain = ""
    if brand_url:
        from pcm.crawl.parse import registered_domain
        domain = registered_domain(brand_url if brand_url.startswith(("http://", "https://")) else "https://" + brand_url) or ""
    srcs = plan(brand, geography)
    method = {}
    if inp.get("demo"):
        log("Demo brand: reading the bundled synthetic research pages (Wikipedia, news, App Store) instead of going online")
        got, n = {}, {}
        for key, _, _, u in srcs:
            got[u] = _fixture(key, n.get(key, 0))
            n[key] = n.get(key, 0) + 1
            method[u] = "fixture"
    else:
        log("Researching %s online — Wikipedia, recent news (Google News), App Store; Scrapy, robots.txt obeyed" % brand)
        got, err = _run_fetch([u for _, _, _, u in srcs], int(inp.get("budget_s") or 40))
        if err:
            res["gaps"].append("Online research: %s." % err)
        method = {u: "scrapy" for u, r in got.items() if r.get("status") == 200}
        retry = [u for _, _, kind, u in srcs if kind == "html" and _refused(got.get(u))]
        if retry and not err:
            log("%d page(s) refused the crawler — opening them in headless Chrome (Selenium)" % len(retry))
            more, notes = _browser(retry)
            res["notes"].extend(n for n in notes if n)
            got.update(more)
            method.update({u: "selenium" for u in more})
    res["ran"] = True

    def source(label, u, items, note=None):
        r = got.get(u) or {}
        res["sources"].append({"name": label, "url": u, "method": method.get(u, "none"), "status": "read" if r.get("status") == 200 else "not read", "items": items, "note": note})

    tried = []
    for key, label, _, u in srcs:
        if key != "wikipedia" or res["wikipedia"]:
            continue
        r = got.get(u) or {}
        if r.get("status") != 200:
            tried.append("%s: %s" % (u.rsplit("/", 1)[-1], _why(r)))
            continue
        w = parse_wikipedia(r["body"], r.get("url") or u)
        ok, why = relevant_wiki(w, brand, category, domain)
        if ok:
            res["wikipedia"] = w
            source(label, w["url"], len(w["infobox"]))
        else:
            tried.append("“%s” %s" % (w["title"] or u, why))
    if not res["wikipedia"]:
        res["gaps"].append("Wikipedia: no article about %s was found (%s)." % (brand, "; ".join(tried) or "nothing read"))
        source("Wikipedia", srcs[0][3], 0, "; ".join(tried))
    elif res["wikipedia"].get("website"):
        res["official_site"] = res["wikipedia"]["website"]

    for key, label, _, u in srcs:
        if key == "wikipedia":
            continue
        r = got.get(u) or {}
        if r.get("status") != 200:
            res["gaps"].append("%s: not read — %s." % (label, _why(r)))
            source(label, u, 0, _why(r))
            continue
        items = parse_rss(r["body"], brand) if key == "news" else parse_appstore(r["body"], brand)
        res[key] = items
        note = None if items else ("no recent headline names %s" % brand if key == "news" else "no app is listed under the brand name")
        source(label, u, len(items), note)
    log("Online research: Wikipedia %s, %d news headline(s), %d App Store listing(s)" % (
        "“%s”" % res["wikipedia"]["title"] if res["wikipedia"] else "not found", len(res["news"]), len(res["apps"])))
    return res


COMMANDS = {"brand_research": brand_research}
