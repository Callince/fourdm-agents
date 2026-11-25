"""Proof: the built page beside Figma's own picture of it, measured pixel by pixel."""
from __future__ import annotations

from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

from .. import browser

Image.MAX_IMAGE_PIXELS = 90_000_000
PASS_PAGE, PASS_BAND = 95.0, 90.0


async def shoot(url: str, width: int, out: Path, clock_hidden: str = "") -> Path:
    """The page as a visitor with a design-width screen sees it, without the factory's legal line."""
    async with browser.page(width, 1000, reduced_motion="reduce") as tab:
        await tab.goto(url, wait_until="load")
        await tab.add_style_tag(content=".fx-legal,.consent{display:none!important}.fx-head{position:absolute!important;width:100%;left:0;top:0}html{scrollbar-width:none}")
        total = await tab.evaluate("document.documentElement.scrollHeight")
        for y in range(0, total, 900):
            await tab.evaluate("y => scrollTo(0, y)", y)
            await tab.wait_for_timeout(60)
        await tab.evaluate("async () => { scrollTo(0, 0); await document.fonts.ready; const seen = [...document.images].filter(i => i.getClientRects().length); await Promise.race([Promise.all(seen.map(i => i.decode().catch(() => 0))), new Promise(r => setTimeout(r, 6000))]); }")
        await tab.wait_for_timeout(250)
        await tab.screenshot(path=str(out), full_page=True)
    return out


def reference(theirs: Path, page: dict) -> Image.Image:
    """Figma's picture, cropped to the page itself."""
    img = Image.open(theirs).convert("RGBA")
    back = Image.new("RGBA", img.size, "white")
    img = Image.alpha_composite(back, img).convert("RGB")  # where the design paints nothing, a browser shows white
    px, py, pw, ph = page.get("painted") or [0, 0, page["w"], page["h"]]
    if abs(img.width / img.height - page["w"] / page["h"]) < 0.002 * page["w"] / page["h"]:
        return img
    k = img.width / pw
    return img.crop((round(-px * k), round(-py * k), round((page["w"] - px) * k), round((page["h"] - py) * k)))


def compare(ours: Path, theirs: Path, page: dict, heat: Path | None = None) -> dict:
    """Share of pixels that agree. A pixel agrees when the colour is found within two pixels of the same place."""
    a = Image.open(ours).convert("RGB")
    b = reference(theirs, page)
    bands, base = page["bands"], page["w"]
    w = min(960, a.width)
    fit = lambda i: i.resize((w, max(1, round(i.height * w / i.width))), Image.BOX)
    a, b = fit(a), fit(b)
    h = max(a.height, b.height)
    grow = lambda i: i if i.height == h else pad(i, w, h)
    tall = abs(a.height - b.height) / max(b.height, 1)
    a, b = grow(a), grow(b)
    low, high = np.asarray(b.filter(ImageFilter.MinFilter(5)), dtype=np.int16), np.asarray(b.filter(ImageFilter.MaxFilter(5)), dtype=np.int16)
    x = np.asarray(a.filter(ImageFilter.BoxBlur(0.6)), dtype=np.int16)
    off = np.maximum(np.maximum(low - x, x - high), 0).max(axis=2)
    bad = off > 22
    # Flat colour proves nothing. The score counts only where either picture has detail: words, edges, pictures.
    detail = lambda i: (np.asarray(i.convert("L").filter(ImageFilter.MaxFilter(5)), dtype=np.int16) - np.asarray(i.convert("L").filter(ImageFilter.MinFilter(5)), dtype=np.int16)) > 26
    ink = detail(a) | detail(b) | bad
    share = lambda m, s: 100.0 if m[s].sum() == 0 else round(100 * (1 - bad[s][m[s]].mean()), 2)
    k = w / base
    rows = []
    for n, g in enumerate(bands):
        top, bottom = round(g["y"] * k), round((g["y"] + g["h"]) * k)
        part = bad[top:bottom]
        rows.append({"band": n, "y": round(g["y"]), "h": round(g["h"]), "score": float(share(ink, np.s_[top:bottom])) if part.size else 100.0})
    if heat is not None:
        base_img = Image.blend(b.convert("L").convert("RGB"), Image.new("RGB", b.size, "white"), 0.55)
        red = Image.new("RGB", b.size, (235, 20, 60))
        base_img.paste(red, (0, 0), Image.fromarray((bad * 200).astype(np.uint8)))
        base_img.save(heat, quality=78)
    return {"score": float(share(ink, np.s_[:])), "all": round(float(100 * (1 - bad.mean())), 2), "bands": rows, "height": round(100 * tall, 2), "bad": bad, "k": k}


def pad(i: Image.Image, w: int, h: int) -> Image.Image:
    out = Image.new("RGB", (w, h), "white")
    out.paste(i, (0, 0))
    return out


def worst(result: dict, page: dict, limit: int = 14) -> list[dict]:
    """The parts that disagree most, smallest part first, so a repair touches as little as possible."""
    from .decode import everything
    bad, k, out = result["bad"], result["k"], []
    for n in everything(page):
        x0, y0, x1, y1 = (round(v * k) for v in (n["x"], n["y"], n["x"] + n["w"], n["y"] + n["h"]))
        x0, y0 = max(0, x0), max(0, y0)
        part = bad[y0:y1, x0:x1]
        if part.size < 60:
            continue
        share = float(part.mean())
        if share > 0.14:
            out.append({"id": n["id"], "t": n["t"], "share": round(share, 3), "pixels": int(part.sum()), "area": int(part.size), "node": n})
    small = [o for o in out if not any(p is not o and p["area"] < o["area"] * 0.6 and inside(p["node"], o["node"]) for p in out)]
    return sorted(small, key=lambda o: -o["pixels"])[:limit]


def inside(a: dict, b: dict) -> bool:
    return a["x"] >= b["x"] - 1 and a["y"] >= b["y"] - 1 and a["x"] + a["w"] <= b["x"] + b["w"] + 1 and a["y"] + a["h"] <= b["y"] + b["h"] + 1
