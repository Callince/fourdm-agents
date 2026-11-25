"""Design tokens: turns a chosen direction into CSS custom properties. No value in site.css is off-token."""
from __future__ import annotations

from . import color

PERSONALITY = {
    "edge": ("sharp", "soft", "round", "arch"),
    "texture": ("none", "grain", "grid", "mesh"),
    "button": ("solid", "pill", "block", "underline"),
    "media": ("plain", "framed", "offset", "arch"),
    "rhythm": ("airy", "balanced", "dense"),
    "case": ("sentence", "upper"),
    "motion": ("calm", "lively"),
    "header": ("bar", "float", "split"),
    "divider": ("none", "line", "curve", "slant"),
}
DEFAULT = {"edge": "soft", "texture": "none", "button": "solid", "media": "plain", "rhythm": "balanced",
           "case": "sentence", "motion": "calm", "header": "bar", "divider": "none"}
RADIUS = {"sharp": ("0px", "0px"), "soft": ("6px", "10px"), "round": ("14px", "26px"), "arch": ("10px", "14px")}
SPACE = {"airy": ("5.5rem", "11rem"), "balanced": ("4.5rem", "8.5rem"), "dense": ("3.25rem", "6rem")}
RATIOS = {"quiet": 1.2, "measured": 1.25, "confident": 1.333, "dramatic": 1.45}


def normalise(direction: dict) -> dict:
    """Coerce a model's direction onto the token vocabulary."""
    look = {k: (direction.get("look", {}).get(k) if direction.get("look", {}).get(k) in options else DEFAULT[k])
            for k, options in PERSONALITY.items()}
    direction["look"] = look
    direction["palette"] = color.seeds({**{"bg": "#ffffff", "ink": "#161616", "accent": "#1d4ed8", "second": "#f2b705"},
                                        **{k: v for k, v in direction.get("palette", {}).items() if v}})
    if direction.get("scale") not in RATIOS:
        direction["scale"] = "confident"
    try:
        direction["weight"] = int(min(900, max(300, int(direction.get("weight", 600)))))
    except (TypeError, ValueError):
        direction["weight"] = 600
    return direction


def fluid(low: float, high: float) -> str:
    """clamp() between 360 and 1440 px viewports."""
    slope = (high - low) / (90 - 22.5)
    base = low - slope * 22.5
    return f"clamp({low:.3f}rem,{base:.3f}rem + {slope * 100:.3f}vw,{high:.3f}rem)"


def css(direction: dict, fonts: dict) -> str:
    """:root and tone blocks. `fonts` = {'display': stack, 'text': stack}."""
    ratio = RATIOS[direction["scale"]]
    low = 1 + (ratio - 1) * 0.62
    steps = {n: fluid(1.0 * low ** n, 1.0625 * ratio ** n) for n in range(1, 6)}
    r, rm = RADIUS[direction["look"]["edge"]]
    small, large = SPACE[direction["look"]["rhythm"]]
    tight = direction.get("tracking")
    tracking = f"{float(tight):.3f}em" if isinstance(tight, (int, float)) and -0.08 <= tight <= 0.06 else "-0.02em"
    root = {
        "--f-display": fonts["display"], "--f-text": fonts["text"], "--w-display": str(direction["weight"]),
        "--track": tracking, "--lead": "0.98" if direction["scale"] == "dramatic" else "1.04",
        "--t-00": fluid(2.9, min(8.4, 1.0625 * ratio ** 6.4)), "--t-0": fluid(2.35, min(7.4, 1.0625 * ratio ** 5.7)),
        "--t-1": fluid(2.0, min(4.9, 1.0625 * ratio ** 4.6)), "--t-2": fluid(1.65, min(3.4, 1.0625 * ratio ** 3.5)),
        "--t-3": steps[2] if ratio < 1.4 else steps[1], "--t-4": steps[1] if ratio < 1.3 else fluid(1.1, 1.25),
        "--t-b": fluid(1.0, 1.0625), "--t-l": fluid(1.1, 1.35), "--t-s": "0.875rem",
        "--r": r, "--rm": rm, "--gap": "clamp(1rem,2.2vw,2rem)", "--gutter": "clamp(1.25rem,4.5vw,4.5rem)",
        "--space": f"clamp({small},9vw,{large})", "--max": "84rem",
        "--ease": "cubic-bezier(.2,.75,.2,1)", "--dur": ".6s" if direction["look"]["motion"] == "calm" else ".85s",
    }
    out = [":root{" + ";".join(f"{k}:{v}" for k, v in root.items()) + "}"]
    for name, t in color.tones(direction["palette"]).items():
        vals = ";".join(f"--{k}:{v}" for k, v in t.items())
        out.append(("html,[data-tone=base]" if name == "base" else f"[data-tone={name}]") + "{" + vals + "}")
    return "@layer tokens{" + "\n".join(out) + "}"


def attrs(direction: dict) -> str:
    return " ".join(f'data-{k}="{v}"' for k, v in direction["look"].items())


def w3c(direction: dict) -> dict:
    """Design Tokens Community Group format, for Figma and other tools."""
    out = {"color": {}, "font": {}, "radius": {}}
    for tone, values in color.tones(direction["palette"]).items():
        out["color"][tone] = {k: {"$type": "color", "$value": v} for k, v in values.items()}
    out["font"] = {"display": {"$type": "fontFamily", "$value": direction["fonts"]["display"]},
                   "text": {"$type": "fontFamily", "$value": direction["fonts"]["text"]}}
    r, rm = RADIUS[direction["look"]["edge"]]
    out["radius"] = {"control": {"$type": "dimension", "$value": r}, "media": {"$type": "dimension", "$value": rm}}
    return out
