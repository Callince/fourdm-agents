"""A Figma design read from the file itself (.fig, saved with "Save local copy"), with no Figma API and no read limits.

Figma's .fig holds the whole design: every layer, text, style, vector path and picture. tools/figfile.mjs decodes it
with the schema carried inside the file. Here the flat list of layers is rebuilt into Figma's API shape, so the decoder,
type, artwork, build and compare steps work unchanged. Reusable components are expanded into each place they are used,
with that place's own changes (text, colour, visibility, size) applied, as Figma's API does."""
from __future__ import annotations

import asyncio
import json
import math
import re
import shutil
import zipfile
from pathlib import Path

from .. import config
from . import client

TOOL = config.ROOT / "tools" / "figfile.mjs"
READER = 2  # raise when what is kept from a file changes (2: Figma's letters and line breaks)
WEIGHTS = {"thin": 100, "hairline": 100, "extralight": 200, "ultralight": 200, "light": 300, "regular": 400, "normal": 400, "book": 400, "medium": 500,
           "semibold": 600, "demibold": 600, "bold": 700, "extrabold": 800, "ultrabold": 800, "black": 900, "heavy": 900}
TYPES = {"ROUNDED_RECTANGLE": "RECTANGLE", "SYMBOL": "COMPONENT", "REGULAR_POLYGON": "REGULAR_POLYGON"}


class FigFileError(client.FigmaError):
    """The file could not be read. The message says what to do instead."""


def gid(g: dict | None) -> str:
    return f"{g['sessionID']}:{g['localID']}" if g else ""


def weight(style: str) -> int:
    key = re.sub(r"[^a-z]", "", (style or "").lower().replace("italic", "").replace("oblique", ""))
    return WEIGHTS.get(key, 700 if "bold" in key else 400)


def mat(t: dict | None) -> list[list[float]]:
    t = t or {}
    return [[t.get("m00", 1), t.get("m01", 0), t.get("m02", 0)], [t.get("m10", 0), t.get("m11", 1), t.get("m12", 0)]]


def mul(a: list, b: list) -> list:
    return [[a[0][0] * b[0][0] + a[0][1] * b[1][0], a[0][0] * b[0][1] + a[0][1] * b[1][1], a[0][0] * b[0][2] + a[0][1] * b[1][2] + a[0][2]],
            [a[1][0] * b[0][0] + a[1][1] * b[1][0], a[1][0] * b[0][1] + a[1][1] * b[1][1], a[1][0] * b[0][2] + a[1][1] * b[1][2] + a[1][2]]]


def bbox(m: list, w: float, h: float) -> dict:
    pts = [(m[0][0] * x + m[0][1] * y + m[0][2], m[1][0] * x + m[1][1] * y + m[1][2]) for x, y in ((0, 0), (w, 0), (0, h), (w, h))]
    xs, ys = [p[0] for p in pts], [p[1] for p in pts]
    return {"x": min(xs), "y": min(ys), "width": max(xs) - min(xs), "height": max(ys) - min(ys)}


def color(c: dict | None) -> dict:
    c = c or {}
    return {"r": c.get("r", 0), "g": c.get("g", 0), "b": c.get("b", 0), "a": c.get("a", 1)}


def paints(rows: list | None) -> list[dict]:
    out = []
    for p in rows or []:
        kind = p.get("type", "SOLID")
        base = {"type": kind, "visible": p.get("visible", True), "opacity": p.get("opacity", 1), "blendMode": p.get("blendMode", "NORMAL")}
        if kind == "SOLID":
            out.append({**base, "color": color(p.get("color"))})
        elif kind == "IMAGE":
            ref = (p.get("image") or {}).get("hash") or ""
            mode = {"STRETCH": "FILL", "FILL": "FILL", "FIT": "FIT", "TILE": "TILE", "CROP": "CROP"}.get(p.get("imageScaleMode", "FILL"), "FILL")
            row = {**base, "imageRef": ref, "scaleMode": mode, "rotation": p.get("rotation", 0)}
            if p.get("transform") and mode == "CROP":
                row["imageTransform"] = mat(p["transform"])
            out.append(row)
        elif kind.startswith("GRADIENT"):
            inv = invert(mat(p.get("transform")))
            handles = [{"x": inv[0][0] * x + inv[0][1] * y + inv[0][2], "y": inv[1][0] * x + inv[1][1] * y + inv[1][2]} for x, y in ((0, 0.5), (1, 0.5), (0, 1))]
            out.append({**base, "gradientStops": [{"position": s.get("position", 0), "color": color(s.get("color"))} for s in p.get("stops") or []], "gradientHandlePositions": handles})
    return out


def invert(m: list) -> list:
    a, b, c, d, e, f = m[0][0], m[0][1], m[0][2], m[1][0], m[1][1], m[1][2]
    det = a * e - b * d or 1e-9
    return [[e / det, -b / det, (b * f - c * e) / det], [-d / det, a / det, (c * d - a * f) / det]]


def effects(rows: list | None) -> list[dict]:
    out = []
    for e in rows or []:
        row = {"type": e.get("type", "DROP_SHADOW"), "visible": e.get("visible", True), "radius": e.get("radius", 0)}
        if "SHADOW" in row["type"]:
            row.update({"color": color(e.get("color")), "offset": {"x": (e.get("offset") or {}).get("x", 0), "y": (e.get("offset") or {}).get("y", 0)}, "spread": e.get("spread", 0),
                        "blendMode": e.get("blendMode", "NORMAL"), "showShadowBehindNode": e.get("showShadowBehindNode", False)})
        out.append(row)
    return out


def measure(v: dict | None, size: float, kind: str) -> float | None:
    if not v:
        return None
    units, value = v.get("units", "PIXELS"), v.get("value", 0)
    if units == "PERCENT":
        return value / 100 * size
    if units == "RAW":
        return value * size if kind == "line" else value
    return value


def text_style(n: dict) -> dict:
    font = n.get("fontName") or {}
    size = n.get("fontSize", 16)
    line = measure(n.get("lineHeight"), size, "line")
    return {k: v for k, v in {
        "fontFamily": font.get("family", "Inter"), "fontPostScriptName": font.get("postscript"), "fontWeight": weight(font.get("style", "")),
        "italic": "italic" in (font.get("style") or "").lower(), "fontSize": size, "lineHeightPx": line if line else size * 1.2,
        "letterSpacing": measure(n.get("letterSpacing"), size, "letter") or 0, "textAlignHorizontal": n.get("textAlignHorizontal", "LEFT"),
        "textAlignVertical": n.get("textAlignVertical", "TOP"), "textCase": n.get("textCase", "ORIGINAL"), "textDecoration": n.get("textDecoration", "NONE"),
        "textAutoResize": n.get("textAutoResize", "NONE"), "paragraphSpacing": n.get("paragraphSpacing", 0)}.items() if v is not None}


class Doc:
    """The whole file: layers by id, children in Figma's order, and the vector paths."""

    def __init__(self, nodes: list[dict], paths: list):
        self.paths, self.by, self.kids = paths, {}, {}
        for n in nodes:
            i = gid(n.get("guid"))
            if i:
                self.by[i] = n
        for i, n in self.by.items():
            p = n.get("parentIndex") or {}
            if p.get("guid"):
                self.kids.setdefault(gid(p["guid"]), []).append((p.get("position", ""), i))
        for k in self.kids.values():
            k.sort()  # fractional index strings: compared by code point, as Figma orders them
        self.keys = {gid(n.get("overrideKey")) or i: i for i, n in self.by.items()}

    def children(self, i: str) -> list[str]:
        return [c for _, c in self.kids.get(i, [])]

    def geometry(self, rows: list | None) -> list[dict]:
        out = []
        for g in rows or []:
            blob = g.get("commandsBlob")
            d = self.paths[blob] if isinstance(blob, int) and 0 <= blob < len(self.paths) else None
            if d:
                out.append({"path": d, "windingRule": g.get("windingRule", "NONZERO")})
        return out

    # ---- one layer in Figma's API shape -------------------------------------------------------------------
    def convert(self, i: str, parent: list, rid: str = "", patches: dict | None = None, path: tuple = (), depth: int = 0) -> dict | None:
        n = dict(self.by[i])
        if n.get("type") == "INSTANCE":  # a placed component looks like its component unless this place says otherwise
            sym = self.by.get(gid((n.get("symbolData") or {}).get("symbolID")), {})
            n = {**{k: v for k, v in sym.items() if k not in ("guid", "parentIndex", "transform", "name", "type", "overrideKey", "symbolData", "isStateGroup")}, **n}
        key = gid(n.get("overrideKey")) or i
        here = (*path, key)
        if patches and here in patches:
            n.update(patches[here])  # this place's own changes to a reusable part
        kind = TYPES.get(n.get("type", "FRAME"), n.get("type", "FRAME"))
        if kind in ("DOCUMENT", "CANVAS"):
            return None
        if kind == "FRAME" and n.get("resizeToFit"):
            kind = "GROUP"
        if kind == "FRAME" and n.get("isStateGroup"):
            kind = "COMPONENT_SET"
        size = n.get("size") or {"x": 0, "y": 0}
        local = mat(n.get("transform"))
        absolute = mul(parent, local)
        box = bbox(absolute, size["x"], size["y"])
        out = {"id": rid or i, "name": n.get("name", ""), "type": kind, "visible": n.get("visible", True), "opacity": n.get("opacity", 1), "blendMode": n.get("blendMode", "PASS_THROUGH"),
               "absoluteBoundingBox": box, "absoluteRenderBounds": box, "size": {"x": size["x"], "y": size["y"]}, "relativeTransform": local,
               "rotation": -math.degrees(math.atan2(local[1][0], local[0][0])) if local[1][0] else 0,
               "fills": paints(n.get("fillPaints")), "strokes": paints(n.get("strokePaints")), "strokeWeight": n.get("strokeWeight", 0), "strokeAlign": n.get("strokeAlign", "INSIDE"),
               "effects": effects(n.get("effects")), "isMask": bool(n.get("mask"))}
        if n.get("dashPattern"):
            out["strokeDashes"] = n["dashPattern"]
        if n.get("borderStrokeWeightsIndependent"):
            out["individualStrokeWeights"] = {s: n.get(f"border{s.title()}Weight", out["strokeWeight"]) for s in ("top", "right", "bottom", "left")}
        if n.get("rectangleCornerRadiiIndependent"):
            out["rectangleCornerRadii"] = [n.get(f"rectangle{c}CornerRadius", 0) for c in ("TopLeft", "TopRight", "BottomRight", "BottomLeft")]
        elif n.get("cornerRadius"):
            out["cornerRadius"] = n["cornerRadius"]
        if n.get("arcData"):
            out["arcData"] = n["arcData"]
        if kind in ("FRAME", "COMPONENT", "INSTANCE", "COMPONENT_SET", "SECTION"):
            out["clipsContent"] = not n.get("frameMaskDisabled", False)
            if n.get("backgroundPaints") and not out["fills"]:
                out["fills"] = paints(n.get("backgroundPaints"))
        if kind in ("VECTOR", "STAR", "LINE", "ELLIPSE", "REGULAR_POLYGON", "BOOLEAN_OPERATION", "RECTANGLE"):
            out["fillGeometry"], out["strokeGeometry"] = self.geometry(n.get("fillGeometry")), self.geometry(n.get("strokeGeometry"))
        if kind == "TEXT":
            td = n.get("textData") or {}
            out["characters"] = td.get("characters", "")
            out["style"] = text_style(n)
            table = {}
            for row in td.get("styleOverrideTable") or []:
                sid = row.get("styleID")
                if sid is None:
                    continue
                st = {}
                if row.get("fontName"):
                    st.update({"fontFamily": row["fontName"].get("family"), "fontWeight": weight(row["fontName"].get("style", "")), "italic": "italic" in (row["fontName"].get("style") or "").lower()})
                if row.get("fontSize"):
                    st["fontSize"] = row["fontSize"]
                if row.get("fillPaints"):
                    st["fills"] = paints(row["fillPaints"])
                if row.get("textDecoration"):
                    st["textDecoration"] = row["textDecoration"]
                if row.get("textCase"):
                    st["textCase"] = row["textCase"]
                table[str(sid)] = st
            if td.get("characterStyleIDs"):
                out["characterStyleOverrides"] = td["characterStyleIDs"]
                out["styleOverrideTable"] = table
            # Figma's own finished layout of the words: every letter's outline and place, and where each line breaks.
            # It draws the page exactly as Figma does (no fonts needed) and is the measure the build's line breaks must meet.
            dd = n.get("derivedTextData") or {}
            glyphs = [{"d": self.paths[g["commandsBlob"]], "x": round(g["position"]["x"], 3), "y": round(g["position"]["y"], 3), "s": g.get("fontSize", out["style"]["fontSize"]), "c": g.get("firstCharacter", 0)}
                      for g in dd.get("glyphs") or [] if isinstance(g.get("commandsBlob"), int) and 0 <= g["commandsBlob"] < len(self.paths) and self.paths[g["commandsBlob"]] and g.get("position")]
            if glyphs:
                out["figGlyphs"] = glyphs
            if dd.get("baselines"):
                out["figLines"] = [{"first": b.get("firstCharacter", 0), "end": b.get("endCharacter", 0), "y": round(b.get("lineY", 0), 2), "w": round(b.get("width", 0), 2)} for b in dd["baselines"]]
            return out
        kids = []
        if kind == "INSTANCE" and depth < 12:
            sym = gid((n.get("symbolData") or {}).get("symbolID"))
            if sym in self.by:
                own = self.overrides(n, here)
                merged = {**own, **(patches or {})}  # outer places win over the part's own defaults
                for c in self.children(sym):
                    child_id = f"{out['id']};{c}" if out["id"].startswith("I") else f"I{out['id']};{c}"  # Figma's own id for a part inside a placed component
                    built = self.convert(c, absolute, child_id, merged, here, depth + 1)
                    if built:
                        kids.append(built)
                out["componentId"] = sym
        else:
            for c in self.children(i):
                prefix = f"{rid.rsplit(';', 1)[0]};{c}" if rid.startswith("I") else ""
                built = self.convert(c, absolute, prefix, patches, path, depth)
                if built:
                    kids.append(built)
        out["children"] = kids
        return out

    def overrides(self, n: dict, here: tuple) -> dict:
        """An instance's own changes, keyed by the path of override keys from the outermost instance."""
        out: dict[tuple, dict] = {}
        sd = n.get("symbolData") or {}
        for row in [*(sd.get("symbolOverrides") or []), *(n.get("derivedSymbolData") or [])]:
            guids = ((row.get("guidPath") or {}).get("guids")) or []
            if not guids:
                continue
            key = (*here, *(gid(g) for g in guids))
            fields = {k: v for k, v in row.items() if k not in ("guidPath", "guid", "parentIndex", "overrideKey", "type")}
            out[key] = {**out.get(key, {}), **fields}
        return out

    # ---- the outline: pages and top frames ----------------------------------------------------------------
    def outline(self, name: str) -> dict:
        doc_id = next((i for i, n in self.by.items() if n.get("type") == "DOCUMENT"), "0:0")
        pages = []
        for p in self.children(doc_id):
            page = self.by[p]
            if page.get("type") != "CANVAS" or page.get("visible") is False or re.search(r"internal only", page.get("name", ""), re.I):
                continue
            tops = []
            for f in self.children(p):
                n = self.by[f]
                built = {"id": f, "name": n.get("name", ""), "type": TYPES.get(n.get("type", "FRAME"), n.get("type", "FRAME")), "visible": n.get("visible", True), "opacity": n.get("opacity", 1),
                         "absoluteBoundingBox": bbox(mat(n.get("transform")), (n.get("size") or {}).get("x", 0), (n.get("size") or {}).get("y", 0))}
                if built["type"] == "FRAME" and n.get("isStateGroup"):
                    built["type"] = "COMPONENT_SET"
                if built["type"] == "SECTION":
                    built["children"] = [{"id": c, "name": self.by[c].get("name", ""), "type": TYPES.get(self.by[c].get("type", "FRAME"), self.by[c].get("type", "FRAME")), "visible": self.by[c].get("visible", True), "opacity": self.by[c].get("opacity", 1),
                                          "absoluteBoundingBox": bbox(mul(mat(n.get("transform")), mat(self.by[c].get("transform"))), (self.by[c].get("size") or {}).get("x", 0), (self.by[c].get("size") or {}).get("y", 0))}
                                         for c in self.children(f)]
                tops.append(built)
            pages.append({"id": p, "name": page.get("name", "Page"), "type": "CANVAS", "children": tops})
        return {"name": name, "document": {"id": doc_id, "name": name, "type": "DOCUMENT", "children": pages}}

    def absolute_of(self, i: str) -> list:
        """Where a layer's parent sits on its page, so a frame inside a section keeps its true place."""
        chain, cur = [], gid((self.by[i].get("parentIndex") or {}).get("guid"))
        while cur in self.by and self.by[cur].get("type") not in ("CANVAS", "DOCUMENT"):
            chain.append(mat(self.by[cur].get("transform")))
            cur = gid((self.by[cur].get("parentIndex") or {}).get("guid"))
        m = [[1, 0, 0], [0, 1, 0]]
        for t in reversed(chain):
            m = mul(m, t)
        return m


async def read(fig: Path, folder: Path) -> tuple[Doc, dict[str, Path]]:
    """Open a .fig: its design data and its pictures (by Figma's picture hash)."""
    folder.mkdir(parents=True, exist_ok=True)
    pictures: dict[str, Path] = {}
    canvas = folder / "canvas.fig"
    raw = fig.read_bytes()
    if raw[:4] == b"fig-":  # a bare canvas file; the reader names it if it is a board or a deck
        canvas.write_bytes(raw)
    else:
        try:
            with zipfile.ZipFile(fig) as z:
                names = z.namelist()
                if "canvas.fig" not in names:
                    raise FigFileError("That file has no design inside. In Figma choose File, then Save local copy, and upload that .fig file.")
                canvas.write_bytes(z.read("canvas.fig"))
                (folder / "images").mkdir(exist_ok=True)
                for name in names:
                    if name.startswith("images/") and not name.endswith("/"):
                        target = folder / "images" / Path(name).name
                        with z.open(name) as src, target.open("wb") as dst:
                            shutil.copyfileobj(src, dst)
                        pictures[target.name.lower()] = target
        except zipfile.BadZipFile as err:
            raise FigFileError("That is not a Figma design file. In Figma choose File, then Save local copy, and upload the .fig file it saves.") from err
    out = folder / "design.json"
    proc = await asyncio.create_subprocess_exec("node", str(TOOL), str(canvas), str(out), stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
    said, err = await asyncio.wait_for(proc.communicate(), 300)
    try:
        answer = json.loads(said.decode() or "{}")
    except ValueError:
        answer = {"ok": False, "error": err.decode()[:300]}
    if not answer.get("ok"):
        raise FigFileError(f"The .fig file could not be read: {answer.get('error', 'unknown')}")
    data = json.loads(out.read_text())
    return Doc(data["nodes"], data["paths"]), pictures


class FileFigma(client.Figma):
    """client.Figma, read from a saved .fig file. No API, no limits, no seat needed. Same folders and shapes."""

    def __init__(self, key: str, fig: Path | None = None):
        super().__init__(key)
        self.fig = fig
        self._doc: Doc | None = None

    def _source(self) -> Path:
        found = self.fig if self.fig and self.fig.exists() else next(iter(sorted(self.root.glob("*/source.fig"))), None)
        if not found:
            raise FigFileError("The saved Figma file is no longer here. Upload the .fig again.")
        return found

    async def doc(self) -> Doc:
        if self._doc is None:
            self._doc, pictures = await read(self._source(), self.folder / "file")
            (self.folder / "file-pictures.json").write_text(json.dumps({k: str(v) for k, v in pictures.items()}))
        return self._doc

    async def outline(self, wanted: str = "") -> dict:
        stamp = f"file{READER}-{self._source().stat().st_size}-{int(self._source().stat().st_mtime)}"  # a newer reader reads the file afresh
        self.stamp = stamp
        if self.fig and self.fig.exists() and not (self.folder / "source.fig").exists():
            shutil.copy(self.fig, self.folder / "source.fig")
            self.fig = self.folder / "source.fig"
        d = await self.doc()
        data = d.outline(self._source().stem)
        data["version"], data["via"] = stamp, "fig-file"
        (self.folder / "outline.json").write_text(json.dumps(data))
        return data

    async def nodes(self, ids: list[str], extra: list[str] = ()) -> dict[str, dict]:
        want = [i for i in dict.fromkeys([*ids, *extra]) if not self._file(i).exists()]
        if want:
            d = await self.doc()
            for i in want:
                if i not in d.by:
                    continue
                doc = d.convert(i, d.absolute_of(i))
                if doc:
                    self.keep(i, {"document": doc, "components": {}, "styles": {}})
        return {i: json.loads(self._file(i).read_text()) for i in dict.fromkeys(ids) if self._file(i).exists()}

    async def fills(self) -> dict[str, str]:
        file = self.folder / "file-pictures.json"
        if not file.exists():
            await self.doc()
        return json.loads(file.read_text())

    async def picture(self, ref: str, links: dict[str, str]) -> Path | None:
        path = links.get((ref or "").lower())
        return Path(path) if path and Path(path).exists() else None

    async def _paint(self, tabs, text: str, b: dict, scale: float, target: Path) -> None:
        await _paint_slices(tabs, text, b, scale, target)

    async def render(self, ids: list[str], fmt: str, scale: float = 1, on_done=None) -> dict[str, Path]:
        """Pictures of any part of the design, drawn from the file itself: shapes, pictures, effects and Figma's own letter
        layout. Whole pages are the reference the build is compared against; text layers become exact outlines where a
        typeface cannot be served. Nothing is asked of Figma."""
        import hashlib
        from .. import browser
        from . import svg
        want = list(dict.fromkeys(ids))
        tops = [i for i in want if not self._file(i).exists() and (await self.doc()).by.get(i, {}).get("type") in ("FRAME", "SYMBOL", "SECTION")]
        if tops:
            await self.nodes(tops)
        pages = [json.loads(f.read_text())["document"] for f in sorted(self.folder.glob("node-*.json"))]
        pics = {k: Path(v) for k, v in (await self.fills()).items()}
        folder = self.folder / "render"
        folder.mkdir(exist_ok=True)
        out: dict[str, Path] = {}
        tabs = browser.Tabs(2)
        try:
            for i in want:
                found = locate(pages, i)
                if not found:
                    continue
                node, m = found
                b = node["absoluteBoundingBox"]
                if b["width"] < 0.5 or b["height"] < 0.5:
                    continue
                stem = folder / hashlib.sha1(f"{self.stamp}|{i}|{scale}|{fmt}".encode()).hexdigest()[:16]
                target = stem.with_suffix(f".{fmt}")
                if not target.exists():
                    text, _, _ = await asyncio.to_thread(svg.draw, node, m, [b["x"], b["y"], b["width"], b["height"]], f"r{hashlib.sha1(i.encode()).hexdigest()[:5]}", pics, max(scale, 1))
                    if fmt == "svg":
                        target.write_text(text)
                    else:
                        await self._paint(tabs, text, b, scale, target)
                out[i] = target
                if on_done:
                    on_done(i)
        finally:
            await tabs.close()
        return out


SLICE = 1600  # a browser stops painting one very tall drawing with effects partway; slices of this height always paint


async def _paint_slices(tabs, text: str, b: dict, scale: float, target: Path) -> None:
    """The whole drawing, painted window by window down its height, then joined. Each window holds all layers that cross it."""
    from PIL import Image
    import io
    w, h = max(1, round(b["width"])), max(1, round(b["height"]))
    canvas = Image.new("RGBA", (round(w * scale), round(h * scale)), (255, 255, 255, 0))
    head, rest = text.split(">", 1)
    for top in range(0, h, SLICE):
        tall = min(SLICE, h - top)
        view = f'viewBox="{b["x"]:.3f} {b["y"] + top:.3f} {b["width"]:.3f} {tall:.3f}"'
        part = re.sub(r'viewBox="[^"]*"', view, head, count=1) + ">" + rest
        async with tabs.tab(scale, min(w, 8000), tall) as tab:
            await tab.set_content(f'<style>html,body{{margin:0;background:transparent}}svg{{display:block;width:{w}px;height:{tall}px}}</style>{part}', wait_until="load")
            await tab.evaluate("() => Promise.all([...document.querySelectorAll('image')].map(i => { const m = new Image(); m.src = i.href.baseVal; return m.decode().catch(() => 0); }))")
            png = await tab.locator("svg").first.screenshot(type="png", omit_background=True, timeout=120_000)
        canvas.paste(Image.open(io.BytesIO(png)).convert("RGBA"), (0, round(top * scale)))
    flat = Image.new("RGB", canvas.size, (255, 255, 255))
    flat.paste(canvas, mask=canvas.split()[3])
    flat.save(target)


def locate(pages: list[dict], i: str) -> tuple[dict, list] | None:
    """A layer in the read pages, with its place on the canvas (each parent's move and turn applied in order)."""
    for page in pages:
        b = page["absoluteBoundingBox"]
        start = [[1, 0, b["x"]], [0, 1, b["y"]]]
        if page.get("id") == i:
            return page, start
        stack = [(k, start) for k in page.get("children") or []]
        while stack:
            n, parent = stack.pop()
            m = mul(parent, n.get("relativeTransform") or [[1, 0, 0], [0, 1, 0]])
            if n.get("id") == i:
                return n, m
            stack.extend((k, m) for k in n.get("children") or [])
    return None
