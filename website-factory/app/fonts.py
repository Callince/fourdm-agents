"""Open-licence type: a curated shelf, self-hosted files, and metric-matched fallbacks."""
from __future__ import annotations

import asyncio
import io
import json
import re
from pathlib import Path

import httpx
from fontTools.ttLib import TTFont

from . import config, netsafe

# name: (role, axis request, generic, what it feels like). All are on Google Fonts under the SIL Open Font Licence.
SHELF: dict[str, tuple[str, str, str, str]] = {
    "Bricolage Grotesque": ("display", "wght@300..800", "sans-serif", "characterful contemporary grotesque"),
    "Fraunces": ("display", "ital,wght@0,300..900;1,300..900", "serif", "warm soft old-style, food and craft"),
    "Instrument Serif": ("display", "ital@0;1", "serif", "condensed elegant editorial serif"),
    "Young Serif": ("display", "", "serif", "heavy friendly old-style"),
    "Gloock": ("display", "", "serif", "high-contrast dramatic editorial"),
    "DM Serif Display": ("display", "ital@0;1", "serif", "crisp high-contrast"),
    "Playfair Display": ("display", "ital,wght@0,400..900;1,400..900", "serif", "classic luxury"),
    "Bodoni Moda": ("display", "ital,wght@0,400..900;1,400..900", "serif", "fashion, sharp contrast"),
    "Cormorant Garamond": ("display", "ital,wght@0,300..700;1,300..700", "serif", "delicate refined heritage"),
    "Marcellus": ("display", "", "serif", "roman inscriptional calm"),
    "Newsreader": ("both", "ital,wght@0,200..800;1,200..800", "serif", "literary, trustworthy"),
    "Literata": ("both", "ital,wght@0,200..900;1,200..900", "serif", "bookish, readable"),
    "Syne": ("display", "wght@400..800", "sans-serif", "artful wide grotesque"),
    "Unbounded": ("display", "wght@300..900", "sans-serif", "rounded futuristic, youth"),
    "Familjen Grotesk": ("display", "wght@400..700", "sans-serif", "quirky Scandinavian"),
    "Archivo": ("display", "wght@100..900", "sans-serif", "industrial workhorse"),
    "Big Shoulders Display": ("display", "wght@300..900", "sans-serif", "tall industrial, sport, machines"),
    "Anton": ("display", "", "sans-serif", "poster impact"),
    "Epilogue": ("display", "wght@300..900", "sans-serif", "sturdy modern"),
    "Red Hat Display": ("display", "wght@300..900", "sans-serif", "geometric technology"),
    "Sora": ("display", "wght@300..800", "sans-serif", "precise geometric digital"),
    "Gabarito": ("display", "wght@400..900", "sans-serif", "friendly geometric, learning"),
    "Schibsted Grotesk": ("display", "wght@400..900", "sans-serif", "news clarity"),
    "Caprasimo": ("display", "", "serif", "retro soft fat face, playful food"),
    "Rozha One": ("display", "", "serif", "Indian fat face, festive"),
    "Yeseva One": ("display", "", "serif", "feminine decorative serif"),
    "Outfit": ("both", "wght@200..900", "sans-serif", "clean geometric brand sans"),
    "Manrope": ("both", "wght@200..800", "sans-serif", "modern neutral, technology and finance"),
    "Plus Jakarta Sans": ("both", "wght@200..800", "sans-serif", "contemporary friendly"),
    "Onest": ("both", "wght@200..900", "sans-serif", "humanist interface"),
    "Hanken Grotesk": ("text", "wght@300..800", "sans-serif", "quiet neutral"),
    "Figtree": ("text", "wght@300..900", "sans-serif", "simple friendly"),
    "Instrument Sans": ("text", "wght@400..700", "sans-serif", "refined neutral"),
    "DM Sans": ("text", "wght@300..800", "sans-serif", "low-contrast geometric"),
    "Albert Sans": ("text", "wght@300..800", "sans-serif", "modern Scandinavian"),
    "Work Sans": ("text", "wght@300..800", "sans-serif", "workmanlike"),
    "Karla": ("text", "wght@300..800", "sans-serif", "quirky grotesque"),
    "Source Serif 4": ("text", "ital,wght@0,300..800;1,300..800", "serif", "serious reading"),
    "Mukta": ("text", "wght@400;500;600;700", "sans-serif", "Indic-friendly humanist"),
    "JetBrains Mono": ("mono", "wght@300..700", "monospace", "technical"),
    "DM Mono": ("mono", "wght@400;500", "monospace", "soft technical"),
}
CHROME_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/126.0 Safari/537.36"
_locks: dict[str, asyncio.Lock] = {}


def slug(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")


def shelf_text() -> str:
    return "\n".join(f"{n} [{r}] {feel}" for n, (r, _, _, feel) in SHELF.items())


def known(name: str, role: str) -> str:
    """Map any model answer onto the shelf."""
    for font in SHELF:
        if font.lower() == str(name).strip().lower():
            return font
    return "Bricolage Grotesque" if role == "display" else "Hanken Grotesk"


async def fetch(name: str) -> dict:
    """Download a family's latin files once. Returns {family, files:[{file,weight,style,range}], metrics}."""
    folder = config.FONTS / slug(name)
    record = folder / "family.json"
    async with _locks.setdefault(name, asyncio.Lock()):
        if record.exists():
            data = json.loads(record.read_text())
            if all((folder / f["file"]).exists() for f in data.get("files", [])):
                return {**data, "dir": str(folder)} if "dir" in data else data
        folder.mkdir(parents=True, exist_ok=True)
        async with httpx.AsyncClient(timeout=25, headers={"User-Agent": CHROME_UA}) as http:
            css = ""
            for axis in dict.fromkeys((SHELF[name][1], "")):
                family = name.replace(" ", "+") + (f":{axis}" if axis else "")
                response = await http.get(f"https://fonts.googleapis.com/css2?family={family}&display=swap")
                if response.status_code == 200:
                    css = response.text
                    break
            if not css:
                raise netsafe.Blocked(f"font {name} not available")
            files = []
            for subset, body in re.findall(r"/\* ([\w-]+) \*/\s*@font-face\s*{(.*?)}", css, re.S):
                if subset not in ("latin", "latin-ext"):
                    continue
                url = re.search(r"url\((https://fonts\.gstatic\.com/[^)]+)\)", body)
                if not url:
                    continue
                weight = re.search(r"font-weight:\s*([\d ]+)", body).group(1).strip()
                style = re.search(r"font-style:\s*(\w+)", body).group(1)
                span = re.search(r"unicode-range:\s*([^;]+)", body).group(1).strip()
                file = f"{slug(name)}-{subset}-{style}-{weight.replace(' ', '_')}.woff2"
                (folder / file).write_bytes((await http.get(url.group(1))).content)
                files.append({"file": file, "weight": weight, "style": style, "range": span, "subset": subset})
        latin = next(f for f in files if f["subset"] == "latin")
        data = {"family": name, "generic": SHELF[name][2], "files": files,
                "metrics": _metrics((folder / latin["file"]).read_bytes(), SHELF[name][2])}
        record.write_text(json.dumps(data, indent=1))
        return data


def _metrics(woff2: bytes, generic: str) -> dict:
    """Fallback overrides that make the system font occupy the same space, so text does not jump."""
    font = TTFont(io.BytesIO(woff2))
    upm, hhea, cmap, widths = font["head"].unitsPerEm, font["hhea"], font.getBestCmap(), font["hmtx"]
    sample = "eeeeeeeeeeeetttttttttaaaaaaaaooooooooiiiiiiinnnnnnnssssssrrrrrrhhhhhhddddllllcccuuummmffppgwwyybvk        "
    total = sum(widths[cmap[ord(c)]][0] for c in sample if ord(c) in cmap)
    average = total / len(sample) / upm
    base = 0.4414 if generic != "serif" else 0.4000
    adjust = average / base
    return {"size": round(adjust * 100, 2), "ascent": round(hhea.ascent / upm / adjust * 100, 2),
            "descent": round(abs(hhea.descent) / upm / adjust * 100, 2), "gap": round(hhea.lineGap / upm / adjust * 100, 2),
            "local": "Arial" if generic != "serif" else "Times New Roman"}


async def fetch_any(name: str, weights: list[int], italic: bool) -> dict | None:
    """Any family in the open Google Fonts library, not only the factory's own shelf. None when it is not there."""
    folder = config.FONTS / f"any-{slug(name)}"
    record = folder / "family.json"
    need = sorted(set(weights))
    async with _locks.setdefault(f"any:{name}", asyncio.Lock()):
        if record.exists():
            data = json.loads(record.read_text())
            data["dir"] = str(folder)  # the files sit beside their record; a stored path from another run is never trusted
            whole = all((folder / f["file"]).exists() for f in data.get("files", []))
            if data.get("missing") or (whole and set(need) <= set(data.get("weights", [])) and (data.get("italic") or not italic)):
                return None if data.get("missing") else data
            need, italic = sorted(set(need) | set(data.get("weights", []))), italic or data.get("italic", False)
        folder.mkdir(parents=True, exist_ok=True)
        listed = ";".join(str(w) for w in need)
        pairs = ";".join([f"0,{w}" for w in need] + [f"1,{w}" for w in need])
        tries = (["ital,wght@0,300..900;1,300..900", "ital,wght@0,400..700;1,400..700", f"ital,wght@{pairs}"] if italic else []) + ["wght@300..900", "wght@400..700", f"wght@{listed}", ""]
        async with httpx.AsyncClient(timeout=25, headers={"User-Agent": CHROME_UA}) as http:
            css = ""
            for axis in tries:
                r = await http.get(f"https://fonts.googleapis.com/css2?family={name.replace(' ', '+')}{':' + axis if axis else ''}&display=swap")
                if r.status_code == 200 and "@font-face" in r.text:
                    css = r.text
                    break
            if not css:
                record.write_text(json.dumps({"missing": True, "family": name}))
                return None
            files = []
            for subset, body in re.findall(r"/\* ([\w-]+) \*/\s*@font-face\s*{(.*?)}", css, re.S):
                url = re.search(r"url\((https://fonts\.gstatic\.com/[^)]+)\)", body)
                if subset not in ("latin", "latin-ext") or not url:
                    continue
                weight, style = re.search(r"font-weight:\s*([\d ]+)", body).group(1).strip(), re.search(r"font-style:\s*(\w+)", body).group(1)
                file = f"{slug(name)}-{subset}-{style}-{weight.replace(' ', '_')}.woff2"
                (folder / file).write_bytes((await http.get(url.group(1))).content)
                files.append({"file": file, "weight": weight, "style": style, "range": re.search(r"unicode-range:\s*([^;]+)", body).group(1).strip(), "subset": subset})
        latin = next((f for f in files if f["subset"] == "latin"), None)
        if latin is None:
            return None
        generic = "serif" if re.search(r"serif|slab|times|garamond|playfair|lora|merriweather|baskerville", name, re.I) and "sans" not in name.lower() else "sans-serif"
        data = {"family": name, "generic": generic, "files": files, "weights": need, "italic": italic, "dir": str(folder), "metrics": _metrics((folder / latin["file"]).read_bytes(), generic)}
        record.write_text(json.dumps(data, indent=1))
        return data


def trimmed(family: dict, text: str, weights: list[int], folder: Path) -> dict:
    """An open typeface cut down to the characters and weights a site uses. Phones load a fraction of it."""
    from fontTools import subset
    from fontTools.varLib import instancer
    folder.mkdir(parents=True, exist_ok=True)
    chars = {ord(c) for c in text} | set(range(0x20, 0x7F)) | {0xA0, 0x2013, 0x2014, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2026, 0x20B9}
    rows, low, high = [], min(weights or [400]), max(weights or [700])
    for f in family["files"]:
        font = TTFont(Path(family["dir"]) / f["file"])
        keep = chars & set(font.getBestCmap())
        if f["subset"] != "latin" and not (keep - set(range(0x20, 0x7F)) - {0xA0}):
            continue
        cutter = subset.Subsetter(subset.Options(layout_features=["*"], flavor="woff2", notdef_outline=True, name_IDs=["*"], name_languages=["*"]))
        cutter.populate(unicodes=keep)
        cutter.subset(font)
        rng = f["weight"]
        if "fvar" in font:
            axes = {a.axisTag: a for a in font["fvar"].axes}
            limits = {t: None for t in axes if t != "wght"}
            if "wght" in axes:
                lo, hi = max(axes["wght"].minValue, low), min(axes["wght"].maxValue, high)
                limits["wght"] = (lo, hi) if hi > lo else lo
                rng = f"{int(lo)} {int(hi)}" if hi > lo else str(int(lo))
            font = instancer.instantiateVariableFont(font, limits)
        font.flavor = "woff2"
        file = f["file"].replace(".woff2", "-t.woff2")
        font.save(folder / file)
        rows.append({**f, "file": file, "weight": rng})
    return {**family, "files": rows, "dir": str(folder)} if rows else family


def supplied(name: str, files: list[dict], folder: Path) -> dict:
    """A licensed typeface the client uploaded. It stays inside their project and is never shared with another one."""
    folder.mkdir(parents=True, exist_ok=True)
    rows = []
    for n, f in enumerate(files):
        font = TTFont(f["path"])
        font.flavor = "woff2"
        os2 = font["OS/2"]
        weight = "100 900" if "fvar" in font and any(a.axisTag == "wght" for a in font["fvar"].axes) else str(f.get("weight") or os2.usWeightClass)
        style = "italic" if os2.fsSelection & 1 else "normal"
        target = f"{slug(name)}-own{n}-{style}-{weight.replace(' ', '_')}.woff2"
        font.save(folder / target)
        rows.append({"file": target, "weight": weight, "style": style, "range": "U+0000-FFFF", "subset": "latin"})
    return {"family": name, "generic": "sans-serif", "files": rows, "dir": str(folder), "metrics": _metrics((folder / rows[0]["file"]).read_bytes(), "sans-serif")}


def font_name(path) -> dict:
    """What a font file says it is, so it can be matched to the design."""
    font = TTFont(path, lazy=True)
    get = lambda i: (font["name"].getDebugName(i) or "")
    return {"family": get(16) or get(1), "full": get(4), "ps": get(6), "weight": font["OS/2"].usWeightClass, "embed": font["OS/2"].fsType, "variable": "fvar" in font}


def wordmark(name: str, text: str) -> int:
    """Type size, in percent of the line, at which `text` fills the footer. Measured from the font when it is on disk."""
    width = 0.56 * len(text)
    record = config.FONTS / slug(name) / "family.json"
    if record.exists():
        latin = next((f for f in json.loads(record.read_text())["files"] if f["subset"] == "latin" and f["style"] == "normal"), None)
        if latin:
            font = TTFont(record.parent / latin["file"])
            cmap, widths = font.getBestCmap(), font["hmtx"]
            width = sum(widths[cmap[ord(c)]][0] if ord(c) in cmap else font["head"].unitsPerEm * 0.6 for c in text) / font["head"].unitsPerEm
    return max(6, min(30, int(98 / max(width, 1))))


def face_css(family: dict, base: str) -> str:
    out = []
    for f in family["files"]:
        out.append(f"@font-face{{font-family:'{family['family']}';src:url('{base}{f['file']}') format('woff2');"
                   f"font-weight:{f['weight']};font-style:{f['style']};font-display:swap;unicode-range:{f['range']}}}")
    m = family["metrics"]
    out.append(f"@font-face{{font-family:'{family['family']} Fallback';src:local('{m['local']}');size-adjust:{m['size']}%;"
               f"ascent-override:{m['ascent']}%;descent-override:{m['descent']}%;line-gap-override:{m['gap']}%}}")
    return "\n".join(out)


def stack(family: dict) -> str:
    return f"'{family['family']}','{family['family']} Fallback',{family['generic']}"
