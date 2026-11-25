"""Palette engine: OKLCH ramps and contrast-solved tone sets."""
from __future__ import annotations

from coloraide import Color


def parse(value: str, default: str = "#222222") -> Color:
    try:
        return Color(value).convert("oklch")
    except (ValueError, TypeError):
        return Color(default).convert("oklch")


def hex_of(c: Color) -> str:
    return c.convert("srgb").fit("srgb").to_string(hex=True)


def contrast(a: str, b: str) -> float:
    return Color(a).contrast(b, method="wcag21")


def lightness(value: str) -> float:
    return float(parse(value)["lightness"])


def shift(value: str, dl: float = 0.0, chroma: float = 1.0, dh: float = 0.0) -> str:
    c = parse(value)
    c["lightness"] = max(0.0, min(1.0, c["lightness"] + dl))
    c["chroma"] = max(0.0, c["chroma"] * chroma)
    hue = c["hue"]
    c["hue"] = (0 if hue != hue else hue) + dh
    return hex_of(c)


def mix(a: str, b: str, amount: float) -> str:
    """`amount` of b into a."""
    return Color(a).mix(b, amount, space="oklab").convert("srgb").fit("srgb").to_string(hex=True)


def ensure(fg: str, bg: str, target: float) -> str:
    """The nearest lightness of fg, in either direction, that reaches the ratio. Hue is kept."""
    if contrast(fg, bg) >= target:
        return fg
    for n in range(1, 60):
        hits = [c for c in (shift(fg, dl=-0.02 * n), shift(fg, dl=0.02 * n)) if contrast(c, bg) >= target]
        if hits:
            return max(hits, key=lambda c: contrast(c, bg))
    return max(("#000000", "#ffffff"), key=lambda c: contrast(c, bg))


def on(bg: str, dark: str, light: str, target: float = 4.5) -> str:
    """The better of two text colours for a fill."""
    best = max((dark, light), key=lambda c: contrast(c, bg))
    return best if contrast(best, bg) >= target else max(("#000000", "#ffffff"), key=lambda c: contrast(c, bg))


def fill(value: str, dark: str, light: str) -> str:
    """Nudge a brand fill until some text colour reads on it at AA."""
    out = value
    for _ in range(12):
        if max(contrast(dark, out), contrast(light, out)) >= 4.6:
            return out
        out = shift(out, dl=-0.02)
    return out


def tones(p: dict) -> dict[str, dict]:
    """Five tone sets from six seeds. Every text/background pair is solved to WCAG AA or better."""
    bg, ink = hex_of(parse(p["bg"], "#ffffff")), hex_of(parse(p["ink"], "#161616"))
    ink = ensure(ink, bg, 10)
    accent, second = hex_of(parse(p["accent"], "#c2410c")), hex_of(parse(p["second"], "#f2b705"))
    deep = hex_of(parse(p.get("deep") or mix(ink, accent, 0.12)))
    if lightness(deep) > 0.36:
        deep = shift(deep, dl=0.30 - lightness(deep))
    tint = hex_of(parse(p.get("tint") or mix(bg, accent, 0.08)))
    for amount in (0.7, 0.45, 0.25, 0.1, 0.0):  # ease the tint towards the page until text is as clear as on the page itself
        if contrast(ink, tint) >= min(8.0, contrast(ink, bg)):
            break
        tint = mix(bg, tint, amount)
    light = bg if lightness(bg) > 0.8 else "#fbfaf7"
    dark = ink if lightness(ink) < 0.4 else "#141414"
    accent, second = fill(accent, dark, light), fill(second, dark, light)

    def make(back: str, fore: str, acc: str) -> dict:
        acc_fill = acc if contrast(acc, back) >= 1.25 else shift(acc, dl=-0.12 if lightness(back) > 0.5 else 0.12)
        # Filled controls need 3:1 against their surroundings to read as controls.
        solid = ensure(acc_fill, back, 3.0)
        return {"bg": back, "fg": fore, "mut": ensure(mix(fore, back, 0.36), back, 4.8), "line": mix(back, fore, 0.16),
                "card": mix(back, fore, 0.045) if lightness(back) > 0.5 else mix(back, "#ffffff", 0.07),
                "acc": solid, "on": on(solid, dark, light), "acctext": ensure(acc, back, 4.6)}

    accent_fore, second_fore = on(accent, dark, light), on(second, dark, light)
    out = {
        "base": make(bg, ink, accent),
        "tint": make(tint, ink, accent),
        "accent": make(accent, accent_fore, accent_fore),
        "second": make(second, second_fore, second_fore),
        "deep": make(deep, on(deep, dark, light), second if contrast(second, deep) >= 3 else accent),
    }
    brand = [accent, second, deep, bg, tint]
    for tone in out.values():
        # The two brand colours furthest from this background carry the artwork.
        ranked = sorted((c for c in brand[:3] + ([bg] if tone["bg"] != bg else [])
                         if Color(c).distance(tone["bg"], space="oklab") > .14),
                        key=lambda c: brand.index(c))
        tone["pop"] = ranked[0] if ranked else tone["fg"]
        tone["pop2"] = ranked[1] if len(ranked) > 1 else tone["fg"]
    return out


def seeds(p: dict) -> dict:
    t = tones(p)
    return {"bg": t["base"]["bg"], "ink": t["base"]["fg"], "accent": t["accent"]["bg"], "second": t["second"]["bg"],
            "deep": t["deep"]["bg"], "tint": t["tint"]["bg"]}
