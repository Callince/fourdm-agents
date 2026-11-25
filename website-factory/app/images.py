"""Image Maker: finds or makes pictures, each with a recorded licence."""
from __future__ import annotations

import asyncio
import re
from pathlib import Path

import httpx

from . import config, llm, media, netsafe, store, vector
from .sir import Asset, Site

# fal prices per image at about one megapixel (USD). Schnell for drafts, Dev for finished work.
FAL = {"schnell": ("fal-ai/flux/schnell", 0.003), "dev": ("fal-ai/flux/dev", 0.025)}
SIZES = {"landscape": "landscape_4_3", "portrait": "portrait_4_3", "square": "square_hd"}
SAFE = "No text, no lettering, no logos, no watermarks, no brand marks, no identifiable real people, no celebrities."


# Time a single picture may take. A service that stalls past this is dropped, not waited on.
PICTURE_SECONDS = {"schnell": 35, "dev": 60}


async def generate(asset: Asset, style: str, quality: str, job: str, seconds: float | None = None, hero: bool = False) -> bytes:
    """One picture, with a hard time limit. A slow finished-quality picture falls back once to the fast model."""
    try:
        return await asyncio.wait_for(_generate(asset, style, quality, job, hero), seconds or PICTURE_SECONDS[quality])
    except (asyncio.TimeoutError, httpx.TimeoutException):
        if quality == "schnell":
            raise netsafe.Blocked("the image service took too long")
    return await asyncio.wait_for(_generate(asset, style, "schnell", job, hero), PICTURE_SECONDS["schnell"])


async def _generate(asset: Asset, style: str, quality: str, job: str, hero: bool = False) -> bytes:
    model, usd = FAL[quality]
    body = {"prompt": prompt(asset, style, hero), "image_size": SIZES[asset.shape], "num_images": 1, "enable_safety_checker": True, "output_format": "jpeg"}
    if quality == "dev":
        body["num_inference_steps"] = 28
    async with llm.reserve(job, usd, "Image Maker"), httpx.AsyncClient(timeout=httpx.Timeout(PICTURE_SECONDS[quality], connect=10)) as http:
        r = await http.post(f"https://fal.run/{model}", json=body, headers={"Authorization": f"Key {config.secret('fal_key')}"})
        if r.status_code in (401, 402, 403):  # out of credit or key refused: the person is asked, pictures are not quietly swapped for artwork
            from . import blockers
            raise blockers.Blocked("credits" if r.status_code != 401 and "locked" in r.text.lower() or r.status_code == 402 else "key", "fal (AI pictures)", r.text[:200])
        if r.status_code != 200:
            raise netsafe.Blocked(f"image service answered {r.status_code}")
        store.add_spend(job, "Image Maker", f"fal:{model}", 0, 0, 0, usd, 0, True)  # billed once the service has answered
        data = r.json()
        if any(data.get("has_nsfw_concepts") or []):
            raise netsafe.Blocked("image held back by the safety check")
        url = data["images"][0]["url"]
        if not re.match(r"^https://([\w-]+\.)*fal\.(media|run|ai)/", url):
            raise netsafe.Blocked("unexpected image host")
        raw = (await http.get(url)).content
    return raw


# How each place on a page is framed, so a picture fits where it sits.
FRAMING = {
    "hero": "Wide editorial composition with the subject placed off-centre and calm, uncluttered space on one side; strong sense of place; shot to open a story.",
    "landscape": "Medium-wide frame, one clear subject, layered depth from foreground to background.",
    "portrait": "Vertical frame, subject filling the upper two thirds, natural perspective.",
    "square": "Tight, graphic composition around one subject, simple background.",
}
# What makes a machine picture look like stock. Said once, for every picture.
HONEST = ("Candid and unposed, as if taken by a good documentary photographer on assignment: real materials and wear, natural imperfections, believable light from a real source, "
          "true-to-life skin and fabric, gentle film-like grain. Not a stock photo, not glossy CGI, no oversaturation, no lens-flare, no symmetrical poster layout, no floating objects.")


def art_direction(site: Site, job: str) -> str:
    """One photographic recipe for the whole set, so every picture looks like it came from the same shoot and the same brand."""
    d = site.direction
    parts = []
    if d.get("image_style"):
        parts.append(str(d["image_style"]).strip().rstrip("."))
    pal = d.get("palette") or {}
    tones = [t for t in (tone(pal.get(k, "")) for k in ("accent", "second", "deep", "tint")) if t]
    if tones:
        parts.append(f"Colour grade that echoes the brand: {', '.join(dict.fromkeys(tones))} in props, light or surroundings, never as a flat filter")
    law = (d.get("law") or {}) if isinstance(d.get("law"), dict) else {}
    if law.get("imagery"):
        parts.append("The brand's own picture rules: " + "; ".join(str(x) for x in law["imagery"][:4]))
    feel = [str(x) for x in (d.get("feel") or [])[:4]]
    if feel:
        parts.append(f"Mood: {', '.join(feel)}")
    avoid = [str(x) for x in (d.get("avoid") or [])[:4]]
    try:
        from . import mind
        for b in mind.recall(job, "pictures, photography, imagery", "Image Maker", 10):
            if "imagery" not in (b.get("shapes") or []) or b["basis"] == "guessed":
                continue  # only what bears on pictures, and never a hunch
            if b["kind"] in ("avoid", "rejected"):
                avoid.append(b["text"][:90])
            elif b["kind"] in ("want", "feeling", "taste", "reference", "constraint"):
                parts.append(b["text"][:110].rstrip("."))
    except Exception:  # the mind only sharpens the recipe; a picture is never held up by it
        pass
    if avoid:
        parts.append("Avoid: " + "; ".join(dict.fromkeys(avoid))[:400])
    return ". ".join(parts)[:1400]


def prompt(asset: Asset, style: str, hero: bool = False) -> str:
    frame = FRAMING["hero"] if hero else FRAMING[asset.shape]
    return f"{asset.brief.strip().rstrip('.')}. {frame} {style + '. ' if style else ''}{HONEST} {SAFE}"[:2400]


def tone(value: str) -> str:
    """A brand colour in words a photographer would use."""
    m = re.fullmatch(r"#?([0-9a-fA-F]{6})", str(value).strip())
    if not m:
        return ""
    r, g, b = (int(m.group(1)[i:i + 2], 16) / 255 for i in (0, 2, 4))
    import colorsys
    h, l, s = colorsys.rgb_to_hls(r, g, b)
    if s < 0.12:
        return "charcoal" if l < 0.3 else "warm grey" if l < 0.7 else "off-white"
    names = ((15, "red"), (40, "terracotta orange"), (65, "ochre yellow"), (90, "olive"), (160, "green"), (195, "teal"), (250, "blue"), (285, "indigo"), (330, "plum"), (360, "red"))
    deg = h * 360
    name = next(n for limit, n in names if deg <= limit)
    if 15 < deg <= 65 and l < 0.35:
        return "dark brown"
    if 15 < deg <= 65 and l > 0.85:
        return "cream"
    return ("deep " if l < 0.3 else "pale " if l > 0.78 else "") + name


async def openverse(asset: Asset, used: set[str]) -> tuple[bytes, dict]:
    """CC0 or public-domain photographs only, so no attribution can be missed."""
    words = " ".join(w for w in re.findall(r"[a-z]{4,}", asset.alt.lower() or asset.brief.lower()) if w not in STOP)
    query = " ".join(words.split()[:4])
    ratio = {"landscape": "wide", "portrait": "tall", "square": "square"}[asset.shape]
    async with httpx.AsyncClient(timeout=25, headers={"User-Agent": config.CRAWLER_UA}) as http:
        for params in ({"q": query, "aspect_ratio": ratio}, {"q": " ".join(query.split()[:2])}):
            r = await http.get("https://api.openverse.org/v1/images/", params={**params, "license": "cc0,pdm", "page_size": 12, "mature": "false", "category": "photograph"})
            if r.status_code != 200:
                raise netsafe.Blocked(f"Openverse answered {r.status_code}")
            for hit in r.json().get("results", []):
                if hit["id"] in used or (hit.get("width") or 0) < 1000 or netsafe.terms_denied(hit["url"]):
                    continue
                try:
                    raw = (await netsafe.get(hit["url"], http, 12_000_000)).content
                    media.safe_open(raw)
                except (httpx.HTTPError, netsafe.Blocked, media.BadMedia):
                    continue
                used.add(hit["id"])
                return raw, hit
    raise netsafe.Blocked("no open-licence match")


STOP = {"with", "from", "that", "this", "into", "over", "near", "close", "light", "natural", "warm", "soft", "shot", "view", "photo", "image", "picture", "wide", "medium", "detail"}


async def fill(site: Site, job: str, job_dir: Path, mode: str, quality: str, uploads: list[dict], on_asset, limit: int, only: set[str] | None = None,
               seconds: float = 150, on_progress=None) -> None:
    """Assign the client's own pictures first, then the chosen source. Anything left stays as original vector art.
    The whole set has a time budget: whatever is not ready by then becomes artwork, so pictures never hold the build up."""
    folder, used, gate = job_dir / "media", set(), asyncio.Semaphore(8 if mode == "generate" else 5)
    pending = [a for a in site.assets.values() if not a.media and (only is None or a.id in only)]
    pending.sort(key=lambda a: priority(site, a.id))
    for asset, up in zip(pending, uploads):
        try:
            img = await asyncio.to_thread(media.safe_open, Path(up["path"]).read_bytes())
        except (media.BadMedia, OSError) as err:
            store.emit(job, "note", level="warn", text=f"{up.get('source', 'A file')} could not be used as a photo ({str(err)[:80]})")
            continue
        asset.media = await asyncio.to_thread(media.variants, img, asset.shape, folder, asset.id)
        asset.origin, asset.source, asset.licence = up["origin"], up.get("source", "uploaded by client"), "Client's own, rights confirmed by the client"
        record(job_dir, asset)
        on_asset(asset)
    rest = [a for a in pending if not a.media][:limit]
    heroes = {a.id for a in rest if priority(site, a.id) < 0}  # pictures that open a page
    style = art_direction(site, job) if mode == "generate" else ""
    ready, total, tried = 0, len(rest), 0

    def tell():
        if on_progress and total:
            on_progress(ready, total, tried)

    async def one(asset: Asset):
        nonlocal ready, tried
        async with gate:
            try:
                if mode == "generate":
                    # The pictures people see first get the finished-quality model; the rest the fast one when time is short.
                    q = "dev" if quality == "dev" or (asset.id in heroes and seconds >= 90) else "schnell"
                    raw, licence, source = await generate(asset, style, q, job, hero=asset.id in heroes), "AI-generated for this job", FAL[q][0]
                else:
                    raw, hit = await asyncio.wait_for(openverse(asset, used), 40)
                    licence, source = f"{hit['license'].upper()} {hit.get('license_version') or ''}".strip(), hit.get("foreign_landing_url") or hit["url"]
                img = await asyncio.to_thread(media.safe_open, raw)
                asset.media = await asyncio.to_thread(media.variants, img, asset.shape, folder, asset.id, mode == "generate")
                asset.origin, asset.licence, asset.source = ("generated" if mode == "generate" else "cc0"), licence, source
                record(job_dir, asset)
                ready += 1
            except (httpx.HTTPError, netsafe.Blocked, media.BadMedia, llm.BudgetReached, KeyError, IndexError, ValueError, asyncio.TimeoutError) as err:
                store.emit(job, "note", level="info", text=f"Picture {asset.id} stays as artwork ({str(err)[:80] or 'took too long'})")
            tried += 1
            tell()
            on_asset(asset)

    if mode in ("generate", "openverse") and rest:
        tell()
        tasks = [asyncio.ensure_future(one(a)) for a in rest]
        done, late = await asyncio.wait(tasks, timeout=seconds)
        for t in late:
            t.cancel()
        results = await asyncio.gather(*tasks, return_exceptions=True)
        from . import blockers
        stop = next((r for r in results if isinstance(r, blockers.Blocked)), None)
        if stop:
            raise stop
        if late:
            store.emit(job, "note", level="warn", text=f"The picture service was slow, so {len(late)} of {total} places use original artwork instead of waiting. Ask for a change later to try them again.")
    for asset in site.assets.values():
        if not asset.media:
            asset.origin, asset.licence, asset.source = "vector", "Original generative artwork made for this job", f"seeded {site.direction.get('art', vector.STYLES[0])}"
            record(job_dir, asset)


def priority(site: Site, aid: str) -> int:
    """Heroes first, then page order, so the most seen pictures get the best sources."""
    n = 0
    for page in site.pages:
        for s in page.sections:
            for key, value in s.content.items():
                if value == aid:
                    return n if not s.type.startswith(("hero", "page-hero")) else n - 1000
                if isinstance(value, list) and any(isinstance(v, dict) and v.get("image") == aid for v in value):
                    return n + 5
            n += 10
    return 10_000


def record(job_dir: Path, asset: Asset) -> None:
    media.ledger_add(job_dir, {"asset": asset.id, "origin": asset.origin, "licence": asset.licence, "source": asset.source, "alt": asset.alt, "brief": asset.brief[:200]})
