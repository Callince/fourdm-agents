"""Turns a Figma tree into a small set of building blocks with exact geometry: boxes, text, pictures and drawings."""
from __future__ import annotations

import hashlib
import json
import math
import re
from collections import Counter

PLAIN = {"FRAME", "GROUP", "RECTANGLE", "INSTANCE", "COMPONENT", "SECTION", "ELLIPSE", "COMPONENT_SET"}
BOXES = PLAIN - {"ELLIPSE", "GROUP"}


def shown(node: dict) -> bool:
    return node.get("visible", True) and node.get("opacity", 1) > 0.004


def kids(node: dict) -> list[dict]:
    return [k for k in node.get("children") or [] if shown(k)]


def box(node: dict) -> dict | None:
    return node.get("absoluteBoundingBox")


def has_text(node: dict) -> bool:
    return (node["type"] in ("TEXT", "TEXT_PATH") and bool(node.get("characters", "").strip())) or any(has_text(k) for k in kids(node))


def fills(node: dict) -> list[dict]:
    return [f for f in node.get("fills") or [] if f.get("visible", True) and f.get("opacity", 1) > 0]


def strokes(node: dict) -> list[dict]:
    has = node.get("strokeWeight", 0) or any((node.get("individualStrokeWeights") or {}).values())
    return [f for f in node.get("strokes") or [] if f.get("visible", True) and f.get("opacity", 1) > 0] if has else []


def effects(node: dict) -> list[dict]:
    return [e for e in node.get("effects") or [] if e.get("visible", True)]


def turned(node: dict) -> bool:
    return abs(math.sin(node.get("rotation") or 0)) > 0.002 or math.cos(node.get("rotation") or 0) < 0


def blended(node: dict) -> bool:
    return node.get("blendMode", "PASS_THROUGH") not in ("PASS_THROUGH", "NORMAL")


def css_able(node: dict) -> bool:
    """Can plain CSS draw this node's own paint exactly?"""
    if node["type"] not in PLAIN or turned(node) or node.get("isMask"):
        return False
    if node["type"] == "ELLIPSE" and abs((node.get("arcData") or {}).get("endingAngle", 2 * math.pi) - 2 * math.pi) > 0.01:
        return False
    if node["type"] == "ELLIPSE" and (node.get("arcData") or {}).get("innerRadius", 0) > 0:
        return False
    if any(f["type"] not in ("SOLID", "GRADIENT_LINEAR", "GRADIENT_RADIAL") or f.get("blendMode", "NORMAL") != "NORMAL" for f in fills(node)):
        return False
    if any(s["type"] != "SOLID" for s in strokes(node)) or len(strokes(node)) > 1:
        return False
    return not any(e["type"] not in ("DROP_SHADOW", "INNER_SHADOW", "LAYER_BLUR", "BACKGROUND_BLUR") for e in effects(node))


def leaves(node: dict) -> int:
    inner = kids(node)
    return sum(leaves(k) for k in inner) if inner else 1


def any_node(node: dict, test) -> bool:
    return test(node) or any(any_node(k, test) for k in kids(node))


def signature(node: dict) -> str:
    """Two drawings with the same signature are the same drawing, wherever they sit."""
    b = box(node) or {"x": 0, "y": 0}

    def walk(n):
        c = box(n) or {"x": 0, "y": 0, "width": 0, "height": 0}
        return [n["type"], round(c["x"] - b["x"], 1), round(c["y"] - b["y"], 1), round(c["width"], 1), round(c["height"], 1), round(n.get("rotation") or 0, 3), n.get("opacity", 1), n.get("blendMode"), bool(n.get("isMask")),
                [[f["type"], f.get("color"), f.get("imageRef"), f.get("imageTransform"), f.get("opacity"), f.get("scaleMode"), f.get("gradientStops"), f.get("gradientHandlePositions")] for f in fills(n)],
                [[s["type"], s.get("color")] for s in strokes(n)], n.get("strokeWeight") if strokes(n) else 0, n.get("cornerRadius"), n.get("rectangleCornerRadii"), n.get("characters", ""), [walk(k) for k in kids(n)]]
    return hashlib.sha1(json.dumps(walk(node), sort_keys=True).encode()).hexdigest()[:14]


# ---- paint -------------------------------------------------------------------------------------------
def rgba(color: dict, alpha: float = 1.0) -> str:
    r, g, b = (round(color[k] * 255) for k in "rgb")
    a = round(color.get("a", 1) * alpha, 3)
    return f"#{r:02x}{g:02x}{b:02x}" if a >= 0.999 else f"rgba({r},{g},{b},{a:g})"


def gradient(f: dict, w: float, h: float) -> str:
    """Figma gives handle points inside the box; CSS wants an angle or a centre with radii."""
    p = [(v["x"] * w, v["y"] * h) for v in f["gradientHandlePositions"]]
    alpha = f.get("opacity", 1)
    stops = [(s["position"], rgba(s["color"], alpha)) for s in f["gradientStops"]]
    if f["type"] == "GRADIENT_LINEAR":
        dx, dy = p[1][0] - p[0][0], p[1][1] - p[0][1]
        length = math.hypot(dx, dy) or 1
        ux, uy = dx / length, dy / length
        angle = (math.degrees(math.atan2(uy, ux)) + 90) % 360
        half = (abs(ux) * w + abs(uy) * h) / 2  # CSS lines run through the centre, corner to corner
        base = (p[0][0] - w / 2) * ux + (p[0][1] - h / 2) * uy
        at = lambda t: (base + t * length + half) / (2 * half) * 100
        return f"linear-gradient({angle:.2f}deg," + ",".join(f"{c} {at(t):.2f}%" for t, c in stops) + ")"
    rx, ry = math.hypot(p[1][0] - p[0][0], p[1][1] - p[0][1]), math.hypot(p[2][0] - p[0][0], p[2][1] - p[0][1])
    cx, cy = p[0][0] / w * 100, p[0][1] / h * 100
    if abs(p[1][1] - p[0][1]) > abs(p[1][0] - p[0][0]):  # first handle runs down, so the axes swap
        rx, ry = ry, rx
    return f"radial-gradient(ellipse {rx / w * 100:.2f}% {ry / h * 100:.2f}% at {cx:.2f}% {cy:.2f}%," + ",".join(f"{c} {t * 100:.2f}%" for t, c in stops) + ")"


def paint(node: dict, w: float, h: float) -> dict:
    """The node's own look as CSS facts; lengths stay in design pixels and are scaled when written out."""
    out: dict = {}
    layers = [f for f in fills(node) if f["type"] != "IMAGE"]
    backs = [rgba(f["color"], f.get("opacity", 1)) if f["type"] == "SOLID" else gradient(f, w or 1, h or 1) for f in reversed(layers)]
    if len(backs) == 1 and "gradient" not in backs[0]:
        out["background"] = backs[0]
    elif backs:
        last = backs.pop() if "gradient" not in backs[-1] else ""
        out["background"] = ",".join(b if "gradient" in b else f"linear-gradient({b},{b})" for b in backs) + (f",{last}" if last else "")
    radii = node.get("rectangleCornerRadii")
    if node["type"] == "ELLIPSE":
        out["radius"] = ["50%"] * 4
    elif radii and any(radii):
        out["radius"] = [min(r, w / 2, h / 2) if w and h else r for r in radii]
    elif node.get("cornerRadius"):
        out["radius"] = [min(node["cornerRadius"], max(w, h) / 2)] * 4
    shadows, filters = [], []
    for e in effects(node):
        if e["type"] in ("DROP_SHADOW", "INNER_SHADOW"):
            shadow = {"x": e["offset"]["x"], "y": e["offset"]["y"], "r": e["radius"], "s": e.get("spread", 0), "c": rgba(e["color"]), "in": e["type"] == "INNER_SHADOW"}
            shadows.append(shadow)
        elif e["type"] == "LAYER_BLUR":
            filters.append({"blur": e["radius"] / 2})
        else:
            out["backdrop"] = e["radius"] / 2
    if shadows:
        out["shadow"] = shadows
    if filters:
        out["filter"] = filters
    line = strokes(node)
    if line:
        each = node.get("individualStrokeWeights")
        weights = [each[k] for k in ("top", "right", "bottom", "left")] if each else [node.get("strokeWeight", 1)] * 4
        out["stroke"] = {"c": rgba(line[0]["color"], line[0].get("opacity", 1)) if "color" in line[0] else "#000", "w": weights, "align": node.get("strokeAlign", "INSIDE"), "dash": bool(node.get("strokeDashes"))}
    if node.get("opacity", 1) < 0.995:
        out["opacity"] = round(node["opacity"], 3)
    if blended(node):
        out["blend"] = node["blendMode"].lower().replace("_", "-").replace("linear-dodge", "plus-lighter")
    if node.get("clipsContent"):
        out["clip"] = True
    return out


# ---- text -----------------------------------------------------------------------------------------------
def text_style(style: dict, paints: list[dict], size: tuple[float, float] = (1, 1)) -> dict:
    out = {"family": style.get("fontFamily", "Inter"), "weight": round(style.get("fontWeight", 400)), "size": style.get("fontSize", 16), "lh": style.get("lineHeightPx", 0), "ls": style.get("letterSpacing", 0)}
    named = re.search(r"-(\d)00\b|-(\d)00(?=[A-Z]|$)", style.get("fontPostScriptName") or "")
    if named:  # the font file's own name is more exact than the rounded weight
        out["weight"] = int(named.group(1) or named.group(2)) * 100
    if style.get("italic"):
        out["italic"] = True
    if style.get("textCase") in ("UPPER", "LOWER", "TITLE"):
        out["case"] = {"UPPER": "uppercase", "LOWER": "lowercase", "TITLE": "capitalize"}[style["textCase"]]
    if style.get("textDecoration") in ("UNDERLINE", "STRIKETHROUGH"):
        out["deco"] = {"UNDERLINE": "underline", "STRIKETHROUGH": "line-through"}[style["textDecoration"]]
    top = [f for f in paints if f.get("visible", True)]
    if top:
        f = top[-1]
        if f["type"] == "SOLID":
            out["color"] = rgba(f["color"], f.get("opacity", 1))
        elif f["type"].startswith("GRADIENT") and f["type"] in ("GRADIENT_LINEAR", "GRADIENT_RADIAL"):
            out["gradient"] = gradient(f, *size)
    return out


def text(node: dict, w: float, h: float) -> dict:
    chars, style = node.get("characters", ""), node.get("style", {})
    base = text_style(style, fills(node), (w, h))
    table, marks = node.get("styleOverrideTable") or {}, node.get("characterStyleOverrides") or []
    runs, n = [], 0
    while n < len(chars):
        mark = marks[n] if n < len(marks) else 0
        end = n
        while end < len(chars) and (marks[end] if end < len(marks) else 0) == mark:
            end += 1
        over = table.get(str(mark)) if mark else None
        run = {"text": chars[n:end]}
        if over:
            merged = text_style({**style, **over}, over.get("fills") or fills(node), (w, h))
            run["style"] = {k: v for k, v in merged.items() if base.get(k) != v}
            if over.get("hyperlink", {}).get("url"):
                run["url"] = over["hyperlink"]["url"]
        runs.append(run)
        n = end
    spans = sorted({r["style"]["lh"] for r in runs if r.get("style", {}).get("lh")} | {base["lh"]})
    base.update(align=style.get("textAlignHorizontal", "LEFT").lower(), valign=style.get("textAlignVertical", "TOP").lower(), auto=style.get("textAutoResize", "NONE"), runs=runs, para=style.get("paragraphSpacing", 0))
    if style.get("textTruncation") == "ENDING":
        base["truncate"] = style.get("maxLines", 1)
    if style.get("hyperlink", {}).get("url"):
        base["url"] = style["hyperlink"]["url"]
    base["lists"] = [t for t in node.get("lineTypes") or []]
    base["mixed"] = len(spans) > 1
    if node.get("figLines"):  # Figma's own line breaks (from a .fig): the exact number of lines and each line's width
        base["fig_lines"] = [{"first": l["first"], "w": l["w"]} for l in node["figLines"]]
    return base


# ---- the tree ---------------------------------------------------------------------------------------------
class Decoder:
    """One page. `art` collects every drawing or picture Figma must render; `refs` every original photo used as a fill."""

    def __init__(self, frame: dict, components: dict | None = None):
        self.frame = frame
        b = box(frame)
        self.x, self.y, self.w, self.h = b["x"], b["y"], b["width"], b["height"]
        self.z = 0
        self.art: dict[str, dict] = {}
        self.refs: set[str] = set()
        self.wants: set[str] = set()  # variants reached by a click, hover or timer
        self.hosts: list[str] = []  # the instances we are inside, innermost last
        self.components = components or {}
        self.where: dict[str, list] = {}
        self._place(frame, [[1, 0, self.x], [0, 1, self.y]])

    def _place(self, node: dict, m: list) -> None:
        """Absolute transform of every node: the chain of relative ones from the frame down."""
        self.where[node["id"]] = m
        for k in node.get("children") or []:
            r = k.get("relativeTransform")
            if r:
                self._place(k, [[m[0][0] * r[0][0] + m[0][1] * r[1][0], m[0][0] * r[0][1] + m[0][1] * r[1][1], m[0][0] * r[0][2] + m[0][1] * r[1][2] + m[0][2]],
                                [m[1][0] * r[0][0] + m[1][1] * r[1][0], m[1][0] * r[0][1] + m[1][1] * r[1][1], m[1][0] * r[0][2] + m[1][1] * r[1][2] + m[1][2]]])

    def place(self, node: dict) -> dict:
        b = box(node)
        self.z += 1
        return {"id": node["id"], "name": node.get("name", ""), "x": b["x"] - self.x, "y": b["y"] - self.y, "w": b["width"], "h": b["height"], "z": self.z}

    def node(self, node: dict, clip: tuple) -> dict | None:
        b = box(node)
        if not shown(node) or b is None:
            return None
        near = (max(clip[0], b["x"]), max(clip[1], b["y"]), min(clip[2], b["x"] + b["width"]), min(clip[3], b["y"] + b["height"]))
        bounds = node.get("absoluteRenderBounds") or b
        if bounds["x"] >= clip[2] or bounds["y"] >= clip[3] or bounds["x"] + bounds["width"] <= clip[0] or bounds["y"] + bounds["height"] <= clip[1]:
            return None  # entirely outside what can be seen
        if node["type"] == "TEXT":
            if not node.get("characters", "").strip() or not (fills(node) or strokes(node)):
                return None
            out = self.place(node)
            if turned(node):
                return self.drawing(node, out, clip, alt=node["characters"])
            r = node.get("absoluteRenderBounds") or b
            line = strokes(node)
            out.update(t="text", sig=signature(node), ink=[r["x"] - self.x, r["y"] - self.y, r["width"], r["height"]], text=text(node, b["width"], b["height"]), css={k: v for k, v in paint({**node, "fills": [], "strokes": []}, b["width"], b["height"]).items() if k in ("opacity", "blend", "shadow")})
            if line and "color" in line[0]:
                out["text"]["line"] = {"w": node.get("strokeWeight", 1) * (2 if node.get("strokeAlign") == "OUTSIDE" else 1), "c": rgba(line[0]["color"], line[0].get("opacity", 1)), "hollow": not fills(node)}
            return out
        if node["type"] == "TEXT_PATH":
            return self.curve(node, self.place(node))
        worded, inner = has_text(node), kids(node)
        acts = self.acts(node)
        if node["type"] == "INSTANCE":
            self.hosts.append(node["id"])
            try:
                return self.container(node, b, near, clip, worded, inner, acts)
            finally:
                self.hosts.pop()
        return self.container(node, b, near, clip, worded, inner, acts)

    def container(self, node: dict, b: dict, near: tuple, clip: tuple, worded: bool, inner: list, acts: list) -> dict | None:
        deep = any_node(node, lambda n: n is not node and bool(self.acts(n)))
        if not worded and acts and not deep:  # an icon or picture that does something
            out = self.drawing(node, self.place(node), clip)
            return {**out, "acts": self.bind(acts)}
        simple_parts = node["type"] in ("FRAME", "INSTANCE", "COMPONENT") and css_able(node) and 1 <= len(inner) <= 4 and all(not kids(k) and not k.get("isMask") and not blended(k) and not turned(k) and k["type"] in ("RECTANGLE", "ELLIPSE", "FRAME") and (css_able(k) or any(f["type"] == "IMAGE" for f in fills(k))) for k in inner) and b["width"] > 120
        if not worded and not deep and not simple_parts:
            if css_able(node) and not inner:
                if not (fills(node) or strokes(node) or effects(node)):
                    return None
                out = self.place(node)
                out.update(t="box", css=paint(node, b["width"], b["height"]), kids=[])
                return out
            if not inner and not fills(node) and not strokes(node):
                return None
            if not any_node(node, lambda n: bool(fills(n) or strokes(n))):
                return None
            return self.drawing(node, self.place(node), clip)
        out = self.place(node)
        look = paint(node, b["width"], b["height"])
        for f in fills(node):
            if f["type"] == "IMAGE" and f.get("imageRef"):
                self.refs.add(f["imageRef"])
                out.setdefault("photos", []).append({"ref": f["imageRef"], "mode": f.get("scaleMode", "FILL"), "m": f.get("imageTransform"), "opacity": f.get("opacity", 1), "rot": f.get("rotation", 0), "filters": f.get("filters"), "over": fills(node).index(f)})
        if out.get("photos") and any(f["type"] != "IMAGE" for f in fills(node)[out["photos"][-1]["over"] + 1:]):
            # paint above the photo: keep it as a veil
            above = fills(node)[out["photos"][-1]["over"] + 1:]
            below = fills(node)[:out["photos"][-1]["over"]]
            out["veil"] = paint({**node, "fills": [f for f in above if f["type"] != "IMAGE"], "strokes": [], "effects": []}, b["width"], b["height"]).get("background")
            look.pop("background", None)
            under = paint({**node, "fills": [f for f in below if f["type"] != "IMAGE"], "strokes": [], "effects": []}, b["width"], b["height"]).get("background")
            if under:
                look["background"] = under
        out.update(t="box", css=look, kids=[], layout={"mode": node.get("layoutMode", "NONE"), "gap": node.get("itemSpacing", 0), "kind": node["type"]})
        if acts:
            out["acts"] = self.bind(acts)
        inside = near if node.get("clipsContent") else clip
        out["kids"] = self.row(inner, inside)
        return out if out["kids"] or look or out.get("photos") else None

    def row(self, nodes: list[dict], clip: tuple) -> list[dict]:
        """Children in paint order. A mask clips the siblings above it."""
        out: list[dict] = []
        for n, node in enumerate(nodes):
            if node.get("isMask"):
                rest = nodes[n + 1:]
                b = box(node)
                if not b:
                    continue
                if not any(has_text(k) for k in rest):
                    continue
                self.z += 1
                frame = {"id": node["id"] + "-mask", "name": "mask", "x": b["x"] - self.x, "y": b["y"] - self.y, "w": b["width"], "h": b["height"], "z": self.z, "t": "box", "layout": {"mode": "NONE", "gap": 0, "kind": "MASK"},
                         "css": {k: v for k, v in paint({**node, "fills": [], "strokes": [], "effects": []}, b["width"], b["height"]).items() if k == "radius"} | {"clip": True}, "kids": []}
                frame["kids"] = self.row(rest, (max(clip[0], b["x"]), max(clip[1], b["y"]), min(clip[2], b["x"] + b["width"]), min(clip[3], b["y"] + b["height"])))
                return out + ([frame] if frame["kids"] else [])
            made = self.node(node, clip)
            if made:
                out.append(made)
        return out

    def curve(self, node: dict, out: dict) -> dict | None:
        """Words that follow a line: live text on the same path."""
        if not node.get("characters", "").strip() or not fills(node):
            return None
        out.update(t="curve", text=text(node, out["w"], out["h"]), network=node.get("vectorNetwork") or {}, start=(node.get("textPathStartData") or {}), size=[(node.get("size") or {}).get("x", out["w"]), (node.get("size") or {}).get("y", out["h"])], css={})
        return out

    def drawing(self, node: dict, out: dict, clip: tuple, alt: str = "") -> dict:
        """A part CSS cannot draw exactly is rendered by Figma itself and cropped to what can be seen."""
        r = node.get("absoluteRenderBounds") or box(node)
        seen = (max(clip[0], r["x"]), max(clip[1], r["y"]), min(clip[2], r["x"] + r["width"]), min(clip[3], r["y"] + r["height"]))
        simple = leaves(node) <= 16 and not any_node(node, lambda n: any(f["type"] == "IMAGE" for f in fills(n)) or bool(effects(n)) or blended(n) or any(f["type"] in ("GRADIENT_ANGULAR", "GRADIENT_DIAMOND") for f in fills(n)))
        sig = signature(node)
        self.art.setdefault(sig, {"node": node, "m": self.where.get(node["id"]), "id": node["id"], "simple": simple, "box": [r["x"], r["y"], r["width"], r["height"]], "own": [box(node)[k] for k in ("x", "y", "width", "height")], "photo": any_node(node, lambda n: any(f["type"] == "IMAGE" for f in fills(n))), "leaves": leaves(node), "name": node.get("name", "")})
        out.update(t="art", sig=sig, alt=alt, x=seen[0] - self.x, y=seen[1] - self.y, w=seen[2] - seen[0], h=seen[3] - seen[1],
                   crop=[(seen[0] - r["x"]) / r["width"] if r["width"] else 0, (seen[1] - r["y"]) / r["height"] if r["height"] else 0, (seen[2] - seen[0]) / r["width"] if r["width"] else 1, (seen[3] - seen[1]) / r["height"] if r["height"] else 1],
                   css={"blend": node["blendMode"].lower().replace("_", "-").replace("linear-dodge", "plus-lighter")} if blended(node) else {})
        return out

    def bind(self, acts: list[dict]) -> list[dict]:
        for a in acts:
            if a["kind"] == "change":
                a["host"] = self.hosts[-1] if self.hosts else ""
                self.wants.add(a["to"])
        return acts

    def variant(self, node: dict, x: float, y: float) -> dict | None:
        """Another state of an instance, decoded onto the place where the instance sits."""
        b = box(node)
        keep = (self.x, self.y)
        self._place(node, [[1, 0, b["x"]], [0, 1, b["y"]]])
        self.x, self.y = b["x"] - x, b["y"] - y
        try:
            return self.node({**node, "type": "FRAME", "interactions": node.get("interactions")}, (b["x"], b["y"], b["x"] + b["width"], b["y"] + b["height"]))
        finally:
            self.x, self.y = keep

    def acts(self, node: dict) -> list[dict]:
        out = []
        for i in node.get("interactions") or []:
            trigger = (i.get("trigger") or {}).get("type", "")
            for a in i.get("actions") or []:
                if not a:
                    continue
                if a.get("type") == "URL" and a.get("url"):
                    out.append({"kind": "url", "to": a["url"], "on": trigger})
                elif a.get("type") == "NODE" and a.get("destinationId"):
                    kind = {"CHANGE_TO": "change", "NAVIGATE": "go", "OVERLAY": "overlay", "SWAP": "overlay", "SCROLL_TO": "scroll"}.get(a.get("navigation"), "")
                    if kind:
                        out.append({"kind": kind, "to": a["destinationId"], "on": trigger, "delay": (i.get("trigger") or {}).get("timeout", 0)})
        return out

    def painted(self) -> list[float]:
        """Figma's picture of a page covers what it painted, which can spill past the page's edge."""
        r = self.frame.get("absoluteRenderBounds") or box(self.frame)
        return [r["x"] - self.x, r["y"] - self.y, r["width"], r["height"]]

    def page(self) -> dict:
        """Bands down the page, plus whatever the design pins to the screen."""
        clip = (self.x, self.y, self.x + self.w, self.y + self.h)
        parts = []
        for k in kids(self.frame):
            b = box(k)
            single = k["type"] in ("FRAME", "GROUP", "INSTANCE") and b and b["height"] >= self.h * 0.8 and not fills(k) and not effects(k) and has_text(k) and k.get("scrollBehavior") != "FIXED"
            parts += [(c, k) for c in kids(k)] if single else [(k, self.frame)]
        pinned, bands = [], []
        for node, _ in parts:
            top_nav = box(node) and box(node)["y"] - self.y < 60 and box(node)["height"] < 320 and (re.search(r"\bnav|header|menu bar|top bar\b", node.get("name", ""), re.I) is not None)
            made = self.node(node, clip)
            if made is None:
                continue
            made["pinned"] = node.get("scrollBehavior") == "FIXED"
            (pinned if (made["pinned"] or top_nav) and made["y"] < 200 and made["h"] < 420 else bands).append(made)
        groups: list[dict] = []
        for item in sorted(bands, key=lambda i: (i["y"], i["z"])):
            last = groups[-1] if groups else None
            over = min(last["y"] + last["h"], item["y"] + item["h"]) - item["y"] if last else 0
            if last and over > 0.35 * min(item["h"], last["h"]):
                last["items"].append(item)
                bottom = max(last["y"] + last["h"], item["y"] + item["h"])
                last["h"] = bottom - last["y"]
            else:
                groups.append({"y": item["y"], "h": item["h"], "items": [item]})
        for n, g in enumerate(groups):  # every band runs to the next, so the page keeps its exact height
            end = groups[n + 1]["y"] if n + 1 < len(groups) else max(self.h, g["y"] + g["h"])
            start = 0 if n == 0 else g["y"]
            g.update(y=start, h=max(1, end - start))
        return {"id": self.frame["id"], "name": self.frame["name"], "w": self.w, "h": self.h, "painted": self.painted(), "background": paint({**self.frame, "children": []}, self.w, self.h).get("background", "#ffffff"), "pinned": pinned, "bands": groups}


# ---- what the design says about itself --------------------------------------------------------------------
def walk(ir: dict):
    yield ir
    for k in ir.get("kids") or []:
        yield from walk(k)
    for k in ir.get("states") or []:
        yield from walk(k)


def everything(page: dict):
    for p in page["pinned"]:
        yield from walk(p)
    for g in page["bands"]:
        for i in g["items"]:
            yield from walk(i)


def words(t: dict) -> str:
    return re.sub(r"\s+", " ", "".join(r["text"] for r in t["runs"])).strip()


def tokens(pages: list[dict]) -> dict:
    """Colours, type, corners, shadows and spacing with how often the design uses each."""
    colour, type_, radius, shadow, gap, grads, buttons = Counter(), Counter(), Counter(), Counter(), Counter(), Counter(), Counter()
    for page in pages:
        for n in everything(page):
            css = n.get("css") or {}
            if n["t"] == "box" and css.get("background"):
                if "gradient" in css["background"]:
                    grads[css["background"]] += 1
                else:
                    colour[(css["background"], "surface")] += max(1, round(n["w"] * n["h"] / 20000))
            if n["t"] == "text":
                t = n["text"]
                for style in [t] + [{**t, **r.get("style", {})} for r in t["runs"] if r.get("style")]:
                    if style.get("color"):
                        colour[(style["color"], "text")] += 1
                    type_[(style["family"], style["weight"], round(style["size"], 1), round(style["lh"], 1), bool(style.get("italic")))] += 1
            if css.get("radius") and css["radius"][0] != "50%":
                radius[round(max(css["radius"]))] += 1
            for s in css.get("shadow") or []:
                shadow[json.dumps(s, sort_keys=True)] += 1
            if (n.get("layout") or {}).get("gap"):
                gap[round(n["layout"]["gap"])] += 1
            if is_button(n):
                buttons[(css.get("background", "none"), round(max(css.get("radius") or [0]) if (css.get("radius") or [0])[0] != "50%" else 999), round(n["h"]))] += 1
    total: Counter = Counter()
    for (c, _), v in colour.items():
        total[c] += v
    return {"colors": [{"value": c, "uses": v, "as": sorted({a for (k, a) in colour if k == c})} for c, v in total.most_common(24)],
            "type": [{"family": f, "weight": w, "size": s, "line": l, "italic": i, "uses": v} for (f, w, s, l, i), v in type_.most_common(40)],
            "families": [f for f, _ in Counter(k[0] for k in type_.elements()).most_common()],
            "radius": [{"value": r, "uses": v} for r, v in radius.most_common(8)], "shadows": [{**json.loads(s), "uses": v} for s, v in shadow.most_common(8)],
            "spacing": [{"value": g, "uses": v} for g, v in gap.most_common(10)], "gradients": [{"value": g, "uses": v} for g, v in grads.most_common(8)],
            "buttons": [{"background": b, "radius": r, "height": h, "uses": v} for (b, r, h), v in buttons.most_common(6)]}


def is_button(n: dict) -> bool:
    if n["t"] != "box" or not (n.get("css") or {}).get("background") and not (n.get("css") or {}).get("stroke"):
        return False
    texts = [k for k in walk(n) if k["t"] == "text"]
    return len(texts) == 1 and 24 <= n["h"] <= 90 and 50 <= n["w"] <= 460 and len(words(texts[0]["text"])) <= 34 and bool(n["css"].get("radius") or n["css"].get("stroke"))


def content(page: dict) -> list[str]:
    """The words of a page in reading order."""
    texts = [n for n in everything(page) if n["t"] == "text"]
    return [words(n["text"]) for n in sorted(texts, key=lambda n: (round(n["y"] / 12), n["x"]))]
