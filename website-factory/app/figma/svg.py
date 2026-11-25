"""Draws any Figma subtree as SVG from its path data, so no extra reading of the file is needed."""
from __future__ import annotations

import base64
import hashlib
import html
import io
import math
import re
from pathlib import Path

from PIL import Image

from .decode import blended, box, effects, fills, kids, rgba, strokes

Matrix = list


def mul(a: Matrix, b: Matrix) -> Matrix:
    return [[a[0][0] * b[0][0] + a[0][1] * b[1][0], a[0][0] * b[0][1] + a[0][1] * b[1][1], a[0][0] * b[0][2] + a[0][1] * b[1][2] + a[0][2]],
            [a[1][0] * b[0][0] + a[1][1] * b[1][0], a[1][0] * b[0][1] + a[1][1] * b[1][1], a[1][0] * b[0][2] + a[1][1] * b[1][2] + a[1][2]]]


def num(v: float, d: int = 3) -> str:
    out = f"{v:.{d}f}".rstrip("0").rstrip(".")
    return "0" if out in ("-0", "") else out


def mat(m: Matrix) -> str:
    if [m[0][0], m[0][1], m[1][0], m[1][1]] == [1, 0, 0, 1]:
        return f' transform="translate({num(m[0][2])} {num(m[1][2])})"' if m[0][2] or m[1][2] else ""
    return f' transform="matrix({num(m[0][0], 5)} {num(m[1][0], 5)} {num(m[0][1], 5)} {num(m[1][1], 5)} {num(m[0][2])} {num(m[1][2])})"'


class Drawing:
    """One subtree. `photos` maps an image reference to a local file."""

    def __init__(self, prefix: str, photos: dict[str, Path], pixels: float = 2):
        self.prefix, self.photos, self.pixels = prefix, photos, pixels
        self.defs: list[str] = []
        self.count = 0
        self.raster = False
        self.missing: set[str] = set()

    def name(self) -> str:
        self.count += 1
        return f"{self.prefix}{self.count}"

    # -- paint servers
    def server(self, f: dict, w: float, h: float) -> str | None:
        if f["type"] == "SOLID":
            return rgba(f["color"], f.get("opacity", 1))
        if f["type"].startswith("GRADIENT"):
            i = self.name()
            p = [(v["x"] * w, v["y"] * h) for v in f["gradientHandlePositions"]]
            stops = "".join(f'<stop offset="{num(s["position"], 4)}" stop-color="{rgba({**s["color"], "a": 1})}" stop-opacity="{num(s["color"].get("a", 1), 3)}"/>' for s in f["gradientStops"])
            if f["type"] == "GRADIENT_LINEAR":
                self.defs.append(f'<linearGradient id="{i}" gradientUnits="userSpaceOnUse" x1="{num(p[0][0])}" y1="{num(p[0][1])}" x2="{num(p[1][0])}" y2="{num(p[1][1])}">{stops}</linearGradient>')
            else:  # radial, and the nearest thing to angular and diamond
                ax, ay, bx, by = p[1][0] - p[0][0], p[1][1] - p[0][1], p[2][0] - p[0][0], p[2][1] - p[0][1]
                self.defs.append(f'<radialGradient id="{i}" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="1" gradientTransform="matrix({num(ax, 4)} {num(ay, 4)} {num(bx, 4)} {num(by, 4)} {num(p[0][0])} {num(p[0][1])})">{stops}</radialGradient>')
            return f"url(#{i})"
        return None

    def picture(self, f: dict, w: float, h: float) -> str:
        """An image fill, placed the way Figma places it, inside the node's outline."""
        path = self.photos.get(f.get("imageRef", ""))
        self.raster = True
        if path is None:
            self.missing.add(f.get("imageRef", ""))
            return ""
        try:
            img = Image.open(path)
            img.load()
        except OSError:
            self.missing.add(f.get("imageRef", ""))
            return ""
        iw, ih = img.size
        mode, m = f.get("scaleMode", "FILL"), f.get("imageTransform")
        if mode in ("STRETCH", "CROP") and m and m[0][0] and m[1][1]:
            dw, dh, dx, dy = w / m[0][0], h / m[1][1], -m[0][2] / m[0][0] * w, -m[1][2] / m[1][1] * h
        else:
            k = min(w / iw, h / ih) if mode == "FIT" else max(w / iw, h / ih)
            dw, dh = iw * k, ih * k
            dx, dy = (w - dw) / 2, (h - dh) / 2
        want = max(1, round(min(dw * self.pixels, iw, 3600)))
        if want < iw:
            img = img.resize((want, max(1, round(ih * want / iw))), Image.LANCZOS)
        out = io.BytesIO()
        solid = img.mode not in ("RGBA", "LA", "P")
        img.convert("RGB" if solid else "RGBA").save(out, "WEBP", quality=90)
        alpha = f' opacity="{num(f["opacity"], 3)}"' if f.get("opacity", 1) < 1 else ""
        return f'<image x="{num(dx)}" y="{num(dy)}" width="{num(dw)}" height="{num(dh)}" preserveAspectRatio="none"{alpha} href="data:image/webp;base64,{base64.b64encode(out.getvalue()).decode()}"/>'

    def outline(self, node: dict) -> str:
        size = node.get("size") or {"x": 0, "y": 0}
        parts = [g["path"] for g in node.get("fillGeometry") or [] if g.get("path")]
        if parts:
            return " ".join(parts)
        return f"M0 0H{num(size['x'])}V{num(size['y'])}H0Z"

    def paints(self, node: dict) -> str:
        size = node.get("size") or {"x": 1, "y": 1}
        w, h = max(size["x"], 0.01), max(size["y"], 0.01)
        out = ""
        for f in fills(node):
            mode = f' style="mix-blend-mode:{f["blendMode"].lower().replace("_", "-")}"' if f.get("blendMode", "NORMAL") not in ("NORMAL", "PASS_THROUGH") else ""
            if mode:
                self.raster = True
            if f["type"] == "IMAGE":
                body = self.picture(f, w, h)
                if body:
                    i = self.name()
                    self.defs.append(f'<clipPath id="{i}"><path d="{self.outline(node)}"/></clipPath>')
                    out += f'<g clip-path="url(#{i})"{mode}>{body}</g>'
                continue
            paint = self.server(f, w, h)
            if paint is None:
                continue
            alpha = f' fill-opacity="{num(f["opacity"], 3)}"' if f["type"] != "SOLID" and f.get("opacity", 1) < 1 else ""
            if node["type"] in ("VECTOR", "BOOLEAN_OPERATION", "STAR", "REGULAR_POLYGON", "ELLIPSE", "RECTANGLE", "FRAME", "INSTANCE", "COMPONENT", "SECTION", "LINE") :
                for g in node.get("fillGeometry") or ([{"path": self.outline(node)}] if node["type"] in ("RECTANGLE", "FRAME", "INSTANCE", "COMPONENT") else []):
                    if g.get("path"):
                        rule = ' fill-rule="evenodd"' if g.get("windingRule") == "EVENODD" else ""
                        out += f'<path d="{shorter(g["path"])}" fill="{paint}"{alpha}{rule}{mode}/>'
        for s in strokes(node):
            paint = self.server(s, w, h)
            if paint is None:
                continue
            line = "".join(f'<path d="{shorter(g["path"])}" fill="{paint}"' + (' fill-rule="evenodd"' if g.get("windingRule") == "EVENODD" else "") + "/>" for g in node.get("strokeGeometry") or [] if g.get("path"))
            align, shape = node.get("strokeAlign", "CENTER"), [g["path"] for g in node.get("fillGeometry") or [] if g.get("path")]
            if line and shape and align in ("INSIDE", "OUTSIDE"):  # the path data is the full double-width line; only one side of it is drawn
                i = self.name()
                d = shorter(" ".join(shape))
                if align == "INSIDE":
                    self.defs.append(f'<clipPath id="{i}"><path d="{d}"/></clipPath>')
                    line = f'<g clip-path="url(#{i})">{line}</g>'
                else:
                    edge = 4 * max([node.get("strokeWeight") or 1] + list((node.get("individualStrokeWeights") or {}).values()))
                    self.defs.append(f'<mask id="{i}" maskUnits="userSpaceOnUse" x="{num(-edge)}" y="{num(-edge)}" width="{num(w + 2 * edge)}" height="{num(h + 2 * edge)}"><rect x="{num(-edge)}" y="{num(-edge)}" width="{num(w + 2 * edge)}" height="{num(h + 2 * edge)}" fill="#fff"/><path d="{d}" fill="#000"/></mask>')
                    line = f'<g mask="url(#{i})">{line}</g>'
            out += line
        return out

    def look(self, node: dict) -> str:
        """Opacity, blending, shadows and blur for a whole group."""
        out, parts, n = "", [], 0
        if node.get("opacity", 1) < 0.995:
            out += f' opacity="{num(node["opacity"], 3)}"'
        if blended(node):
            self.raster = True
            mode = node["blendMode"].lower().replace("_", "-").replace("linear-dodge", "plus-lighter").replace("linear-burn", "color-burn")
            out += f' style="mix-blend-mode:{mode}"'
        source = "SourceGraphic"
        for e in effects(node):
            n += 1
            if e["type"] == "DROP_SHADOW":
                alpha = e["color"].get("a", 1)
                spread = f'<feMorphology in="SourceAlpha" operator="{"dilate" if e.get("spread", 0) > 0 else "erode"}" radius="{num(abs(e.get("spread", 0)))}" result="m{n}"/>' if e.get("spread") else ""
                parts.append(f'{spread}<feGaussianBlur in="{f"m{n}" if spread else "SourceAlpha"}" stdDeviation="{num(e["radius"] / 2)}" result="b{n}"/><feOffset in="b{n}" dx="{num(e["offset"]["x"])}" dy="{num(e["offset"]["y"])}" result="o{n}"/>'
                             f'<feFlood flood-color="{rgba({**e["color"], "a": 1})}" flood-opacity="{num(alpha, 3)}"/><feComposite in2="o{n}" operator="in" result="s{n}"/><feMerge result="r{n}"><feMergeNode in="s{n}"/><feMergeNode in="{source}"/></feMerge>')
                source = f"r{n}"
            elif e["type"] == "INNER_SHADOW":
                parts.append(f'<feOffset in="SourceAlpha" dx="{num(e["offset"]["x"])}" dy="{num(e["offset"]["y"])}" result="i{n}"/><feGaussianBlur in="i{n}" stdDeviation="{num(e["radius"] / 2)}" result="j{n}"/><feComposite in="SourceAlpha" in2="j{n}" operator="out" result="k{n}"/>'
                             f'<feFlood flood-color="{rgba({**e["color"], "a": 1})}" flood-opacity="{num(e["color"].get("a", 1), 3)}"/><feComposite in2="k{n}" operator="in" result="l{n}"/><feMerge result="r{n}"><feMergeNode in="{source}"/><feMergeNode in="l{n}"/></feMerge>')
                source = f"r{n}"
            elif e["type"] == "LAYER_BLUR":
                parts.append(f'<feGaussianBlur in="{source}" stdDeviation="{num(e["radius"] / 2)}" result="r{n}"/>')
                source = f"r{n}"
        if parts:
            self.raster = True
            size = node.get("size") or {"x": 100, "y": 100}
            grow = max([e.get("radius", 0) * 2 + abs((e.get("offset") or {}).get("x", 0)) + abs((e.get("offset") or {}).get("y", 0)) + abs(e.get("spread", 0)) for e in effects(node)] + [0]) + 4
            i = self.name()
            self.defs.append(f'<filter id="{i}" filterUnits="userSpaceOnUse" x="{num(-grow)}" y="{num(-grow)}" width="{num(size["x"] + 2 * grow)}" height="{num(size["y"] + 2 * grow)}" color-interpolation-filters="sRGB">{"".join(parts)}</filter>')
            out += f' filter="url(#{i})"'
        return out

    def letters(self, node: dict) -> str:
        """Words as Figma set them: its own letter outlines at its own places. Needs no font, so it is exact."""
        size = node.get("size") or {"x": 1, "y": 1}
        base = [f for f in fills(node)]
        table, per = node.get("styleOverrideTable") or {}, node.get("characterStyleOverrides") or []
        groups: dict[str, list[str]] = {}
        for g in node.get("figGlyphs") or []:
            style = table.get(str(per[g["c"]])) if g["c"] < len(per) and per[g["c"]] else None
            paint = next((self.server(f, size["x"], size["y"]) for f in ((style or {}).get("fills") or base) if f.get("visible", True) and f["type"] != "IMAGE"), None)
            if paint is None:
                continue
            x, y, k = g["x"], g["y"], g["s"]

            def place(m, x=x, y=y, k=k):  # unit-size outline, y up, to its place on the layer, y down
                v = [float(t) for t in m.group(2).split()]
                return m.group(1) + " ".join(f"{num(x + k * v[i], 2)} {num(y - k * v[i + 1], 2)}" for i in range(0, len(v) - 1, 2))
            d = re.sub(r"([MLQC])\s*((?:-?\d*\.?\d+(?:e-?\d+)?\s*)+)", place, g["d"])
            groups.setdefault(paint, []).append(d)
        return "".join(f'<path d="{" ".join(ds)}" fill="{paint}"/>' for paint, ds in groups.items())

    def node(self, node: dict, top: Matrix | None = None) -> str:
        m = top if top is not None else node.get("relativeTransform") or [[1, 0, 0], [0, 1, 0]]
        inner = kids(node)
        body = self.letters(node) if node["type"] == "TEXT" else "" if node["type"] == "GROUP" else self.paints(node)
        if inner and node["type"] != "BOOLEAN_OPERATION":
            drawn = self.children(inner)
            if node.get("clipsContent") and drawn:
                i = self.name()
                self.defs.append(f'<clipPath id="{i}"><path d="{self.outline(node)}"/></clipPath>')
                drawn = f'<g clip-path="url(#{i})">{drawn}</g>'
            # A frame's own outline is drawn over its children.
            body += drawn
        if not body:
            return ""
        return f"<g{mat(m)}{self.look(node)}>{body}</g>"

    def children(self, nodes: list[dict]) -> str:
        out = ""
        for n, node in enumerate(nodes):
            if node.get("isMask"):
                shape = self.node({**node, "isMask": False})
                rest = self.children(nodes[n + 1:])
                if not shape or not rest:
                    return out + rest if not shape else out
                i = self.name()
                kind = node.get("maskType", "ALPHA")
                if kind == "LUMINANCE":
                    self.defs.append(f'<mask id="{i}" mask-type="luminance" maskUnits="userSpaceOnUse" x="-20000" y="-20000" width="40000" height="40000">{shape}</mask>')
                else:
                    self.defs.append(f'<mask id="{i}" mask-type="alpha" maskUnits="userSpaceOnUse" x="-20000" y="-20000" width="40000" height="40000">{shape}</mask>')
                return out + f'<g mask="url(#{i})">{rest}</g>'
            out += self.node(node)
        return out


def shorter(path: str) -> str:
    """Two decimals are finer than any screen shows."""
    import re
    return re.sub(r"-?\d+\.\d{3,}", lambda m: num(float(m.group()), 2), path)


def draw(node: dict, absolute: Matrix, view: list[float], prefix: str, photos: dict[str, Path], pixels: float = 2) -> tuple[str, bool, set[str]]:
    """SVG text of a subtree seen through `view` (x, y, w, h on the canvas). Also says whether only a picture can show it faithfully."""
    d = Drawing(prefix, photos, pixels)
    body = d.node({**node, "isMask": False, "blendMode": "PASS_THROUGH"}, absolute)
    svg = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{num(view[0])} {num(view[1])} {num(max(view[2], 0.1))} {num(max(view[3], 0.1))}" preserveAspectRatio="none" fill="none">'
           + (f"<defs>{''.join(d.defs)}</defs>" if d.defs else "") + body + "</svg>")
    return svg, d.raster, d.missing


def digest(text: str) -> str:
    return hashlib.sha1(text.encode()).hexdigest()[:8]


_ = (box, html, math)
