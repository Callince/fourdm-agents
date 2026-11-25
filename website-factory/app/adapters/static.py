"""Static adapter: the SIR as a finished, dependency-free website. Also powers every preview."""
from __future__ import annotations

import datetime as dt
import html
import json
import re
import shutil
from pathlib import Path
from urllib.parse import urljoin

import rcssmin
import rjsmin

from .. import config, fonts, tokens, vector
from ..sir import Page, Section, Site
from ..template import HtmlEmitter

STATIC = config.ROOT / "app/static"
ARROW = "arrow-right"


class Kit:
    """Renders the builtins (pictures, buttons, icons, forms, art) as plain HTML."""

    def __init__(self, site: Site, page: Page, media_base: str, prefix: str):
        self.site, self.page, self.base, self.prefix = site, page, media_base, prefix

    def href(self, target: str) -> str:
        target = str(target or "").strip()
        if target.startswith("#") or re.match(r"^(https://|mailto:|tel:)", target):
            return target
        if re.match(r"^[a-z][a-z0-9+.-]*:", target, re.I):
            return "#"
        path, _, frag = target.partition("#")
        known = {p.path for p in self.site.pages}
        path = "/" + path.strip("/") + "/" if path.strip("/") else "/"
        if path not in known:
            path = "/contact/" if "/contact/" in known else "/"
        return self.prefix + path.lstrip("/") + (f"#{frag}" if frag else "") or "./"

    def pic(self, aid, cls="", sizes="100vw", eager=False) -> str:
        asset = self.site.assets.get(aid) if isinstance(aid, str) else None
        if asset is None:
            return f'<span class="{cls}" aria-hidden="true"></span>'
        m = asset.media
        alt = html.escape(asset.alt, quote=True)
        if m.get("svg") and m.get("file"):
            # Drawings are a few KB: always loaded at once. A deferred drawing inside a hidden or scrolling part can stay unloaded for good.
            return f'<span class="{cls}"><img src="{self.base}{m["file"]}" width="{m["w"]}" height="{m["h"]}" alt="{alt}" decoding="async"></span>'
        if m.get("svg"):
            label = f' role="img" aria-label="{alt}"' if asset.alt else ' aria-hidden="true"'
            self.uses = getattr(self, "uses", 0) + 1  # the same drawing twice on a page must not repeat its ids
            drawing = re.sub(r'(id="|url\(#|href="#)([\w-]+)', lambda g: f"{g[1]}{g[2]}u{self.uses}", m["svg"]).replace("<svg ", f"<svg{label} ", 1)
            return f'<span class="{cls}">{drawing}</span>'
        if not m:
            style = vector.STYLES[int(asset.id[1:]) % len(vector.STYLES)] if not self.site.direction.get("art") else self.site.direction["art"]
            w, h = {"landscape": (1200, 800), "portrait": (800, 1000), "square": (900, 900)}[asset.shape]
            art = vector.svg(style, int(asset.id[1:]) * 37 + len(self.site.brand), w, h, title=asset.alt)
            return f'<span class="{cls}">{art}</span>'
        srcset = lambda ext: ", ".join(f"{self.base}{s['file']}.{ext} {s['w']}w" for s in m["sizes"])
        mid = next((s for s in m["sizes"] if s["w"] >= 800), m["sizes"][-1])
        load = 'fetchpriority="high" decoding="async"' if eager else 'decoding="async"' if self.site.exact.get("eager") else 'loading="lazy" decoding="async"'
        return (f'<picture class="{cls}"><source type="image/avif" srcset="{srcset("avif")}" sizes="{sizes}">'
                f'<img src="{self.base}{mid["file"]}.webp" srcset="{srcset("webp")}" sizes="{sizes}" width="{m["w"]}" '
                f'height="{m["h"]}" alt="{alt}" {load}></picture>')

    def btn(self, link: dict, kind: str) -> str:
        arrow = self.icon(ARROW) if kind != "ghost" else ""
        event = {"primary": "cta_primary", "ghost": "cta_secondary"}.get(kind, "link")
        target = self.href(link.get("href", "/"))
        return f'<a class="btn {kind}" href="{html.escape(target, quote=True)}" data-event="{event}">{html.escape(link["label"], quote=False)}{arrow}</a>'

    def icon(self, name: str) -> str:
        return vector.icon(name)

    def art(self, name, cls="") -> str:
        look, style = self.site.direction.get("look", {}), self.site.direction.get("art", "bauhaus")
        if name == "corner":
            svg = vector.corner(look.get("edge", "soft"))
        else:
            sizes = {"band": (900, 620), "panel": (700, 620)}
            w, h = sizes.get(name, (900, 1000))
            svg = vector.svg(name if name in vector.STYLES else style, sum(map(ord, self.site.brand + str(name))), w, h)
        return svg.replace("<svg ", f'<svg class="{cls}" ', 1)

    def form(self, spec, scope) -> str:
        spec = spec if isinstance(spec, dict) else {}
        fields = spec.get("fields") or DEFAULT_FIELDS
        sid = scope["s"]["id"]
        rows = []
        for f in fields[:8]:
            rows.append(field_html(f, sid))
        agree = html.escape(spec.get("consent") or consent_text(self.site), quote=False)
        privacy = self.href("/privacy/")
        endpoint = html.escape(self.site.form_endpoint, quote=True)
        return (f'<form class="form" method="post" action="{endpoint or "#"}" data-endpoint="{endpoint}" data-mail="{html.escape(self.site.email, quote=True)}">'
                + "".join(rows) +
                f'<p class="trap" aria-hidden="true"><label for="{sid}-website">Leave this empty</label><input id="{sid}-website" name="website" tabindex="-1" autocomplete="off"></p>'
                f'<div class="f full"><label class="agree" for="{sid}-agree"><input type="checkbox" id="{sid}-agree" name="consent" value="yes" required aria-describedby="{sid}-agree-err">'
                f'<span>{agree} <a href="{privacy}">Privacy notice</a></span></label><span class="err" id="{sid}-agree-err" role="alert"></span></div>'
                f'<div class="full"><button class="btn primary" type="submit" data-event="form_submit">{html.escape(spec.get("submit") or "Send enquiry")}{self.icon(ARROW)}</button></div>'
                '<p class="status full" role="status"></p></form>')


DEFAULT_FIELDS = [
    {"name": "name", "label": "Your name", "type": "text", "required": True},
    {"name": "phone", "label": "Phone", "type": "tel", "required": False},
    {"name": "email", "label": "Email", "type": "email", "required": True, "wide": True},
    {"name": "message", "label": "How can we help?", "type": "textarea", "required": True},
]
AUTOCOMPLETE = {"name": "name", "email": "email", "phone": "tel", "company": "organization", "city": "address-level2"}


def consent_text(site: Site) -> str:
    return f"I agree to {site.brand} using these details to answer my enquiry. I can withdraw this at any time."


def field_html(f: dict, sid: str) -> str:
    name = re.sub(r"[^a-z0-9_]", "", str(f.get("name", "field")).lower()) or "field"
    label, kind = html.escape(str(f.get("label", name.title()))), f.get("type", "text")
    need = " required" if f.get("required") else ""
    mark = "" if f.get("required") else ' <span class="opt">(optional)</span>'
    fid = f"{sid}-{name}"
    auto = f' autocomplete="{AUTOCOMPLETE[name]}"' if name in AUTOCOMPLETE else ""
    mode = {"tel": ' inputmode="tel"', "email": ' inputmode="email"', "number": ' inputmode="numeric"'}.get(kind, "")
    shared = f'id="{fid}" name="{name}" aria-describedby="{fid}-err"{need}{auto}'
    if kind == "textarea":
        control = f"<textarea {shared}></textarea>"
    elif kind == "select":
        options = "".join(f"<option>{html.escape(str(o))}</option>" for o in f.get("options", []))
        control = f'<select {shared}><option value="">Please choose</option>{options}</select>'
    else:
        safe_kind = kind if kind in ("text", "email", "tel", "number", "date", "url") else "text"
        control = f'<input type="{safe_kind}" {shared}{mode}>'
    wide = " full" if kind == "textarea" or f.get("wide") else ""
    return f'<div class="f{wide}"><label for="{fid}">{label}{mark}</label>{control}<span class="err" id="{fid}-err" role="alert"></span></div>'


def scope_for(site: Site, section: Section, page: Page | None = None) -> dict:
    digits = re.sub(r"[^\d+]", "", site.phone)
    return {"s": {**section.content, "tone": section.tone, "id": section.id},
            "site": {"brand": site.brand, "phone": site.phone, "phoneHref": f"tel:{digits}", "email": site.email,
                     "emailHref": f"mailto:{site.email}", "address": site.address, "hours": site.hours}}


def jsonld(site: Site, page: Page) -> list[dict]:
    base = site.url or "https://www.example.org"
    org: dict = {"@type": "LocalBusiness" if site.address else "Organization", "@id": f"{base}/#org", "name": site.brand, "url": base + "/"}
    for key, value in (("telephone", site.phone), ("email", site.email)):
        if value:
            org[key] = value
    if site.address:
        org["address"] = site.address.replace("\n", ", ")
    if site.social:
        org["sameAs"] = site.social
    url = urljoin(base + "/", page.path.lstrip("/"))
    graph = [org, {"@type": page.schema_type if page.schema_type in PAGE_TYPES else "WebPage", "@id": url + "#page", "url": url,
                   "name": page.title, "description": page.description, "inLanguage": site.locale, "about": {"@id": f"{base}/#org"}}]
    if page.path != "/":
        crumbs = [{"@type": "ListItem", "position": 1, "name": "Home", "item": base + "/"},
                  {"@type": "ListItem", "position": 2, "name": page.label, "item": url}]
        graph.append({"@type": "BreadcrumbList", "itemListElement": crumbs})
    for s in page.sections:
        if s.type == "faq":
            graph.append({"@type": "FAQPage", "mainEntity": [
                {"@type": "Question", "name": i["q"], "acceptedAnswer": {"@type": "Answer", "text": i["a"]}} for i in s.content.get("items", [])]})
    return [{"@context": "https://schema.org", "@graph": graph}]


PAGE_TYPES = {"WebPage", "AboutPage", "ContactPage", "CollectionPage", "FAQPage", "ItemPage"}


def safe_json(value) -> str:
    """JSON that cannot close its own script element."""
    return json.dumps(value, ensure_ascii=False).replace("<", "\\u003c")


def header(site: Site, page: Page, kit: Kit) -> str:
    logo = f'<img src="{kit.base}{site.logo}" alt="{html.escape(site.brand, quote=True)}" height="42">' if site.logo else html.escape(site.brand)
    links = "".join(f'<li><a href="{kit.href(p.path)}"{" aria-current=page" if p.id == page.id else ""}>{html.escape(p.label)}</a></li>'
                    for p in site.nav()[:6])
    cta = kit.btn(site.cta, "primary") if site.cta.get("label") else ""
    return (f'<a class="skip" href="#main">Skip to content</a><header class="site-head" data-tone="base"><div class="wrap">'
            f'<a class="brand" href="{kit.href("/")}">{logo}</a>'
            f'<button class="menu" type="button" aria-expanded="false" aria-controls="nav" aria-label="Menu">{kit.icon("menu").replace("<svg ", "<svg class=bars ", 1)}{kit.icon("x").replace("<svg ", "<svg class=x ", 1)}</button>'
            f'<nav class="nav" id="nav" aria-label="Main"><ul>{links}</ul>{cta}</nav></div></header>')


def footer(site: Site, page: Page, kit: Kit) -> str:
    legal_ids = {"privacy", "terms", "cookies", "accessibility", "credits"}
    pages = "".join(f'<li><a href="{kit.href(p.path)}">{html.escape(p.label)}</a></li>' for p in site.pages if p.id not in legal_ids)
    legal = "".join(f'<li><a href="{kit.href(p.path)}">{html.escape(p.label)}</a></li>' for p in site.pages if p.id in legal_ids)
    contact = []
    if site.phone:
        digits = re.sub(r"[^\d+]", "", site.phone)
        contact.append(f'<a href="tel:{digits}">{html.escape(site.phone)}</a>')
    if site.email:
        contact.append(f'<a href="mailto:{html.escape(site.email, quote=True)}">{html.escape(site.email)}</a>')
    if site.address:
        contact.append(f'<span>{html.escape(site.address)}</span>')
    reach = (f'<div><h2>Reach us</h2><address>{"".join(f"<div>{c}</div>" for c in contact)}</address></div>') if contact else "<div></div>"
    notice = f'<p class="notice">{html.escape(site.notice)}</p>' if site.notice else ""
    manage = '<li><button type="button" class="btn text" data-consent-open>Cookie choices</button></li>' if site.ga else ""
    fit = fonts.wordmark(site.direction.get("fonts", {}).get("display", ""), site.brand)
    return (f'<footer class="site-foot" data-tone="deep"><div class="wrap"><div class="cols"><p class="say">{html.escape(site.footer_line or site.tagline or site.brand)}</p>'
            f'<div><h2>Pages</h2><ul>{pages}</ul></div>{reach}</div>'
            f'<p class="giant giant-{fit}" aria-hidden="true">{html.escape(site.brand)}</p>{notice}'
            f'<div class="legal"><span>© {dt.date.today().year} {html.escape(site.brand)}</span><ul>{legal}{manage}</ul></div></div></footer>')


def consent(site: Site, kit: Kit) -> str:
    if not site.ga:
        return ""
    return (f'<div class="consent" hidden role="region" aria-label="Cookie choices" data-ga="{html.escape(site.ga, quote=True)}"><p>May we use analytics cookies to learn which pages help people? '
            f'Nothing is set until you choose. <a href="{kit.href("/privacy/")}">Privacy notice</a></p><div class="row">'
            '<button class="btn ghost" type="button" data-consent="no">No thanks</button><button class="btn ghost" type="button" data-consent="yes">Yes, allow</button></div></div>')


def render_sections(site: Site, page: Page, kit: Kit) -> str:
    emit = HtmlEmitter(kit)
    return "\n".join(emit.render(s.type, scope_for(site, s, page)) for s in page.sections)


def lcp_preload(site: Site, page: Page, base: str) -> str:
    """Preload only the hero picture, the largest element on first paint."""
    if site.exact or (page.sections and page.sections[0].type == "bespoke"):
        first = re.search(r'<wf-pic id="(a\d+)"[^>]*data-e="1"', "".join(s.content.get("html", "") for s in page.sections if (s.content.get("role") == "main" if site.exact else s is page.sections[0])))
        asset = site.assets.get(first.group(1)) if first else None
        if asset and asset.media.get("sizes"):
            srcset = ", ".join(f"{base}{v['file']}.avif {v['w']}w" for v in asset.media["sizes"])
            return f'<link rel="preload" as="image" type="image/avif" imagesrcset="{srcset}" imagesizes="(min-width: 1200px) 100vw, 100vw" fetchpriority="high">'
        return ""
    for s in page.sections[:1]:
        asset = site.assets.get(s.content.get("image", "")) if isinstance(s.content.get("image"), str) else None
        if asset and asset.media.get("sizes"):
            sizes = "(min-width: 900px) 50vw, 100vw" if s.type in ("hero-split", "hero-collage") else "100vw"
            srcset = ", ".join(f"{base}{v['file']}.avif {v['w']}w" for v in asset.media["sizes"])
            return f'<link rel="preload" as="image" type="image/avif" imagesrcset="{srcset}" imagesizes="{sizes}" fetchpriority="high">'
    return ""


def document(site: Site, page: Page, depth: int, font_files: list[str], wire: bool = False, prefix: str | None = None) -> str:
    prefix = "../" * depth if prefix is None else prefix
    kit = Kit(site, page, prefix + "media/", prefix)
    esc = lambda v: html.escape(v, quote=True)
    base = site.url or "https://www.example.org"
    url = urljoin(base + "/", page.path.lstrip("/"))
    preload = "".join(f'<link rel="preload" href="{prefix}fonts/{f}" as="font" type="font/woff2" crossorigin>' for f in font_files)
    robots = '<meta name="robots" content="noindex,follow">' if page.noindex else '<meta name="robots" content="index,follow,max-image-preview:large">'
    ld = "".join(f'<script type="application/ld+json">{safe_json(d)}</script>' for d in jsonld(site, page))
    sheets = (site.exact.get("css") or {}).keys()
    source = [page.id] if page.id in sheets else [site.pages[0].id] if sheets else []  # legal pages borrow the home page's header and footer
    own_css = "".join(f'<link rel="stylesheet" href="{prefix}page-{i}.css">' for i in source)
    canonical = "" if page.id == "404" else f'<link rel="canonical" href="{esc(url)}">'
    top, body, bottom = exact_parts(site, page, kit) if site.exact else (header(site, page, kit), render_sections(site, page, kit), footer(site, page, kit))
    return (f'<!doctype html>\n<html lang="{esc(site.locale)}" {tokens.attrs(site.direction)}{" data-wire" if wire else ""}>\n<head>\n<meta charset="utf-8">\n'
            f'<meta name="viewport" content="width=device-width,initial-scale=1">\n<title>{html.escape(page.title)}</title>\n'
            f'<meta name="description" content="{esc(page.description)}">\n{robots}\n{canonical}\n'
            f'<meta property="og:type" content="website"><meta property="og:site_name" content="{esc(site.brand)}"><meta property="og:title" content="{esc(page.title)}">'
            f'<meta property="og:description" content="{esc(page.description)}"><meta property="og:url" content="{esc(url)}"><meta property="og:image" content="{esc(base)}/img/og.png">'
            f'<meta property="og:locale" content="{esc(site.locale.replace("-", "_"))}"><meta name="twitter:card" content="summary_large_image">\n'
            f'<meta name="theme-color" content="{site.direction["palette"]["bg"]}">\n<link rel="icon" href="{prefix}img/icon.svg" type="image/svg+xml">\n'
            f'{preload}{lcp_preload(site, page, prefix + "media/")}\n<link rel="stylesheet" href="{prefix}site.css">{own_css}\n<script src="{prefix}site.js" defer></script>\n{ld}\n</head>\n<body>\n'
            f'{top}\n<main id="main">\n{body}\n</main>\n{bottom}\n{consent(site, kit)}</body>\n</html>\n')


LEGAL_IDS = ("privacy", "terms", "accessibility", "credits")


def whole(site: Site) -> Site:
    """For the project formats: every page carries its own header, footer and legal line, so no chrome of ours is needed."""
    out = site.model_copy(deep=True)
    home = out.pages[0]
    pick = lambda role: [s for s in home.sections if s.content.get("role") == role]
    links = "".join(f'<li><a href="{p.path}">{html.escape(p.label)}</a></li>' for p in out.pages if p.id in LEGAL_IDS)
    for p in out.pages:
        if not any(s.content.get("role") for s in p.sections):
            copies = lambda role: [s.model_copy(update={"id": f"{p.id}-{s.id}"}, deep=True) for s in pick(role)]
            p.sections = copies("header") + p.sections + copies("footer")
        if site.exact.get("legal_strip", True):
            p.sections.append(Section(id=f"{p.id}-legal-line", type="bespoke", content={"html": f'<div class="fx-legal"><ul aria-label="Legal">{links}</ul></div>', "role": "footer", "idea": "legal line"}))
        if any("data-fxform" in s.content.get("html", "") for s in p.sections):
            p.sections.append(Section(id=f"{p.id}-consent", type="bespoke", content={"html": f'<dialog id="fx-consent" class="fx-ask" data-mail="{html.escape(site.email, quote=True)}" data-endpoint="" aria-label="Before you send"><form method="dialog"><p>{html.escape(consent_text(site), quote=False)} <a href="/privacy/">Privacy notice</a></p><div><button value="no" class="no">Cancel</button><button value="yes" class="yes">Agree and send</button></div></form></dialog>', "role": "footer", "idea": "consent"}))
    return out


def exact_parts(site: Site, page: Page, kit: Kit) -> tuple[str, str, str]:
    """A page built from a supplied design: its own header and footer, nothing of the factory's. Legal pages borrow them from the home page."""
    emit = HtmlEmitter(kit)
    own = [s for s in page.sections if s.content.get("role")]
    source = page if own else site.pages[0]
    draw = lambda p, role: "".join(emit.render(s.type, scope_for(site, s, p)) for s in p.sections if s.content.get("role") == role)
    top = f'<a class="skip" href="#main">Skip to content</a><header>{draw(source, "header")}</header>'
    main = draw(page, "main") if own else f'<div class="fx-plain">{render_sections(site, page, kit)}</div>'
    links = "".join(f'<li><a href="{kit.href(p.path)}"{" aria-current=page" if p.id == page.id else ""}>{html.escape(p.label)}</a></li>' for p in site.pages if p.id in LEGAL_IDS)
    strip = f'<div class="fx-legal"><ul aria-label="Legal">{links}</ul></div>' if links and site.exact.get("legal_strip", True) else ""
    ask = (f'<dialog id="fx-consent" class="fx-ask" data-mail="{html.escape(site.email, quote=True)}" data-endpoint="{html.escape(site.form_endpoint, quote=True)}" aria-label="Before you send"><form method="dialog"><p>{html.escape(consent_text(site), quote=False)} <a href="{kit.href("/privacy/")}">Privacy notice</a></p>'
           '<div><button value="no" class="no">Cancel</button><button value="yes" class="yes">Agree and send</button></div></form></dialog>') if "data-fxform" in main else ""
    return top, main, f'<footer>{draw(source, "footer")}{strip}</footer>{ask}'


GIANT = "".join(f".giant-{n}{{--fit:{n}cqi}}" for n in range(6, 31))
WIRE = ("html[data-wire]{--bg:#fff;--fg:#3c4658}[data-wire] .s,[data-wire] .site-head,[data-wire] .site-foot{--bg:#fff!important;--fg:#4a5568!important;--mut:#a0aec0!important;"
        "--acc:#cbd5e0!important;--on:#4a5568!important;--line:#e2e8f0!important;--card:#edf2f7!important;--acctext:#718096!important;font-family:ui-monospace,monospace}"
        "[data-wire] .pic,[data-wire] .art,[data-wire] .panel-art,[data-wire] .band-art{background:repeating-linear-gradient(45deg,#edf2f7 0 12px,#f7fafc 12px 24px)!important;border:1px dashed #a0aec0}"
        "[data-wire] .pic>*,[data-wire] .art svg{opacity:0}[data-wire] .s{outline:1px dashed #cbd5e0}")


def stylesheet(site: Site, families: dict, split: bool = False) -> str:
    stacks = {role: fonts.stack(f) for role, f in families.items()}
    faces = "\n".join(fonts.face_css(f, "fonts/") for f in {f["family"]: f for f in families.values()}.values())
    parts = ["@layer tokens, reset, base, parts, sections;", faces, tokens.css(site.direction, stacks), (STATIC / "site.css").read_text(), GIANT, WIRE, site.exact["css"]["shared"] if split and site.exact.get("css") else site.bespoke_css]
    return "\n".join(parts)


def purge(css: str, pages_html: str) -> str:
    """Drop rules whose classes never appear in the built pages."""
    classes = set(re.findall(r"[\w-]+", " ".join(re.findall(r'class="?([^">]*)"?', pages_html)))) | {
        "js", "in", "w", "open", "away", "moved", "bars", "x"}

    def keep(selector: str) -> bool:
        plain = re.sub(r":not\([^)]*\)", "", selector)
        for choice in split_top(plain):
            names = re.findall(r"\.(-?[_a-zA-Z][\w-]*)", choice)
            if ":is(" in choice or ":has(" in choice:
                names = re.findall(r"\.(-?[_a-zA-Z][\w-]*)", re.sub(r":(is|has)\([^()]*(\([^()]*\)[^()]*)*\)", "", choice))
            if all(n in classes for n in names):
                return True
        return False

    out = []
    for prelude, block, _ in rules(css):
        head = prelude.strip()
        if head.startswith("@"):
            if head.startswith(("@layer", "@media", "@supports")) and block:
                inner = purge(block, pages_html)
                if inner.strip():
                    out.append(f"{head}{{{inner}}}")
            elif head.startswith("@media") and not block:
                continue
            else:
                out.append(f"{head}{{{block}}}" if block is not None else head + ";")
        elif keep(head):
            out.append(f"{head}{{{block}}}")
    return "\n".join(out)


def minify(css: str) -> str:
    """The minifier takes a space before a colon away, which would turn `.form :is(input)` into `.form:is(input)`. A star keeps the meaning."""
    return rcssmin.cssmin(re.sub(r"(?<=[\w\])])[ \t]+(?=:(?:is|where|not|has|nth-|first-|last-|only-|focus|hover|empty|target)[\w-]*\b)(?=[^{}]*\{)", " *", css))


def split_top(text: str) -> list[str]:
    out, depth, cur = [], 0, ""
    for ch in text:
        depth += (ch == "(") - (ch == ")")
        if ch == "," and depth == 0:
            out.append(cur)
            cur = ""
        else:
            cur += ch
    return out + [cur]


def rules(css: str):
    """Yield (prelude, block or None, end) for each top-level rule."""
    css_len, i, start = len(css), 0, 0
    quote = ""
    while i < css_len:
        ch = css[i]
        if quote:
            if ch == quote:
                quote = ""
        elif css.startswith("/*", i):
            stop = css.find("*/", i)
            css = css[:i] + " " * ((stop + 2 if stop > 0 else css_len) - i) + css[stop + 2 if stop > 0 else css_len:]
            continue
        elif ch in "\"'":
            quote = ch
        elif ch == ";":
            yield css[start:i], None, i + 1
            start = i + 1
        elif ch == "{":
            depth, j, q2 = 1, i + 1, ""
            while j < css_len and depth:
                c = css[j]
                if q2:
                    q2 = "" if c == q2 else q2
                elif c in "\"'":
                    q2 = c
                else:
                    depth += (c == "{") - (c == "}")
                j += 1
            yield css[start:i], css[i + 1:j - 1], j
            i = start = j
            continue
        i += 1


def security_headers(site: Site) -> dict[str, str]:
    connect = "'self'"
    script = "'self'"
    if site.form_endpoint.startswith("https://"):
        connect += " " + "/".join(site.form_endpoint.split("/")[:3])
    if site.ga:
        script += " https://www.googletagmanager.com"
        connect += " https://*.google-analytics.com https://www.googletagmanager.com"
    csp = (f"default-src 'self'; script-src {script}; style-src 'self' 'unsafe-inline'; img-src 'self' data:{' https://*.google-analytics.com' if site.ga else ''}; "
           f"font-src 'self'; connect-src {connect}; form-action 'self' mailto:{' ' + '/'.join(site.form_endpoint.split('/')[:3]) if site.form_endpoint else ''}; "
           "base-uri 'self'; frame-ancestors 'self'; object-src 'none'; upgrade-insecure-requests")
    return {"Content-Security-Policy": csp, "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
            "X-Content-Type-Options": "nosniff", "Referrer-Policy": "strict-origin-when-cross-origin",
            "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
            "Cross-Origin-Opener-Policy": "same-origin"}


async def families_for(site: Site) -> dict:
    chosen = site.direction["fonts"]
    own = {f["family"].lower(): f for f in site.typefaces}
    mine = {r: own.get(str(f).lower()) for r, f in (site.direction.get("own_fonts") or {}).items()}  # the brand's own typefaces come first
    display, text = mine.get("display") or await fonts.fetch(chosen["display"]), mine.get("text") or await fonts.fetch(chosen["text"])
    extra = {f"x{n}": f for n, f in enumerate(site.typefaces)}
    return {"display": display, "text": text, **extra}


async def build(site: Site, out: Path, media: Path | None = None, *, wire: bool = False, only_home: bool = False, only: str = "") -> list[str]:
    """Write the site to `out`. Returns the page paths. `only` writes just that page (a quick trial while it is being designed)."""
    only_home = only_home or bool(only)
    families = await families_for(site)
    if out.exists():
        shutil.rmtree(out)
    (out / "fonts").mkdir(parents=True)
    (out / "img").mkdir()
    preload = []
    for role, family in families.items():
        for f in family["files"]:
            shutil.copy(Path(family.get("dir") or config.FONTS / fonts.slug(family["family"])) / f["file"], out / "fonts" / f["file"])
        first = next(f for f in family["files"] if f["subset"] == "latin" and f["style"] == "normal")
        if first["file"] not in preload and not site.exact:  # a design can use many families, and its first picture matters more
            preload.append(first["file"])
    if media and media.exists():
        drawn = {a.media.get("file") for a in site.assets.values()}
        used = {s["file"] for a in site.assets.values() for s in a.media.get("sizes", [])}
        (out / "media").mkdir()
        for file in media.iterdir():
            if file.stem in used or file.name == site.logo or file.name in drawn:
                shutil.copy(file, out / "media" / file.name)
    pages_html, paths = "", []
    for page in [p for p in site.pages if p.id == only] or site.pages[:1] if only_home else site.pages:
        rel = page.path.strip("/")
        text = document(site, page, len(rel.split("/")) if rel else 0, preload, wire)
        target = out / rel / "index.html" if rel else out / "index.html"
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text)
        pages_html += text
        paths.append(page.path)
    css = stylesheet(site, families, True)
    for name, own in (site.exact.get("css") or {}).items():
        if name != "shared":
            (out / f"page-{name}.css").write_text(minify(own))
    (out / "site.css").write_text(minify(css if only_home or wire else purge(css, pages_html)))
    (out / "site.js").write_text(rjsmin.jsmin((STATIC / "site.js").read_text()))
    (out / "img/grain.svg").write_text(vector.grain())
    (out / "img/icon.svg").write_text(favicon(site))
    if only_home:
        return paths
    write_extras(site, out)
    return paths


def favicon(site: Site) -> str:
    p = site.direction["palette"]
    from .. import color
    letter = html.escape(site.brand[:1].upper())
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="{p["accent"]}"/>'
            f'<text x="32" y="44" text-anchor="middle" font-family="Georgia,serif" font-weight="700" font-size="36" fill="{color.on(p["accent"], p["ink"], p["bg"])}">{letter}</text></svg>')


def write_extras(site: Site, out: Path) -> None:
    base = site.url or "https://www.example.org"
    urls = "".join(f"<url><loc>{urljoin(base + '/', p.path.lstrip('/'))}</loc></url>" for p in site.pages if not p.noindex)
    (out / "sitemap.xml").write_text(f'<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">{urls}</urlset>')
    (out / "robots.txt").write_text(f"User-agent: *\nAllow: /\n\nSitemap: {base}/sitemap.xml\n")
    heads = security_headers(site)
    (out / "_headers").write_text("/*\n" + "".join(f"  {k}: {v}\n" for k, v in heads.items())
                                  + "/fonts/*\n  Cache-Control: public, max-age=31536000, immutable\n/media/*\n  Cache-Control: public, max-age=31536000, immutable\n")
    (out / "vercel.json").write_text(json.dumps({"trailingSlash": True, "headers": [
        {"source": "/(.*)", "headers": [{"key": k, "value": v} for k, v in heads.items()]}]}, indent=2))
    missing = Page(id="404", path="/404/", label="Not found", title=f"Page not found | {site.brand}", description="This page is not here.", noindex=True,
                   sections=[Section(id="nf", type="page-hero", content={"title": "This page is not here", "intro": "The address may have changed. The menu above will take you to the main pages."})])
    ghost = site.model_copy(update={"pages": site.pages + [missing]})
    (out / "404.html").write_text(document(ghost, missing, 0, [], prefix="/"))  # served from any depth, so every link is absolute
