import asyncio
import io
import json
import zipfile

import pytest
from PIL import Image

from app import brandkit, engine, fonts, legal, media, readers, sir, store
from app.adapters import static
from app.figma import assemble, client, decode, match, render, svg

BLUE, WHITE = {"r": 0, "g": 0.2, "b": 0.6, "a": 1}, {"r": 1, "g": 1, "b": 1, "a": 1}
solid = lambda c: [{"type": "SOLID", "color": c, "blendMode": "NORMAL"}]


def node(id, type, x, y, w, h, name="", **kw):
    return {"id": id, "type": type, "name": name or id, "absoluteBoundingBox": {"x": x, "y": y, "width": w, "height": h}, "absoluteRenderBounds": {"x": x, "y": y, "width": w, "height": h}, "size": {"x": w, "y": h},
            "relativeTransform": [[1, 0, 0], [0, 1, 0]], "fills": [], "strokes": [], "effects": [], **kw}


def words(id, x, y, w, h, text, size=20, **kw):
    return node(id, "TEXT", x, y, w, h, characters=text, fills=solid(BLUE), style={"fontFamily": "Figtree", "fontWeight": 600, "fontSize": size, "lineHeightPx": size * 1.2, "textAlignHorizontal": "LEFT", "textAlignVertical": "TOP", "textAutoResize": "HEIGHT"}, **kw)


def page():
    button = node("1:5", "FRAME", 100, 420, 200, 54, "Button", fills=solid(BLUE), cornerRadius=27, children=[words("1:6", 130, 437, 140, 20, "Contact us", 16)])
    icon = node("1:7", "VECTOR", 100, 600, 40, 40, "icon", fills=solid(BLUE), fillGeometry=[{"path": "M0 0L40 0L40 40Z", "windingRule": "NONZERO"}], relativeTransform=[[1, 0, 100], [0, 1, 600]])
    hero = node("1:2", "FRAME", 0, 0, 1440, 700, "Hero", fills=solid(WHITE), clipsContent=True, children=[words("1:3", 100, 200, 800, 80, "Makes good food great", 64), words("1:4", 100, 320, 600, 60, "Write to info@brand.test for an order. Lorem ipsum dolor."), button, icon])
    foot = node("1:8", "FRAME", 0, 700, 1440, 200, "Footer", fills=solid(BLUE), children=[words("1:9", 100, 760, 400, 24, "© 2026 Brand. All rights reserved.", 16)])
    return node("1:1", "FRAME", 0, 0, 1440, 900, "Home", fills=solid(WHITE), children=[hero, foot])


@pytest.mark.parametrize("link", ["https://www.figma.com/proto/AykwqszMBO6XTHeN4TArYQ/Name?node-id=128-72233&starting-point-node-id=128%3A72233&page-id=0%3A1", "figma.com/design/AykwqszMBO6XTHeN4TArYQ/Name?node-id=128-72233", "https://www.figma.com/file/AykwqszMBO6XTHeN4TArYQ/x?node-id=128:72233"])
def test_every_kind_of_share_link_is_understood(link):
    assert client.parse_link(link)["key"] == "AykwqszMBO6XTHeN4TArYQ" and client.parse_link(link)["node"] == "128:72233"


@pytest.mark.parametrize("link", ["", "https://evil.test/design/AykwqszMBO6XTHeN4TArYQ/x", "https://www.figma.com/board/AykwqszMBO6XTHeN4TArYQ/x", "https://www.figma.com/design/../../x"])
def test_other_links_are_refused_with_a_reason(link):
    with pytest.raises(client.FigmaError):
        client.parse_link(link)


def test_finished_pages_are_found_among_the_clutter():
    f = lambda i, n, x, y, w=1920, h=4000: {"id": i, "name": n, "type": "FRAME", "absoluteBoundingBox": {"x": x, "y": y, "width": w, "height": h}}
    outline = {"document": {"children": [{"id": "0:1", "children": [f("1", "Brand Home", 0, 0), f("2", "About Us", 2200, 0), f("3", "Shop Page", 4400, 0), f("4", "rival.com 1920w light", 0, 9000), f("5", "Old Home", 0, 9500), f("6", "Detail Page", 4400, 4200, 1920, 2000), f("7", "Home mobile", 9000, 0, 390, 4000)], "flowStartingPoints": []}]}}
    got = client.website(outline, "1", "0:1")
    assert [p["name"] for p in got["pages"]] == ["Brand Home", "About Us", "Shop Page", "Detail Page"] and got["mobile"] == {"1": "7"}


def test_a_design_becomes_an_exact_page(tmp_path):
    d = decode.Decoder(page())
    p = d.page()
    assert len(p["bands"]) == 2 and round(p["bands"][0]["h"]) == 700
    tk = decode.tokens([p])
    assert tk["families"] == ["Figtree"] and tk["buttons"]
    rows = [{"id": "1:1", "label": "Home", "slug": "", "path": "/"}, {"id": "9", "label": "Contact Us", "slug": "contact-us", "path": "/contact-us/"}]
    sem = assemble.meanings(p, rows, "1:1")
    assert sem["1:3"]["tag"] == "h1" and sem["1:5"]["href"] == "/contact-us/"
    fam = {"Figtree": asyncio.run(fonts.fetch_any("Figtree", [600], False))}
    site = sir.Site(brand="Brand", direction={"palette": assemble.palette(tk), "fonts": {"display": "Figtree", "text": "Figtree"}, "look": {}, "scale": "measured", "weight": 600, "art": "bauhaus"}, typefaces=list(fam.values()), exact={"legal_strip": False})
    from app import tokens
    tokens.normalise(site.direction)
    sig = next(n for n in decode.everything(p) if n["t"] == "art")
    art = {(sig["sig"], tuple(sig["crop"])): {"asset": "a1"}}
    text, raster, _ = svg.draw(d.art[sig["sig"]]["node"], d.art[sig["sig"]]["m"], d.art[sig["sig"]]["box"], "x", {})
    assert not raster and 'viewBox="100 600 40 40"' in text
    site.assets = {"a1": sir.Asset(id="a1", media={"svg": text, "w": 40, "h": 40})}
    assemble.build(site, [p], rows[:1], [sem], art, {}, fam, {}, {})
    asyncio.run(static.build(site, tmp_path / "b"))
    html = (tmp_path / "b/index.html").read_text()
    assert "<h1" in html and "Makes good food great" in html and html.count("<main") == 1 and "site-head" not in html
    css = (tmp_path / "b/page-home.css").read_text() + (tmp_path / "b/site.css").read_text()
    assert "left:6.944cqw" in css and "min-width:1200px" in css


def test_pictures_that_differ_score_low(tmp_path):
    a, b = Image.new("RGB", (960, 600), "white"), Image.new("RGB", (960, 600), "white")
    from PIL import ImageDraw
    ImageDraw.Draw(a).rectangle((100, 100, 400, 300), fill="navy")
    ImageDraw.Draw(b).rectangle((500, 100, 800, 300), fill="navy")
    a.save(tmp_path / "a.png")
    b.save(tmp_path / "b.png")
    frame = {"w": 960, "h": 600, "bands": [{"y": 0, "h": 600}], "painted": [0, 0, 960, 600]}
    assert match.compare(tmp_path / "a.png", tmp_path / "a.png", frame)["score"] == 100
    assert match.compare(tmp_path / "a.png", tmp_path / "b.png", frame)["score"] < 60


def test_hostile_text_in_a_design_is_escaped():
    evil = page()
    evil["children"][0]["children"][0]["characters"] = '<img src=x onerror=alert(1)>{x}'
    p = decode.Decoder(evil).page()
    out = render.Page(p, render.Sheet(), {}, {}, {}, {}, {}).band(p["bands"][0], 0)
    assert "<img src=x" not in out and "&lt;img" in out


def _job():
    return store.new_job("t", {"text": "x"}, "express", False)


def test_documents_fill_the_library():
    job = _job()
    html = b'<style>:root{--a:#104633}h1{font-family:"Museo",serif;color:#fbb61d}.b{border-radius:60px}</style><nav><a href="/x">Shop</a></nav><h1>Makes good food great</h1><p>We preserve the integrity of food. Write to info@brand.test any day.</p>'
    out = readers.store(job, "a.html", "html", readers._html(html, "a.html"))
    assert "#fbb61d" in out["colors"] and "Museo" in out["fonts"]
    readers.store(job, "t.json", "json", readers._json(json.dumps({"c": {"$value": "#123456"}, "fontFamily": "Lora", "radius": "12px"}).encode(), "t.json"))
    assert {p["name"] for p in brandkit.find(job, "color")} >= {"#123456", "#104633"}
    assert brandkit.find(job, "contact")[0]["name"] == "info@brand.test" and "Lora" in brandkit.brief(job)
    assert brandkit.find(job, text="integrity")


def test_photoshop_and_pdf_are_read(tmp_path):
    from psd_tools import PSDImage
    PSDImage.frompil(Image.new("RGB", (300, 200), "#104633")).save(tmp_path / "d.psd")
    f = readers.read(tmp_path / "d.psd", "d.psd")
    assert any(k.startswith("#10463") for k in f.colors) and f.pictures
    Image.new("RGB", (300, 200), "#fbb61d").save(tmp_path / "d.pdf")
    f = readers.read(tmp_path / "d.pdf", "brand.ai")
    assert f.pages and f.pictures


def test_bad_and_dangerous_files_are_refused(tmp_path):
    (tmp_path / "x.fig").write_bytes(b"fig")
    with pytest.raises(media.BadMedia, match="From a Figma design"):  # a .fig starts its own exact project instead
        readers.read(tmp_path / "x.fig", "x.fig")
    bomb = io.BytesIO()
    with zipfile.ZipFile(bomb, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("a.css", b"0" * 60_000_000)
    with pytest.raises(media.BadMedia):
        readers._zip(bomb.getvalue(), "b.zip")
    up = io.BytesIO()
    with zipfile.ZipFile(up, "w") as z:
        z.writestr("../../evil.css", "a{color:#ff0000}")
    assert not readers._zip(up.getvalue(), "u.zip").colors


def test_a_run_stops_at_its_limit_and_waiting_is_free():
    async def go():
        job = _job()
        real = engine.TIERS["express"]["limit"]
        engine.TIERS["express"]["limit"] = 2 / 60

        async def ask(ctx):
            await ctx.ask("q", kind="text", title="T", recommended=None)

        async def slow(ctx):
            await asyncio.sleep(30)
        try:
            engine.start(job, [ask, slow, slow])
            await asyncio.sleep(4)
            assert store.job(job)["status"] == "running"  # waiting for a person costs no time
            engine.answer(job, "q", "x")
            for _ in range(80):
                await asyncio.sleep(0.1)
                if store.job(job)["status"] != "running":
                    break
            assert store.job(job)["status"] == "error"
            assert any("could not be finished" in e.get("text", "") for e in store.events(job))
        finally:
            engine.TIERS["express"]["limit"] = real
    asyncio.run(go())


def test_addresses_are_not_real_estate():
    assert "real estate" not in legal.regulated("Plot No - D9, SIPCOT Industrial Growth Centre")


@pytest.mark.parametrize("headers,said", [({"x-figma-rate-limit-type": "low", "x-figma-plan-tier": "pro"}, "Viewer there"), ({"x-figma-rate-limit-type": "low", "x-figma-plan-tier": "starter"}, "Starter team"), ({}, "limit is used up")])
def test_a_figma_limit_is_explained(headers, said):
    text = client.limited(293393, headers)
    assert said in text and "limit" in text.lower() and "duplicate the file" in text and "3.4 days" in text


def test_a_second_home_design_never_takes_the_front_page(tmp_path):
    p1, p2 = decode.Decoder(page()).page(), decode.Decoder(page()).page()
    rows = assemble.page_rows([{"id": "1:1", "name": "Nambisan Home"}, {"id": "2:1", "name": "Home Page"}], "Nambisan")
    assert [r["path"] for r in rows] == ["/", "/home-2/"]
    site = sir.Site(brand="Brand", direction={"palette": assemble.palette(decode.tokens([p1])), "fonts": {"display": "Figtree", "text": "Figtree"}, "look": {}, "scale": "measured", "weight": 600, "art": "bauhaus"}, exact={"legal_strip": False})
    from app import tokens
    tokens.normalise(site.direction)
    fam = {"Figtree": asyncio.run(fonts.fetch_any("Figtree", [600], False))}
    assemble.build(site, [p1, p2], rows, [assemble.meanings(p1, rows, "1:1"), assemble.meanings(p2, rows, "2:1")], {}, {}, fam, {}, {})
    ids = [p.id for p in site.pages]
    assert ids.count("home") == 1 and len(set(ids)) == len(ids) and [p.path for p in site.pages][:2] == ["/", "/home-2/"]


def test_a_declined_legal_line_is_the_owners_choice_not_a_fault():
    from app import design
    out = design.soften({"gates": [{"name": "Privacy", "status": "fail", "detail": "x", "failures": [{"rule": "privacy-link", "page": "/"}]}]}, declined_legal=True)
    assert out["green"] and out["gates"][0]["status"] == "warn" and "You chose" in out["gates"][0]["detail"]
