"""Deterministic fallbacks. They use the client's own words and neutral phrasing, and never invent a fact."""
from __future__ import annotations

import re

from .. import legal

KEYWORDS = {"food": r"food|restaurant|cafe|dairy|spice|snack|bakery|sweet|cook|kitchen|pickle|coffee|tea|masala", "health": r"clinic|hospital|doctor|health|dental|yoga|therap|ayurved|pharma",
            "finance": r"loan|insurance|invest|finance|wealth|bank|tax|account", "education": r"school|college|course|coaching|learn|train|universit|academy", "technology": r"software|app\b|saas|platform|ai\b|cloud|data|tech",
            "hospitality": r"hotel|resort|stay|travel|tour|homestay|villa", "fashion": r"fashion|cloth|saree|apparel|wear|textile|jewel|cotton", "auto": r"car|bike|scooter|vehicle|auto|ev\b|motor",
            "property": r"real estate|apartment|architect|interior|builder|construction|home", "industry": r"manufactur|industrial|machine|steel|engineering|factory|pump", "beauty": r"beauty|skin|salon|spa|cosmetic|hair"}
LOOKS = [
    ({"bg": "#fffaf0", "ink": "#1f1a14", "accent": "#0f6b4f", "second": "#ff9e2c", "deep": "#0b2f25", "tint": "#e6f4e8"}, ("Fraunces", "Hanken Grotesk"), 560, "confident", "petals", "hero-collage",
     {"edge": "round", "texture": "grain", "button": "pill", "media": "arch", "rhythm": "airy", "motion": "lively", "header": "float", "divider": "curve"}, "Warm Table", "Rounded shapes, generous pictures and a garden palette make the brand feel close at hand."),
    ({"bg": "#f4f6ff", "ink": "#0e1330", "accent": "#2d3df0", "second": "#ffd53d", "deep": "#0c1140", "tint": "#e2e7ff"}, ("Bricolage Grotesque", "Instrument Sans"), 720, "dramatic", "bauhaus", "hero-poster",
     {"edge": "sharp", "texture": "grid", "button": "block", "media": "plain", "rhythm": "balanced", "motion": "lively", "header": "bar", "divider": "line"}, "Bright Signal", "Poster-scale type and block colour say one thing very clearly."),
    ({"bg": "#ffffff", "ink": "#20151a", "accent": "#a11d4a", "second": "#f4b6a6", "deep": "#2b0f1c", "tint": "#faeeea"}, ("Gloock", "Albert Sans"), 400, "confident", "contour", "hero-editorial",
     {"edge": "sharp", "texture": "none", "button": "underline", "media": "offset", "rhythm": "airy", "motion": "calm", "header": "split", "divider": "none"}, "Quiet Salon", "Editorial type and white space let the work speak."),
]


def brief(intake: dict, site: dict | None) -> dict:
    text = " ".join(intake["text"].split())
    page = (site or {}).get("pages") or []
    name = intake.get("brand") or (re.split(r"[|–—:-]", page[0]["title"])[0].strip() if page and page[0]["title"] else "")
    if not name:
        m = re.search(r"\b(?:called|named|for|we are|we're)\s+([A-Z][\w'&]*(?:\s+[A-Z][\w'&]*){0,3})", text) or re.match(r"([A-Z][\w'&]*(?:\s+[A-Z][\w'&]*){0,3})", text)
        name = m.group(1) if m else "Your brand"
    family = next((k for k, p in KEYWORDS.items() if re.search(p, text + " " + " ".join(p2["text"][:400] for p2 in page), re.I)), "services")
    offers = [h for p in page for h in p["headings"] if 4 < len(h) < 44][:6]
    if not offers:
        m = re.search(r"(?:sell|make|offer|provide|do|serve|build|design)s?\s+(.{4,140}?)(?:[.!]|$)", text, re.I)
        offers = [o.strip().capitalize() for o in re.split(r",| and |;", m.group(1)) if 2 < len(o.strip()) < 44][:6] if m else []
    offers = offers or [f"What {name} does"]
    sentence = re.split(r"(?<=[.!?])\s", text)[0][:160]
    return {"brand": name, "tagline": "", "category": sentence[:80], "family": family, "summary": text[:280], "offer": offers,
            "audience": [{"name": "First-time visitors", "needs": "A clear idea of what is offered", "question": "Is this for me?", "device": "mobile"},
                         {"name": "Ready to decide", "needs": "A quick way to get in touch", "question": "What happens next?", "device": "mobile"}],
            "objective": "lead", "objective_why": "An enquiry is the most common first step.", "kpis": ["Enquiries sent", "Calls started"],
            "personality": {"modern": 55, "warm": 60, "bold": 50, "playful": 35, "luxurious": 40}, "voice": ["clear", "plain", "warm"], "never": ["pushy"],
            "conventions": ["Clear offer", "Easy contact"], "stale": ["Stock handshakes"], "competitors": [], "leaders": [], "search_terms": offers[:6],
            "region": "IN", "locale": "en-IN", "facts": [], "images": f"Honest pictures of {offers[0].lower()} in natural light.",
            "contact": {"phone": ((site or {}).get("phones") or [""])[0], "email": ((site or {}).get("emails") or [""])[0], "address": "", "hours": ""}}


def directions(b: dict, design: dict | None, own: dict | None) -> dict:
    out = []
    for palette, pair, weight, scale, art, hero, look, name, idea in LOOKS:
        out.append({"name": name, "idea": idea, "why": f"It gives {b['brand']} a clear, memorable presence.", "feel": ["clear", "confident", "human"], "palette": dict(palette),
                    "fonts": {"display": pair[0], "text": pair[1]}, "weight": weight, "scale": scale, "tracking": -0.03, "art": art, "hero": hero, "look": dict(look),
                    "refs": [], "avoid": ["Generic stock imagery"], "image_style": "Natural light, close detail, honest settings.", "headline": b["tagline"] or b["offer"][0]})
    source = (design or {}).get("colors") or (own or {}).get("colors") or []
    strong = [c for c in source if _chroma(c) > 0.09]
    if strong:
        out[0]["palette"]["accent"] = strong[0]
        if len(strong) > 1:
            out[0]["palette"]["second"] = strong[1]
        out[0]["palette"].pop("deep"), out[0]["palette"].pop("tint")
    if design and design.get("families"):
        out[0]["fonts"]["display"] = design["families"][0]
    return {"promise": f"{b['brand']} is easy to understand and easy to reach", "codes_keep": b["conventions"], "codes_break": b["stale"],
            "journeys": ["Search to enquiry"], "directions": out, "recommended": 0}


def _chroma(value: str) -> float:
    from .. import color
    return float(color.parse(value)["chroma"])


def architecture(b: dict, direction: dict, facts: dict, max_pages: int) -> dict:
    offer = "Products" if b["objective"] == "commerce" else "Courses" if b["family"] == "education" else "Services"
    S = lambda t, j, tone="base": {"type": t, "job": j, "tone": tone}
    pages = [
        {"id": "home", "path": "/", "label": "Home", "purpose": "Say what this is and lead to the next step", "keyword": b["search_terms"][0] if b["search_terms"] else b["category"], "schema_type": "WebPage",
         "sections": [S(direction["hero"], "Open"), S("statement", "The promise"), S("bento", "The offer"), S("split", "About the brand", "tint"), S("steps", "How it works", "deep"), S("faq", "Answer doubts", "tint"), S("cta", "Invite")]},
        {"id": offer.lower(), "path": f"/{offer.lower()}/", "label": offer, "purpose": "Explain the offer", "keyword": b["category"], "schema_type": "CollectionPage",
         "sections": [S("page-hero", "Open"), S("index", "List the offer"), S("features", "Practical points", "accent"), S("cta", "Invite")]},
        {"id": "about", "path": "/about/", "label": "About", "purpose": "Show who is behind it", "keyword": f"about {b['brand']}", "schema_type": "AboutPage",
         "sections": [S("page-hero", "Open"), S("split", "Story"), S("features", "How we work", "tint"), S("cta", "Invite")]},
        {"id": "contact", "path": "/contact/", "label": "Contact", "purpose": "Get in touch", "keyword": f"contact {b['brand']}", "schema_type": "ContactPage", "sections": [S("page-hero", "Open"), S("contact", "Form")]},
    ]
    return {"pages": pages[:max_pages] if max_pages >= 4 else [pages[0], pages[-1]], "cta": {"label": "Get in touch", "href": "/contact/"}, "cta2": {"label": f"See {offer.lower()}", "href": f"/{offer.lower()}/"},
            "form": {"fields": [], "submit": "Send enquiry"}, "journeys": [{"segment": a["name"], "entry": "search", "path": ["home", offer.lower(), "contact"], "risk": "Unclear next step", "answer": "One primary action on every page"} for a in b["audience"]],
            "flows": [{"name": "Send an enquiry", "steps": ["home", "contact", "fill the form", "send"], "edge": ["Missing field", "Network failure", "Form not connected"]}]}


def copy(page: dict, b: dict, strategy: dict, direction: dict, plan: dict, facts: dict) -> dict:
    """Assemble plain copy from confirmed material only."""
    offers, cta, cta2 = b["offer"], plan["cta"], plan.get("cta2") or {}
    pic = lambda what: {"brief": f"{what}, {direction.get('image_style', 'natural light')}", "alt": what[:110]}
    item = lambda o: {"title": o[:44], "text": f"Ask us about {o.lower()} and we will explain how it works.", "icon": "circle-check", "image": pic(o), "link": {"label": "Ask about this", "href": "/contact/"}}
    offer_items = [item(o) for o in offers]
    while len(offer_items) < 4:
        extra = [("Clear answers", "Tell us what you need and we will reply in plain words."), ("Simple next steps", "We explain what happens next before you decide."), ("Easy to reach", "Use the form or the details on the contact page.")][len(offer_items) % 3]
        offer_items.append({"title": extra[0], "text": extra[1], "icon": "message-circle", "image": pic(offers[0]), "link": {"label": "Talk to us", "href": "/contact/"}})
    summary = b["summary"] or b["category"]
    head = direction.get("headline") or offers[0]
    steps = [{"title": "Tell us what you need", "text": "Send a short note with the details that matter to you."}, {"title": "We reply with options", "text": "You get a clear answer and a suggested next step."}, {"title": "You decide", "text": "Take your time. We are here for questions."}]
    qa = [{"q": f"What does {b['brand']} offer?", "a": summary[:300]}, {"q": "How do I get in touch?", "a": "Use the form on the contact page, or any of the contact details listed there."}, {"q": "What happens to my details?", "a": "They are used to answer your enquiry, as described in the privacy notice."}]
    made = {
        "statement": {"title": strategy["promise"]}, "bento": {"title": f"What {b['brand']} does", "items": [{k: v for k, v in o.items() if k != "image" or n == 0} for n, o in enumerate(offer_items[:5])]},
        "split": {"eyebrow": "About", "title": f"About {b['brand']}", "body": summary, "image": pic(offers[0]), "cta": {"label": "Read more", "href": "/about/"}},
        "steps": {"title": "How it works", "items": steps}, "faq": {"title": "Common questions", "items": qa}, "cta": {"title": f"Talk to {b['brand']}", "intro": "Send a note and we will get back to you.", "cta": cta, "cta2": cta2},
        "index": {"title": "In detail", "items": [{k: o[k] for k in ("title", "text", "link")} for o in offer_items[:6]]}, "cards": {"title": "The range", "items": offer_items[:6]},
        "features": {"title": "Good to know", "items": [{"title": s["title"], "text": s["text"], "icon": i} for s, i in zip(steps, ("message-circle", "list-checks", "circle-check"))]},
        "products": {"title": "The shop", "items": [{k: o[k] for k in ("title", "text", "image")} | {"text": f"See {o['title'].lower()} in the shop."[:110], "link": {"label": "See the shop", "href": "/shop/"}} for o in offer_items[:8]]}, "rail": {"title": "The range", "items": offer_items[:8]}, "story": {"title": "How it works", "image": pic(offers[0]), "items": steps}, "gallery": {"title": "A closer look", "items": [{"image": pic(o["title"]), "caption": o["title"]} for o in offer_items[:6]]},
        "marquee": {"items": [{"label": o["title"][:30]} for o in offer_items[:6]]}, "contact": {"title": "Send a note", "intro": "We read every message.", "form": plan.get("form") or {}},
        "page-hero": {"title": page["label"] if page["id"] != "contact" else "Talk to us", "intro": {"about": summary[:200], "contact": "Send a note, or use the details below."}.get(page["id"], page.get("purpose", ""))},
    }
    for hero in ("hero-editorial", "hero-split", "hero-cinema", "hero-poster", "hero-collage", "hero-stage"):
        made[hero] = {"title": head[:56], "intro": summary[:190], "image": pic(offers[0]), "image2": pic(offers[-1]), "image3": pic(b["brand"]), "art": direction.get("art"), "cta": cta, "cta2": cta2}
    sections = [{"type": s["type"], "content": made[s["type"]]} for s in page["sections"] if s["type"] in made]
    title = f"{b['brand']} {page['label'].lower()}" if page["id"] != "home" else f"{b['brand']}: {offers[0]}"
    return {"title": title[:58], "description": (summary + f" {page.get('purpose', '')}.")[:150], "sections": sections}


def rewrite(items: list[dict]) -> list[dict]:
    """Cut the offending words rather than guess at new ones."""
    out = []
    for item in items:
        text = item["find"]
        for pattern in (legal.SUPERLATIVES, legal.NUMBERS, legal.BANNED_STYLE, *legal.DARK_PATTERNS.values()):
            text = re.sub(pattern, "", text, flags=re.I)
        text = re.sub(r"\s+([.,;:])", r"\1", re.sub(r"\s{2,}", " ", text)).strip(" ,;-")
        if text and text != item["find"]:
            out.append({"find": item["find"], "replace": text})
    return out


def legal_pages(b: dict, facts: dict, analytics: bool, shop: bool = False) -> list[dict]:
    """Privacy, terms, accessibility and credits drafts. They state only what the built site actually does."""
    brand, mail = b["brand"], facts.get("email") or "the contact details on this site"
    cookies = ("We ask before using analytics cookies. If you say no, none are set. You can change your choice at any time from the link in the footer." if analytics
               else "This site does not set advertising or analytics cookies.")
    privacy = f"""## Who we are
{brand} decides how personal data from this website is used. To ask about your data, write to {mail}.

## What we collect
Only the details you choose to send through the enquiry form or by contacting us directly.

## Why we use it
To answer your enquiry. We ask for your consent on the form. We do not sell personal data.

## Your rights
Under the Digital Personal Data Protection Act, 2023 you can ask to see, correct, complete or erase your data, withdraw consent, nominate another person to act for you, and raise a grievance. If we do not resolve it, you can complain to the Data Protection Board of India. If you are in the EU or UK, you also have the rights given by the GDPR.

## How long we keep it
Only as long as needed to deal with your enquiry or as the law requires.

## Cookies
{cookies}

## Children
This site is not meant for collecting data from anyone under 18 without verifiable consent from a parent or guardian.

## Changes
We will post any change on this page."""
    if shop:
        privacy = privacy.replace("Only the details you choose to send through the enquiry form or by contacting us directly.", "When you order: your name, contact details, delivery and billing address, what you bought and how it was paid. Card details go to the payment provider and are never seen or kept by us. When you write to us: the details you choose to send. The shop runs on Shopify, which processes this data for us.")
        privacy = privacy.replace("To answer your enquiry. We ask for your consent on the form. We do not sell personal data.", "To take, deliver and support your order, to meet tax and consumer law, and to answer you. Marketing messages are sent only if you ask for them, and every one lets you stop. We do not sell personal data.")
        privacy = privacy.replace("Only as long as needed to deal with your enquiry or as the law requires.", "Order records are kept for as long as tax and consumer law require. Enquiries are kept only as long as needed to deal with them.")
        privacy = privacy.replace(cookies, "The shop uses cookies that it needs to work, such as remembering your cart. Others are used only where you allow them or the law does not ask for consent.")
    terms = f"""## Using this site
You may read and share pages for personal use. Text, pictures and design on this site belong to {brand} or are used with permission.

## Information
We try to keep information correct. Please confirm important details with us before you rely on them.

## Links
Links to other sites are for convenience. We do not control their content.

## Law
These terms follow the laws of India unless your local law gives you stronger protection."""
    if shop:
        terms = terms.replace("## Links", """## Orders
An order is accepted when we confirm it. Prices, taxes and delivery charges are shown before you pay. Returns, refunds, cancellations and delivery are covered by the policies linked at the foot of every page. If something is wrong with an order, write to """ + mail + """ and we will acknowledge your complaint and deal with it as consumer law requires.

## Links""")
    access = f"""## Our aim
We want everyone to be able to use this site. It is built to the Web Content Accessibility Guidelines 2.2, level AA.

## What we did
Pages work with a keyboard, respect reduced-motion settings, and keep text readable against its background. Automated checks ran before release.

## Tell us
If something is hard to use, write to {mail} and say which page and what happened."""
    credits = "## Type and icons\nFonts are used under the SIL Open Font Licence. Icons are from Lucide under the ISC Licence.\n\n## Pictures\n{pictures}"
    make = lambda i, label, body, title: {"id": i, "label": label, "title": title, "body": body}
    return [make("privacy", "Privacy", privacy, "Privacy notice"), make("terms", "Terms", terms, "Terms of use"),
            make("accessibility", "Accessibility", access, "Accessibility statement"), make("credits", "Credits", credits, "Credits and licences")]
