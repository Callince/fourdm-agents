"""Structured edits on the SIR. Reviewers, repair and plain-language edits all go through here."""
from __future__ import annotations

import re

import tinycss2
from bs4 import BeautifulSoup

from . import fonts, library, tokens, vector
from .sir import Section, Site, adopt_images

TEXT_FIELDS = {"title", "intro", "eyebrow", "quote", "body", "caption"}
TAGS = {"section", "div", "header", "h1", "h2", "h3", "h4", "p", "span", "em", "strong", "b", "i", "ul", "ol", "li", "dl", "dt", "dd", "figure", "figcaption", "blockquote", "a", "br", "hr", "wf-pic",
        "svg", "path", "circle", "rect", "line", "g", "ellipse", "polygon", "polyline", "defs", "lineargradient", "radialgradient", "stop", "clippath", "mask", "pattern", "use", "text", "tspan", "textpath", "time", "small", "article", "aside"}
ATTRS = {"class", "data-tone", "data-reveal", "href", "aria-hidden", "aria-label", "role", "viewbox", "fill", "stroke", "stroke-width", "d", "cx", "cy", "r", "rx", "ry", "x", "y", "x1", "y1", "x2", "y2", "width", "height",
         "points", "transform", "opacity", "offset", "stop-color", "gradientunits", "gradienttransform", "id", "preserveaspectratio", "stroke-linecap", "stroke-linejoin", "stroke-dasharray", "clip-path", "mask", "text-anchor", "datetime", "focusable", "patternunits"}


def find(site: Site, sid: str, page: str = ""):
    for p in site.pages:
        if page and p.id != page:
            continue
        for n, s in enumerate(p.sections):
            if s.id == sid:
                return p, n, s
    return None, -1, None


LEGAL_IDS = ("privacy", "terms", "accessibility", "credits")


def apply(site: Site, op: dict) -> str:
    """Apply one operation. Returns a short description, or '' when it was refused."""
    try:
        return _apply(site, op)
    except (TypeError, ValueError, KeyError, AttributeError):  # a model may send any shape
        return ""


def _apply(site: Site, op: dict) -> str:
    kind = op.get("op")
    page, n, section = find(site, str(op.get("id", "")), str(op.get("page", "")))
    if (page is not None and page.id in LEGAL_IDS) or str(op.get("page", "")) in LEGAL_IDS:
        return ""  # legal wording is changed by a person with counsel, never by an instruction
    d = site.direction
    if kind == "tone" and section and op.get("tone") in library.TONES:
        section.tone = op["tone"]
        if section.type == "bespoke":
            section.content["html"] = re.sub(r'data-tone="\w+"', f'data-tone="{op["tone"]}"', section.content["html"], count=1)
        return f"{section.type} tone set to {op['tone']}"
    if kind == "remove" and section and n > 0 and len(page.sections) > 2 and section.type != "contact":
        page.sections.pop(n)
        return f"removed {section.type}"
    if kind == "move" and section and n > 0:
        after = next((i for i, s in enumerate(page.sections) if s.id == op.get("after")), None)
        if after is not None and after != n:
            page.sections.pop(n)
            page.sections.insert(after + (1 if after < n else 0), section)
            return f"moved {section.type}"
    if kind == "text" and section and op.get("field") in TEXT_FIELDS and op.get("field") in section.content and op.get("value"):
        section.content[op["field"]] = str(op["value"])[:600]
        return f"rewrote {section.type} {op['field']}"
    if kind in ("content", "swap") and section:
        new_type = op.get("type") if kind == "swap" and op.get("type") in library.SECTIONS else section.type
        if library.SECTIONS[new_type].get("internal") or bool(library.SECTIONS[new_type].get("hero")) != bool(library.SECTIONS[section.type].get("hero")):
            return ""
        problems: list[str] = []
        fresh = library.clean(new_type, {**(section.content if new_type == section.type else {}), **(op.get("content") or {})}, problems)
        if section.type == "contact":
            fresh["form"] = section.content.get("form", {})
        candidate = Section(id=section.id, type=new_type, tone=section.tone, content=adopt_images(site, fresh))
        from .agents.think import complete
        if not complete({"type": new_type, "content": candidate.content}):
            return ""
        page.sections[n] = candidate
        return f"updated {new_type}"
    if kind == "add" and op.get("type") in library.SECTIONS and not library.SECTIONS[op["type"]].get("hero") and not library.SECTIONS[op["type"]].get("internal"):
        target = site.page(str(op.get("page", "home")))
        if target:
            fresh = adopt_images(site, library.clean(op["type"], op.get("content") or {}, []))
            from .agents.think import complete
            if complete({"type": op["type"], "content": fresh}):
                at = next((i for i, s in enumerate(target.sections) if s.id == op.get("after")), len(target.sections) - 2) + 1
                tone = op.get("tone") if op.get("tone") in library.TONES else "base"
                target.sections.insert(max(1, at), Section(id=unique(site, op["type"]), type=op["type"], tone=tone, content=fresh))
                return f"added {op['type']}"
    if kind == "look" and op.get("key") in tokens.PERSONALITY and op.get("value") in tokens.PERSONALITY[op["key"]]:
        d["look"][op["key"]] = op["value"]
        return f"{op['key']} set to {op['value']}"
    if kind == "scale" and op.get("value") in tokens.RATIOS:
        d["scale"] = op["value"]
        return f"type scale set to {op['value']}"
    if kind == "weight":
        d["weight"] = op.get("value")
        tokens.normalise(d)
        return f"display weight set to {d['weight']}"
    if kind == "palette" and isinstance(op.get("values"), dict):
        d["palette"].update({k: v for k, v in op["values"].items() if k in ("bg", "ink", "accent", "second", "deep", "tint") and re.match(r"^#[0-9a-fA-F]{6}$", str(v))})
        tokens.normalise(d)
        return "palette updated"
    if kind == "fonts":
        for role in ("display", "text"):
            if op.get(role):
                d["fonts"][role] = fonts.known(op[role], role)
        return "type updated"
    if kind == "art" and op.get("value") in vector.STYLES:
        d["art"] = op["value"]
        return f"artwork set to {op['value']}"
    if kind == "meta":
        target = site.page(str(op.get("page", "")))
        if target:
            target.title = str(op.get("title") or target.title)[:65]
            target.description = str(op.get("description") or target.description)[:160]
            return f"{target.label} title and description updated"
    if kind == "image" and op.get("id") in site.assets and op.get("brief"):
        asset = site.assets[op["id"]]
        asset.brief, asset.media, asset.origin = str(op["brief"])[:400], {}, "pending"
        return "picture brief changed"
    return ""


def replace_line(site: Site, find_text: str, new: str) -> int:
    """Exact-match text replacement through the whole SIR, including titles and descriptions."""
    hits = 0

    def walk(value):
        nonlocal hits
        if isinstance(value, dict):
            return {k: (v if k in ("href", "icon", "image", "art") else walk(v)) for k, v in value.items()}
        if isinstance(value, list):
            return [walk(v) for v in value]
        if isinstance(value, str) and (value == find_text or (len(find_text.split()) > 3 and find_text in value)):
            hits += 1
            return value.replace(find_text, new)
        return value

    for p in site.pages:
        for s in p.sections:
            if s.type == "bespoke" and (done := replace_in_html(s, find_text, new)):
                hits += done
    if site.footer_line == find_text:
        site.footer_line, hits = new[:60], hits + 1
    if site.cta.get("label") == find_text:
        site.cta["label"], hits = new[:24], hits + 1
    for p in site.pages:
        if find_text in p.description:
            p.description, hits = p.description.replace(find_text, new), hits + 1
        if find_text in p.title:
            p.title, hits = p.title.replace(find_text, new), hits + 1
        for s in p.sections:
            s.content = walk(s.content)
    return hits


def replace_in_html(section: Section, old: str, new: str) -> int:
    """Change one sentence inside a composed section. An empty `new` takes its element out."""
    soup = BeautifulSoup(section.content.get("html", ""), "html.parser")
    flat = lambda t: re.sub(r"\s+", " ", t).strip()
    for el in soup.find_all(["p", "li", "h2", "h3", "h4", "figcaption", "blockquote", "text", "dd", "dt", "span"]):
        if flat(el.get_text(" ", strip=True)) == flat(old) and not el.find(["p", "li", "h2", "h3", "img"]):
            if new:
                el.string = new
            else:
                el.decompose()
            section.content["html"] = str(soup)
            return 1
    return 0


def copy_units(site: Site, skip: tuple = ()) -> list[dict]:
    """Every visible statement with the heading it sits under, including page titles, descriptions and button labels."""
    out: list[dict] = []

    def walk(value, heading: str, page: str):
        if isinstance(value, dict):
            if set(value) == {"label", "href"}:
                if len(value["label"].split()) > 1:
                    out.append({"line": value["label"], "heading": heading, "page": page, "kind": "button"})
                return
            own = str(value.get("title") or value.get("q") or value.get("label") or heading)
            for k, v in value.items():
                if k in ("href", "icon", "image", "image2", "image3", "art", "form", "html", "css", "cta", "cta2", "link") and not isinstance(v, dict):
                    continue
                if k in ("form",):
                    continue
                walk(v, "" if v == own else own, page)
        elif isinstance(value, list):
            for v in value:
                walk(v, heading, page)
        elif isinstance(value, str) and len(value.split()) > 3:
            out.append({"line": value, "heading": heading, "page": page, "kind": "text"})

    for p in site.pages:
        if p.id in skip:
            continue
        out += [{"line": p.title, "heading": "", "page": p.id, "kind": "page title"}, {"line": p.description, "heading": p.title, "page": p.id, "kind": "page description"}]
        for s in p.sections:
            if s.type == "bespoke":
                out += [{"line": line, "heading": "", "page": p.id, "kind": "signature"} for line in signature_lines(s)]
            walk(s.content, "", p.id)
    if len(site.footer_line.split()) > 2:
        out.append({"line": site.footer_line, "heading": "", "page": "", "kind": "footer"})
    if site.cta.get("label") and len(site.cta["label"].split()) > 1:
        out.append({"line": site.cta["label"], "heading": "main button", "page": "", "kind": "button"})
    seen, unique_rows = set(), []
    for row in out:
        if row["line"] not in seen:
            seen.add(row["line"])
            unique_rows.append(row)
    return unique_rows


def signature_lines(section: Section) -> list[str]:
    """The visible sentences of a one-off section, so they are audited like any other copy."""
    soup = BeautifulSoup(section.content.get("html", ""), "lxml")
    lines = [re.sub(r"\s+", " ", el.get_text(" ", strip=True)).strip() for el in soup.find_all(["p", "li", "h2", "h3", "h4", "figcaption", "blockquote", "text", "dd", "dt"]) if not el.find(["p", "li", "h2", "h3"])]
    return [t for t in lines if len(t.split()) > 3]


NUMBERS = ("one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten")
COUNTED = r"steps|parts|stages|things|ways|questions|reasons|points|layers|pieces|rules|chapters|moments|options|services|products"


def recount(text: str, n: int) -> str:
    """'Four steps' above five items becomes 'Five steps'."""
    def fix(m):
        word = NUMBERS[n - 1] if not m[1].isdigit() else str(n)
        return (word.capitalize() if m[1][0].isupper() else word) + m[2] + m[3]
    return re.sub(rf"\b({'|'.join(NUMBERS[1:])}|[2-9])(\s+(?:\w+\s+)?)({COUNTED})\b", fix, text, flags=re.I) if 1 < n <= len(NUMBERS) else text


def drop_line(site: Site, line: str) -> bool:
    """Last resort for a line that cannot be made true: remove the item or the optional field that holds it."""
    if site.footer_line == line:
        site.footer_line = site.tagline or site.brand
        return True
    for p in site.pages:
        for s in p.sections:
            if s.type == "bespoke":
                if replace_in_html(s, line, ""):
                    return True
                continue
            fields = library.SECTIONS[s.type]["fields"]
            for key, value in list(s.content.items()):
                if isinstance(value, list):
                    rest = [i for i in value if not (isinstance(i, dict) and any(v == line for v in i.values()))]
                    spec = fields.get(key) or fields.get(f"{key}?") or {}
                    if len(rest) < len(value) and len(rest) >= max(2, spec.get("min", 2) if isinstance(spec, dict) else 2):
                        s.content[key] = rest
                        return True
                    # A section that tells part of the story is never deleted for one line: that line is rewritten instead.
                elif value == line and f"{key}?" in fields:
                    s.content[key] = ""
                    return True
    return False


def prove_stats(site: Site, proof: str) -> int:
    """Figures appear only when their number is in the confirmed proof. Anything else is removed."""
    known, gone = set(re.findall(r"\d+", proof.replace(",", ""))), 0
    for p in site.pages:
        for s in list(p.sections):
            if s.type != "stats":
                continue
            items = s.content.get("items") or []
            keep = [i for i in items if (n := set(re.findall(r"\d+", str(i.get("value", "")).replace(",", "")))) and n <= known]
            gone += len(items) - len(keep)
            s.content["items"] = keep
            if len(keep) < 2:
                p.sections.remove(s)
    return gone


LOUD = ("accent", "second", "deep")
EMPHASIS = {"title", "body"}  # the only section fields whose *marks* are drawn


def tidy(site: Site) -> None:
    """Buttons go where their words say, counts match what follows, and no marks are left unrendered."""
    asks = re.compile(r"^(make an? enquiry|send an? enquiry|enquire|ask|contact|request|talk to)\b", re.I)

    def walk(value):
        if isinstance(value, dict):
            if set(value) == {"label", "href"} and asks.match(value["label"]) and value["href"].startswith("/"):
                value["href"] = "/contact/"
            for v in value.values():
                walk(v)
        elif isinstance(value, list):
            for v in value:
                walk(v)

    def plain(value):
        if isinstance(value, dict):
            return {k: (v if k in ("href", "icon", "image", "image2", "image3", "art", "html", "css") else plain(v)) for k, v in value.items()}
        if isinstance(value, list):
            return [plain(v) for v in value]
        return re.sub(r"\*+([^*\n]+?)\*+", r"\1", value) if isinstance(value, str) else value

    for p in site.pages:
        p.title = re.sub(r"[\s|:,-]+$", "", plain(p.title))
        p.description = plain(p.description)
        for s in p.sections:
            walk(s.content)
            if s.type == "bespoke":
                continue
            s.content = {k: (v if k in EMPHASIS else plain({k: v})[k]) for k, v in s.content.items()}
            items = s.content.get("items")
            if isinstance(items, list):
                for key in ("eyebrow", "title", "intro"):
                    if isinstance(s.content.get(key), str):
                        s.content[key] = recount(s.content[key], len(items))
            if s.type in ("faq", "compare", "contact", "article") and s.tone in LOUD:
                s.tone = "tint"
        for a, b in zip(p.sections, p.sections[1:]):
            if a.tone == b.tone == "tint" and b.type in ("faq", "compare"):
                b.tone = "base"
    if site.cta.get("label") and asks.match(site.cta["label"]):
        site.cta["href"] = "/contact/"


def retitle(site: Site, line: str, heading: str) -> bool:
    """Give the item that holds this line a heading that fits it."""
    done = False

    def walk(value):
        nonlocal done
        if isinstance(value, dict):
            key = next((k for k in ("title", "q", "label") if value.get(k)), "")
            if key and line in value.values() and value[key] != line:
                value[key], done = heading[:110 if key == "q" else 60], True
            for v in value.values():
                walk(v)
        elif isinstance(value, list):
            for v in value:
                walk(v)

    for p in site.pages:
        for s in p.sections:
            for v in s.content.values():
                if isinstance(v, list):
                    walk(v)
    return done


def unique(site: Site, base: str) -> str:
    ids = {s.id for p in site.pages for s in p.sections}
    n = 1
    while f"{base}-{n}" in ids:
        n += 1
    return f"{base}-{n}"


def strip_bespoke(site: Site, sid: str) -> None:
    """Take one composed section's rules out, whole rule by whole rule."""
    mine = re.compile(rf"#{re.escape(sid)}(?![\w-])|@keyframes\s+{re.escape(sid)}-")
    rules = tinycss2.parse_stylesheet(site.bespoke_css, skip_comments=True, skip_whitespace=True)
    site.bespoke_css = "\n".join(t for t in (tinycss2.serialize([r]) for r in rules) if not mine.search(t))


# ---- bespoke sections: model-written HTML and CSS, admitted only through this filter ----------------
# Tags a model may reach for that mean nothing dangerous: kept as plain containers instead of refusing the whole section.
INLINE = {"mark", "abbr", "cite", "code", "sup", "sub", "u", "s", "q", "kbd", "var", "data", "bdi", "bdo", "ins", "del", "label", "wbr", "font", "center"}
DANGEROUS = {"script", "style", "iframe", "frame", "frameset", "object", "embed", "form", "input", "button", "select", "textarea", "option", "link", "meta", "base",
             "img", "picture", "source", "video", "audio", "track", "canvas", "template", "slot", "noscript", "foreignobject", "image", "animate", "set", "dialog", "portal", "math"}
# Every composed section meets the same floor the final checks measure: links big enough to tap, the main button tall enough.
SAFE_CSS = ("#S a:not(p a, dd a, li p a, :has(div, p, figure, h2, h3, h4, li, wf-pic, svg)){min-block-size:44px;display:inline-flex;align-items:center}"
            "#S a.btn.primary{min-block-size:46px}")


def admit_bespoke(site: Site, raw: dict, kit_for, opening: bool = False) -> Section:
    """Sanitise by allow-list; raise ValueError with the reason when it cannot be used."""
    html, css = str(raw.get("html", "")), str(raw.get("css", ""))
    if len(html) > 16_000 or len(css) > 9_000:
        raise ValueError("section is too large")
    soup = BeautifulSoup(html, "lxml")
    root = soup.select_one("section.bx")
    if root is None:
        raise ValueError("no section.bx root")
    tops = root.find_all("h1")
    if opening and not tops and root.find("h2"):
        root.find("h2").name = "h1"
    for extra in tops[1 if opening else 0:]:  # one <h1> on a page, and only in the opening
        extra.name = "h2"
    if opening and root.find("h1") is None:
        raise ValueError("the opening has no headline")
    for el in list(root.find_all(True)):  # a harmless tag is renamed and a dangerous one taken out: the section is mended, never thrown away
        if el.name in TAGS or el.parent is None:
            continue
        if el.name in DANGEROUS:
            el.decompose()
        else:
            el.name = "span" if el.name in INLINE else "div"
    for el in list(root.find_all(True)) + [root]:
        if el.name not in TAGS:
            raise ValueError(f"<{el.name}> is not allowed")
        for attr in list(el.attrs):
            value = " ".join(el[attr]) if isinstance(el[attr], list) else str(el[attr])
            if attr.lower() not in ATTRS or re.search(r"javascript:|url\(\s*['\"]?(https?:|//|data:)", value, re.I):
                del el[attr]
        if el.name == "wf-pic":
            el.attrs = {"id": el.get("id", "")}
        if el.name == "a":
            href = el.get("href", "/contact/")
            el["href"] = kit_for.href(href)
            el["data-event"] = "cta_primary" if {"btn", "primary"} <= set(el.get("class") or []) else "cta_secondary"
        if el.name == "svg" and not el.get("aria-hidden") and not el.get("role"):
            el["aria-hidden"] = "true"
            el["focusable"] = "false"
    tone = root.get("data-tone") if root.get("data-tone") in library.TONES else "base"
    root["data-tone"] = tone
    root["id"] = sid = unique(site, "signature")
    pictures = root.find_all("wf-pic")
    for pic in pictures:
        if pic.get("id") not in site.assets:
            raise ValueError("unknown picture id")
    if opening:
        if pictures:  # the first thing seen is loaded first
            pictures[0].attrs = {"id": pictures[0]["id"], "data-s": "100", "data-e": "1"}
        if root.select_one("a.btn.primary") is None and site.cta.get("label"):
            act = soup.new_tag("a", attrs={"class": "btn primary", "href": kit_for.href(site.cta.get("href", "/contact/")), "data-event": "cta_primary"})
            act.string = site.cta["label"]
            line = soup.new_tag("p", attrs={"class": "bx-act"})
            line.append(act)
            (root.find("h1").parent or root).append(line)
    markup = str(root)
    site.bespoke_css += "\n" + scope_css(css, sid) + "\n" + SAFE_CSS.replace("#S", f"#{sid}")
    return Section(id=sid, type="bespoke", tone=tone, content={"html": markup, "idea": str(raw.get("idea", ""))[:200]})


def scope_css(css: str, sid: str) -> str:
    """Every selector is pinned under the section's id; anything that could reach out of it is refused."""
    if re.search(r"@import|@font-face|expression\(|url\(\s*['\"]?(https?:|//|data:)|behavior:|position:\s*fixed|</", css, re.I):
        raise ValueError("stylesheet reaches outside the section")
    prefix = f"#{sid}"
    names = set(re.findall(r"@keyframes\s+([\w-]+)", css))

    def selectors(text: str) -> str:
        out = []
        for part in split(text):
            part = part.strip()
            out.append(re.sub(r"^\.bx(?![\w-])", prefix, part) if re.match(r"^\.bx(?![\w-])", part) else f"{prefix} {part}")
        return ",".join(out)

    def split(text: str) -> list[str]:
        out, depth, cur = [], 0, ""
        for ch in text:
            depth += (ch in "([") - (ch in ")]")
            if ch == "," and depth == 0:
                out.append(cur)
                cur = ""
            else:
                cur += ch
        return out + [cur]

    def walk(rules) -> str:
        out = []
        for rule in rules:
            if rule.type == "error":
                raise ValueError("stylesheet does not parse")
            if rule.type == "qualified-rule":
                out.append(f"{selectors(tinycss2.serialize(rule.prelude))}{{{tinycss2.serialize(rule.content)}}}")
            elif rule.type == "at-rule":
                name, prelude = rule.lower_at_keyword, tinycss2.serialize(rule.prelude)
                if name == "keyframes":
                    out.append(f"@keyframes {sid}-{prelude.strip()}{{{tinycss2.serialize(rule.content)}}}")
                elif name in ("media", "supports", "container") and rule.content is not None:
                    inner = tinycss2.parse_rule_list(rule.content, skip_comments=True, skip_whitespace=True)
                    out.append(f"@{name}{prelude}{{{walk(inner)}}}")
        return "\n".join(out)

    text = walk(tinycss2.parse_stylesheet(css, skip_comments=True, skip_whitespace=True))
    for name in names:
        text = re.sub(rf"(animation(?:-name)?\s*:[^;}}]*?)(?<![\w-]){re.escape(name)}(?![\w-])", rf"\1{sid}-{name}", text)
    return text


def outline(site: Site, page_id: str = "") -> list[dict]:
    return [{"page": p.id, "path": p.path, "title": p.title, "description": p.description,
             "sections": [{"id": s.id, "type": s.type, "tone": s.tone, "content": {k: v for k, v in s.content.items() if k not in ("html", "css")}} for s in p.sections]}
            for p in site.pages if (not page_id or p.id == page_id) and p.id not in ("privacy", "terms", "accessibility", "credits")]
