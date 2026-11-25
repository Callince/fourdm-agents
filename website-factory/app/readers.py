"""Deep readers for supplied files: JSON tokens, HTML sites, PDF and Adobe documents, swatches, fonts and archives."""
from __future__ import annotations

import io
import json
import re
import struct
import zipfile
from collections import Counter
from pathlib import Path

from bs4 import BeautifulSoup
from PIL import Image

from . import brandkit, media, research

MAX_FILES, MAX_BYTES = 400, 220_000_000
KNOWN = {".json", ".html", ".htm", ".css", ".svg", ".pdf", ".ai", ".psd", ".psb", ".xd", ".idml", ".ase", ".aco", ".pptx", ".docx", ".zip", ".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif", ".ttf", ".otf", ".woff", ".woff2", ".eps", ".fig", ".indd", ".sketch"}
HELP = {".fig": "A .fig is the whole design: start a project with it on the \"From a Figma design\" tab, where it is built exactly, with no Figma limit.", ".indd": "InDesign's own format cannot be read. Save it as IDML or PDF and add that.", ".eps": "Save the EPS as PDF, AI or SVG and add that."}
hexed = lambda r, g, b: "#%02x%02x%02x" % tuple(max(0, min(255, round(v))) for v in (r, g, b))


class Found:
    """What one file taught us, before it is stored."""

    def __init__(self):
        self.colors: Counter = Counter()
        self.fonts: Counter = Counter()
        self.sizes: Counter = Counter()
        self.radius: Counter = Counter()
        self.gaps: Counter = Counter()
        self.shadows: Counter = Counter()
        self.gradients: Counter = Counter()
        self.copy: list[tuple[str, str]] = []
        self.pictures: list[tuple[str, bytes, str]] = []  # name, data, kind
        self.links: list[tuple[str, str]] = []
        self.notes: list[str] = []
        self.pages: list[dict] = []

    def add(self, other: "Found") -> None:
        for k in ("colors", "fonts", "sizes", "radius", "gaps", "shadows", "gradients"):
            getattr(self, k).update(getattr(other, k))
        for k in ("copy", "pictures", "links", "notes", "pages"):
            getattr(self, k).extend(getattr(other, k))

    def picture(self, name: str, img: Image.Image, kind: str = "picture") -> None:
        if min(img.size) < 24 or len(self.pictures) >= 80:
            return
        out = io.BytesIO()
        img.convert("RGBA" if img.mode in ("RGBA", "LA", "P") else "RGB").save(out, "PNG")
        self.pictures.append((name, out.getvalue(), kind))


def read(path: Path, name: str) -> Found:
    suffix = Path(name).suffix.lower()
    if suffix in HELP:
        raise media.BadMedia(HELP[suffix])
    if suffix not in KNOWN:
        raise media.BadMedia(f"{suffix or 'This kind of'} file is not supported.")
    data = path.read_bytes()
    reader = {".json": _json, ".html": _html, ".htm": _html, ".css": lambda d, n: _css(d.decode("utf-8", "replace")), ".svg": _svg, ".pdf": _pdf, ".ai": _pdf, ".psd": _psd, ".psb": _psd, ".xd": _xd, ".idml": _idml, ".ase": _ase, ".aco": _aco, ".pptx": _office, ".docx": _office, ".zip": _zip, ".sketch": _sketch}.get(suffix)
    if reader is None:
        return _raster(data, name) if suffix in (".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif") else _font(path)
    return reader(data, name)


# ---- shared helpers --------------------------------------------------------------------------------
def _css(css: str) -> Found:
    f = Found()
    for m in re.findall(r"#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})\b", css):
        f.colors["#" + (m if len(m) == 6 else "".join(c * 2 for c in m)).lower()] += 1
    for r, g, b in re.findall(r"rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)", css):
        f.colors[hexed(int(r), int(g), int(b))] += 1
    for fam in re.findall(r"font-family\s*:\s*([^;}]+)", css):
        first = fam.split(",")[0].strip(" '\"")
        if first and not first.startswith(("var(", "inherit", "-apple", "system")) and first.lower() not in ("sans-serif", "serif", "monospace"):
            f.fonts[first] += 1
    f.sizes.update(re.findall(r"font-size\s*:\s*([\d.]+(?:px|rem|em|vw))", css))
    f.radius.update(re.findall(r"border-radius\s*:\s*([\d.]+(?:px|rem|%))", css))
    f.gaps.update(re.findall(r"(?:gap|padding(?:-\w+)?)\s*:\s*([\d.]+(?:px|rem))\b", css))
    f.shadows.update(s.strip() for s in re.findall(r"box-shadow\s*:\s*([^;}]+)", css) if s.strip() != "none")
    f.gradients.update(s.strip()[:300] for s in re.findall(r"((?:linear|radial|conic)-gradient\([^;}]+\))", css))
    return f


def _walk(value, path=()):
    if isinstance(value, dict):
        for k, v in value.items():
            yield from _walk(v, (*path, str(k)))
    elif isinstance(value, list):
        for n, v in enumerate(value[:5000]):
            yield from _walk(v, (*path, str(n)))
    else:
        yield path, value


def _json(data: bytes, name: str) -> Found:
    """Design tokens in any dialect, Figma documents, or Lottie: whatever carries colour, type, space and words."""
    try:
        blob = json.loads(data.decode("utf-8", "replace"))
    except ValueError as err:
        raise media.BadMedia("The JSON could not be read.") from err
    f = Found()
    if isinstance(blob, dict) and isinstance(blob.get("document"), dict) and blob["document"].get("children"):
        from .figma.decode import Decoder, content, tokens
        pages = []
        for page in blob["document"]["children"]:
            for frame in page.get("children", []):
                if frame.get("type") == "FRAME" and (frame.get("absoluteBoundingBox") or {}).get("width", 0) >= 320:
                    pages.append(Decoder(frame).page())
        tk = tokens(pages[:20])
        f.colors.update({c["value"]: c["uses"] for c in tk["colors"]})
        f.fonts.update({t["family"]: t["uses"] for t in tk["type"]})
        f.sizes.update({f"{t['size']}px": t["uses"] for t in tk["type"]})
        f.radius.update({f"{r['value']}px": r["uses"] for r in tk["radius"]})
        for p in pages[:20]:
            f.copy += [("text", w) for w in content(p) if len(w) > 2]
            f.pages.append({"name": p["name"], "w": p["w"], "h": p["h"]})
        f.notes.append("A Figma document export. Its look and words are used; paste the share link to build it exactly.")
        return f
    for path, v in _walk(blob):
        key = " ".join(path).lower()
        if isinstance(v, str):
            for m in re.findall(r"#([0-9a-fA-F]{6})(?:[0-9a-fA-F]{2})?\b", v):
                f.colors["#" + m.lower()] += 1
            if re.search(r"font.?family|typeface|fontfamilies", key) and 2 < len(v) < 60 and not v.startswith(("{", "$")):
                f.fonts[v.split(",")[0].strip(" '\"")] += 1
            elif re.search(r"gradient", v):
                f.gradients[v[:300]] += 1
            elif len(v.split()) >= 3 and not v.startswith(("{", "http", "#", "rgba", "var(")) and re.search(r"[a-z]{3}", v):
                f.copy.append(("text", v[:400]))
        if isinstance(v, (int, float, str)) and re.search(r"font.?size", key):
            f.sizes[str(v)] += 1
        if isinstance(v, (int, float, str)) and re.search(r"radius", key):
            f.radius[str(v)] += 1
        if isinstance(v, (int, float, str)) and re.search(r"spacing|space|gap", key):
            f.gaps[str(v)] += 1
    return f


def _html(data: bytes, name: str, files: dict[str, bytes] | None = None) -> Found:
    soup = BeautifulSoup(data.decode("utf-8", "replace"), "lxml")
    css = " ".join(t.get_text() for t in soup.find_all("style")) + " ".join(e.get("style", "") for e in soup.find_all(style=True)[:2000])
    for link in soup.select("link[rel~=stylesheet][href]"):
        inside = (files or {}).get(link["href"].split("?")[0].lstrip("./"))
        css += inside.decode("utf-8", "replace") if inside else ""
    f = _css(css)
    for tag in soup(["script", "noscript", "template"]):
        tag.decompose()
    for level in ("h1", "h2", "h3"):
        f.copy += [(level, e.get_text(" ", strip=True)[:200]) for e in soup.find_all(level) if e.get_text(strip=True)]
    f.copy += [("text", e.get_text(" ", strip=True)[:500]) for e in soup.find_all(["p", "li", "blockquote"]) if len(e.get_text(strip=True)) > 30][:120]
    f.copy += [("button", e.get_text(" ", strip=True)[:60]) for e in soup.select("button, a[class*=btn], a[class*=button]") if e.get_text(strip=True)][:30]
    f.links += [(a.get_text(" ", strip=True)[:80], a["href"][:200]) for a in soup.select("nav a[href], header a[href], footer a[href]")][:60]
    for svg in soup.find_all("svg")[:30]:
        f.add(_svg(str(svg).encode(), "inline drawing"))
    for img in soup.find_all("img", src=True)[:80]:
        src, raw = img["src"], None
        if src.startswith("data:image") and ";base64," in src:
            import base64
            try:
                raw = base64.b64decode(src.split(",", 1)[1], validate=False)
            except ValueError:
                raw = None
        elif files:
            raw = files.get(src.split("?")[0].lstrip("./"))
        if raw:
            try:
                f.picture(img.get("alt") or Path(src[:80]).name or "picture", media.safe_open(raw), "logo" if "logo" in (src[:200] + str(img.get("class")) + str(img.get("alt"))).lower() else "picture")
            except media.BadMedia:
                continue
    style = research.read_css(css)
    f.pages.append({"name": soup.title.get_text(strip=True)[:100] if soup.title else name, "sections": len(soup.find_all(["section", "article"])), "families": style["families"]})
    return f


def _svg(data: bytes, name: str) -> Found:
    f = _css(data.decode("utf-8", "replace"))
    try:
        clean = media.lint_svg_upload(data)
        if len(clean) < 400_000:
            f.pictures.append((name, clean.encode(), "logo" if "logo" in name.lower() else "icon"))
    except media.BadMedia:
        pass
    return f


def _raster(data: bytes, name: str) -> Found:
    f, img = Found(), media.safe_open(data)
    kind = "logo" if "logo" in name.lower() or (img.mode == "RGBA" and img.getextrema()[3][0] == 0 and img.width < 1200 and "logo" in name.lower()) else "picture"
    f.picture(name, img, kind)
    f.colors.update(_dominant(img))
    return f


def _dominant(img: Image.Image, n: int = 6) -> dict:
    small = img.convert("RGB").resize((96, 96)).quantize(n, method=Image.Quantize.MEDIANCUT)
    pal = small.getpalette()
    return {hexed(*pal[i * 3:i * 3 + 3]): max(1, c // 900) for c, i in small.getcolors()}


def _font(path: Path) -> Found:
    from . import fonts
    f = Found()
    info = fonts.font_name(path)
    f.fonts[info["family"]] += 5
    f.notes.append(f"Typeface file {info['full'] or info['family']}" + (". The file says it may not be embedded on the web: check its licence." if info["embed"] & 0x0002 else ""))
    return f


# ---- Adobe ------------------------------------------------------------------------------------------
def _pdf(data: bytes, name: str) -> Found:
    """PDF, and Illustrator files saved PDF-compatible, which is Illustrator's default."""
    if not data.startswith(b"%PDF"):
        raise media.BadMedia("This Illustrator file was saved without PDF compatibility. Save it again with that option on, or export a PDF or SVG.")
    import pypdfium2 as pdfium
    f = Found()
    doc = pdfium.PdfDocument(data)
    for n in range(min(len(doc), 30)):
        page = doc[n]
        w, h = page.get_size()
        img = page.render(scale=min(2.0, 1800 / max(w, h, 1))).to_pil()
        f.picture(f"{name} page {n + 1}", img, "page")
        f.colors.update(_dominant(img, 8))
        text = page.get_textpage().get_text_range()
        f.copy += [("text", t.strip()[:400]) for t in re.split(r"\r?\n\s*\r?\n|\r\n", text) if len(t.strip()) > 2][:120]
        f.pages.append({"name": f"Page {n + 1}", "w": round(w), "h": round(h)})
        for obj in list(page.get_objects(max_depth=3))[:400]:
            if obj.type == pdfium.raw.FPDF_PAGEOBJ_IMAGE and len(f.pictures) < 60:
                try:
                    f.picture(f"{name} picture", obj.get_bitmap().to_pil())
                except Exception:  # a damaged picture inside a document is skipped, the document is still read
                    continue
    try:
        from pdfminer.high_level import extract_pages
        from pdfminer.layout import LTChar, LTTextContainer
        for layout in list(extract_pages(io.BytesIO(data), maxpages=12)):
            for box in layout:
                if isinstance(box, LTTextContainer):
                    for line in box:
                        for ch in line if hasattr(line, "__iter__") else []:
                            if isinstance(ch, LTChar):
                                f.fonts[re.sub(r"^[A-Z]{6}\+", "", ch.fontname).split("-")[0].split(",")[0]] += 1
                                f.sizes[f"{round(ch.size)}px"] += 1
                                c = ch.graphicstate.ncolor
                                if isinstance(c, (tuple, list)) and len(c) == 3:
                                    f.colors[hexed(*(v * 255 for v in c))] += 1
                                elif isinstance(c, (tuple, list)) and len(c) == 4:
                                    f.colors[hexed(*(255 * (1 - v) * (1 - c[3]) for v in c[:3]))] += 1
                            break
    except Exception as err:  # text details are a bonus; the pages, pictures and words are already read
        f.notes.append(f"Text styles could not be read in full ({type(err).__name__}).")
    return f


def _psd(data: bytes, name: str) -> Found:
    from psd_tools import PSDImage
    try:
        psd = PSDImage.open(io.BytesIO(data))
    except Exception as err:
        raise media.BadMedia("The Photoshop file could not be opened.") from err
    f = Found()
    flat = psd.composite() if max(psd.size) < 9000 else None
    if flat is not None:
        f.picture(f"{name} (whole)", flat, "page")
        f.colors.update(_dominant(flat, 10))
    f.pages.append({"name": name, "w": psd.width, "h": psd.height})
    for layer in list(psd.descendants())[:400]:
        if not layer.is_visible() or layer.width * layer.height == 0:
            continue
        if layer.kind == "type":
            f.copy.append(("text", str(layer.text).replace("\r", "\n")[:400]))
            try:
                run = layer.engine_dict["StyleRun"]["RunArray"][0]["StyleSheet"]["StyleSheetData"]
                f.sizes[f"{round(float(run.get('FontSize', 0)))}px"] += 1
                f.fonts[str(layer.resource_dict["FontSet"][int(run.get("Font", 0))]["Name"]).strip("'\"").split("-")[0]] += 1
                c = run.get("FillColor", {}).get("Values")
                if c and len(c) == 4:
                    f.colors[hexed(*(float(v) * 255 for v in c[1:]))] += 2
            except (KeyError, IndexError, TypeError, ValueError, AttributeError):
                continue
        elif layer.kind in ("pixel", "smartobject") and 60 <= max(layer.size) <= 4000 and len(f.pictures) < 50:
            img = layer.topil()
            if img:
                f.picture(layer.name, img, "logo" if "logo" in layer.name.lower() else "picture")
        elif layer.kind in ("shape", "solidcolorfill"):
            img = layer.topil() if max(layer.size) < 3000 else None
            if img:
                f.colors.update({k: 1 for k in list(_dominant(img, 2))[:1]})
    return f


def _unzip(data: bytes) -> dict[str, bytes]:
    """Archive contents in memory, with limits. Nothing is written to disk, so no path can escape."""
    out, total = {}, 0
    try:
        z = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile as err:
        raise media.BadMedia("The archive could not be opened.") from err
    for info in z.infolist()[:MAX_FILES]:
        if info.is_dir() or ".." in info.filename or info.filename.startswith(("/", "__MACOSX")):
            continue
        total += info.file_size
        if total > MAX_BYTES or (info.compress_size and info.file_size / info.compress_size > 300 and info.file_size > 5_000_000):
            raise media.BadMedia("The archive is too large once opened.")
        out[info.filename] = z.read(info)
    return out


def _zip(data: bytes, name: str) -> Found:
    f, files = Found(), _unzip(data)
    flat = {**{Path(k).name: v for k, v in files.items()}, **files}
    for k, v in files.items():
        suffix = Path(k).suffix.lower()
        try:
            if suffix in (".html", ".htm"):
                f.add(_html(v, Path(k).name, flat))
            elif suffix == ".css":
                f.add(_css(v.decode("utf-8", "replace")))
            elif suffix in (".json", ".svg", ".psd", ".pdf", ".ai", ".xd", ".idml", ".ase", ".aco"):
                f.add({".json": _json, ".svg": _svg, ".psd": _psd, ".pdf": _pdf, ".ai": _pdf, ".xd": _xd, ".idml": _idml, ".ase": _ase, ".aco": _aco}[suffix](v, Path(k).name))
            elif suffix in (".png", ".jpg", ".jpeg", ".webp", ".avif"):
                f.add(_raster(v, Path(k).name))
        except (media.BadMedia, ValueError, KeyError) as err:
            f.notes.append(f"{Path(k).name}: {str(err)[:80]}")
    return f


def _xd(data: bytes, name: str) -> Found:
    """Adobe XD: an archive of artboards as JSON, with their pictures."""
    f, files = Found(), _unzip(data)
    if not any("graphicContent.agc" in k for k in files):
        raise media.BadMedia("This does not look like an Adobe XD file.")

    def color(c):
        v = (c or {}).get("value")
        return hexed(v["r"], v["g"], v["b"]) if isinstance(v, dict) and {"r", "g", "b"} <= set(v) else None

    def walk(n):
        style = n.get("style") or {}
        for key in ("fill", "stroke"):
            c = color((style.get(key) or {}).get("color"))
            if c:
                f.colors[c] += 1
        font = style.get("font") or {}
        if font.get("family"):
            f.fonts[font["family"]] += 1
        if font.get("size"):
            f.sizes[f"{round(font['size'])}px"] += 1
        if n.get("type") == "text":
            f.copy.append(("text", (n.get("text") or {}).get("rawText", "")[:400]))
        shape = n.get("shape") or {}
        r = shape.get("r")
        if isinstance(r, list) and r and max(r) > 0:
            f.radius[f"{round(max(r))}px"] += 1
        for k in (n.get("group") or {}).get("children") or n.get("children") or (n.get("artboard") or {}).get("children") or []:
            walk(k)
    for k, v in files.items():
        if k.endswith("graphicContent.agc"):
            try:
                walk(json.loads(v))
                f.pages.append({"name": k.split("/")[1][:40]})
            except (ValueError, AttributeError, IndexError):
                continue
        elif k.startswith(("resources/", "preview", "thumbnail")):
            try:
                f.picture(Path(k).name, media.safe_open(v), "page" if "preview" in k or "thumb" in k else "picture")
            except media.BadMedia:
                continue
    return f


def _idml(data: bytes, name: str) -> Found:
    f, files = Found(), _unzip(data)
    for k, v in files.items():
        text = v.decode("utf-8", "replace")
        if k.startswith("Stories/"):
            f.copy += [("text", t[:400]) for t in re.findall(r"<Content>([^<]{3,})</Content>", text)]
            f.fonts.update(re.findall(r"<AppliedFont[^>]*>([^<]+)</AppliedFont>", text))
            f.sizes.update(f"{s}px" for s in re.findall(r'PointSize="([\d.]+)"', text))
        elif k.endswith("Graphic.xml"):
            for space, value in re.findall(r'<Color [^>]*Space="(\w+)"[^>]*ColorValue="([^"]+)"', text):
                v_ = [float(x) for x in value.split()]
                if space == "CMYK" and len(v_) == 4:
                    f.colors[hexed(*(255 * (1 - c / 100) * (1 - v_[3] / 100) for c in v_[:3]))] += 2
                elif space == "RGB" and len(v_) == 3:
                    f.colors[hexed(*v_)] += 2
    return f


def _office(data: bytes, name: str) -> Found:
    """PowerPoint and Word: theme colours and fonts, every word, every picture."""
    f, files = Found(), _unzip(data)
    for k, v in files.items():
        text = v.decode("utf-8", "replace") if k.endswith(".xml") else ""
        if re.search(r"theme/theme\d*\.xml$", k):
            for c in re.findall(r'<a:(?:srgbClr|sysClr)[^>]*?(?:val|lastClr)="([0-9A-Fa-f]{6})"', text):
                f.colors["#" + c.lower()] += 3
            f.fonts.update(x for x in re.findall(r'<a:latin typeface="([^"+]+)"', text) if x)
        elif re.search(r"(slides/slide\d+|word/document|word/styles|notesSlides/)[^/]*\.xml$", k):
            for c in re.findall(r'(?:srgbClr val|w:color w:val|w:fill)="([0-9A-Fa-f]{6})"', text):
                f.colors["#" + c.lower()] += 1
            f.fonts.update(re.findall(r'(?:a:latin typeface|w:ascii)="([^"+]+)"', text))
            for para in re.findall(r"<(?:a|w):p[ >].*?</(?:a|w):p>", text, re.S):
                line = " ".join("".join(re.findall(r"<(?:a|w):t[^>]*>([^<]*)</(?:a|w):t>", para)).split())
                if len(line) > 2:
                    f.copy.append(("text", line[:500]))
            if "slides/slide" in k:
                f.pages.append({"name": Path(k).stem})
        elif "/media/" in k:
            try:
                if k.lower().endswith(".svg"):
                    f.add(_svg(v, Path(k).name))
                else:
                    f.picture(Path(k).name, media.safe_open(v), "picture")
            except media.BadMedia:
                continue
    return f


def _sketch(data: bytes, name: str) -> Found:
    f, files = Found(), _unzip(data)
    for k, v in files.items():
        if k.endswith(".json") and (k.startswith("pages/") or k == "document.json"):
            for m in re.finditer(r'"blue":([\d.]+),"green":([\d.]+),"red":([\d.]+)', re.sub(r"\s", "", v.decode("utf-8", "replace"))):
                f.colors[hexed(float(m[3]) * 255, float(m[2]) * 255, float(m[1]) * 255)] += 1
            f.fonts.update(x.split("-")[0] for x in re.findall(r'"name"\s*:\s*"([A-Z][A-Za-z]+-[A-Z][A-Za-z]+)"', v.decode("utf-8", "replace")))
            f.copy += [("text", t[:400]) for t in re.findall(r'"string"\s*:\s*"([^"]{3,400})"', v.decode("utf-8", "replace"))]
        elif k.startswith("images/") or k.startswith("previews/"):
            try:
                f.picture(Path(k).name, media.safe_open(v), "page" if "preview" in k else "picture")
            except media.BadMedia:
                continue
    return f


def _ase(data: bytes, name: str) -> Found:
    f = Found()
    if data[:4] != b"ASEF":
        raise media.BadMedia("This does not look like an Adobe swatch file.")
    for m in re.finditer(rb"(RGB |CMYK|Gray)", data):
        space, at = m.group(), m.end()
        try:
            if space == b"RGB ":
                f.colors[hexed(*(v * 255 for v in struct.unpack(">3f", data[at:at + 12])))] += 3
            elif space == b"CMYK":
                c, m_, y, k = struct.unpack(">4f", data[at:at + 16])
                f.colors[hexed(*(255 * (1 - v) * (1 - k) for v in (c, m_, y)))] += 3
            else:
                g = struct.unpack(">f", data[at:at + 4])[0]
                f.colors[hexed(g * 255, g * 255, g * 255)] += 3
        except struct.error:
            break
    return f


def _aco(data: bytes, name: str) -> Found:
    f = Found()
    try:
        _, count = struct.unpack(">HH", data[:4])
        for n in range(min(count, 400)):
            space, a, b, c, _d = struct.unpack(">5H", data[4 + n * 10:14 + n * 10])
            if space == 0:
                f.colors[hexed(a / 257, b / 257, c / 257)] += 3
    except struct.error as err:
        raise media.BadMedia("This does not look like an Adobe swatch file.") from err
    return f


# ---- into the library ---------------------------------------------------------------------------------
def store(job: str, name: str, kind: str, f: Found) -> dict:
    """Write what was found to the Source Library. Returns the counts for the screen."""
    sid = brandkit.source(job, kind, name, name)
    folder = brandkit.store.job_dir(job) / "library"
    folder.mkdir(exist_ok=True)
    grey = lambda c: max(int(c[i:i + 2], 16) for i in (1, 3, 5)) - min(int(c[i:i + 2], 16) for i in (1, 3, 5)) < 10
    ranked = sorted(f.colors.items(), key=lambda kv: -(kv[1] * (0.6 if grey(kv[0]) else 1)))
    brandkit.save_tokens(sid, job, {"colors": [{"value": c, "uses": n} for c, n in ranked[:24]], "families": [k for k, _ in f.fonts.most_common(8)], "radius": [{"value": k, "uses": n} for k, n in f.radius.most_common(8)],
                                    "spacing": [{"value": k, "uses": n} for k, n in f.gaps.most_common(10)], "gradients": [{"value": k, "uses": n} for k, n in f.gradients.most_common(8)], "shadows": [{"value": k, "uses": n} for k, n in f.shadows.most_common(8)]})
    for size, n in f.sizes.most_common(12):
        brandkit.put(sid, job, "type", str(size), {"size": size}, uses=n)
    for n, (title, data, what) in enumerate(f.pictures):
        file = f"{sid}-{n}.{'svg' if data[:200].lstrip().startswith(b'<svg') else 'png'}"
        (folder / file).write_bytes(data)
        brandkit.put(sid, job, {"page": "page"}.get(what, what), title, {"name": title}, file)
    seen = set()
    for kind_, line in f.copy:
        if line and line not in seen and len(seen) < 400:
            seen.add(line)
            brandkit.put(sid, job, "placeholder" if "lorem ipsum" in line.lower() else "copy", line, {"role": kind_, "text": line})
    for text, href in f.links:
        brandkit.put(sid, job, "link", text or href, {"text": text, "href": href})
    for line in seen:
        for mail in re.findall(r"[\w.+-]+@[\w-]+\.[\w.]+", line):
            brandkit.put(sid, job, "contact", mail, {"email": mail})
        for tel in re.findall(r"\+?\d[\d\s()-]{8,16}\d", line):
            brandkit.put(sid, job, "contact", tel.strip(), {"phone": tel.strip()})
    out = {"name": name, "kind": kind, "colors": [c for c, _ in ranked[:8]], "fonts": [k for k, _ in f.fonts.most_common(4)], "pictures": len(f.pictures), "lines": len(seen), "pages": f.pages[:20], "notes": f.notes[:6]}
    brandkit.summary(sid, out)
    return out
