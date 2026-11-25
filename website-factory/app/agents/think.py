"""Thinking agents: discovery, strategy, architecture, copy, review. Each has a free deterministic fallback."""
from __future__ import annotations

import json
from pathlib import Path
import re

from .. import color, fonts, legal, library, llm, tokens, vector
from . import drafts

OBJECTIVES = {"lead": "Enquiries and leads", "commerce": "Selling products, online or by enquiry", "brand": "Brand showcase", "institution": "Institution or public information",
              "recruit": "Recruitment", "booking": "Bookings and visits"}
FAMILIES = ("food", "health", "finance", "education", "technology", "hospitality", "fashion", "auto", "property", "services", "industry", "beauty")
CAPABILITIES = (
    "WHAT THIS WEBSITE CAN DO: show pages, link between them, and take an enquiry through one form on the contact page. "
    "It has NO cart, checkout, online ordering, prices, product detail pages, product filters, search, accounts, booking calendar, live chat, newsletter or downloads. "
    "Never say or imply that it does. Calls to action are to look, ask, enquire, call or visit.")
STORE_CAPABILITIES = (
    "THIS WEBSITE IS A SHOPIFY STORE: it has product pages, a shop page at /shop/ with filters, search, a cart and Shopify's checkout, and an enquiry form on the contact page. "
    "Products, prices, stock, discounts and delivery come live from the store, so never write a price, discount, stock level, delivery time, delivery area, return promise or payment method. "
    "It has NO loyalty scheme, subscriptions, reviews, wish list, live chat, booking calendar or downloads. Never say or imply that it does. Calls to action are to shop, see, choose, ask or visit; buying links go to /shop/.")


def is_store(ctx) -> bool:
    from .. import store
    return store.memo_get(ctx.job, "platform") == "shopify"


def capabilities(ctx) -> str:
    return STORE_CAPABILITIES if is_store(ctx) else CAPABILITIES


def store_memo(ctx, key: str):
    from .. import store
    return store.memo_get(ctx.job, key)


def copy_rules(ctx) -> str:
    return capabilities(ctx) + " " + COPY_RULES


def published(ctx, limit: int = 7000) -> str:
    """What the brand already says about itself on its own website. Writers, auditors and editors all read the same pages,
    so a line written from them is never later flagged for lacking a source. Numbers and rankings still need the client's confirmation."""
    from .. import store
    own = store.memo_get(ctx.job, "own") or {}
    rows, used = [], 0
    for page in own.get("pages", [])[:12]:
        text = " ".join(str(page.get("text", "")).split())[:1400]
        row = f"[{page.get('title', '')[:80]}] {page.get('description', '')[:200]} {text}"
        if used + len(row) > limit:
            break
        rows.append(row)
        used += len(row)
    if not rows:
        return ""
    return ("THE BRAND'S OWN CURRENT WEBSITE (it stands behind these words): what it says about its products, services, events and way of working may be restated or fairly paraphrased. "
            "Its numbers, years, client counts, awards, rankings and guarantees may NOT be used unless they are also in the confirmed facts.\n" + untrusted("brand-site", "\n".join(rows)) + "\n")


COPY_RULES = (
    "Write like a sharp human copywriter for this brand. Short, concrete, specific sentences. "
    "Every line must carry something specific and true about this brand that a competitor could not say; a line that only points elsewhere ('open its page to see what it is for', 'learn more below', 'one of our products') is never acceptable. "
    "Say what each product or service does, for whom, and why it matters, from the sources. Never describe the website itself. British spelling for en-IN and en-GB. Sentence case. "
    "No exclamation marks, no rhetorical questions as headings, no 'not X but Y' constructions, no em dashes. "
    "Avoid: unlock, elevate, seamless, cutting-edge, game-changing, revolutionise, leverage, one-stop, world-class, unleash, next-level, journey, "
    "passionate, crafted with love, and lists of three adjectives. "
    "No urgency or scarcity pressure, no guarantees, no superlatives such as best, leading, No.1, most trusted. "
    "Describe how this business works, what its products are made of, its process, policies, service levels or stock ONLY if the client's words, CONFIRMED FACTS or the brand's own current website say so; general knowledge about the category must be worded as general. "
    "Saying what the customer does NOT need, pay, install or learn is also a claim: only when confirmed. "
    "Give each confirmed fact one clear home per page. Never repeat the same fact in several sections, and never spread one fact over several items (three languages are one item). Fewer, fuller items beat padded grids. "
    "Write the way one thoughtful person talks: some sentences of four words, some of twenty. Name real things from the material instead of qualities. Never use: where X meets Y, more than just, crafted with, thoughtfully, curated, timeless, effortless, at the heart of, committed to, passion for, every detail. Avoid lists of three. Headings say something; they are not labels. "
    "Use the target search phrase only where it reads as normal speech; never call the business something its owner does not. "
    "No numbers, dates, prices, awards or certifications unless they appear in CONFIRMED FACTS.")


def kit(ctx) -> str:
    """The Source Library for prompts, when the project has one."""
    from .. import brandkit
    text = brandkit.brief(ctx.job)
    return untrusted("source library", text) + "\n" if text else ""


def untrusted(label: str, value) -> str:
    text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)
    return f'<untrusted source="{label}">\n{text.replace("</untrusted", "")[:14000]}\n</untrusted>'


async def run(ctx, agent: str, title: str, call, fallback):
    """Run a model call with visible progress; fall back to the deterministic draft on any failure."""
    ctx.agent(agent, "start", title)
    if not llm.available() or ctx.tier["name"] == "draft":
        value = fallback()
        ctx.agent(agent, "done", title, note="built-in logic")
        return value
    try:
        value = await call()
        ctx.agent(agent, "done", title)
        return value
    except llm.BudgetReached as err:
        from .. import blockers
        raise blockers.Blocked("budget", "this project", str(err)) from err  # asked, not quietly done worse
    except (llm.ModelError, ValueError, KeyError, TypeError, AttributeError, IndexError) as err:
        ctx.assume(f"{agent} used its built-in fallback because: {err}")
        ctx.agent(agent, "fallback", title, note=str(err)[:140])
        return fallback()


# ---- 1. discovery ------------------------------------------------------------------
async def screen(ctx, text: str) -> dict:
    """Acceptable-use check. The rule list runs first and cannot be overruled by a model."""
    label = legal.screen(text)
    if label:
        return {"allow": False, "reason": label}

    async def call():
        return await llm.ask_json(
            ctx.job, "Compliance Officer", "bulk",
            "You screen website briefs for a lawful website builder. Refuse only clear cases: phishing or impersonating an organisation, counterfeit or "
            "pirated goods, illegal drugs or weapons sales, unlawful gambling, malware or hacking services, sexual exploitation, hate or violent extremism, "
            "forged documents, financial fraud, fake reviews. Ordinary and regulated businesses (clinics, lenders, wine shops, political parties, adult "
            "education) are allowed.",
            untrusted("brief", text) + '\nReturn {"allow": true|false, "reason": "short reason if refused"}.', max_tokens=1500, effort="low")

    return await run(ctx, "Compliance Officer", "Checking the brief is lawful to build", call, lambda: {"allow": True, "reason": ""})


async def brief(ctx, intake: dict, site: dict | None) -> dict:
    scan = {} if not site else {"pages": [{"title": p["title"], "headings": p["headings"], "text": p["text"][:1600]} for p in site["pages"][:6]],
                                "colors": site["colors"], "fonts": site["families"]}

    async def call():
        def check(v):
            assert_keys(v, "brand", "category", "offer", "audience", "objective", "personality")
            v["objective"] = v["objective"] if v["objective"] in OBJECTIVES else "lead"
            v["family"] = v.get("family") if v.get("family") in FAMILIES else "services"
            return v

        return await llm.ask_json(
            ctx.job, "Brand Discovery", "maker",
            "You are a brand discovery lead at a senior agency. Work out who the website is for and what it must achieve. Infer sensibly, but mark nothing as fact "
            "that the material does not state. Competitors and leaders must be real, well-known public website domains you are confident exist; leave out any you are unsure of.",
            untrusted("client brief", intake["text"]) + "\n" + kit(ctx) + (untrusted("client's current website", scan) if scan else "") +
            """
Return JSON:
{"brand": "", "tagline": "only if the material states one, else empty", "category": "specific, e.g. 'handmade terracotta cookware'", "family": "one of """ + "|".join(FAMILIES) + """",
 "summary": "two sentences", "offer": ["3-7 concrete things sold or done"],
 "audience": [{"name": "", "needs": "", "question": "the first thing they ask", "device": "mobile|desktop"}],
 "objective": "lead|commerce|brand|institution|recruit|booking", "objective_why": "", "kpis": ["2-4"],
 "personality": {"modern": 0-100, "warm": 0-100, "bold": 0-100, "playful": 0-100, "luxurious": 0-100},
 "voice": ["3-4 words"], "never": ["what the brand must never look or sound like"],
 "conventions": ["what buyers in this category expect to see"], "stale": ["category cliches to avoid"],
 "competitors": ["domain.com"], "leaders": ["domain.com"], "search_terms": ["6-10 phrases buyers type"],
 "region": "two-letter country, IN if unclear", "locale": "BCP-47 tag, en-IN if unclear",
 "contact": {"phone": "", "email": "", "address": "", "hours": ""}, "facts": ["verifiable statements found in the material, quoted closely"],
 "images": "what photography would show for this brand, two sentences"}""",
            max_tokens=7000, effort="low", check=check)

    return await run(ctx, "Brand Discovery", "Understanding the brand, category and audience", call, lambda: drafts.brief(intake, site))


def assert_keys(v, *keys):
    if not isinstance(v, dict):
        raise ValueError("expected an object")
    missing = [k for k in keys if k not in v]
    if missing:
        raise ValueError("missing keys: " + ", ".join(missing))


# ---- 3. strategy ---------------------------------------------------------------------
async def directions(ctx, brief_: dict, digest: dict, design: dict | None, own: dict | None) -> dict:
    def check(v):
        assert_keys(v, "promise", "directions")
        if len(v["directions"]) < 3:
            raise ValueError("three directions are needed")
        out = []
        for d in v["directions"][:3]:
            assert_keys(d, "name", "idea", "palette", "fonts")
            f = d["fonts"]
            d["fonts"] = {"display": fonts.known(f.get("display"), "display"), "text": fonts.known(f.get("text"), "text")}
            d["art"] = d.get("art") if d.get("art") in vector.STYLES else "contour"
            d["hero"] = d.get("hero") if d.get("hero") in library.HOME_HEROES else "hero-split"
            out.append(tokens.normalise(d))
        v["directions"] = out
        v["recommended"] = v.get("recommended") if v.get("recommended") in (0, 1, 2) else 0
        return v

    async def call():
        look = "\n".join(f"  {k}: {'|'.join(o)}" for k, o in tokens.PERSONALITY.items())
        supplied = untrusted("supplied design", {k: design.get(k) for k in ("colors", "families", "frames")}) if design and design.get("ready") else ""
        current = f"\nClient's current colours {own['colors'][:6]} and fonts {own['families'][:3]}. Keep recognisable brand colours unless they are generic." if own and own.get("colors") else ""
        return await llm.ask_json(
            ctx.job, "Brand Strategy Director", "director" if ctx.tier["director"] else "maker",
            "You are a brand strategist and art director whose work wins awards and still loads fast. Decide what is right for this brand in this category, not what is fashionable. "
            "Propose three directions that differ in kind, not in shade: different colour temperature, type genre, layout attitude and emotional register. "
            "Be brave with colour: confident accent and second colours that a designer would be proud of. Avoid the generic AI look: no purple-to-blue gradients, no cream-plus-terracotta-plus-serif by default, "
            "no near-black with a neon accent by default, unless the brand truly calls for it. At least one direction should surprise the client and still suit them. "
            "Accent and second must be clearly different hues or values. If a supplied design exists, direction 1 follows it.",
            f"{kit(ctx)}BRIEF\n{json.dumps(brief_, ensure_ascii=False)}\n\nCORPUS ({digest['studied']} reference sites measured)\n{untrusted('corpus', digest)}\n{supplied}{current}"
            f"\n\nTYPE SHELF (open licences, choose exact names)\n{fonts.shelf_text()}\n\nGENERATIVE ART STYLES: {', '.join(vector.STYLES)}"
            f"\nHERO TYPES\n" + "\n".join(f"  {h}: {library.SECTIONS[h]['use']}" for h in library.HOME_HEROES) + f"\nLOOK OPTIONS\n{look}" +
            """

Return JSON:
{"promise": "the one thing every page must make a visitor believe, under 14 words",
 "codes_keep": ["category codes to keep"], "codes_break": ["codes to break and how"],
 "journeys": ["ranked by value"],
 "directions": [ three of {
   "name": "two or three words", "idea": "two sentences on the concept", "why": "one sentence on why it suits this buyer", "feel": ["three adjectives"],
   "palette": {"bg": "#", "ink": "#", "accent": "#", "second": "#", "deep": "#", "tint": "#"},
   "fonts": {"display": "", "text": ""}, "weight": 300-900, "scale": "quiet|measured|confident|dramatic", "tracking": -0.06 to 0.03,
   "art": "", "hero": "", "look": {"edge": "", "texture": "", "button": "", "media": "", "rhythm": "", "case": "", "motion": "", "header": "", "divider": ""},
   "refs": [{"site": "domain from the corpus", "pattern": "the specific pattern to learn", "why": ""}], "avoid": ["anti-patterns"],
   "image_style": "photographic direction: light, lens, setting, colour grade, what to avoid",
   "headline": "a sample home headline in this voice, under 9 words, may mark one word with *asterisks*" } ],
 "recommended": 0}""", max_tokens=12000, effort="medium", check=check)

    result = await run(ctx, "Brand Strategy Director", "Setting three design directions", call, lambda: drafts.directions(brief_, design, own))
    check(result)
    return result


# ---- 4. architecture --------------------------------------------------------------------
async def architecture(ctx, brief_: dict, strategy: dict, direction: dict, facts: dict, max_pages: int) -> dict:
    def check(v):
        assert_keys(v, "pages", "cta")
        seen, pages = set(), []
        for p in v["pages"][:max_pages]:
            assert_keys(p, "id", "label", "sections")
            path = p.get("path") or "/" + p["id"]
            if path in seen:
                continue
            seen.add(path)
            p["sections"] = [s for s in p["sections"] if s.get("type") in library.SECTIONS and not library.SECTIONS[s["type"]].get("internal") and (is_store(ctx) or not library.SECTIONS[s["type"]].get("shop"))]
            p["sections"] = [s for s in p["sections"] if not (library.SECTIONS[s["type"]].get("proof") and not facts.get("proof"))]
            pages.append(p)
        v["pages"] = shelve(order(pages, direction), v) if is_store(ctx) else order(pages, direction)
        return v

    async def call():
        return await llm.ask_json(
            ctx.job, "Site Architect", "maker",
            "You are an information architect working with a UX flow designer and a journey mapper. Plan only pages this business needs. Vary section types across pages; a page should have rhythm: "
            "big and quiet, dense and open. Home has 7 to 9 sections. Inner pages have 3 to 6. Never repeat the same section type on one page, and never plan two sections that would state the same facts. If few facts are confirmed, plan fewer, larger sections. Use 'contact' only on the contact page. Keep to the direction's AVOID list when choosing tones.",
            f"{kit(ctx)}BRIEF\n{json.dumps(brief_, ensure_ascii=False)}\nPROMISE {strategy['promise']}\nDIRECTION {direction['name']}: {direction['idea']} (home hero: {direction['hero']})\nTONE COLOURS {json.dumps({k: direction['palette'].get(k) for k in ('bg', 'tint', 'accent', 'second', 'deep')})} AVOID {json.dumps(direction.get('avoid', []))}\n"
            f"CONFIRMED FACTS\n{json.dumps(facts, ensure_ascii=False)}\nMaximum {max_pages} pages including home and contact. Legal pages are added separately.\n\nSECTION MENU\n{library.menu(True, is_store(ctx))}\npage-hero: inner page opening" + (STORE_PLAN if is_store(ctx) else "") +
            """

Return JSON:
{"pages": [{"id": "home", "path": "/", "label": "Home", "purpose": "what this page must achieve", "keyword": "main search phrase", "schema_type": "WebPage|AboutPage|ContactPage|CollectionPage",
   "sections": [{"type": "", "job": "what this section must do, one line", "tone": "base|tint|accent|second|deep"}]}],
 "cta": {"label": "primary action, 2-3 words", "href": "/contact/"}, "cta2": {"label": "", "href": ""},
 "form": {"fields": [{"name": "", "label": "", "type": "text|email|tel|textarea|select|number|date", "required": true, "options": []}], "submit": "button label"},
 "journeys": [{"segment": "", "entry": "search|social|ads|direct|referral", "path": ["page ids"], "risk": "where they may drop off", "answer": "what on the page prevents it"}],
 "flows": [{"name": "", "steps": ["page id or action"], "edge": ["error or empty case handled"]}]}""", max_tokens=7000, effort="low", check=check)

    result = await run(ctx, "Site Architect", "Mapping pages, journeys and forms", call, lambda: drafts.architecture(brief_, direction, facts, max_pages))
    return check(result)


STORE_PLAN = """
THIS IS A STORE. Give the home page one 'products' section second or third. Include a page {"id": "shop", "path": "/shop/", "label": "Shop"} whose sections are page-hero, products, cta. The primary action leads to /shop/. Do not plan a page per product: the store makes those."""


def shelve(pages: list[dict], plan: dict) -> list[dict]:
    """A store always has its shelf: on the home page and on a shop page."""
    home = pages[0]
    if not any(s["type"] == "products" for s in home["sections"]):
        home["sections"].insert(min(2, len(home["sections"])), {"type": "products", "job": "Show what can be bought", "tone": "base"})
    shop = next((p for p in pages if str(p.get("path", "")).strip("/") in ("shop", "store") or p["id"] in ("shop", "store")), None)
    if shop is None:
        shop = {"id": "shop", "label": "Shop", "purpose": "Show everything that can be bought", "keyword": "", "schema_type": "CollectionPage"}
        pages.insert(1, shop)
    shop.update(id="shop", path="/shop/", schema_type="CollectionPage", sections=[{"type": "page-hero", "job": "Open the shop", "tone": "base"}, {"type": "products", "job": "Everything that can be bought", "tone": "base"}, {"type": "cta", "job": "Help to choose", "tone": "tint"}])
    for p in pages:
        if p is not home and p is not shop:
            p["sections"] = [s for s in p["sections"] if s["type"] != "products"]
    if "contact" in str((plan.get("cta") or {}).get("href", "contact")):
        plan["cta"] = {"label": "Shop now", "href": "/shop/"}
    return pages


def order(pages: list[dict], direction: dict) -> list[dict]:
    """Structural rules that must always hold, whoever planned the pages."""
    home = next((p for p in pages if p.get("path") == "/" or p["id"] == "home"), None)
    contact = next((p for p in pages if "contact" in p["id"]), None)
    home = home or {"id": "home", "label": "Home", "sections": [], "purpose": "Say what this is and why it matters"}
    contact = contact or {"id": "contact", "label": "Contact", "sections": [], "purpose": "Make it easy to get in touch"}
    home.update(id="home", path="/", label=home.get("label") or "Home")
    contact.update(id="contact", path="/contact/", schema_type="ContactPage")
    middle = [p for p in pages if p is not home and p is not contact]
    for p in [home, *middle, contact]:
        body, used = [], set()
        for s in p["sections"]:
            if library.SECTIONS[s["type"]].get("hero") or s["type"] in used or (s["type"] == "contact" and p is not contact):
                continue
            used.add(s["type"])
            s["tone"] = s.get("tone") if s.get("tone") in library.TONES else "base"
            body.append(s)
        hero = {"type": direction["hero"] if p is home else "page-hero", "job": "Open the page", "tone": "base"}
        planned = next((s for s in p["sections"] if library.SECTIONS[s["type"]].get("hero")), None)
        if planned:
            hero["tone"] = planned.get("tone") if planned.get("tone") in library.TONES else "base"
        if direction["hero"] == "hero-poster" and p is home and hero["tone"] == "base":
            hero["tone"] = "second"
        if p is contact:
            body = [{"type": "contact", "job": "Enquiry form and details", "tone": "base"}] + [s for s in body if s["type"] in ("faq", "steps")]
        elif not body or body[-1]["type"] != "cta":
            body = [s for s in body if s["type"] != "cta"] + [{"type": "cta", "job": "One clear next step", "tone": "base"}]
        for a, b in zip(body, body[1:]):  # never two saturated bands in a row
            if a["tone"] in ("accent", "second", "deep") and b["tone"] in ("accent", "second", "deep"):
                b["tone"] = "base"
        if body and body[0]["tone"] == hero["tone"] != "base":
            body[0]["tone"] = "base"
        if body and body[-1]["tone"] == "deep":  # the footer is deep
            body[-1]["tone"] = "base"
        p["sections"] = [hero] + body
        p["path"] = p.get("path") or f"/{p['id']}/"
    return [home, *middle, contact]


# ---- 8. copy --------------------------------------------------------------------------------
async def copy(ctx, page: dict, brief_: dict, strategy: dict, direction: dict, plan: dict, facts: dict) -> dict:
    wanted = [s for s in page["sections"]]

    def check(v):
        assert_keys(v, "title", "description", "sections")
        problems: list[str] = []
        out = []
        for n, want in enumerate(wanted):
            got = next((s for s in v["sections"] if s.get("type") == want["type"]), None)
            if got is None:
                problems.append(f"section {want['type']} missing")
                continue
            content = library.clean(want["type"], got.get("content") or got, problems)
            if want["type"] == "contact":
                content["form"] = plan.get("form") or {}
            out.append({"type": want["type"], "tone": want["tone"], "content": content})
        problems = [p for p in problems if not p.endswith(".form missing")]
        if problems and not getattr(check, "lenient", False):
            check.lenient = True
            raise ValueError("; ".join(problems[:12]))
        v["sections"] = [s for s in out if complete(s)]
        return v

    async def call():
        others = [{"path": p["path"], "label": p["label"]} for p in plan["pages"]]
        menu = {s["type"]: library.describe(library.SECTIONS[s["type"]]["fields"]) for s in wanted}
        from .. import studio
        system = (copy_rules(ctx) + "\n" + studio.brief_of(direction, store_memo(ctx, "studio_dossier")) + "Write in the concept's voice, and say what the competitors above do not.\nImages are briefs: {\"brief\": \"what the picture shows, specific and shootable, no text, no logos, no recognisable people. Vary distance, angle, subject and light so no two pictures on the site look alike; prefer places, objects, textures and tools; people only from behind, alone and at a distance; no hands close up, no screens, no equipment whose exact look matters\", \"alt\": \"plain description\"}. "
                  "Icons are Lucide names. Links are {\"label\", \"href\"} using the given page paths only. Titles may mark one or two words with *asterisks* for emphasis.\n"
                  f"{kit(ctx)}BRIEF {json.dumps({k: brief_.get(k) for k in ('brand', 'category', 'summary', 'offer', 'audience', 'voice', 'never')}, ensure_ascii=False)}\n"
                  f"PROMISE {strategy['promise']}\nDIRECTION {direction['name']}: {direction['idea']} Headline sample: {direction.get('headline', '')}\nIMAGE STYLE {direction.get('image_style', '')}\n"
                  f"CONFIRMED FACTS {json.dumps(facts, ensure_ascii=False)}\n{published(ctx)}PAGES {json.dumps(others)}\nCTA {json.dumps(plan['cta'])} SECOND {json.dumps(plan.get('cta2') or {})}")
        return await llm.ask_json(
            ctx.job, f"Copywriter · {page['label']}", "maker" if page["id"] == "home" or ctx.tier["inner_maker"] else "bulk", system,
            f"Write the page '{page['label']}' ({page['path']}). Purpose: {page.get('purpose', '')}. Target phrase: {page.get('keyword', '')}.\n"
            f"SECTIONS IN ORDER {json.dumps([{'type': s['type'], 'job': s.get('job', '')} for s in wanted])}\nFIELDS PER TYPE {json.dumps(menu)}\n"
            'Return {"title": "page title, 30-58 characters, includes the phrase naturally, no brand suffix needed", "description": "110-150 characters", '
            '"sections": [{"type": "", "content": {fields}}]}', max_tokens=9000, effort="low", check=check)

    result = await run(ctx, f"Copywriter · {page['label']}", f"Writing {page['label']}", call, lambda: drafts.copy(page, brief_, strategy, direction, plan, facts))
    check.lenient = True
    return check(result)


def complete(section: dict) -> bool:
    for key, spec in library.SECTIONS[section["type"]]["fields"].items():
        if key.endswith("?") or spec in ("bool", "form", "art"):
            continue
        value = section["content"].get(key)
        if not value or (isinstance(spec, dict) and len(value) < min(2, spec["min"])):
            return False
    return True


async def proofread(ctx, lines: list[str], locale: str) -> list[dict]:
    """Returns exact find/replace edits; anything that does not match verbatim is ignored by the caller."""
    async def call():
        v = await llm.ask_json(
            ctx.job, "Content Editor", "bulk",
            f"You are a proofreader for {locale}. Find spelling, grammar, missing-word and punctuation errors, and American spellings when the locale is British or Indian. Do not restyle correct sentences. Leave brand names and *emphasis* marks alone.",
            json.dumps(lines, ensure_ascii=False)[:30000] + '\nReturn {"edits": [{"find": "exact text", "replace": "", "why": ""}]}. Empty list if clean.', max_tokens=4000, effort="low")
        return [e for e in v.get("edits", []) if e.get("find") and e.get("replace") and e["find"] != e["replace"]][:40]

    return await run(ctx, "Content Editor", "Proofreading every line", call, lambda: [])


async def rewrite(ctx, items: list[dict], facts: dict, client_words: str = "") -> list[dict]:
    """Rewrite lines that failed a content rule, a few at a time so no reply is cut short. Edits are matched by number, not by echo."""
    async def batch(rows):
        v = await llm.ask_json(
            ctx.job, "Content Editor", "bulk", copy_rules(ctx),
            f"CLIENT'S OWN WORDS\n{untrusted('client', client_words)}\nCONFIRMED FACTS {json.dumps(facts, ensure_ascii=False)}\n{published(ctx, 4000)}"
            "Rewrite each line so its problem disappears. Say something true and useful instead, from the client's words, the confirmed facts or the brand's own website. Every line belongs to a section whose purpose its heading shows: the new line must still do that section's job (a process section still explains how the work happens, a products section still says what each product is for, a team section still speaks about the team). Never turn a section into contact details, office addresses or a bare invitation unless its heading is about getting in touch. Similar length, keep *emphasis* marks, vary the wording between lines. Buttons stay at two to four words. Each line must fit its heading; if nothing true can be said under that heading, give a new short heading too. Page descriptions stay between 110 and 150 characters.\n"
            + json.dumps([{"n": n, "kind": r.get("kind", "text"), "heading": r.get("heading", ""), "line": r["find"], "problem": r["problem"]} for n, r in enumerate(rows)], ensure_ascii=False)
            + '\nReturn {"edits": [{"n": 0, "new": "rewritten line", "heading": "only if it must change, else empty"}]}', max_tokens=7000, effort="low")
        return [{"find": rows[int(e["n"])]["find"], "replace": str(e["new"]).strip(), "heading": str(e.get("heading") or "").strip()[:60]} for e in v.get("edits", []) if str(e.get("n", "")).isdigit() and int(e["n"]) < len(rows) and str(e.get("new", "")).strip()]

    async def call():
        import asyncio
        done = await asyncio.gather(*(batch(items[k:k + 10]) for k in range(0, len(items), 10)), return_exceptions=True)
        edits = [e for d in done if isinstance(d, list) for e in d]
        if not edits:
            raise llm.ModelError("no rewrites came back")
        return edits

    return await run(ctx, "Content Editor", "Rewriting lines that broke a rule", call, lambda: drafts.rewrite(items))


def numbered(units: list[dict]) -> str:
    return json.dumps({n: {k: u[k] for k in ("kind", "heading", "line")} for n, u in enumerate(units)}, ensure_ascii=False)


async def audit(ctx, units: list[dict], facts: dict, client_words: str) -> dict:
    """Flags lines that state something about this business or site that nobody confirmed. Raises nothing: no model means no audit."""
    def check(v):
        if not isinstance(v, dict) or not isinstance(v.get("flags"), list):
            raise ValueError('the reply must be {"flags": [...]}')
        return v

    async def call():
        out = []
        for start in range(0, len(units), 70):
            batch = units[start:start + 70]
            v = await llm.ask_json(
                ctx.job, "Claims Auditor", "maker",
                "You check website copy for truth before a lawyer sees it. You did not write it. " + capabilities(ctx) +
                "\nFlag a line when it (a) states a specific about THIS business that the sources do not support: its process steps, materials, origin, stock, staff, history, policies, delivery, guarantees, response times, services, size, what kind of business it is (a job title or label it never used), or what a customer does not need to do, buy, log in to or learn; "
                "(b) implies a website feature it does not have, including buttons and page descriptions that promise shopping, ordering or downloads; or (c) does not talk about its own heading (kind mismatch). Sources are the client's own words, the confirmed facts and the brand's own current website. Do not flag: restatements, fair paraphrases and plain consequences of the sources, names of the brand's own products, services and events as the sources describe them, invitations to ask or enquire, statements that something is confirmed on enquiry, plain opinion, general truths about the category, headings without a claim.",
                f"CLIENT'S OWN WORDS\n{untrusted('client', client_words)}\nCONFIRMED FACTS {json.dumps(facts, ensure_ascii=False)}\n{published(ctx)}LINES {numbered(batch)}\n"
                'Return {"flags": [{"n": line number, "kind": "fact|feature|mismatch", "why": "under 14 words"}]}', max_tokens=5000, effort="low", check=check)
            out += [{"line": batch[int(f["n"])]["line"], "kind": f.get("kind", "fact"), "why": str(f.get("why", ""))[:120]} for f in v.get("flags", []) if str(f.get("n", "")).isdigit() and int(f["n"]) < len(batch)]
        return {"audited": True, "flags": out}

    return await run(ctx, "Claims Auditor", "Checking every statement against the facts", call, lambda: {"audited": False, "flags": []})


async def picture_edit(ctx, pictures: list[tuple[str, object, str]]) -> list[dict]:
    """A second pair of eyes on machine-made pictures, eight at a time so each look has room."""
    async def call():
        import asyncio
        done = await asyncio.gather(*(look(pictures[k:k + 8]) for k in range(0, len(pictures), 8)), return_exceptions=True)
        if pictures and all(isinstance(d, BaseException) for d in done):
            raise done[0]
        return [r for d in done if isinstance(d, list) for r in d][:5]

    async def look(pictures):
        v = await llm.ask_json(
            ctx.job, "Picture Editor", "maker",
            "You are a magazine picture editor checking machine-made photographs before print. Reject a picture only for a fault a reader would notice: wrong anatomy or odd poses (people holding hands by accident, extra fingers), impossible or meaningless objects, "
            "physically absurd light or matter, garbled lettering, a subject that contradicts its brief, or being nearly the same picture as another one (reject the weaker twin). "
            "For each rejection write a new brief that avoids the problem: simpler subject, clearly different from every other picture, one sentence, no text, no close-up hands, no screens.",
            "Pictures in order: " + json.dumps([{"id": i, "brief": b[:220]} for i, _, b in pictures], ensure_ascii=False) + '\nReturn {"reject": [{"id": "", "why": "under 12 words", "brief": "", "alt": "plain description under 110 characters"}]}. Worst first, at most 5. Empty list if all are sound.',
            images=[llm.image_block(p, 520) for _, p, _ in pictures], max_tokens=1500 + 250 * len(pictures), effort="low")
        ids = {i for i, _, _ in pictures}
        return [{k: str(r.get(k, "")) for k in ("id", "why", "brief", "alt")} for r in v.get("reject", []) if r.get("id") in ids]

    return await run(ctx, "Picture Editor", "Checking every picture for faults", call, lambda: [])


async def alt_texts(ctx, pictures: list[tuple[str, object, str]]) -> dict:
    """Vision alt text, written from the actual picture."""
    async def batch(rows):
        v = await llm.ask_json(
            ctx.job, "Tech-SEO Fixer", "bulk",
            "Write alt text: one plain sentence under 120 characters describing what is visible. Do not start with 'image of'. Never guess names or identities of people.",
            "Pictures in order: " + json.dumps([{"id": i, "context": str(c)[:200]} for i, _, c in rows]) + '\nReturn {"alts": {"id": "text"}}',
            images=[llm.image_block(p, 420) for _, p, _ in rows], max_tokens=1500 + 160 * len(rows), effort="low")
        return {k: str(t)[:160] for k, t in v.get("alts", {}).items() if k in {i for i, _, _ in rows}}

    async def call():
        # Eight pictures a request, all requests at once: no reply runs out of room, and a slow one does not hold the rest.
        import asyncio
        rows = [r for r in pictures if Path(r[1]).exists()]
        done = await asyncio.gather(*(batch(rows[k:k + 8]) for k in range(0, len(rows), 8)), return_exceptions=True)
        out = {k: v for d in done if isinstance(d, dict) for k, v in d.items()}
        if rows and not out:
            raise next((d for d in done if isinstance(d, BaseException)), llm.ModelError("no descriptions came back"))
        return out

    return await run(ctx, "Tech-SEO Fixer", "Describing pictures for screen readers", call, lambda: {})


async def bespoke(ctx, brief_: dict, strategy: dict, direction: dict, facts: dict, tone_css: str, images: list[dict]) -> dict:
    async def call():
        def check(v):
            assert_keys(v, "html", "css")
            return v

        return await llm.ask_json(
            ctx.job, "CSS Styling Director", "director" if ctx.tier["director"] else "maker",
            copy_rules(ctx) + "\nYou are a CSS art director. Write ONE unforgettable section that could only belong to this brand: a composed typographic or graphic moment, not another card grid. "
            "Use CSS grid, layered type, clip-path, masks, gradients, blend modes and pure-CSS scroll-driven animation (inside @supports and prefers-reduced-motion: no-preference; animate only transform, opacity, clip-path). "
            "It must work from 320px to 1920px with no horizontal overflow, use rem/clamp sizes, keep body text at 1rem or larger, and pass AA contrast.\n"
            "Rules: one root <section class=\"s bx\" data-tone=\"base|tint|accent|second|deep\">; plain HTML elements, inline <svg> allowed; no script, style attributes, iframes, external URLs, event handlers or ids. "
            "Headings start at <h2>. Pictures: <wf-pic id=\"a1\"></wf-pic> from the list only. Links: <a class=\"btn primary\" href=\"/contact/\">. "
            "CSS: write plain rules whose selectors all begin with .bx; colours only via the variables given; keyframe names start with bx-; under 6 KB.",
            f"{kit(ctx)}BRAND {brief_['brand']} ({brief_['category']}). PROMISE {strategy['promise']}. OFFER {brief_['offer']}\nDIRECTION {json.dumps({k: direction[k] for k in ('name', 'idea', 'fonts', 'look', 'scale') if k in direction})}\n"
            f"CONFIRMED FACTS {json.dumps(facts, ensure_ascii=False)}\nVARIABLES --bg --fg --mut --line --card --acc --on (text on acc) --acctext --pop --pop2 (set by data-tone), --f-display --f-text --w-display --track --r --rm --gap --gutter --space --max --t-00 --t-0 --t-1 --t-2 --t-3 --t-l --ease. "
            f"Utility classes: wrap, h1, h2, h3, lede, eyebrow, btn primary|ghost|text. TONES {tone_css}\nPICTURES {json.dumps(images)}\n"
            'Return {"html": "", "css": "", "idea": "one sentence"}', max_tokens=9000, effort="medium", check=check)

    return await run(ctx, "CSS Styling Director", "Composing a signature section", call, lambda: {})


# ---- review -----------------------------------------------------------------------------------
async def critique(ctx, site_outline: list[dict], direction: dict, strategy: dict, shots: list) -> dict:
    async def call():
        def check(v):
            assert_keys(v, "scores", "fixes")
            return v

        return await llm.ask_json(
            ctx.job, "Visual Reviewer", "reviewer" if ctx.tier["director"] else "maker",
            "You are a design director reviewing a build you did not make. Judge it against the direction and against the best sites in the world. Be specific and unsentimental. "
            "Only propose fixes from the allowed operations, at most 8, and only where they clearly improve the page.",
            f"DIRECTION {json.dumps({k: direction.get(k) for k in ('name', 'idea', 'look', 'palette', 'fonts')})}\nPROMISE {strategy['promise']}\nHOME SECTIONS {json.dumps(site_outline, ensure_ascii=False)[:6000]}\n"
            "The pictures are the home page: desktop top to bottom, then mobile.\n"
            "OPERATIONS: {\"op\":\"tone\",\"id\":\"\",\"tone\":\"base|tint|accent|second|deep\"} · {\"op\":\"move\",\"id\":\"\",\"after\":\"id\"} · {\"op\":\"remove\",\"id\":\"\"} · "
            "{\"op\":\"text\",\"id\":\"\",\"field\":\"title|intro|eyebrow|quote|body\",\"value\":\"\"} · {\"op\":\"look\",\"key\":\"" + "|".join(tokens.PERSONALITY) + "\",\"value\":\"\"} · "
            "{\"op\":\"scale\",\"value\":\"quiet|measured|confident|dramatic\"} · {\"op\":\"weight\",\"value\":300-900}\n"
            'Return {"scores": {"impact": 0-100, "hierarchy": 0-100, "typography": 0-100, "colour": 0-100, "spacing": 0-100, "originality": 0-100, "brand_fit": 0-100}, '
            '"verdict": "two sentences", "fixes": [{"op": "...", "why": ""}]}',
            images=[llm.image_block(p, 1000) for p in shots], max_tokens=5000, effort="medium", check=check)

    return await run(ctx, "Visual Reviewer", "Reviewing the design with fresh eyes", call,
                     lambda: {"scores": {}, "verdict": "Not reviewed by a model on this run.", "fixes": []})


async def pick_variant(ctx, direction: dict, strategy: dict, shots: list, labels: list[str]) -> dict:
    async def call():
        v = await llm.ask_json(
            ctx.job, "Visual Reviewer", "maker",
            "You are a design director choosing between openings for a home page. Judge impact, clarity within three seconds, fit with the direction, and how well the first screen leads to the action.",
            f"DIRECTION {direction['name']}: {direction['idea']}\nPROMISE {strategy['promise']}\nOPTIONS in picture order: {labels}\nReturn {{\"best\": index, \"why\": \"one sentence\", \"scores\": [0-100 each]}}",
            images=[llm.image_block(p, 900) for p in shots], max_tokens=1800, effort="low")
        v["best"] = int(v.get("best", 0)) if int(v.get("best", 0)) in range(len(labels)) else 0
        return v

    return await run(ctx, "Visual Reviewer", "Choosing the strongest opening", call, lambda: {"best": 0, "why": "The direction's own hero was kept.", "scores": []})


async def edit(ctx, request: str, outline: list[dict], direction: dict, facts: dict) -> dict:
    """A change request in plain words, turned into structured operations on the SIR."""
    async def call():
        return await llm.ask_json(
            ctx.job, "Code Optimiser Manager", "maker", copy_rules(ctx) + "\nYou turn a client's change request into the smallest set of operations on a site document. Never do more than asked.",
            f"CONFIRMED FACTS {json.dumps(facts, ensure_ascii=False)}\nSITE {json.dumps(outline, ensure_ascii=False)[:40000]}\nDIRECTION {json.dumps({k: direction.get(k) for k in ('palette', 'fonts', 'look', 'scale', 'weight', 'art')})}\n"
            f"SECTION MENU\n{library.menu(True, is_store(ctx))}\nFONTS {list(fonts.SHELF)}\nREQUEST FROM THE CLIENT: {request}\n"
            "OPERATIONS: {\"op\":\"content\",\"page\":\"id\",\"id\":\"section id\",\"content\":{complete new content for that section}} · {\"op\":\"tone\",\"page\",\"id\",\"tone\"} · {\"op\":\"remove\",\"page\",\"id\"} · "
            "{\"op\":\"move\",\"page\",\"id\",\"after\":\"section id\"} · {\"op\":\"add\",\"page\",\"after\":\"section id\",\"type\",\"tone\",\"content\"} · {\"op\":\"swap\",\"page\",\"id\",\"type\",\"content\"} · "
            "{\"op\":\"palette\",\"values\":{bg|ink|accent|second|deep|tint: hex}} · {\"op\":\"fonts\",\"display\",\"text\"} · {\"op\":\"look\",\"key\",\"value\"} · {\"op\":\"scale\",\"value\"} · {\"op\":\"weight\",\"value\"} · "
            "{\"op\":\"meta\",\"page\",\"title\",\"description\"} · {\"op\":\"image\",\"id\":\"asset id\",\"brief\":\"new picture brief\"}\n"
            'Keep existing image ids (a1, a2) in content unless the picture should change. If the request needs a fact nobody confirmed, or cannot be done, use no operations and explain. '
            'Return {"reply": "one or two sentences to the client", "ops": []}', max_tokens=8000, effort="low")

    return await run(ctx, "Code Optimiser Manager", "Making your change", call,
                     lambda: {"reply": "Plain-language edits need a model key in Settings. You can still edit any text directly on the page list.", "ops": []})


def contrast_note(direction: dict) -> str:
    t = color.tones(direction["palette"])
    return json.dumps({k: {"bg": v["bg"], "fg": v["fg"], "acc": v["acc"]} for k, v in t.items()})


def slugify(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-") or "page"
