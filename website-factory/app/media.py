"""Media pipeline: responsive AVIF + WebP, sized, focal-cropped, with a licence record for every file."""
from __future__ import annotations

import hashlib
import io
import json
import shutil
import subprocess
from pathlib import Path

from PIL import Image, ImageOps

from . import vector

Image.MAX_IMAGE_PIXELS = 60_000_000
WIDTHS = (480, 800, 1200, 1760)
SHAPES = {"landscape": (1760, 1174), "portrait": (1200, 1500), "square": (1200, 1200)}
RASTER = {"JPEG", "PNG", "WEBP", "AVIF", "GIF", "MPO", "TIFF"}


class BadMedia(ValueError):
    pass


def safe_open(data: bytes) -> Image.Image:
    """Decode by content, never by extension; refuse anything that is not a plain raster image."""
    try:
        img = Image.open(io.BytesIO(data))
        if img.format not in RASTER:
            raise BadMedia(f"{img.format} is not accepted")
        img.load()
    except (OSError, Image.DecompressionBombError) as err:
        raise BadMedia("not a readable image") from err
    img = ImageOps.exif_transpose(img)  # also drops camera and location data on re-encode
    return img.convert("RGBA" if img.mode in ("RGBA", "LA", "P") else "RGB")


def variants(img: Image.Image, shape: str, folder: Path, stem: str, synthetic: bool = False) -> dict:
    """Write the responsive set. Returns the manifest entry used by every adapter."""
    folder.mkdir(parents=True, exist_ok=True)
    tw, th = SHAPES[shape]
    img = img.convert("RGB")
    scale = min(1.0, img.width / tw, img.height / th) if img.width < tw or img.height < th else 1.0
    size = (max(320, int(tw * scale)), max(320, int(th * scale)))
    img = ImageOps.fit(img, size, Image.LANCZOS, centering=(0.5, 0.45))
    xmp = SYNTHETIC_XMP if synthetic else b""
    sizes, digest = [], hashlib.sha1(img.tobytes()[::997]).hexdigest()[:8]
    for width in [w for w in WIDTHS if w < size[0]] + [size[0]]:
        frame = img.resize((width, round(width * size[1] / size[0])), Image.LANCZOS) if width != size[0] else img
        name = f"{stem}-{digest}-{width}"
        frame.save(folder / f"{name}.webp", "WEBP", quality=78, method=5, xmp=xmp)
        frame.save(folder / f"{name}.avif", "AVIF", quality=58, speed=7)
        sizes.append({"w": width, "file": name})
    tiny = img.resize((1, 1), Image.BOX).getpixel((0, 0))
    return {"w": size[0], "h": size[1], "sizes": sizes, "dominant": "#%02x%02x%02x" % tiny[:3]}


def _cache_dir() -> Path:
    from . import config
    return config.DATA / "cache" / "media"


def _reuse(key: str, folder: Path) -> dict | None:
    """A picture made before (same pixels, same sizes) is linked in, not encoded again. Rebuilds and retries take seconds."""
    home = _cache_dir() / key
    record = home / "manifest.json"
    if not record.exists():
        return None
    try:
        manifest = json.loads(record.read_text())
        for size in manifest["sizes"]:
            for ext in ("webp", "avif"):
                src, dst = home / f"{size['file']}.{ext}", folder / f"{size['file']}.{ext}"
                if not dst.exists():
                    try:
                        dst.hardlink_to(src)
                    except OSError:
                        shutil.copyfile(src, dst)
        return manifest
    except (OSError, ValueError, KeyError):
        return None


def _keep(key: str, folder: Path, manifest: dict) -> None:
    home = _cache_dir() / key
    try:
        home.mkdir(parents=True, exist_ok=True)
        for size in manifest["sizes"]:
            for ext in ("webp", "avif"):
                src, dst = folder / f"{size['file']}.{ext}", home / f"{size['file']}.{ext}"
                if src.exists() and not dst.exists():
                    try:
                        dst.hardlink_to(src)
                    except OSError:
                        shutil.copyfile(src, dst)
        (home / "manifest.json").write_text(json.dumps(manifest))
    except OSError:
        pass  # the cache only saves time; a full disk never stops the build


def exact(img: Image.Image, folder: Path, stem: str, widths=(480, 960, 1440, 1920, 2560)) -> dict:
    """Responsive set that keeps the picture's own shape and transparency. Used for supplied designs, where nothing may be cropped."""
    folder.mkdir(parents=True, exist_ok=True)
    key = hashlib.sha1(img.tobytes() + f"{img.mode}{img.size}{stem}{widths}".encode()).hexdigest()[:24]
    found = _reuse(key, folder)
    if found:
        return found
    made = _exact(img, folder, stem, widths)
    _keep(key, folder, made)
    return made


def _exact(img: Image.Image, folder: Path, stem: str, widths) -> dict:
    solid = img.mode != "RGBA" or img.getextrema()[3][0] == 255
    img = img.convert("RGB" if solid else "RGBA")
    if img.width > 2560:
        img = img.resize((2560, round(img.height * 2560 / img.width)), Image.LANCZOS)
    sizes, digest = [], hashlib.sha1(img.tobytes()[::997]).hexdigest()[:8]
    for width in [w for w in widths if w < img.width * 0.8] + [img.width]:
        frame = img.resize((width, max(1, round(width * img.height / img.width))), Image.LANCZOS) if width != img.width else img
        name = f"{stem}-{digest}-{width}"
        frame.save(folder / f"{name}.webp", "WEBP", quality=84, method=4, alpha_quality=90)
        frame.save(folder / f"{name}.avif", "AVIF", quality=66, speed=7)
        sizes.append({"w": width, "file": name})
    tiny = img.convert("RGB").resize((1, 1), Image.BOX).getpixel((0, 0))
    return {"w": img.width, "h": img.height, "sizes": sizes, "dominant": "#%02x%02x%02x" % tiny[:3]}


def recompress(folder: Path, manifest: dict) -> None:
    """Rewrite the AVIF set from the WebP masters at the manifest's quality."""
    for size in manifest["sizes"]:
        with Image.open(folder / f"{size['file']}.webp") as img:
            spare = folder / f".{size['file']}.avif.part"  # written aside and swapped in, so a page being checked never reads half a file
            img.convert("RGB").save(spare, "AVIF", quality=manifest["avif"], speed=6)
            spare.replace(folder / f"{size['file']}.avif")


# IPTC marker so AI-made pictures stay identifiable downstream.
SYNTHETIC_XMP = (b'<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF '
                 b'xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" '
                 b'xmlns:Iptc4xmpExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/" Iptc4xmpExt:DigitalSourceType='
                 b'"http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia"/></rdf:RDF></x:xmpmeta>'
                 b'<?xpacket end="w"?>')




def video(source: Path, folder: Path, stem: str) -> dict | None:
    """VP9 WebM plus H.264 MP4 and a poster, when ffmpeg is installed on this machine."""
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        return None
    base = [ffmpeg, "-y", "-loglevel", "error", "-i", str(source), "-vf", "scale='min(1600,iw)':-2"]
    for args in (["-an", "-c:v", "libvpx-vp9", "-crf", "36", "-b:v", "0", str(folder / f"{stem}.webm")],
                 ["-an", "-c:v", "libx264", "-crf", "26", "-movflags", "+faststart", str(folder / f"{stem}.mp4")]):
        subprocess.run(base + args, check=True, timeout=600)
    subprocess.run([ffmpeg, "-y", "-loglevel", "error", "-i", str(source), "-frames:v", "1", str(folder / f"{stem}.png")],
                   check=True, timeout=60)
    return {"webm": f"{stem}.webm", "mp4": f"{stem}.mp4", "poster": f"{stem}.png"}


def lint_svg_upload(data: bytes) -> str:
    """Uploaded SVG is sanitised to shapes only before it can be used as a logo."""
    from lxml import etree
    parser = etree.XMLParser(resolve_entities=False, no_network=True, remove_comments=True, remove_pis=True)
    try:
        root = etree.fromstring(data, parser)
    except etree.XMLSyntaxError as err:
        raise BadMedia("not a valid SVG") from err
    allowed = {"svg", "g", "path", "circle", "ellipse", "rect", "line", "polyline", "polygon", "defs", "linearGradient",
               "radialGradient", "stop", "clipPath", "mask", "title", "desc", "text", "tspan", "use", "symbol"}
    for node in list(root.iter()):
        if not isinstance(node.tag, str):
            continue
        if etree.QName(node).localname not in allowed:
            if node is root:
                raise BadMedia("not an SVG")
            node.getparent().remove(node)
            continue
        for key in list(node.attrib):
            local = etree.QName(key).localname.lower()
            if local.startswith("on") or (local == "href" and not node.attrib[key].startswith("#")) or \
                    "url(http" in node.attrib[key].lower() or "javascript:" in node.attrib[key].lower():
                del node.attrib[key]
    out = etree.tostring(root, encoding="unicode")
    if vector.lint(out, 300_000) and "active content" in vector.lint(out, 300_000):
        raise BadMedia("SVG has active content")
    return out


def ledger_add(job_dir: Path, entry: dict) -> None:
    path = job_dir / "licences.json"
    rows = json.loads(path.read_text()) if path.exists() else []
    rows = [r for r in rows if r.get("asset") != entry.get("asset")] + [entry]
    path.write_text(json.dumps(rows, indent=1))


def ledger(job_dir: Path) -> list[dict]:
    path = job_dir / "licences.json"
    return json.loads(path.read_text()) if path.exists() else []
