"""Checks a Shopify theme without a store: Shopify's own Theme Check, Shopify's limits, and every template drawn with a stand-in shop."""
from __future__ import annotations

import asyncio
import html
import io
import json
import re
import shutil
import tempfile
from pathlib import Path

import numpy as np
from bs4 import BeautifulSoup
from liquid import DictLoader, Environment, is_undefined
from liquid.builtin.expressions import logical
from liquid.builtin.expressions.primitive import Blank
from PIL import Image, ImageDraw

from .. import browser, config
from ..adapters import shopify as adapter, static
from ..sir import Site
from . import run as gates
from .serve import Server

_plain_eq = logical._eq


def _shopify_eq(left, right) -> bool:
    """On Shopify nothing, and false, are blank too."""
    if isinstance(left, Blank) or isinstance(right, Blank):
        other = right if isinstance(left, Blank) else left
        if other is None or other is False or is_undefined(other):
            return True
    return _plain_eq(left, right)


logical._eq = _shopify_eq


class Link(str):
    """A picture address that remembers its picture."""
    image: dict = {}


def of(value) -> dict:
    if isinstance(value, dict):
        return value.get("preview_image") or value.get("featured_media") or value
    return getattr(value, "image", {}) or {}


def attr(v) -> str:
    return html.escape(str(v), quote=True)


def tag_args(text: str) -> dict:
    """Named arguments of a form tag, as written: literals stay literal, names become output."""
    out = {}
    for key, quoted, name in re.findall(r"([\w-]+):\s*(?:'([^']*)'|([\w.]+))", text):
        out[key] = quoted if not name else "{{ " + name + " }}"
    return out


def prepare(source: str) -> str:
    """Shopify-only tags as plain Liquid."""
    s = re.sub(r"\{%-?\s*schema\s*-?%\}.*?\{%-?\s*endschema\s*-?%\}", "", source, flags=re.S)
    s = re.sub(r"\{%-?\s*layout\s+\w+\s*-?%\}", "", s)
    s = re.sub(r"\{%-?\s*render block\s*-?%\}", "", s)
    s = re.sub(r"\{%-?\s*sections?\s+'([\w-]+)'\s*-?%\}", lambda m: "{{ wf['" + m.group(1) + "'] }}", s)

    def form(m):
        kind, args = m.group(1), tag_args(m.group(2))
        attrs = "".join(f' {k}="{v}"' for k, v in args.items())
        return f'{{% assign form = wf_form %}}<form method="post" action="/{kind}"{attrs}>'
    s = re.sub(r"\{%-?\s*form\s+'(\w+)'(.*?)-?%\}", form, s, flags=re.S)
    s = re.sub(r"\{%-?\s*endform\s*-?%\}", "</form>", s)
    s = re.sub(r"\{%-?\s*paginate\s+.*?-?%\}", "{% assign paginate = wf_paginate %}", s)
    s = re.sub(r"\{%-?\s*endpaginate\s*-?%\}", "", s)
    s = s.replace("preload_tag: as: ", "preload_tag: kind: ").replace("settings.required", "settings['required']")  # words this renderer reserves
    return re.sub(r"(\{[{%][^{}]*?\w)\?(?=[\s|%}])", r"\1_q", s)


def environment(theme: Path, strings: dict) -> Environment:
    env = Environment(loader=DictLoader({f.stem: prepare(f.read_text()) for f in (theme / "snippets").glob("*.liquid")}))

    def t(key, **kw):
        value = strings
        for step in str(key).split("."):
            value = value.get(step) if isinstance(value, dict) else None
        if isinstance(value, dict):
            value = value.get("one" if kw.get("count") == 1 else "other")
        if value is None:
            return f"MISSING:{key}"
        return re.sub(r"\{\{\s*(\w+)\s*\}\}", lambda m: str(kw.get(m.group(1), "")), value)

    def image_url(value, **kw):
        link = Link(of(value).get("src", "/assets/stand-in.png"))
        link.image = of(value)
        return link

    def image_tag(value, **kw):
        img = of(value)
        extra = "".join(f' {k}="{attr(v)}"' for k, v in kw.items() if k in ("loading", "fetchpriority", "sizes", "class"))
        return f'<img src="{attr(value)}" width="{img.get("width", 800)}" height="{img.get("height", 800)}" alt="{attr(kw.get("alt", img.get("alt", "")))}"{extra}>'
    money = lambda v, **k: f"₹{(v or 0) / 100:,.2f}"
    plain = {
        "t": t, "image_url": image_url, "image_tag": image_tag, "money": money, "money_with_currency": lambda v, **k: money(v) + " INR", "money_without_currency": lambda v, **k: f"{(v or 0) / 100:,.2f}",
        "asset_url": lambda v, **k: f"/assets/{v}", "shopify_asset_url": lambda v, **k: "/assets/stand-in.js" if str(v).endswith(".js") else "/assets/stand-in.png", "stylesheet_tag": lambda v, **k: f'<link rel="stylesheet" href="{attr(v)}">',
        "preload_tag": lambda v, **k: f'<link rel="preload" href="{attr(v)}" as="{k.get("kind", "style")}"' + (' type="font/woff2" crossorigin="anonymous">' if k.get("kind") == "font" else ">"),
        "placeholder_svg_tag": lambda v, c="", **k: f'<svg class="{attr(c)}" viewBox="0 0 10 10" aria-hidden="true"></svg>', "structured_data": lambda v, **k: json.dumps({"@context": "https://schema.org/", "@type": "Product", "name": of(v) and v.get("title", "")}),
        "json": lambda v, **k: json.dumps(str(v) if isinstance(v, str) else v, default=str), "payment_button": lambda v, **k: '<div data-shopify="payment-button"><button type="button" class="stand-in">Buy it now</button></div>', "payment_terms": lambda v, **k: "",
        "payment_type_svg_tag": lambda v, **k: f'<svg viewBox="0 0 38 24" width="38" height="24" role="img" aria-label="{attr(v)}"></svg>', "time_tag": lambda v, **k: f"<time>{attr(v)}</time>", "default_errors": lambda v, **k: "", "format_address": lambda v, **k: f"<p>{attr(v)}</p>",
        "format_code": lambda v, **k: " ".join(re.findall(".{1,4}", str(v))), "login_button": lambda v, **k: "", "external_video_url": lambda v, **k: "", "external_video_tag": lambda v, **k: "", "video_tag": lambda v, **k: "", "model_viewer_tag": lambda v, **k: "", "media_tag": lambda v, **k: "",
    }
    for name, fn in plain.items():
        env.filters[name] = fn
    return env


def stand_in(site: Site) -> dict:
    """A small shop: five products that differ in the ways that break layouts."""
    pic = lambda n, w, h: {"src": f"/assets/stand-in-{n}.png", "width": w, "height": h, "alt": "Stand-in product picture", "aspect_ratio": w / h}

    def product(n, title, low, was=None, sizes=(), stock=True, pics=2, desc="<p>Made in small batches. Keep it cool and dry.</p>"):
        media = [{"id": 100 * n + i, "media_type": "image", "alt": "Stand-in picture", **pic((n + i) % 3, *[(900, 1200), (1200, 800), (1000, 1000)][(n + i) % 3]), "preview_image": pic((n + i) % 3, 400, 400)} for i in range(pics)]
        variants = [{"id": 1000 * n + i, "title": v, "price": low + i * 5000, "compare_at_price": was, "available": stock and i != 1, "featured_media": media[0] if media else None, "unit_price": 12000, "unit_price_measurement": {"reference_value": 1, "reference_unit": "kg"} if n == 1 else None,
                     "quantity_rule": {"min": 1, "max": None, "increment": 1}, "store_availabilities": [], "sku": f"S{n}{i}"} for i, v in enumerate(sizes or ["Default Title"])]
        return {"id": n, "title": title, "handle": f"p{n}", "url": f"/products/p{n}/", "vendor": site.brand, "description": desc, "price": low, "price_min": low, "price_varies": len(variants) > 1, "compare_at_price": was, "available": stock, "media": media, "featured_media": media[0] if media else None,
                "variants": variants, "selected_or_first_available_variant": variants[0], "has_only_default_variant": not sizes, "selling_plan_groups": [], "gift_card_q": n == 5, "object_type": "product", "type": "", "tags": [], "content": "x",
                "options_with_values": [{"name": "Size", "position": 1, "selected_value": sizes[0], "values": [{"id": 10 * n + i, "name": v, "selected": i == 0, "available": stock and i != 1, "swatch": {"color": "#b5651d", "image": None} if i == 2 else None, "product_url": None} for i, v in enumerate(sizes)]}] if sizes else [],
                "metafields": {"custom": {"net_quantity": {"value": "500 g"}, "country_of_origin": {"value": "India"}, "consumer_care": {"value": "care@example.org"}}} if n == 1 else {"custom": {}}}
    items = [product(1, "The first product", 45000, 60000, ("250 g", "500 g", "1 kg")), product(2, "A product with a very long name that has to wrap over several lines without breaking", 129900), product(3, "Sold out", 9900, stock=False),
             product(4, "No picture yet", 25000, pics=0), product(5, "Gift card", 100000)]
    line = lambda p, q: {"product": p, "title": p["title"], "url": p["url"], "image": (p["featured_media"] or {}).get("preview_image"), "quantity": q, "final_line_price": p["price"] * q, "original_line_price": p["price"] * q, "url_to_remove": "/cart/", "variant": p["variants"][0], "properties": [], "line_level_discount_allocations": [],
                         "options_with_values": [{"name": "Size", "value": "250 g"}], "selling_plan_allocation": None, "unit_price_measurement": None}
    everything = {"title": "Products", "handle": "all", "url": "/collections/all/", "description": "", "products": items, "products_count": len(items), "image": None, "featured_image": None,
                  "filters": [{"label": "Availability", "type": "list", "active_values": [], "min_value": {"value": None}, "max_value": {"value": None}, "values": [{"label": "In stock", "value": "1", "param_name": "filter.v.availability", "count": 4, "active": False, "swatch": None}]},
                              {"label": "Price", "type": "price_range", "active_values": [], "range_max": 200000, "min_value": {"value": None, "param_name": "filter.v.price.gte"}, "max_value": {"value": None, "param_name": "filter.v.price.lte"}, "values": []}],
                  "sort_options": [{"name": "Featured", "value": "manual"}, {"name": "Price, low to high", "value": "price-ascending"}], "sort_by": "", "default_sort_by": "manual"}
    article = {"title": "A first article", "url": "/blogs/news/first/", "image": pic(1, 1200, 800), "published_at": "1 November 2026", "excerpt_or_content": "<p>Words.</p>", "content": "<h2>Part</h2><p>Words about this.</p>", "author": "Editor", "comments": [], "comments_count": 0, "object_type": "article"}
    pages = {adapter.handle(p): {"title": p.label, "handle": adapter.handle(p), "url": f"/pages/{adapter.handle(p)}/", "content": "<p>Page text.</p>"} for p in site.pages}
    policy = lambda n, t: {"title": t, "url": f"/policies/{n}/", "body": "x"}
    return {
        "shop": {"name": site.brand, "url": "https://example.org", "customer_accounts_enabled": True, "policies": [policy("refund-policy", "Refund policy")], "privacy_policy": {"body": ""}, "terms_of_service": {"body": ""}, "shipping_policy": {"body": "x", "url": "/policies/shipping-policy/"},
                 "enabled_payment_types": ["visa", "upi"], "features": {"follow_on_shop_q": False}, "password_message": "Opening soon.", "description": site.tagline},
        "routes": {"root_url": "/", "cart_url": "/cart", "cart_add_url": "/cart/add", "cart_change_url": "/cart/change", "search_url": "/search/", "predictive_search_url": "/search/suggest", "all_products_collection_url": "/collections/all/", "product_recommendations_url": "/recommendations/products"},
        "cart": {"items": [line(items[0], 2), line(items[1], 1)], "item_count": 3, "total_price": 219900, "taxes_included": True, "cart_level_discount_applications": [], "note": "", "currency": {"iso_code": "INR"}},
        "collections": {"all": everything}, "collection": everything, "product": items[0], "items": items, "pages": pages, "article": article, "blog": {"title": "News", "url": "/blogs/news/", "articles": [article], "comments_enabled_q": True, "moderated_q": True},
        "search": {**everything, "url": None, "performed": True, "terms": "first", "results": [items[0], {**article, "content": "words"}], "results_count": 2}, "gift_card": {"initial_value": 100000, "balance": 100000, "enabled": True, "expired": False, "code": "ABCD1234", "qr_identifier": "x", "pass_url": None},
        "localization": {"available_countries": [], "available_languages": []}, "request": {"locale": {"iso_code": site.locale}, "origin": "https://example.org"}, "wf_form": {"errors": None, "posted_successfully_q": False}, "wf_paginate": {"pages": 1}, "recommendations": {"performed": True, "products_count": 4, "products": items[:4]},
        "additional_checkout_buttons": False, "powered_by_link": "", "current_page": 1, "current_tags": None, "predictive_search": {"performed": False}, "page_description": "", "page_image": None, "content_for_header": "",
    }


def section_defaults(theme: Path, kind: str, cache: dict) -> dict:
    if kind not in cache:
        m = re.search(r"\{%-?\s*schema\s*-?%\}(.*?)\{%-?\s*endschema", (theme / f"sections/{kind}.liquid").read_text(), re.S)
        schema = json.loads(m.group(1)) if m else {}
        pick = lambda rows: {s["id"]: s.get("default", False if s["type"] == "checkbox" else "") for s in rows if "id" in s and s["type"] != "link_list"}
        cache[kind] = {"settings": pick(schema.get("settings", [])), "blocks": {b["type"]: pick(b.get("settings", [])) for b in schema.get("blocks", [])}, "source": prepare((theme / f"sections/{kind}.liquid").read_text())}
    return cache[kind]


def draw(theme: Path, out: Path, site: Site) -> dict[str, str]:
    """Every template of the theme as a page. Returns {path: what it is}."""
    strings = json.loads((theme / "locales/en.default.json").read_text())
    env, shop, cache = environment(theme, strings), stand_in(site), {}
    current = json.loads((theme / "config/settings_data.json").read_text())["current"]
    current = {**{s["id"]: "" for g in json.loads((theme / "config/settings_schema.json").read_text()) for s in g.get("settings", []) if "id" in s}, **current}
    shutil.copytree(theme / "assets", out / "assets", dirs_exist_ok=True)
    (out / "assets/stand-in.js").write_text("")
    for n, (w, h, c) in enumerate(((900, 1200, "#b9a98c"), (1200, 800, "#8fa3a0"), (1000, 1000, "#a88c9a"))):
        img = Image.new("RGB", (w, h), c)
        ImageDraw.Draw(img).ellipse((w * 0.25, h * 0.2, w * 0.75, h * 0.8), fill="#f0ece4")
        img.save(out / f"assets/stand-in-{n}.png")
        if n == 2:
            img.save(out / "assets/stand-in.png")
    parsed: dict[str, object] = {}

    def section(sid: str, spec: dict, scope: dict) -> str:
        d = section_defaults(theme, spec["type"], cache)
        blocks = [{"id": b, "type": spec["blocks"][b]["type"], "shopify_attributes": "", "settings": {**d["blocks"].get(spec["blocks"][b]["type"], {}), **spec["blocks"][b].get("settings", {})}} for b in spec.get("block_order", [])]
        body = {"id": sid, "settings": {**d["settings"], **spec.get("settings", {})}, "blocks": blocks}
        for key in ("menu", "account_menu"):
            body["settings"][key] = {"links": [], "handle": "customer-account-main-menu"}
        if spec["type"] not in parsed:
            parsed[spec["type"]] = env.from_string(d["source"])
        inner = parsed[spec["type"]].render(**{**scope, "section": body})
        return f'<div id="shopify-section-{sid}" class="shopify-section">{inner}</div>'

    def group(name: str, scope: dict) -> str:
        data = json.loads((theme / f"sections/{name}.json").read_text())
        return "".join(section(k, data["sections"][k], scope) for k in data["order"])

    layouts = {n: env.from_string(prepare((theme / f"layout/{n}.liquid").read_text())) for n in ("theme", "password")}

    def page(path: str, template: str, what: str, layout: str = "theme", **over) -> None:
        data = json.loads((theme / f"templates/{template}.json").read_text())
        name, _, suffix = template.partition(".")
        scope = {**shop, "settings": current, "template": {"name": name, "suffix": suffix or None}, "canonical_url": f"https://example.org{path}", "page_title": over.pop("title", what), **over}
        scope["request"] = {**shop["request"], "page_type": name}
        scope.setdefault("page", {"url": path, "title": scope["page_title"], "content": "<p>Page text.</p>"})
        scope["wf"] = {}
        scope["wf"] = {"header-group": group("header-group", scope), "footer-group": group("footer-group", scope), "cart-drawer": section("cart-drawer", {"type": "cart-drawer"}, scope)} if layout == "theme" else {}
        scope["content_for_layout"] = "".join(section(k, data["sections"][k], scope) for k in data["order"])
        file = out / path.strip("/") / "index.html"
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(layouts[layout].render(**scope))
        done[path] = what

    done: dict[str, str] = {}
    page("/", "index", "Home", title=site.brand)
    for p in site.pages[1:]:
        if not adapter.is_shop(p):
            page(f"/pages/{adapter.handle(p)}/", f"page.{adapter.handle(p)}", p.label, page=shop["pages"][adapter.handle(p)], title=p.label)
    for n in (1, 2, 3, 4, 5):
        page(f"/products/p{n}/", "product", f"Product {n}", product=shop["items"][n - 1])
    page("/collections/all/", "collection", "All products")
    page("/collections/", "list-collections", "Collections", collections=[shop["collection"]])
    page("/cart/", "cart", "Cart")
    page("/empty/", "cart", "Empty cart", cart={**shop["cart"], "items": [], "item_count": 0})
    page("/search/", "search", "Search")
    page("/blogs/news/", "blog", "Blog")
    page("/blogs/news/first/", "article", "Article")
    page("/missing/", "404", "Not found")
    page("/any/", "page", "Any page")
    page("/password/", "password", "Password", layout="password")
    gift = env.from_string(prepare((theme / "templates/gift_card.liquid").read_text()))
    (out / "gift").mkdir(exist_ok=True)
    (out / "gift/index.html").write_text(gift.render(**{**shop, "settings": current}))
    return done


async def theme_check(theme: Path) -> list[dict]:
    proc = await asyncio.create_subprocess_exec("node", "themecheck.mjs", str(theme), cwd=config.TOOLS, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
    try:
        out, err = await asyncio.wait_for(proc.communicate(), 90)
    except asyncio.TimeoutError:
        proc.kill()
        raise
    if proc.returncode:
        raise ValueError(err.decode()[-200:])
    return json.loads(out.decode().strip().splitlines()[-1])


def same_words(static_html: str, shop_html: str) -> list[str]:
    """Lines of the approved page that the store's page lost."""
    flat = lambda t: re.sub(r"[^\w]+", " ", t).strip().lower()
    soup = BeautifulSoup(static_html, "lxml")
    theirs = flat(BeautifulSoup(shop_html, "lxml").get_text(" "))
    lost = []
    for el in soup.select("main :is(h1, h2, h3, p, li, dt, dd, figcaption, summary, label, .btn)"):
        if el.find(["p", "li", "h2", "h3", "label", "input"]) or el.find_parent(class_="s-products") or el.find_parent("form"):
            continue
        line = flat(el.get_text(" "))
        if len(line) > 2 and line not in theirs:
            lost.append(line[:80])
    return list(dict.fromkeys(lost))


SPOTS = """() => Object.fromEntries([...document.querySelectorAll('main :is(h1, h2, h3, p, li, .btn)')].filter(e => e.offsetParent && e.textContent.trim().length > 2 && !e.closest('form'))
  .map(e => { const r = e.getBoundingClientRect(); return [e.textContent.replace(/\\s+/g, ' ').trim(), [Math.round(r.left), Math.round(r.width)]]; }))"""


async def compare(ours: Server, shop: Server, pairs: list[tuple[str, str]]) -> list[dict]:
    """The store's page must look like the approved page: same height, same picture, within a small allowance."""
    out = []
    for a, b in pairs:
        shots, spots = [], []
        for server, path in ((ours, a), (shop, b)):
            async with browser.page(1440, 900, reduced_motion="reduce") as tab:
                await tab.goto(server.url + path, wait_until="load")
                await browser.settle(tab)
                await tab.add_style_tag(content=".site-head,.announce,.site-foot,footer,.cart-float{display:none!important}")
                box = await tab.evaluate("(() => { const r = document.querySelector('main').getBoundingClientRect(); return [r.width, r.height]; })()")
                spots.append(await tab.evaluate(SPOTS))
                raw = await tab.locator("main").screenshot(type="jpeg", quality=70, timeout=20_000)
            shots.append((box[1], np.asarray(Image.open(io.BytesIO(raw)).convert("RGB").resize((180, 400)), dtype=float)))
        tall = abs(shots[0][0] - shots[1][0]) / max(shots[0][0], 1)
        out.append({"page": b, "like": round(float(100 - np.abs(shots[0][1] - shots[1][1]).mean() / 2.55), 1), "taller": round(tall * 100, 1), "moved": [k[:40] for k, v in spots[0].items() if k in spots[1] and max(abs(v[0] - spots[1][k][0]), abs(v[1] - spots[1][k][1])) > 12]})
    return out


async def run(site: Site, build: Path, keep: Path | None = None) -> dict:
    """The gate: one result for the whole theme."""
    bad, notes = [], []
    with tempfile.TemporaryDirectory(prefix="wf-theme-") as tmp:
        theme, drawn = Path(tmp) / "theme", Path(tmp) / "shop"
        theme.mkdir()
        await adapter.export(site, build, theme)
        bad += [gates.fail("shopify-limit", "Platform Engineer", p) for p in adapter.problems(theme)]
        try:
            rows = await theme_check(theme)
            bad += [gates.fail("theme-check", "Platform Engineer", f"{r['file']} line {r['line']}: {r['message'][:140]}") for r in rows if r["level"] == "error"]
            notes.append(f"Theme Check: {sum(r['level'] == 'error' for r in rows)} errors, {sum(r['level'] == 'warning' for r in rows)} warnings")
        except (OSError, ValueError, asyncio.TimeoutError) as err:
            bad.append(gates.fail("theme-check", "Platform Engineer", f"Shopify's checker could not run: {str(err)[:120]}"))
        drawn.mkdir()
        pages = await asyncio.to_thread(draw, theme, drawn, site)
        for f in drawn.rglob("*.html"):
            text = f.read_text()
            where = "/" + f.parent.relative_to(drawn).as_posix().strip(".") + "/"
            bad += [gates.fail("missing-words", "Platform Engineer", f"no wording for {m}", where) for m in sorted(set(re.findall(r"MISSING:([\w.]+)", text)))]
            if re.search(r"\{\{|\{%", re.sub(r"<script.*?</script>", "", text, flags=re.S)):
                bad.append(gates.fail("raw-template", "Platform Engineer", "unrendered code is visible", where))
            ids = [m for m in re.findall(r'\sid="([^"]+)"', text)]
            twice = sorted({i for i in ids if ids.count(i) > 1})
            if twice:
                bad.append(gates.fail("duplicate-id", "Platform Engineer", f"id used twice: {', '.join(twice[:4])}", where))
        home = site.pages[0]
        pairs = [(p.path, "/" if p is home else f"/pages/{adapter.handle(p)}/") for p in site.pages if not adapter.is_shop(p)]
        for a, b in pairs:
            lost = same_words((build / a.strip("/") / "index.html").read_text(), (drawn / b.strip("/") / "index.html").read_text())
            bad += [gates.fail("lost-words", "Platform Engineer", f'the store page lost "{x}"', b) for x in lost[:4]]
        with Server(drawn, {}) as shop, Server(build, static.security_headers(site)) as ours:
            paths = list(pages)
            if site.exact:  # the design's own pages were settled against the design; here only the shop around them is judged
                paths = [p for p in paths if not p.startswith("/pages/") and p != "/"]
            wide, axe, cmp = await asyncio.gather(gates.gate_responsive(shop, paths), gates.gate_access(shop, [p for p in paths if p.startswith(("/products/p1", "/products/p3", "/collections", "/cart", "/search", "/missing", "/blogs", "/password"))] + ([] if site.exact else ["/"])),
                                                  compare(ours, shop, [x for x in pairs if not any(s.type == "products" for p in site.pages if p.path == x[0] for s in p.sections)]))
        mine = wide["failures"] + axe["failures"]
        if site.exact:
            mine = [f for f in mine if not str(f.get("section", "")).startswith(tuple(s.id for s in home.sections)) and f["rule"] not in ("tap-target", "clipped", "color-contrast", "label-content-name-mismatch")]
        bad += [{**f, "rule": f"store-{f['rule']}"} for f in mine]
        for row in cmp:
            if row["moved"]:
                bad.append(gates.fail("store-differs", "Platform Engineer", f'moved or resized: {"; ".join(row["moved"][:3])}', row["page"]))
            if row["like"] < 90 or row["taller"] > 6:
                bad.append(gates.fail("store-differs", "Platform Engineer", f"looks {row['like']}% like the approved page, height differs by {row['taller']}%", row["page"]))
        if cmp:
            notes.append(f"pages look {min(r['like'] for r in cmp)}% to {max(r['like'] for r in cmp)}% like the approved design")
        notes.insert(0, f"{len(pages)} store pages drawn")
        if keep:
            shutil.rmtree(keep, ignore_errors=True)
            shutil.copytree(drawn, keep)
    return gates.result("shopify", "Shopify store", bad, "; ".join(notes))
