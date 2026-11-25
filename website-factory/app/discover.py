"""Reads the client's own website (with their permission) and any design files they supply."""
from __future__ import annotations

import asyncio
import io
import json
import re
from urllib.parse import urljoin, urlsplit

import httpx
from bs4 import BeautifulSoup

from . import config, media, netsafe, research

PHONE = re.compile(r"(?<!\d)(?:\+?\d{1,3}[\s-]?)?(?:\(?\d{2,5}\)?[\s-]?)\d{3,5}[\s-]?\d{3,5}(?!\d)")
EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.]{2,}")


async def read_own_site(url: str, on_page, limit: int = 8) -> dict:
    """Crawl a handful of same-host pages. robots.txt applies here too."""
    url = netsafe.normalise(url)
    out: dict = {"url": url, "pages": [], "images": [], "phones": [], "emails": [], "colors": [], "families": [], "social": [], "logo": ""}
    manners = netsafe.Manners(0.6)
    async with netsafe.client() as http:
        ok, why = await manners.allowed(url, http)
        if not ok:
            raise netsafe.Blocked(why)
        queue, seen = [url], set()
        while queue and len(out["pages"]) < limit:
            current = queue.pop(0)
            key = current.split("#")[0].rstrip("/")
            if key in seen:
                continue
            seen.add(key)
            allowed, _ = await manners.allowed(current, http)
            if not allowed:
                continue
            await manners.wait(current)
            try:
                response = await netsafe.get(current, http, 3_000_000)
            except (httpx.HTTPError, netsafe.Blocked):
                continue
            if netsafe.challenge(response) or response.status_code != 200 or "html" not in response.headers.get("content-type", "html"):
                if not out["pages"] and netsafe.challenge(response):
                    raise netsafe.Blocked("the site asks for verification, so it was not read")
                continue
            soup = await asyncio.to_thread(BeautifulSoup, response.text, "lxml")
            final = str(response.request.url)
            if not out["pages"]:
                css = " ".join(t.get_text() for t in soup.find_all("style"))
                for link in soup.select("link[rel~=stylesheet][href]")[:3]:
                    try:
                        css += (await netsafe.get(urljoin(final, link["href"]), http, 900_000)).text
                    except (httpx.HTTPError, netsafe.Blocked):
                        continue
                style = research.read_css(css)
                out["colors"], out["families"] = style["colors"], style["families"]
                logo = soup.select_one('header img[src], [class*=logo] img[src], img[class*=logo][src], img[alt*=logo i][src]')
                out["logo"] = urljoin(final, logo["src"]) if logo else ""
                for a in soup.select("a[href]"):
                    h = netsafe.host(a["href"])
                    if any(h == s or h.endswith("." + s) for s in ("instagram.com", "facebook.com", "linkedin.com", "youtube.com", "x.com", "twitter.com")):
                        out["social"].append(a["href"])
            page = page_facts(soup, final)
            out["pages"].append({k: page[k] for k in ("url", "title", "description", "headings", "text")})
            out["images"] += page["images"]
            out["phones"] += page["phones"]
            out["emails"] += page["emails"]
            on_page(page)
            for a in soup.select("a[href]"):
                link = urljoin(final, a["href"]).split("#")[0]
                if netsafe.host(link) == netsafe.host(final) and not re.search(r"\.(pdf|jpe?g|png|webp|zip|docx?|mp4)$|/(cart|login|account|wp-admin|feed|tag)\b|\?", link, re.I):
                    queue.append(link)
            queue = list(dict.fromkeys(queue))[:40]
    for key in ("images", "phones", "emails", "social"):
        out[key] = list(dict.fromkeys(out[key]))[:24]
    return out


def page_facts(soup: BeautifulSoup, url: str) -> dict:
    meta = soup.find("meta", attrs={"name": "description"})
    phones = [a["href"][4:] for a in soup.select('a[href^="tel:"]')]
    emails = [a["href"][7:].split("?")[0] for a in soup.select('a[href^="mailto:"]')]
    images = []
    for img in soup.find_all("img"):
        src = img.get("data-src") or img.get("src") or ""
        if src and not src.startswith("data:") and not re.search(r"logo|icon|sprite|pixel|\.svg|\.gif", src, re.I):
            images.append(urljoin(url, src))
    for bad in soup(["script", "style", "noscript", "svg", "form"]):
        bad.decompose()
    text = " ".join(soup.get_text(" ", strip=True).split())
    return {"url": url, "title": soup.title.get_text(strip=True) if soup.title else "", "description": (meta.get("content", "") if meta else "")[:300],
            "headings": [h.get_text(" ", strip=True)[:110] for h in soup.find_all(re.compile("^h[1-3]$"))][:16],
            "text": text[:3500], "images": images[:12], "phones": phones[:4], "emails": (emails or EMAIL.findall(text))[:4]}


async def fetch_images(urls: list[str], limit: int = 10) -> list[tuple[str, bytes]]:
    """Download the client's own pictures. Called only after the content-rights attestation."""
    out, manners = [], netsafe.Manners(0.4)
    async with netsafe.client() as http:
        for url in urls[: limit * 2]:
            if len(out) >= limit:
                break
            try:
                ok, _ = await manners.allowed(url, http)
                if not ok:
                    continue
                await manners.wait(url)
                data = (await netsafe.get(url, http, 8_000_000)).content
                img = media.safe_open(data)
            except (httpx.HTTPError, netsafe.Blocked, media.BadMedia):
                continue
            if img.width >= 640 and img.height >= 420:
                out.append((url, data))
    return out


# ---- supplied designs: Figma, JSON tokens, HTML -----------------------------------------
async def read_figma(link: str) -> dict:
    token = config.secret("figma_token")
    m = re.search(r"figma\.com/(?:design|file)/([A-Za-z0-9]+)", link)
    if not m:
        return {"kind": "figma", "ready": False, "gaps": ["That does not look like a Figma file link."]}
    if not token:
        return {"kind": "figma", "ready": False, "gaps": ["Add a Figma access token in Settings so the file can be read."]}
    try:
        async with httpx.AsyncClient(timeout=40, headers={"X-Figma-Token": token}) as http:
            r = await http.get(f"https://api.figma.com/v1/files/{m.group(1)}", params={"depth": 5})
    except httpx.HTTPError as err:
        return {"kind": "figma", "ready": False, "gaps": [f"Figma could not be reached ({type(err).__name__})."]}
    if r.status_code != 200:
        return {"kind": "figma", "ready": False, "gaps": [f"Figma answered {r.status_code}. Check the link and that the token can view it."]}
    return figma_facts(r.json())


def figma_facts(doc: dict) -> dict:
    colors, families, sizes, frames, texts = {}, {}, set(), [], []

    def walk(node, depth=0):
        if node.get("type") == "FRAME" and depth <= 2:
            box = node.get("absoluteBoundingBox") or {}
            frames.append({"name": node.get("name"), "w": round(box.get("width") or 0)})
        for fill in node.get("fills") or []:
            c = fill.get("color")
            if fill.get("type") == "SOLID" and c and fill.get("visible", True):
                hexed = "#%02x%02x%02x" % tuple(round(c[k] * 255) for k in "rgb")
                colors[hexed] = colors.get(hexed, 0) + 1
        if node.get("type") == "TEXT":
            style = node.get("style", {})
            families[style.get("fontFamily")] = families.get(style.get("fontFamily"), 0) + 1
            sizes.add(style.get("fontSize"))
            texts.append(node.get("characters", "")[:160])
        for child in node.get("children") or []:
            walk(child, depth + 1)

    walk(doc.get("document", {}))
    widths = {f["w"] for f in frames}
    gaps = []
    if not any(w <= 480 for w in widths if w):
        gaps.append("No mobile frame. Phone layouts will be derived and listed in the report.")
    if not any(w >= 1200 for w in widths):
        gaps.append("No desktop frame at 1200 px or wider.")
    if len([s for s in sizes if s]) > 14:
        gaps.append(f"{len(sizes)} different font sizes. They will be mapped to one scale.")
    return {"kind": "figma", "ready": bool(frames), "name": doc.get("name"), "frames": frames[:30], "gaps": gaps,
            "colors": sorted(colors, key=lambda c: -colors[c])[:10], "families": [f for f in sorted(families, key=lambda f: -families[f]) if f][:4],
            "texts": texts[:60]}


def read_design_file(name: str, data: bytes) -> dict:
    if len(data) > 4_000_000:
        return {"kind": "file", "ready": False, "gaps": ["The file is larger than 4 MB."]}
    text = data.decode("utf-8", "replace")
    if name.lower().endswith(".json"):
        try:
            blob = json.dumps(json.loads(text))
        except ValueError:
            return {"kind": "json", "ready": False, "gaps": ["The JSON could not be parsed."]}
        colors = re.findall(r"#[0-9a-fA-F]{6}\b", blob)
        families = re.findall(r'"(?:fontFamily|font-family)"\s*:\s*(?:\{[^}]*"\$value"\s*:\s*)?"([^"]+)"', blob)
        return {"kind": "json", "ready": bool(colors), "colors": list(dict.fromkeys(c.lower() for c in colors))[:10],
                "families": list(dict.fromkeys(families))[:4], "texts": [], "gaps": [] if colors else ["No colour tokens found."]}
    soup = BeautifulSoup(text, "lxml")
    style = research.read_css(" ".join(t.get_text() for t in soup.find_all("style")))
    facts = page_facts(soup, "https://supplied.invalid/")
    return {"kind": "html", "ready": bool(facts["headings"]), "colors": style["colors"], "families": style["families"],
            "texts": facts["headings"], "gaps": [] if style["colors"] else ["No inline styles found, so colours come from the direction."]}


def png_bytes(img) -> bytes:
    out = io.BytesIO()
    img.save(out, "PNG")
    return out.getvalue()


def same_site(a: str, b: str) -> bool:
    return urlsplit(a).hostname == urlsplit(b).hostname
