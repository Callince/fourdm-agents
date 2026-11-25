"""Figma through the Figma desktop app's own MCP server (http://127.0.0.1:3845/mcp).

The desktop server reads the file that is open in the Figma desktop app, with the person's own seat. It needs a Dev or
Full seat on the plan that owns the file, and Dev Mode's "Enable desktop MCP server" switched on. Figma counts its reads
(Professional: 10 a minute, 200 a day), so every read here is paced and counted, and the app stops short of the limit
instead of tripping it.

This is a small, dependency-free MCP client over streamable HTTP (JSON-RPC 2.0), so it cannot clash with the app's own
libraries. Only read tools are called; nothing is ever written to the canvas."""
from __future__ import annotations

import asyncio
import json
import re
import time
from pathlib import Path

import httpx

from .. import config
from .client import FigmaError

URL = "http://127.0.0.1:3845/mcp"
PER_MINUTE, PER_DAY = 9, 190  # one under Figma's Professional limits (10 a minute, 200 a day), so the app never trips them
FREE = {"whoami", "create_new_file", "add_code_connect_map", "generate_figma_design"}  # Figma does not count these


class DesktopError(FigmaError):
    """The desktop server could not be used. The message says what the person can do about it. Every Figma error handler also catches it."""


def ledger_path() -> Path:
    return config.DATA / "figma-mcp-calls.json"


def _ledger() -> list[float]:
    try:
        rows = json.loads(ledger_path().read_text())
    except (OSError, ValueError):
        rows = []
    day = time.time() - 86400
    return [t for t in rows if isinstance(t, (int, float)) and t > day]


def _count() -> None:
    rows = _ledger() + [time.time()]
    try:
        ledger_path().write_text(json.dumps(rows))
    except OSError:
        pass


def reads_left() -> int:
    return max(0, PER_DAY - len(_ledger()))


async def _pace() -> None:
    """Wait for room in the minute; refuse politely when the day is used up."""
    while True:
        rows = _ledger()
        if len(rows) >= PER_DAY:
            raise DesktopError(f"Figma allows {PER_DAY + 10} desktop reads a day on this plan and they are used up. Reading resumes within 24 hours.")
        recent = [t for t in rows if t > time.time() - 60]
        if len(recent) < PER_MINUTE:
            return
        await asyncio.sleep(max(1.0, 61 - (time.time() - min(recent))))


def _parse(response: httpx.Response) -> dict:
    """A reply may come as plain JSON or as a server-sent event stream; both carry one JSON-RPC message."""
    kind = response.headers.get("content-type", "")
    if "text/event-stream" in kind:
        found = None
        for line in response.text.splitlines():
            if line.startswith("data:"):
                try:
                    message = json.loads(line[5:].strip())
                except ValueError:
                    continue
                if "result" in message or "error" in message:
                    found = message
        if found is None:
            raise DesktopError("The Figma desktop app answered with nothing usable.")
        return found
    try:
        return response.json()
    except ValueError as err:
        raise DesktopError("The Figma desktop app answered with something that is not MCP.") from err


class Desktop:
    """One conversation with the Figma desktop app. Use as `async with Desktop() as figma:`."""

    def __init__(self, url: str = ""):
        self.url, self.session, self.http, self.tools, self._id = url or URL, "", None, {}, 0

    async def __aenter__(self) -> "Desktop":
        self.http = httpx.AsyncClient(timeout=httpx.Timeout(180, connect=4))
        try:
            await self._rpc("initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "website-factory", "version": "1.0"}})
            await self._notify("notifications/initialized")
            listed = await self._rpc("tools/list", {})
            self.tools = {t["name"]: t for t in listed.get("tools", [])}
        except BaseException:
            await self.http.aclose()
            raise
        return self

    async def __aexit__(self, *_):
        if self.http:
            await self.http.aclose()

    def _headers(self) -> dict:
        h = {"Accept": "application/json, text/event-stream", "Content-Type": "application/json"}
        if self.session:
            h["Mcp-Session-Id"] = self.session
        return h

    async def _post(self, body: dict) -> httpx.Response:
        try:
            r = await self.http.post(self.url, json=body, headers=self._headers())
        except httpx.ConnectError as err:
            raise DesktopError("The Figma desktop app is not serving designs. Open the Figma desktop app, open the design, switch to Dev Mode, "
                               "and turn on \"Enable desktop MCP server\" in the inspect panel.") from err
        except httpx.HTTPError as err:
            raise DesktopError(f"The Figma desktop app did not answer ({type(err).__name__}).") from err
        if r.headers.get("mcp-session-id"):
            self.session = r.headers["mcp-session-id"]
        return r

    async def _notify(self, method: str) -> None:
        await self._post({"jsonrpc": "2.0", "method": method})

    async def _rpc(self, method: str, params: dict) -> dict:
        self._id += 1
        r = await self._post({"jsonrpc": "2.0", "id": self._id, "method": method, "params": params})
        if r.status_code >= 400:
            raise DesktopError(f"The Figma desktop app refused the request ({r.status_code}).")
        message = _parse(r)
        if "error" in message:
            raise DesktopError(f"Figma: {str(message['error'].get('message', 'error'))[:200]}")
        return message.get("result") or {}

    def _args(self, tool: str, wanted: dict) -> dict:
        """Send only what this server's version of the tool accepts, so a change on Figma's side never breaks the call."""
        schema = (self.tools.get(tool) or {}).get("inputSchema") or {}
        props = schema.get("properties")
        out = {k: v for k, v in wanted.items() if v not in (None, "") and (props is None or k in props)}
        for need in schema.get("required") or []:
            if need not in out and need in ("clientLanguages", "clientFrameworks"):
                out[need] = "html,css,javascript" if need == "clientLanguages" else "react"
        return out

    async def call(self, tool: str, **wanted) -> dict:
        """One tool call: its text, and any pictures it returned (bytes)."""
        if tool not in self.tools:
            raise DesktopError(f"This version of the Figma desktop app has no \"{tool}\". Update the Figma desktop app.")
        if tool not in FREE:
            await _pace()
            _count()
        result = await self._rpc("tools/call", {"name": tool, "arguments": self._args(tool, wanted)})
        text, pictures = [], []
        for part in result.get("content") or []:
            if part.get("type") == "text":
                text.append(part.get("text", ""))
            elif part.get("type") == "image" and part.get("data"):
                import base64
                pictures.append(base64.b64decode(part["data"]))
        joined = "\n".join(text)
        if result.get("isError"):
            raise DesktopError(_explain(joined))
        return {"text": joined, "pictures": pictures}

    # ---- the four reads ---------------------------------------------------------------------------------
    async def metadata(self, node: str = "") -> str:
        return (await self.call("get_metadata", nodeId=node or None))["text"]

    async def context(self, node: str) -> dict:
        """Figma's own code for a node, the files it refers to, and a screenshot."""
        got = await self.call("get_design_context", nodeId=node, clientLanguages="html,css,javascript", clientFrameworks="react", forceCode=True)
        return {"code": code_of(got["text"]), "assets": assets_of(got["text"]), "text": got["text"], "pictures": got["pictures"]}

    async def screenshot(self, node: str, size: int = 4096) -> bytes | None:
        got = await self.call("get_screenshot", nodeId=node, maxDimension=size, enableBase64Response=True)
        if got["pictures"]:
            return got["pictures"][0]
        link = re.search(r"https?://[^\s\"')]+\.png[^\s\"')]*", got["text"])
        if link:
            async with httpx.AsyncClient(timeout=60) as http:
                r = await http.get(link.group(0))
                if r.status_code == 200 and r.content[:4] == b"\x89PNG":
                    return r.content
        return None

    async def variables(self, node: str) -> dict:
        text = (await self.call("get_variable_defs", nodeId=node))["text"]
        try:
            found = json.loads(text[text.find("{"): text.rfind("}") + 1]) if "{" in text else {}
            return found if isinstance(found, dict) else {}
        except ValueError:
            return {k.strip(" '\""): v.strip(" '\"") for k, v in re.findall(r"['\"]?([\w/ .-]+)['\"]?\s*:\s*['\"]?([^,'\"}]+)", text)}


def _explain(text: str) -> str:
    low = text.lower()
    if "rate limit" in low or "limit" in low and "exceed" in low:
        return "Figma's read limit for this seat was reached. Duplicate the file into your own team, where your Full seat applies, or wait for the limit to reset."
    if "seat" in low or "permission" in low or "access" in low:
        return "Your Figma seat cannot read this file through the desktop app. It needs a Dev or Full seat on the team that owns the file: duplicate the file into your own team."
    if "no node" in low or "not found" in low or "selection" in low:
        return "That part of the design is not in the file open in the Figma desktop app. Open the same file there and try again."
    return f"Figma: {text[:200]}"


def code_of(text: str) -> str:
    """The component code inside a design-context reply."""
    fenced = re.findall(r"```(?:tsx|jsx|typescript|javascript|ts|js)?\s*\n([\s\S]*?)```", text)
    for block in sorted(fenced, key=len, reverse=True):
        if "return" in block and "<" in block:
            return block
    start = text.find("export default")
    if start < 0:
        start = text.find("const ")
    return text[start:] if start >= 0 and "<" in text[start:] else ""


def assets_of(text: str) -> dict[str, str]:
    """Constant name to download address, for every file the code refers to."""
    out = {name: url for name, url in re.findall(r"const\s+(\w+)\s*=\s*['\"](https?://[^'\"]+)['\"]", text)}
    try:  # some versions add a JSON map of assets after the code
        block = re.search(r"\{\s*\"[^\"]+\"\s*:\s*\"https?://[\s\S]*?\}", text)
        if block:
            out.update({k: v for k, v in json.loads(block.group(0)).items() if isinstance(v, str) and v.startswith("http")})
    except ValueError:
        pass
    return out


def outline(pages_text: str, pages: dict[str, str], name: str = "Figma design") -> dict:
    """Figma's outline shape (pages with their top frames), built from the desktop server's XML, so the page finder works unchanged."""
    doc = {"id": "0:0", "name": name, "type": "DOCUMENT", "children": []}
    listed = re.findall(r"""<(?:canvas|page)\b[^>]*\bid=["']([^"']+)["'][^>]*\bname=["']([^"']*)["']""", pages_text) or \
        [(i, n) for n, i in re.findall(r"""name=["']([^"']*)["'][^>]*\bid=["']([^"']+)["']""", pages_text)]
    if not listed:
        listed = [(m.group(2), m.group(1).strip()) for m in re.finditer(r"([^\n(]+)\((\d+:\d+)\)", pages_text)]
    for pid, pname in listed:
        frames = []
        for tag, attrs in re.findall(r"<(frame|section|component|instance)\b([^>]*)>", pages.get(pid, ""), re.I):
            a = dict(re.findall(r"""(\w[\w-]*)=["']([^"']*)["']""", attrs))
            try:
                x, y, w, h = (float(a.get(k, 0)) for k in ("x", "y", "width", "height"))
            except ValueError:
                continue
            if w and h:
                frames.append({"id": a.get("id", ""), "name": a.get("name", "Frame"), "type": tag.upper() if tag.lower() != "section" else "FRAME",
                               "absoluteBoundingBox": {"x": x, "y": y, "width": w, "height": h}, "visible": a.get("hidden", "false") != "true"})
        top = _top_level(frames)
        doc["children"].append({"id": pid, "name": pname, "type": "CANVAS", "children": top})
    return {"name": name, "document": doc, "version": f"desktop-{int(time.time() // 3600)}", "via": "desktop-mcp"}


def _top_level(frames: list[dict]) -> list[dict]:
    """Keep frames not sitting inside a bigger frame: the pages and boards, not their parts."""
    def inside(a, b):
        A, B = a["absoluteBoundingBox"], b["absoluteBoundingBox"]
        return a is not b and B["x"] <= A["x"] and B["y"] <= A["y"] and A["x"] + A["width"] <= B["x"] + B["width"] and A["y"] + A["height"] <= B["y"] + B["height"] and \
            (B["width"] * B["height"] > A["width"] * A["height"])
    return [f for f in frames if not any(inside(f, g) for g in frames)]


async def probe() -> dict:
    """Is the desktop server there, and which reads does it offer? Free: no tool is called."""
    try:
        async with Desktop() as figma:
            return {"ok": True, "tools": sorted(figma.tools), "reads_left": reads_left()}
    except DesktopError as err:
        return {"ok": False, "error": str(err), "reads_left": reads_left()}
