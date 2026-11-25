"""Shopify adapter: an Online Store 2.0 theme. Every section is editable, and the shop itself (products, cart, search, accounts) is drawn in the same design."""
from __future__ import annotations

import html
import json
import re
import shutil
from pathlib import Path

from bs4 import BeautifulSoup, Comment, NavigableString

from .. import config, fonts, library, template, tokens, vector
from ..sir import Page, Section, Site
from . import liquid, static

THEME = config.ROOT / "app/shopify"
LEGAL = ("privacy", "terms", "accessibility", "credits")
ROUTES = {"/": "routes.root_url", "/collections/all": "routes.all_products_collection_url"}
MAX_LIQUID = 256_000
MAX_JSON = 512_000


def handle(page: Page) -> str:
    return page.path.strip("/").replace("/", "-")


def is_shop(page: Page) -> bool:
    """The store's own collection page takes the place of a page that is only the product shelf. A designed shop page stays as designed."""
    return page.path.strip("/") in ("shop", "store") and any(s.type == "products" for s in page.sections)


def url(site: Site, target: str) -> str:
    """The same page at its Shopify address."""
    target = str(target or "").strip()
    if not target.startswith("/"):
        return target
    path, _, frag = target.partition("#")
    page = next((p for p in site.pages if p.path.strip("/") == path.strip("/")), None)
    if page is None:
        page = next((p for p in site.pages if p.id == "contact"), site.pages[0])
    out = "/" if page.path == "/" else "/collections/all" if is_shop(page) else f"/pages/{handle(page)}"
    return out + (f"#{frag}" if frag else "")


def key_of(sid: str) -> str:
    return re.sub(r"[^A-Za-z0-9]+", "_", sid).strip("_") or "section"


def values(site: Site, fields: dict, content: dict, levels: dict | None = None) -> dict:
    """Section content as editor settings."""
    out = {}
    for key, spec in liquid.flat(fields).items():
        value = content.get(key)
        if value in (None, "", [], {}) or isinstance(spec, dict) or spec == "form":
            continue
        if spec == "link":
            if value.get("label"):
                out[f"{key}_label"], out[f"{key}_link"] = value["label"], url(site, value.get("href", "/"))
        elif spec.startswith("image"):
            if value in site.assets:
                out[f"{key}_bundled"] = value
        elif spec.startswith("rich"):
            out[key] = template.rich(value, (levels or {}).get(key, "h3"))
        elif spec == "icon":
            out[key] = icon_key(value)
        elif spec == "art":
            if value in vector.STYLES:
                out[key] = value
        else:
            out[key] = value
    return out


def icon_key(value) -> str:
    return re.sub(r"[^a-z0-9-]", "", str(value).lower().replace("_", "-").replace(" ", "-")) or "circle-check"


def icon_names(site: Site) -> list[str]:
    names = {"arrow-right", "check", "plus", "menu", "x", "circle-check", "search", "shopping-bag"}

    def walk(v):
        if isinstance(v, dict):
            if v.get("icon"):
                names.add(icon_key(v["icon"]))
            for x in v.values():
                walk(x)
        elif isinstance(v, list):
            for x in v:
                walk(x)
    for p in site.pages:
        for s in p.sections:
            walk(s.content)
    return sorted(names)


def section_data(site: Site, s: Section) -> dict:
    if s.type == "bespoke":
        return {"type": s.id, "settings": {}}
    spec = library.SECTIONS[s.type]["fields"]
    levels = {n.get("of", "").removeprefix("s."): n.get("level", "h3") for n in template.load(s.type).iter("Rich")}
    out: dict = {"type": s.type, "settings": {**values(site, spec, s.content, levels), "tone": s.tone, "anchor": s.id}}
    found = liquid.the_list(s.type)
    rows = [("item", values(site, found[1]["list"], item)) for item in s.content.get(found[0]) or []] if found else []
    if s.type == "contact":
        form = s.content.get("form") if isinstance(s.content.get("form"), dict) else {}
        rows = [("field", {"label": str(f.get("label") or f.get("name", "Field")), "kind": f.get("type") if f.get("type") in ("text", "email", "tel", "textarea", "select", "number", "date") else "text",
                           "required": bool(f.get("required")), "wide": bool(f.get("wide")), **({"options": "\n".join(map(str, f["options"]))} if f.get("options") else {})}) for f in (form.get("fields") or static.DEFAULT_FIELDS)[:8]]
        out["settings"]["submit"] = form.get("submit") or "Send enquiry"
    if rows:
        out["blocks"] = {f"b{n}": {"type": kind, "settings": row} for n, (kind, row) in enumerate(rows, 1)}
        out["block_order"] = list(out["blocks"])
    return out


def bespoke_file(site: Site, s: Section, cap: int = 120) -> str:
    """A composed section. Its markup is fixed, its words and pictures are settings."""
    soup = BeautifulSoup(s.content["html"], "html.parser")
    settings, count = [], 0
    slots: dict[str, str] = {}
    for a in soup.find_all(href=True):
        a["href"] = url(site, a["href"])
        if a["href"] in ROUTES:
            slots.setdefault(f"WFROUTE{list(ROUTES).index(a['href'])}X", f"{{{{ {ROUTES[a['href']]} }}}}")
            a["href"] = f"WFROUTE{list(ROUTES).index(a['href'])}X"
    for pic in soup.find_all("wf-pic"):
        n = sum(k.startswith("WFSLOT") for k in slots) + 1
        share, eager = pic.get("data-s"), pic.get("data-e")
        sizes = f"(min-width: 1200px) {share}vw, 100vw" if share else "(min-width: 900px) 50vw, 100vw"
        asset = site.assets.get(pic.get("id", ""))
        settings.append({"type": "image_picker", "id": f"pic_{n}", "label": f"Picture {n}", **({"info": asset.alt[:70]} if asset and asset.alt else {})})
        token = f"WFSLOT{n}X"
        slots[token] = f"{{%- render 'picture', image: section.settings.pic_{n}, bundled: '{pic.get('id', '')}', class: 'pic', sizes: '{sizes}'{', eager: true' if eager else ''}, uid: '{s.id}-{n}' -%}}"
        pic.replace_with(token)
    for node in list(soup.find_all(string=True)):
        text = str(node)
        if isinstance(node, Comment) or node.parent.name in ("style", "script", "title", "textarea", "option") or any(t in text for t in slots) or len(re.sub(r"[^\w]", "", text)) < 2 or count >= cap:
            continue
        count += 1
        plain = text.strip() if site.exact else " ".join(text.split())  # a supplied design breaks its own lines
        settings.append({"type": "textarea" if len(plain) > 70 or "\n" in plain else "text", "id": f"text_{count}", "label": f"Text {count}", "default": plain})
        token = f"WFTEXT{count}X"
        slots[token] = f"{{{{ section.settings.text_{count} | escape }}}}"
        lead, tail = text[: len(text) - len(text.lstrip())], text[len(text.rstrip()):]
        if not site.exact:
            lead, tail = lead and " ", tail and " "
        node.replace_with(NavigableString(f"{lead}{token}{tail}"))
    markup = re.sub(r"[{}]", lambda m: "&#123;" if m.group() == "{" else "&#125;", str(soup))
    for token, code in sorted(slots.items(), key=lambda kv: -len(kv[0])):
        markup = markup.replace(token, code)
    schema = {"name": re.sub(r"[-_]+", " ", s.id).capitalize()[:25], "limit": 1, "settings": settings}
    return f"{markup}\n\n{{% schema %}}\n{json.dumps(schema, indent=2, ensure_ascii=False)}\n{{% endschema %}}\n"


# ---- styles ------------------------------------------------------------------------------------
def words_of(selector: str) -> list[str]:
    """Split a selector on spaces that are outside brackets."""
    out, depth, cur = [], 0, ""
    for ch in selector.strip():
        depth += (ch in "([") - (ch in ")]")
        if ch.isspace() and depth == 0:
            if cur:
                out.append(cur)
            cur = ""
        else:
            cur += ch
    return out + ([cur] if cur else [])


def wrapped(selector: str) -> str:
    """Shopify puts every section in its own wrapper, so rules about neighbours must look through it."""
    bits = words_of(selector)
    mine = lambda b: re.match(r"\.s(?![\w])|\.s-", b) is not None
    out, i = [], 0
    while i < len(bits):
        b = bits[i]
        if mine(b) and i + 2 < len(bits) and bits[i + 1] == "+" and mine(bits[i + 2]):
            out += [f".shopify-section:has(> {b})", "+", ".shopify-section", ">", bits[i + 2]]
            i += 3
            continue
        if mine(b) and re.search(r":not\(:first-child\)|:first-child", re.sub(r":(has|is)\([^()]*(\([^()]*\)[^()]*)*\)", "", b)):
            rule = ":not(:first-child)" if ":not(:first-child)" in b else ":first-child"
            out += [f".shopify-section{rule}", ">", b.replace(rule, "", 1)]
            i += 1
            continue
        out.append(b)
        i += 1
    return " ".join(out)


def for_shopify(css: str) -> str:
    out = []
    for prelude, block, _ in static.rules(css):
        head = prelude.strip()
        if block is None:
            out.append(f"{head};")
        elif head.startswith(("@layer", "@media", "@supports", "@container")):
            out.append(f"{head} {{\n{for_shopify(block)}\n}}")
        elif head.startswith("@"):
            out.append(f"{head} {{{block}}}")
        else:
            out.append(f"{', '.join(wrapped(c) for c in static.split_top(head))} {{{block}}}")
    return "\n".join(out)


def flat_urls(css: str) -> str:
    """Theme assets live in one folder."""
    return re.sub(r"(url\(\s*['\"]?)(?:\.\./)*(?:fonts|img|media)/", r"\1", css)


# ---- the theme ---------------------------------------------------------------------------------
async def export(site: Site, build: Path, out: Path) -> None:
    site = site.model_copy(deep=True)
    write = lambda rel, text: ((out / rel).parent.mkdir(parents=True, exist_ok=True), (out / rel).write_text(text))
    data = lambda rel, value: write(rel, json.dumps(value, indent=2, ensure_ascii=False) + "\n")
    kit = static.Kit(site, site.pages[0], "", "/")
    families = await static.families_for(site)
    for widest in (2400, 1600, 1200, 900):  # a theme may be 50 MB, so the widest copies go first
        for a in site.assets.values():
            if a.media.get("sizes"):
                a.media["sizes"] = [s for s in a.media["sizes"] if s["w"] <= widest] or a.media["sizes"][:1]
        kept = {f"{s['file']}.webp" for a in site.assets.values() for s in a.media.get("sizes", [])}
        dropped = {f.name for f in (build / "media").glob("*.webp")} - kept - {site.logo} - {a.media.get("file") for a in site.assets.values()} if (build / "media").exists() else set()
        if sum(f.stat().st_size for d in ("media", "fonts", "img") if (build / d).exists() for f in (build / d).iterdir() if f.suffix != ".avif" and f.name not in dropped) < 42_000_000:
            break
    assets = out / "assets"
    assets.mkdir(parents=True, exist_ok=True)
    for folder in ("fonts", "media", "img"):
        for file in sorted((build / folder).glob("*")) if (build / folder).exists() else []:
            if file.suffix != ".avif" and file.name not in dropped:  # WebP is enough here, and keeps the theme well inside Shopify's 50 MB
                shutil.copy(file, assets / file.name)

    # styles and behaviour
    css = static.stylesheet(site, families, bool(site.exact)).replace(static.WIRE, "")
    write("assets/site.css", flat_urls(for_shopify(css)).replace("@layer tokens, reset, base, parts, sections;", "@layer tokens, reset, base, parts, sections, shop;", 1))
    write("assets/site.js", (static.STATIC / "site.js").read_text())
    for name in ("shop.css", "shop.js"):
        shutil.copy(THEME / "assets" / name, assets / name)
    sheets = {k: v for k, v in (site.exact.get("css") or {}).items() if k != "shared"}
    page_css = ""
    if sheets:
        home = site.pages[0]
        cases = []
        for p in site.pages:
            if p.id in sheets:
                write(f"assets/page-{p.id}.css", flat_urls(for_shopify(sheets[p.id])))
                if p is not home:
                    cases.append(f"{{%- if template.suffix == '{handle(p)}' -%}}{{{{ 'page-{p.id}.css' | asset_url | stylesheet_tag }}}}{{%- endif -%}}")
        page_css = f"{{{{ 'page-{home.id}.css' | asset_url | stylesheet_tag }}}}" + "\n    ".join(["", *cases])
    look = tokens.attrs(site.direction)
    faces = []
    for family in families.values():
        first = next((f for f in family["files"] if f["subset"] == "latin" and f["style"] == "normal"), None)
        if first and first["file"] not in faces:
            faces.append(first["file"])
    preload = "\n    ".join(f"{{{{ '{f}' | asset_url | preload_tag: as: 'font', type: 'font/woff2', crossorigin: 'anonymous' }}}}" for f in faces[:2])

    # snippets made from this design
    icons = icon_names(site)
    inner = lambda n: static.vector.icon(n)
    write("snippets/icon.liquid", "{%- case name -%}\n" + "".join(f"  {{%- when '{n}' -%}}{inner(n)}\n" for n in icons) + f"  {{%- else -%}}{inner('circle-check')}\n{{%- endcase -%}}\n")
    art = {n: kit.art(n, "WFCLASS") for n in ("corner", "band", "panel")}
    used_art = {s.content.get("art") for p in site.pages for s in p.sections if s.content.get("art")} | {site.direction.get("art", "bauhaus")}
    art |= {n: kit.art(n, "WFCLASS") for n in vector.STYLES if n in used_art or any(s.type == "hero-poster" for p in site.pages for s in p.sections)}
    default_art = kit.art(site.direction.get("art", "bauhaus"), "WFCLASS")
    art_out = lambda svg: liquid.safe(svg).replace("WFCLASS", "{{ class }}")
    for n, svg in art.items():
        write(f"snippets/art-{n}.liquid", art_out(svg) + "\n")
    write("snippets/art-default.liquid", art_out(default_art) + "\n")
    write("snippets/art.liquid", "{%- case name -%}\n" + "".join(f"  {{%- when '{n}' -%}}{{%- render 'art-{n}', class: class -%}}\n" for n in art) + "  {%- else -%}{%- render 'art-default', class: class -%}\n{%- endcase -%}\n")
    names = []
    for a in site.assets.values():
        names.append(a.id)
        write(f"snippets/pic-{a.id}.liquid", bundled(a, kit))
    write("snippets/bundled-picture.liquid", "{%- case name -%}\n" + "".join(f"  {{%- when '{n}' -%}}{{%- render 'pic-{n}', class: class, sizes: sizes, eager: eager, uid: uid -%}}\n" for n in names) + "  {%- else -%}<span class=\"{{ class }}\" aria-hidden=\"true\"></span>\n{%- endcase -%}\n")
    seo = "{%- capture key -%}{%- if template.name == 'index' -%}home{%- else -%}{{ template.suffix }}{%- endif -%}{%- endcapture -%}\n{%- case key -%}\n"
    for p in site.pages:
        seo += f"  {{%- when '{handle(p) or 'home'}' -%}}{{%- if part == 'title' -%}}{liquid.safe(html.escape(p.title))}{{%- else -%}}{liquid.safe(html.escape(p.description))}{{%- endif -%}}\n"
    write("snippets/page-seo.liquid", seo + "{%- endcase -%}\n")

    # the hand-written shop
    tones = json.dumps(liquid.TONES)
    policy = {"privacy": "shop.privacy_policy.body", "terms": "shop.terms_of_service.body"}
    legal = "".join((f"{{%- if {policy[p.id]} == blank -%}}" if p.id in policy else "") + f'<li><a href="{url(site, p.path)}">{html.escape(p.label)}</a></li>' + ("{%- endif -%}" if p.id in policy else "") for p in site.pages if p.id in LEGAL)
    at = lambda p: f"{{{{ {ROUTES[url(site, p.path)]} }}}}" if url(site, p.path) in ROUTES else url(site, p.path)
    link = lambda p: f'<li><a href="{at(p)}">{liquid.safe(html.escape(p.label))}</a></li>'
    body = "{{ content_for_layout }}"
    if site.exact:  # pages the design does not cover start below its header
        ours = ",".join(["index", *(handle(p) for p in site.pages if any(s.content.get("role") for s in p.sections))])
        body = ("{%- liquid\n        assign ours = '" + ours + "' | split: ','\n        assign here = template.suffix | default: template.name\n      -%}\n"
                "      {%- if ours contains here -%}{{ content_for_layout }}{%- else -%}<div class=\"fx-plain\">{{ content_for_layout }}</div>{%- endif -%}")
    fill = {
        "%BODY%": body,
        "%OG%": "{%- else -%}\n  <meta property=\"og:image\" content=\"https:{{ 'og.png' | asset_url }}\">\n" if (assets / "og.png").exists() else "",
        "%LOOK%": look, "%BG%": site.direction["palette"]["bg"], "%FONTS%": preload, "%PAGECSS%": page_css, "%LOGO%": logo(site, assets), "%NAV%": "".join(map(link, site.nav()[:6])), "%PAGES%": "".join(link(p) for p in site.pages if p.id not in LEGAL), "%LEGAL%": legal, "%TONES%": tones,
        "%BARS%": inner("menu").replace("<svg ", '<svg class="bars" ', 1) + inner("x").replace("<svg ", '<svg class="x" ', 1), "%SEARCH%": inner("search"), "%BAG%": inner("shopping-bag"), "%CLOSE%": inner("x"),
        "%GIANT%": f"giant-{fonts.wordmark(site.direction.get('fonts', {}).get('display', ''), site.brand)}", "%SCHEMA%": json.dumps(products_schema(icons), indent=2),
    }
    for folder in ("layout", "snippets", "sections", "templates"):
        for file in sorted((THEME / folder).glob("*.liquid")):
            text = file.read_text()
            for k, v in fill.items():
                text = text.replace(k, v)
            write(f"{folder}/{file.name}", text)
    shutil.copytree(THEME / "locales", out / "locales", dirs_exist_ok=True)

    # sections of this design
    for name in sorted({s.type for p in site.pages for s in p.sections} | {k for k, v in library.SECTIONS.items() if not v.get("internal")}):
        if name not in ("bespoke", "products"):
            write(f"sections/{name}.liquid", liquid.section_file(name, icons))
    chrome: dict[str, list[Section]] = {"header": [], "footer": []}
    home = site.pages[0]
    for role in chrome if site.exact else ():
        chrome[role] = [s for s in home.sections if s.content.get("role") == role]
    for p in site.pages:
        for s in p.sections:
            if s.type == "bespoke" and (s.content.get("role", "main") == "main" or any(s is c for c in chrome["header"] + chrome["footer"])):
                write(f"sections/{s.id}.liquid", bespoke_file(site, s))

    # templates
    for p in site.pages:
        rows = [s for s in p.sections if s.content.get("role", "main") == "main"][:25]
        body = {"sections": {key_of(s.id): section_data(site, s) for s in rows}, "order": [key_of(s.id) for s in rows]}
        if p is home:
            data("templates/index.json", body)
        elif is_shop(p):
            data("templates/collection.json", {"sections": {"main": {"type": "main-collection", "settings": {}}, **{k: v for k, v in body["sections"].items() if v["type"] not in ("products", "page-hero")}}, "order": ["main", *[k for k in body["order"] if body["sections"][k]["type"] not in ("products", "page-hero")]]})
        else:
            data(f"templates/page.{handle(p)}.json", body)
    one = lambda kind, **more: {"sections": {"main": {"type": kind, "settings": {}, **more}}, "order": ["main"]}
    if not (out / "templates/collection.json").exists():
        data("templates/collection.json", one("main-collection"))
    blocks = ["vendor", "title", "price", "variants", "buttons", "pickup", "description", "law", "complementary"]
    product = one("main-product", blocks={b: {"type": b, "settings": {}} for b in blocks}, block_order=blocks)
    product["sections"]["related"] = {"type": "product-recommendations", "settings": {"title": "You may also like", "count": 4, "tone": "base"}}
    product["order"].append("related")
    data("templates/product.json", product)
    for name, kind in (("list-collections", "main-list-collections"), ("cart", "main-cart"), ("search", "main-search"), ("page", "main-page"), ("blog", "main-blog"), ("article", "main-article"), ("404", "main-404"), ("password", "main-password")):
        data(f"templates/{name}.json", one(kind))
    if not (out / "templates/page.contact.json").exists():
        data("templates/page.contact.json", {"sections": {"main": {"type": "contact", "settings": {"title": "Contact", "tone": "base"}}}, "order": ["main"]})

    # header, footer, settings
    head = {"announcement": {"type": "announcement", "settings": {}}}
    if site.exact:
        forms = any("data-fxform" in s.content.get("html", "") for p in site.pages for s in p.sections)
        ask = ('<dialog id="fx-consent" class="fx-ask" data-mail="{{ settings.email | escape }}" data-endpoint="{{ settings.form_endpoint | escape }}" aria-label="Before you send"><form method="dialog"><p>{{ \'contact.consent\' | t: shop: shop.name }} <a href="{% if shop.privacy_policy.body != blank %}{{ shop.privacy_policy.url }}{% else %}{{ pages.privacy.url }}{% endif %}">{{ \'contact.privacy\' | t }}</a></p>'
               '<div><button value="no" class="no">Cancel</button><button value="yes" class="yes">Agree and send</button></div></form></dialog>\n') if forms else ""
        head |= {key_of(s.id): section_data(site, s) for s in chrome["header"]}
        foot = {key_of(s.id): section_data(site, s) for s in chrome["footer"]}
        write("sections/shop-tools.liquid", TOOLS.replace("%ASK%", ask).replace("%BAG%", inner("shopping-bag")).replace("%LEGAL%", legal))
        foot["shop_tools"] = {"type": "shop-tools", "settings": {}}
    else:
        head["header"] = {"type": "header", "settings": {"menu": "site-main", **({"cta_label": site.cta["label"], "cta_link": url(site, site.cta.get("href", "/"))} if site.cta.get("label") else {})}}
        foot = {"footer": {"type": "footer", "settings": {"line": site.footer_line or site.tagline or site.brand, "wordmark": site.brand, "heading": "Pages", "menu": "site-footer", **({"notice": site.notice} if site.notice else {})}}}
    data("sections/header-group.json", {"type": "header", "name": "Header group", "sections": head, "order": list(head)})
    data("sections/footer-group.json", {"type": "footer", "name": "Footer group", "sections": foot, "order": list(foot)})
    social = social_links(site)
    theme_info = {"name": "theme_info", "theme_name": re.sub(r"[^\w &'-]", "", site.brand)[:25] or "Site", "theme_author": "4DM", "theme_version": "1.0.0", "theme_documentation_url": "https://help.shopify.com/en/manual/online-store/themes", "theme_support_url": "https://help.shopify.com/"}
    data("config/settings_schema.json", [theme_info, {"name": "Brand", "settings": [
        {"type": "image_picker", "id": "logo", "label": "Logo"}, {"type": "image_picker", "id": "favicon", "label": "Browser icon"},
        *({"type": "text", "id": k, "label": v} for k, v in (("phone", "Phone"), ("email", "Email"))), {"type": "textarea", "id": "address", "label": "Address"}, {"type": "text", "id": "hours", "label": "Opening hours"}, *([{"type": "text", "id": "form_endpoint", "label": "Form delivery address", "info": "Where enquiry forms are sent. The visitor's email app is used when empty"}] if site.exact else [])]},
        {"name": "Social media", "settings": [{"type": "url", "id": f"social_{n}", "label": t} for n, t in SOCIAL]}])
    data("config/settings_data.json", {"current": {**{k: v for k, v in (("phone", site.phone), ("email", site.email), ("address", site.address), ("hours", site.hours)) if v}, **social}, "presets": {}})
    write(".theme-check.yml", "extends: theme-check:recommended\nignore:\n  - node_modules/**\n")
    write("README.md", readme(site))


TOOLS = """<a class="tool cart-float" href="{{ routes.cart_url }}" data-open="cart" data-tone="base">
  %BAG%<span class="vh">{{ 'header.cart' | t }}</span>
  <span class="count" data-cart-count {% if cart.item_count == 0 %}hidden{% endif %}>{{ cart.item_count }}</span>
</a>
<div class="fx-legal"><ul aria-label="Legal">{%- for policy in shop.policies -%}{%- if policy != blank -%}<li><a href="{{ policy.url }}">{{ policy.title | escape }}</a></li>{%- endif -%}{%- endfor -%}%LEGAL%</ul></div>
%ASK%
{% schema %}
{ "name": "Cart button and policies", "settings": [] }
{% endschema %}
"""
SOCIAL = [("instagram", "Instagram"), ("facebook", "Facebook"), ("youtube", "YouTube"), ("linkedin", "LinkedIn"), ("x", "X"), ("pinterest", "Pinterest"), ("tiktok", "TikTok"), ("snapchat", "Snapchat")]


def social_links(site: Site) -> dict:
    out = {}
    for link in site.social:
        for n, _ in SOCIAL:
            if n != "x" and f"{n}.com" in link or n == "x" and re.search(r"//(www\.)?(x|twitter)\.com", link):
                out.setdefault(f"social_{n}", link)
    return out


def products_schema(icons: list[str]) -> dict:
    out = liquid.schema("products", icons)
    out["settings"] = [{"type": "collection", "id": "collection", "label": "Collection", "info": "All products are shown when none is chosen. The items below appear only while the store has no products."},
                       {"type": "range", "id": "count", "label": "Products shown", "min": 2, "max": 12, "step": 1, "default": 8}, *out["settings"]]
    return out


def logo(site: Site, assets: Path) -> str:
    if not site.logo or not (assets / site.logo).exists():
        return "{{ shop.name | escape }}"
    w, h = 160, 42
    try:
        if site.logo.endswith(".svg"):
            m = re.search(r'viewBox="[\d.\-]+[ ,]+[\d.\-]+[ ,]+([\d.]+)[ ,]+([\d.]+)"', (assets / site.logo).read_text())
            w = round(42 * float(m.group(1)) / float(m.group(2))) if m else w
        else:
            from PIL import Image
            with Image.open(assets / site.logo) as img:
                w = round(42 * img.width / img.height)
    except (OSError, ValueError, ZeroDivisionError):
        pass
    return f'<img src="{{{{ \'{site.logo}\' | asset_url }}}}" alt="{{{{ shop.name | escape }}}}" width="{max(w, 1)}" height="{h}" loading="eager">'


def bundled(a, kit) -> str:
    m, alt = a.media, liquid.safe(html.escape(a.alt, quote=True))
    if not m or m.get("svg"):
        if m.get("file"):
            return f'<span class="{{{{ class }}}}"><img src="{{{{ \'{m["file"]}\' | asset_url }}}}" width="{m["w"]}" height="{m["h"]}" alt="{alt}" loading="lazy"></span>\n'
        inner = re.search(r"<svg[\s\S]*</svg>", kit.pic(a.id))
        drawing = re.sub(r'(id="|url\(#|href="#)([\w-]+)', r'\1\2WFUID', liquid.safe(inner.group())).replace("WFUID", "-{{ uid }}") if inner else ""
        return f'<span class="{{{{ class }}}}">{drawing}</span>\n' if inner else '<span class="{{ class }}" aria-hidden="true"></span>\n'
    sizes = m["sizes"]
    mid = next((s for s in sizes if s["w"] >= 800), sizes[-1])
    srcset = ", ".join(f"{{{{ '{s['file']}.webp' | asset_url }}}} {s['w']}w" for s in sizes)
    return ('<picture class="{{ class }}"><img src="{{ \'' + mid["file"] + '.webp\' | asset_url }}" srcset="' + srcset + '" sizes="{{ sizes }}" ' + f'width="{m["w"]}" height="{m["h"]}" alt="{alt}" '
            + '{% if eager %}loading="eager" fetchpriority="high"{% else %}loading="lazy"{% endif %} decoding="async"></picture>\n')


def problems(out: Path) -> list[str]:
    """Shopify's published limits, checked before anyone uploads anything."""
    bad = []
    for f in out.rglob("*"):
        if not f.is_file():
            continue
        rel, size = f.relative_to(out).as_posix(), f.stat().st_size
        if f.suffix == ".liquid" and size > MAX_LIQUID:
            bad.append(f"{rel} is {size // 1000} KB; a Liquid file may be 256 KB")
        if rel.startswith(("templates/", "sections/")) and f.suffix == ".json":
            if size > MAX_JSON:
                bad.append(f"{rel} is {size // 1000} KB; a template may be 512 KB")
            body = json.loads(f.read_text())
            if len(body.get("sections", {})) > 25:
                bad.append(f"{rel} has more than 25 sections")
            for s in body.get("sections", {}).values():
                if not (out / f"sections/{s['type']}.liquid").exists():
                    bad.append(f"{rel} uses a section that does not exist: {s['type']}")
                if len(s.get("blocks", {})) > 50:
                    bad.append(f"{rel} has more than 50 blocks in one section")
        if rel.startswith("sections/") and f.suffix == ".liquid":
            m = re.search(r"{%-?\s*schema\s*-?%}(.*?){%-?\s*endschema", f.read_text(), re.S)
            try:
                schema = json.loads(m.group(1)) if m else {}
            except ValueError as err:
                bad.append(f"{rel} has a broken schema: {err}")
                continue
            for n in [schema.get("name", ""), *(b.get("name", "") for b in schema.get("blocks", []))]:
                if len(n) > 25:
                    bad.append(f'{rel}: the name "{n}" is longer than 25 characters')
            ids = [s["id"] for s in schema.get("settings", []) if "id" in s]
            if len(ids) != len(set(ids)):
                bad.append(f"{rel} repeats a setting id")
            if any(s.get("default") == "" for s in schema.get("settings", [])):
                bad.append(f"{rel} has an empty default")
    return bad


def plan(site: Site) -> dict:
    """What the store itself must hold, for the setup script."""
    from .. import catalogue
    pages = [p for p in site.pages[1:] if not is_shop(p)]
    entry = lambda p: {"title": p.label, "type": "CATALOG"} if is_shop(p) else {"title": p.label, "page": handle(p)}
    return {"pages": [{"title": p.label, "handle": handle(p), "templateSuffix": handle(p), "seoTitle": p.title, "seoText": p.description} for p in pages],
            "menus": [{"title": "Main menu", "handle": "site-main", "items": [entry(p) for p in site.nav()[:6]]}, {"title": "Footer menu", "handle": "site-footer", "items": [entry(p) for p in site.pages[1:] if p.id not in LEGAL]}],
            "fields": [{"key": k, "name": v, "type": "multi_line_text_field" if k in ("ingredients", "manufacturer", "packer_importer", "consumer_care") else "single_line_text_field"} for k, v in catalogue.LAW.items()]}


def readme(site: Site) -> str:
    rows = "\n".join(f"| {p.label} | `{handle(p)}` | `page.{handle(p)}` |" for p in site.pages[1:] if not is_shop(p))
    return f"""# {site.brand}: Shopify theme

Upload `theme-upload.zip` in Shopify under **Online Store > Themes > Add theme > Upload zip file**. It arrives unpublished, so nothing changes for shoppers until you press Publish.

## 1. Pages
Create these under **Online Store > Pages**. Use the handle and theme template shown.

| Page | Handle | Theme template |
|---|---|---|
{rows}

`store-setup/setup.mjs` can create them, and the menus, for you. It shows what it would do first and changes nothing until you add `--apply`.

## 2. Products
Import `store-setup/products.csv` under **Products > Import** if it is included. Products arrive as drafts. Check every price before you make one active.

## 3. Policies
Fill in **Settings > Policies** (refund, privacy, terms, shipping, contact). They then appear in the footer, in the cart and on product pages. For India, also fill in the product fields `custom.net_quantity`, `custom.country_of_origin`, `custom.manufacturer`, `custom.packer_importer`, `custom.consumer_care`, `custom.fssai_licence`, `custom.best_before` and `custom.ingredients` where they apply. They show on the product page only when filled in.

## 4. Payments, delivery, tax, domain
Set these in Shopify. A theme cannot.

## 5. Cookies
Turn on the cookie banner in **Settings > Customer privacy** where the law asks for one.

## Editing
Everything on every page is in **Customize**: words, pictures, order, colours of each band. Headings take `*stars*` for emphasis and `|` for a new line.

## Developers
```
npm install -g @shopify/cli
shopify theme dev --store your-store.myshopify.com
shopify theme check
shopify theme push --unpublished
```
"""
