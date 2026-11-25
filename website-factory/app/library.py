"""The golden section library: what each section is for, and the content it accepts.

Field shorthand: "text:60" (max characters), "rich:600", "image:landscape|portrait|square", "link", "icon", "bool",
or {"list": {...fields}, "min": n, "max": n}. A trailing "?" marks an optional field.
"""
from __future__ import annotations

import re

HEAD = {"eyebrow?": "text:40", "title": "text:80", "intro?": "text:240"}

SECTIONS: dict[str, dict] = {
    # ---- heroes ---------------------------------------------------------------
    "hero-editorial": {"hero": True, "use": "Magazine-like opening: very large headline over an offset picture. Confident, cultured brands.",
        "fields": {"eyebrow?": "text:40", "title": "text:64", "intro": "text:200", "image": "image:landscape", "caption?": "text:80", "cta?": "link", "cta2?": "link"}},
    "hero-split": {"hero": True, "use": "Copy beside a tall framed picture. Clear, practical, strong for lead generation.",
        "fields": {"eyebrow?": "text:40", "title": "text:64", "intro": "text:220", "image": "image:portrait", "cta?": "link", "cta2?": "link", "points?": {"list": {"label": "text:40"}, "min": 2, "max": 3}}},
    "hero-cinema": {"hero": True, "use": "Full-bleed picture with the headline set low. Places, products and craft with strong photography.",
        "fields": {"eyebrow?": "text:40", "title": "text:56", "intro?": "text:180", "image": "image:landscape", "cta?": "link", "cta2?": "link"}},
    "hero-poster": {"hero": True, "use": "Colour-block poster with giant type and vector art. Bold, graphic, needs no photography.",
        "fields": {"eyebrow?": "text:40", "title": "text:44", "intro": "text:200", "cta?": "link", "cta2?": "link", "art": "art"}},
    "hero-collage": {"hero": True, "use": "Headline among three overlapping pictures. Warm, human, hospitality, food, community.",
        "fields": {"eyebrow?": "text:40", "title": "text:60", "intro": "text:200", "image": "image:portrait", "image2": "image:square", "image3": "image:landscape", "cta?": "link", "cta2?": "link"}},
    "hero-stage": {"hero": True, "use": "Centred headline above a wide stage picture that grows on scroll. Products, software, launches.",
        "fields": {"eyebrow?": "text:40", "title": "text:60", "intro": "text:200", "image": "image:landscape", "cta?": "link", "cta2?": "link"}},
    "page-hero": {"hero": True, "use": "Opening for inner pages.",
        "fields": {"eyebrow?": "text:40", "title": "text:64", "intro?": "text:220", "image?": "image:landscape"}},
    # ---- story ------------------------------------------------------------------
    "statement": {"use": "One big idea in large type. Use once, for the thing every visitor must remember.",
        "fields": {"eyebrow?": "text:40", "title": "text:240", "cta?": "link"}},
    "split": {"use": "Picture beside copy. Alternate sides by setting flip.",
        "fields": {**HEAD, "body": "rich:600", "image": "image:portrait", "flip?": "bool", "cta?": "link"}},
    "story": {"use": "Pinned picture while short chapters scroll past. Process, origin, how it works.",
        "fields": {**HEAD, "image": "image:portrait", "items": {"list": {"title": "text:50", "text": "text:220"}, "min": 3, "max": 5}}},
    "timeline": {"use": "Dated milestones. Only with confirmed dates.",
        "fields": {**HEAD, "items": {"list": {"label": "text:20", "title": "text:60", "text": "text:200"}, "min": 2, "max": 7}}},
    "steps": {"use": "Numbered process, three to five steps.",
        "fields": {**HEAD, "items": {"list": {"title": "text:44", "text": "text:180"}, "min": 3, "max": 5}}},
    # ---- offer ------------------------------------------------------------------
    "bento": {"use": "Mixed-size tiles for capabilities or range. Good second section. Give the first tile an image.",
        "fields": {**HEAD, "items": {"list": {"title": "text:44", "text": "text:150", "icon?": "icon", "image?": "image:square", "link?": "link"}, "min": 4, "max": 6}}},
    "cards": {"use": "Equal picture cards for services, products, rooms, courses.",
        "fields": {**HEAD, "items": {"list": {"title": "text:44", "text": "text:150", "image": "image:landscape", "link?": "link", "tag?": "text:24"}, "min": 3, "max": 6}}},
    "products": {"shop": True, "use": "The shop shelf: real products from the store's catalogue. Use once on the home page and as the main section of the shop page. Name products only from the offer, never prices.",
        "fields": {**HEAD, "items": {"list": {"title": "text:44", "text": "text:110", "image": "image:square", "link?": "link"}, "min": 3, "max": 8}, "cta?": "link"}},
    "index": {"use": "Large editorial list of services, one per row.",
        "fields": {**HEAD, "items": {"list": {"title": "text:50", "text": "text:170", "link?": "link"}, "min": 3, "max": 7}}},
    "features": {"use": "Icon and text grid for practical points.",
        "fields": {**HEAD, "items": {"list": {"title": "text:40", "text": "text:150", "icon": "icon"}, "min": 3, "max": 8}}},
    "rail": {"use": "Swipeable row of picture cards.",
        "fields": {**HEAD, "items": {"list": {"title": "text:44", "text": "text:120", "image": "image:portrait", "link?": "link"}, "min": 4, "max": 8}}},
    "gallery": {"use": "Picture wall with captions.",
        "fields": {**HEAD, "items": {"list": {"image": "image:square", "caption": "text:60"}, "min": 4, "max": 8}}},
    "compare": {"use": "Plain comparison table. colA is the alternative, colB is this business or the recommended option (colB is highlighted).",
        "fields": {**HEAD, "colA": "text:30", "colB": "text:30", "items": {"list": {"label": "text:50", "a": "text:60", "b": "text:60"}, "min": 3, "max": 8}}},
    # ---- proof --------------------------------------------------------------------
    "stats": {"use": "Confirmed numbers only. Skip when none are confirmed.",
        "fields": {**HEAD, "items": {"list": {"value": "text:14", "label": "text:60"}, "min": 2, "max": 4}}, "proof": True},
    "quote": {"use": "One confirmed testimonial with its real source. Skip when none is confirmed.",
        "fields": {"quote": "text:320", "name": "text:60", "role?": "text:80"}, "proof": True},
    # ---- action ---------------------------------------------------------------------
    "marquee": {"use": "Slow moving strip of short words from the offer. Decorative, at most one.",
        "fields": {"items": {"list": {"label": "text:30"}, "min": 4, "max": 8}}},
    "faq": {"use": "Real buyer questions with direct answers.",
        "fields": {**HEAD, "items": {"list": {"q": "text:110", "a": "text:420"}, "min": 3, "max": 8}}},
    "cta": {"use": "Closing call to action with one clear next step.",
        "fields": {"eyebrow?": "text:40", "title": "text:70", "intro?": "text:200", "cta": "link", "cta2?": "link"}},
    "contact": {"use": "Enquiry form beside contact details.",
        "fields": {**HEAD, "form": "form"}},
    "article": {"use": "Long-form text: policies, articles.",
        "fields": {"title?": "text:80", "body": "rich:9000"}},
    "bespoke": {"use": "A one-off section written by the CSS Styling Director.", "fields": {}, "internal": True},
}

INNER_ONLY = {"page-hero", "article"}
HOME_HEROES = [k for k, v in SECTIONS.items() if v.get("hero") and k != "page-hero"]
PHOTO_HEROES = {"hero-editorial", "hero-split", "hero-cinema", "hero-collage", "hero-stage"}

TONES = ("base", "tint", "accent", "second", "deep")


def menu(home: bool, store: bool = False) -> str:
    """Compact section menu for prompts."""
    lines = []
    for name, spec in SECTIONS.items():
        if spec.get("internal") or (spec.get("shop") and not store) or (home and name in INNER_ONLY):
            continue
        if not home and spec.get("hero") and name != "page-hero":
            continue
        lines.append(f"{name}: {spec['use']} FIELDS {describe(spec['fields'])}")
    return "\n".join(lines)


def describe(fields: dict) -> str:
    out = []
    for key, kind in fields.items():
        if isinstance(kind, dict):
            out.append(f"{key}:[{kind['min']}-{kind['max']} of {{{describe(kind['list'])}}}]")
        else:
            out.append(f"{key}:{kind}")
    return ", ".join(out)


def clean(kind: str, data: dict, problems: list[str], where: str = "") -> dict:
    """Keep only known fields, trim lengths, and report what is missing."""
    return _fields(SECTIONS[kind]["fields"], data or {}, problems, where or kind)


def _fields(fields: dict, data: dict, problems: list[str], where: str) -> dict:
    out = {}
    for raw_key, spec in fields.items():
        optional, key = raw_key.endswith("?"), raw_key.rstrip("?")
        value = data.get(key)
        if value in (None, "", [], {}):
            if not optional and spec not in ("bool",):
                problems.append(f"{where}.{key} missing")
            continue
        if isinstance(spec, dict):
            if not isinstance(value, list):
                problems.append(f"{where}.{key} must be a list")
                continue
            items = [_fields(spec["list"], v if isinstance(v, dict) else {}, problems, f"{where}.{key}[{n}]")
                     for n, v in enumerate(value[: spec["max"]])]
            if len(items) < spec["min"]:
                problems.append(f"{where}.{key} needs at least {spec['min']} items")
            out[key] = items
        elif spec.startswith("text:"):
            limit = int(spec.split(":")[1])
            text = " ".join(re.sub(r"</?[a-zA-Z][^>]*>", " ", str(value)).split())
            if len(text) > limit * 1.35:
                problems.append(f"{where}.{key} is {len(text)} characters, limit {limit}")
            out[key] = text
        elif spec.startswith("rich:"):
            out[key] = re.sub(r"[ \t]+", " ", re.sub(r"</?[a-zA-Z][^>]*>", "\n", str(value))).strip()
        elif spec.startswith("image:"):
            if isinstance(value, dict):
                out[key] = {"brief": str(value.get("brief", ""))[:400], "alt": str(value.get("alt", ""))[:160],
                            "shape": spec.split(":")[1]}
            else:
                out[key] = value if str(value).startswith("a") and str(value)[1:].isdigit() else \
                    {"brief": str(value)[:400], "alt": "", "shape": spec.split(":")[1]}
        elif spec == "link":
            if isinstance(value, dict) and value.get("label"):
                href = str(value.get("href") or "/contact/").strip()
                safe = re.match(r"^(/(?!/)|#|https://|mailto:|tel:)", href)
                out[key] = {"label": str(value["label"])[:40], "href": href if safe else "/contact/"}
            elif not optional:
                problems.append(f"{where}.{key} needs label and href")
        elif spec == "bool":
            out[key] = bool(value)
        else:
            out[key] = value
    return out
