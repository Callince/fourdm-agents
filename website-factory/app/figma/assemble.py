"""From decoded pages to a site: what each part means, where each link goes, and the finished sections."""
from __future__ import annotations

import re
from collections import Counter

from .. import color, fonts, sir
from .client import label, slug
from .decode import everything, is_button, tokens, walk, words
from .render import POLISH, SHELL, Page, Sheet

LEGAL = {"privacy", "terms", "accessibility", "credits"}
norm = lambda s: re.sub(r"[^a-z0-9 ]+", " ", s.lower().replace("’", "").replace("'", "")).strip()
STOP = {"page", "the", "our", "us", "of", "and", "a", "to", "your", "now", "more", "all", "view", "product", "products", "detail", "pure"}


def keywords(s: str) -> set[str]:
    return {w for w in norm(s).split() if w not in STOP and len(w) > 2}


def find_page(text: str, pages: list[dict], near: str = "", here: str = "") -> str:
    """The page a label most likely points at. '' when nothing fits."""
    t = norm(text)
    if not t:
        return ""
    if t in ("home", "back to home", "go home"):
        return "/"
    if t in ("back to top", "top"):
        return "#top"
    for p in pages:
        names = {norm(p["label"]), norm(p["slug"].replace("-", " ")), norm(re.sub(r"(?i)\bpage\b", "", p["label"]))}
        if t in names:
            return p["path"]
    want = keywords(text)
    score = lambda p, w: len(w & keywords(p["label"] + " " + p["slug"].replace("-", " ")))
    best = max(pages, key=lambda p: (score(p, want), -len(p["label"])), default=None)
    if best and score(best, want) and len(want) <= 5:
        return best["path"]
    if re.search(r"\b(buy|add to cart|order now|shop now)\b", t) and near:  # a product's own page comes before the shop
        wants, detail = keywords(near), [p for p in pages if re.search(r"detail|product", p["slug"]) and p["path"] != here]
        best = max(detail, key=lambda p: (score(p, wants), "detail" in p["slug"]), default=None)
        if best and score(best, wants):
            return best["path"]
    if re.search(r"\b(shop|buy|order|explore our products|products|explore products|add to cart|view products)\b", t):
        hit = next((p for p in pages if re.search(r"shop|products?|store", p["slug"])), None)
        if hit:
            return hit["path"]
    if re.search(r"\b(contact|enquir|get in touch|reach|talk to|write to)\b", t):
        hit = next((p for p in pages if "contact" in p["slug"]), None)
        if hit:
            return hit["path"]
    if re.search(r"\b(know more|read more|learn more|explore( now)?|view( all)?|see more|discover|shop now|buy now)\b", t) and near:
        want = keywords(near)
        best = max(pages, key=lambda p: score(p, want), default=None)
        if best and score(best, want):
            return best["path"]
    return ""


def contact_link(text: str) -> str:
    t = text.strip()
    if re.fullmatch(r"[\w.+-]+@[\w-]+(\.[\w-]+)+", t):
        return f"mailto:{t}"
    if re.fullmatch(r"\+?[\d][\d\s().-]{7,16}\d", t):
        return "tel:" + re.sub(r"[^\d+]", "", t)
    return ""


def meanings(page: dict, pages: list[dict], pid: str) -> dict[str, dict]:
    """Headings, links, fields and landmarks, read from size, place and wording. A model may refine this later."""
    sem: dict[str, dict] = {}
    put = lambda i, **kw: sem.setdefault(i, {}).update(kw)
    pinned = {id(n) for p in page["pinned"] for n in walk(p)}
    every = list(everything(page))
    texts = [n for n in every if n["t"] == "text"]
    parent: dict[str, dict] = {}
    for n in every:
        for k in n.get("kids") or []:
            parent[k["id"]] = n
    body = [n for n in texts if id(n) not in pinned and any(c.isalpha() for c in words(n["text"]))]
    # headings
    if body:
        early = [n for n in body if n["y"] < page["h"] * 0.35] or body
        biggest = max(early, key=lambda n: (n["text"]["size"] * (1.15 if len(words(n["text"])) < 90 else 0.6), -n["y"]))
        put(biggest["id"], tag="h1")
        sizes = Counter(round(n["text"]["size"]) for n in body)
        prose = max(sizes, key=lambda s: sizes[s] * (1 if s <= 24 else 0))
        for n in body:
            if n is biggest:
                continue
            size, text = n["text"]["size"], words(n["text"])
            if size >= max(34, prose * 1.9) and len(text) < 120:
                put(n["id"], tag="h2")
            elif size >= prose * 1.3 and size >= 19 and len(text) < 110 and n["text"]["weight"] >= 500:
                put(n["id"], tag="h3")
        order, last = sorted((n for n in body if n["id"] in sem and "tag" in sem[n["id"]]), key=lambda n: (n["y"], n["x"])), 0
        for n in order:  # levels never jump
            level = int(sem[n["id"]]["tag"][1])
            level = min(level, last + 1) if last else level
            put(n["id"], tag=f"h{level}")
            last = level
    # links by wording
    near_text = lambda n: " ".join(words(t["text"]) for t in texts if abs(t["y"] - n["y"]) < 520 and t is not n and abs(t["x"] + t["w"] / 2 - n["x"] - n["w"] / 2) < 420 and t["text"]["size"] >= 18)[:200]
    for n in every:
        for a in n.get("acts") or []:
            if a["kind"] in ("go", "overlay"):
                hit = next((p for p in pages if p["id"] == a["to"]), None)
                if hit:
                    put(n["id"], href=hit["path"])
            elif a["kind"] == "url":
                put(n["id"], href=a["to"])
            elif a["kind"] == "scroll":
                put(n["id"], href="#top")
    for n in texts:
        text = words(n["text"])
        direct = contact_link(text)
        if direct:
            put(n["id"], href=direct)
    for n in every:
        if not is_button(n) or "href" in sem.get(n["id"], {}):
            continue
        t = next(k for k in walk(n) if k["t"] == "text")
        here = next((p["path"] for p in pages if p["id"] == pid), "")
        href = find_page(words(t["text"]), pages, near_text(n), here)
        if href and href != here:
            put(n["id"], href=href)
    in_button = {k["id"] for n in every if is_button(n) for k in walk(n) if k["t"] == "text"}
    foot = page["bands"][-1]["y"] if page["bands"] else page["h"]
    for n in texts:
        if n["id"] in in_button or "href" in sem.get(n["id"], {}):
            continue
        short = len(words(n["text"])) <= 32
        if short and (id(n) in pinned or (n["y"] >= foot and n["text"]["size"] <= 22)) or re.fullmatch(r"(?i)(read|know|learn|view|see) (more|all)", words(n["text"])):
            href = find_page(words(n["text"]), pages, near_text(n))
            if href and (id(n) in pinned or "tag" not in sem.get(n["id"], {}) or re.search(r"(?i)more|all", words(n["text"]))):
                put(n["id"], href=href)
    # the menu
    groups = [n for n in every if id(n) in pinned and n["t"] == "box"]
    menus = [g for g in groups if sum(1 for k in walk(g) if k["t"] == "text" and sem.get(k["id"], {}).get("href", "").startswith("/")) >= 3]
    if menus:
        put(min(menus, key=lambda g: g["w"] * g["h"])["id"], tag="nav", label="Main")
    marks = [n for n in every if id(n) in pinned and n["t"] in ("art", "box") and (re.search(r"logo|brand", n.get("name", ""), re.I)) and n["w"] < 420]
    for m in marks[:1]:
        put(m["id"], href="/", label="Home")
    # forms: fields sit together with a sending button
    send = [n for n in every if is_button(n) and re.search(r"(?i)\b(submit|send|apply|subscribe|request|enquire)\b", words(next(k for k in walk(n) if k["t"] == "text")["text"]))]
    for s in send:
        up = parent.get(s["id"])
        while up is not None:
            found = [f for f in walk(up) if f["t"] == "box" and f is not s and field_like(f)]
            if len(found) >= 2 or (found and up["w"] < page["w"] * 0.8):
                put(up["id"], tag="form")
                put(s["id"], submit=True)
                sem[s["id"]].pop("href", None)
                for f in found:
                    put(f["id"], field=field_of(f, texts))
                for c in walk(up):
                    if c["t"] == "box" and 12 <= c["w"] <= 34 and abs(c["w"] - c["h"]) < 4 and (c.get("css") or {}).get("stroke") and not c.get("kids"):
                        beside = next((t for t in texts if 0 < t["x"] - (c["x"] + c["w"]) < 60 and abs(t["y"] + t["h"] / 2 - c["y"] - c["h"] / 2) < 24), None)
                        if beside:
                            put(c["id"], field={"type": "checkbox", "label": words(beside["text"])[:120], "name": "consent", "required": True})
                break
            up = parent.get(up["id"])
    # questions that open
    asks = [n for n in texts if words(n["text"]).endswith("?") and id(n) not in pinned]
    if len(asks) >= 3:
        for n in asks:
            card = parent.get(n["id"])
            while card is not None and not (card.get("css") or {}).get("background") and card["w"] < page["w"] * 0.8:
                card = parent.get(card["id"])
            if card is not None and card["w"] < page["w"] * 0.8:
                put(card["id"], question=True)
    return sem


def field_like(f: dict) -> bool:
    css = f.get("css") or {}
    if not (css.get("stroke") or css.get("background")) or is_button(f) and (css.get("radius") or [0])[0] == "50%":
        return False
    texts = [k for k in walk(f) if k["t"] == "text"]
    deep = any(k["t"] == "box" and field_like(k) for k in f.get("kids") or [])
    marks = [t for t in texts if len(words(t["text"])) <= 2]
    return 34 <= f["h"] <= 320 and f["w"] >= 150 and len(texts) - len(marks) <= 1 and not deep and (not texts or max(len(words(t["text"])) for t in texts) < 60) and not any(k["t"] == "art" and k["w"] > 60 for k in walk(f))


def field_of(f: dict, texts: list[dict]) -> dict:
    inside = max((k for k in walk(f) if k["t"] == "text"), key=lambda k: len(words(k["text"])), default=None)
    above = [t for t in texts if 0 < f["y"] - (t["y"] + t["h"]) < 40 and abs(t["x"] - f["x"]) < 40]
    name = words((above[-1] if above else inside)["text"]) if (above or inside) else "Message"
    t = norm(name + " " + (words(inside["text"]) if inside else ""))
    kind = "textarea" if f["h"] > 90 else "email" if "mail" in t else "tel" if re.search(r"phone|mobile|contact no|number", t) else "file" if re.search(r"resume|cv|upload|attach", t) else "select" if re.search(r"select|choose", t) else "text"
    return {"type": kind, "label": re.sub(r"[*:]", "", name).strip() or "Field", "name": "message" if kind == "textarea" else re.sub(r"[^a-z0-9]+", "_", norm(name)).strip("_")[:30] or "field", "required": kind != "file" and "optional" not in t}


# ---- the whole site ---------------------------------------------------------------------------------------
def page_rows(frames: list[dict], brand: str) -> list[dict]:
    rows, seen = [], set()
    for n, f in enumerate(frames):
        s = "" if n == 0 else slug(f["name"], brand)
        if n and s in ("home", "index", ""):  # those addresses mean the front page; a second "home" design gets its own
            s = f"{s or 'page'}-{n + 1}"
        while s and s in seen:
            s += "-2"
        seen.add(s)
        rows.append({"id": f["id"], "label": "Home" if n == 0 else label(re.sub(r"(?i)\bpage\b", "", f["name"])), "slug": s, "path": "/" if not s else f"/{s}/"})
    return rows


def palette(tk: dict) -> dict:
    """The design's own colours, mapped to the roles the legal pages need."""
    hexes = [c for c in tk["colors"] if re.fullmatch(r"#[0-9a-f]{6}", c["value"])]
    light = lambda c: color.luminance(c["value"]) if hasattr(color, "luminance") else sum(int(c["value"][i:i + 2], 16) for i in (1, 3, 5)) / 765
    surfaces = [c for c in hexes if "surface" in c["as"]] or hexes
    inks = [c for c in hexes if "text" in c["as"]] or hexes
    sat = lambda c: (lambda v: max(v) - min(v))([int(c["value"][i:i + 2], 16) for i in (1, 3, 5)])
    bg = max(surfaces, key=light)["value"] if surfaces else "#ffffff"
    ink = min(inks, key=light)["value"] if inks else "#1a1a1a"
    vivid = sorted((c for c in hexes if sat(c) > 60), key=lambda c: -c["uses"])
    accent = next((c["value"] for c in vivid if light(c) < 0.4), vivid[0]["value"] if vivid else ink)
    second = next((c["value"] for c in vivid if c["value"] != accent), accent)
    deep = min((c for c in surfaces), key=light, default={"value": ink})["value"]
    return {"bg": bg, "ink": ink, "accent": accent, "second": second, "deep": deep}


def undertone(pages: list[dict], files: dict) -> None:
    """The colour a photo has where its words sit, so the words keep their contrast when a phone moves them off it."""
    from PIL import Image
    for page in pages:
        for n in everything(page):
            texts = [k for k in walk(n) if k["t"] == "text" and k.get("ink")] if n.get("photos") and n["w"] > page["w"] * 0.8 else []
            path = files.get(n["photos"][0]["ref"]) if texts else None
            if not path:
                continue
            try:
                with Image.open(path) as img:
                    w, h = img.size
                    x0, x1 = min(t["ink"][0] for t in texts) - n["x"], max(t["ink"][0] + t["ink"][2] for t in texts) - n["x"]
                    part = img.convert("RGB").crop((max(0, round(x0 / n["w"] * w)), round(h * 0.2), max(1, min(w, round(x1 / n["w"] * w))), round(h * 0.75)))
                    n["under"] = "#%02x%02x%02x" % part.resize((1, 1), Image.BOX).getpixel((0, 0))
            except OSError:
                continue


def build(site: sir.Site, pages: list[dict], rows: list[dict], sems: list[dict], art: dict, photos: dict, ready: dict, stand_in: dict, states: dict, draft: bool = False) -> sir.Site:
    """Render every page into sections. The same input always gives the same site."""
    sheet = Sheet()
    families = {name: fonts.stack(f) for name, f in ready.items()}
    for name, other in stand_in.items():
        families[name] = f"'{name}',{other}"
    css_type = lambda p: max((n["text"] for n in everything(p) if n["t"] == "text"), key=lambda t: 1 if t["size"] >= 18 else 0, default=None)
    tk = tokens(pages)
    pal = palette(tk)
    site.pages = [p for p in site.pages if p.id in LEGAL]
    made: list[sir.Page] = []
    taken: set[str] = set()
    for n, (page, row, sem) in enumerate(zip(pages, rows, sems)):
        sheet.page()
        r = Page(page, sheet, art, photos, families, sem, states, draft)
        pid = "home" if n == 0 else re.sub(r"[^a-z0-9]+", "-", row["slug"]) or f"page-{n}"
        if n and (pid == "home" or pid in taken):  # only the first page is the front page; every other page keeps its own address
            pid = f"{pid}-{n}"
        taken.add(pid)
        sections: list[sir.Section] = []
        add = lambda role, body, name: sections.append(sir.Section(id=f"{pid}-{role}-{len(sections) + 1}", type="bespoke", content={"html": body, "role": role, "idea": name}))
        if page["pinned"]:
            menu, seen = [], set()
            for p in page["pinned"]:
                for k in sorted((k for k in walk(p) if k["t"] == "text"), key=lambda k: (round(k["y"] / 14), k["x"])):
                    href = sem.get(k["id"], {}).get("href", "")
                    if href.startswith("/") and (href, words(k["text"])) not in seen:
                        seen.add((href, words(k["text"])))
                        menu.append({"href": href, "label": words(k["text"]).capitalize() if words(k["text"]).isupper() else words(k["text"])})
            listed = {m["href"] for m in menu}
            menu += [{"href": w["path"], "label": w["label"]} for w in rows if w["path"] not in listed and not re.search(r"detail", w["slug"])]
            logo = next(({"w": k["w"], "h": k["h"], "asset": r.art[(k["sig"], tuple(round(c, 4) for c in k["crop"]))]["asset"]} for p in page["pinned"] for k in walk(p) if k["t"] == "art" and (sem.get(k["id"], {}).get("href") == "/" or re.search(r"logo", k.get("name", ""), re.I)) and (k["sig"], tuple(round(c, 4) for c in k["crop"])) in r.art), None)
            t = css_type(page)
            add("header", r.header(menu, logo, pal["ink"], families.get(t["family"], "inherit") if t else "inherit"), "header")
        last = len(page["bands"]) - 1
        for k, g in enumerate(page["bands"]):
            text = " ".join(words(x["text"]) for i in g["items"] for x in walk(i) if x["t"] == "text")
            foot = k == last and (re.search(r"(?i)©|copyright|all rights reserved", text) or g["y"] > page["h"] * 0.8 and last > 2)
            back = f' style-bg="{page["background"]}"'
            name = sheet.add(f"background:{page['background']}", "", "")
            _ = back
            add("footer" if foot else "main", f'<div class="fx {name}"{" id=top" if False else ""}>{r.band(g, k)}</div>', (text[:60] or f"band {k + 1}"))
        head = next((words(x["text"]) for x in everything(page) if x["t"] == "text" and sem.get(x["id"], {}).get("tag") == "h1"), row["label"])
        made.append(sir.Page(id=pid, path=row["path"], label=row["label"][:24], title=row.get("title") or (f"{site.brand} | {head}" if n == 0 else f"{row['label']} | {site.brand}")[:65], description=(row.get("description") or first_sentences(page, site.brand))[:158],
                             schema_type="ContactPage" if "contact" in row["slug"] else "AboutPage" if "about" in row["slug"] else "WebPage", in_nav=n > 0 and "detail" not in row["slug"], sections=sections))
    site.pages = made + site.pages
    shared, each = sheet.split()
    skin = SHELL + (POLISH if site.exact.get("enhance", True) else "")
    site.bespoke_css = skin + sheet.css()
    site.exact["css"] = {"shared": skin + shared, **{p.id: c for p, c in zip(made, each)}}
    site.exact.update(base=pages[0]["w"], pages=[p["id"] for p in pages])
    return site


def first_sentences(page: dict, brand: str) -> str:
    prose = [words(n["text"]) for n in sorted((n for n in everything(page) if n["t"] == "text"), key=lambda n: n["y"]) if len(words(n["text"])) > 60 and "lorem" not in words(n["text"]).lower()]
    text = " ".join(prose)[:400] or f"{brand}: {page['name']}. Read more about what we make, how we work and how to reach us."
    cut = re.match(r"^(.{90,156}?[.!?])(\s|$)", text) or re.match(r"^(.{90,152})\s", text)
    return cut.group(1) if cut else text[:155]
