"""The atelier: a design director sets one idea, makers compose each section by hand around the brand's real pictures, and the work is looked at and reworked."""
from __future__ import annotations

import asyncio
import io
import json
import re
from pathlib import Path

from PIL import Image, ImageDraw

from . import brandkit, browser, humanlook, llm, media, ops, sir, store
from .adapters import static
from .agents import think
from .engine import Context
from .gates import run as gates

CRAFT = """You are a senior designer at a world-class studio, designing one part of a page for a concept your creative director has set. Your job is to express THE CONCEPT with craft and restraint, the way the best agency work does: every decision serves the idea and the buyer, nothing is decoration for its own sake.
HOW YOU WORK: read the concept, its principles, its layout system and its signature device, and design this part so it could only belong to this brand. Use the shared grid and spacing of the layout system so the page reads as one piece; break it only where the concept calls for it, and say why to yourself. Build a clear hierarchy: the one thing the buyer must see first, then the proof, then the next step. Let real content lead: specific words, true details, pictures chosen and cropped for what they show. Use type as a designer would: real contrast in size and weight, comfortable measure (45 to 75 characters), deliberate rhythm. Leave generous space where it gives weight. Use the signature device where it helps the story, varied, never pasted.
WHAT TO AVOID: anything that looks like a template (a small label above every heading, the same heading-sentence-button stack each time, rows of identical cards with icons in tinted squares, everything centred, every section the same height); and equally, gimmicks that only try not to look like a template (rotated text with no reason, arbitrary giant shapes, slivers of photos, random overlaps, tiny pictures floating in space). If a choice does not serve the concept or the buyer, leave it out.
TECHNIQUE (use what the design needs, nothing more): CSS grid with named lines and subgrid, clamp(), container units, aspect-ratio, object-position, text-wrap: balance/pretty, position sticky, clip-path or mask only for a purpose; motion only with scroll-driven animation inside @supports and prefers-reduced-motion: no-preference, moving only transform, opacity or clip-path, and the resting state must be complete without it."""
RULES = """RULES FOR THE CODE: one root <section class="s bx" data-tone="base|tint|accent|second|deep">; plain HTML and inline <svg>; no script, style attributes, iframes, external addresses, event handlers or ids. Headings start at <h2> (the opening section uses one <h1>). Pictures only as <wf-pic id="a1"></wf-pic> from the list, at most as given; size them from a wrapper you style (the picture fills its wrapper: set .bx .yourclass{aspect-ratio or height;overflow:hidden} and .bx .yourclass .pic,.bx .yourclass img{width:100%;height:100%;object-fit:cover}). Links: <a class="btn primary" href="/contact/"> or a plain styled <a>.
CSS: plain rules, every selector starts with .bx; colours only through the variables; keyframes start with bx-; under 7 KB. It must hold from 320px to 1920px with no sideways scroll; body text 1rem or larger; text over a picture needs a solid or strongly darkened ground; contrast AA. No em dashes or exclamation marks in text. Use only the words, facts and figures given: shorten or split them freely, never add a claim."""


def sheet(site: sir.Site, folder: Path, limit: int = 12) -> tuple[Path | None, list[dict]]:
    """All pictures on one board with their ids, so the director chooses with eyes."""
    rows = [a for a in site.assets.values() if a.media.get("sizes")][:limit]
    if not rows:
        return None, []
    board = Image.new("RGB", (4 * 300, ((len(rows) + 3) // 4) * 250), "#ffffff")
    pen = ImageDraw.Draw(board)
    for n, a in enumerate(rows):
        with Image.open(folder / "media" / f"{a.media['sizes'][0]['file']}.webp") as img:
            img = img.convert("RGB")
            img.thumbnail((284, 210))
            x, y = (n % 4) * 300 + 8, (n // 4) * 250 + 4
            board.paste(img, (x, y))
        pen.text((x, y + 214), f"{a.id}  {a.media['w']}x{a.media['h']}", fill="#111")
    out = folder / "review" / "pictures.jpg"
    out.parent.mkdir(exist_ok=True)
    board.save(out, quality=82)
    return out, [{"id": a.id, "size": f"{a.media['w']}x{a.media['h']}", "shows": a.alt or a.brief[:90]} for a in rows]


def material(ctx: Context, site: sir.Site) -> str:
    brief, strategy = store.memo_get(ctx.job, "brief"), store.memo_get(ctx.job, "strategy")
    d = site.direction
    from . import studio
    return (f"{think.kit(ctx)}{studio.brief_of(d, store.memo_get(ctx.job, 'studio_dossier'))}BRAND {brief['brand']}. {brief['category']}. {brief.get('summary', '')}\nPROMISE {strategy['promise']}\nFACTS {json.dumps(store.memo_get(ctx.job, 'facts') or {}, ensure_ascii=False)}\n"
            f"DIRECTION {json.dumps({k: d.get(k) for k in ('name', 'idea', 'feel', 'palette', 'fonts', 'look', 'avoid', 'image_style')}, ensure_ascii=False)}\n"
            f"VARIABLES --bg --fg --mut --line --card --acc --on --acctext --pop --pop2 (set by data-tone), --f-display --f-text --w-display --track --r --rm --gap --gutter --space --max --t-00 --t-0 --t-1 --t-2 --t-3 --t-l --ease. Utility classes: wrap, h1, h2, h3, lede, btn primary|ghost|text. TONES {think.contrast_note(d)}\n")


# Section kinds that carry what the business offers, how it works and who it is. A page without them is not a whole page.
STORY_KINDS = {"cards", "index", "features", "bento", "products", "steps", "timeline", "story", "split", "logos", "gallery"}


def story_note(ctx: Context, page: sir.Page) -> str:
    """The page as one story, and anything the client said when they last looked at it."""
    beats = [f"{s.id} ({s.type}): {str(s.content.get('title', ''))[:70]}" for s in page.sections if s.type in STORY_KINDS]
    note = store.memo_get(ctx.job, "atelier_note") or ""
    out = ("THE STORY THE PAGE MUST TELL, IN ONE PIECE: opening, then what the business offers, then how it works and its proof, then who is behind it, then the way to get in touch. "
           f"Every one of these sections must stay in your plan: {json.dumps(beats, ensure_ascii=False)}\n")
    if note:
        out += f"THE CLIENT LOOKED AT THE LAST VERSION AND SAID (this overrides your own taste): {think.untrusted('client', note[:1200])}\n"
    return out


async def concept(ctx: Context, site: sir.Site, page: sir.Page, board: Path | None, pics: list[dict]) -> dict:
    """One idea for the whole page, and how each section carries it."""
    plan = [{"id": s.id, "kind": s.type, "words": s.content} for s in page.sections if s.type not in WORKING]
    story = {s.id for s in page.sections if s.type in STORY_KINDS}

    async def call():
        def check(v):
            think.assert_keys(v, "idea", "sections")
            ids = {s.id for s in page.sections}
            v["sections"] = [s for s in v["sections"] if s.get("id") in ids]
            if len(v["sections"]) < min(3, len(plan)):
                raise ValueError("fewer than three sections were planned")
            kept = {x["id"] for x in v["sections"]}
            lost = [x["id"] for x in plan if x["id"] in story and x["id"] not in kept]
            if lost:
                raise ValueError(f"these sections carry the page's story and must stay: {', '.join(lost)}")
            return v
        return await llm.ask_json(
            ctx.job, "Design Director", "director", CRAFT + "\nYou direct; others will build from your words, so be concrete: positions, proportions, crops, what overlaps what, what is enormous, what is tiny, where the eye goes first.",
            material(ctx, site) + story_note(ctx, page) + f"PICTURES {json.dumps(pics, ensure_ascii=False)} (shown on the board)\nTHE PAGE AS WRITTEN {json.dumps(plan, ensure_ascii=False)[:9000]}\n"
            + 'Plan the page: 5 to 8 sections from those given, in the order that tells it best; leave out only what truly repeats. Return {"idea": "the one idea, two sentences", "device": "a recurring device that only this brand could own, and how it appears differently each time", "pace": "how the page speeds up and slows down", '
            '"sections": [{"id": "", "tone": "base|tint|accent|second|deep", "composition": "60 to 110 words: the layout at desktop, then at phone", "pictures": ["a1"], "words": "what to keep, cut or split", "height": "short|screen|tall"}]}',
            images=[llm.image_block(board, 1100)] if board else None, max_tokens=6000, effort="medium", check=check)
    return await think.run(ctx, "Design Director", "Finding the one idea for the page", call, dict)


async def build(ctx: Context, site: sir.Site, page: sir.Page, plan: dict, part: dict, first: bool, pics: list[dict], note: str = "", shot: Path | None = None, before: dict | None = None) -> dict:
    """One section, made by hand."""
    s = next((x for x in page.sections if x.id == part["id"]), None)
    words = before.get("words") if before else (s.content if s else {})
    use = [p for p in pics if p["id"] in (part.get("pictures") or [])]

    async def call():
        def check(v):
            think.assert_keys(v, "html", "css")
            if "<section" not in v["html"]:
                raise ValueError("html must be one <section class=\"s bx\">")
            return v
        return await llm.ask_json(
            ctx.job, f"Section Maker · {part['id'][:24]}", "director" if ctx.tier["name"] == "flagship" else "maker", CRAFT + "\n" + RULES,
            material(ctx, site) + f"THE PAGE'S IDEA {plan['idea']}\nDEVICE {plan.get('device', '')}\nOTHER SECTIONS (so yours differs) {json.dumps([{'id': o['id'], 'composition': o['composition'][:160]} for o in plan['sections'] if o['id'] != part['id']], ensure_ascii=False)[:2400]}\n"
            f"YOUR SECTION {'(the opening: it must use one <h1> and hold the first screen)' if first else ''} {json.dumps(part, ensure_ascii=False)}\nPICTURES {json.dumps(use, ensure_ascii=False)}\nWORDS {json.dumps(words, ensure_ascii=False)[:3500]}\n"
            + (f"A REVIEWER SAW YOUR LAST VERSION (pictured) AND SAID: {note}\nYOUR LAST VERSION html: {before['html'][:5000]}\ncss: {before['css'][:4000]}\nMake it clearly better, not merely different.\n" if before else "") + 'Return {"html": "", "css": ""}',
            images=[llm.image_block(shot, 900)] if shot else None, max_tokens=9000, effort="medium", check=check)
    return await think.run(ctx, f"Section Maker · {part['id'][:24]}", "Composing by hand" if not before else "Reworking by hand", call, dict)


async def fits(ctx: Context, site: sir.Site, section: sir.Section) -> list[str]:
    """Does it hold at every width, with nothing cut off?"""
    trial, problems = ctx.dir / "trial", []
    page = next((p for p in site.pages if any(s.id == section.id for s in p.sections)), site.pages[0])
    await static.build(site, trial, ctx.dir / "media", only=page.id)  # the page this section is on, not always the home page
    with gates.Server(trial, static.security_headers(site)) as server:
        async with browser.page(1440, 900, reduced_motion="reduce") as tab:
            await tab.goto(server.url + page.path, wait_until="load")
            await browser.settle(tab)
            for width in (320, 390, 768, 1024, 1440, 1920):
                await tab.set_viewport_size({"width": width, "height": 900})
                await tab.wait_for_timeout(120)
                problems += [f"{r['msg']} at {width}px" for r in await tab.evaluate(gates.PROBE) if r["section"] == section.id]  # every rule the final checks apply
                if width == 1440 and site.pages[0].sections and site.pages[0].sections[0].id == section.id:
                    low = await tab.evaluate("id => { const b = document.getElementById(id)?.querySelector('.btn.primary'); if (!b) return -1; const r = b.getBoundingClientRect(); return r.bottom + scrollY; }", section.id)
                    if low > 900:
                        problems.append(f"the main button sits {round(low)} px down; it must be inside the first 900 px screen on desktop")
                box = await tab.evaluate("id => { const e = document.getElementById(id); if (!e) return [0, 0]; const r = e.getBoundingClientRect(); return [r.width, r.height]; }", section.id)
                if box[1] < 90 or box[1] > 4200:
                    problems.append(f"{round(box[1])} px tall at {width}px")
                if width in (390, 1440):  # the accessibility check the release runs, run here on this section alone
                    problems += [f"{v} at {width}px" for v in await section_axe(tab, section.id)]
    return problems


AXE: str | None = None


async def section_axe(tab, sid: str) -> list[str]:
    """WCAG 2.2 AA on one section, so a contrast or naming fault is caught while it can still be reworked."""
    global AXE
    if AXE is None:
        from . import config
        AXE = (config.TOOLS / "node_modules/axe-core/axe.min.js").read_text()
    try:
        if not await tab.evaluate("typeof axe !== 'undefined'"):
            await tab.evaluate(AXE)
        found = await tab.evaluate("""async id => (await axe.run({ include: [['#' + id]] }, { runOnly: ['wcag2a','wcag2aa','wcag21aa','wcag22aa'] }))
            .violations.filter(v => v.impact === 'serious' || v.impact === 'critical').map(v => v.id + ': ' + (v.nodes[0]?.failureSummary || '').split('\\n').slice(-1)[0].slice(0, 120))""", sid)
        return list(found)[:4]
    except Exception:  # noqa: BLE001 - the release check still runs; this one only helps early
        return []


async def place(ctx: Context, site: sir.Site, page: sir.Page, part: dict, made: dict, at: int | None = None) -> sir.Section | None:
    """Admit one composed section in place of the plain one it came from. The plain one is kept, in case a check refuses it later."""
    old = next((s for s in page.sections if s.id == part["id"]), None)
    if old is None or not made.get("html"):
        return None
    before, kit, index = site.bespoke_css, static.Kit(site, page, "media/", ""), page.sections.index(old)
    try:
        section = ops.admit_bespoke(site, {"html": made["html"], "css": made["css"], "idea": part["composition"][:180]}, kit, index == 0)
    except (ValueError, TypeError) as err:
        site.bespoke_css = before
        ctx.say(f"A composed section was set aside: {str(err)[:80]}", "warn")
        return None
    page.sections[index] = section
    problems = await fits(ctx, site, section)
    if problems:
        page.sections[index], site.bespoke_css = old, before
        part["problems"] = problems[:4]
        return None
    if old.type == "bespoke":  # its earlier styles are no longer needed
        ops.strip_bespoke(site, old.id)
    spare = store.memo_get(ctx.job, "atelier_spare") or {}
    spare[section.id] = old.model_dump() if old.type != "bespoke" else spare.get(old.id)
    store.memo_set(ctx.job, "atelier_spare", spare)
    return section


JUDGE = """You sit on an international design jury (Awwwards, D&AD, Type Directors Club). You are shown a page and the concept it was designed to express. Judge it as you would agency work: does every section express the concept with craft, or does it look assembled from a template, or decorated with gimmicks to seem designed? Would this page stand out against the competitors named? Be hard to please. Name the exact thing that lets a section down, and say precisely what a great designer would do instead. Do not praise."""


async def judge(ctx: Context, site: sir.Site, page: sir.Page, label: str) -> dict:
    """Look at the real page, on a desk and on a phone, with the measured tells beside it."""
    out = ctx.dir / "trial"
    await static.build(site, out, ctx.dir / "media", only=page.id)  # the jury looks at the page it is judging
    folder = ctx.dir / "review" / "atelier" / page.id
    folder.mkdir(parents=True, exist_ok=True)
    shots: dict[str, Path] = {}
    with gates.Server(out, static.security_headers(site)) as server:
        async with browser.page(1440, 900, reduced_motion="reduce") as tab:
            await tab.goto(server.url + page.path, wait_until="load")
            await browser.settle(tab)
            rows = await tab.evaluate(humanlook.PROBE)
            for s in page.sections:
                el = tab.locator(f"#{s.id}")
                if await el.count():
                    path = folder / f"{label}-{s.id}.jpg"
                    await el.first.screenshot(path=str(path), type="jpeg", quality=78, timeout=15_000)
                    shots[s.id] = path
            whole = folder / f"{label}-page.jpg"
            await tab.screenshot(path=str(whole), full_page=True, type="jpeg", quality=74)
        async with browser.page(390, 844, reduced_motion="reduce") as tab:
            await tab.goto(server.url + page.path, wait_until="load")
            await browser.settle(tab)
            phone = folder / f"{label}-phone.jpg"
            await tab.screenshot(path=str(phone), full_page=True, type="jpeg", quality=70)
    measured = humanlook.measure(rows)
    tiles = gates.tiles(whole, folder, 3) + gates.tiles(phone, folder, 2)[:1]

    async def call():
        def check(v):
            think.assert_keys(v, "human", "sections")
            num = lambda x, d: int(re.search(r"\d+", str(x)).group()) if re.search(r"\d+", str(x)) else d
            v["sections"] = [{**s, "score": num(s.get("score"), 100)} for s in v["sections"] if isinstance(s, dict)]
            return {"verdict": "", **v, "human": num(v["human"], 0), "craft": num(v.get("craft"), 0)}
        return await llm.ask_json(ctx.job, "Design Jury", "reviewer", JUDGE,
                                  f"{__import__('app.studio', fromlist=['x']).brief_of(site.direction, store.memo_get(ctx.job, 'studio_dossier'))}BRAND {site.brand}: {site.category}\nSECTIONS IN ORDER {[s.id for s in page.sections]}\nMEASURED TELLS {json.dumps(measured)}\nPictures: the page at desktop top to bottom, then the phone.\n"
                                  'Return {"human": 0-100 how surely a human designed this, "craft": 0-100, "verdict": "two sentences", "sections": [{"id": "", "score": 0-100, "tell": "", "do": "one concrete instruction"}]}',
                                  images=[llm.image_block(t, 950) for t in tiles], max_tokens=3500, effort="medium", check=check)
    said = await think.run(ctx, "Design Jury", "Judging whether a person designed this", call, lambda: {"human": measured["score"], "craft": 0, "verdict": "", "sections": []})
    return {**said, "measured": measured, "shots": {k: str(v) for k, v in shots.items()}}


WORKING = {"contact", "products", "faq", "form", "map", "pricing", "legal"}  # sections that do a job stay as tested parts


def arrange(page: sir.Page, plan: dict) -> list[sir.Section]:
    """The director's order. Nothing that does a job, and never the closing section, can be left out."""
    order = {p["id"]: n for n, p in enumerate(plan["sections"])}
    last = page.sections[-1]
    return sorted([s for s in page.sections if s.id in order or s is last or s.type in WORKING], key=lambda s: order.get(s.id, 99))


async def run(ctx: Context, site: sir.Site, page: sir.Page, rounds: int) -> None:
    """Compose, look, rework. Every step can fail without losing the page."""
    key = lambda name: name if page.id == "home" else f"{name}:{page.id}"  # each page composed and remembered on its own
    if store.memo_get(ctx.job, key("atelier_done")) or not llm.available():
        return
    if page.id == "home" and store.memo_get(ctx.job, "home_plain") is None:
        store.memo_set(ctx.job, "home_plain", [s.model_dump() for s in page.sections])
    board, pics = sheet(site, ctx.dir)
    plan = await ctx.memo(key("atelier_plan"), lambda: concept(ctx, site, page, board, pics))
    if not plan.get("sections"):
        return
    ctx.scene("concept", idea=plan["idea"], device=plan.get("device", ""), sections=[{"id": p["id"], "composition": p["composition"][:160]} for p in plan["sections"]])
    placed = {k: v for k, v in (store.memo_get(ctx.job, key("atelier_placed")) or {}).items() if any(s.id == k for s in page.sections)}  # picked up after a restart
    if not placed:
        page.sections = arrange(page, plan)
    parts = [p for p in plan["sections"] if any(s.id == p["id"] and s.type not in WORKING for s in page.sections)]
    made = await ctx.memo(key("atelier_made"), lambda: _all(ctx, site, page, plan, parts, pics))
    live: dict[str, dict] = {k: {"part": p, "made": made.get(v) or {}} for k, v in placed.items() for p in plan["sections"] if p["id"] == v}
    for p in parts if not placed else []:
        got = made.get(p["id"]) or {}
        section = await place(ctx, site, page, p, got)
        if section is None and p.get("problems") and ctx.left() > 200:
            again = await build(ctx, site, page, plan, p, p is parts[0], pics, "It did not hold: " + "; ".join(p.pop("problems")), None, {**got, "words": next((s.content for s in page.sections if s.id == p["id"]), {})})
            section = await place(ctx, site, page, p, again)
            got = again if section else got
        if section is not None:
            live[section.id] = {"part": p, "made": got}
    from . import stages
    stages.save_site(ctx.dir, site)
    store.memo_set(ctx.job, key("atelier_placed"), {k: v["part"]["id"] for k, v in live.items()})
    ctx.say(f"{len(live)} of {len(parts)} sections composed by hand", "good" if live else "warn")
    verdicts = []
    for n in range(rounds):
        if ctx.left() < 220 or not live:
            break
        said = await judge(ctx, site, page, f"r{n}")
        verdicts.append({k: said[k] for k in ("human", "craft", "verdict")} | {"measured": said["measured"]["score"], "tells": said["measured"]["tells"]})
        ctx.scene("jury", round=n + 1, human=said["human"], craft=said.get("craft", 0), verdict=said["verdict"], tells=[t["tell"] for t in said["measured"]["tells"]][:5])
        weak = sorted((s for s in said["sections"] if s.get("id") in live and int(s.get("score") or 100) < 78), key=lambda s: int(s.get("score") or 0))[:3]
        if not weak:
            break

        async def rework(w):
            item = live[w["id"]]
            return w, await build(ctx, site, page, plan, {**item["part"], "id": item["part"]["id"]}, page.sections[0].id == w["id"], pics, f"{w.get('tell', '')}. {w.get('do', '')}", Path(said["shots"][w["id"]]) if w["id"] in said["shots"] else None, {**item["made"], "words": {}})
        better = 0
        for w, fresh in await asyncio.gather(*(rework(w) for w in weak)):
            item = live[w["id"]]
            section = await place(ctx, site, page, {**item["part"], "id": w["id"]}, fresh) if fresh.get("html") else None
            if section is not None:
                live[section.id] = {"part": item["part"], "made": fresh}
                live.pop(w["id"], None)
                better += 1
        if better:
            stages.save_site(ctx.dir, site)
            store.memo_set(ctx.job, key("atelier_placed"), {k: v["part"]["id"] for k, v in live.items()})
            ctx.say(f"{better} sections reworked after the jury", "good")
        else:
            break
    store.memo_set(ctx.job, key("jury"), verdicts)
    store.memo_set(ctx.job, key("atelier_done"), True)


async def _all(ctx, site, page, plan, parts, pics) -> dict:
    rows = await asyncio.gather(*(build(ctx, site, page, plan, p, n == 0, pics) for n, p in enumerate(parts)))
    return {p["id"]: r for p, r in zip(parts, rows) if r}


async def gate(server_url: str) -> dict:
    """The measured half, as a check on the finished page."""
    async with browser.page(1440, 900, reduced_motion="reduce") as tab:
        await tab.goto(server_url + "/", wait_until="load")
        await browser.settle(tab)
        return humanlook.measure(await tab.evaluate(humanlook.PROBE))


_ = (io, brandkit, media)
