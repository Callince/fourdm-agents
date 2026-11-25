"""Everything the design needs as files: drawings and pictures from Figma, original photos, typefaces and outlined words."""
from __future__ import annotations

import asyncio
import io
import os
import re
from pathlib import Path

from lxml import etree
from PIL import Image

from .. import browser, fonts, media
from ..sir import Asset
from . import svg
from .client import Figma
from .decode import everything, words

Image.MAX_IMAGE_PIXELS = 90_000_000


def shape(w: float, h: float) -> str:
    return "square" if 0.85 < w / max(h, 1) < 1.18 else "landscape" if w > h else "portrait"


def scale_for(box: list[float]) -> float:
    w, h = max(box[2], 1), max(box[3], 1)
    want = 3 if max(w, h) <= 160 else 2 if w <= 1000 else 1.5 if w <= 2000 else 1
    while want > 0.5 and w * want * h * want > 26_000_000:
        want = {3: 2, 2: 1.5, 1.5: 1, 1: 0.75, 0.75: 0.5}[want]
    return want


def clean_svg(data: bytes, prefix: str, crop: list[float] | None = None) -> str:
    """Figma's vector, stripped to shapes, with its own ids and cropped by its viewBox."""
    text = media.lint_svg_upload(re.sub(rb"<style.*?</style>", b"", data, flags=re.S))
    root = etree.fromstring(text.encode())
    box = [float(v) for v in re.split(r"[\s,]+", root.get("viewBox") or f"0 0 {root.get('width', 1)} {root.get('height', 1)}")]
    if crop and (abs(crop[0]) > 0.002 or abs(crop[1]) > 0.002 or crop[2] < 0.998 or crop[3] < 0.998):
        box = [box[0] + crop[0] * box[2], box[1] + crop[1] * box[3], crop[2] * box[2], crop[3] * box[3]]
    for a in ("width", "height", "id"):
        root.attrib.pop(a, None)
    root.set("viewBox", " ".join(f"{v:.3f}".rstrip("0").rstrip(".") for v in box))
    root.set("preserveAspectRatio", "none")
    out = etree.tostring(root, encoding="unicode")
    for name in set(re.findall(r'\bid="([^"]+)"', out)):
        safe = f"{prefix}{re.sub(r'[^A-Za-z0-9]', '', name)[:24]}"
        out = out.replace(f'id="{name}"', f'id="{safe}"').replace(f"url(#{name})", f"url(#{safe})").replace(f'href="#{name}"', f'href="#{safe}"')
    out = re.sub(r"(\d+\.\d{2})\d+", r"\1", out)
    return re.sub(r"\s*\n\s*", "", out)


class Store:
    """Assigns asset ids and writes the files for one project."""

    def __init__(self, job_dir: Path, figma: Figma):
        self.dir, self.figma = job_dir, figma
        self.assets: dict[str, Asset] = {}
        self.art: dict = {}
        self.photos: dict[str, str] = {}
        self.files: dict[str, Path] = {}
        self.missing: list[str] = []
        self.tabs = browser.Tabs(4)
        self.workers = max(4, (os.cpu_count() or 4))  # drawings and photos are encoded side by side, one per core

    def add(self, w: float, h: float, alt: str, manifest: dict, what: str, source: str) -> str:
        aid = f"a{len(self.assets) + 1}"
        self.assets[aid] = Asset(id=aid, shape=shape(w, h), brief=what, alt=alt, origin="upload", licence="Client's own design, rights confirmed by the client", source=source, media=manifest)
        media.ledger_add(self.dir, {"asset": aid, "origin": "upload", "licence": "Client's own design, rights confirmed by the client", "source": source, "alt": alt, "brief": what[:120]})
        return aid

    async def drawings(self, pages: list[dict], art: dict[str, dict], progress) -> None:
        """Vectors stay vectors while they are small and simple. Anything else is drawn in a browser and kept as a picture."""
        uses: dict[tuple, dict] = {}
        for page in pages:
            for n in everything(page):
                if n["t"] == "art" and n["w"] > 0.4 and n["h"] > 0.4:
                    uses.setdefault((n["sig"], tuple(round(c, 4) for c in n["crop"])), n)
        gate = asyncio.Semaphore(self.workers)

        async def one(key: tuple, n: dict):
            a = art[key[0]]
            async with gate:
                try:
                    made = await self._draw(a, list(key[1]), n)
                except Exception as err:  # noqa: BLE001
                    from .. import doctor
                    if doctor.environmental(err):
                        raise  # the machine failed: the step stops and is repaired, it does not limp on
                    made = None  # one drawing that cannot be drawn is reported, never the end of the build
                progress()
                if made:
                    self.art[key] = {"asset": made, "alt": n.get("alt") or ""}
                else:
                    self.missing.append(a["name"] or "a drawing")
        try:
            await browser.together(one(k, n) for k, n in uses.items())
        finally:
            await self.tabs.close()

    async def _draw(self, a: dict, crop: list[float], n: dict) -> str | None:
        b = a["box"]
        view = [b[0] + crop[0] * b[2], b[1] + crop[1] * b[3], max(crop[2] * b[2], 0.5), max(crop[3] * b[3], 0.5)]
        scale = scale_for([0, 0, view[2], view[3]])
        if a["m"] is None:
            return None
        text, raster, missing = await asyncio.to_thread(svg.draw, a["node"], a["m"], view, f"v{svg.digest(a['id'] + str(crop))[:5]}", self.files, scale)
        if missing and a["photo"] and "<path" not in text and "<image" not in text:
            return None
        label = n.get("alt") or ""
        if not raster and len(text) <= 30_000 and "<path" in text:
            manifest = {"svg": text, "w": max(1, round(n["w"])), "h": max(1, round(n["h"]))}
            if len(text) > 2200:  # kept as a file, so the page itself stays light
                (self.dir / "media").mkdir(exist_ok=True)
                manifest["file"] = f"g{svg.digest(text)}.svg"
                sized = text.replace("<svg ", f'<svg width="{manifest["w"]}" height="{manifest["h"]}" ', 1)  # its own size, so every browser knows it
                (self.dir / "media" / manifest["file"]).write_text(sized)
            return self.add(n["w"], n["h"], label, manifest, a["name"], "Figma design")
        wide, tall = max(1, round(view[2] * scale)), max(1, round(view[3] * scale))
        async with self.tabs.tab(scale, max(1, min(4000, round(view[2]))), max(1, min(8000, round(view[3])))) as tab:
            await tab.set_content(f'<style>html,body{{margin:0;background:transparent}}svg{{display:block;width:{view[2]}px;height:{view[3]}px}}</style>{text}', wait_until="load")
            await tab.evaluate("() => Promise.all([...document.querySelectorAll('image')].map(i => { const m = new Image(); m.src = i.href.baseVal; return m.decode().catch(() => 0); }))")
            data = await tab.locator("svg").first.screenshot(omit_background=True, type="png", timeout=60_000)
        img = await asyncio.to_thread(lambda: Image.open(io.BytesIO(data)).convert("RGBA"))
        if img.getextrema()[3][1] == 0:
            return None
        _ = (wide, tall)
        manifest = await asyncio.to_thread(media.exact, img, self.dir / "media", f"d{svg.digest(a['id'] + str(crop))}")
        return self.add(n["w"], n["h"], label, manifest, a["name"], "Figma design")

    async def pictures(self, refs: set[str], show: set[str], progress) -> None:
        """Every original photo the design uses. Those in `show` are backgrounds in their own right; the rest go into drawings."""
        if not refs:
            return
        links = await self.figma.fills()
        gate = asyncio.Semaphore(self.workers)

        async def one(ref: str):
            async with gate:
                path = await self.figma.picture(ref, links)
                progress()
                if path is None:
                    self.missing.append(f"photo {ref[:8]}")
                    return
                try:
                    img = await asyncio.to_thread(media.safe_open, path.read_bytes())
                except media.BadMedia:
                    self.missing.append(f"photo {ref[:8]}")
                    return
                self.files[ref] = path
                if ref not in show:
                    return
                manifest = await asyncio.to_thread(media.exact, img, self.dir / "media", f"p{ref[:6]}")
                self.photos[ref] = self.add(img.width, img.height, "", manifest, "photo in the design", "Figma design")
        await browser.together(one(r) for r in sorted(refs))

    async def outlines(self, pages: list[dict], families: set[str], progress) -> int:
        """Words set in a typeface we may not serve: Figma's own outlines of them."""
        groups: dict[str, list[dict]] = {}
        for page in pages:
            for n in everything(page):
                if n["t"] == "text" and (n["text"]["family"] in families or any(r.get("style", {}).get("family") in families for r in n["text"]["runs"])):
                    groups.setdefault(n["sig"], []).append(n)
        first = {sig: ns[0]["id"] for sig, ns in groups.items()}
        got = await self.figma.render(list(first.values()), "svg", 1, lambda i: progress())
        count = 0
        for sig, nodes in groups.items():
            path = got.get(first[sig])
            if path is None:
                continue
            try:
                svg = clean_svg(path.read_bytes(), f"t{sig[:6]}")
            except (media.BadMedia, etree.XMLSyntaxError, ValueError):
                continue
            ink = nodes[0]["ink"]
            aid = self.add(ink[2], ink[3], "", {"svg": svg, "w": round(ink[2]), "h": round(ink[3])}, words(nodes[0]["text"])[:60], "Figma design")
            for n in nodes:
                self.art[("type", n["id"])] = {"asset": aid, "box": {"x": n["ink"][0], "y": n["ink"][1], "w": n["ink"][2], "h": n["ink"][3], "z": n["z"]}}
                count += 1
        return count


def image_refs(art: dict[str, dict]) -> set[str]:
    out: set[str] = set()

    def walk(n):
        out.update(f["imageRef"] for f in n.get("fills") or [] if f.get("imageRef") and f.get("visible", True))
        for k in n.get("children") or []:
            walk(k)
    for a in art.values():
        walk(a["node"])
    return out


def used_fonts(pages: list[dict]) -> dict[str, dict]:
    out: dict[str, dict] = {}
    for page in pages:
        for n in everything(page):
            if n["t"] != "text":
                continue
            for style in [n["text"]] + [{**{k: n["text"].get(k) for k in ("family", "weight", "italic")}, **r["style"]} for r in n["text"]["runs"] if r.get("style")]:
                f = out.setdefault(style["family"], {"weights": set(), "italic": False, "uses": 0})
                f["weights"].add(int(style.get("weight") or 400))
                f["italic"] = f["italic"] or bool(style.get("italic"))
                f["uses"] += 1
    return out


async def typefaces(pages: list[dict], own: dict[str, dict]) -> tuple[dict[str, dict], list[str]]:
    """Open families are fetched, uploaded ones are used, and what is left is named so it can be asked for."""
    ready, missing = {}, []
    for name, f in used_fonts(pages).items():
        found = own.get(name.lower()) or await fonts.fetch_any(name, sorted(f["weights"]), f["italic"])
        if found:
            ready[name] = found
        else:
            missing.append(name)
    return ready, missing
