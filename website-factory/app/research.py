"""Inspiration research: a polite, cached corpus of reference sites, measured rather than copied.

What is kept per site is analysis (counts, families, colours, scores) and a small internal screenshot used for mood and
the originality check. No code, copy, imagery or fonts are stored for reuse, and captures expire after 90 days.
"""
from __future__ import annotations

import asyncio
import io
import json
import random
import re
import time
from collections import Counter
from pathlib import Path
from urllib.parse import urljoin

import httpx
import imagehash
import numpy as np
import tinycss2
from bs4 import BeautifulSoup
from PIL import Image
from playwright.async_api import Error as BrowserError
from sklearn.cluster import KMeans

from . import browser, config, netsafe

SEEDS = json.loads((Path(__file__).parent / "seeds.json").read_text())
GROUP_NAMES = {"competitor": "Direct competitors", "leader": "Category leaders", "renowned": "Renowned brands",
               "award": "Award-level craft", "motion": "Motion and creativity", "layout": "Layout and type", "css": "CSS craft"}
# Section 4.1 of the build document, scaled to the chosen depth.
MIX = {"competitor": 18, "leader": 15, "renowned": 20, "award": 25, "motion": 10, "layout": 10, "css": 10}
MOTION_LIBS = {"gsap": "GSAP", "scrolltrigger": "ScrollTrigger", "lenis": "Lenis", "locomotive": "Locomotive", "three": "three.js",
               "framer-motion": "Framer Motion", "lottie": "Lottie", "swiper": "Swiper", "barba": "Barba", "rive": "Rive", "anime": "anime.js"}
CTA_WORDS = re.compile(r"\b(get|start|book|buy|shop|order|contact|enquire|enquiry|request|try|sign up|join|discover|explore|learn|talk|call|demo|download|apply|visit|see|view)\b", re.I)


def plan(brief: dict, loved: list[str], size: int) -> list[tuple[str, str]]:
    """(group, url) list at the requested size, following the document's mix."""
    share = size / sum(MIX.values())
    leaders = [netsafe.normalise(u) for u in _safe(brief.get("leaders", []))]
    for family in [brief.get("family", "services"), "services"]:
        leaders += SEEDS["leaders"].get(family, [])
    pools = {"competitor": _safe(loved) + _safe(brief.get("competitors", [])), "leader": leaders,
             **{k: list(SEEDS[k]) for k in ("renowned", "award", "motion", "layout", "css")}}
    rng = random.Random(brief.get("brand", ""))
    chosen, seen = [], set()
    for group, count in MIX.items():
        pool = pools[group]
        if group not in ("competitor", "leader"):
            rng.shuffle(pool)
        want = max(2, round(count * share))
        for url in pool:
            name = netsafe.host(url)
            if want and name not in seen and not netsafe.terms_denied(url):
                seen.add(name)
                chosen.append((group, url))
                want -= 1
    return chosen[: size + 4]


def _safe(urls) -> list[str]:
    out = []
    for u in urls or []:
        try:
            out.append(netsafe.normalise(str(u)))
        except netsafe.Blocked:
            continue
    return out


def purge_old() -> int:
    """Captures past their window are deleted, so nothing lingers beyond its purpose."""
    gone = 0
    for file in config.CORPUS.glob("*"):
        if time.time() - file.stat().st_mtime > config.CORPUS_DAYS * 86400:
            file.unlink()
            gone += 1
    return gone


def cached(url: str) -> dict | None:
    path = config.CORPUS / f"{netsafe.host(url)}.json"
    if path.exists() and time.time() - path.stat().st_mtime < config.CORPUS_DAYS * 86400:
        return json.loads(path.read_text())
    return None


async def gather(targets: list[tuple[str, str]], on_site, shots: int) -> list[dict]:
    """Capture everything concurrently; hosts are paced individually."""
    manners, gate, results = netsafe.Manners(), asyncio.Semaphore(10), []

    async def one(group: str, url: str, http: httpx.AsyncClient):
        row = cached(url)
        if row is None:
            async with gate:
                try:
                    row = await asyncio.wait_for(read_site(url, http, manners), 30)
                except (httpx.HTTPError, netsafe.Blocked, asyncio.TimeoutError, ValueError) as err:
                    row = {"url": url, "host": netsafe.host(url), "skipped": str(err)[:120] or type(err).__name__}
            if not row.get("skipped"):
                (config.CORPUS / f"{row['host']}.json").write_text(json.dumps(row))
        row = {**row, "group": group}
        results.append(row)
        on_site(row)

    async with netsafe.client() as http:
        await asyncio.gather(*(one(g, u, http) for g, u in targets))
    good = [r for r in results if not r.get("skipped")]
    for row in pick_for_screens(good, shots):
        if not (config.CORPUS / f"{row['host']}.jpg").exists():
            try:
                await asyncio.wait_for(screenshot(row), 40)
            except (BrowserError, asyncio.TimeoutError, OSError):
                continue
        row["shot"] = (config.CORPUS / f"{row['host']}.jpg").exists()
        if row["shot"]:
            on_site(row)
    return sorted(results, key=lambda r: -r.get("score", 0))


def pick_for_screens(rows: list[dict], count: int) -> list[dict]:
    """Best few from every group, so the wall of references is varied."""
    out, groups = [], {}
    for row in sorted(rows, key=lambda r: -r["score"]):
        groups.setdefault(row["group"], []).append(row)
    while len(out) < count and any(groups.values()):
        for group in list(groups):
            if groups[group] and len(out) < count:
                out.append(groups[group].pop(0))
    return out


async def read_site(url: str, http: httpx.AsyncClient, manners: netsafe.Manners) -> dict:
    ok, why = await manners.allowed(url, http)
    if not ok:
        raise netsafe.Blocked(why)
    await manners.wait(url)
    started = time.monotonic()
    response = await netsafe.get(url, http, 3_000_000)
    elapsed = time.monotonic() - started
    if netsafe.challenge(response):
        raise netsafe.Blocked("site asks for verification, so it is skipped")
    if response.status_code != 200:
        raise netsafe.Blocked(f"HTTP {response.status_code}")
    opted_out = netsafe.reserved(response)
    if opted_out:
        raise netsafe.Blocked(f"opted out of analysis ({opted_out})")
    soup = await asyncio.to_thread(BeautifulSoup, response.text, "lxml")
    css, sheets = " ".join(t.get_text() for t in soup.find_all("style"))[:400_000], 0
    for link in soup.select("link[rel~=stylesheet][href]")[:4]:
        href = urljoin(str(response.request.url), link["href"])
        allowed, _ = await manners.allowed(href, http)
        if not allowed:
            continue
        await manners.wait(href)
        try:
            sheet = await netsafe.get(href, http, 1_200_000)
        except (httpx.HTTPError, netsafe.Blocked):
            continue
        if sheet.status_code == 200:
            css += "\n" + sheet.text
            sheets += 1
    page, style = await asyncio.to_thread(read_page, soup), await asyncio.to_thread(read_css, css)
    row = {"url": url, "host": netsafe.host(url), "title": (soup.title.get_text(strip=True) if soup.title else "")[:90],
           "bytes": len(response.content), "css_bytes": len(css), "ttfb": round(elapsed, 2), **page, **style}
    row["scores"] = scores(row)
    row["score"] = round(sum(row["scores"].values()) / len(row["scores"]))
    return row


def read_page(soup: BeautifulSoup) -> dict:
    scripts = [s.get("src", "") for s in soup.find_all("script")]
    blob = " ".join(scripts).lower()
    ctas = []
    for el in soup.select("a, button")[:260]:
        text = " ".join(el.get_text(" ", strip=True).split())
        if 3 <= len(text) <= 32 and CTA_WORDS.search(text):
            ctas.append(text)
    levels = [int(h.name[1]) for h in soup.find_all(re.compile("^h[1-4]$"))]
    images = soup.find_all("img")
    return {"sections": len(soup.find_all("section")) or len(soup.select("main > div")), "h1": levels.count(1),
            "headings": len(levels), "nav": len(soup.select("nav a")[:40]), "forms": len(soup.find_all("form")),
            "fields": len(soup.select("form input:not([type=hidden])")), "ctas": list(dict.fromkeys(ctas))[:8],
            "images": len(images), "alt": round(sum(1 for i in images if i.get("alt") is not None) / len(images), 2) if images else 1,
            "video": len(soup.find_all("video")), "lang": bool(soup.html and soup.html.get("lang")), "landmarks": bool(soup.find("main")),
            "scripts": len(scripts), "motion": sorted({v for k, v in MOTION_LIBS.items() if k in blob}),
            "jsonld": len(soup.select('script[type="application/ld+json"]'))}


def read_css(css: str) -> dict:
    low = css.lower()
    families, colors, radii, sizes = Counter(), Counter(), Counter(), Counter()
    for m in re.finditer(r"font-family\s*:\s*([^;}{]+)", low):
        first = m.group(1).split(",")[0].strip(" \"'")
        if first and not first.startswith(("var(", "inherit", "-apple", "system", "monospace", "sans-serif", "serif", "initial")):
            families[first] += 1
    for token in re.findall(r"#[0-9a-f]{6}\b|#[0-9a-f]{3}\b", low):
        colors[token if len(token) == 7 else "#" + "".join(c * 2 for c in token[1:])] += 1
    for v in re.findall(r"border-radius\s*:\s*([\d.]+(?:px|rem|%))", low):
        radii[v] += 1
    for v in re.findall(r"font-size\s*:\s*([\d.]+)px", low):
        sizes[float(v)] += 1
    rules = [r for r in tinycss2.parse_stylesheet(css[:300_000], skip_comments=True, skip_whitespace=True)]
    at = Counter(r.at_keyword.lower() for r in rules if r.type == "at-rule")
    return {"families": [f for f, _ in families.most_common(4)], "colors": [c for c, _ in colors.most_common(8)],
            "radii": [r for r, _ in radii.most_common(3)], "biggest": max(sizes, default=0),
            "modern": sorted(k for k, test in {
                "custom properties": "--" in low and "var(--" in low, "grid": "display:grid" in low.replace(" ", ""),
                "subgrid": "subgrid" in low, "container queries": "@container" in low, "clamp": "clamp(" in low, "layers": "@layer" in low,
                "has": ":has(" in low, "oklch": "oklch(" in low, "scroll timelines": "animation-timeline" in low,
                "view transitions": "view-transition" in low, "variable fonts": "font-variation-settings" in low,
                "reduced motion": "prefers-reduced-motion" in low, "dark mode": "prefers-color-scheme" in low,
                "balance": "text-wrap" in low, "masks": "mask-image" in low, "blend": "mix-blend-mode" in low}.items() if test),
            "keyframes": at.get("keyframes", 0), "transitions": low.count("transition"), "hover": low.count(":hover"),
            "focus": low.count(":focus-visible")}


def scores(r: dict) -> dict:
    """Simple published formulas, 0 to 100. They rank references; they do not claim to measure taste."""
    cap = lambda v: round(max(0, min(100, v)))
    distinct = len(set(r["colors"]))
    return {
        "css": cap(len(r["modern"]) * 8 + min(20, r["focus"] * 2)),
        "type": cap(40 + (25 if 1 <= len(r["families"]) <= 3 else 0) + (20 if r["biggest"] >= 56 else 8) + (15 if "clamp" in r["modern"] else 0)),
        "colour": cap(95 - abs(distinct - 6) * 7),
        "creativity": cap(20 + len(r["motion"]) * 16 + min(30, r["keyframes"] * 2) + (14 if r["video"] else 0)),
        "conversion": cap(35 + min(30, len(r["ctas"]) * 7) + (15 if 0 < r["fields"] <= 6 else 0) + (20 if 3 <= r["nav"] <= 24 else 5)),
        "speed": cap(105 - r["bytes"] / 22_000 - r["css_bytes"] / 26_000 - r["scripts"] * .9 - r["ttfb"] * 9),
        "access": cap(25 + r["alt"] * 30 + 15 * r["lang"] + 15 * r["landmarks"] + (15 if r["h1"] == 1 else 0)),
    }


async def only_public(route) -> None:
    """A reference page may not make our browser reach anything on this machine or network."""
    try:
        if route.request.url.startswith(("data:", "blob:")):
            return await route.continue_()
        await netsafe.assert_public(route.request.url)
        await route.continue_()
    except netsafe.Blocked:
        await route.abort()


async def screenshot(row: dict) -> None:
    async with browser.page(1440, 900, user_agent=config.CRAWLER_UA, reduced_motion="reduce") as tab:
        await tab.route("**/*", only_public)
        response = await tab.goto(row["url"], wait_until="domcontentloaded", timeout=22_000)
        await tab.wait_for_timeout(2500)
        if response is None or response.status >= 400:
            return
        head = (await tab.content())[:6000].lower()
        if any(s in head for s in ("captcha", "just a moment", "access denied")):
            return
        raw = await tab.screenshot(type="jpeg", quality=70)
    Image.open(io.BytesIO(raw)).convert("RGB").resize((960, 600)).save(config.CORPUS / f"{row['host']}.jpg", quality=72)


# ---- visual fingerprints (originality and palette) -----------------------------------
def fingerprint(path: Path) -> dict:
    """Perceptual hash, edge layout and colour layout of one screen."""
    img = Image.open(path).convert("RGB").resize((960, 600))
    grey = np.asarray(img.convert("L").resize((48, 30)), dtype=float)
    gy, gx = np.gradient(grey)
    edges = np.hypot(gx, gy)
    lab = np.asarray(img.convert("LAB").resize((12, 8)), dtype=float)
    unit = lambda a: (a - a.mean()) / (a.std() + 1e-6)
    return {"phash": imagehash.phash(img, 12), "edges": unit(edges).ravel(), "lab": unit(lab).ravel()}


def similarity(a: dict, b: dict) -> float:
    """0 to 1. Weighted: structure first, then colour layout."""
    ph = 1 - (a["phash"] - b["phash"]) / (12 * 12)
    corr = lambda k: max(0.0, float(np.mean(a[k] * b[k])))
    return round(0.4 * max(0.0, (ph - 0.5) * 2) + 0.35 * corr("edges") + 0.25 * corr("lab"), 3)


def palette(path: Path, count: int = 6) -> list[str]:
    img = np.asarray(Image.open(path).convert("RGB").resize((96, 60)), dtype=float).reshape(-1, 3)
    model = KMeans(count, n_init=2, random_state=1).fit(img)
    order = np.argsort(-np.bincount(model.labels_, minlength=count))
    return ["#%02x%02x%02x" % tuple(int(v) for v in model.cluster_centers_[i]) for i in order]


def digest(rows: list[dict]) -> dict:
    """What the corpus shows, in numbers the strategy agent can cite."""
    good = [r for r in rows if not r.get("skipped")]
    count = lambda key: Counter(v for r in good for v in r[key])
    return {"studied": len(good), "skipped": len(rows) - len(good),
            "families": count("families").most_common(14), "techniques": count("modern").most_common(12),
            "motion": count("motion").most_common(8), "ctas": count("ctas").most_common(16),
            "average": {k: round(sum(r["scores"][k] for r in good) / max(1, len(good))) for k in (good[0]["scores"] if good else {})},
            "by_group": dict(Counter(r["group"] for r in good)),
            "top": [{"site": r["host"], "group": r["group"], "scores": r["scores"], "fonts": r["families"][:2], "modern": r["modern"][:7],
                     "motion": r["motion"], "ctas": r["ctas"][:3]} for r in sorted(good, key=lambda r: -r["score"])[:18]]}
