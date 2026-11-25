"""The eleven stages of the build document, in order."""
from __future__ import annotations

import asyncio
import hashlib
import json
import re
import shutil
import time
from pathlib import Path

import httpx
from playwright.async_api import Error as BrowserError

from . import studio, mind, brandkit, browser, color, config, diagrams, discover, fonts, images, legal, library, llm, media, netsafe, ops, report, research, sir, store, tokens, vector
from .adapters import ADAPTERS, static
from .agents import drafts, think
from .engine import Context, Refused, Reread
from .gates import run as gates


# ---- shared helpers ------------------------------------------------------------------
def facts_of(ctx: Context) -> dict:
    return store.memo_get(ctx.job, "facts") or {}


def facts_text(ctx: Context) -> str:
    b = store.memo_get(ctx.job, "brief") or {}
    f = facts_of(ctx)
    # Digits in a phone number, an address or opening hours prove nothing about the business, so only their words count.
    words = [re.sub(r"\d", "", str(f.get(k, ""))) for k in ("email", "address", "hours")]
    return " ".join([b.get("brand", ""), b.get("category", ""), *f.get("proof", []), str(f.get("tagline", "")), *words])


def load_site(ctx_dir: Path) -> sir.Site:
    return sir.Site.model_validate_json((ctx_dir / "sir.json").read_text())


def save_site(ctx_dir: Path, site: sir.Site) -> None:
    path = ctx_dir / "sir.json"
    if path.exists():
        history = ctx_dir / "versions"
        history.mkdir(exist_ok=True)
        old = json.loads(path.read_text())
        (history / f"sir-{old['version']}.json").write_text(json.dumps(old))
        site.version = old["version"] + 1
        for extra in sorted(history.glob("sir-*.json"), key=lambda p: p.stat().st_mtime)[:-25]:
            extra.unlink()
    path.write_text(site.model_dump_json(indent=1))


def fingerprint(site: sir.Site) -> str:
    """Identity of the exact content that was verified; version numbers do not count."""
    return hashlib.sha256(site.model_dump_json(exclude={"version"}).encode()).hexdigest()


async def publish(job: str, folder: Path, site: sir.Site, label: str, **kw) -> Path:
    """Build a fresh preview and tell the screen about it."""
    builds = folder / "builds"
    builds.mkdir(exist_ok=True)
    number = int(time.time() * 10) % 10**9
    out = builds / str(number)
    paths = await static.build(site, out, folder / "media", **kw)
    if not kw:
        await og_image(site, out)
    for old in sorted((p for p in builds.iterdir() if p.is_dir()), key=lambda p: p.stat().st_mtime)[:-4]:
        shutil.rmtree(old, ignore_errors=True)
    store.set_state(job, build=number)
    store.emit(job, "preview", build=number, label=label, paths=paths)
    return out


async def og_image(site: sir.Site, out: Path) -> None:
    p = site.direction["palette"]
    art = vector.svg(site.direction.get("art", "bauhaus"), 11, 560, 630, vector.solid_colors(p))
    art = re.sub(r"<svg ", '<svg x="640" width="560" height="630" ', art, count=1)
    words, lines, cur = (site.tagline or site.footer_line or site.brand).split(), [], ""
    for w in words:
        if len(cur) + len(w) > 18:
            lines.append(cur)
            cur = w
        else:
            cur = f"{cur} {w}".strip()
    lines = (lines + [cur])[:3]
    import html
    text = "".join(f'<text x="70" y="{300 + n * 78}" font-size="66" font-weight="700" font-family="Georgia,serif" fill="{p["ink"]}">{html.escape(t)}</text>' for n, t in enumerate(lines))
    svg = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 630"><rect width="1200" height="630" fill="{p["bg"]}"/>{art}<rect width="650" height="630" fill="{p["bg"]}"/>'
           f'<text x="70" y="120" font-size="34" font-family="Georgia,serif" fill="{color.ensure(p["accent"], p["bg"], 4.5)}">{html.escape(site.brand)}</text>{text}</svg>')
    try:
        await browser.svg_to_png(svg, 1200, 630, out / "img/og.png")
    except BrowserError:
        (out / "img/og.svg").write_text(svg)


# ---- 1. Brand, category, objective ------------------------------------------------------
async def s1_discover(ctx: Context) -> None:
    intake = dict(ctx.input)
    verdict = await ctx.memo("screen", lambda: think.screen(ctx, intake["text"] + " " + intake.get("url", "")))
    if not verdict.get("allow", True):
        raise Refused(f"This brief falls under {verdict.get('reason') or 'prohibited use'}, so the factory will not build it.")

    async def read_site():
        if not intake.get("url"):
            return {}
        ctx.agent("Brand Discovery", "start", "Reading the current website")
        try:
            site = await discover.read_own_site(intake["url"], lambda p: ctx.scene("site", title=p["title"][:80], url=p["url"]))
            ctx.agent("Brand Discovery", "done", "Reading the current website", note=f"{len(site['pages'])} pages")
            return site
        except (netsafe.Blocked, httpx.HTTPError) as err:
            ctx.assume(f"The current website could not be read: {err}")
            ctx.agent("Brand Discovery", "fallback", "Reading the current website", note=str(err)[:120])
            return {}

    if ctx.input.get("files") and not brandkit.sources(ctx.job):
        from . import design
        await design.read_files(ctx)  # supplied documents are studied first, and everything after draws on them
    thinking = asyncio.create_task(mind.settle(ctx))  # the brief is thought through while the website is read
    own = await ctx.memo("own", read_site)
    await thinking
    brief = await ctx.memo("brief_raw", lambda: think.brief(ctx, intake, own or None))
    ctx.scene("brief", brief={k: brief.get(k) for k in ("brand", "category", "summary", "offer", "audience", "personality", "voice", "conventions", "stale")})
    start_research(ctx, brief, [])

    identity = await ctx.ask(
        "identity", stage=0, kind="form", title="Did I get the basics right?", body="Change anything that is off. Everything after this is built on it.",
        fields=[{"key": "brand", "label": "Brand name", "value": brief["brand"], "required": True}, {"key": "category", "label": "What it is", "value": brief["category"], "required": True},
                {"key": "tagline", "label": "Tagline (leave empty if there is none)", "value": brief.get("tagline", "")}],
        recommended={"brand": brief["brand"], "category": brief["category"], "tagline": brief.get("tagline", "")}, why="Read from your brief" + (" and your current website." if own else "."))
    objective = await ctx.ask(
        "objective", stage=0, kind="choice", title="What should this website do above all else?", body=brief.get("objective_why", ""),
        options=[{"value": k, "label": v} for k, v in sorted(think.OBJECTIVES.items(), key=lambda kv: kv[0] != brief["objective"])],
        recommended=brief["objective"], why="The objective decides the page order, the main button and how success is measured.")
    brief = {**brief, **{k: str(v).strip() for k, v in identity.items() if v or k == "tagline"}, "objective": objective}
    if ctx.tier["name"] != "draft":
        ctx.spawn("harvest", lambda: hunt(ctx, brief, intake.get("url", "")))  # runs while the next questions are answered
    if legal.screen(f"{brief['brand']} {brief['category']}"):
        raise Refused("The corrected details describe something the factory will not build.")
    store.memo_set(ctx.job, "brief", brief)
    store.update_job(ctx.job, name=brief["brand"])

    c = brief.get("contact") or {}
    candidate = [str(f)[:180] for f in brief.get("facts", [])][:8]
    facts = await ctx.ask(
        "facts", stage=0, kind="facts", legal=True, title="Which facts are true and provable?",
        body="Only what you confirm here can appear as a fact on the site. Leave things out freely; nothing will be made up to fill the gap.",
        fields=[{"key": "phone", "label": "Phone", "value": c.get("phone", "")}, {"key": "email", "label": "Email", "value": c.get("email", "")},
                {"key": "address", "label": "Address", "value": c.get("address", ""), "wide": True}, {"key": "hours", "label": "Opening hours", "value": c.get("hours", "")},
                {"key": "domain", "label": "Website address, if you have one", "value": intake.get("url", "")}],
        candidates=candidate, recommended=None, why="Unproven claims can break consumer-protection and advertising rules, so this one always needs you.")
    clean = {k: str(facts.get(k, "")).strip() for k in ("phone", "email", "address", "hours", "domain")}
    clean["proof"] = [str(p).strip()[:200] for p in facts.get("proof", []) if str(p).strip()]
    clean["tagline"] = brief.get("tagline", "")
    store.memo_set(ctx.job, "facts", clean)

    supplied = await ctx.ask(
        "assets", stage=0, kind="assets", legal=bool(own.get("images")), auto=not own.get("images"), title="Do you have a logo, photos or a design?",
        body="Drop them in, paste a Figma link, or carry on without. " + (f"I found {len(own['images'])} pictures on your current site." if own.get("images") else ""),
        own_images=own.get("images", [])[:12], recommended={"files": [], "use_own": False, "figma": ""}, seconds=60,
        why="An approved design always wins over what I would draw. Anything you add must be yours to use.")
    store.memo_set(ctx.job, "supplied", supplied)


async def hunt(ctx: Context, brief: dict, url: str) -> dict:
    """Everything the brand has published or supplied goes into the Source Library, studied and described."""
    from . import guidelines, harvest
    try:
        found = await harvest.run(ctx, brief, url) if (url or llm.available()) else {}
    except (httpx.HTTPError, netsafe.Blocked, BrowserError, OSError, ValueError, KeyError) as err:
        ctx.assume(f"The search for brand assets stopped early ({type(err).__name__}).")
        found = {}
    from . import readers
    papers = [(f["name"], Path(f["path"])) for f in ctx.input.get("files") or []] + [(label, Path(p)) for label, p in found.get("paths", [])]
    known = {s["name"] for s in brandkit.sources(ctx.job)}
    for name, path in papers[:14]:
        if path.suffix.lower() not in readers.KNOWN:
            continue
        try:
            if name not in known:
                readers.store(ctx.job, name, path.suffix.strip("."), await asyncio.to_thread(readers.read, path, name))
            if path.suffix.lower() in (".pdf", ".ai", ".psd", ".psb", ".png", ".jpg", ".jpeg", ".webp", ".pptx", ".docx"):
                await guidelines.study(ctx, path, name)
        except (media.BadMedia, OSError, ValueError) as err:
            ctx.assume(f"{name} could not be read: {str(err)[:120]}")
    described = await guidelines.tag(ctx)
    law = brandkit.rules(ctx.job)
    ctx.scene("library", colors=[{"value": p["name"]} for p in brandkit.find(ctx.job, "color", limit=14)], type=[], families=[p["name"] for p in brandkit.find(ctx.job, "font", limit=6)], pages=[f"{s['name']}: {sum(s['parts'].values())} parts" for s in brandkit.sources(ctx.job)], lines=len(brandkit.find(ctx.job, "copy", limit=900)), art=described)
    return {"found": {k: v for k, v in found.items() if k != "paths"}, "rules": bool(law), "described": described}


def lock(direction: dict, job: str) -> dict:
    """The brand's own colours and typefaces take the place of any that were proposed."""
    law = brandkit.rules(job)
    colors = [c for c in law.get("colors", []) if re.fullmatch(r"#[0-9a-f]{6}", c.get("hex", ""))]
    if len(colors) >= 2:
        light = lambda c: color.lightness(c["hex"])
        vivid = [c for c in colors if max(int(c["hex"][i:i + 2], 16) for i in (1, 3, 5)) - min(int(c["hex"][i:i + 2], 16) for i in (1, 3, 5)) > 50]
        role = lambda *names: next((c["hex"] for c in colors if any(n in (c.get("role", "") + " " + c.get("name", "")).lower() for n in names)), "")
        p = direction["palette"]
        p["accent"] = role("primary") if role("primary") in [c["hex"] for c in vivid] else (vivid[0]["hex"] if vivid else p["accent"])
        p["second"] = next((c["hex"] for c in vivid if c["hex"] != p["accent"]), p["second"])
        p["bg"] = role("background") or (max(colors, key=light)["hex"] if light(max(colors, key=light)) > 0.9 else p["bg"])
        p["ink"] = role("text") or (min(colors, key=light)["hex"] if light(min(colors, key=light)) < 0.35 else p["ink"])
        dark = sorted((c for c in colors if light(c) < 0.45), key=light)
        if dark:
            p["deep"] = dark[0]["hex"]
        pale = [c["hex"] for c in colors if light(c) > 0.86 and c["hex"] != p["bg"]]
        if pale:
            p["tint"] = pale[0]
        direction["locked"] = [c["hex"] for c in colors]
    kinds = law.get("type") or {}
    own = {r: str(kinds.get(r) or "").split(",")[0].strip() for r in ("display", "text")}
    direction["own_fonts"] = {r: re.sub(r"(?i)\b(regular|bold|medium|light|semi ?bold|black|italic|book|thin)\b", "", f).strip() for r, f in own.items() if f}
    if law:
        direction["law"] = {k: law[k][:8] for k in ("imagery", "graphics", "layout", "dont", "logo") if law.get(k)}
    return tokens.normalise(direction)


async def brand_type(ctx: Context, direction: dict) -> list[dict]:
    """The exact brand typefaces: from supplied files, else from the open library, else a named stand-in."""
    from .figma import standin
    out = []
    files = [f for f in ctx.input.get("files") or [] if Path(f["path"]).suffix.lower() in (".ttf", ".otf", ".woff", ".woff2")]
    for role, family in list((direction.get("own_fonts") or {}).items()):
        key = re.sub(r"[^a-z]", "", family.lower())
        mine = [f for f in files if key and key in re.sub(r"[^a-z]", "", json.dumps(fonts.font_name(f["path"])).lower())]
        record = None
        try:
            record = await asyncio.to_thread(fonts.supplied, family, mine, ctx.dir / "fonts") if mine else await fonts.fetch_any(family, [400, 500, 600, 700], True)
        except (httpx.HTTPError, OSError, KeyError, ValueError):
            record = None
        if record is None:
            other = standin.for_family(family)
            record = await fonts.fetch_any(other, [400, 500, 600, 700], True)
            ctx.assume(f"{family} is the brand's typeface but its files were not supplied and it is not open, so {other} stands in for it.")
            direction["own_fonts"][role] = other
        if record:
            out.append(record)
    return out


def start_research(ctx: Context, brief: dict, loved: list[str]) -> None:
    if not ctx.tier["corpus"]:
        return

    async def go():
        research.purge_old()
        targets = research.plan(brief, loved, ctx.tier["corpus"])
        ctx.agent("Inspiration Researcher", "start", f"Studying {len(targets)} reference sites")
        ctx.scene("corpus", total=len(targets))

        def on_site(r):
            ctx.scene("ref", host=r["host"], group=research.GROUP_NAMES[r["group"]], score=r.get("score"), skipped=r.get("skipped", ""), shot=bool(r.get("shot")),
                      colors=r.get("colors", [])[:5], families=r.get("families", [])[:2], modern=r.get("modern", [])[:4])

        rows = await research.gather(targets, on_site, ctx.tier["shots"])
        done = sum(1 for r in rows if not r.get("skipped"))
        ctx.agent("Inspiration Researcher", "done", f"Studying {len(targets)} reference sites", note=f"{done} studied, {len(rows) - done} skipped by the rules")
        return rows

    ctx.spawn("corpus", go)


# ---- 2. Inspiration research --------------------------------------------------------------
async def s2_research(ctx: Context) -> None:
    brief = store.memo_get(ctx.job, "brief")
    start_research(ctx, brief, [])
    loved = await ctx.ask("loves", stage=1, kind="text", title="Any websites you admire?", body="Paste one or more addresses, or skip. I will study how they work, never copy them.",
                          recommended="", seconds=30, placeholder="For example: a brand you envy, in any industry", why="Your taste is the best steer there is.")
    corpus = await ctx.background["corpus"] if "corpus" in ctx.background else (store.memo_get(ctx.job, "corpus") or [])
    extra = [u for u in re.split(r"[\s,]+", loved or "") if "." in u][:5]
    if extra and ctx.tier["corpus"] and not store.memo_get(ctx.job, "corpus_extra"):
        targets = [("competitor", u) for u in research._safe(extra)]
        rows = await research.gather(targets, lambda r: ctx.scene("ref", host=r["host"], group="You admire these", score=r.get("score"), skipped=r.get("skipped", ""), shot=bool(r.get("shot")),
                                                                  colors=r.get("colors", [])[:5], families=r.get("families", [])[:2], modern=r.get("modern", [])[:4]), len(targets))
        corpus = rows + corpus
        store.memo_set(ctx.job, "corpus", corpus)
        store.memo_set(ctx.job, "corpus_extra", True)
    if ctx.tier["name"] != "draft":  # after a restart the search is picked up here, and a finished one is not repeated
        ctx.spawn("harvest", lambda: hunt(ctx, brief, ctx.input.get("url", "")))
    if "harvest" in ctx.background:
        ctx.agent("Librarian", "start", "Waiting for the last brand assets")
        await ctx.background["harvest"]
        ctx.agent("Librarian", "done", "Waiting for the last brand assets", note="the Source Library is complete")
        await shelf_review(ctx)
    await mind.settle(ctx)
    await mind.clarify(ctx)
    await mind.settle(ctx)
    digest = research.digest(corpus)
    if extra:
        digest["client_admires"] = extra
    store.memo_set(ctx.job, "digest", digest)
    (ctx.dir / "inspiration-report.json").write_text(json.dumps({"digest": digest, "sites": corpus}, indent=1))
    ctx.scene("digest", digest={k: digest[k] for k in ("studied", "skipped", "families", "techniques", "average", "by_group")})


async def shelf_review(ctx: Context) -> None:
    """The person sees what was found and takes out anything that is wrong or not theirs."""
    rows = [p for p in brandkit.find(ctx.job, limit=1500) if p["kind"] in ("logo", *brandkit.PICTURES) and p["file"] and brandkit.usable(p)]
    rows.sort(key=lambda p: (p["kind"] != "logo", -((p["value"] or {}).get("quality") or 50)))
    spare, rows = rows[60:], rows[:60]
    for p in spare:  # nothing the person has not seen is used
        if p["value"].get("url"):
            brandkit.change(ctx.job, p["id"], refused=True)
    found = any(p["value"].get("url") or p["value"].get("page") for p in rows)
    if not rows or store.memo_get(ctx.job, "shelf"):
        return
    keep = await ctx.ask("shelf", stage=1, kind="shelf", legal=found, title=f"I found {len(rows)} assets. Keep the ones that are right.", body="Untick anything that is not yours, out of date or wrong. By keeping an asset you confirm you have the right to use it on this website.", seconds=90,
                         options=[{"value": p["id"], "label": p["name"][:60], "note": f"{p['kind']}" + (f", {p['value'].get('about')}" if p["value"].get("about") else ""), "file": p["file"]} for p in rows], recommended=[p["id"] for p in rows], why="Your own pictures and logo always come before anything made or found elsewhere.")
    for p in rows:
        if keep is not None and p["id"] not in keep:
            brandkit.change(ctx.job, p["id"], refused=True)
    store.memo_set(ctx.job, "shelf", list(keep or []))


# ---- 3. Strategy ----------------------------------------------------------------------------
async def s3_strategy(ctx: Context) -> None:
    brief, digest, own = store.memo_get(ctx.job, "brief"), store.memo_get(ctx.job, "digest"), store.memo_get(ctx.job, "own")
    design = await ctx.memo("design", lambda: intake_design(ctx))
    if studio.tier_studies(ctx.tier):  # an agency's way: study the market and the category, then set concepts from it
        dossier = await studio.dossier(ctx, brief)
        strategy = await ctx.memo("strategy", lambda: studio.concepts(ctx, brief, digest, dossier, design or None, own or None))
    else:
        strategy = await ctx.memo("strategy", lambda: think.directions(ctx, brief, digest, design or None, own or None))
    strategy["directions"] = [lock(d, ctx.job) for d in strategy["directions"]]  # guidelines outrank taste
    await boards(ctx, brief, strategy)
    options = [{"value": n, "label": d["name"], "idea": (d.get("concept") or {}).get("big_idea") or d["idea"], "why": d.get("why", ""), "palette": d["palette"], "fonts": d["fonts"], "feel": d.get("feel", []), "board": f"board-{n}",
                "refs": d.get("refs", [])[:3], "story": (d.get("concept") or {}).get("story", "")[:400], "beats": [f"{b.get('competitor')}: {b.get('how')}" for b in (d.get("concept") or {}).get("beats", [])[:3] if isinstance(b, dict)],
                "principles": (d.get("concept") or {}).get("principles", [])[:5]} for n, d in enumerate(strategy["directions"])]
    choice = await ctx.ask("direction", stage=2, kind="boards", title="Three directions. Which one feels right?", body=f"The promise every page must deliver: {strategy['promise']}",
                           options=options, recommended=strategy["recommended"], seconds=90, why="This is the cheapest moment to change course. It takes a minute now and hours later.")
    index = int(choice.get("index", choice.get("value", 0)) if isinstance(choice, dict) else choice)
    direction = tokens.normalise(dict(strategy["directions"][index if index in range(len(options)) else 0]))
    if isinstance(choice, dict) and choice.get("note"):
        direction["client_note"] = str(choice["note"])[:400]
    if direction.get("own_fonts"):
        store.memo_set(ctx.job, "brand_type", await brand_type(ctx, direction))
    store.memo_set(ctx.job, "direction", direction)
    await mind.settle(ctx)  # why this one, and what the others lacked
    (ctx.dir / "direction-brief.json").write_text(json.dumps({"promise": strategy["promise"], "chosen": direction, "others": [d["name"] for d in strategy["directions"]],
                                                              "keep": strategy.get("codes_keep"), "break": strategy.get("codes_break")}, indent=1))


async def intake_design(ctx: Context) -> dict:
    supplied = store.memo_get(ctx.job, "supplied") or {}
    if supplied.get("figma"):
        return await discover.read_figma(supplied["figma"])
    for file in supplied.get("files", []):
        if file["kind"] == "design":
            return discover.read_design_file(file["name"], Path(file["path"]).read_bytes())
    if brandkit.sources(ctx.job):
        colors, families = [p["name"] for p in brandkit.find(ctx.job, "color", limit=10)], [p["name"] for p in brandkit.find(ctx.job, "font", limit=4)]
        return {"kind": "library", "ready": bool(colors), "colors": colors, "families": families, "frames": [], "gaps": []}
    return {}


async def boards(ctx: Context, brief: dict, strategy: dict) -> None:
    """Render each direction as a real page opening, so the choice is made on what will be built."""
    for n, d in enumerate(strategy["directions"]):
        out = ctx.dir / "boards" / str(n)
        if (out / "index.html").exists():
            continue
        assets = {f"a{i}": sir.Asset(id=f"a{i}", shape=s, alt="Artwork") for i, s in enumerate(("landscape", "portrait", "square"), 1)}
        pictures = {"hero-editorial": "a1", "hero-cinema": "a1", "hero-stage": "a1"}.get(d["hero"], "a2")
        hero = {"title": d.get("headline") or brief["offer"][0], "intro": brief.get("summary", "")[:150], "image": pictures, "image2": "a3", "image3": "a1", "art": d["art"],
                "cta": {"label": "Get in touch", "href": "/"}, "cta2": {"label": "See more", "href": "/"}}
        kind = "hero-poster" if d["hero"] == "hero-cinema" else d["hero"]  # cinema needs a photograph
        page = sir.Page(id="home", path="/", label="Home", title=d["name"], description=d["idea"][:150], noindex=True, sections=[
            sir.Section(id="hero", type=kind, tone="second" if kind == "hero-poster" else "base", content=hero),
            sir.Section(id="strip", type="marquee", tone="deep", content={"items": [{"label": o[:28]} for o in (brief["offer"] * 4)[:6]]}),
            sir.Section(id="say", type="statement", tone="accent", content={"title": strategy["promise"]})])
        site = sir.Site(brand=brief["brand"], direction=dict(d), pages=[page], assets=assets, cta={"label": "Get in touch", "href": "/"})
        await static.build(site, out, only_home=True)
    ctx.scene("boards", count=len(strategy["directions"]))


# ---- 4. Experience architecture ------------------------------------------------------------------
async def s4_architecture(ctx: Context) -> None:
    brief, strategy, direction = (store.memo_get(ctx.job, k) for k in ("brief", "strategy", "direction"))
    wanted = ctx.input.get("platform") if ctx.input.get("platform") in ADAPTERS else ""
    sells = brief["objective"] == "commerce" or re.search(r"(?i)\bshopify\b|online (store|shop)|sell (it |them )?online|e-?commerce|add to cart|checkout", ctx.input.get("text", ""))
    target = wanted or await ctx.ask("platform", stage=3, kind="choice", title="How should the finished site be delivered?", body="This decides what the pages can promise: a Shopify store can be bought from, the others take enquiries.",
                           options=[{"value": a.key, "label": a.label, "note": a.note, "locked": a.locked} for a in ADAPTERS.values()], recommended="shopify" if sells else "static",
                           why="You sell products, so a store lets people buy them." if sells else "The ready-to-host site is fastest. Pick another if your team already works in that system.")
    store.memo_set(ctx.job, "platform", target if target in ADAPTERS and not ADAPTERS[target].locked else "static")
    plan = await ctx.memo("plan_raw", lambda: think.architecture(ctx, brief, strategy, direction, facts_of(ctx), ctx.tier["pages"]))
    ctx.scene("sitemap", svg=diagrams.sitemap(plan), journeys=plan.get("journeys", [])[:5])
    optional = [p for p in plan["pages"] if p["id"] not in ("home", "contact")]
    keep = await ctx.ask("pages", stage=3, kind="multi", title="Which pages should the site have?", body="Home, Contact and the legal pages are always included.",
                         options=[{"value": p["id"], "label": p["label"], "note": p.get("purpose", "")} for p in optional], recommended=[p["id"] for p in optional],
                         why="Every page here has a job. Untick any you do not need.")
    plan["pages"] = [p for p in plan["pages"] if p["id"] in ("home", "contact") or p["id"] in (keep or [])]
    paths = {p["path"] for p in plan["pages"]}
    if (plan.get("cta2") or {}).get("href") and not any(plan["cta2"]["href"].strip("/") == p.strip("/") for p in paths):
        plan["cta2"] = {}
    store.memo_set(ctx.job, "plan", plan)
    pack = ctx.dir / "architecture"
    pack.mkdir(exist_ok=True)
    for name, text in diagrams.pack(plan).items():
        (pack / name).write_text(text)
    if "copy" not in ctx.background:  # writing starts while the next questions are answered
        ctx.spawn("copy", lambda: write_copy(ctx))



# ---- 5. Style language ---------------------------------------------------------------------------------
async def s5_style(ctx: Context) -> None:
    direction = store.memo_get(ctx.job, "direction")
    ctx.agent("CSS Styling Director", "start", "Solving the palette and type system")
    tones = color.tones(direction["palette"])
    families = {role: await fonts.fetch(name) for role, name in direction["fonts"].items()}
    style = ctx.dir / "style"
    style.mkdir(exist_ok=True)
    (style / "tokens.css").write_text(tokens.css(direction, {r: fonts.stack(f) for r, f in families.items()}))
    (style / "tokens.json").write_text(json.dumps(tokens.w3c(direction), indent=2))
    ratios = {t: round(color.contrast(v["fg"], v["bg"]), 1) for t, v in tones.items()}
    ctx.agent("CSS Styling Director", "done", "Solving the palette and type system", note="all text pairs at AA or better")
    ctx.agent("Vector Designer", "start", "Drawing original artwork")
    art = [vector.optimise(vector.svg(direction["art"], s, 800, 900, vector.solid_colors(direction["palette"]))) for s in (3, 17, 41)]
    for n, svg in enumerate(art):
        (style / f"art-{n + 1}.svg").write_text(svg)
    ctx.agent("Vector Designer", "done", "Drawing original artwork", note=f"{len(art)} pieces, linted")
    ctx.scene("style", tones=tones, fonts=direction["fonts"], ratios=ratios, art=art, look=direction["look"])
    can_make = bool(config.secret("fal_key")) and ctx.tier["image_count"]
    uploads = [f for f in (store.memo_get(ctx.job, "supplied") or {}).get("files", []) if f["kind"] == "photo"]
    price = images.FAL[ctx.tier["images"]][1]
    options = [{"value": "vector", "label": "Original artwork", "note": "Generative vector art in your palette. Free, fastest, and yours."}]
    if can_make:
        options.insert(0, {"value": "generate", "label": "AI photography", "note": f"Made for this site, marked as AI-made in the file data. Use your own photographs for real products. Up to {ctx.tier['image_count']} pictures, about ${price * ctx.tier['image_count']:.2f}."})
    if ctx.tier["image_count"]:
        options.append({"value": "openverse", "label": "Open-licence photographs", "note": "CC0 and public-domain only, from Openverse. Free."})
    recommended = "generate" if can_make else "vector"
    mode = await ctx.ask("imagery", stage=4, kind="choice", title="Where should pictures come from?", body=f"Your {len(uploads)} uploaded pictures are used first." if uploads else "", options=options,
                         recommended=recommended, why="Every picture gets a licence record, whichever you choose.")
    store.memo_set(ctx.job, "imagery", mode)


# ---- 6. Intake and readiness ------------------------------------------------------------------------------
async def goods(ctx: Context) -> None:
    """The products the store will open with. Prices and products come only from the person, or from their own published pages with their yes."""
    from . import catalogue
    if store.memo_get(ctx.job, "catalogue") is not None:
        return
    offers = brandkit.find(ctx.job, "offer", limit=200)
    pictures = [p for p in brandkit.find(ctx.job, "product", limit=400) if brandkit.usable(p)]
    found = catalogue.from_library(offers, pictures, store.memo_get(ctx.job, "brief")["brand"])[:120]
    answer = await ctx.ask("catalogue", stage=5, kind="catalogue", legal=True, title="Which products should the store open with?",
                           body="Add a product file from Shopify, WooCommerce or a spreadsheet" + (", or keep the products found on your website" if found else "") + ". You can also skip this and add products in Shopify. Everything arrives there as a draft.",
                           options=[{"value": n, "label": p["title"], "note": p["variants"][0]["price"] and f"Price stated on your site: {p['variants'][0]['price']}" or "No price found"} for n, p in enumerate(found)], recommended=None,
                           why="Product names and prices are promises to buyers, so only you can settle them.")
    answer = answer if isinstance(answer, dict) else {}
    rows, notes = await asyncio.to_thread(catalogue.load, answer.get("files", []))
    for n in notes:
        ctx.assume(n)
    have = {p["handle"] for p in rows}
    rows += [p for n, p in enumerate(found) if n in set(answer.get("keep", [])) and p["handle"] not in have]
    store.memo_set(ctx.job, "catalogue", rows)
    ctx.say(f"{len(rows)} products are ready for the store" if rows else "The store will open without products. Add them in Shopify.", "good" if rows else "info")


async def s6_intake(ctx: Context) -> None:
    supplied, design = store.memo_get(ctx.job, "supplied") or {}, store.memo_get(ctx.job, "design") or {}
    folder = ctx.dir / "media"
    folder.mkdir(exist_ok=True)
    if store.memo_get(ctx.job, "platform") == "shopify":
        await goods(ctx)
    ready: dict = {"design": design.get("kind", "none"), "gaps": list(design.get("gaps", [])), "photos": 0, "logo": ""}
    uploads = []
    for file in supplied.get("files", []):
        path = Path(file["path"])
        if file["kind"] == "logo":
            try:
                data = path.read_bytes()
                if path.suffix == ".svg":
                    (folder / "logo.svg").write_text(media.lint_svg_upload(data))
                    ready["logo"] = "logo.svg"
                else:
                    img = media.safe_open(data)
                    img.thumbnail((480, 200))
                    img.save(folder / "logo.webp", "WEBP", quality=90)
                    ready["logo"] = "logo.webp"
            except (media.BadMedia, OSError) as err:
                ctx.assume(f"{file['name']} could not be used as a logo: {str(err)[:100]}")
                continue
            media.ledger_add(ctx.dir, {"asset": "logo", "origin": "upload", "licence": "Client's own, rights confirmed by the client", "source": file["name"], "alt": ""})
        elif file["kind"] == "photo":
            uploads.append({"path": file["path"], "origin": "upload", "source": file["name"]})
    if supplied.get("use_own"):
        own = store.memo_get(ctx.job, "own") or {}
        fetched = await discover.fetch_images(supplied.get("own_images") or own.get("images", []), 10)
        for n, (url, data) in enumerate(fetched):
            target = ctx.dir / "uploads" / f"own-{n}.bin"
            target.parent.mkdir(exist_ok=True)
            target.write_bytes(data)
            uploads.append({"path": str(target), "origin": "own-site", "source": url})
    shelf = ctx.dir / "library"
    marks = [p for p in brandkit.find(ctx.job, "logo", limit=40) if brandkit.usable(p) and not re.search(r"(?i)icon|favicon|revers|white|mono|app ", p["name"])]
    marks.sort(key=lambda p: (not p["file"].endswith(".svg"), "primary" not in p["name"].lower(), -p["uses"]))
    for p in marks[:8] if not ready["logo"] else []:
        if p["file"] and (shelf / p["file"]).exists() and not ready["logo"]:
            try:
                if p["file"].endswith(".svg"):
                    (folder / "logo.svg").write_text(media.lint_svg_upload((shelf / p["file"]).read_bytes()))
                    ready["logo"] = "logo.svg"
                else:
                    img = media.safe_open((shelf / p["file"]).read_bytes())
                    img.thumbnail((480, 200))
                    img.save(folder / "logo.webp", "WEBP", quality=92)
                    ready["logo"] = "logo.webp"
                media.ledger_add(ctx.dir, {"asset": "logo", "origin": "upload", "licence": "Client's own, rights confirmed by the client", "source": p["name"], "alt": ""})
            except (media.BadMedia, OSError):
                continue
    if not ready["logo"]:
        ready["gaps"].append("No logo supplied, so the name is set in type. Creating a logo is a separate brand project.")
        ctx.assume("No logo was supplied. The brand name is set in the display typeface.")
    ready["photos"] = len(uploads)
    for gap in design.get("gaps", []):
        ctx.assume(gap)
    store.memo_set(ctx.job, "readiness", {**ready, "uploads": uploads})
    ctx.scene("readiness", **ready)


# ---- 7. Normalise ----------------------------------------------------------------------------------------------
async def write_copy(ctx: Context) -> dict:
    brief, strategy, direction, plan = (store.memo_get(ctx.job, k) for k in ("brief", "strategy", "direction", "plan"))
    facts = facts_of(ctx)

    async def one(page):
        value = await ctx.memo(f"copy:{page['id']}", lambda: think.copy(ctx, page, brief, strategy, direction, plan, facts))
        ctx.scene("copy", page=page["label"], title=value["title"], lines=[t for s in value["sections"][:3] for t in sir.texts(s["content"])[:2]][:5])
        return page["id"], value

    return dict(await asyncio.gather(*(one(p) for p in plan["pages"])))


async def s7_normalise(ctx: Context) -> None:
    await mind.settle(ctx)
    ctx.spawn("copy", lambda: write_copy(ctx))
    written = await ctx.background["copy"]
    brief, direction, plan, ready = (store.memo_get(ctx.job, k) for k in ("brief", "direction", "plan", "readiness"))
    facts = facts_of(ctx)
    domain = ""
    if facts.get("domain"):
        try:
            domain = "https://" + netsafe.normalise(facts["domain"]).split("://")[1].split("/")[0]
        except netsafe.Blocked:
            ctx.assume("The website address could not be read, so canonical links use a placeholder domain.")
    if not domain:
        ctx.assume("No domain was given. Canonical links and the sitemap use a placeholder to be replaced at launch.")
    site = sir.Site(brand=brief["brand"], tagline=facts.get("tagline", ""), url=domain, locale=brief.get("locale") or "en-IN", region=brief.get("region") or "IN", category=brief["category"],
                    objective=brief["objective"], phone=facts.get("phone", ""), email=facts.get("email", ""), address=facts.get("address", ""), hours=facts.get("hours", ""), logo=ready.get("logo", ""),
                    direction=direction, cta=clean_link(plan["cta"], "Get in touch"), footer_line=direction.get("headline", "").replace("*", "").replace("|", " ")[:60],
                    social=[u for u in (store.memo_get(ctx.job, "own") or {}).get("social", []) if u.startswith("https://")][:5])
    sector = legal.regulated(f"{brief['category']} {brief.get('summary', '')} {' '.join(brief['offer'])}")
    site.typefaces = store.memo_get(ctx.job, "brand_type") or []
    site.notice = " ".join(v["notice"] for v in sector.values() if v["notice"])
    store.memo_set(ctx.job, "sector", {k: v["checks"] for k, v in sector.items()})
    for p in plan["pages"]:
        page_copy = written[p["id"]]
        page = sir.Page(id=p["id"], path=p["path"], label=p["label"][:24], title=page_title(page_copy["title"], brief["brand"]), description=meta_description(page_copy["description"], brief),
                        keyword=p.get("keyword", ""), purpose=p.get("purpose", ""), schema_type=p.get("schema_type", "WebPage"))
        for s in page_copy["sections"]:
            sid = ops.unique(site, s["type"])
            page.sections.append(sir.Section(id=f"{p['id']}-{sid}", type=s["type"], tone=s["tone"], content=sir.adopt_images(site, s["content"])))
        site.pages.append(page)
    unique_meta(site)
    if site.cta.get("href") == "/contact/":  # the main button already goes there
        for p in site.pages:
            if p.id == "contact" and sum(1 for q in site.pages if q.path != "/") > 2:
                p.in_nav = False
    ops.prove_stats(site, facts_text(ctx))
    ops.tidy(site)
    for lp in drafts.legal_pages(brief, facts, False, store.memo_get(ctx.job, "platform") == "shopify"):
        site.pages.append(sir.Page(id=lp["id"], path=f"/{lp['id']}/", label=lp["label"], title=f"{lp['title']} | {brief['brand']}"[:65], in_nav=False,
                                   description=f"{lp['title']} for the {brief['brand']} website, with the details that apply to visitors and how to reach us."[:160], sections=[
                                       sir.Section(id=f"{lp['id']}-hero", type="page-hero", content={"title": lp["title"]}),
                                       sir.Section(id=f"{lp['id']}-text", type="article", content={"body": lp["body"].replace("{pictures}", "Artwork was made for this site.")})]))
    for asset in site.assets.values():
        asset.alt = asset.alt or asset.brief[:110]
    save_site(ctx.dir, site)
    ctx.scene("sir", pages=len(site.pages), sections=sum(len(p.sections) for p in site.pages), assets=len(site.assets), version=site.version)
    await publish(ctx.job, ctx.dir, site, "Wireframe", wire=True)


def clean_link(link: dict, fallback: str) -> dict:
    return {"label": str(link.get("label") or fallback)[:24], "href": str(link.get("href") or "/contact/")}


def page_title(title: str, brand: str) -> str:
    title = " ".join(title.replace("|", "-").replace("*", "").split())
    if brand.lower() not in title.lower() and len(title) + len(brand) + 3 <= 62:
        title = f"{title} | {brand}"
    return title[:64] if len(title) >= 15 else f"{title} at {brand}"[:64].ljust(15)


def meta_description(text: str, brief: dict) -> str:
    text = " ".join(str(text).replace("*", "").split())
    if len(text) < 70:
        text = f"{text} {brief['brand']}: {', '.join(brief['offer'][:4])}."
    if len(text) < 70:
        text += " Get in touch to find out more."
    return text if len(text) <= 160 else text[:157].rsplit(" ", 1)[0] + "."


def unique_meta(site: sir.Site) -> None:
    seen_t, seen_d = set(), set()
    for p in site.pages:
        if p.title in seen_t:
            p.title = f"{p.label}: {p.title}"[:64]
        if p.description in seen_d:
            p.description = f"{p.label}. {p.description}"[:158]
        seen_t.add(p.title)
        seen_d.add(p.description)


# ---- 8. Generate ------------------------------------------------------------------------------------------------
async def s8_generate(ctx: Context) -> None:
    site = load_site(ctx.dir)
    await publish(ctx.job, ctx.dir, site, "First styled build")
    mode, ready = store.memo_get(ctx.job, "imagery"), store.memo_get(ctx.job, "readiness")

    async def pictures():
        if store.memo_get(ctx.job, "pictures_done"):
            return True
        ctx.agent("Image Maker", "start", "Sourcing pictures")

        def arrived(a):
            (ctx.dir / "sir.json").write_text(site.model_dump_json(indent=1))  # a paid picture survives a pause
            ctx.scene("picture", id=a.id, origin=a.origin, alt=a.alt, file=(a.media.get("sizes") or [{}])[0].get("file", ""))

        chosen = await from_library(ctx, site)
        if chosen:
            ctx.say(f"{chosen} places filled with the brand's own pictures, chosen by what they show", "good")
        had = sum(1 for a in site.assets.values() if a.media and a.origin in ("upload", "own-site")) - chosen
        budget = picture_budget(ctx)

        def counting(n, total, tried):
            ctx.doing("Image Maker", f"{n} of {total} pictures ready" + (f", {tried - n} became artwork" if tried > n else ""))
            ctx.scene("pictures", ready=n, total=total, tried=tried, budget=round(budget))
        await images.fill(site, ctx.job, ctx.dir, mode, ctx.tier["images"], ready.get("uploads", [])[had:], arrived, max(0, ctx.tier["image_count"] - had), seconds=budget, on_progress=counting)
        if mode == "generate" and llm.available() and not store.memo_get(ctx.job, "pictures_second"):
            try:
                await asyncio.wait_for(second_look(ctx, site), 100)
            except asyncio.TimeoutError:
                ctx.say("The picture check took too long, so the pictures stand as made", "warn")
        store.memo_set(ctx.job, "pictures_second", True)
        save_site(ctx.dir, site)
        store.memo_set(ctx.job, "pictures_done", True)
        made = sum(1 for a in site.assets.values() if a.media)
        ctx.agent("Image Maker", "done", "Sourcing pictures", note=f"{made} pictures, all licensed" if made else "original artwork throughout")
        return True

    async def signature():
        out = []
        for n in range(ctx.tier["bespoke"]):
            brief, strategy, direction = (store.memo_get(ctx.job, k) for k in ("brief", "strategy", "direction"))
            taken = {v for s in site.pages[0].sections for v in s.content.values() if isinstance(v, str)}  # never repeat a picture already on this page
            free = [a for a in site.assets.values() if a.id not in taken]
            pics = [{"id": a.id, "shape": a.shape, "alt": a.alt} for a in free[n * 3: n * 3 + 3]]
            note = {**direction, "idea": direction["idea"] + (" Make this one quieter and typographic." if n else "")}
            out.append(await think.bespoke(ctx, brief, strategy, note, facts_of(ctx), think.contrast_note(direction), pics))
        return out

    async def none():
        return []
    _, sections = await asyncio.gather(pictures(), none() if ctx.tier.get("atelier") and llm.available() else ctx.memo("bespoke", signature))
    own = [a for a in site.assets.values() if a.origin in ("upload", "own-site", "cc0") and a.media]
    if own:
        alts = await think.alt_texts(ctx, [(a.id, ctx.dir / "media" / f"{a.media['sizes'][0]['file']}.webp", a.alt) for a in own[:16]])
        for aid, text in alts.items():
            if aid in site.assets and text:
                site.assets[aid].alt = text
    home = site.pages[0]
    if ctx.tier.get("atelier") and llm.available():
        from . import atelier
        save_site(ctx.dir, site)
        try:
            await atelier.run(ctx, site, home, ctx.tier["atelier"])
        except (BrowserError, KeyError, TypeError, ValueError, OSError) as err:  # the last saved page stands
            ctx.assume(f"Composing by hand stopped early ({type(err).__name__}), so the last good version of the page was kept.")
            site = load_site(ctx.dir)
            home = site.pages[0]
        if store.memo_get(ctx.job, "atelier_done"):
            store.memo_set(ctx.job, "variant", {"chosen": "composed by hand", "offered": ["composed by hand"], "why": "The opening was composed for this brand."})
        if ctx.tier.get("all_pages"):  # Studio: every page is designed as a whole, in the same concept, not assembled from parts
            for page in [p for p in site.pages[1:] if p.id not in LEGAL_IDS and p.id not in ("credits", "404")]:
                if ctx.left() < 360:
                    ctx.assume("Time ran short, so the remaining inner pages keep their well-made standard layouts.")
                    break
                try:
                    await atelier.run(ctx, site, page, 1)
                except (BrowserError, KeyError, TypeError, ValueError, OSError) as err:
                    ctx.assume(f"Composing {page.label} stopped early ({type(err).__name__}), so its standard layout was kept.")
                    site = load_site(ctx.dir)
                save_site(ctx.dir, site)
    if not any(s.type == "bespoke" for s in home.sections):
        for n, raw in enumerate(s for s in sections if s):
            await place_signature(ctx, site, home, raw, n)
    credits = site.page("credits")
    if credits:
        rows = media.ledger(ctx.dir)
        kinds = {r["origin"] for r in rows}
        lines = [text for key, text in (("upload", "Pictures and logo supplied by the brand."), ("own-site", "Pictures from the brand's previous website."), ("generated", "Some pictures were made with AI for this site and are marked in their file data."),
                                        ("cc0", "Some photographs are public-domain or CC0 works."), ("vector", "Patterns and artwork were drawn for this site.")) if key in kinds]
        lines += [f"- {r['source']}" for r in rows if r["origin"] == "cc0"]
        credits.sections[1].content["body"] = re.sub(r"## Pictures\n[\s\S]*", "## Pictures\n" + "\n".join(lines or ["Artwork was made for this site."]), credits.sections[1].content["body"])
    save_site(ctx.dir, site)
    await publish(ctx.job, ctx.dir, site, "Complete first build")
    if ctx.tier["variants"] > 1:
        await hero_variants(ctx)


def picture_budget(ctx: Context) -> float:
    """How long pictures may take: a share of the time left, never so little that nothing arrives, never so much it holds the build."""
    return max(45.0, min(150.0, ctx.left() * 0.15))


async def from_library(ctx: Context, site: sir.Site) -> int:
    """Every picture place is offered to the Source Library first. The best match by meaning, quality and shape is used."""
    folder, used, count = ctx.dir / "library", set(), 0
    waiting = sorted((a for a in site.assets.values() if not a.media), key=lambda a: images.priority(site, a.id))
    for asset in waiting:
        p = brandkit.pick(ctx.job, f"{asset.brief} {asset.alt}", asset.shape, used)
        if p is None or not (folder / p["file"]).exists():
            continue
        try:
            img = await asyncio.to_thread(media.safe_open, (folder / p["file"]).read_bytes())
            cut = img.mode == "RGBA" and img.getextrema()[3][0] == 0
            asset.media = await asyncio.to_thread(media.exact, img, ctx.dir / "media", asset.id) if cut else await asyncio.to_thread(media.variants, img, asset.shape, ctx.dir / "media", asset.id)
        except (media.BadMedia, OSError):
            continue
        used.add(p["id"])
        rights = str(p["value"].get("rights", "own"))
        asset.origin, asset.licence, asset.source = "own-site" if p["value"].get("url") else "upload", "Client's own, rights confirmed by the client" if rights == "own" else rights, p["value"].get("url") or f"Source Library: {p['name'][:60]}"
        asset.alt = p["value"].get("about") or asset.alt
        images.record(ctx.dir, asset)
        ctx.scene("picture", id=asset.id, origin=asset.origin, alt=asset.alt, file=asset.media["sizes"][0]["file"])
        count += 1
    return count


async def second_look(ctx: Context, site: sir.Site) -> None:
    """A picture editor rejects machine-made pictures with visible faults or twins; each is remade once, or becomes artwork."""
    made = [a for a in site.assets.values() if a.origin == "generated" and a.media.get("sizes")]
    if not made:
        return
    rows = [(a.id, ctx.dir / "media" / f"{a.media['sizes'][0]['file']}.webp", a.brief) for a in made]
    bad = (await ctx.memo("pictures_review", lambda: think.picture_edit(ctx, rows)))[:5]
    redo = [(site.assets[b["id"]], b) for b in bad if b["id"] in site.assets and site.assets[b["id"]].media]
    if not redo:
        return
    for asset, b in redo:
        if b.get("brief"):
            asset.brief, asset.alt = b["brief"][:400], (b.get("alt") or asset.alt)[:160]
        asset.media, asset.origin = {}, "pending"
    ctx.say(f"Picture Editor sent {len(redo)} pictures back to be remade", "good")
    await images.fill(site, ctx.job, ctx.dir, "generate", ctx.tier["images"], [], lambda a: ctx.scene("picture", id=a.id, origin=a.origin, alt=a.alt, file=(a.media.get("sizes") or [{}])[0].get("file", "")), len(redo), {a.id for a, _ in redo}, seconds=60)


async def place_signature(ctx: Context, site: sir.Site, home: sir.Page, raw: dict, n: int) -> None:
    """Admit a model-written section only if it passes the filter and renders cleanly at three widths."""
    kit = static.Kit(site, home, "media/", "")
    before = site.bespoke_css
    try:
        section = ops.admit_bespoke(site, raw, kit)
    except ValueError as err:
        ctx.say(f"Signature section set aside: {err}", "warn")
        site.bespoke_css = before
        return
    at = min(2 + n * 3, len(home.sections) - 1)
    home.sections.insert(at, section)
    trial = ctx.dir / "trial"
    await static.build(site, trial, ctx.dir / "media", only_home=True)
    problems = []
    with gates.Server(trial, static.security_headers(site)) as server:
        async with browser.page(1440, 900, reduced_motion="reduce") as tab:
            await tab.goto(server.url + "/", wait_until="load")
            await browser.settle(tab)
            for width in (320, 768, 1440):
                await tab.set_viewport_size({"width": width, "height": 900})
                await tab.wait_for_timeout(150)
                problems += [r["msg"] for r in await tab.evaluate(gates.PROBE) if r["section"] == section.id and r["rule"] in ("overflow", "clipped")]
                box = await tab.evaluate("id => { const r = document.getElementById(id).getBoundingClientRect(); return [r.width, r.height]; }", section.id)
                if box[1] < 120 or box[1] > 3200:
                    problems.append(f"height {round(box[1])} px at {width}")
    shutil.rmtree(trial, ignore_errors=True)
    if problems:
        home.sections.remove(section)
        site.bespoke_css = before
        ctx.say(f"Signature section set aside after testing: {problems[0]}", "warn")
    else:
        ctx.say(f"Signature section added: {section.content.get('idea') or 'a one-off moment for this brand'}", "good")


async def hero_variants(ctx: Context) -> None:
    """Render alternative openings, let the reviewer choose, keep the rest for the report."""
    if store.memo_get(ctx.job, "variant") or ctx.left() < 240:
        return
    site, direction, strategy = load_site(ctx.dir), store.memo_get(ctx.job, "direction"), store.memo_get(ctx.job, "strategy")
    hero = site.pages[0].sections[0]
    photo = next((a for a in site.assets.values() if a.media), None)
    pool = [h for h in library.HOME_HEROES if h != hero.type and (photo or h not in ("hero-cinema", "hero-collage"))]
    others = [hero.type] + sorted(pool, key=lambda h: h in ("hero-poster",) and bool(photo))[: ctx.tier["variants"] - 1]
    ids = [a.id for a in site.assets.values()]
    shots, folder = [], ctx.dir / "variants"
    folder.mkdir(exist_ok=True)
    made = []
    for kind in others:
        trial = site.model_copy(deep=True)
        target = trial.pages[0].sections[0]
        content = dict(target.content)
        content.setdefault("image", ids[0] if ids else "")
        content.setdefault("image2", ids[1 % len(ids)] if ids else "")
        content.setdefault("image3", ids[2 % len(ids)] if ids else "")
        content.setdefault("art", direction["art"])
        content.setdefault("intro", strategy["promise"])
        target.type, target.content = kind, content
        target.tone = "second" if kind == "hero-poster" else "base"
        out = folder / kind
        await static.build(trial, out, ctx.dir / "media", only_home=True)
        with gates.Server(out, static.security_headers(trial)) as server:
            async with browser.page(1280, 800, reduced_motion="reduce") as tab:
                await tab.goto(server.url + "/", wait_until="load")
                await browser.settle(tab)
                await tab.screenshot(type="jpeg", quality=80, path=str(folder / f"{kind}.jpg"))
        shots.append(folder / f"{kind}.jpg")
        made.append(target.model_dump())
    verdict = await think.pick_variant(ctx, direction, strategy, shots, others)
    ctx.scene("variants", names=others, best=verdict["best"], why=verdict.get("why", ""))
    choice = await ctx.ask("hero", stage=7, kind="shots", title="Which opening do you prefer?", body=verdict.get("why", ""), options=[{"value": n, "label": library.SECTIONS[k]["use"].split(":")[0].split(".")[0], "shot": f"variants/{k}.jpg"} for n, k in enumerate(others)],
                           recommended=verdict["best"], seconds=40, why="The Visual Reviewer's pick is marked. The others stay in the report.")
    index = int(choice) if str(choice).isdigit() and int(choice) < len(made) else 0
    site.pages[0].sections[0] = sir.Section.model_validate(made[index])
    save_site(ctx.dir, site)
    store.memo_set(ctx.job, "variant", {"chosen": others[index], "offered": others, "why": verdict.get("why", "")})
    await publish(ctx.job, ctx.dir, site, "Opening chosen")


# ---- 9. Optimise -----------------------------------------------------------------------------------------------------
async def s9_optimise(ctx: Context) -> None:
    site = load_site(ctx.dir)
    brief = store.memo_get(ctx.job, "brief")
    lines = [t for p in site.pages if p.id not in LEGAL_IDS for s in p.sections for t in sir.texts(s.content) if len(t) > 14]
    edits = await ctx.memo("proof", lambda: think.proofread(ctx, lines, site.locale))
    done = sum(1 for e in edits if ops.replace_line(site, e["find"], e["replace"]))
    if done:
        ctx.say(f"Content Editor corrected {done} lines", "good")
    for n in range(ctx.tier["critique"]):
        await review_round(ctx, site, n)
    ctx.agent("Code Optimiser Manager", "start", "Removing unused code and mapping the build")
    out = await publish(ctx.job, ctx.dir, site, "Optimised build")
    raw, lean = len((config.ROOT / "app/static/site.css").read_text()), (out / "site.css").stat().st_size
    store.memo_set(ctx.job, "codemap", code_map(out))
    ctx.agent("Code Optimiser Manager", "done", "Removing unused code and mapping the build", note=f"stylesheet {raw // 1024} KB to {lean // 1024} KB")
    save_site(ctx.dir, site)
    _ = brief


LEGAL_IDS = ops.LEGAL_IDS


async def review_round(ctx: Context, site: sir.Site, n: int) -> None:
    direction, strategy = site.direction, store.memo_get(ctx.job, "strategy")
    if store.memo_get(ctx.job, "atelier_done") or store.memo_get(ctx.job, f"critique:{n}") or not llm.available() or ctx.left() < 150:
        return
    out = await publish(ctx.job, ctx.dir, site, "Under review")
    folder = ctx.dir / "review"
    with gates.Server(out, static.security_headers(site)) as server:
        await gates.capture(server, folder, ["/"])
    shots = gates.tiles(folder / "home-desktop.jpg", folder, 3) + gates.tiles(folder / "home-mobile.jpg", folder, 2)[:1]
    before = site.model_copy(deep=True)
    verdict = await think.critique(ctx, ops.outline(site, "home")[0]["sections"], direction, strategy, shots)
    applied = [d for d in (ops.apply(site, {**f, "page": "home"}) for f in verdict.get("fixes", [])[:8] if f.get("op") in ("tone", "move", "remove", "text", "look", "scale", "weight")) if d]
    store.memo_set(ctx.job, f"critique:{n}", {"scores": verdict.get("scores", {}), "verdict": verdict.get("verdict", ""), "applied": applied})
    ctx.scene("critique", scores=verdict.get("scores", {}), verdict=verdict.get("verdict", ""), applied=applied)
    if applied:
        save_site(ctx.dir, site)
    _ = before


def code_map(out: Path) -> dict:
    """Files, sizes and what each page depends on."""
    files = {str(f.relative_to(out)): f.stat().st_size for f in out.rglob("*") if f.is_file()}
    uses = {}
    for page in out.rglob("index.html"):
        text = page.read_text()
        uses[str(page.relative_to(out))] = {"sections": re.findall(r'<section class="s s-([\w-]+)', text), "media": len(re.findall(r"<picture", text)), "bytes": len(text)}
    return {"files": len(files), "bytes": sum(files.values()), "largest": sorted(files.items(), key=lambda kv: -kv[1])[:8], "pages": uses}


# ---- 10. Verify and repair ---------------------------------------------------------------------------------------------
ATTEMPTS = 5


async def s10_verify(ctx: Context) -> None:
    site = load_site(ctx.dir)
    corpus = store.memo_get(ctx.job, "corpus") or []
    approved: set[str] = set(store.memo_get(ctx.job, "approved") or [])
    history, last_seen = [], None
    if not await ensure_room(ctx, 0.3, "Checking every page", checks=True):  # asked before any check starts, never after one has been skipped
        store.memo_set(ctx.job, "audit_declined", fingerprint(site))
    for quick in range(1, 5):  # wording is settled before the slow browser checks, which then run on final copy
        truth = await truth_gate(ctx, site)
        if not truth["failures"] or not await repair(ctx, site, truth["failures"], quick, approved):
            break
        approved = set(store.memo_get(ctx.job, "approved") or [])
        save_site(ctx.dir, site)
    for attempt in range(1, ATTEMPTS + 1):
        if attempt > 1 and ctx.left() < 75:
            ctx.say("The time limit is near, so checking stops here. What is still red is on the report.", "warn")
            break
        ctx.scene("gates", attempt=attempt, of=ATTEMPTS)
        mark = progress(ctx, site)
        out = await publish(ctx.job, ctx.dir, site, f"Verification {attempt}")
        truth = await truth_gate(ctx, site)
        outcome = await gates.run_all(ctx.dir, out, site, facts_text(ctx), approved, corpus, lambda g: ctx.scene("gate", gate=g), ctx.tier["lighthouse"], engines=True, extra=[truth, brand_gate(ctx, site), *await store_gate(ctx, site, out), await word_gate(ctx, site)])
        failures = [f for g in outcome["gates"] for f in g["failures"]]
        seen = sorted({f"{g['gate']}|{f.get('rule', '')}|{f.get('page', '')}" for g in outcome["gates"] if g["status"] == "fail" for f in g["failures"]})
        history.append({"attempt": attempt, "failed": [g["name"] for g in outcome["gates"] if g["status"] == "fail"], "failures": len(failures)})
        store.memo_set(ctx.job, "gates", outcome)
        if outcome["green"]:
            break
        if attempt == ATTEMPTS:
            break
        if attempt >= 3 and seen == last_seen:  # two rounds of repair left the same faults: another full round would only repeat them
            ctx.say("The same checks failed twice after repair, so checking stops here instead of repeating. They are on the report for you to decide.", "warn")
            break
        last_seen = seen
        ctx.scene("repair", attempt=attempt, count=len(failures))
        changed = await repair(ctx, site, failures, attempt, approved)
        approved = set(store.memo_get(ctx.job, "approved") or [])
        if not changed or progress(ctx, site) == mark:
            ctx.say("No safe automatic fix is left for the remaining failures, so they go on the report.", "warn")
            break
        save_site(ctx.dir, site)
    store.memo_set(ctx.job, "history", history)
    store.memo_set(ctx.job, "verified", fingerprint(site))
    save_site(ctx.dir, site)
    if not store.memo_get(ctx.job, "gates")["green"]:
        ctx.say("Some gates are still red. The release is held until they pass or you decide what to change.", "warn")


def progress(ctx: Context, site: sir.Site) -> str:
    """Everything a repair can move: the content, what the person confirmed, and the licence ledger."""
    ledger = ctx.dir / "licences.json"
    return json.dumps([fingerprint(site), store.memo_get(ctx.job, "approved"), store.memo_get(ctx.job, "truth"), ledger.read_text() if ledger.exists() else ""])


async def word_gate(ctx: Context, site: sir.Site) -> dict:
    """Did the work keep its word? Everything plainly asked for is looked for in what was made. A change to the site is judged again; a judged site is not."""
    if not mind.promises(ctx.job):
        return gates.result("word", "What you asked for", [], "Nothing firm was asked for that a website can show")
    await mind.settle(ctx)
    stamp = fingerprint(site) + str(sorted((b["id"], b["text"]) for b in mind.promises(ctx.job)))
    kept = store.memo_get(ctx.job, "word") or {}
    if kept.get("stamp") != stamp:
        shots = [p for p in (ctx.dir / "shots" / "home-desktop-top.jpg", ctx.dir / "shots" / "home-mobile.jpg") if p.exists()]
        found = await mind.keep_word(ctx, site, ops.outline(site), shots)
        kept = {"stamp": stamp, "found": {str(k): v for k, v in found.items()}}
        store.memo_set(ctx.job, "word", kept)
    bad, done, part, unjudged = [], 0, [], 0
    for b in mind.promises(ctx.job):
        v = kept["found"].get(str(b["id"]))
        if v is None:
            unjudged += 1
        elif v["verdict"] == "missed":
            bad.append(gates.fail("word-missed", "Creative Director", f'{b["text"][:120]} ({v["evidence"]})', do=v.get("do", ""), belief=b["id"]))
        elif v["verdict"] == "partly":
            part.append(gates.fail("word-partly", "Creative Director", f'{b["text"][:120]} ({v["evidence"]})', do=v.get("do", ""), belief=b["id"]))
        else:
            done += 1
    detail = f"{done} of {done + len(bad) + len(part)} kept" + (f", {len(part)} partly" if part else "") + (f", {unjudged} for you to judge" if unjudged else "")
    if bad and not site.exact:
        return gates.result("word", "What you asked for", bad + part, detail)
    return gates.result("word", "What you asked for", bad + part, detail, status="warn" if bad or part or unjudged else "pass")


async def mend_word(ctx: Context, site: sir.Site, failures: list[dict]) -> bool:
    """A missed wish goes to the editor with the smallest change that would keep it. Each is tried once."""
    tried = set(store.memo_get(ctx.job, "word_tried") or [])
    rows = [f for f in failures if f["rule"] in ("word-missed", "word-partly") and f.get("do") and f["belief"] not in tried][:6]
    if not rows or site.exact or ctx.left() < 90:
        return False
    store.memo_set(ctx.job, "word_tried", sorted(tried | {f["belief"] for f in rows}))
    wish = "The client asked for these and the site does not show them yet. Make the smallest changes that do, using only confirmed facts:\n" + "\n".join(f"- {f['msg']} Suggested: {f['do']}" for f in rows)
    try:
        plan = await think.edit(ctx, wish, ops.outline(site), site.direction, facts_of(ctx))
    except (llm.ModelError, llm.BudgetReached, ValueError, KeyError, TypeError):
        return False
    done = [d for d in (ops.apply(site, o) for o in plan.get("ops", [])[:20]) if d]
    if done:
        ctx.say(f"{len(rows)} of your wishes were not clear enough on the site, so it was changed: {'; '.join(str(d) for d in done)[:160]}", "good")
    return bool(done)


async def store_gate(ctx: Context, site: sir.Site, build: Path) -> list[dict]:
    """When the site is a Shopify store, the theme itself is checked before anyone uploads it."""
    if store.memo_get(ctx.job, "platform") != "shopify":
        return []
    from .gates import shopify as shop
    out = await gates.guarded("shopify", "Shopify store", lambda: shop.run(site, build, ctx.dir / "store-preview"))
    return [out]


def brand_gate(ctx: Context, site: sir.Site) -> dict:
    """The brand's own rules, enforced: its colours, its typefaces, its forbidden words."""
    law = brandkit.rules(ctx.job)
    if not law:
        return gates.result("brand", "Brand rules", [], "No guideline document was supplied")
    bad, text = [], sir.site_text(site)
    for word in [w for w in law.get("never_say", []) if 2 < len(w) < 40]:
        for u in ops.copy_units(site, LEGAL_IDS):
            if re.search(rf"(?i)\b{re.escape(word)}\b", u["line"]):
                bad.append(gates.fail("house-style", "Brand Guardian", f'the guidelines forbid "{word}"', line=u["line"], heading=u["heading"], kind=u["kind"]))
    locked = site.direction.get("locked") or []
    used = [v for k, v in site.direction["palette"].items() if k in ("accent", "second")]
    if locked and not all(any(color.contrast(v, h) < 1.35 for h in locked) for v in used):
        bad.append(gates.fail("palette", "Brand Guardian", "a main colour is not one of the brand's"))
    _ = text
    return gates.result("brand", "Brand rules", bad, f"{len(locked)} colours, {len(law.get('never_say', []))} forbidden words and {sum(len(v) for v in law.values() if isinstance(v, list))} rules in force")


async def truth_gate(ctx: Context, site: sir.Site) -> dict:
    """Each line is audited once; only new or rewritten lines are sent again."""
    known: dict = store.memo_get(ctx.job, "truth") or {}
    units = [{**u, "key": f"{u['heading']}|{u['line']}"} for u in ops.copy_units(site, LEGAL_IDS)]
    fresh = [u for u in units if u["key"] not in known]
    audited = True
    if fresh:
        verdict = await think.audit(ctx, fresh, facts_of(ctx), mind.words(ctx.job) or ctx.input["text"])
        audited = verdict["audited"]
        flagged = {f["line"]: f for f in verdict["flags"]}
        if audited:
            known.update({u["key"]: flagged.get(u["line"], "ok") for u in fresh})
            store.memo_set(ctx.job, "truth", known)
    rules = {"feature": "false-feature", "mismatch": "off-topic"}
    bad = [gates.fail(rules.get(known[u["key"]]["kind"], "unproven-claim"), "Content Editor", known[u["key"]]["why"], line=u["line"], heading=u["heading"], kind=u["kind"], key=u["key"])
           for u in units if isinstance(known.get(u["key"]), dict)]
    if not audited and not bad:
        return gates.result("truth", "Statements", [], "Not audited by a model on this run, so read every line yourself", status="warn")
    return gates.result("truth", "Statements", bad, f"{len(units)} lines checked against what you confirmed" if audited else "New lines could not be audited on this run")


async def repair(ctx: Context, site: sir.Site, failures: list[dict], attempt: int, approved: set[str]) -> bool:
    """Route each failure to its owner. Smallest change first; the whole gate suite reruns afterwards."""
    changed = False
    text = [f for f in failures if f.get("line") and f["rule"] in ("placeholder", "house-style", "punctuation", "unproven-claim", "false-feature", "off-topic", "dark-pattern")]
    confirmed: set[str] = set()
    claims = [f for f in text if f["rule"] == "unproven-claim"]
    if claims and attempt == 1:
        claims = list({f["line"]: f for f in claims}.values())[:24]
        options = [{"value": f["line"], "label": f["line"][:140], "note": f["msg"]} for f in claims]
        asked = hashlib.sha1("|".join(f["line"] for f in claims).encode()).hexdigest()[:10]  # one answer belongs to one list
        keep = await ctx.ask(f"claims:{asked}", stage=9, kind="multi", legal=False, title="Can you prove any of these lines?", body="Tick only what is true and provable. Everything else is rewritten without the claim.",
                             options=options, recommended=[], seconds=60, why="These lines say something about your business that you have not confirmed yet.")
        by_line = {f["line"]: f for f in claims}
        for f in [by_line[v] for v in keep or [] if v in by_line]:
            approved |= {c["text"].lower() for c in legal.claims(f["line"], facts_text(ctx))}
            known = store.memo_get(ctx.job, "truth") or {}
            known[f.get("key", f["line"])] = "ok"
            store.memo_set(ctx.job, "truth", known)
            confirmed.add(f["line"])
            store.audit(ctx.job, "person", "confirmed claim", f["line"])
        store.memo_set(ctx.job, "approved", sorted(approved))
        changed = changed or bool(keep)
    todo, around = {}, {}
    for f in text:
        if f["line"] in confirmed:
            continue
        if f["rule"] == "unproven-claim" and legal.claims(f["line"], facts_text(ctx)) and all(c["text"].lower() in approved for c in legal.claims(f["line"], facts_text(ctx))):
            continue
        todo.setdefault(f["line"], []).append(f["msg"])
        around[f["line"]] = {"heading": f.get("heading", ""), "kind": f.get("kind", "text")}
    simple = [line for line, why in todo.items() if all("em dash" in w for w in why)]
    for line in simple:
        fixed = re.sub(r"\s*—\s*", ", ", line).replace("!", ".")
        changed = bool(ops.replace_line(site, line, fixed)) or changed
        todo.pop(line)
    if attempt >= 3:  # two honest rewrites did not settle it, so the line goes
        for line in [k for k in todo if any(f["line"] == k and f["rule"] in ("off-topic", "unproven-claim", "false-feature") for f in text)]:
            done = ops.drop_line(site, line)
            if done:
                ctx.say("A line nobody could confirm was removed", "good")
                todo.pop(line)
                changed = True
    if todo:
        items = [{"find": line, "problem": "; ".join(why), **around[line]} for line, why in todo.items()][:60]
        edits = await think.rewrite(ctx, items, facts_of(ctx), mind.words(ctx.job) or ctx.input["text"]) if attempt <= 4 else drafts.rewrite(items)
        for e in edits:
            fixed = re.sub(r"\s*—\s*", ", ", e["replace"]).replace("!", ".")
            hit = bool(ops.replace_line(site, e["find"], fixed))
            if hit and e.get("heading"):
                ops.retitle(site, fixed, e["heading"])
            changed = hit or changed
    changed = await mend_word(ctx, site, failures) or changed
    if any(f["rule"] == "unproven-stat" for f in failures):
        changed = bool(ops.prove_stats(site, facts_text(ctx))) or changed
    ops.tidy(site)
    for f in failures:
        rule, sid = f["rule"], f.get("section", "")
        page, n, section = ops.find(site, sid) if sid else (None, -1, None)
        if rule in ("overflow", "clipped", "overlap") and section is not None:
            changed = fix_layout(ctx, site, page, n, section, attempt) or changed
        elif rule == "cta-fold" and site.pages[0].sections and site.pages[0].sections[0].type == "bespoke":
            # A composed opening: first bring its button up under the headline; if that was already tried, the plain opening returns.
            opening = site.pages[0].sections[0]
            changed = (lift_cta(opening) if attempt == 1 else drop_bespoke(ctx, site, opening.id)) or changed
        elif rule in ("overflow", "clipped", "overlap", "cta-fold") and not section:
            if site.direction["scale"] in ("dramatic", "confident") and not getattr(site, "_scaled", False):
                site.direction["scale"] = {"dramatic": "confident", "confident": "measured"}[site.direction["scale"]]
                object.__setattr__(site, "_scaled", True)
                ctx.say("Type scale stepped down to fit every screen", "good")
                changed = True
                ctx.assume("The type scale was stepped down one size so headlines fit every screen.")
            elif rule == "cta-fold":
                changed = shorten_hero(site) or changed
        elif rule in ("title-length", "duplicate-title", "meta-length", "duplicate-meta"):
            changed = fix_meta(site, f) or changed
        elif rule in ("color-contrast", "picture-contrast"):
            changed = fix_contrast(ctx, site, f) or changed
        elif rule in ("heading-order", "empty-heading") or (section is not None and section.type == "bespoke"):
            changed = drop_bespoke(ctx, site, sid) or changed
        elif rule == "cta-name":
            changed = rename_cta(site, f) or changed
        elif rule == "too-close":
            changed = differ(ctx, site) or changed
        elif rule in ("score", "lcp", "weight"):
            changed = lighten(ctx, site, f) or changed
        elif rule == "alt-missing":
            for a in site.assets.values():
                if not a.alt.strip():
                    a.alt, changed = a.brief[:110] or f"Picture for {site.brand}", True
        elif rule == "no-licence":
            for a in site.assets.values():
                images.record(ctx.dir, a)
            changed = True
    for f in failures:
        store.x("INSERT INTO fixes(rule,owner,fix,tries) VALUES(?,?,?,1) ON CONFLICT(rule,fix) DO UPDATE SET tries=tries+1", f["rule"], f["owner"], "auto")
    return changed


def fix_layout(ctx: Context, site, page, n, section, attempt) -> bool:
    if section.type == "bespoke":
        return drop_bespoke(ctx, site, section.id)
    title = section.content.get("title", "")
    longest = max((len(w) for w in re.findall(r"[^\s*|-]+", title)), default=0)
    if section.type.startswith("hero") and site.direction["scale"] == "dramatic":
        site.direction["scale"] = "confident"
        ctx.say("Headline scale reduced so it fits every screen", "good")
        return True
    if section.type.startswith("hero") and (len(title) > 48 or longest > 12) and attempt <= 2:
        return shorten_hero(site, page)
    if section.type == "hero-poster":
        section.type = "hero-split" if section.content.get("image") else "hero-stage"
        section.content.setdefault("image", next(iter(site.assets), ""))
        section.tone = "base"
        return bool(section.content["image"])
    if attempt >= 3 and site.direction.get("scale") != "measured":  # make the type quieter before ever losing a section of the story
        site.direction["scale"] = "measured"
        ctx.say("Type scale set to measured so every section fits every screen", "good")
        return True
    return False


def lift_cta(section) -> bool:
    """Move a composed opening's main button (with its row of buttons) to sit right under the headline and its first line."""
    from bs4 import BeautifulSoup
    soup = BeautifulSoup(section.content.get("html", ""), "lxml")
    root, act = soup.select_one("section"), soup.select_one("a.btn.primary")
    head = root.find("h1") if root else None
    if not (root and act and head):
        return False
    row = act.parent if act.parent is not root and act.parent.name in ("p", "div") and len(act.parent.find_all(True)) <= 4 else act
    anchor = head.find_next_sibling("p") or head
    if anchor is row or row in anchor.parents or anchor.find_next_sibling() is row:
        return False
    anchor.insert_after(row.extract())
    section.content["html"] = str(root)
    return True


def shorten_hero(site, page=None) -> bool:
    hero = (page or site.pages[0]).sections[0]
    title = hero.content.get("title", "")
    intro = hero.content.get("intro", "")
    if len(intro) > 120:
        hero.content["intro"] = re.split(r"(?<=[.])\s", intro)[0][:120]
        return hero.content["intro"] != intro
    if "." in title[:-1]:
        hero.content["title"] = title.split(".")[0] + "."
        return True
    return False


def fix_meta(site, f) -> bool:
    page = next((p for p in site.pages if p.path == f.get("page")), None)
    if f["rule"].startswith("duplicate"):
        unique_meta(site)
        return True
    if page is None:
        return False
    if f["rule"] == "title-length":
        page.title = page.title[:62].rsplit(" ", 1)[0] if len(page.title) > 65 else f"{page.title} | {site.brand}"[:64]
    else:
        page.description = meta_description(page.description, {"brand": site.brand, "offer": [page.label]})
    return True


def fix_contrast(ctx, site, f) -> bool:
    """The approved palette is never touched. The smallest change is to move the one section to a calmer tone."""
    page, n, section = ops.find(site, f.get("section", ""))
    if section is None:
        return False
    if section.type == "bespoke":
        return drop_bespoke(ctx, site, section.id)
    if f["rule"] == "picture-contrast" and section.type == "hero-cinema":
        section.type, section.tone = "hero-editorial", "base"
        section.content.setdefault("intro", section.content.get("title", ""))
        ctx.assume("The opening's text was not readable over its photograph, so the picture now sits beside the words.")
        return True
    if section.tone == "base":
        return False
    ctx.assume(f"One {section.type} section moved to the plain tone so its text reads clearly.")
    section.tone = "base"
    return True


def drop_bespoke(ctx, site, sid: str = "") -> bool:
    """Take out the composed section that failed. The plain version it grew from returns in its place."""
    spare = store.memo_get(ctx.job, "atelier_spare") or {}
    for p in site.pages:
        for s in [s for s in p.sections if s.type == "bespoke" and (not sid or s.id == sid)]:
            at = p.sections.index(s)
            p.sections.remove(s)
            if spare.get(s.id):
                p.sections.insert(at, sir.Section.model_validate(spare[s.id]))
            ops.strip_bespoke(site, s.id)
            ctx.say("A signature section failed a gate and was removed. It stays in the report.", "warn")
            return True
    return False


def rename_cta(site, f) -> bool:
    page = next((p for p in site.pages if p.path == f["page"]), None)
    done = False

    def walk(v, title):
        nonlocal done
        if isinstance(v, dict):
            if set(v) == {"label", "href"} and v["label"].lower() in ("learn more", "click here", "submit", "read more here"):
                v["label"], done = f"About {title}"[:38] if title else "Talk to us", True
            for x in v.values():
                walk(x, v.get("title", title))
        elif isinstance(v, list):
            for x in v:
                walk(x, title)

    for s in page.sections if page else []:
        walk(s.content, s.content.get("title", ""))
    return done


def differ(ctx, site) -> bool:
    hero = site.pages[0].sections[0]
    order = [h for h in ("hero-split", "hero-editorial", "hero-stage", "hero-poster") if h != hero.type]
    hero.type = order[0]
    hero.content.setdefault("image", next(iter(site.assets), ""))
    hero.content.setdefault("art", site.direction["art"])
    ctx.say("The opening was too close to a reference, so its layout was changed", "good")
    return True


def lighten(ctx, site, f) -> bool:
    """Speed repairs act on what is heavy: the opening picture first, then signature sections. The look stays as approved."""
    page = next((p for p in site.pages if p.path == f.get("page")), None)
    if page is None:
        return drop_bespoke(ctx, site)
    asset = site.assets.get(str(page.sections[0].content.get("image", "")))
    quality = asset.media.get("avif", 58) if asset and asset.media.get("sizes") else 0
    heavy = quality and max((ctx.dir / "media" / f"{s['file']}.avif").stat().st_size for s in asset.media["sizes"] if s["w"] <= 800) > 70_000
    if heavy and quality > 34:
        asset.media["avif"] = quality - 12
        media.recompress(ctx.dir / "media", asset.media)
        ctx.say(f"Opening picture on {page.label} compressed further", "good")
        return True
    return drop_bespoke(ctx, site)


# ---- 11. Release ----------------------------------------------------------------------------------------------------------------
async def s11_release(ctx: Context) -> None:
    while True:
        site = load_site(ctx.dir)
        skipped = [g for g in (store.memo_get(ctx.job, "gates") or {}).get("gates", []) if g["gate"] == "truth" and "Not audited" in g.get("detail", "")]
        if skipped and llm.available() and fingerprint(site) not in (store.memo_get(ctx.job, "audit_declined"), store.memo_get(ctx.job, "audit_retried")):
            store.memo_set(ctx.job, "audit_retried", fingerprint(site))  # once per version of the site, so a model outage cannot loop
            ctx.say("The statements on the site were never audited, so the checks run again before you are asked to approve it.", "warn")
            store.memo_set(ctx.job, "verified", "")
        if fingerprint(site) != store.memo_get(ctx.job, "verified"):
            ctx.say("The site changed after it was checked, so every check runs again.")
            store.x("DELETE FROM questions WHERE job=? AND key='signoff'", ctx.job)  # an earlier signature covered something else
            await s10_verify(ctx)
            site = load_site(ctx.dir)
        ctx.agent("Release Manager", "start", "Preparing the release report")
        outcome = store.memo_get(ctx.job, "gates")
        report.write(ctx.job, ctx.dir, site)
        ctx.agent("Release Manager", "done", "Preparing the release report")
        ctx.scene("report", green=outcome["green"], gates=[{k: g[k] for k in ("name", "status", "detail", "score")} for g in outcome["gates"]])
        if not store.memo_get(ctx.job, "accepted") == fingerprint(site):
            exact = bool(site.exact)
            say = await ctx.ask("final", stage=10, kind="final", legal=True, title="Your website is ready. Is it final and good?", body="Look through every page on the right, at every size." + (" Use Compare to lay it over your Figma." if exact else ""), exact=exact, green=outcome["green"],
                                options=[{"value": "yes", "label": "Yes, it is final and good"}, {"value": "change", "label": "Not yet, something must change" if not exact else "Not yet, I changed the design in Figma: read it again"}, {"value": "draft", "label": "Stop here and keep it as a draft"}], recommended=None, why="Nothing is packaged for your developer and host until you say so.")
            choice, wish = (say or {}).get("choice", "draft"), str((say or {}).get("note", "")).strip()[:1200]
            store.x("DELETE FROM questions WHERE job=? AND key='final'", ctx.job)
            if choice == "change":
                store.audit(ctx.job, "person", "asked for changes", wish)
                if exact:
                    raise Reread()
                await apply_wish(ctx, wish)
                continue
            if choice == "draft":
                store.set_state(ctx.job, final="draft")
                store.audit(ctx.job, "person", "kept as draft")
                ctx.scene("kept", build=store.job(ctx.job)["state"]["build"])
                return
            if fingerprint(load_site(ctx.dir)) != store.memo_get(ctx.job, "verified"):
                continue
            store.memo_set(ctx.job, "accepted", fingerprint(site))
            store.audit(ctx.job, "person", "said it is final and good")
        checklist = report.signoff_items(ctx.job, site)
        signed = await ctx.ask("signoff", stage=10, kind="signoff", legal=True, title="Final sign-off" if outcome["green"] else "Held: some checks are red",
                               body="Machines verified the rest. These need a person." if outcome["green"] else "You can ask for changes, or download the draft as it is. It is marked not released until every gate is green.",
                               options=[{"value": str(n), "label": t} for n, t in enumerate(checklist)], green=outcome["green"], recommended=None, why="No system can prove these for you.")
        if fingerprint(load_site(ctx.dir)) == store.memo_get(ctx.job, "verified"):
            break
        # Edited while the sheet was open: the signature would cover something nobody checked.
        store.x("DELETE FROM questions WHERE job=? AND key='signoff'", ctx.job)
    name = str((signed or {}).get("name", ""))[:80]
    complete = bool(outcome["green"] and name.strip() and {str(c) for c in (signed or {}).get("checked", [])} >= {str(n) for n in range(len(checklist))})
    store.memo_set(ctx.job, "signed", {"by": name, "at": time.time(), "complete": complete, "checked": (signed or {}).get("checked", []), "items": checklist, "print": store.memo_get(ctx.job, "verified")})
    store.audit(ctx.job, name or "person", "signed off" if complete else "kept as draft")
    store.set_state(ctx.job, final="released" if complete else "draft")
    site = load_site(ctx.dir)
    out = ctx.dir / "builds" / str(store.job(ctx.job)["state"]["build"])
    report.write(ctx.job, ctx.dir, site)
    ctx.agent("Release Manager", "start", "Packing the final folder")
    pack = await package(ctx.job, ctx.dir, site, out, complete)
    ctx.agent("Release Manager", "done", "Packing the final folder", note=f"{pack.name}, {pack.stat().st_size / 1e6:.1f} MB")
    ctx.scene("released" if complete else "kept", build=store.job(ctx.job)["state"]["build"])


# A request about the page as a whole, not one part of it. A designer answers these by recomposing, never by a small edit or a refusal.
WHOLE = re.compile(r"(?i)\b(w?holistic|as a whole|whole (page|site|thing)|rebuild|re-?do|redesign|start again|from scratch|fragment\w*|disjoint\w*|"
                   r"(not|n.t) (well )?aligned|misaligned|hold together|cohesive|coherent|like a human|more human|human way|looks? (like )?(ai|a machine|machine.made|generated)|build.?up)\b")


def plain_home(ctx: Context) -> list[dict]:
    """The home page as written, before it was composed by hand: the whole story, every section in place."""
    saved = store.memo_get(ctx.job, "home_plain")
    if saved:
        return saved
    folder = ctx.dir / "versions"
    for path in sorted(folder.glob("sir-*.json"), key=lambda f: -int(re.sub(r"\D", "", f.stem) or 0)) if folder.exists() else []:
        sections = json.loads(path.read_text())["pages"][0]["sections"]
        if sections and not any(x["type"] == "bespoke" for x in sections):
            return sections
    return []


async def rework_home(ctx: Context, wish: str) -> bool:
    """Recompose the home page from its full story, with the client's words as the brief. Earlier composed sections are let go."""
    plain = plain_home(ctx)
    if not plain or not llm.available():
        return False
    from . import atelier
    site = load_site(ctx.dir)
    home = site.pages[0]
    for s in home.sections:
        if s.type == "bespoke":
            ops.strip_bespoke(site, s.id)
    home.sections = [sir.Section.model_validate(x) for x in plain if all(str(v) in site.assets for k, v in x["content"].items() if k in ("image", "image2", "image3") and v)] or [sir.Section.model_validate(x) for x in plain]
    notes = [n for n in (store.memo_get(ctx.job, "atelier_notes") or []) if n != wish][-2:] + [wish]
    store.memo_set(ctx.job, "atelier_notes", notes)
    store.memo_set(ctx.job, "atelier_note", " / ".join(notes))
    store.memo_drop(ctx.job, "atelier_plan", "atelier_made", "atelier_placed", "atelier_done", "atelier_spare", "jury", "word", "word_tried")
    store.set_state(ctx.job, worked=0)
    ctx.worked = 0  # a rework gets the full working time again
    ctx.say("Recomposing the home page as one piece: the whole story back in place, one shared grid, and your words as the brief", "good")
    save_site(ctx.dir, site)
    try:
        await atelier.run(ctx, site, home, max(1, ctx.tier.get("atelier") or 1))
    except (BrowserError, KeyError, TypeError, ValueError, OSError) as err:  # the plain, complete page stands
        ctx.assume(f"Recomposing stopped early ({type(err).__name__}), so the complete plain page was kept.")
        site = load_site(ctx.dir)
    save_site(ctx.dir, site)
    await publish(ctx.job, ctx.dir, site, "Home recomposed: " + wish[:40])
    return True


async def ensure_room(ctx: Context, need: float, what: str, checks: bool = False) -> bool:
    """Before paid work, make sure it can be finished and checked. If not, the person decides: raise the limit, or leave it undone.
    Work is never started only to be cut short or done in a weaker way without saying so."""
    room = (llm.cap(ctx.job) - store.spent(ctx.job)) if checks else llm.room(ctx.job)
    if not llm.available() or room >= need:
        return True
    cap, left = llm.cap(ctx.job), max(0.0, room)
    add = max(0.5, -(-(need - left) // 0.5) * 0.5)  # in 50-cent steps
    n = len(store.memo_get(ctx.job, "raises") or [])
    choice = await ctx.ask(f"budget:{n}", stage=ctx.stage, kind="choice", legal=True, title=f"{what} needs about ${need:.2f}, and ${left:.2f} is left" + ("" if checks else " before the checks' share"),
                           body=(f"The spending limit for this project is ${cap:.2f} and ${store.spent(ctx.job):.2f} has been spent. Without more, the statements on the site cannot be checked, and you would have to read every line yourself." if checks else
                                 f"The spending limit for this project is ${cap:.2f}, of which ${llm.kept_back(ctx.job):.2f} is always kept for checking the work.") + " Nothing is spent until you choose.",
                           options=[{"value": "raise", "label": f"Raise the limit to ${cap + add:.2f}"}, {"value": "keep", "label": f"Keep ${cap:.2f} and leave this undone"}],
                           recommended=None, why="Money is only spent with your say-so.")
    store.memo_set(ctx.job, "raises", (store.memo_get(ctx.job, "raises") or []) + [{"what": what, "add": add if choice == "raise" else 0}])
    if choice != "raise":
        ctx.say(f"{what} was left undone, so the limit of ${cap:.2f} holds", "warn")
        return False
    store.set_state(ctx.job, budget=round(cap + add, 2))
    store.audit(ctx.job, "person", "raised the spending limit", {"from": cap, "to": round(cap + add, 2), "for": what})
    ctx.say(f"Spending limit raised to ${cap + add:.2f} for: {what}", "good")
    return True


async def apply_wish(ctx: Context, wish: str) -> None:
    """A change asked for at the final step, made by the same editor the Website tab uses."""
    if not wish:
        return
    site = load_site(ctx.dir)
    mind.hear(ctx.job, "change", wish, key=f"final{store.job(ctx.job)['state'].get('build', 0)}", context={"question": "Looking at the finished site, they asked for a change", "kind": "text"})
    await mind.settle(ctx)
    whole = bool(WHOLE.search(wish))
    if not await ensure_room(ctx, round(ctx.tier["budget"] * 0.35, 2) if whole else 0.15, "Recomposing the home page" if whole else "Making your change"):
        return
    if whole and await rework_home(ctx, wish):
        return
    plan = await think.edit(ctx, wish, ops.outline(site), site.direction, facts_of(ctx))
    done = [d for d in (ops.apply(site, o) for o in plan.get("ops", [])[:20]) if d]
    if not done and re.search(r"(?i)too broad|rebuild|whole (home )?page|from the (start|foundations)", plan.get("reply", "")) and await rework_home(ctx, wish):
        return  # the editor judged it a whole-page change, so the page is recomposed rather than refused
    ctx.say(plan.get("reply") or ("Changed." if done else "That change could not be made."), "good" if done else "warn")
    if done:
        wanted = {a.id for a in site.assets.values() if not a.media and a.origin == "pending"}
        if wanted:
            await images.fill(site, ctx.job, ctx.dir, store.memo_get(ctx.job, "imagery") or "vector", ctx.tier["images"], [], lambda a: None, 6, wanted, seconds=60)
        ops.tidy(site)
        save_site(ctx.dir, site)
        await publish(ctx.job, ctx.dir, site, wish[:60])
        store.set_state(ctx.job, worked=0)
        ctx.worked = 0


HOSTING = """# Putting this website live

Upload or deploy only the `site` folder. Keep `handover` private.

| Host | What to do |
|---|---|
| Any web host (cPanel, Hostinger, GoDaddy) | Upload the contents of `site` into `public_html`. The `.htaccess` file sets security and caching. |
| Netlify or Cloudflare Pages | Drag the `site` folder into the dashboard. `_headers` is read automatically. |
| Vercel | Run `vercel deploy site`. `vercel.json` is included. |
| nginx | Copy `site` to `/var/www/site` and use `hosting/nginx.conf`. |
| WordPress | Appearance > Themes > Add New > Upload `theme-upload.zip`. |
| Shopify | Online Store > Themes > Add theme > Upload `theme-upload.zip`, then follow `site/README.md`. |

Before going live: set the real domain, connect the form delivery address, and settle the open points in `handover/report.html`.
"""


async def package(job: str, folder: Path, site: sir.Site, build: Path, approved: bool) -> Path:
    """One folder a developer and a host can work from, with nothing missing and nothing private exposed."""
    import hashlib as _h
    key = store.memo_get(job, "platform") or "static"
    await deliver(job, folder, site, build, key)
    root = folder / "export" / "final"
    shutil.rmtree(root, ignore_errors=True)
    shutil.copytree(folder / "export" / key, root)
    for d in ("node_modules", ".next", "dist"):
        shutil.rmtree(root / "site" / d, ignore_errors=True)
    if key != "static":  # the finished pages as plain files too, so the host can always fall back to them
        shutil.copytree(build, root / "static-fallback")
    host = root / "hosting"
    host.mkdir()
    heads = static.security_headers(site)
    (host / "nginx.conf").write_text("server {\n  listen 80;\n  server_name example.org;\n  root /var/www/site;\n  index index.html;\n  error_page 404 /404.html;\n  gzip on;\n  gzip_types text/css application/javascript image/svg+xml application/json;\n" + "".join(f'  add_header {k} "{v}" always;\n' for k, v in heads.items()) + "  location ~* \\.(avif|webp|woff2|png|jpg|svg)$ { expires 365d; }\n  location / { try_files $uri $uri/ $uri/index.html =404; }\n}\n")
    ht = "Options -Indexes\nErrorDocument 404 /404.html\n<IfModule mod_headers.c>\n" + "".join(f'  Header always set {k} "{v}"\n' for k, v in heads.items()) + "</IfModule>\n<IfModule mod_deflate.c>\n  AddOutputFilterByType DEFLATE text/html text/css application/javascript image/svg+xml\n</IfModule>\n<IfModule mod_expires.c>\n  ExpiresActive On\n  ExpiresByType image/avif \"access plus 1 year\"\n  ExpiresByType image/webp \"access plus 1 year\"\n  ExpiresByType font/woff2 \"access plus 1 year\"\n</IfModule>\n"
    for d in (root / "site", root / "static-fallback"):
        if (d / "index.html").exists():
            (d / ".htaccess").write_text(ht)
    if (root / "site/vercel.json").exists():
        shutil.copy(root / "site/vercel.json", host / "vercel.json")
    (root / "HOSTING.md").write_text(HOSTING)
    from . import builddoc  # the build document: platform, brand, colours, type, content, technical, CMS and search readiness
    doc = builddoc.write(job, folder, site, build)
    shutil.copy(doc, root / "BUILD-DOCUMENT.html")
    await builddoc.pdf(root / "BUILD-DOCUMENT.html", root / "BUILD-DOCUMENT.pdf")
    run = {"nextjs": "cd site\nnpm install\nnpm run build\nnpm start", "astro": "cd site\nnpm install\nnpm run build   # output in dist/", "wordpress": "Upload theme-upload.zip, then press Publish the site", "static": "Any static file server, for example: npx serve site", "shopify": "Upload theme-upload.zip under Online Store > Themes, then follow site/README.md"}[key]
    kind = "Built exactly from the supplied design." if site.exact else "Built by Website Factory."
    (root / "DEVELOPER.md").write_text(f"# {site.brand}\n\n{kind} Platform: {key}. {'Approved and signed off.' if approved else 'DRAFT: not signed off yet.'}\n\n```\n{run}\n```\n\n- `site/` the project to work on or deploy\n" + ("- `static-fallback/` the same pages as plain files\n" if key != "static" else "") + "- `BUILD-DOCUMENT.html` / `.pdf` the whole build explained: platform, brand, colours, type, content, CMS and search readiness\n- `handover/` release report, licences, design tokens, brand library, site data (sir.json)\n- `hosting/` server settings\n- `SHA256SUMS.txt` checks that nothing changed in transit\n\nPages: " + ", ".join(p.path for p in site.pages) + "\n")
    library = root / "handover" / "brand-library"
    library.mkdir(parents=True, exist_ok=True)
    (library / "library.json").write_text(json.dumps([{k: r[k] for k in ("kind", "name", "value", "file", "uses")} for r in __import__("app.brandkit", fromlist=["x"]).find(job, limit=3000)], indent=1, ensure_ascii=False))
    for name in ("library",):
        if (folder / name).exists():
            shutil.copytree(folder / name, library / "files", dirs_exist_ok=True)
    if (folder / "match").exists():
        shutil.copytree(folder / "match", root / "handover" / "design-match", dirs_exist_ok=True)
    files = sorted(p for p in root.rglob("*") if p.is_file())
    (root / "SHA256SUMS.txt").write_text("".join(f"{_h.sha256(p.read_bytes()).hexdigest()}  {p.relative_to(root)}\n" for p in files))
    slug = think.slugify(site.brand)
    target = folder / "export" / f"{slug}-{'final' if approved else 'draft'}-{key}"
    for old in (folder / "export").glob(f"{slug}-*-{key}.zip"):
        if "final" in old.name or "draft" in old.name:
            old.unlink()
    made = await asyncio.to_thread(shutil.make_archive, str(target), "zip", root)
    store.set_state(job, package={"file": Path(made).name, "approved": approved, "mb": round(Path(made).stat().st_size / 1e6, 1), "files": len(files), "platform": key})
    return Path(made)


def pipeline(job: str) -> list:
    """The stages this project runs through."""
    if store.job(job)["input"].get("mode") == "design":
        from . import design
        return design.PIPELINE
    return PIPELINE


def is_released(job: str, site: sir.Site) -> bool:
    signed = store.memo_get(job, "signed") or {}
    return bool(signed.get("complete")) and signed.get("print") == fingerprint(site)


async def deliver(job: str, folder: Path, site: sir.Site, build: Path, key: str) -> Path:
    """Export the chosen platform into a zip with the architecture pack, tokens, licences and report beside it."""
    adapter = ADAPTERS[key]
    pack = folder / "export" / key
    shutil.rmtree(pack, ignore_errors=True)
    target, docs = pack / "site", pack / "handover"  # working papers stay beside the site, so an upload never makes them public
    target.mkdir(parents=True)
    docs.mkdir()
    await adapter.export(site, build, target)
    for name in ("architecture", "style"):
        if (folder / name).exists():
            shutil.copytree(folder / name, docs / name, dirs_exist_ok=True)
    for name in ("licences.json", "direction-brief.json", "sir.json", "report.html"):
        if (folder / name).exists():
            shutil.copy(folder / name, docs / name)
    slug = think.slugify(site.brand)
    if key in ("wordpress", "shopify"):
        shutil.make_archive(str(pack / "theme-upload"), "zip", target)
    if key == "shopify":
        shopify_setup(job, folder, site, pack)
    (pack / "START-HERE.txt").write_text(f"{site.brand}\n\nsite/      upload or deploy only this folder\nhandover/  release report, licences, design tokens and working papers: keep these private\n"
                                         + ("theme-upload.zip  upload this in WordPress under Appearance > Themes\n" if key == "wordpress" else "theme-upload.zip  upload this in Shopify under Online Store > Themes\nstore-setup/  pages, menus and products for the store. Start with site/README.md\n" if key == "shopify" else ""))
    archive = shutil.make_archive(str(folder / "export" / f"{slug}-{key}"), "zip", pack)
    _ = job
    return Path(archive)


def shopify_setup(job: str, folder: Path, site: sir.Site, pack: Path) -> None:
    """What a theme cannot carry: the list of pages, menus, product fields and products."""
    from . import catalogue
    from .adapters import shopify
    setup = pack / "store-setup"
    setup.mkdir(exist_ok=True)
    shutil.copy(shopify.THEME / "setup.mjs", setup / "setup.mjs")
    (setup / "plan.json").write_text(json.dumps(shopify.plan(site), indent=2, ensure_ascii=False))
    goods = store.memo_get(job, "catalogue") or []
    if goods:
        (setup / "products.csv").write_text(catalogue.shopify_csv(goods))
        law = [p for p in goods if p.get("law")]
        if law:
            (setup / "product-details.csv").write_text(catalogue.law_csv(law))
    if (folder / "store-preview").exists():
        shutil.copytree(folder / "store-preview", pack / "handover" / "store-preview", dirs_exist_ok=True)


PIPELINE = [s1_discover, s2_research, s3_strategy, s4_architecture, s5_style, s6_intake, s7_normalise, s8_generate, s9_optimise, s10_verify, s11_release]
