"""Vector Designer: seeded generative SVG in the brand palette. Original work, so there is nothing to license."""
from __future__ import annotations

import html
import math
import random
import re

from opensimplex import OpenSimplex
from scour import scour

from . import config, color

STYLES = ("contour", "bauhaus", "waves", "orbit", "petals", "rays", "strata", "weave", "dots", "ribbons")
# pop and pop2 are the brand colour pair that reads best on the section's own tone.
INK = ("var(--pop)", "var(--fg)", "var(--pop2)", "var(--line)", "var(--card)")


def _n(v: float) -> str:
    return f"{v:.1f}".rstrip("0").rstrip(".")


def svg(style: str, seed: int, w: int = 800, h: int = 900, colors: tuple = INK, title: str = "") -> str:
    style = style if style in STYLES else "bauhaus"
    body = globals()["_" + style](random.Random(seed), w, h, colors)
    label = f"<title>{html.escape(title)}</title>" if title else ""
    role = 'role="img"' if title else 'aria-hidden="true" focusable="false"'
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" preserveAspectRatio="xMidYMid slice" '
            f'fill="none" {role}>{label}{body}</svg>')


def _contour(r, w, h, c):
    noise, out = OpenSimplex(r.randint(0, 9999)), []
    step = 72
    for k in range(15):
        y0, pts = h * (k - 1) / 13, []
        for i in range(-1, w // step + 3):
            x = i * step
            pts.append((x, y0 + noise.noise2(x / 270, y0 / 210) * 92))
        d = f"M{_n(pts[0][0])} {_n(pts[0][1])}" + "".join(
            f"S{_n(b[0] - step / 2)} {_n(b[1])} {_n(b[0])} {_n(b[1])}" for b in pts[1:])
        out.append(f'<path d="{d}" stroke="{c[0] if k % 4 == 1 else c[3]}" stroke-width="{3 if k % 4 == 1 else 1.6}"/>')
    return "".join(out)


def _bauhaus(r, w, h, c):
    n = 4
    t, out = w / n, []
    for row in range(math.ceil(h / t)):
        for col in range(n):
            x, y = col * t, row * t
            if r.random() < 0.16:
                continue
            fg, bg = r.choice([(c[0], c[4]), (c[1], c[0]), (c[2], c[4]), (c[4], c[0]), (c[0], c[3])])
            out.append(f'<rect x="{_n(x)}" y="{_n(y)}" width="{_n(t + .5)}" height="{_n(t + .5)}" fill="{bg}"/>')
            kind = r.randint(0, 5)
            if kind == 0:
                out.append(f'<circle cx="{_n(x + t / 2)}" cy="{_n(y + t / 2)}" r="{_n(t * .34)}" fill="{fg}"/>')
            elif kind == 1:
                cx, cy = x + t * r.randint(0, 1), y + t * r.randint(0, 1)
                sx, sy = (1 if cx == x else -1), (1 if cy == y else -1)
                sweep = 1 if sx * sy > 0 else 0
                out.append(f'<path d="M{_n(cx)} {_n(cy)}h{_n(sx * t)}A{_n(t)} {_n(t)} 0 0 {sweep} {_n(cx)} {_n(cy + sy * t)}Z" fill="{fg}"/>')
            elif kind == 2:
                out.append(f'<path d="M{_n(x)} {_n(y)}h{_n(t)}L{_n(x)} {_n(y + t)}Z" fill="{fg}"/>')
            elif kind == 3:
                out.append(f'<path d="M{_n(x)} {_n(y + t / 2)}a{_n(t / 2)} {_n(t / 2)} 0 0 1 {_n(t)} 0Z" fill="{fg}"/>')
            elif kind == 4:
                for k in range(3):
                    out.append(f'<rect x="{_n(x)}" y="{_n(y + t * (k * 2 + .5) / 6)}" width="{_n(t)}" height="{_n(t / 6)}" fill="{fg}"/>')
            else:
                out.append(f'<circle cx="{_n(x + t / 2)}" cy="{_n(y + t / 2)}" r="{_n(t * .33)}" stroke="{fg}" stroke-width="{_n(t * .14)}"/>')
    return "".join(out)


def _waves(r, w, h, c):
    out, n = [], 8
    for k in range(n):
        y, amp, ph = h * (.16 + k * .115), 34 + r.random() * 34, r.random() * 6.3
        pts = [(x, y + math.sin(x / w * 6.3 + ph) * amp) for x in range(0, w + 101, 100)]
        d = f"M{pts[0][0]} {_n(pts[0][1])}" + "".join(f"S{_n(b[0] - 45)} {_n(b[1])} {b[0]} {_n(b[1])}" for b in pts[1:])
        out.append(f'<path d="{d}V{h}H0Z" fill="{[c[4], c[0], c[2]][k % 3]}" opacity="{_n(.35 + k * .08)}"/>')
    return "".join(out)


def _orbit(r, w, h, c):
    cx, cy, out = w * .58, h * .46, []
    for k in range(7):
        rad = 70 + k * 78
        out.append(f'<circle cx="{_n(cx)}" cy="{_n(cy)}" r="{rad}" stroke="{c[3]}" stroke-width="2"/>')
        a = r.random() * 6.283
        out.append(f'<circle cx="{_n(cx + math.cos(a) * rad)}" cy="{_n(cy + math.sin(a) * rad)}" r="{_n(9 + r.random() * 30)}" fill="{r.choice([c[0], c[1], c[2]])}"/>')
    out.append(f'<circle cx="{_n(cx)}" cy="{_n(cy)}" r="46" fill="{c[0]}"/>')
    return "".join(out)


def _petals(r, w, h, c):
    out = []
    for cx, cy, size, fillc in ((w * .62, h * .34, w * .42, c[0]), (w * .28, h * .74, w * .26, c[2]), (w * .86, h * .82, w * .2, c[1])):
        n = r.choice([6, 8, 10])
        petal = f"M0 0C{_n(size * .34)} {_n(-size * .3)} {_n(size * .3)} {_n(-size * .86)} 0 {_n(-size)}C{_n(-size * .3)} {_n(-size * .86)} {_n(-size * .34)} {_n(-size * .3)} 0 0Z"
        for k in range(n):
            out.append(f'<path transform="translate({_n(cx)} {_n(cy)}) rotate({_n(360 / n * k)})" d="{petal}" fill="{fillc}" opacity="{.92 if k % 2 else .68}"/>')
        out.append(f'<circle cx="{_n(cx)}" cy="{_n(cy)}" r="{_n(size * .14)}" fill="{c[4]}"/>')
    return "".join(out)


def _rays(r, w, h, c):
    cx, cy, out, n = w * .72, h * .3, [], 26
    for k in range(n):
        a, b = 6.2832 * k / n, 6.2832 * (k + .5) / n
        rad = w * 1.5
        out.append(f'<path d="M{_n(cx)} {_n(cy)}L{_n(cx + math.cos(a) * rad)} {_n(cy + math.sin(a) * rad)}L{_n(cx + math.cos(b) * rad)} {_n(cy + math.sin(b) * rad)}Z" fill="{c[0] if k % 2 else c[4]}" opacity="{.9 if k % 2 else .6}"/>')
    out.append(f'<circle cx="{_n(cx)}" cy="{_n(cy)}" r="{_n(w * .2)}" fill="{c[1]}"/><circle cx="{_n(cx)}" cy="{_n(cy)}" r="{_n(w * .14)}" fill="{c[0]}"/>')
    return "".join(out)


def _strata(r, w, h, c):
    noise, out = OpenSimplex(r.randint(0, 9999)), []
    out.append(f'<circle cx="{_n(w * .66)}" cy="{_n(h * .24)}" r="{_n(w * .15)}" fill="{c[0]}"/>')
    for k in range(7):
        base, pts = h * (.34 + k * .105), []
        for x in range(0, w + 81, 80):
            pts.append((x, base + noise.noise2(x / 300, k * 3.1) * 78))
        d = f"M0 {_n(pts[0][1])}" + "".join(f"S{b[0] - 38} {_n(b[1])} {b[0]} {_n(b[1])}" for b in pts[1:])
        out.append(f'<path d="{d}V{h}H0Z" fill="{[c[4], c[3], c[2], c[0]][min(k // 2, 3)]}" opacity="{_n(.5 + k * .07)}"/>')
    return "".join(out)


def _weave(r, w, h, c):
    out, t = [], 134
    for row in range(h // t + 1):
        for col in range(w // t + 1):
            x, y, f = col * t, row * t, r.choice([c[0], c[2], c[1], c[4], c[3]])
            across = (row + col) % 2
            for k in range(3):
                if across:
                    out.append(f'<rect x="{x}" y="{_n(y + 8 + k * 42)}" width="{t}" height="30" rx="15" fill="{f}"/>')
                else:
                    out.append(f'<rect x="{_n(x + 8 + k * 42)}" y="{y}" width="30" height="{t}" rx="15" fill="{f}"/>')
    return "".join(out)


def _dots(r, w, h, c):
    noise, out, t = OpenSimplex(r.randint(0, 9999)), [], 54
    for row in range(h // t + 1):
        for col in range(w // t + 1):
            v = (noise.noise2(col / 5, row / 5) + 1) / 2 * (col / (w / t)) ** .6
            if v > .16:
                out.append(f'<circle cx="{col * t + t // 2}" cy="{row * t + t // 2}" r="{_n(v * 27)}" fill="{c[0] if v > .52 else c[2] if v > .36 else c[3]}"/>')
    return "".join(out)


def _ribbons(r, w, h, c):
    out = []
    for k in range(6):
        x, s = w * (.1 + k * .16), r.choice([-1, 1])
        out.append(f'<path d="M{_n(x)} -40C{_n(x + s * 260)} {_n(h * .3)} {_n(x - s * 300)} {_n(h * .62)} {_n(x + s * 90)} {h + 40}" stroke="{[c[0], c[2], c[1], c[4], c[0], c[3]][k]}" stroke-width="{_n(30 + r.random() * 60)}" stroke-linecap="round"/>')
    return "".join(out)


CORNER = ('<svg viewBox="0 0 100 100" aria-hidden="true" focusable="false">{}</svg>')
CORNERS = {
    "sharp": '<path fill="currentColor" d="M0 0h50v50H0zM50 50h50v50H50z"/>',
    "soft": '<path fill="currentColor" d="M0 100A100 100 0 0 1 100 0v50a50 50 0 0 0-50 50z"/>',
    "round": '<circle cx="50" cy="50" r="50" fill="currentColor"/>',
    "arch": '<path fill="currentColor" d="M50 0c6 32 18 44 50 50-32 6-44 18-50 50-6-32-18-44-50-50C32 44 44 32 50 0z"/>',
}


def corner(edge: str) -> str:
    return CORNER.format(CORNERS.get(edge, CORNERS["soft"]))


def grain() -> str:
    return ('<svg xmlns="http://www.w3.org/2000/svg" width="220" height="220"><filter id="n"><feTurbulence type="fractalNoise" '
            'baseFrequency=".8" numOctaves="2" stitchTiles="stitch"/><feColorMatrix values="0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 .9 0"/>'
            '</filter><rect width="220" height="220" filter="url(#n)"/></svg>')


def icon(name: str) -> str:
    """Lucide icon (ISC licence), stripped to what a page needs."""
    name = re.sub(r"[^a-z0-9-]", "", str(name).lower().replace("_", "-").replace(" ", "-"))
    path = config.ROOT / "app/icons" / f"{name}.svg"
    if not path.exists():
        path = config.ROOT / "app/icons" / f"{nearest(name)}.svg"
    inner = re.search(r"<svg[^>]*>(.*)</svg>", path.read_text(), re.S).group(1)
    inner = re.sub(r"\s+", " ", inner).strip()
    return ('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" '
            f'stroke-linejoin="round" aria-hidden="true" focusable="false">{inner}</svg>')


_names: list[str] = []


def nearest(name: str) -> str:
    if not _names:
        _names.extend(p.stem for p in (config.ROOT / "app/icons").glob("*.svg"))
    words = [w for w in name.split("-") if len(w) > 2]
    for word in words:
        hits = [n for n in _names if word in n.split("-")]
        if hits:
            return min(hits, key=len)
    return "circle-check"


def optimise(source: str) -> str:
    options = scour.sanitizeOptions()
    options.remove_metadata = options.strip_comments = options.enable_viewboxing = True
    options.indent_type, options.newlines = "none", False
    return scour.scourString(source, options).strip()


def lint(source: str, budget: int = 40_000) -> list[str]:
    problems = []
    if "viewBox" not in source and "filter" not in source:
        problems.append("no viewBox")
    if re.search(r"<script|on\w+=|xlink:href=[\"']http|<foreignObject", source, re.I):
        problems.append("active content")
    if len(source) > budget:
        problems.append(f"{len(source)} bytes, budget {budget}")
    return problems


def solid_colors(palette: dict) -> tuple:
    return (palette["accent"], palette["ink"], palette["second"], color.mix(palette["bg"], palette["ink"], .16), palette["tint"])
