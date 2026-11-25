"""The creative studio: how an agency arrives at a design that stands out, before anything is drawn.

1. Market: who this brand competes with and who sets the bar in its category worldwide, found on the live web.
2. Study: their actual home pages, captured and looked at side by side, to learn what the whole category does
   (its conventions and clichés), where everyone falls short, and what this brand alone could own.
3. Concepts: three creative concepts from a creative director who has seen all of it: one big idea each, the
   principles that follow from it, art direction, type and colour reasoning, a layout system, a signature device,
   and how it beats the named competitors. Each still carries the tokens the build needs, so nothing downstream changes.

Every later designer (section makers, the jury, the copywriters) reads the chosen concept and the study, so the
whole site is designed from one idea, not assembled from habits."""
from __future__ import annotations

import json

from . import config, fonts, library, llm, netsafe, research, store, tokens, vector
from .agents import drafts, think


async def find(ctx, brief: dict) -> dict:
    """Real competitors and the category's best sites in the world, from the live web."""
    def shaped(v: dict) -> dict:
        ok = lambda rows: [{"name": str(r.get("name", ""))[:60], "url": netsafe.normalise(str(r["url"])), "why": str(r.get("why", ""))[:160]}
                           for r in rows or [] if isinstance(r, dict) and r.get("url") and "." in str(r["url"])]
        out = {"competitors": ok(v.get("competitors"))[:6], "leaders": ok(v.get("leaders"))[:5]}
        if not out["competitors"] and not out["leaders"]:
            raise ValueError("no sites found")
        return out

    async def call():
        system = ("You are a market analyst preparing a design agency for a pitch. Use web search. Find this brand's real direct competitors (same category, same market) "
                  "and the global best-in-class brands in this category whose websites set the standard. Only real, live websites; never invent a domain.")
        prompt = (f"BRAND {json.dumps({k: brief.get(k) for k in ('brand', 'category', 'summary', 'offer', 'audience', 'region', 'competitors')}, ensure_ascii=False)[:3000]}\n"
                  'Return {"competitors": [{"name": "", "url": "https://...", "why": "why a buyer compares them"}], "leaders": [{"name": "", "url": "https://...", "why": "what their site does better than anyone"}]} '
                  "with 4 to 6 competitors and 3 to 5 leaders.")
        try:
            v = await llm.search_json(ctx.job, "Market Analyst", "maker", system, prompt, uses=6, max_tokens=4000)
        except llm.ModelError:
            v = await llm.ask_json(ctx.job, "Market Analyst", "maker", system.replace("Use web search. ", ""), prompt, max_tokens=3000, effort="low")
        return shaped(v)

    def fallback():
        return {"competitors": [{"name": "", "url": u, "why": "named in the brief"} for u in research._safe(brief.get("competitors", []))][:6], "leaders": []}
    return await think.run(ctx, "Market Analyst", "Finding competitors and the best sites in the category", call, fallback)


async def capture(ctx, found: dict) -> list[dict]:
    """Their real home pages, read and photographed (robots rules respected)."""
    targets = [("competitor", c["url"]) for c in found["competitors"]] + [("leader", c["url"]) for c in found["leaders"]]
    targets = [(g, u) for g, u in targets if not netsafe.terms_denied(u)][:10]
    if not targets:
        return []
    rows = await research.gather(targets, lambda r: ctx.scene("ref", host=r["host"], group="Competitors and category leaders" if r.get("group") == "competitor" else "Best in the category",
                                                                score=r.get("score"), skipped=r.get("skipped", ""), shot=bool(r.get("shot")), colors=r.get("colors", [])[:5],
                                                                families=r.get("families", [])[:2], modern=r.get("modern", [])[:4]), len(targets))
    return rows


async def study(ctx, brief: dict, found: dict, rows: list[dict]) -> dict:
    """Look at the whole category side by side: what everyone does, where they fall short, what this brand can own."""
    shots = [r for r in rows if r.get("shot")][:8]

    def check(v):
        think.assert_keys(v, "conventions", "whitespace", "own", "bar")
        return v

    async def call():
        notes = [{"host": r["host"], "group": r.get("group"), "colours": r.get("colors", [])[:5], "type": r.get("families", [])[:3], "techniques": r.get("modern", [])[:6],
                  "words": (r.get("title") or "")[:120]} for r in rows if not r.get("skipped")][:10]
        return await llm.ask_json(
            ctx.job, "Category Analyst", "reviewer" if ctx.tier.get("director") else "maker",
            "You are the head of design at a world-class agency, studying a category before a pitch. Be specific and unsentimental. Name what you actually see on these sites.",
            f"BRAND {json.dumps({k: brief.get(k) for k in ('brand', 'category', 'summary', 'offer', 'audience', 'voice')}, ensure_ascii=False)[:2500]}\n"
            f"SITES (pictures follow in this order: {[r['host'] for r in shots]})\n{think.untrusted('measured sites', notes)}\n"
            'Return {"conventions": ["what nearly every site in this category does: layout, imagery, colour, type, words"], "cliches": ["what has become wallpaper here"], '
            '"sites": [{"host": "", "does_well": "", "falls_short": ""}], "whitespace": ["what nobody in the category does well that buyers want"], '
            '"own": ["what this brand, from what it really is, could own that rivals cannot copy"], "bar": "what a world-class site in this category must achieve, in two sentences", '
            '"buyer": "what the buyer is really deciding, and what would make them trust this brand, in two sentences"}',
            images=[llm.image_block(config.CORPUS / f"{r['host']}.jpg", 900) for r in shots], max_tokens=5000, effort="medium", check=check)

    def fallback():
        return {"conventions": [], "cliches": [], "sites": [], "whitespace": [], "own": [], "bar": "", "buyer": ""}
    out = await think.run(ctx, "Category Analyst", "Studying the category side by side", call, fallback)
    out["competitors"], out["leaders"] = found["competitors"], found["leaders"]
    return out


async def dossier(ctx, brief: dict) -> dict:
    """Market, capture and study, each kept so a restart repeats nothing."""
    found = await ctx.memo("studio_found", lambda: find(ctx, brief))
    rows = await ctx.memo("studio_rows", lambda: capture(ctx, found))
    got = await ctx.memo("studio_dossier", lambda: study(ctx, brief, found, rows))
    ctx.scene("dossier", conventions=got.get("conventions", [])[:6], whitespace=got.get("whitespace", [])[:5], own=got.get("own", [])[:4], bar=got.get("bar", ""),
              rivals=[c["name"] or netsafe.host(c["url"]) for c in got.get("competitors", [])][:6])
    return got


CREATIVE = """You are the executive creative director of a world-class independent design studio (the calibre of Pentagram, Collins, Locomotive, Instrument). You have studied this brand, its buyers, its competitors and the best sites in its category. Now set three creative concepts for its website.

What a great concept is: ONE idea, true to what this brand really is, that only this brand could own, expressed so clearly that every layout, picture, word and motion decision follows from it. It answers what the buyer is really deciding. It deliberately leaves the category's conventions and clichés behind where they hold the brand back, and keeps the ones buyers rely on. It is memorable in one sentence.

What it is not: a mood or a colour scheme; decoration added to look designed (random rotated text, arbitrary giant shapes, slivers of photos, gratuitous grid-breaking); a trend applied to anything; an imitation of a reference site.

Craft standards for every concept: one shared grid with deliberate exceptions; a type system with real contrast and a reason for each face; a colour system with clear roles and enough contrast; art direction specific enough to brief a photographer; generous, purposeful space; content-first hierarchy so a buyer finds what they came for in seconds.

The three concepts must differ in idea, not just in look. Each must name which competitors it beats and how."""


async def concepts(ctx, brief: dict, digest: dict, dossier_: dict, design: dict | None, own: dict | None) -> dict:
    """Three concepts, each also carrying the tokens the build reads (palette, fonts, look...), so it drops in where directions did."""
    def check(v):
        think.assert_keys(v, "promise", "directions")
        if len(v["directions"]) < 3:
            raise ValueError("three concepts are needed")
        out = []
        for d in v["directions"][:3]:
            think.assert_keys(d, "name", "idea", "palette", "fonts", "concept")
            c = d["concept"] if isinstance(d["concept"], dict) else {}
            think.assert_keys(c, "big_idea", "principles", "layout_system", "art_direction")
            f = d["fonts"]
            d["fonts"] = {"display": fonts.known(f.get("display"), "display"), "text": fonts.known(f.get("text"), "text")}
            d["art"] = d.get("art") if d.get("art") in vector.STYLES else "contour"
            d["hero"] = d.get("hero") if d.get("hero") in library.HOME_HEROES else "hero-split"
            d["image_style"] = d.get("image_style") or c.get("art_direction", "")
            out.append(tokens.normalise(d))
        v["directions"] = out
        v["recommended"] = v.get("recommended") if v.get("recommended") in (0, 1, 2) else 0
        return v

    async def call():
        look = "\n".join(f"  {k}: {'|'.join(o)}" for k, o in tokens.PERSONALITY.items())
        current = f"\nThe brand's current colours {own['colors'][:6]} and type {own['families'][:3]}: keep what is recognisably theirs unless it is generic." if own and own.get("colors") else ""
        supplied = think.untrusted("supplied design", {k: design.get(k) for k in ("colors", "families", "frames")}) if design and design.get("ready") else ""
        study_ = {k: dossier_.get(k) for k in ("conventions", "cliches", "sites", "whitespace", "own", "bar", "buyer")}
        rivals = [{"name": c.get("name"), "site": netsafe.host(c["url"])} for c in dossier_.get("competitors", [])]
        return await llm.ask_json(
            ctx.job, "Creative Director", "director", CREATIVE,
            f"{think.kit(ctx)}BRIEF\n{json.dumps(brief, ensure_ascii=False)[:5000]}\n\nCATEGORY STUDY\n{think.untrusted('study', study_)}\nCOMPETITORS {json.dumps(rivals, ensure_ascii=False)}\n"
            f"REFERENCE TECHNIQUES ({digest.get('studied', 0)} award-level sites measured)\n{think.untrusted('corpus', {k: digest.get(k) for k in ('techniques', 'families', 'average')})}\n{supplied}{current}"
            f"\n\nTYPE SHELF (open licences; choose exact names)\n{fonts.shelf_text()}\nGENERATIVE ART STYLES: {', '.join(vector.STYLES)}\nOPENING TYPES\n"
            + "\n".join(f"  {h}: {library.SECTIONS[h]['use']}" for h in library.HOME_HEROES) + f"\nLOOK OPTIONS\n{look}" + """

Return JSON:
{"promise": "what every page must make the buyer believe, under 14 words",
 "codes_keep": ["category conventions buyers rely on, kept"], "codes_break": ["conventions broken, and how"],
 "directions": [ three of {
   "name": "two or three words",
   "idea": "the big idea in two sentences, in plain words",
   "why": "why this wins with this buyer against these competitors, one sentence",
   "concept": {
     "big_idea": "one memorable sentence",
     "story": "how a visitor experiences the home page from top to bottom, as a short narrative",
     "principles": ["five design principles that follow from the idea, each testable on a layout"],
     "beats": [{"competitor": "name", "how": "what this concept does that they cannot"}],
     "art_direction": "photography or illustration brief specific enough to commission: subjects, light, lens, colour grade, what never appears",
     "type_system": "display and text faces, sizes and rhythm, and why they suit the idea",
     "colour_system": "the roles of each colour and why",
     "layout_system": "the grid (columns, margins), the rhythm of sections, density, and the one or two deliberate exceptions",
     "signature_device": "one recurring visual device only this brand would use, and how it varies through the site",
     "motion": "how things move and why (restrained, purposeful)",
     "voice": "how the words sound, with one example line",
     "avoid": ["what would betray the idea"]},
   "feel": ["three adjectives"],
   "palette": {"bg": "#", "ink": "#", "accent": "#", "second": "#", "deep": "#", "tint": "#"},
   "fonts": {"display": "", "text": ""}, "weight": 300-900, "scale": "quiet|measured|confident|dramatic", "tracking": -0.06 to 0.03,
   "art": "", "hero": "", "look": {"edge": "", "texture": "", "button": "", "media": "", "rhythm": "", "case": "", "motion": "", "header": "", "divider": ""},
   "refs": [{"site": "a site studied", "pattern": "the specific thing to learn", "why": ""}], "avoid": ["anti-patterns"],
   "image_style": "the art direction, condensed for a photographer",
   "headline": "the home headline in this voice, under 9 words, may mark one word with *asterisks*" } ],
 "recommended": 0}""", max_tokens=16000, effort="high", check=check)

    result = await think.run(ctx, "Creative Director", "Setting three creative concepts from the category study", call, lambda: drafts.directions(brief, design, own))
    if "directions" in result and result["directions"] and "concept" not in result["directions"][0]:
        return result  # the built-in fallback: plain directions, still buildable
    return check(result)


def brief_of(direction: dict, dossier_: dict | None = None) -> str:
    """The chosen concept and the category study, as every designer and writer reads them."""
    c = direction.get("concept") or {}
    if not c:
        return ""
    study_ = dossier_ or {}
    lines = [f"THE CONCEPT: {c.get('big_idea', '')}", f"STORY: {c.get('story', '')}", "PRINCIPLES: " + " | ".join(c.get("principles", [])[:6]),
             f"LAYOUT SYSTEM: {c.get('layout_system', '')}", f"SIGNATURE DEVICE: {c.get('signature_device', '')}", f"TYPE: {c.get('type_system', '')}",
             f"COLOUR: {c.get('colour_system', '')}", f"ART DIRECTION: {c.get('art_direction', '')}", f"MOTION: {c.get('motion', '')}", f"VOICE: {c.get('voice', '')}",
             "AVOID: " + "; ".join(c.get("avoid", [])[:6])]
    if study_.get("conventions"):
        lines.append("WHAT EVERY COMPETITOR ALREADY DOES (do not look like this): " + "; ".join(study_["conventions"][:6] + study_.get("cliches", [])[:4]))
    if study_.get("bar"):
        lines.append(f"THE BAR: {study_['bar']}")
    if c.get("beats"):
        lines.append("HOW WE BEAT THEM: " + "; ".join(f"{b.get('competitor')}: {b.get('how')}" for b in c["beats"][:4] if isinstance(b, dict)))
    return "\n".join(l for l in lines if l.split(": ", 1)[-1].strip()) + "\n"


def tier_studies(tier: dict) -> bool:
    return bool(tier.get("studio_research")) and llm.available()


_ = (store, drafts)
