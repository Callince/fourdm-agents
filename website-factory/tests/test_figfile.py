"""A design read from Figma's own saved file (.fig): no Figma API, no limits. Proven on a real .fig built here in
Figma's binary format (kiwi schema inside the file, zlib-compressed chunks, zip with pictures)."""
import asyncio
import hashlib
import io
import struct
import zipfile
import zlib

import pytest
from PIL import Image

from app.figma import client, decode, figfile

# ---- a minimal kiwi writer (the format Figma uses inside .fig) ----------------------------------------------
BUILTIN = {"bool": -1, "byte": -2, "int": -3, "uint": -4, "float": -5, "string": -6}


def uv(n):
    out = bytearray()
    while True:
        b = n & 127
        n >>= 7
        out.append(b | (128 if n else 0))
        if not n:
            return bytes(out)


def sv(n):
    return uv((n << 1) ^ (n >> 31) if n >= 0 else ((~n) << 1) | 1)


def fl(x):
    bits = struct.unpack("<I", struct.pack("<f", x))[0]
    bits = ((bits >> 23) | (bits << 9)) & 0xFFFFFFFF
    return b"\x00" if (bits & 255) == 0 and x == 0 else struct.pack("<I", bits)


def st(s):
    return s.encode() + b"\x00"


SCHEMA = [
    ("NodeType", "ENUM", [("DOCUMENT", 0), ("CANVAS", 1), ("FRAME", 2), ("TEXT", 3), ("RECTANGLE", 4), ("VECTOR", 5), ("SYMBOL", 6), ("INSTANCE", 7)]),
    ("PaintType", "ENUM", [("SOLID", 0), ("IMAGE", 1)]),
    ("GUID", "STRUCT", [("sessionID", "uint", 0), ("localID", "uint", 0)]),
    ("Color", "STRUCT", [("r", "float", 0), ("g", "float", 0), ("b", "float", 0), ("a", "float", 0)]),
    ("Vector", "STRUCT", [("x", "float", 0), ("y", "float", 0)]),
    ("Matrix", "STRUCT", [("m00", "float", 0), ("m01", "float", 0), ("m02", "float", 0), ("m10", "float", 0), ("m11", "float", 0), ("m12", "float", 0)]),
    ("ParentIndex", "MESSAGE", [("guid", "GUID", 0), ("position", "string", 0)]),
    ("Image", "MESSAGE", [("hash", "byte[]", 0)]),
    ("Paint", "MESSAGE", [("type", "PaintType", 0), ("color", "Color", 0), ("opacity", "float", 0), ("visible", "bool", 0), ("image", "Image", 0)]),
    ("FontName", "MESSAGE", [("family", "string", 0), ("style", "string", 0)]),
    ("TextData", "MESSAGE", [("characters", "string", 0)]),
    ("Path", "MESSAGE", [("commandsBlob", "uint", 0)]),
    ("GUIDPath", "MESSAGE", [("guids", "GUID[]", 0)]),
    ("SymbolData", "MESSAGE", [("symbolID", "GUID", 0), ("symbolOverrides", "NodeChange[]", 0)]),
    ("Glyph", "MESSAGE", [("commandsBlob", "uint", 0), ("position", "Vector", 0), ("fontSize", "float", 0), ("firstCharacter", "uint", 0)]),
    ("Baseline", "MESSAGE", [("firstCharacter", "uint", 0), ("endCharacter", "uint", 0), ("lineY", "float", 0), ("width", "float", 0)]),
    ("DerivedTextData", "MESSAGE", [("glyphs", "Glyph[]", 0), ("baselines", "Baseline[]", 0)]),
    ("NodeChange", "MESSAGE", [("guid", "GUID", 0), ("parentIndex", "ParentIndex", 0), ("type", "NodeType", 0), ("name", "string", 0), ("visible", "bool", 0), ("size", "Vector", 0),
                               ("transform", "Matrix", 0), ("fillPaints", "Paint[]", 0), ("textData", "TextData", 0), ("fontName", "FontName", 0), ("fontSize", "float", 0),
                               ("symbolData", "SymbolData", 0), ("guidPath", "GUIDPath", 0), ("overrideKey", "GUID", 0), ("fillGeometry", "Path[]", 0), ("cornerRadius", "float", 0), ("derivedTextData", "DerivedTextData", 0), ("opacity", "float", 0)]),
    ("Blob", "MESSAGE", [("bytes", "byte[]", 0)]),
    ("Message", "MESSAGE", [("type", "uint", 0), ("nodeChanges", "NodeChange[]", 0), ("blobs", "Blob[]", 0)]),
]
INDEX = {name: n for n, (name, _, _) in enumerate(SCHEMA)}


def schema_bytes():
    out = bytearray(uv(len(SCHEMA)))
    for name, kind, fields in SCHEMA:
        out += st(name) + bytes([["ENUM", "STRUCT", "MESSAGE"].index(kind)]) + uv(len(fields))
        for k, f in enumerate(fields):
            if kind == "ENUM":
                out += st(f[0]) + sv(0) + b"\x00" + uv(f[1])
            else:
                t = f[1].rstrip("[]")
                out += st(f[0]) + sv(BUILTIN[t] if t in BUILTIN else INDEX[t]) + (b"\x01" if f[1].endswith("[]") else b"\x00") + uv(k + 1)
    return bytes(out)


def enc(type_name, value):
    name, kind, fields = SCHEMA[INDEX[type_name]]
    if kind == "ENUM":
        return uv(dict(fields)[value])
    out = bytearray()
    for k, (fname, ftype, _) in enumerate(fields):
        if kind == "MESSAGE" and fname not in value:
            continue
        if kind == "MESSAGE":
            out += uv(k + 1)
        out += enc_value(ftype, value[fname])
    if kind == "MESSAGE":
        out += uv(0)
    return bytes(out)


def enc_value(ftype, v):
    if ftype == "byte[]":
        return uv(len(v)) + bytes(v)
    if ftype.endswith("[]"):
        return uv(len(v)) + b"".join(enc_value(ftype[:-2], x) for x in v)
    return {"bool": lambda: b"\x01" if v else b"\x00", "uint": lambda: uv(v), "int": lambda: sv(v), "float": lambda: fl(v), "string": lambda: st(v)}.get(ftype, lambda: enc(ftype, v))()


def g(s, l):
    return {"sessionID": s, "localID": l}


def m(x, y):
    return {"m00": 1.0, "m01": 0.0, "m02": float(x), "m10": 0.0, "m11": 1.0, "m12": float(y)}


def under(parent, pos):
    return {"guid": parent, "position": pos}


def solid(r, gg, b):
    return [{"type": "SOLID", "color": {"r": r, "g": gg, "b": b, "a": 1.0}, "opacity": 1.0, "visible": True}]


PNG = io.BytesIO()
Image.new("RGB", (64, 48), (200, 120, 40)).save(PNG, "PNG")
HASH = hashlib.sha1(PNG.getvalue()).digest()
BOX = bytes([0, 1]) + struct.pack("<2f", 0, 0) + bytes([2]) + struct.pack("<2f", 0.6, 0) + bytes([2]) + struct.pack("<2f", 0.6, 0.7) + bytes([2]) + struct.pack("<2f", 0, 0.7) + bytes([0])
ICON = bytes([1]) + struct.pack("<2f", 0, 0) + bytes([2]) + struct.pack("<2f", 24, 0) + bytes([2]) + struct.pack("<2f", 24, 24) + bytes([0])


def design():
    nodes = [
        {"guid": g(0, 0), "type": "DOCUMENT", "name": "Document"},
        {"guid": g(0, 1), "parentIndex": under(g(0, 0), "!"), "type": "CANVAS", "name": "Website"},
        {"guid": g(0, 2), "parentIndex": under(g(0, 0), "#"), "type": "CANVAS", "name": "Internal Only Canvas"},
        # a reusable button, kept on the internal canvas as Figma does
        {"guid": g(5, 1), "parentIndex": under(g(0, 2), "!"), "type": "SYMBOL", "name": "Button", "size": {"x": 200.0, "y": 56.0}, "transform": m(0, 0), "fillPaints": solid(0.9, 0.34, 0.18), "cornerRadius": 12.0},
        {"guid": g(5, 2), "parentIndex": under(g(5, 1), "!"), "type": "TEXT", "name": "Label", "size": {"x": 140.0, "y": 24.0}, "transform": m(30, 16), "textData": {"characters": "Button"},
         "fontName": {"family": "Inter", "style": "Semi Bold"}, "fontSize": 18.0, "fillPaints": solid(1, 1, 1)},
        # the home page
        {"guid": g(1, 2), "parentIndex": under(g(0, 1), "!"), "type": "FRAME", "name": "Home", "size": {"x": 1440.0, "y": 1000.0}, "transform": m(0, 0), "fillPaints": solid(1, 1, 1)},
        {"guid": g(1, 3), "parentIndex": under(g(1, 2), "!"), "type": "TEXT", "name": "Headline", "size": {"x": 700.0, "y": 80.0}, "transform": m(96, 160), "textData": {"characters": "Printed by hand in Jaipur"},
         "fontName": {"family": "Fraunces", "style": "Bold"}, "fontSize": 64.0, "fillPaints": solid(0.1, 0.17, 0.23),
         "derivedTextData": {"glyphs": [{"commandsBlob": 1, "position": {"x": float(10 + 50 * k), "y": 60.0}, "fontSize": 64.0, "firstCharacter": k} for k in range(6)],
                             "baselines": [{"firstCharacter": 0, "endCharacter": 25, "lineY": 4.0, "width": 610.0}]}},
        {"guid": g(1, 4), "parentIndex": under(g(1, 2), "#"), "type": "RECTANGLE", "name": "Photo", "size": {"x": 600.0, "y": 450.0}, "transform": m(780, 120),
         "fillPaints": [{"type": "IMAGE", "opacity": 1.0, "visible": True, "image": {"hash": list(HASH)}}]},
        {"guid": g(1, 5), "parentIndex": under(g(1, 2), "$"), "type": "INSTANCE", "name": "Button", "size": {"x": 200.0, "y": 56.0}, "transform": m(96, 320),
         "symbolData": {"symbolID": g(5, 1), "symbolOverrides": [{"guidPath": {"guids": [g(5, 2)]}, "textData": {"characters": "Talk to us"}}]}},
        {"guid": g(1, 6), "parentIndex": under(g(1, 2), "%"), "type": "VECTOR", "name": "Arrow", "size": {"x": 24.0, "y": 24.0}, "transform": m(96, 420), "fillPaints": solid(0.1, 0.17, 0.23), "fillGeometry": [{"commandsBlob": 0}]},
        {"guid": g(1, 9), "parentIndex": under(g(0, 1), "#"), "type": "FRAME", "name": "Contact", "size": {"x": 1440.0, "y": 900.0}, "transform": m(1540, 0), "fillPaints": solid(1, 1, 1)},
        # an older version the designer faded out: not a page
        {"guid": g(1, 20), "parentIndex": under(g(0, 1), "$"), "type": "FRAME", "name": "Home Page", "size": {"x": 1440.0, "y": 900.0}, "transform": m(3080, 0), "fillPaints": solid(1, 1, 1), "opacity": 0.0},
    ]
    message = enc("Message", {"type": 1, "nodeChanges": nodes, "blobs": [{"bytes": list(ICON)}, {"bytes": list(BOX)}]})
    chunks = [zlib.compress(schema_bytes()), zlib.compress(message)]
    canvas = b"fig-kiwi" + struct.pack("<I", 48) + b"".join(struct.pack("<I", len(c)) + c for c in chunks)
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_STORED) as z:
        z.writestr("canvas.fig", canvas)
        z.writestr("meta.json", '{"file_name": "Neel House"}')
        z.writestr(f"images/{HASH.hex()}", PNG.getvalue())
    return out.getvalue()


@pytest.fixture()
def fig(tmp_path):
    path = tmp_path / "Neel House.fig"
    path.write_bytes(design())
    return path


def walk(n):
    yield n
    for k in n.get("children") or []:
        yield from walk(k)


def test_a_saved_figma_file_is_read_whole_without_the_api(fig):
    f = figfile.FileFigma("FigFileTestKey0123456789", fig)
    outline = asyncio.run(f.outline())
    assert [p["name"] for p in outline["document"]["children"]] == ["Website"], "Figma's internal canvas is not a page"
    found = client.website(outline, "1:2")
    assert [p["name"] for p in found["pages"]] == ["Home", "Contact"]
    doc = asyncio.run(f.nodes(["1:2"]))["1:2"]["document"]
    by = {n["id"]: n for n in walk(doc)}
    head = by["1:3"]
    assert head["characters"] == "Printed by hand in Jaipur" and head["style"]["fontFamily"] == "Fraunces" and head["style"]["fontWeight"] == 700 and head["style"]["fontSize"] == 64
    assert head["absoluteBoundingBox"] == {"x": 96.0, "y": 160.0, "width": 700.0, "height": 80.0}
    button = by["1:5"]
    assert button["type"] == "INSTANCE" and button["fills"][0]["color"]["r"] == pytest.approx(0.9, abs=1e-3) and button["cornerRadius"] == 12
    label = by["I1:5;5:2"]
    assert label["characters"] == "Talk to us", "the placed button carries its own words, not the component's"
    assert label["style"]["fontWeight"] == 600 and label["absoluteBoundingBox"]["x"] == 126 and label["absoluteBoundingBox"]["y"] == 336
    assert by["1:6"]["fillGeometry"][0]["path"] == "M0 0 L24 0 L24 24 Z"
    photo = by["1:4"]["fills"][0]
    links = asyncio.run(f.fills())
    assert asyncio.run(f.picture(photo["imageRef"], links)).read_bytes() == PNG.getvalue(), "pictures come out of the file itself"
    page = decode.Decoder(doc, {}).page()
    assert decode.content(page) == ["Printed by hand in Jaipur", "Talk to us"]


def test_other_files_are_refused_with_what_to_do(tmp_path):
    bad = tmp_path / "x.fig"
    bad.write_bytes(b"not a figma file at all")
    with pytest.raises(client.FigmaError, match="Save local copy"):
        asyncio.run(figfile.FileFigma("FigFileTestKey0123456789", bad).outline())
    jam = tmp_path / "board.fig"
    jam.write_bytes(b"fig-jam." + b"\x00" * 20)
    with pytest.raises(client.FigmaError, match="FigJam"):
        asyncio.run(figfile.FileFigma("FigFileTestKey0123456780", jam).outline())


def test_an_uploaded_fig_starts_a_project_and_is_opened_without_figma(monkeypatch):
    import httpx
    from app import config, engine, mind, store
    from app import design as stages_design
    from app.agents import think
    from app.main import app

    async def go():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:5090") as http:
            bad = await http.post("/api/figma/file", files={"file": ("x.fig", b"hello", "application/octet-stream")})
            assert bad.status_code == 415 and "Save local copy" in bad.json()["detail"]
            got = (await http.post("/api/figma/file", files={"file": ("Neel House.fig", design(), "application/octet-stream")})).json()
            assert got["name"] == "Neel House" and (config.DATA / "figma-files" / f"{got['fig']}.fig").exists()
            return got["fig"]
    fig = asyncio.run(go())
    job = store.new_job("t", {"text": "Build the supplied design exactly.", "mode": "design", "figma": "", "fig": fig, "platform": "static"}, "exact", False)

    async def allow(ctx, text):
        return {"allow": True}

    async def calm(ctx):
        return None
    monkeypatch.setattr(think, "screen", allow)
    monkeypatch.setattr(mind, "settle", calm)
    monkeypatch.setattr(client.Figma, "_get", lambda *a, **k: (_ for _ in ()).throw(AssertionError("the Figma API must not be called")))
    ctx = engine.Context(job)
    asyncio.run(stages_design.d1_open(ctx))
    info = store.memo_get(job, "figma")
    assert info["via"] == "file" and info["fig"] == fig
    assert [p["name"] for p in store.memo_get(job, "found")["pages"]] == ["Home", "Contact"]
    figma = stages_design.opened(ctx)
    assert isinstance(figma, figfile.FileFigma)
    assert asyncio.run(figma.nodes(["1:2"]))["1:2"]["document"]["name"] == "Home"


def test_figmas_own_letters_and_line_breaks_draw_the_reference(fig):
    f = figfile.FileFigma("FigFileTestKey0123456781", fig)
    outline = asyncio.run(f.outline())
    assert "Home Page" not in [p["name"] for p in client.website(outline, "1:2")["pages"] + client.website(outline, "1:2").get("others", [])], "a faded-out frame is not a page"
    doc = asyncio.run(f.nodes(["1:2"]))["1:2"]["document"]
    head = next(n for n in walk(doc) if n["id"] == "1:3")
    assert len(head["figGlyphs"]) == 6 and head["figGlyphs"][0]["d"].startswith("M"), "letters kept, the stray leading close step removed"
    assert head["figLines"] == [{"first": 0, "end": 25, "y": 4.0, "w": 610.0}]
    t = decode.text(head, head["absoluteBoundingBox"]["width"], head["absoluteBoundingBox"]["height"])
    assert t["fig_lines"] == [{"first": 0, "w": 610.0}]
    shots = asyncio.run(f.render(["1:2", "1:3"], "png", 1))
    page = Image.open(shots["1:2"]).convert("RGB")
    assert page.size == (1440, 1000)
    x, y = 96 + 10 + 64 * 0.3, 160 + 60 - 64 * 0.35  # inside the first letter box
    assert page.getpixel((round(x), round(y)))[0] < 80, "the headline's letters are drawn where Figma set them"
    assert page.getpixel((790 + 300, 120 + 200))[0] > 150, "the photo is drawn"
    outlines = asyncio.run(f.render(["1:3"], "svg", 1))
    assert "<path" in outlines["1:3"].read_text(), "a typeface that cannot be served is drawn from Figma's own letters"
