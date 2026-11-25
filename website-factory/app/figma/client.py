"""Reads Figma files through the REST API. Everything is cached on disk, because Figma limits how often a file may be read."""
from __future__ import annotations

import asyncio
import hashlib
import json
import re
import time
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import httpx

from .. import config

API = "https://api.figma.com/v1"
KINDS = {"design", "file", "proto", "make", "community", "deck", "slides", "board"}


WHY = {403: "The token may not view this file. Share the file with the token's account, or paste a token that can see it.", 404: "That file was not found. Check the link."}
DROP = {"constraints", "boundVariables", "styles", "complexStrokeProperties", "exportSettings", "background", "backgroundColor", "preserveRatio", "layoutGrids", "componentProperties", "overrides", "componentPropertyReferences", "layoutVersion", "scrollBehavior_", "minWidth", "maxWidth", "reactions", "transitionNodeID", "transitionDuration", "transitionEasing"}


def limited(wait: int, headers=None) -> str:
    when = f"about {round(wait / 86400, 1):g} days" if wait > 130_000 else f"about {max(1, round(wait / 3600))} hours" if wait > 5400 else f"about {max(1, wait // 60)} minutes"
    seat, plan = (headers or {}).get("x-figma-rate-limit-type", ""), (headers or {}).get("x-figma-plan-tier", "")
    if seat == "low" and plan not in ("", "starter"):
        why = f"The file's team is on the {plan.title()} plan, but Figma counts your token's account as a Viewer there. A paid seat in another team does not count."
    elif plan == "starter":
        why = "The file sits in a free Starter team, where every account is limited. A paid seat in another team does not count."
    else:
        why = "That limit is used up."
    return f"Figma limits how often this token may read this file. {why} It opens again in {when}. To go on now: duplicate the file into a project of the team where you hold the Dev or Full seat and use the copy's link, or ask the file's team to give your account a Dev seat, or paste a token from someone who has one there."


def slim(node: dict, clip: tuple, top: bool = False) -> dict | None:
    """What cannot be seen and what is never used is dropped. Heavy designs shrink to a fraction."""
    if not top and (not node.get("visible", True) or node.get("opacity", 1) <= 0.004):
        return None
    r = node.get("absoluteRenderBounds") or node.get("absoluteBoundingBox")
    if not top and r and (r["x"] >= clip[2] or r["y"] >= clip[3] or r["x"] + r["width"] <= clip[0] or r["y"] + r["height"] <= clip[1]) and not node.get("isMask"):
        return None
    b = node.get("absoluteBoundingBox")
    inner = (max(clip[0], b["x"]), max(clip[1], b["y"]), min(clip[2], b["x"] + b["width"]), min(clip[3], b["y"] + b["height"])) if node.get("clipsContent") and b else clip
    out = {k: v for k, v in node.items() if k not in DROP and k != "children"}
    for k in ("fillGeometry", "strokeGeometry"):
        if not out.get(k):
            out.pop(k, None)
        else:
            out[k] = [{**g, "path": re.sub(r"-?\d+\.\d{3,}", lambda m: f"{float(m.group()):.2f}", g.get("path", ""))} for g in out[k]]
    if out.get("type") == "TEXT":
        out.pop("fillGeometry", None)
    if node.get("children") is not None:
        out["children"] = [k for k in (slim(c, inner) for c in node["children"]) if k]
    return out


class FigmaError(Exception):
    """A plain-language reason the design could not be read."""


def parse_link(link: str) -> dict:
    """Accepts design, file and prototype links, branches included. Raises FigmaError with what to paste instead."""
    link = (link or "").strip()
    if link and "://" not in link:
        link = "https://" + link
    try:
        parts = urlsplit(link)
        host = (parts.hostname or "").lower()
    except ValueError as err:
        raise FigmaError("That is not a valid web address.") from err
    if host not in ("figma.com", "www.figma.com", "embed.figma.com"):
        raise FigmaError("Paste a link that starts with figma.com.")
    bits = [b for b in parts.path.split("/") if b]
    if not bits or bits[0] not in KINDS or len(bits) < 2:
        raise FigmaError("Open the design in Figma, choose Share, then Copy link, and paste that here.")
    if bits[0] in ("board", "slides", "deck"):
        raise FigmaError("That is a FigJam board or a slide deck. Paste the link of the website design file.")
    if bits[0] == "make":
        raise FigmaError("That is a Figma Make project. Copy its frames into a design file and paste that link.")
    if bits[0] == "community":
        raise FigmaError("That is a community page. Open it in your drafts first, then paste that link.")
    key = bits[3] if len(bits) > 3 and bits[2] == "branch" else bits[1]
    if not re.fullmatch(r"[A-Za-z0-9]{10,60}", key):
        raise FigmaError("The file key in that link does not look right.")
    q = {k: v[0] for k, v in parse_qs(parts.query).items()}
    fix = lambda v: v.replace("-", ":") if v and re.fullmatch(r"I?\d+[-:]\d+(;\d+[-:]\d+)*", v) else ""
    return {"key": key, "kind": bits[0], "node": fix(q.get("starting-point-node-id", "")) or fix(q.get("node-id", "")), "page": fix(q.get("page-id", "")), "link": link}


class Figma:
    """One file. `stamp` is the file's last-modified time, so an edited design is never served from an old cache."""

    def __init__(self, key: str):
        self.key, self.stamp, self.calls = key, "", 0
        self.root = config.DATA / "figma" / key

    @property
    def folder(self) -> Path:
        path = self.root / (re.sub(r"\W", "", self.stamp) or "new")
        path.mkdir(parents=True, exist_ok=True)
        return path

    async def _get(self, path: str, **params) -> dict:
        token = config.secret("figma_token")
        if not token:
            raise FigmaError("Add a Figma access token in Settings, so the file can be read.")
        for attempt in range(4):
            try:
                async with httpx.AsyncClient(timeout=httpx.Timeout(150, connect=15), headers={"X-Figma-Token": token}) as http:
                    r = await http.get(API + path, params=params)
            except httpx.HTTPError as err:
                if attempt < 2:
                    await asyncio.sleep(2 * (attempt + 1))
                    continue
                raise FigmaError(f"Figma could not be reached ({type(err).__name__}).") from err
            self.calls += 1
            if r.status_code == 200:
                return r.json()
            if r.status_code == 429:
                wait = int(re.sub(r"\D", "", r.headers.get("retry-after", "")) or 30)
                if wait <= 45 and attempt < 3:
                    await asyncio.sleep(wait + 1)
                    continue
                raise FigmaError(limited(wait, r.headers))
            if r.status_code in (400, 500, 502, 503, 504) and attempt < 2 and "images" not in path:
                await asyncio.sleep(3)
                continue
            raise FigmaError(WHY.get(r.status_code, f"Figma answered {r.status_code}."))
        raise FigmaError("Figma did not answer.")

    async def cached(self, name: str, path: str, **params) -> dict:
        file = self.folder / f"{name}.json"
        if file.exists():
            return json.loads(file.read_text())
        data = await self._get(path, **params)
        file.write_text(json.dumps(data))
        return data

    async def outline(self) -> dict:
        """Pages and top-level frames. Always read fresh, because it carries the version the cache hangs on."""
        data = await self._get(f"/files/{self.key}", depth=2)
        self.stamp = data.get("version") or data.get("lastModified") or "new"
        (self.folder / "outline.json").write_text(json.dumps(data))
        return data

    def use(self, stamp: str) -> "Figma":
        self.stamp = stamp
        return self

    async def variants(self, ids: set[str], sets: list[str]) -> dict[str, dict]:
        """Other states of components. They usually sit in a component set that came with the pages; only strangers cost another read."""
        found: dict[str, dict] = {}

        def look(n: dict):
            if n["id"] in ids and n["type"] in ("COMPONENT", "FRAME", "INSTANCE"):
                found[n["id"]] = n
            for k in n.get("children") or []:
                look(k)
        for s in sets:
            if self._file(s).exists():
                look(json.loads(self._file(s).read_text())["document"])
        rest = [i for i in ids if i not in found]
        if rest:
            try:
                for i, v in (await self.nodes(rest)).items():
                    found[i] = v["document"]
            except FigmaError:
                pass  # a state that cannot be read is left as drawn
        return found

    def _file(self, i: str) -> Path:
        return self.folder / f"node-{i.replace(':', '-').replace(';', '_')}.json"

    async def nodes(self, ids: list[str], extra: list[str] = ()) -> dict[str, dict]:
        """Full trees with path data. Read once, in as few requests as Figma allows, then split and slimmed on disk."""
        if all(self._file(i).exists() for i in ids):  # what is needed is here; a missing component set is not worth a read
            return {i: json.loads(self._file(i).read_text()) for i in dict.fromkeys(ids)}
        want = [i for i in dict.fromkeys([*ids, *extra]) if not self._file(i).exists()]
        for start in range(0, len(want), 12):
            batch = want[start:start + 12]
            try:
                await self._split(await self._stream(f"/files/{self.key}/nodes", ids=",".join(batch), geometry="paths"))
            except FigmaError as err:
                if "too large" not in str(err) or len(batch) == 1:
                    raise
                for i in batch:  # only a very heavy file needs a request per page
                    await self._split(await self._stream(f"/files/{self.key}/nodes", ids=i, geometry="paths"))
        return {i: json.loads(self._file(i).read_text()) for i in dict.fromkeys(ids) if self._file(i).exists()}

    async def _stream(self, path: str, **params) -> Path:
        token = config.secret("figma_token")
        if not token:
            raise FigmaError("Add a Figma access token in Settings, so the file can be read.")
        target = self.folder / "incoming.json"
        for attempt in range(3):
            try:
                async with httpx.AsyncClient(timeout=httpx.Timeout(240, connect=15), headers={"X-Figma-Token": token}) as http, http.stream("GET", API + path, params=params) as r:
                    self.calls += 1
                    if r.status_code == 200:
                        with target.open("wb") as out:
                            async for chunk in r.aiter_bytes(1 << 20):
                                out.write(chunk)
                        return target
                    await r.aread()
                    if r.status_code == 429:
                        wait = int(re.sub(r"\D", "", r.headers.get("retry-after", "")) or 30)
                        if wait <= 45:
                            await asyncio.sleep(wait + 1)
                            continue
                        raise FigmaError(limited(wait, r.headers))
                    if r.status_code in (400, 413, 500, 502, 503, 504):
                        if attempt == 0 and r.status_code >= 500:
                            await asyncio.sleep(3)
                            continue
                        raise FigmaError("The design is too large to read in one go.")
                    raise FigmaError(WHY.get(r.status_code, f"Figma answered {r.status_code}."))
            except httpx.HTTPError as err:
                if attempt == 2:
                    raise FigmaError(f"Figma could not be reached ({type(err).__name__}).") from err
                await asyncio.sleep(2)
        raise FigmaError("Figma did not answer.")

    async def _split(self, path: Path) -> None:
        def work():
            import ijson
            with path.open("rb") as f:
                for i, node in ijson.kvitems(f, "nodes", use_float=True):
                    if node:
                        self.keep(i, node)
            path.unlink(missing_ok=True)
        await asyncio.to_thread(work)

    def keep(self, i: str, node: dict) -> None:
        doc = node["document"]
        b = doc.get("absoluteBoundingBox") or {"x": 0, "y": 0, "width": 1e9, "height": 1e9}
        doc = slim(doc, (b["x"], b["y"], b["x"] + b["width"], b["y"] + b["height"]), True) or doc
        self._file(i).write_text(json.dumps({"document": doc, "components": node.get("components", {}), "styles": node.get("styles", {})}))

    async def fills(self) -> dict[str, str]:
        """Links to the original pictures used as fills. They expire, so they are fetched fresh when a picture is missing."""
        file = self.folder / "fills.json"
        if file.exists() and time.time() - file.stat().st_mtime < 9 * 86400:
            return json.loads(file.read_text()).get("meta", {}).get("images", {})
        data = await self._get(f"/files/{self.key}/images")
        file.write_text(json.dumps(data))
        return data.get("meta", {}).get("images", {})

    async def render(self, ids: list[str], fmt: str, scale: float = 1, on_done=None) -> dict[str, Path]:
        """Figma's own pictures of nodes. Failures are retried one by one and then smaller; what still fails is left out."""
        folder = self.folder / "render"
        folder.mkdir(exist_ok=True)
        name = lambda i: folder / f"{hashlib.sha1(f'{i}|{scale}'.encode()).hexdigest()[:16]}.{fmt}"
        out = {i: name(i) for i in ids if name(i).exists()}
        want = [i for i in dict.fromkeys(ids) if i not in out]
        size = 40 if fmt == "svg" or scale <= 0.3 else 12

        async def batch(chunk: list[str], at: float) -> list[str]:
            params = {"ids": ",".join(chunk), "format": fmt, "use_absolute_bounds": "false"}
            if fmt != "svg":
                params["scale"] = at
            else:
                params.update(svg_outline_text="true", svg_simplify_stroke="true")
            try:
                data = await self._get(f"/images/{self.key}", **params)
            except FigmaError as err:
                if "Figma limits" in str(err):
                    raise
                return chunk
            links = data.get("images") or {}
            async with httpx.AsyncClient(timeout=120) as http:
                async def one(i: str) -> str | None:
                    url = links.get(i)
                    if not url or not re.match(r"^https://[\w.-]*(amazonaws\.com|figma\.com)/", url):
                        return i
                    try:
                        r = await http.get(url)
                        if r.status_code != 200 or not r.content:
                            return i
                        name(i).write_bytes(r.content)
                        out[i] = name(i)
                        if on_done:
                            on_done(i)
                        return None
                    except httpx.HTTPError:
                        return i
                return [i for i in await asyncio.gather(*(one(i) for i in chunk)) if i]

        chunks = [want[n:n + size] for n in range(0, len(want), size)]
        gate = asyncio.Semaphore(3)

        async def run(chunk):
            async with gate:
                return await batch(chunk, scale)
        failed = [i for r in await asyncio.gather(*(run(c) for c in chunks)) for i in r]
        for shrink in (1, 0.5):  # a big frame can time out in a batch, so it goes alone, then smaller
            if not failed:
                break

            async def alone(i):
                async with gate:
                    return await batch([i], max(0.1, scale * shrink))
            failed = [i for r in await asyncio.gather(*(alone(i) for i in failed)) for i in r]
        return out

    async def picture(self, ref: str, links: dict[str, str]) -> Path | None:
        """One original fill picture."""
        folder = self.folder / "fills"
        folder.mkdir(exist_ok=True)
        file = folder / re.sub(r"\W", "", ref)
        if file.exists():
            return file
        url = links.get(ref)
        if not url or not url.startswith("https://"):
            return None
        try:
            async with httpx.AsyncClient(timeout=120, follow_redirects=True) as http:
                r = await http.get(url)
        except httpx.HTTPError:
            return None
        if r.status_code != 200:
            return None
        file.write_bytes(r.content)
        return file


# ---- which frames are the website ------------------------------------------------------------------
def frames(outline: dict, page_id: str = "") -> list[dict]:
    """Every top-level frame with its place on the canvas."""
    out = []
    for page in outline["document"]["children"]:
        if page_id and page["id"] != page_id and any(p["id"] == page_id for p in outline["document"]["children"]):
            continue
        for node in page.get("children", []):
            inner = node.get("children", []) if node["type"] == "SECTION" else [node]
            for f in inner:
                box = f.get("absoluteBoundingBox")
                if f["type"] in ("FRAME", "COMPONENT", "INSTANCE") and box and f.get("visible", True) and f.get("opacity", 1) > 0.01 and node.get("opacity", 1) > 0.01:  # a frame the designer faded out is hidden, not a page
                    out.append({"id": f["id"], "name": f["name"], "x": box["x"], "y": box["y"], "w": box["width"], "h": box["height"], "page": page["id"], "section": node["name"] if node["type"] == "SECTION" else ""})
    return out


NOT_NAMES = re.compile(r"^(frame|group|rectangle|section|desktop|image|component|link|button|background)?\s*[-–]?\s*\d*( copy)?$|\d{3,4}w (light|dark)|\.(com|it|in|io|org|net)\b|^untitled", re.I)


def website(outline: dict, start: str = "", page_id: str = "") -> dict:
    """Guess the set of finished pages: the frames laid out with the linked one, plus mobile twins. The person confirms it."""
    every = frames(outline, page_id)
    pages = [f for f in every if f["w"] >= 1000 and f["h"] >= 600]
    if not pages:
        return {"pages": [], "mobile": {}, "start": ""}
    first = next((f for f in pages if f["id"] == start), None)
    starts = {s["nodeId"] for p in outline["document"]["children"] for s in p.get("flowStartingPoints") or []}
    if first is None:
        named = [f for f in pages if re.search(r"\bhome|landing|index\b", f["name"], re.I) and not NOT_NAMES.search(f["name"])]
        first = next((f for f in named if f["id"] in starts), None) or (named[-1] if named else next((f for f in pages if f["id"] in starts), pages[0]))
    row = [f for f in pages if f["page"] == first["page"] and abs(f["y"] - first["y"]) < 80 and abs(f["w"] - first["w"]) < 60]
    for f in pages:  # a page parked directly under one in the row belongs to it
        if f not in row and f["page"] == first["page"] and abs(f["w"] - first["w"]) < 60 and not NOT_NAMES.search(f["name"]):
            if any(abs(f["x"] - r["x"]) < 60 and 0 <= f["y"] - (r["y"] + r["h"]) < 400 for r in row):
                row.append(f)
    row.sort(key=lambda f: (f["id"] != first["id"], f["x"], f["y"]))
    chosen = [f for f in row if f["id"] == first["id"] or not NOT_NAMES.search(f["name"])]
    rest = [f for f in pages if f not in chosen and not NOT_NAMES.search(f["name"])]
    words = lambda s: set(re.findall(r"[a-z]{3,}", s.lower())) - {"page", "mobile", "desktop", "phone", "iphone", "android", "the", "and"}
    mobile = {}
    for f in every:
        if 300 <= f["w"] <= 500 and f["h"] >= 600:
            twin = max(chosen, key=lambda c: len(words(c["name"]) & words(f["name"])) + (0.5 if re.search(r"mobile|phone", f["name"], re.I) else 0), default=None)
            if twin and words(twin["name"]) & words(f["name"]):
                mobile.setdefault(twin["id"], f["id"])
    return {"pages": chosen, "others": rest, "mobile": mobile, "start": first["id"]}


def component_sets(outline: dict, page_id: str = "", limit: int = 10) -> list[str]:
    """Component sets parked on the canvas. They travel with the pages, so states cost no extra read."""
    rows = [n for p in outline["document"]["children"] if not page_id or p["id"] == page_id for n in p.get("children", []) if n["type"] == "COMPONENT_SET" and n.get("absoluteBoundingBox")]
    return [n["id"] for n in sorted(rows, key=lambda n: n["absoluteBoundingBox"]["width"] * n["absoluteBoundingBox"]["height"])[:limit]]


def label(name: str) -> str:
    text = re.sub(r"\s+", " ", re.sub(r"(?i)\b(final|copy|v\d+|desktop|\d{3,4}w|light|dark)\b|[_|/]+", " ", name)).strip(" -–")
    return text[:1].upper() + text[1:] if text else "Page"


def slug(name: str, brand: str = "") -> str:
    text = re.sub(r"(?i)\bpage\b", " ", label(name))
    for word in re.findall(r"[a-z’']+", brand.lower()):
        text = re.sub(rf"(?i)\b{re.escape(word)}\b", " ", text) if len(word) > 3 else text
    out = re.sub(r"[^a-z0-9]+", "-", text.lower().replace("’", "").replace("'", "")).strip("-")
    return out or re.sub(r"[^a-z0-9]+", "-", label(name).lower()).strip("-") or "page"
