"""The design read through the Figma desktop app (MCP), handed to the rest of the app in Figma's own shape.

For each page frame, Figma's MCP server writes code (React + Tailwind, with exact positions, colours, type and pictures).
That code is turned into a real page, opened in a browser at the frame's width, and every layer is read back: its box,
fills, borders, corners, shadows, type and words. The result has the same shape as Figma's file API, so the decoder,
type, artwork, build and compare steps work unchanged. Figma's screenshot of every frame is kept for the comparison."""
from __future__ import annotations

import asyncio
import hashlib
import json
import re
from pathlib import Path

import httpx

from .. import browser, config
from ..gates.serve import Server
from . import client, mcp

RENDER = config.ROOT / "tools" / "figma_render.mjs"

READ_BACK = r"""
([fx, fy]) => {
  const root = document.querySelector('[data-node-id]');
  if (!root) return null;
  const R = root.getBoundingClientRect();
  const color = (c) => {
    const m = String(c || '').match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    return { r: p[0] / 255, g: p[1] / 255, b: p[2] / 255, a: p.length > 3 ? p[3] : 1 };
  };
  const px = (v) => parseFloat(v) || 0;
  // A browser's built-in default means the design named no typeface; Figma's own default is Inter.
  const family = (f) => { const first = String(f).split(',')[0].replace(/["']/g, '').trim(); return /^(ui-|system-ui|-apple-system|sans-serif|serif|monospace|BlinkMacSystemFont)/i.test(first) ? 'Inter' : first; };
  let made = 0;
  const box = (el) => { const r = el.getBoundingClientRect(); return { x: fx + r.left - R.left, y: fy + r.top - R.top, width: r.width, height: r.height }; };
  const isNode = (el) => el.hasAttribute('data-node-id') || el.tagName === 'IMG' || el.tagName === 'svg' ||
    [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
  const kids = (el) => {
    const out = [];
    const walk = (p) => { for (const c of p.children) { if (isNode(c)) out.push(c); else walk(c); } };
    walk(el);
    return out;
  };
  const textOnly = (el) => !el.querySelector('[data-node-id], img, svg') && el.innerText.trim();
  function read(el) {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return null;
    const b = box(el);
    if (b.width < 0.5 && b.height < 0.5) return null;
    const id = el.getAttribute('data-node-id') || `wf-${++made}`;
    const name = el.getAttribute('data-name') || el.getAttribute('alt') || el.tagName.toLowerCase();
    const n = { id, name, visible: true, absoluteBoundingBox: b, absoluteRenderBounds: b, opacity: px(cs.opacity) || (cs.opacity === '0' ? 0 : 1), blendMode: 'PASS_THROUGH' };
    const link = el.closest('a[href]');
    if (link) n.hyperlink = { type: 'URL', url: link.getAttribute('href') };
    if (el.tagName === 'IMG' || el.tagName === 'svg') {
      n.type = 'RECTANGLE';
      const src = el.tagName === 'IMG' ? el.getAttribute('src') : 'data:image/svg+xml,' + encodeURIComponent(el.outerHTML);
      n.fills = [{ type: 'IMAGE', imageRef: src, scaleMode: cs.objectFit === 'contain' ? 'FIT' : 'FILL', visible: true }];
      n.cornerRadius = px(cs.borderTopLeftRadius);
      return n;
    }
    const painted = (cs) => { const c = color(cs.backgroundColor); return (c && c.a > 0) || px(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none' || cs.backgroundImage !== 'none'; };
    if (textOnly(el) && !kids(el).some((k) => k.hasAttribute('data-node-id')) && painted(cs) && !el.dataset.wfInner) {
      // A painted box with words in it (a button, a tag): the box is a frame and the words a text layer inside it, as Figma draws them.
      const inner = document.createElement('span');
      inner.dataset.wfInner = '1';
      while (el.firstChild) inner.appendChild(el.firstChild);
      el.appendChild(inner);
    }
    if (textOnly(el) && !kids(el).some((k) => k.hasAttribute('data-node-id')) && !painted(cs)) {
      n.type = 'TEXT';
      const shown = el.style.textTransform;
      el.style.textTransform = 'none';  // the words as typed; capitals are a style, kept in textCase
      n.characters = el.innerText;
      el.style.textTransform = shown;
      const lh = cs.lineHeight === 'normal' ? px(cs.fontSize) * 1.2 : px(cs.lineHeight);
      n.style = {
        fontFamily: family(cs.fontFamily), fontWeight: Number(cs.fontWeight) || 400, fontSize: px(cs.fontSize),
        lineHeightPx: lh, letterSpacing: cs.letterSpacing === 'normal' ? 0 : px(cs.letterSpacing), italic: cs.fontStyle === 'italic',
        textAlignHorizontal: ({ center: 'CENTER', right: 'RIGHT', end: 'RIGHT', justify: 'JUSTIFIED' })[cs.textAlign] || 'LEFT',
        textCase: ({ uppercase: 'UPPER', lowercase: 'LOWER', capitalize: 'TITLE' })[cs.textTransform] || 'ORIGINAL',
        textDecoration: cs.textDecorationLine.includes('underline') ? 'UNDERLINE' : cs.textDecorationLine.includes('line-through') ? 'STRIKETHROUGH' : 'NONE',
        textAutoResize: 'HEIGHT',
      };
      const c = color(cs.color);
      n.fills = c ? [{ type: 'SOLID', color: { ...c, a: 1 }, opacity: c.a, visible: true }] : [];
      n.strokes = [];
      return n;
    }
    n.type = 'FRAME';
    n.fills = [];
    const bg = color(cs.backgroundColor);
    if (bg && bg.a > 0) n.fills.push({ type: 'SOLID', color: { ...bg, a: 1 }, opacity: bg.a, visible: true });
    const url = cs.backgroundImage.match(/url\(["']?([^"')]+)["']?\)/);
    if (url) n.fills.push({ type: 'IMAGE', imageRef: url[1], scaleMode: cs.backgroundSize === 'contain' ? 'FIT' : 'FILL', visible: true });
    const bw = px(cs.borderTopWidth);
    const bc = color(cs.borderTopColor);
    n.strokes = bw && bc && bc.a > 0 && cs.borderTopStyle !== 'none' ? [{ type: 'SOLID', color: { ...bc, a: 1 }, opacity: bc.a, visible: true }] : [];
    n.strokeWeight = n.strokes.length ? bw : 0;
    n.strokeAlign = 'INSIDE';
    const radii = [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius].map(px);
    if (radii.every((r) => r === radii[0])) n.cornerRadius = radii[0]; else n.rectangleCornerRadii = radii;
    n.clipsContent = ['hidden', 'clip'].includes(cs.overflow) || ['hidden', 'clip'].includes(cs.overflowX);
    const sh = cs.boxShadow.match(/(rgba?\([^)]+\))\s+(-?[\d.]+)px\s+(-?[\d.]+)px\s+([\d.]+)px(?:\s+(-?[\d.]+)px)?/);
    n.effects = sh ? [{ type: cs.boxShadow.includes('inset') ? 'INNER_SHADOW' : 'DROP_SHADOW', color: color(sh[1]), offset: { x: px(sh[2]), y: px(sh[3]) }, radius: px(sh[4]), spread: px(sh[5] || 0), visible: true }] : [];
    n.children = kids(el).map(read).filter(Boolean);
    return n;
  }
  return read(root);
}
"""


def _asset_name(url: str) -> str:
    tail = re.sub(r"[?#].*", "", url).rsplit("/", 1)[-1]
    ext = (re.search(r"\.(png|jpe?g|webp|svg|gif)$", tail, re.I) or [None, "png"])[1].lower()
    return f"{hashlib.sha1(url.encode()).hexdigest()[:16]}.{ext}"


async def render_frame(code: str, assets: dict[str, str], folder: Path, width: int) -> Path:
    """Figma's code for one frame, as a page on disk with its pictures beside it."""
    folder.mkdir(parents=True, exist_ok=True)
    media = folder / "media"
    media.mkdir(exist_ok=True)
    async with httpx.AsyncClient(timeout=60) as http:
        for url in dict.fromkeys(assets.values()):
            target = media / _asset_name(url)
            if target.exists():
                continue
            try:
                r = await http.get(url)
                if r.status_code == 200 and r.content:
                    target.write_bytes(r.content)
            except httpx.HTTPError:
                continue
    for url in assets.values():  # the page points at the local copies, never back at Figma
        code = code.replace(url, f"media/{_asset_name(url)}")
    job = folder / "job.json"
    job.write_text(json.dumps({"code": code, "out": str(folder), "width": width}))
    proc = await asyncio.create_subprocess_exec("node", str(RENDER), str(job), stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
    out, err = await asyncio.wait_for(proc.communicate(), 120)
    try:
        answer = json.loads(out.decode() or "{}")
    except ValueError:
        answer = {"ok": False, "error": err.decode()[:300]}
    if not answer.get("ok"):
        raise mcp.DesktopError(f"Figma's code for this frame could not be turned into a page: {answer.get('error', 'unknown')}")
    return folder / "page.html"


async def read_back(page: Path, frame: dict) -> dict:
    """Open the page at the frame's size and read every layer back in Figma's shape."""
    with Server(page.parent, {}) as server:
        async with browser.page(int(frame["w"]), int(min(frame["h"], 4000)), reduced_motion="reduce") as tab:
            await tab.goto(server.url + "/page.html", wait_until="load")
            await tab.evaluate("document.fonts && document.fonts.ready")
            doc = await tab.evaluate(READ_BACK, [frame.get("x", 0), frame.get("y", 0)])
    if not doc:
        raise mcp.DesktopError("Figma's code for this frame had no layers in it.")
    doc["id"], doc["name"], doc["type"] = frame["id"], frame.get("name", doc.get("name", "Page")), "FRAME"
    return doc


def _pictures(doc: dict, folder: Path) -> dict[str, str]:
    """Every picture the layers point at, mapped to its file, so the asset step finds them as Figma fills."""
    out: dict[str, str] = {}

    def walk(n):
        for f in n.get("fills") or []:
            ref = f.get("imageRef")
            if ref and f.get("type") == "IMAGE":
                path = folder / ref if not ref.startswith(("data:", "http")) else None
                if ref.startswith("data:image/svg+xml,"):
                    from urllib.parse import unquote
                    name = f"inline-{hashlib.sha1(ref.encode()).hexdigest()[:12]}.svg"
                    (folder / "media").mkdir(exist_ok=True)
                    (folder / "media" / name).write_text(unquote(ref.split(",", 1)[1]))
                    path = folder / "media" / name
                key = hashlib.sha1(ref.encode()).hexdigest()[:20]
                f["imageRef"] = key
                if path and path.exists():
                    out[key] = str(path)
        for k in n.get("children") or []:
            walk(k)
    walk(doc)
    return out


class DeskFigma(client.Figma):
    """client.Figma, read through the Figma desktop app instead of the file API. Same folders, same shapes, same cache."""

    async def outline(self, wanted: str = "") -> dict:
        async with mcp.Desktop() as figma:
            pages_text = await figma.metadata()
            ids = re.findall(r"""\bid=["'](\d+:\d+)["']""", pages_text) or re.findall(r"\((\d+:\d+)\)", pages_text)
            pages = {}
            for pid in dict.fromkeys(ids):
                pages[pid] = await figma.metadata(pid)
        data = mcp.outline(pages_text, pages)
        if wanted and not any(f["id"] == wanted for f in client.frames(data)) and not any(wanted in t for t in pages.values()):
            raise mcp.DesktopError("The file open in the Figma desktop app is not the one in your link. Open that design in the Figma desktop app and try again.")
        self.stamp = data["version"]
        (self.folder / "outline.json").write_text(json.dumps(data))
        return data

    async def nodes(self, ids: list[str], extra: list[str] = ()) -> dict[str, dict]:
        """Each page frame: Figma's code, rendered and read back. Read once; kept on disk like the file API's answer."""
        want = [i for i in dict.fromkeys(ids) if not self._file(i).exists()]
        if want:
            frames = {f["id"]: f for f in client.frames(json.loads((self.folder / "outline.json").read_text()))}
            async with mcp.Desktop() as figma:
                for i in want:
                    frame = frames.get(i) or {"id": i, "name": "Page", "x": 0, "y": 0, "w": 1440, "h": 4000}
                    got = await figma.context(i)
                    if not got["code"]:
                        raise mcp.DesktopError("Figma returned only an outline for this frame, not its code. Split very long pages into smaller frames in Figma.")
                    work = self.folder / "desk" / i.replace(":", "-")
                    page = await render_frame(got["code"], got["assets"], work, int(frame["w"]))
                    (work / "figma.txt").write_text(got["text"][:200_000])
                    shot = got["pictures"][0] if got["pictures"] else await figma.screenshot(i)
                    if shot:
                        (self.folder / f"shot-{i.replace(':', '-')}.png").write_bytes(shot)
                    doc = await read_back(page, frame)
                    links = _pictures(doc, work)
                    fills = self._fills()
                    fills.update(links)
                    (self.folder / "desk-fills.json").write_text(json.dumps(fills))
                    self.keep(i, {"document": doc, "components": {}, "styles": {}})
                if not (self.folder / "variables.json").exists() and want:
                    try:
                        (self.folder / "variables.json").write_text(json.dumps(await figma.variables(want[0])))
                    except mcp.DesktopError:
                        pass
        return {i: json.loads(self._file(i).read_text()) for i in dict.fromkeys(ids) if self._file(i).exists()}

    async def variants(self, ids: set[str], sets: list[str]) -> dict[str, dict]:
        return {}  # component states are drawn as they appear on the page; no extra reads are spent on them

    def _fills(self) -> dict[str, str]:
        file = self.folder / "desk-fills.json"
        return json.loads(file.read_text()) if file.exists() else {}

    async def fills(self) -> dict[str, str]:
        return self._fills()

    async def picture(self, ref: str, links: dict[str, str]) -> Path | None:
        path = Path(links.get(ref, "")) if links.get(ref) else None
        return path if path and path.exists() else None

    async def render(self, ids: list[str], fmt: str, scale: float = 1, on_done=None) -> dict[str, Path]:
        """A part of the design as a picture, cut from Figma's own screenshot of its page. No further reads."""
        from PIL import Image
        out: dict[str, Path] = {}
        folder = self.folder / "render"
        folder.mkdir(exist_ok=True)
        for i in ids:
            found = self._find(i)
            if not found:
                continue
            page, node = found
            shot = self.folder / f"shot-{page['id'].replace(':', '-')}.png"
            if not shot.exists():
                continue
            pb, nb = page["absoluteBoundingBox"], node["absoluteBoundingBox"]
            with Image.open(shot) as img:
                k = img.width / pb["width"]
                crop = img.crop((round((nb["x"] - pb["x"]) * k), round((nb["y"] - pb["y"]) * k), round((nb["x"] - pb["x"] + nb["width"]) * k), round((nb["y"] - pb["y"] + nb["height"]) * k)))
                if scale != k:
                    crop = crop.resize((max(1, round(nb["width"] * scale)), max(1, round(nb["height"] * scale))))
                name = hashlib.sha1(f"{i}|{scale}".encode()).hexdigest()[:16]
                png = folder / f"{name}.png"
                crop.save(png)
            if fmt == "svg":  # the vector is not exported by the desktop app, so its exact picture is wrapped as SVG
                import base64
                svg = folder / f"{name}.svg"
                svg.write_text(f'<svg xmlns="http://www.w3.org/2000/svg" width="{nb["width"]:.2f}" height="{nb["height"]:.2f}" viewBox="0 0 {nb["width"]:.2f} {nb["height"]:.2f}">'
                               f'<image width="100%" height="100%" href="data:image/png;base64,{base64.b64encode(png.read_bytes()).decode()}"/></svg>')
                out[i] = svg
            else:
                out[i] = png
            if on_done:
                on_done(i)
        return out

    def _find(self, i: str) -> tuple[dict, dict] | None:
        for file in self.folder.glob("node-*.json"):
            page = json.loads(file.read_text())["document"]
            stack = [page]
            while stack:
                n = stack.pop()
                if n.get("id") == i:
                    return page, n
                stack.extend(n.get("children") or [])
        return None
