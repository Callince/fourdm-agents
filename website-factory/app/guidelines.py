"""Reads brand guideline documents the way a designer does: page by page, with eyes. Rules become law for the build; logos and patterns are cut out and filed."""
from __future__ import annotations

import asyncio
import io
import re
from pathlib import Path

import numpy as np
from PIL import Image

from . import brandkit, llm, media, readers, store
from .agents import think

CUT = ("logo", "icon", "pattern", "product", "picture")


def page_images(path: Path, limit: int = 36) -> list[Image.Image]:
    """Every page as a picture: PDF and Illustrator directly, Photoshop and pictures as they are."""
    suffix = path.suffix.lower()
    if suffix in (".pdf", ".ai"):
        import pypdfium2 as pdfium
        doc = pdfium.PdfDocument(path.read_bytes())
        return [doc[n].render(scale=min(2.0, 1500 / max(*doc[n].get_size(), 1))).to_pil().convert("RGB") for n in range(min(len(doc), limit))]
    if suffix in (".png", ".jpg", ".jpeg", ".webp"):
        return [media.safe_open(path.read_bytes()).convert("RGB")]
    if suffix in (".psd", ".psb"):
        from psd_tools import PSDImage
        img = PSDImage.open(path).composite()
        return [img.convert("RGB")] if img else []
    return []


def crop(path: Path, page: int, box: list[float]) -> Image.Image | None:
    """The same region again at print sharpness."""
    x0, y0, x1, y1 = (max(0.0, min(1.0, float(v))) for v in box)
    if x1 - x0 < 0.02 or y1 - y0 < 0.01:
        return None
    if path.suffix.lower() in (".pdf", ".ai"):
        import pypdfium2 as pdfium
        p = pdfium.PdfDocument(path.read_bytes())[page]
        w, h = p.get_size()
        scale = min(6.0, 2200 / max(w * (x1 - x0), h * (y1 - y0), 1), 9000 / max(w, h))
        img = p.render(scale=scale, crop=(x0 * w, (1 - y1) * h, (1 - x1) * w, y0 * h)).to_pil()
    else:
        whole = page_images(path)
        if page >= len(whole):
            return None
        img = whole[page]
        img = img.crop((round(x0 * img.width), round(y0 * img.height), round(x1 * img.width), round(y1 * img.height)))
    return img.convert("RGB")


def lift(img: Image.Image) -> Image.Image:
    """Cut a mark off its flat background and trim it. Anything on a photograph is left as it is."""
    a = np.asarray(img, dtype=np.int16)
    edge = np.concatenate([a[0], a[-1], a[:, 0], a[:, -1]])
    back = np.median(edge, axis=0)
    if np.abs(edge - back).max(axis=1).mean() > 9:
        return img
    off = np.abs(a - back).max(axis=2)
    alpha = np.clip((off - 10) * 255 / 46, 0, 255).astype(np.uint8)
    out = img.convert("RGBA")
    out.putalpha(Image.fromarray(alpha))
    box = out.getbbox()
    return out.crop(box) if box else img


RULES = """You are a senior brand manager studying a client's brand guidelines so a website can obey them exactly. Read what is written and what is shown. Report only what these pages state or plainly show. Never invent a value.
For every logo, icon set, pattern or key picture worth reusing, give its page number and its box as fractions of the page [left, top, right, bottom], tight but with a little air."""
SHAPE = """Return JSON:
{"is_guideline": true|false, "colors": [{"name": "", "hex": "#rrggbb", "role": "primary|secondary|accent|background|text", "share": "percentage if stated"}], "never_colors": ["hex or description"],
 "type": {"display": "family for headings", "text": "family for reading", "notes": ["sizes, weights, case, spacing rules"]},
 "logo": ["clear space, minimum size, allowed backgrounds, forbidden treatments"], "imagery": ["how photographs look, and what to avoid"], "graphics": ["patterns, shapes, lines, corners, icons"], "layout": ["grid, margins, alignment, white space"],
 "voice": ["tone rules"], "say": ["preferred words"], "never_say": ["forbidden words"], "taglines": [""], "do": [""], "dont": [""],
 "cut": [{"page": 1, "kind": "logo|icon|pattern|product|picture", "name": "for example primary logo, reversed on green", "box": [0,0,1,1]}]}"""


async def study(ctx, path: Path, name: str) -> dict:
    """One document. Returns what it laid down, already stored."""
    sid = next((s["id"] for s in brandkit.sources(ctx.job) if s["name"] == name), None) or brandkit.source(ctx.job, path.suffix.strip(".") or "file", name, name)
    pages = await asyncio.to_thread(page_images, path)
    words = [p["name"] for p in brandkit.find(ctx.job, "copy", limit=600) if p["source"] == sid]
    merged: dict = {}
    if llm.available() and ctx.tier["name"] != "draft" and (pages or words):
        folder = store.job_dir(ctx.job) / "review"
        folder.mkdir(exist_ok=True)
        shots = []
        for n, img in enumerate(pages):
            p = folder / f"guide-{sid}-{n}.jpg"
            img.thumbnail((1100, 1100))
            img.save(p, quality=80)
            shots.append(p)
        groups = [list(range(k, min(k + 6, len(shots)))) for k in range(0, len(shots), 6)] or [[]]

        async def part(nums: list[int]):
            async def call():
                return await llm.ask_json(ctx.job, "Guidelines Analyst", "maker", RULES, f"DOCUMENT {name}. These are pages {', '.join(str(n + 1) for n in nums) or 'as text only'} in order.\n{think.untrusted('document text', words[:120] if not nums else words[nums[0] * 14:nums[-1] * 14 + 60])}\n{SHAPE}",
                                          images=[llm.image_block(shots[n], 1000) for n in nums], max_tokens=5000, effort="low")
            return await think.run(ctx, "Guidelines Analyst", f"Studying {name}" + (f", pages {nums[0] + 1} to {nums[-1] + 1}" if nums else ""), call, dict)
        for got in await asyncio.gather(*(part(g) for g in groups)):
            for k, v in (got or {}).items():
                if isinstance(v, list):
                    merged[k] = merged.get(k, []) + [x for x in v if x and x not in merged.get(k, [])]
                elif isinstance(v, dict):
                    old = merged.get(k, {})
                    merged[k] = {kk: (old.get(kk, []) + vv if isinstance(vv, list) else old.get(kk) or vv) for kk, vv in {**old, **v}.items()}
                elif v and not merged.get(k):
                    merged[k] = v
    law = {}
    if merged.get("is_guideline"):
        law = {"colors": [{**c, "hex": c["hex"].lower()} for c in merged.get("colors", []) if isinstance(c, dict) and re.fullmatch(r"#[0-9a-fA-F]{6}", str(c.get("hex", "")))][:16], "type": {k: v for k, v in (merged.get("type") or {}).items() if v},
               **{k: [str(x)[:200] for x in merged.get(k, []) if isinstance(x, str)][:14] for k in ("never_colors", "logo", "imagery", "graphics", "layout", "voice", "say", "never_say", "taglines", "do", "dont")}}
        brandkit.put(sid, ctx.job, "rule", f"Rules from {name}", {k: v for k, v in law.items() if v}, uses=50)
        for c in law["colors"]:
            brandkit.put(sid, ctx.job, "color", c["hex"], {"value": c["hex"], "as": ["guideline"], "name": c.get("name", ""), "role": c.get("role", "")}, uses=60)
        for role in ("display", "text"):
            if law["type"].get(role):
                brandkit.put(sid, ctx.job, "font", str(law["type"][role])[:60], {"family": str(law["type"][role])[:60], "role": role, "as": "guideline"}, uses=60)
    cut = 0
    folder = store.job_dir(ctx.job) / "library"
    folder.mkdir(exist_ok=True)
    for n, c in enumerate([c for c in merged.get("cut", []) if isinstance(c, dict) and c.get("kind") in CUT][:24]):
        try:
            img = await asyncio.to_thread(crop, path, int(c.get("page", 1)) - 1, c.get("box") or [])
            if img is None or min(img.size) < 40:
                continue
            if c["kind"] in ("logo", "icon", "pattern"):
                img = await asyncio.to_thread(lift, img)
            file = f"{sid}-cut{n}.png"
            img.save(folder / file)
            brandkit.put(sid, ctx.job, c["kind"], str(c.get("name") or c["kind"])[:120], {"rights": "own", "page": f"{name}, page {c.get('page')}", "w": img.width, "h": img.height, "quality": 80}, file, 8 if c["kind"] == "logo" else 3)
            cut += 1
        except (ValueError, TypeError, OSError, IndexError):
            continue
    if law or cut:
        ctx.say(f"{name}: {len(law.get('colors', []))} brand colours, {cut} assets cut out, {sum(len(v) for v in law.values() if isinstance(v, list))} rules now in force", "good")
    return law


async def tag(ctx) -> int:
    """Every picture is looked at once and described, so it can be called by meaning."""
    rows = [p for p in brandkit.find(ctx.job, limit=1500) if p["kind"] in ("picture", "product", "page") and p["file"] and not p["file"].endswith(".svg") and not (p["value"] or {}).get("about")][:72]
    if not rows or not llm.available() or ctx.tier["name"] == "draft":
        return 0
    folder = store.job_dir(ctx.job) / "library"
    thumbs = store.job_dir(ctx.job) / "review" / "tags"
    thumbs.mkdir(parents=True, exist_ok=True)
    ready = []
    for p in rows:
        src = folder / p["file"]
        if not src.exists():
            continue
        small = thumbs / f"{p['id']}.jpg"
        try:
            with Image.open(src) as img:
                img = img.convert("RGBA")
                back = Image.new("RGBA", img.size, "#e9e9ee")
                back.alpha_composite(img)
                back.convert("RGB").resize((420, max(40, round(420 * img.height / img.width)))).save(small, quality=78)
        except OSError:
            continue
        ready.append((p, small))

    async def batch(group):
        async def call():
            def check(v):
                think.assert_keys(v, "pictures")
                return v
            return await llm.ask_json(ctx.job, "Picture Librarian", "bulk", "You catalogue a brand's pictures for designers. Describe only what is visible. Never guess a person's name or identity.",
                                      f"Pictures in order: {[p['id'] for p, _ in group]}\nReturn {{\"pictures\": [{{\"id\": 0, \"kind\": \"product|people|place|texture|picture|logo|unusable\", \"about\": \"what it shows, 6 to 14 words\", \"use\": \"hero|feature|detail|background|portrait\", \"mood\": \"2 words\", \"words_on_it\": true, \"quality\": 0-100, \"why_unusable\": \"screenshot, banner full of text, blurry, icon, or empty\"}}]}}",
                                      images=[llm.image_block(f, 420) for _, f in group], max_tokens=3500, effort="low", check=check)
        return (await think.run(ctx, "Picture Librarian", "Describing every picture", call, lambda: {"pictures": []})).get("pictures", [])
    groups = [ready[k:k + 12] for k in range(0, len(ready), 12)]
    done, ids = 0, {p["id"]: p for p, _ in ready}
    for rows_ in await asyncio.gather(*(batch(g) for g in groups)):
        for r in rows_:
            p = ids.get(r.get("id"))
            if p is None:
                continue
            kind = r.get("kind") if r.get("kind") in ("product", "people", "place", "texture", "picture", "logo") else p["kind"]
            brandkit.change(ctx.job, p["id"], kind=kind if p["kind"] != "page" else "page", about=str(r.get("about", ""))[:160], use=str(r.get("use", ""))[:20], mood=str(r.get("mood", ""))[:40], words_on_it=bool(r.get("words_on_it")), quality=round((int(r.get("quality") or 50) + (p["value"].get("quality") or 50)) / 2), refused=r.get("kind") == "unusable" or None)
            done += 1
    return done


_ = (io, readers)
