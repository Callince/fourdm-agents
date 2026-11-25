"""Finds a brand's own assets wherever it publishes them: its website, press rooms, open knowledge, app stores and video pages.

Only material the brand itself publishes, or that carries an open licence, may be used in a build. Everything else is kept as
reference. robots.txt, site terms and data-mining opt-outs are respected, and places that forbid collection are never fetched.
"""
from __future__ import annotations

import asyncio
import hashlib
import io
import json
import re
from pathlib import Path
from urllib.parse import quote, urljoin, urlsplit

import httpx
import imagehash
import numpy as np
from bs4 import BeautifulSoup
from lxml import etree
from PIL import Image

from . import brandkit, browser, config, llm, media, netsafe, readers, research, store

PRESS = re.compile(r"(?i)\b(press|media[- ]?kit|brand[- ]?(assets?|kit|guidelines?|book|resources?)|newsroom|logos?|downloads?|brochure|catalogue?|catalog|lookbook|style[- ]?guide)\b")
SOCIAL = {"instagram.com": "Instagram", "facebook.com": "Facebook", "linkedin.com": "LinkedIn", "youtube.com": "YouTube", "x.com": "X", "twitter.com": "X", "pinterest.com": "Pinterest", "tiktok.com": "TikTok", "threads.net": "Threads", "wa.me": "WhatsApp", "g.page": "Google Business", "maps.app.goo.gl": "Google Maps"}
SHOPS = {"amazon.in": "Amazon", "amazon.com": "Amazon", "flipkart.com": "Flipkart", "bigbasket.com": "BigBasket", "blinkit.com": "Blinkit", "zeptonow.com": "Zepto", "nykaa.com": "Nykaa", "myntra.com": "Myntra", "jiomart.com": "JioMart", "etsy.com": "Etsy"}
OPEN = re.compile(r"(?i)^(cc0|public domain|pd|cc[ -]by(-sa)?[ -]?[\d.]*)")
MEASURE = """() => {
  const area = {}, ink = {}, fonts = {}, sizes = {}, radius = {}, shadow = {};
  const add = (o, k, v) => { if (k) o[k] = (o[k] || 0) + v; };
  for (const el of [...document.querySelectorAll('body *')].slice(0, 4000)) {
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4 || r.top > 6000) continue;
    const s = getComputedStyle(el);
    if (s.backgroundColor && !/rgba\\(0, 0, 0, 0\\)|transparent/.test(s.backgroundColor)) add(area, s.backgroundColor, Math.round(r.width * r.height / 1000));
    if ([...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) { add(ink, s.color, 1); add(fonts, s.fontFamily.split(',')[0].replace(/["']/g, ''), el.textContent.trim().length); add(sizes, `${Math.round(parseFloat(s.fontSize))}px/${s.fontWeight}`, 1); }
    if (s.borderRadius !== '0px') add(radius, s.borderRadius.split(' ')[0], 1);
    if (s.boxShadow !== 'none') add(shadow, s.boxShadow.slice(0, 120), 1);
  }
  const top = (o, n) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, n);
  const faces = [...document.fonts].filter(f => f.status === 'loaded').map(f => f.family.replace(/["']/g, ''));
  return { area: top(area, 14), ink: top(ink, 10), fonts: top(fonts, 6), sizes: top(sizes, 12), radius: top(radius, 5), shadow: top(shadow, 4), faces: [...new Set(faces)].slice(0, 12) };
}"""


HOSTS = re.compile(r"(?i)(^|\.)(shopify\.com|shopifycdn\.com|wixstatic\.com|squarespace(-cdn)?\.com|website-files\.com|webflow\.com|wp\.com|cloudinary\.com|cloudfront\.net|imgix\.net|akamaized\.net|amazonaws\.com|azureedge\.net|windows\.net|sanity\.io|ctfassets\.net|prismic\.io|storyblok\.com|framerusercontent\.com|hubspotusercontent[\w-]*\.net|b-cdn\.net|fastly\.net|datocms-assets\.com|storage\.googleapis\.com|jsdelivr\.net|zohocdn\.com)$")


def same_owner(host: str, home: str) -> bool:
    """The brand's own domain, or the storage its website builder uses. Anything else belongs to somebody else."""
    def root(h):
        bits = h.lower().removeprefix("www.").split(".")
        return ".".join(bits[-3:] if len(bits) > 2 and len(bits[-1]) == 2 and len(bits[-2]) <= 3 else bits[-2:])
    return root(host) == root(home) or HOSTS.search(host) is not None


class Haul:
    """Everything found, with where it came from and what may be done with it."""

    def __init__(self, job: str):
        self.job = job
        self.images: dict[str, dict] = {}   # url -> {kind, name, rights, page, hint}
        self.files: dict[str, str] = {}     # url -> label
        self.copy: list[dict] = []
        self.facts: list[dict] = []
        self.links: dict[str, str] = {}
        self.products: list[dict] = []
        self.contacts: set[str] = set()
        self.videos: set[str] = set()
        self.measured: dict = {}
        self.notes: list[str] = []
        self.pages = 0

    def image(self, url: str, kind: str, name: str, rights: str, page: str = "", hint: int = 0) -> None:
        if not url or url.startswith("data:") or len(self.images) > 420:
            return
        if rights == "own" and page and not same_owner(netsafe.host(url), netsafe.host(page)):
            rights, kind = "reference", "picture"  # shown on their site, held by someone else
        old = self.images.get(url)
        if old is None or (kind == "logo" and old["kind"] != "logo"):
            self.images[url] = {"kind": kind, "name": name[:140], "rights": rights, "page": page, "hint": hint}


# ---- the brand's own site --------------------------------------------------------------------------
async def own_site(url: str, haul: Haul, on_page, limit: int = 36) -> None:
    manners = netsafe.Manners(0.35)
    home = netsafe.host(url)
    async with netsafe.client() as http:
        ok, why = await manners.allowed(url, http)
        if not ok:
            haul.notes.append(f"Your website asks not to be read automatically ({why}), so it was left alone.")
            return
        queue = [url]
        queue += [u for u in await sitemap(url, http) if u not in queue]
        queue.sort(key=lambda u: (u != url, not PRESS.search(u), not re.search(r"(?i)about|story|product|shop|collection|service|contact|gallery", u), len(u)))
        seen: set[str] = set()
        while queue and haul.pages < limit:
            batch, queue = queue[:3], queue[3:]

            async def one(current: str):
                key = current.split("#")[0].rstrip("/")
                if key in seen or haul.pages >= limit:
                    return
                seen.add(key)
                allowed, _ = await manners.allowed(current, http)
                if not allowed:
                    return
                await manners.wait(current)
                try:
                    r = await netsafe.get(current, http, 4_000_000)
                except (httpx.HTTPError, netsafe.Blocked):
                    return
                if r.status_code != 200 or "html" not in r.headers.get("content-type", "html") or netsafe.challenge(r):
                    return
                soup = await asyncio.to_thread(BeautifulSoup, r.text, "lxml")
                found = read_page(soup, str(r.request.url), home, haul)
                haul.pages += 1
                on_page(current, soup.title.get_text(strip=True)[:70] if soup.title else current)
                for link in found:
                    if link.split("#")[0].rstrip("/") not in seen and len(queue) < 160:
                        queue.insert(0, link) if PRESS.search(link) else queue.append(link)
            await asyncio.gather(*(one(u) for u in batch))
        for extra in ("/manifest.json", "/site.webmanifest"):
            try:
                r = await netsafe.get(urljoin(url, extra), http, 200_000)
                if r.status_code == 200:
                    data = json.loads(r.text)
                    for icon in data.get("icons", []):
                        haul.image(urljoin(url, icon.get("src", "")), "logo", f"App icon {icon.get('sizes', '')}", "own", url, 2)
                    for k in ("theme_color", "background_color"):
                        if re.fullmatch(r"#[0-9a-fA-F]{6}", str(data.get(k, ""))):
                            haul.measured.setdefault("declared", []).append(data[k].lower())
            except (httpx.HTTPError, netsafe.Blocked, ValueError, AttributeError):
                continue


async def sitemap(url: str, http: httpx.AsyncClient) -> list[str]:
    out, todo = [], [urljoin(url, "/sitemap.xml"), urljoin(url, "/sitemap_index.xml")]
    for n in range(6):
        if n >= len(todo):
            break
        try:
            r = await netsafe.get(todo[n], http, 3_000_000)
            root = etree.fromstring(r.content, etree.XMLParser(resolve_entities=False, no_network=True, recover=True)) if r.status_code == 200 else None
        except (httpx.HTTPError, netsafe.Blocked, etree.XMLSyntaxError, ValueError):
            continue
        if root is None:
            continue
        for loc in root.iter("{*}loc"):
            u = (loc.text or "").strip()
            if netsafe.host(u) == netsafe.host(url):
                (todo if u.endswith(".xml") and len(todo) < 8 else out).append(u)
    return out[:120]


def biggest(img) -> str:
    """The largest file a picture offers."""
    best, size = img.get("data-src") or img.get("data-original") or img.get("src") or "", 0
    for attr in ("srcset", "data-srcset"):
        for part in (img.get(attr) or "").split(","):
            bits = part.strip().split()
            if bits:
                w = int(re.sub(r"\D", "", bits[1]) or 0) if len(bits) > 1 else 1
                if w > size:
                    best, size = bits[0], w
    return best


def read_page(soup: BeautifulSoup, url: str, home: str, haul: Haul) -> list[str]:
    for tag in soup.find_all("script", type="application/ld+json"):
        try:
            structured(json.loads(tag.get_text() or "{}"), url, haul)
        except (ValueError, TypeError, AttributeError, RecursionError):
            continue
    for sel, kind, hint in (('meta[property="og:image"]', "picture", 3), ('meta[name="twitter:image"]', "picture", 2)):
        for m in soup.select(sel):
            haul.image(urljoin(url, m.get("content", "")), kind, (soup.title.get_text(strip=True) if soup.title else "Share picture")[:100], "own", url, hint)
    for link in soup.select('link[rel~="icon"][href], link[rel="apple-touch-icon"][href], link[rel="mask-icon"][href]'):
        haul.image(urljoin(url, link["href"]), "logo", "Site icon", "own", url, 1)
    for m in soup.select('meta[name="theme-color"][content]'):
        if re.fullmatch(r"#[0-9a-fA-F]{6}", m["content"]):
            haul.measured.setdefault("declared", []).append(m["content"].lower())
    for img in soup.find_all("img")[:140]:
        src = biggest(img)
        if not src or src.startswith("data:"):
            continue
        about = " ".join([img.get("alt") or "", " ".join(img.get("class") or []), src.rsplit("/", 1)[-1], " ".join((img.find_parent(["header", "a", "div"]) or {}).get("class") or [])])
        logo = re.search(r"(?i)\blogo|brand[-_ ]?mark", about) is not None and (img.find_parent("header") is not None or re.search(r"(?i)logo", src + (img.get("alt") or "")) is not None)
        haul.image(urljoin(url, src), "logo" if logo else "picture", img.get("alt") or re.sub(r"[-_]+", " ", Path(urlsplit(src).path).stem)[:80], "own", url, 3 if logo else 1)
    for el in soup.find_all(style=re.compile(r"background(-image)?:\s*url")):
        m = re.search(r"url\(['\"]?([^'\")]+)", el["style"])
        if m:
            haul.image(urljoin(url, m.group(1)), "picture", el.get("aria-label") or "Background picture", "own", url, 2)
    marks = [x for x in soup.select('header a[href="/"] svg, a[rel~=home] svg, [class*=logo] svg, svg[class*=logo]') if not x.find_parent("button") and len(str(x)) > 260]  # menu and theme icons are not logos
    for svg in marks[:3]:
        haul.measured.setdefault("svg_logos", []).append(str(svg)[:60_000])
    for el in soup.find_all(["h1", "h2", "h3"]):
        t = el.get_text(" ", strip=True)
        if 3 < len(t) < 160:
            haul.copy.append({"text": t, "role": el.name, "page": url})
    main = soup.find("main") or soup.body or soup
    for el in main.find_all(["p", "li", "blockquote"])[:90]:
        t = " ".join(el.get_text(" ", strip=True).split())
        if 45 < len(t) < 700 and not el.find_parent(["nav", "footer"]):
            haul.copy.append({"text": t, "role": "quote" if el.name == "blockquote" else "text", "page": url})
    out = []
    for a in soup.find_all("a", href=True)[:400]:
        href = urljoin(url, a["href"])
        h, label = netsafe.host(href), a.get_text(" ", strip=True)[:80]
        if a["href"].startswith("mailto:"):
            haul.contacts.add(a["href"][7:].split("?")[0])
        elif a["href"].startswith("tel:"):
            haul.contacts.add(a["href"][4:])
        elif re.search(r"(?i)\.(pdf|zip|ai|psd|eps|svg)(\?|$)", href) and (PRESS.search(label + " " + href) or h == home) and same_owner(h, home) and (not re.search(r"(?i)\.zip(\?|$)", href) or re.search(r"(?i)brand|press|media|logo|guideline|identity", label + " " + urlsplit(href).path)):
            haul.files.setdefault(href, label or Path(urlsplit(href).path).name)
        elif any(h == s or h.endswith("." + s) for s in SOCIAL):
            haul.links[href.split("?")[0]] = next(v for k, v in SOCIAL.items() if h == k or h.endswith("." + k))
        elif any(h == s or h.endswith("." + s) for s in SHOPS):
            haul.links[href.split("?")[0]] = next(v for k, v in SHOPS.items() if h == k or h.endswith("." + k))
        elif h == home and not re.search(r"(?i)\.(jpe?g|png|webp|mp4|docx?)$|/(cart|login|account|wp-admin|feed|tag|checkout)\b|\?", href):
            out.append(href.split("#")[0])
    for frame in soup.find_all("iframe", src=True):
        if re.search(r"youtube|vimeo", frame["src"]):
            haul.videos.add(frame["src"])
    for a in soup.find_all("a", href=re.compile(r"youtube\.com/watch|youtu\.be/|vimeo\.com/\d")):
        haul.videos.add(a["href"])
    return list(dict.fromkeys(out))


def structured(value, url: str, haul: Haul) -> None:
    """Schema.org facts the brand publishes about itself."""
    if isinstance(value, list):
        for v in value[:80]:
            structured(v, url, haul)
        return
    if not isinstance(value, dict):
        return
    kind = value.get("@type") or ""
    kinds = kind if isinstance(kind, list) else [kind]
    pic = lambda v: v.get("url") if isinstance(v, dict) else v[0] if isinstance(v, list) and v and isinstance(v[0], str) else v if isinstance(v, str) else ""
    if any(k in ("Organization", "LocalBusiness", "Corporation", "Brand", "Store", "Restaurant") for k in kinds):
        haul.image(urljoin(url, pic(value.get("logo")) or ""), "logo", f"{value.get('name', '')} logo", "own", url, 5)
        for s in value.get("sameAs") or []:
            if isinstance(s, str):
                haul.links.setdefault(s.split("?")[0], next((v for k, v in SOCIAL.items() if k in netsafe.host(s)), "Profile"))
        for key in ("foundingDate", "slogan", "description", "telephone", "email"):
            if value.get(key):
                haul.facts.append({"fact": f"{key}: {value[key]}", "source": url})
    if "Product" in kinds:
        offer = value.get("offers") or {}
        offer = offer[0] if isinstance(offer, list) and offer else offer
        haul.products.append({"name": str(value.get("name", ""))[:120], "description": str(value.get("description", ""))[:300], "price": f"{offer.get('priceCurrency', '')} {offer.get('price', '')}".strip() if isinstance(offer, dict) else "", "url": url})
        haul.image(urljoin(url, pic(value.get("image")) or ""), "product", str(value.get("name", "Product"))[:120], "own", url, 4)
    for v in value.values():
        if isinstance(v, (dict, list)):
            structured(v, url, haul)


async def rendered(url: str, haul: Haul, folder: Path) -> None:
    """Open the home page as a visitor: what colours, type and shapes does the brand really use, and what does its logo look like?"""
    try:
        async with browser.page(1440, 900, user_agent=config.CRAWLER_UA, device_scale_factor=2) as tab:
            await tab.route("**/*", research.only_public)
            r = await tab.goto(url, wait_until="domcontentloaded", timeout=25_000)
            await tab.wait_for_timeout(2500)
            if r is None or r.status >= 400:
                return
            haul.measured.update(await tab.evaluate(MEASURE))
            await tab.screenshot(path=str(folder / "own-home.jpg"), type="jpeg", quality=80)
            for sel in ("header a[class*=logo] img", "header [class*=logo] svg", "header img[src*=logo i]", "a[class*=logo] img", "header a img", "header a svg"):
                el = tab.locator(sel).first
                if await el.count() and await el.is_visible():
                    box = await el.bounding_box()
                    if box and 24 < box["width"] < 600 and 14 < box["height"] < 320:
                        await el.screenshot(path=str(folder / "own-logo.png"), omit_background=True)
                        haul.measured["logo_shot"] = True
                        break
    except Exception as err:  # the crawl already has the essentials; a page that will not render is only a missing extra
        haul.notes.append(f"The home page could not be opened in a browser ({type(err).__name__}).")


# ---- open knowledge ---------------------------------------------------------------------------------
async def wikidata(brand: str, site: str, haul: Haul) -> None:
    """Official open data. A match needs the same website, so a namesake is never taken."""
    async with httpx.AsyncClient(timeout=20, headers={"User-Agent": config.CRAWLER_UA}) as http:
        r = await http.get("https://www.wikidata.org/w/api.php", params={"action": "wbsearchentities", "search": brand, "language": "en", "format": "json", "limit": 6})
        ids = [x["id"] for x in r.json().get("search", [])] if r.status_code == 200 else []
        if not ids:
            return
        r = await http.get("https://www.wikidata.org/w/api.php", params={"action": "wbgetentities", "ids": "|".join(ids), "props": "claims|descriptions|labels", "languages": "en", "format": "json"})
        for e in r.json().get("entities", {}).values():
            claims = e.get("claims", {})
            value = lambda p: [c["mainsnak"]["datavalue"]["value"] for c in claims.get(p, []) if c.get("mainsnak", {}).get("datavalue")]
            if not site or not any(netsafe.host(str(u)) == netsafe.host(site) for u in value("P856")):
                continue
            for t in value("P571")[:1]:
                haul.facts.append({"fact": f"Founded {str(t.get('time', ''))[1:5]}", "source": f"https://www.wikidata.org/wiki/{e['id']}"})
            for file in value("P154")[:3] + value("P18")[:2]:
                info = await http.get("https://commons.wikimedia.org/w/api.php", params={"action": "query", "titles": f"File:{file}", "prop": "imageinfo", "iiprop": "url|extmetadata", "format": "json"})
                for pg in info.json().get("query", {}).get("pages", {}).values():
                    for ii in pg.get("imageinfo", []):
                        licence = ii.get("extmetadata", {}).get("LicenseShortName", {}).get("value", "")
                        haul.image(ii["url"], "logo" if file in value("P154") else "picture", str(file)[:100], f"licensed: {licence}" if OPEN.search(licence) else "reference", "https://commons.wikimedia.org/wiki/File:" + quote(str(file)), 4)


async def app_store(brand: str, site: str, haul: Haul) -> None:
    async with httpx.AsyncClient(timeout=20, headers={"User-Agent": config.CRAWLER_UA}) as http:
        r = await http.get("https://itunes.apple.com/search", params={"term": brand, "entity": "software", "limit": 5, "country": "in"})
        for a in r.json().get("results", []) if r.status_code == 200 else []:
            if site and netsafe.host(a.get("sellerUrl", "")) == netsafe.host(site):
                haul.image(a.get("artworkUrl512", ""), "logo", f"{a.get('trackName', '')} app icon", "own", a.get("trackViewUrl", ""), 3)
                haul.links[a.get("trackViewUrl", "")] = "App Store"


async def videos(haul: Haul) -> None:
    """Titles and thumbnails of the brand's own videos, through the official oEmbed service."""
    async with httpx.AsyncClient(timeout=15, headers={"User-Agent": config.CRAWLER_UA}) as http:
        for v in list(haul.videos)[:8]:
            m = re.search(r"(?:v=|youtu\.be/|embed/)([\w-]{11})", v)
            if not m:
                continue
            try:
                r = await http.get("https://www.youtube.com/oembed", params={"url": f"https://www.youtube.com/watch?v={m.group(1)}", "format": "json"})
                if r.status_code == 200:
                    d = r.json()
                    brandkit_video = {"title": d.get("title", ""), "author": d.get("author_name", ""), "url": f"https://www.youtube.com/watch?v={m.group(1)}"}
                    haul.facts.append({"fact": f"Video: {brandkit_video['title']}", "source": brandkit_video["url"]})
                    haul.image(d.get("thumbnail_url", ""), "picture", f"Video: {d.get('title', '')}"[:120], "own", brandkit_video["url"], 1)
            except (httpx.HTTPError, ValueError):
                continue


async def scout(ctx, brief: dict, site: str, haul: Haul) -> None:
    """A searching agent looks across the web for the brand's official places and press material."""
    if not llm.available() or ctx.tier["name"] == "draft":
        return
    ctx.agent("Brand Scout", "start", "Searching the web for official brand material")
    try:
        data = await llm.search_json(
            ctx.job, "Brand Scout", "maker",
            "You find a brand's OFFICIAL presence online: its own websites, official social profiles, marketplace storefronts, press kits, brand guideline documents, product pages, news it published, awards it states. "
            "Only list a page you actually saw in search results. Never guess an address. Leave out namesakes: the brand must match the business described.",
            f"BRAND {brief['brand']}\nBUSINESS {brief['category']}. {brief.get('summary', '')}\nKNOWN WEBSITE {site or 'none given'}\n"
            'Return {"official_site": "", "profiles": [{"platform": "", "url": ""}], "press": [{"title": "", "url": "", "what": "press kit|guidelines|logo page|brochure|news"}], "products": [{"name": "", "url": ""}], "facts": [{"fact": "", "url": ""}]}', uses=6, max_tokens=4000)
    except (llm.ModelError, llm.BudgetReached, ValueError, KeyError, TypeError, AttributeError) as err:
        ctx.agent("Brand Scout", "fallback", "Searching the web for official brand material", note=str(err)[:120])
        return
    for p in data.get("profiles", [])[:14]:
        if str(p.get("url", "")).startswith("https://"):
            haul.links.setdefault(p["url"].split("?")[0], str(p.get("platform", "Profile"))[:30])
    for p in data.get("press", [])[:8]:
        if str(p.get("url", "")).startswith("https://"):
            haul.files.setdefault(p["url"], str(p.get("title", "Press material"))[:100])
    for f in data.get("facts", [])[:12]:
        haul.facts.append({"fact": str(f.get("fact", ""))[:200], "source": str(f.get("url", ""))[:300]})
    for p in data.get("products", [])[:20]:
        haul.products.append({"name": str(p.get("name", ""))[:120], "description": "", "price": "", "url": str(p.get("url", ""))[:300]})
    found = str(data.get("official_site", ""))
    if not site and found.startswith("https://"):
        haul.measured["found_site"] = found
    ctx.agent("Brand Scout", "done", "Searching the web for official brand material", note=f"{len(data.get('profiles', []))} profiles, {len(data.get('press', []))} press pages")


# ---- bringing it in -----------------------------------------------------------------------------------
def sharpness(img: Image.Image) -> float:
    g = np.asarray(img.convert("L").resize((480, max(8, round(480 * img.height / img.width)))), dtype=float)
    lap = 4 * g[1:-1, 1:-1] - g[:-2, 1:-1] - g[2:, 1:-1] - g[1:-1, :-2] - g[1:-1, 2:]
    return float(lap.var())


async def collect(haul: Haul, sid: str, on_item, limit: int = 70) -> int:
    """Download, judge, remove twins, and file each picture with its source and rights."""
    folder = store.job_dir(haul.job) / "library"
    folder.mkdir(exist_ok=True)
    manners, gate, hashes, kept = netsafe.Manners(0.25), asyncio.Semaphore(5), [], [0]
    order = sorted(haul.images.items(), key=lambda kv: (kv[1]["kind"] != "logo", -kv[1]["hint"]))
    async with netsafe.client() as http:
        async def one(url: str, info: dict):
            async with gate:
                if kept[0] >= limit:
                    return
                try:
                    ok, _ = await manners.allowed(url, http)
                    if not ok:
                        return
                    await manners.wait(url)
                    r = await netsafe.get(url, http, 12_000_000)
                except (httpx.HTTPError, netsafe.Blocked):
                    return
                if r.status_code != 200 or not r.content:
                    return
                name = f"h{hashlib.sha1(url.encode()).hexdigest()[:10]}"
                if b"<svg" in r.content[:600]:
                    try:
                        (folder / f"{name}.svg").write_text(media.lint_svg_upload(r.content))
                    except media.BadMedia:
                        return
                    kept[0] += 1
                    brandkit.put(sid, haul.job, "logo" if info["kind"] == "logo" else "icon", info["name"] or "Drawing", {"url": url, "page": info["page"], "rights": info["rights"], "vector": True}, f"{name}.svg", 5)
                    on_item(info)
                    return
                try:
                    img = await asyncio.to_thread(media.safe_open, r.content)
                except media.BadMedia:
                    return
                small = 48 if info["kind"] == "logo" else 420
                if min(img.size) < small * (0.4 if info["kind"] == "logo" else 0.7) or max(img.size) < small:
                    return
                code = imagehash.phash(img.convert("RGB"), 12)
                if any(code - other <= 10 for other in hashes):
                    return
                hashes.append(code)
                sharp = await asyncio.to_thread(sharpness, img)
                quality = round(min(100, min(img.size) / 14 + min(40, sharp / 12)))
                if info["kind"] != "logo" and quality < 34:
                    return
                kind = info["kind"]
                if kind == "picture" and img.mode == "RGBA" and img.getextrema()[3][0] == 0:
                    kind = "product"  # cut out on transparency
                (folder / f"{name}.webp").write_bytes(await asyncio.to_thread(encode, img))
                kept[0] += 1
                brandkit.put(sid, haul.job, kind, info["name"] or "Picture", {"url": url, "page": info["page"], "rights": info["rights"], "w": img.width, "h": img.height, "quality": quality, "colors": list(readers._dominant(img, 4))}, f"{name}.webp", 3 if kind == "logo" else 1)
                on_item(info)
        await asyncio.gather(*(one(u, i) for u, i in order[:260]))
    return kept[0]


def encode(img: Image.Image) -> bytes:
    if max(img.size) > 2800:
        img.thumbnail((2800, 2800), Image.LANCZOS)
    out = io.BytesIO()
    img.save(out, "WEBP", quality=90, method=4)
    return out.getvalue()


async def documents(haul: Haul, on_doc, limit: int = 6) -> list[tuple[str, Path]]:
    """Press kits, guideline PDFs and brochures the brand publishes."""
    folder, out, manners = store.job_dir(haul.job) / "uploads", [], netsafe.Manners(0.4)
    folder.mkdir(exist_ok=True)
    async with netsafe.client() as http:
        for url, label in list(haul.files.items())[:18]:
            if len(out) >= limit:
                break
            suffix = Path(urlsplit(url).path).suffix.lower()
            try:
                ok, _ = await manners.allowed(url, http)
                if not ok:
                    continue
                await manners.wait(url)
                r = await netsafe.get(url, http, 60_000_000)
            except (httpx.HTTPError, netsafe.Blocked):
                continue
            if r.status_code != 200:
                continue
            if suffix not in readers.KNOWN:
                suffix = ".pdf" if r.content[:4] == b"%PDF" else ".zip" if r.content[:2] == b"PK" else ""
            if suffix in readers.KNOWN - readers.HELP.keys() - {".html", ".htm", ".json", ".css"}:
                path = folder / f"web-{hashlib.sha1(url.encode()).hexdigest()[:8]}{suffix}"
                path.write_bytes(r.content)
                out.append((label, path))
                on_doc(label)
    return out


def colour(value: str) -> str:
    m = re.match(r"rgba?\((\d+), (\d+), (\d+)", value)
    return "#%02x%02x%02x" % tuple(int(v) for v in m.groups()) if m else ""


async def run(ctx, brief: dict, url: str) -> dict:
    """The whole search, side by side, each part failing on its own. Returns the counts for the screen."""
    haul, brand = Haul(ctx.job), brief["brand"]
    site = netsafe.normalise(url) if url else ""
    folder = store.job_dir(ctx.job) / "library"
    folder.mkdir(exist_ok=True)
    ctx.agent("Asset Hunter", "start", "Looking for the brand's assets everywhere it publishes")
    await asyncio.wait_for(asyncio.shield(asyncio.gather(scout(ctx, brief, site, haul), return_exceptions=True)), 90) if llm.available() else None
    site = site or haul.measured.get("found_site", "")
    if site and not url:  # a site found by search is not the client's word: it is used only once the person confirms it
        answer = await ctx.ask("own_site", stage=1, kind="choice", title="Is this your website?", body=site, options=[{"value": "yes", "label": "Yes, it is ours: use its logo, pictures and words"}, {"value": "no", "label": "No"}], legal=True, recommended=None, why="I may use material only from places you own or have rights to.")
        site = site if answer == "yes" else ""
    jobs = []
    if site:
        jobs += [own_site(site, haul, lambda u, t: ctx.scene("site", title=t, url=u)), rendered(site, haul, folder), wikidata(brand, site, haul), app_store(brand, site, haul)]
    done = await asyncio.gather(*(asyncio.wait_for(j, 110) for j in jobs), return_exceptions=True)
    haul.notes += [f"One search did not finish ({type(d).__name__})." for d in done if isinstance(d, Exception)]
    await asyncio.gather(videos(haul), return_exceptions=True)
    sid = brandkit.source(ctx.job, "web", f"{brand} across the web", site or brand)
    count = [0]

    def item(info):
        count[0] += 1
        if count[0] % 6 == 0:
            ctx.agent("Asset Hunter", "start", "Looking for the brand's assets everywhere it publishes", note=f"{count[0]} kept")
    kept = await collect(haul, sid, item)
    for n, svg in enumerate(dict.fromkeys(haul.measured.get("svg_logos", []))):
        try:
            name = f"inline-logo-{n}.svg"
            (folder / name).write_text(media.lint_svg_upload(re.sub(r"<svg(?![^>]*xmlns=)", '<svg xmlns="http://www.w3.org/2000/svg"', svg, count=1).encode()))
            brandkit.put(sid, ctx.job, "logo", f"{brand} logo drawing {n + 1}", {"rights": "own", "page": site, "vector": True}, name, 6)
        except media.BadMedia:
            continue
    if haul.measured.get("logo_shot"):
        brandkit.put(sid, ctx.job, "logo", f"{brand} logo as shown on the website", {"rights": "own", "page": site}, "own-logo.png", 4)
    m = haul.measured
    scale = max([v for _, v in m.get("area", [])] + [1])
    for value, weight in m.get("area", []) + [(k, v * 4) for k, v in m.get("ink", [])]:
        if colour(value):
            brandkit.put(sid, ctx.job, "color", colour(value), {"value": colour(value), "as": ["measured"]}, uses=max(1, round(20 * weight / scale)))
    for c in dict.fromkeys(m.get("declared", [])):
        brandkit.put(sid, ctx.job, "color", c, {"value": c, "as": ["declared"]}, uses=15)
    for f, n in m.get("fonts", []):
        brandkit.put(sid, ctx.job, "font", f, {"family": f, "loaded": f in m.get("faces", [])}, uses=n)
    for s, n in m.get("sizes", []):
        brandkit.put(sid, ctx.job, "type", s, {"size": s}, uses=n)
    for r, n in m.get("radius", []):
        brandkit.put(sid, ctx.job, "radius", r, {"value": r}, uses=n)
    seen: set[str] = set()
    for c in haul.copy:
        if c["text"] not in seen and len(seen) < 420:
            seen.add(c["text"])
            brandkit.put(sid, ctx.job, "copy", c["text"], c)
    for f in haul.facts[:60]:
        brandkit.put(sid, ctx.job, "fact", f["fact"], f)
    for p in {p["name"]: p for p in haul.products if p["name"]}.values():
        brandkit.put(sid, ctx.job, "offer", p["name"], p)
    for u, name in haul.links.items():
        if u:
            brandkit.put(sid, ctx.job, "link", name, {"url": u, "platform": name})
    for c in haul.contacts:
        brandkit.put(sid, ctx.job, "contact", c, {"email" if "@" in c else "phone": c})
    docs = await documents(haul, lambda label: ctx.say(f"Found a document: {label}", "good"))
    out = {"pages": haul.pages, "kept": kept, "links": len(haul.links), "products": len(haul.products), "facts": len(haul.facts), "docs": [d[0] for d in docs], "notes": haul.notes[:6], "site": site}
    brandkit.summary(sid, out)
    ctx.agent("Asset Hunter", "done", "Looking for the brand's assets everywhere it publishes", note=f"{haul.pages} pages read, {kept} assets kept, {len(haul.links)} official places, {len(docs)} documents")
    for n in haul.notes[:4]:
        ctx.assume(n)
    return {**out, "paths": [(label, str(p)) for label, p in docs]}
