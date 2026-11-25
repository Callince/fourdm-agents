"""Design-led projects: read the supplied design deeply, keep it in the Source Library, build exactly that, and prove it."""
from __future__ import annotations

import asyncio
import json
import re
import time
from pathlib import Path

from . import brandkit, browser, config, fonts, legal, llm, media, ops, report, sir, stages, store, tokens, mind
from .adapters import ADAPTERS, static
from .agents import drafts, think
from .engine import Context, Refused
from .figma import assemble, assets, client, decode, desk, figfile, fit, match, mcp, standin
from .gates import run as gates

STAGES = [
    ("understand", "Open the design"), ("understand", "Deep reading into the library"), ("understand", "Brand guidelines and flow"),
    ("design", "Pages, links and platform"), ("design", "Typefaces"), ("design", "Claims and legal"),
    ("build", "Artwork and pictures"), ("build", "Exact build"), ("build", "Motion and polish"),
    ("release", "Compare with the design and verify"), ("release", "Your approval and final package"),
]
OWNED = {"color-contrast", "picture-contrast", "house-style", "punctuation", "unproven-claim", "placeholder", "dark-pattern", "cta-fold", "cta-name", "target-size", "too-close", "heading-order", "unproven-stat", "cta-early", "link-in-text-block", "cta-none", "orphan"}
_cache: dict[str, dict] = {}


# ---- shared memory ------------------------------------------------------------------------------------
def opened(ctx: Context) -> client.Figma:
    f = store.memo_get(ctx.job, "figma")
    if f.get("via") == "file":  # read from the saved .fig itself: no API, no limits
        return figfile.FileFigma(f["key"], config.DATA / "figma-files" / f"{f['fig']}.fig").use(f["stamp"])
    kind = desk.DeskFigma if f.get("via") == "desktop" else client.Figma  # read through the Figma desktop app when the file API was closed
    return kind(f["key"]).use(f["stamp"])


async def loaded(ctx: Context) -> dict:
    """The decoded design. Kept in memory while the project runs, and rebuilt from the cached reading after a restart."""
    if ctx.job in _cache:
        return _cache[ctx.job]
    figma, frames = opened(ctx), store.memo_get(ctx.job, "frames")
    info = store.memo_get(ctx.job, "figma")
    nodes = await figma.nodes([f["id"] for f in frames])

    def work():
        pages, art, refs, states, decoders = [], {}, set(), {}, []
        for f in frames:
            n = nodes.get(f["id"])
            if not n:
                continue
            d = decode.Decoder(n["document"], n["components"])
            pages.append(d.page())
            decoders.append(d)
        return pages, art, refs, states, decoders
    pages, art, refs, states, decoders = await asyncio.to_thread(work)
    wants = {v for d in decoders for v in d.wants}
    found = await figma.variants(wants, info.get("sets", [])) if wants else {}
    for d, p in zip(decoders, pages):
        every = list(decode.everything(p))
        by = {n["id"]: n for n in every}
        for n in every:
            for a in n.get("acts") or []:
                host = by.get(a.get("host") or n["id"], n)
                if a["kind"] == "change" and a["to"] in found and host["t"] == "box" and not any(s["to"] == a["to"] for s in states.get(host["id"], [])):
                    ir = d.variant(found[a["to"]], host["x"], host["y"])
                    if ir:
                        states.setdefault(host["id"], []).append({"to": a["to"], "ir": ir})
                        host.setdefault("states", []).append(ir)
        art.update(d.art)
        refs |= d.refs
    _cache[ctx.job] = {"pages": pages, "art": art, "refs": refs, "states": states}
    return _cache[ctx.job]


# ---- 1. open --------------------------------------------------------------------------------------------
async def d1_open(ctx: Context) -> None:
    verdict = await ctx.memo("screen", lambda: think.screen(ctx, ctx.input["text"]))
    await mind.settle(ctx)
    if not verdict.get("allow", True):
        raise Refused(f"This brief falls under {verdict.get('reason') or 'prohibited use'}, so the factory will not build it.")
    link, tries, fig = ctx.input.get("figma", ""), 0, ctx.input.get("fig", "")
    while not store.memo_get(ctx.job, "figma"):
        ctx.agent("Design Reader", "start", "Opening your Figma file")
        try:
            if str(link).startswith("fig:"):  # the person uploaded the saved file instead of a link
                fig, link = link[4:], ctx.input.get("figma", "")
            info = client.parse_link(link) if link else {"key": f"F{fig}", "kind": "design", "node": "", "page": "", "link": ""}
            if fig:
                # The saved file is the whole design. It is read directly: no Figma account, API, seat or limit is involved.
                figma, via = figfile.FileFigma(info["key"], config.DATA / "figma-files" / f"{fig}.fig"), "file"
                outline = await figma.outline()
                ctx.agent("Design Reader", "done", "Reading the saved Figma file", note="read from the file itself, no Figma API used")
            else:
                figma, via = client.Figma(info["key"]), "api"
            try:
                if via != "file":
                    outline = await figma.outline()
            except client.FigmaError as err:
                # The file API is closed for this file (a seat or plan limit, no token, no access): read it through the Figma desktop app instead.
                outline, why = None, ""
                ctx.agent("Design Reader", "start", "Reading through the Figma desktop app")
                try:
                    figma, via = desk.DeskFigma(info["key"]), "desktop"
                    outline = await figma.outline(info["node"])
                    ctx.agent("Design Reader", "done", "Reading through the Figma desktop app", note=f"{mcp.reads_left()} desktop reads left today")
                    ctx.assume(f"Figma's file API would not read this file ({str(err).split('.')[0]}), so it was read through the Figma desktop app, which builds from Figma's own code for each page.")
                except mcp.DesktopError as derr:
                    why = str(derr)
                    ctx.agent("Design Reader", "fallback", "Reading through the Figma desktop app", note=why[:200])
                    figma, via = client.Figma(info["key"]), "api"
                if outline is None:
                    kept = sorted((p for p in figma.root.glob("*/outline.json")), key=lambda p: p.stat().st_mtime) if figma.root.exists() else []
                    if not kept or not re.search(r"limit|reached|did not answer|access token", str(err)):
                        raise client.FigmaError(f"{err} The Figma desktop app could not stand in either: {why}" if why else str(err)) from err
                    figma.use(kept[-1].parent.name)
                    outline = json.loads(kept[-1].read_text())
                    via = "desktop" if outline.get("via") == "desktop-mcp" else "api"
                    ctx.assume(f"Figma could not be read just now ({str(err).split('.')[0]}), so the copy read on {time.strftime('%d %b %Y', time.localtime(kept[-1].stat().st_mtime))} is used. Changes made in Figma since then are not in it.")
            found = client.website(outline, info["node"], info["page"])
            if not found["pages"]:
                raise client.FigmaError("No finished page was found in that file. Link to the page frame itself: select it in Figma and copy its link.")
            store.memo_set(ctx.job, "figma", {**info, "stamp": figma.stamp, "name": outline.get("name", ""), "sets": client.component_sets(outline, info["page"], 12), "via": via, **({"fig": fig} if via == "file" else {})})
            store.memo_set(ctx.job, "found", found)
            ctx.agent("Design Reader", "done", "Opening your Figma file", note=f"{outline.get('name', 'the file')}: {len(found['pages'])} finished pages among {len(client.frames(outline))} frames")
        except client.FigmaError as err:
            ctx.agent("Design Reader", "fallback", "Opening your Figma file", note=str(err)[:200])
            tries += 1
            # A link that cannot be read is never skipped: building something else instead would not be what was asked.
            link = await ctx.ask(f"figma_link:{tries}", stage=0, kind="text", legal=True, title="I could not open that design", body=str(err) + " You can also upload the design itself: in Figma choose File, then Save local copy, and upload the .fig. It is read from the file, with no Figma limit.",
                                 placeholder="https://www.figma.com/design/…", recommended=None, upload="fig", why="Nothing is built until the design itself can be read. Paste another link, fix access and paste the same one, or upload the .fig.")
            link = str(link or "").strip() or ctx.input.get("figma", "")


# ---- 2. deep reading ------------------------------------------------------------------------------------
async def d2_read(ctx: Context) -> None:
    found, info = store.memo_get(ctx.job, "found"), store.memo_get(ctx.job, "figma")
    rows = found["pages"] + found.get("others", [])[:14]
    keep = await ctx.ask("pages", stage=1, kind="multi", title="Are these the pages of your website?", body=f"I found them laid out together in {info['name']}. Untick anything that is not final, or add a missing one.",
                         options=[{"value": f["id"], "label": client.label(f["name"]), "note": f"{round(f['w'])} × {round(f['h'])}" + ("" if f in found["pages"] else " · elsewhere on the canvas")} for f in rows], recommended=[f["id"] for f in found["pages"]], why="Exactly these are built. Other frames in the file are left alone.")
    frames = [f for f in rows if f["id"] in set(keep or [f["id"] for f in found["pages"]])] or found["pages"]
    store.memo_set(ctx.job, "frames", frames)
    figma = opened(ctx)
    ctx.agent("Design Reader", "start", "Reading every layer")
    await figma.nodes([f["id"] for f in frames], info.get("sets", []))
    data = await loaded(ctx)
    count = sum(1 for p in data["pages"] for _ in decode.everything(p))
    ctx.agent("Design Reader", "done", "Reading every layer", note=f"{len(data['pages'])} pages, {count} parts, {len(data['art'])} drawings, {len(data['refs'])} background photos")

    ctx.agent("Librarian", "start", "Storing everything in the Source Library")
    sid = brandkit.source(ctx.job, "figma", info["name"] or "Figma design", info["key"], info["stamp"])
    tk = decode.tokens(data["pages"])
    brandkit.save_tokens(sid, ctx.job, tk)
    lines: set[str] = set()
    for f, p in zip(frames, data["pages"]):
        words = decode.content(p)
        brandkit.put(sid, ctx.job, "page", client.label(f["name"]), {"id": f["id"], "w": round(p["w"]), "h": round(p["h"]), "bands": [{"y": round(g["y"]), "h": round(g["h"]), "text": " ".join(decode.words(x["text"]) for i in g["items"] for x in decode.walk(i) if x["t"] == "text")[:240]} for g in p["bands"]]})
        for w in words:
            if len(w) > 1 and w not in lines:
                lines.add(w)
                brandkit.put(sid, ctx.job, "placeholder" if re.search(r"(?i)lorem ipsum|dummy text", w) else "copy", w, {"text": w, "page": client.label(f["name"])})
                for kind, pattern in (("email", r"[\w.+-]+@[\w-]+\.[\w.]+"), ("phone", r"\+\d[\d\s-]{8,15}\d")):
                    for hit in re.findall(pattern, w):
                        brandkit.put(sid, ctx.job, "contact", hit, {kind: hit})
    for a in {a["name"]: a for a in data["art"].values()}.values():
        brandkit.put(sid, ctx.job, "logo" if re.search(r"(?i)logo", a["name"]) else "icon" if max(a["box"][2:]) <= 80 else "picture" if a["photo"] else "pattern", a["name"] or "drawing", {"node": a["id"], "w": round(a["box"][2]), "h": round(a["box"][3])})
    if info.get("via") == "desktop":  # Figma's own code and variables are kept, so every agent can look up exactly what the design says
        folder = figma.folder
        for f in frames:
            code = folder / "desk" / f["id"].replace(":", "-") / "figma.txt"
            if code.exists():
                brandkit.put(sid, ctx.job, "figma-code", client.label(f["name"]), {"page": client.label(f["name"]), "node": f["id"], "code": code.read_text()[:60_000]})
        variables = folder / "variables.json"
        if variables.exists():
            for name, value in list(json.loads(variables.read_text()).items())[:400]:
                brandkit.put(sid, ctx.job, "variable", str(name), {"name": str(name), "value": value})
    brandkit.summary(sid, {"name": info["name"], "kind": "figma", "colors": [c["value"] for c in tk["colors"][:8]], "fonts": tk["families"][:5], "pages": [{"name": client.label(f["name"])} for f in frames], "lines": len(lines), "pictures": len(data["art"])})
    ctx.agent("Librarian", "done", "Storing everything in the Source Library", note=f"{sum(s['parts'].get(k, 0) for s in brandkit.sources(ctx.job) for k in s['parts'])} parts saved")
    ctx.scene("library", colors=tk["colors"][:12], type=tk["type"][:8], families=tk["families"], pages=[client.label(f["name"]) for f in frames], lines=len(lines), art=len(data["art"]))
    await read_files(ctx)


def mind_lines(job: str, name: str) -> list[str]:
    """The words of one supplied document."""
    from . import brandkit
    mine = {s["id"] for s in brandkit.sources(job) if s["name"] == name}
    return [str((p["value"] or {}).get("text") or p["name"]) for p in brandkit.find(job, "copy", limit=600) if p["source"] in mine]


async def read_files(ctx: Context) -> None:
    """Other supplied files go into the same library."""
    from . import readers
    for file in ctx.input.get("files") or []:
        path = Path(file["path"])
        ctx.agent("Librarian", "start", f"Reading {file['name']}")
        try:
            found = await asyncio.to_thread(readers.read, path, file["name"])
            out = readers.store(ctx.job, file["name"], path.suffix.strip(".") or "file", found)
            mind.hear(ctx.job, "document", "\n".join(mind_lines(ctx.job, file["name"]))[:9000], key=file["name"], context={"question": f"They supplied the document {file['name']}", "kind": "document"})
            ctx.agent("Librarian", "done", f"Reading {file['name']}", note=f"{len(out['colors'])} colours, {out['pictures']} pictures, {out['lines']} lines")
        except (media.BadMedia, OSError, ValueError) as err:
            ctx.assume(f"{file['name']} could not be read: {str(err)[:120]}")
            ctx.agent("Librarian", "fallback", f"Reading {file['name']}", note=str(err)[:120])


# ---- 3. guidelines and flow ---------------------------------------------------------------------------------
async def references(ctx: Context) -> dict[str, Path]:
    """Figma's own picture of each page: what the design says it should look like."""
    frames = store.memo_get(ctx.job, "frames")
    try:
        return await opened(ctx).render([f["id"] for f in frames], "png", 1)
    except client.FigmaError as err:
        ctx.assume(f"Figma would not give its own pictures of the pages, so the side-by-side check is limited. {err}")
        return {}


async def d3_guidelines(ctx: Context) -> None:
    data, frames = await loaded(ctx), store.memo_get(ctx.job, "frames")
    refs = await references(ctx)
    rows = assemble.page_rows(frames, ctx.input.get("brand", ""))
    guide = await ctx.memo("guide", lambda: decode_brand(ctx, data, rows, refs))
    brandkit.put(brandkit.sources(ctx.job)[0]["id"], ctx.job, "guideline", "Brand guidelines read from the design", guide)
    brief = {"brand": guide["brand"], "tagline": guide.get("tagline", ""), "category": guide["category"], "summary": guide["summary"], "offer": guide.get("offer") or [guide["category"]], "audience": [], "personality": {}, "voice": guide.get("voice") or [], "family": "services", "objective": "brand", "locale": "en-IN", "region": "IN", "contact": {}, "facts": []}
    if legal.screen(f"{brief['brand']} {brief['category']} {brief['summary']}"):
        raise Refused("The design describes something the factory will not build.")
    store.memo_set(ctx.job, "brief", brief)
    store.update_job(ctx.job, name=brief["brand"])
    store.memo_set(ctx.job, "strategy", {"promise": guide["summary"][:140], "pillars": [], "directions": []})
    ctx.scene("guidelines", guide=guide)


async def decode_brand(ctx: Context, data: dict, rows: list[dict], refs: dict[str, Path]) -> dict:
    """A director reads the pages the way a person would, with every measured fact beside them."""
    tk = decode.tokens(data["pages"])
    folder = ctx.dir / "review"
    folder.mkdir(exist_ok=True)
    shots = []
    for r, p in list(zip(rows, data["pages"]))[:4]:
        if r["id"] in refs:
            img = await asyncio.to_thread(match.reference, refs[r["id"]], p)
            tall = min(img.height, round(img.width * 3.2))
            path = folder / f"figma-{r['slug'] or 'home'}.jpg"
            img.crop((0, 0, img.width, tall)).resize((760, round(760 * tall / img.width))).save(path, quality=80)
            shots.append(path)
    words = {r["label"]: decode.content(p)[:60] for r, p in zip(rows, data["pages"])}

    def fallback():
        brand = re.sub(r"(?i)\b(home|page|final|website|web|design|ui|copy|v\d+)\b", "", store.memo_get(ctx.job, "figma")["name"]).strip(" -_") or "The brand"
        head = next((w for w in words[rows[0]["label"]] if len(w) > 14), brand)
        return {"brand": brand, "tagline": "", "category": "as shown in the design", "summary": head, "offer": [], "aesthetic": [], "voice": [], "colour_roles": [{"value": c["value"], "role": "surface" if "surface" in c["as"] else "text"} for c in tk["colors"][:6]],
                "typography": [f"{t['family']} {t['weight']} at {t['size']}" for t in tk["type"][:5]], "motifs": [], "imagery": "", "flow": [{"page": r["label"], "purpose": ""} for r in rows], "pages": []}

    async def call():
        def check(v):
            think.assert_keys(v, "brand", "category", "summary", "flow")
            return v
        v = await llm.ask_json(
            ctx.job, "Design Decoder", "director" if llm.available() else "maker",
            "You are a design director reading a finished website design so that others can build it exactly. You do not change anything. Describe only what is there: the design language, the rules it follows, its content and its flow. Be precise and brief.",
            f"PAGES IN ORDER {json.dumps([{'label': r['label'], 'path': r['path']} for r in rows])}\nMEASURED COLOURS {json.dumps(tk['colors'][:14])}\nMEASURED TYPE {json.dumps(tk['type'][:14])}\nCORNERS {tk['radius'][:5]} SPACING {tk['spacing'][:8]} BUTTONS {tk['buttons'][:4]}\n"
            f"WORDS {think.untrusted('design', words)}\nThe pictures are the first pages.\n"
            'Return {"brand": "name exactly as written", "tagline": "only if the design shows one", "category": "what the business is", "summary": "one sentence", "offer": [""], "aesthetic": ["5 short phrases"], "voice": ["3 words"], "colour_roles": [{"value": "#hex", "role": ""}], '
            '"typography": ["rule"], "spacing": "", "components": ["reusable part and its states"], "motifs": ["recurring graphic device"], "imagery": "how pictures are treated", "flow": [{"page": "", "purpose": "", "sections": ["in order"], "next": "where it sends people"}], '
            '"pages": [{"label": "", "title": "30-60 characters, built from its words", "description": "110-150 characters, built from its words"}]}', images=[llm.image_block(s, 760) for s in shots], max_tokens=6000, effort="low", check=check)
        return {**fallback(), **v}
    return await think.run(ctx, "Design Decoder", "Understanding the brand, content and flow", call, fallback)


# ---- 4. pages, links, platform --------------------------------------------------------------------------------
async def d4_flow(ctx: Context) -> None:
    data, frames, guide = await loaded(ctx), store.memo_get(ctx.job, "frames"), store.memo_get(ctx.job, "guide")
    rows = assemble.page_rows(frames, guide["brand"])
    notes = {p.get("label"): p for p in guide.get("pages") or [] if isinstance(p, dict)}
    for r in rows:
        r.update({k: str(notes.get(r["label"], {}).get(k, ""))[:160] for k in ("title", "description")})
    store.memo_set(ctx.job, "rows", rows)
    sems = [assemble.meanings(p, rows, r["id"]) for p, r in zip(data["pages"], rows)]
    loose = []
    for p, r, sem in zip(data["pages"], rows, sems):
        for n in decode.everything(p):
            if decode.is_button(n) and "href" not in sem.get(n["id"], {}) and not sem.get(n["id"], {}).get("submit") and not n.get("acts"):
                t = next(k for k in decode.walk(n) if k["t"] == "text")
                near = [decode.words(x["text"]) for x in decode.everything(p) if x["t"] == "text" and abs(x["y"] - n["y"]) < 420 and x["text"]["size"] >= 18][:4]
                loose.append({"id": n["id"], "page": r["label"], "button": decode.words(t["text"]), "near": near})
    if loose:
        for row in await ctx.memo("links", lambda: link_agent(ctx, loose[:70], rows)):
            for sem, p in zip(sems, data["pages"]):
                if any(n["id"] == row["id"] for n in decode.everything(p)):
                    sem.setdefault(row["id"], {})["href"] = row["href"]
    store.memo_set(ctx.job, "sems", sems)
    linked = sum(1 for s in sems for v in s.values() if v.get("href"))
    ctx.scene("flow", pages=[{"label": r["label"], "path": r["path"], "links": sum(1 for v in s.values() if v.get("href"))} for r, s in zip(rows, sems)], linked=linked)
    target = await ctx.ask("platform", stage=3, kind="choice", title="Which platform should it be built on?", body="The finished package is made for this platform, and this is the build that gets checked.",
                           options=[{"value": a.key, "label": a.label, "note": a.note, "locked": a.locked} for a in ADAPTERS.values()], recommended=ctx.input.get("platform") or "static", why="Every platform gets the same exact pages.")
    store.memo_set(ctx.job, "platform", target if target in ADAPTERS and not ADAPTERS[target].locked else "static")
    if store.memo_get(ctx.job, "platform") == "shopify":
        await stages.goods(ctx)


async def link_agent(ctx: Context, loose: list[dict], rows: list[dict]) -> list[dict]:
    paths = {r["path"] for r in rows} | {"#top"}

    async def batch(group):
        v = await llm.ask_json(ctx.job, "Journey Mapper", "bulk", "You decide where each button of a finished design leads, using its label and the words near it. Use only the given paths. Leave a button out when no page fits.",
                               f"PAGES {json.dumps([{'path': r['path'], 'label': r['label']} for r in rows])}\nBUTTONS {json.dumps(group, ensure_ascii=False)}\nReturn {{\"links\": [{{\"id\": \"\", \"href\": \"path\"}}]}}",
                               max_tokens=1500 + 90 * len(group), effort="low")
        ids = {b["id"] for b in group}
        return [{"id": x["id"], "href": x["href"]} for x in v.get("links", []) if x.get("id") in ids and x.get("href") in paths]

    async def call():  # 25 buttons a request, all at once: each reply has room, and one slow reply holds nothing up
        done = await asyncio.gather(*(batch(loose[k:k + 25]) for k in range(0, len(loose), 25)), return_exceptions=True)
        out = [x for d in done if isinstance(d, list) for x in d]
        if loose and not out and all(isinstance(d, BaseException) for d in done):
            raise done[0]
        return out
    return await think.run(ctx, "Journey Mapper", "Working out where each button leads", call, lambda: [])


# ---- 5. type ------------------------------------------------------------------------------------------------
async def d5_type(ctx: Context) -> None:
    data = await loaded(ctx)
    ctx.agent("Type Keeper", "start", "Finding the exact typefaces")
    used = assets.used_fonts(data["pages"])
    ready, missing = await assets.typefaces(data["pages"], {})
    ctx.agent("Type Keeper", "done", "Finding the exact typefaces", note=f"{', '.join(ready) or 'none'} ready" + (f"; {', '.join(missing)} must come from you" if missing else ""))
    own: dict[str, dict] = {}
    if missing:
        answer = await ctx.ask("fonts", stage=4, kind="fonts", title=f"Do you have {' and '.join(missing)}?", body="This typeface is commercial, so I may not download it. Add the font files your licence covers and the words will match exactly. Without them I use the closest open typeface, tuned to the same line widths.",
                               families=missing, weights={m: sorted(used[m]["weights"]) for m in missing}, recommended={"files": []}, seconds=60, why="Typefaces are licensed like software. I only serve what you may serve.")
        for m in missing:
            mine = [f for f in (answer or {}).get("files", []) if Path(f["path"]).exists() and belongs(f, m, len(missing))]
            if mine:
                try:
                    own[m.lower()] = await asyncio.to_thread(fonts.supplied, m, mine, ctx.dir / "fonts")
                    media.ledger_add(ctx.dir, {"asset": f"font {m}", "origin": "upload", "licence": "Client's own licence, web use confirmed by the client", "source": ", ".join(f["name"] for f in mine), "alt": ""})
                except Exception as err:  # a damaged font file must not stop the build
                    ctx.assume(f"The {m} files could not be used: {str(err)[:80]}")
        ready, missing = await assets.typefaces(data["pages"], own)
    text = "".join(w for p in data["pages"] for w in decode.content(p)) + " " + "".join(chr(c) for c in range(0x20, 0x7F))
    cut = ctx.dir / "fonts-trimmed"
    for name in list(ready):
        if name.lower() not in own:  # a client's licensed files are served exactly as supplied
            try:
                ready[name] = await asyncio.to_thread(fonts.trimmed, ready[name], text, sorted(used[name]["weights"]), cut)
            except Exception as err:  # the full file works just as well, only heavier
                ctx.say(f"{name} could not be trimmed ({type(err).__name__}), so the full file is used.")
    stand = {}
    for m in missing:
        other = standin.for_family(m)
        fam = await fonts.fetch_any(other, sorted(used[m]["weights"]), used[m]["italic"])
        if fam:
            try:
                fam = await asyncio.to_thread(fonts.trimmed, fam, text, sorted(used[m]["weights"]), cut)
            except Exception:  # as above
                pass
        stand[m] = {"family": other, "stack": fonts.stack(fam) if fam else "sans-serif", "record": fam}
        ctx.assume(f"{m} is a commercial typeface and its files were not supplied, so {other} stands in for it. Add the files and run the checks again to switch.")
    store.memo_set(ctx.job, "type", {"ready": ready, "stand": stand, "missing": missing})


def belongs(f: dict, family: str, count: int) -> bool:
    try:
        info = fonts.font_name(f["path"])
    except Exception:  # not a font after all
        return False
    key = re.sub(r"[^a-z]", "", family.lower())
    return key in re.sub(r"[^a-z]", "", (info["family"] + info["full"] + info["ps"] + f["name"]).lower()) or count == 1


# ---- 6. claims and legal ---------------------------------------------------------------------------------------
async def d6_legal(ctx: Context) -> None:
    data = await loaded(ctx)
    lines = list(dict.fromkeys(w for p in data["pages"] for w in decode.content(p)))
    claims = [w for w in lines if legal.claims(w, "") or re.search(r"(?i)\b(pure|100%|no preservatives|unadulterated|completely natural|award|since \d{4}|free from|best|cure|healthy|organic)\b", w)][:24]
    dummy = [w for w in lines if re.search(r"(?i)lorem ipsum|dummy text", w)]
    said = await ctx.ask("claims", stage=5, kind="multi", legal=True, title="These statements are in your design. Which can you prove?", body="Nothing is changed: your design is built as it is. What you leave unticked is listed on the sign-off sheet for you to settle before going live." + (f" {len(dummy)} lines are still placeholder text." if dummy else ""),
                         options=[{"value": c, "label": c[:150]} for c in claims], recommended=None, why="Food, health and superlative claims need evidence under consumer-protection and advertising rules.") if claims else []
    store.memo_set(ctx.job, "approved", [c["text"].lower() for w in said or [] for c in legal.claims(w, "")])
    store.memo_set(ctx.job, "design_open", {"unproven": [c for c in claims if c not in (said or [])], "dummy": list(dict.fromkeys(dummy))[:12]})
    strip = await ctx.ask("legal_line", stage=5, kind="choice", title="May I add one thin legal line under your footer?", body="Your design has no links to a privacy notice or terms. Sites that take enquiries need them. The line sits below the design and changes nothing inside it.",
                          options=[{"value": "yes", "label": "Yes, add the line below the design"}, {"value": "no", "label": "No, I will handle the legal links myself"}], recommended="yes", why="India's DPDP Act asks for a notice wherever personal details are collected.") if not any(re.search(r"(?i)privacy", w) for w in lines) else "no"
    contacts = {k: next((p["value"][k] for p in brandkit.find(ctx.job, "contact") if k in p["value"]), "") for k in ("email", "phone")}
    store.memo_set(ctx.job, "facts", {"phone": contacts["phone"], "email": contacts["email"], "address": "", "hours": "", "domain": "", "proof": said or [], "tagline": ""})
    store.memo_set(ctx.job, "legal_strip", strip == "yes")
    sector = legal.regulated(" ".join(lines)[:6000])
    store.memo_set(ctx.job, "sector", {k: v["checks"] for k, v in sector.items()})


# ---- 7. artwork ------------------------------------------------------------------------------------------------
async def d7_artwork(ctx: Context) -> None:
    if store.memo_get(ctx.job, "artwork"):
        return
    data = await loaded(ctx)
    ctx.agent("Asset Keeper", "start", "Bringing over every picture and drawing")
    keeper, done = assets.Store(ctx.dir, opened(ctx)), [0]
    inside = assets.image_refs(data["art"])
    total = len(data["refs"] | inside) + len({(n["sig"], tuple(round(c, 4) for c in n["crop"])) for p in data["pages"] for n in decode.everything(p) if n["t"] == "art" and n["w"] > 0.4 and n["h"] > 0.4})  # each drawing once

    def progress():
        done[0] += 1
        ctx.doing("Asset Keeper", f"{done[0]} of {total} pictures and drawings")  # live on the status strip
        if done[0] % 25 == 0:
            ctx.agent("Asset Keeper", "start", "Bringing over every picture and drawing", note=f"{done[0]} of {total}")
    try:
        await keeper.pictures(data["refs"] | inside, data["refs"], progress)
    except client.FigmaError as err:
        ctx.assume(f"Some photos could not be fetched. {err}")
    assemble.undertone(data["pages"], keeper.files)
    await keeper.drawings(data["pages"], data["art"], progress)
    store.memo_set(ctx.job, "artwork", {"assets": {k: a.model_dump() for k, a in keeper.assets.items()}, "art": [[list(k) if isinstance(k, tuple) else k, v] for k, v in keeper.art.items()], "photos": keeper.photos, "missing": keeper.missing,
                                        "under": {n["id"]: n["under"] for p in data["pages"] for n in decode.everything(p) if n.get("under")}})
    sid = brandkit.sources(ctx.job)[0]["id"]
    for a in keeper.assets.values():
        if a.media.get("sizes"):
            brandkit.put(sid, ctx.job, "picture", a.brief or a.id, {"asset": a.id, "w": a.media["w"], "h": a.media["h"]}, file=f"media/{a.media['sizes'][-1]['file']}.webp")
    if keeper.missing:
        ctx.assume(f"{len(keeper.missing)} drawings could not be read and are left out: {', '.join(dict.fromkeys(keeper.missing))[:120]}.")
    ctx.agent("Asset Keeper", "done", "Bringing over every picture and drawing", note=f"{len(keeper.assets)} files, each with a licence record")


def artwork(ctx: Context) -> tuple[dict, dict, dict]:
    a = store.memo_get(ctx.job, "artwork")
    art = {((k[0], tuple(k[1])) if isinstance(k[1], list) else tuple(k)): v for k, v in a["art"]}
    return {k: sir.Asset.model_validate(v) for k, v in a["assets"].items()}, art, a["photos"]


# ---- 8. exact build ----------------------------------------------------------------------------------------------
def make(ctx: Context, data: dict, draft: bool = False) -> sir.Site:
    brief, facts, type_, rows, sems = (store.memo_get(ctx.job, k) for k in ("brief", "facts", "type", "rows", "sems"))
    pics, art, photos = artwork(ctx)
    under = store.memo_get(ctx.job, "artwork").get("under", {})
    for p in data["pages"]:
        for n in decode.everything(p):
            if n["id"] in under:
                n["under"] = under[n["id"]]
    tuned = store.memo_get(ctx.job, "tuned") or {}
    for sem in sems:
        for i, v in tuned.items():
            if i in sem or True:
                sem.setdefault(i, {}).update(v)
    tk = decode.tokens(data["pages"])
    shelf = [f for f in (type_["ready"].keys()) if f in fonts.SHELF]
    direction = tokens.normalise({"name": "Supplied design", "idea": "Built exactly as designed", "palette": assemble.palette(tk), "fonts": {"display": fonts.known(shelf[0] if shelf else "", "display"), "text": fonts.known(shelf[-1] if shelf else "", "text")}, "look": {}, "scale": "measured", "weight": 600, "art": "bauhaus", "hero": "supplied", "headline": ""})
    site = sir.Site(brand=brief["brand"], tagline=brief.get("tagline", ""), locale="en-IN", category=brief["category"], objective="brand", phone=facts["phone"], email=facts["email"], direction=direction, cta={"label": "Contact", "href": next((r["path"] for r in rows if "contact" in r["slug"]), "/")}, assets=pics,
                    typefaces=list(type_["ready"].values()) + [s["record"] for s in type_["stand"].values() if s.get("record")], exact={"legal_strip": bool(store.memo_get(ctx.job, "legal_strip")), "enhance": True})
    for lp in drafts.legal_pages(brief, facts, False, store.memo_get(ctx.job, "platform") == "shopify"):
        site.pages.append(sir.Page(id=lp["id"], path=f"/{lp['id']}/", label=lp["label"], title=f"{lp['title']} | {brief['brand']}"[:65], in_nav=False, description=f"{lp['title']} for the {brief['brand']} website, with the details that apply to visitors and how to reach us."[:158],
                                   sections=[sir.Section(id=f"{lp['id']}-hero", type="page-hero", content={"title": lp["title"]}), sir.Section(id=f"{lp['id']}-text", type="article", content={"body": lp["body"].replace("{pictures}", "Pictures and artwork were supplied by the brand.")})]))
    assemble.build(site, data["pages"], rows, sems, art, photos, type_["ready"], {m: s["stack"] for m, s in type_["stand"].items()}, data["states"], draft)
    stages.unique_meta(site)
    return site


async def d8_build(ctx: Context) -> None:
    data, rows = await loaded(ctx), store.memo_get(ctx.job, "rows")
    ctx.agent("Layout Engineer", "start", "Building every page to the pixel")
    if not store.memo_get(ctx.job, "tuned"):
        site = make(ctx, data, draft=True)
        trial = ctx.dir / "trial"
        await static.build(site, trial, ctx.dir / "media")
        tuned: dict = {}
        with gates.Server(trial, static.security_headers(site)) as server:
            for p, r in zip(data["pages"], rows):
                got = await fit.tune(server.url + r["path"], p)
                tuned.update({i: {"em": v["em"], "slack": v["slack"]} for i, v in got.items()})
        store.memo_set(ctx.job, "tuned", tuned)
    site = make(ctx, data)
    stages.save_site(ctx.dir, site)
    await stages.publish(ctx.job, ctx.dir, site, "Exact build")
    ctx.agent("Layout Engineer", "done", "Building every page to the pixel", note=f"{len(rows)} pages, every line of text fitted to the design")


# ---- 9. polish ----------------------------------------------------------------------------------------------------
async def d9_polish(ctx: Context) -> None:
    site = stages.load_site(ctx.dir)
    big = [a for a in site.assets.values() if a.media.get("sizes") and a.media["w"] >= 220 and not a.alt][:24]
    if big and llm.available() and ctx.left() > 90:
        alts = await ctx.memo("alts", lambda: think.alt_texts(ctx, [(a.id, ctx.dir / "media" / f"{a.media['sizes'][0]['file']}.webp", a.brief) for a in big]))
        for aid, text in alts.items():
            if aid in site.assets and text:
                site.assets[aid].alt = text
    stages.save_site(ctx.dir, site)
    out = await stages.publish(ctx.job, ctx.dir, site, "Motion and polish")
    store.memo_set(ctx.job, "codemap", stages.code_map(out))
    ctx.say("Hover, focus, scroll and page-change motion added. The design at rest is untouched.", "good")


# ---- 10. compare and verify ---------------------------------------------------------------------------------------
async def design_gate(ctx: Context, out: Path, site: sir.Site, data: dict, refs: dict) -> dict:
    rows, bad, scores = store.memo_get(ctx.job, "rows"), [], []
    folder = ctx.dir / "match"
    folder.mkdir(exist_ok=True)
    with gates.Server(out, static.security_headers(site)) as server:
        for p, r in zip(data["pages"], rows):
            if r["id"] not in refs:
                continue
            name = r["slug"] or "home"
            shot = await match.shoot(server.url + r["path"], round(p["w"]), folder / f"{name}-ours.png")
            res = await asyncio.to_thread(match.compare, shot, refs[r["id"]], p, folder / f"{name}-heat.jpg")

            def small():
                from PIL import Image
                for img, tag in ((Image.open(shot).convert("RGB"), "ours"), (match.reference(refs[r["id"]], p), "figma")):
                    img.resize((900, round(img.height * 900 / img.width))).save(folder / f"{name}-{tag}.jpg", quality=80)
                shot.unlink(missing_ok=True)
            await asyncio.to_thread(small)
            scores.append({"page": r["label"], "path": r["path"], "slug": name, "score": res["score"], "bands": res["bands"], "height": res["height"]})
            ctx.scene("match", page=r["label"], slug=name, score=res["score"])
            if res["score"] < match.PASS_PAGE:
                weak = min(res["bands"], key=lambda b: b["score"])
                bad.append(gates.fail("design-match", "Design Reader", f"{r['label']} matches {res['score']}%, weakest at {weak['y']} px ({weak['score']}%)", r["path"]))
    store.memo_set(ctx.job, "match", scores)
    if not scores:
        return gates.result("match", "Design match", [], "Figma's own pictures were not available, so compare by eye", status="warn")
    low = min(scores, key=lambda s: s["score"])
    return gates.result("match", "Design match", bad, f"{sum(s['score'] for s in scores) / len(scores):.1f}% on average across {len(scores)} pages, lowest {low['page']} {low['score']}%", round(sum(s["score"] for s in scores) / len(scores)))


def soften(outcome: dict, declined_legal: bool = False) -> dict:
    """What the design itself decides is reported for the owner to settle. It is never changed, and never hidden."""
    for g in outcome["gates"]:
        if declined_legal and g["status"] == "fail" and g["failures"] and all(f["rule"] == "privacy-link" for f in g["failures"]):
            g["status"] = "warn"  # the person chose to add legal links themselves: their decision, recorded, not a fault
            g["detail"] = "You chose to add the privacy and terms links yourself. " + g["detail"]
            continue
        small = lambda f: f["rule"] == "tap-target" and int(str(f.get("viewport") or 0).split(",")[0] or 0) >= 1200
        if g["status"] == "fail" and g["failures"] and all(f["rule"] in OWNED or small(f) for f in g["failures"]):
            g["status"] = "warn"
            g["detail"] = f"Comes from the design: {len(g['failures'])} points for you to settle. " + g["detail"]
    outcome["green"] = all(g["status"] != "fail" for g in outcome["gates"])
    return outcome


ROUNDS = 3


async def d10_verify(ctx: Context) -> None:
    """Build, check everything (the design match included), repair what is the build's fault, and check again. What the design
    itself decides is reported for the owner, never changed. Nothing is handed over that has not been checked after its last change."""
    data, site = await loaded(ctx), stages.load_site(ctx.dir)
    refs = await references(ctx)
    history, outcome = [], {}
    for attempt in range(1, ROUNDS + 1):
        ctx.scene("gates", attempt=attempt, of=ROUNDS)
        out = await stages.publish(ctx.job, ctx.dir, site, f"Verification {attempt}")
        same = await gates.guarded("match", "Design match", lambda: design_gate(ctx, out, site, data, refs))
        ctx.scene("gate", gate=same)
        outcome = await gates.run_all(ctx.dir, out, site, " ".join(store.memo_get(ctx.job, "facts")["proof"]), set(store.memo_get(ctx.job, "approved") or []), [], lambda g: ctx.scene("gate", gate=g), 2, engines=ctx.left() > 150, extra=[same, *await stages.store_gate(ctx, site, out), await stages.word_gate(ctx, site)], exact=True)
        outcome = soften(outcome, store.memo_get(ctx.job, "legal_strip") is False)
        for g in outcome["gates"]:
            ctx.scene("gate", gate=g)
        failed = [f for g in outcome["gates"] if g["status"] == "fail" for f in g["failures"]]
        history.append({"attempt": attempt, "failed": [g["name"] for g in outcome["gates"] if g["status"] == "fail"], "failures": len(failed)})
        if outcome["green"] or attempt == ROUNDS or ctx.left() < 120:
            break
        fixed = exact_repair(ctx, site, failed)
        if not fixed:
            break
        ctx.say("Repaired: " + "; ".join(fixed)[:240] + ". Checking everything again.", "good")
        stages.save_site(ctx.dir, site)
    store.memo_set(ctx.job, "gates", outcome)
    store.memo_set(ctx.job, "history", history)
    store.memo_set(ctx.job, "verified", stages.fingerprint(site))
    _cache.pop(ctx.job, None)


def exact_repair(ctx: Context, site: sir.Site, failed: list[dict]) -> list[str]:
    """Faults of the build (not of the design) mended in place. The design's look is never changed."""
    done: list[str] = []
    rules = {f["rule"] for f in failed}
    if "never-appears" in rules and not site.exact.get("eager"):
        site.exact["eager"] = True  # every picture loads at once: nothing can be left waiting
        done.append("every picture now loads at once")
    for f in [f for f in failed if f["rule"] in ("lcp", "weight", "score")][:4]:
        page = next((p for p in site.pages if p.path == f.get("page")), None)
        if page is None:
            continue
        heavy = sorted((a for a in site.assets.values() if a.media.get("sizes") and a.id in json.dumps([s.content for s in page.sections])),
                       key=lambda a: -max((ctx.dir / "media" / f"{s['file']}.avif").stat().st_size for s in a.media["sizes"] if (ctx.dir / "media" / f"{s['file']}.avif").exists()) if a.media.get("sizes") else 0)
        for a in heavy[:2]:
            q = a.media.get("avif", 66)
            if q > 40:
                a.media["avif"] = q - 14
                media.recompress(ctx.dir / "media", a.media)
                done.append(f"the largest pictures on {page.label} were compressed further")
    return list(dict.fromkeys(done))


PIPELINE = [d1_open, d2_read, d3_guidelines, d4_flow, d5_type, d6_legal, d7_artwork, d8_build, d9_polish, d10_verify, stages.s11_release]
_ = (browser, config, ops, report)
