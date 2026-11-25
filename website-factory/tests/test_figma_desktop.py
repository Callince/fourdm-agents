"""The design read through the Figma desktop app's MCP server, proven against a stand-in server (no Figma reads are spent)."""
import asyncio
import base64
import io
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest
from PIL import Image

from app import config, store
from app.figma import client, decode, desk, mcp

CODE = '''const imgHero = "{base}/assets/hero.png";
export default function Home() {
  return (
    <div className="bg-white relative" data-name="Home" data-node-id="1:2" style={{ width: 1440, height: 1100 }}>
      <div className="absolute bg-[#1d2b3a] h-[600px] left-0 top-0 w-[1440px]" data-name="Hero" data-node-id="1:3">
        <img alt="" className="absolute h-[600px] left-[720px] top-0 w-[720px] object-cover" src={imgHero} data-node-id="1:4" />
        <p className="absolute font-['Fraunces:Bold',_sans-serif] font-bold leading-[64px] left-[96px] text-[56px] text-white top-[160px] w-[520px]" data-node-id="1:5">Printed by hand in Jaipur</p>
        <a href="/contact" className="absolute bg-[#e4572e] left-[96px] top-[380px] rounded-[12px] px-[28px] py-[16px] text-white text-[18px]" data-node-id="1:6">Talk to us</a>
      </div>
      <p className="absolute left-[96px] top-[680px] text-[#333333] text-[20px] leading-[32px] w-[640px] uppercase" data-node-id="1:8">Every piece is made to order</p>
    </div>
  );
}'''


def png(w=1440, h=1100, rgb=(29, 43, 58)) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (w, h), rgb).save(out, "PNG")
    return out.getvalue()


class Fake(BaseHTTPRequestHandler):
    calls: list = []

    def log_message(self, *a):
        pass

    def do_GET(self):
        body = png(720, 600, (180, 90, 40))
        self.send_response(200)
        self.send_header("Content-Type", "image/png")
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        msg = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if "id" not in msg:
            self.send_response(202)
            self.end_headers()
            return
        m, base = msg["method"], f"http://127.0.0.1:{self.server.server_address[1]}"
        if m == "initialize":
            result = {"protocolVersion": "2025-06-18", "capabilities": {"tools": {}}, "serverInfo": {"name": "Figma Dev Mode MCP", "version": "1"}}
        elif m == "tools/list":
            props = {"nodeId": {"type": "string"}, "clientLanguages": {"type": "string"}, "clientFrameworks": {"type": "string"}, "forceCode": {"type": "boolean"}, "maxDimension": {"type": "integer"}, "enableBase64Response": {"type": "boolean"}}
            result = {"tools": [{"name": n, "inputSchema": {"type": "object", "properties": props}} for n in ("get_metadata", "get_design_context", "get_screenshot", "get_variable_defs")]}
        else:
            name, args = msg["params"]["name"], msg["params"]["arguments"]
            Fake.calls.append((name, args))
            if name == "get_metadata" and not args.get("nodeId"):
                content = [{"type": "text", "text": '<document><canvas id="0:1" name="Website" /></document>'}]
            elif name == "get_metadata":
                content = [{"type": "text", "text": '<canvas id="0:1" name="Website"><frame id="1:2" name="Home" x="0" y="0" width="1440" height="1100"><frame id="1:3" name="Hero" x="0" y="0" width="1440" height="600" /></frame>'
                                                    '<frame id="1:9" name="Contact" x="1540" y="0" width="1440" height="900" /></canvas>'}]
            elif name == "get_design_context":
                content = [{"type": "text", "text": "```tsx\n" + CODE.replace("{base}", base) + "\n```"}, {"type": "image", "mimeType": "image/png", "data": base64.b64encode(png()).decode()}]
            elif name == "get_screenshot":
                content = [{"type": "image", "mimeType": "image/png", "data": base64.b64encode(png()).decode()}]
            else:
                content = [{"type": "text", "text": json.dumps({"color/brand": "#e4572e", "space/gutter": "96"})}]
            result = {"content": content}
        data = json.dumps({"jsonrpc": "2.0", "id": msg["id"], "result": result}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Mcp-Session-Id", "s1")
        self.end_headers()
        self.wfile.write(b"event: message\ndata: " + data + b"\n\n")


@pytest.fixture()
def server(monkeypatch):
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), Fake)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    monkeypatch.setattr(mcp, "URL", f"http://127.0.0.1:{httpd.server_address[1]}/mcp")
    mcp.ledger_path().unlink(missing_ok=True)
    Fake.calls.clear()
    yield httpd
    httpd.shutdown()


def test_a_design_is_read_through_the_desktop_app_in_figmas_own_shape(server):
    figma = desk.DeskFigma("DeskTestFile0123456789")
    outline = asyncio.run(figma.outline("1:2"))
    found = client.website(outline, "1:2")
    assert [f["name"] for f in found["pages"]] == ["Home", "Contact"], "the page finder works unchanged on the desktop outline"
    nodes = asyncio.run(figma.nodes(["1:2"]))
    doc = nodes["1:2"]["document"]
    d = decode.Decoder(doc, {})
    page = d.page()
    assert decode.content(page) == ["Printed by hand in Jaipur", "Talk to us", "Every piece is made to order"]
    kinds = {n["type"] for n in _walk(doc)}
    assert {"FRAME", "TEXT", "RECTANGLE"} <= kinds
    button = next(n for n in _walk(doc) if n["id"] == "1:6")
    assert button["type"] == "FRAME" and button["cornerRadius"] == 12 and button["fills"][0]["type"] == "SOLID", "a button keeps its own box"
    heading = next(n for n in _walk(doc) if n["id"] == "1:5")
    assert heading["style"]["fontFamily"] == "Fraunces" and heading["style"]["fontSize"] == 56 and heading["style"]["fontWeight"] == 700
    caps = next(n for n in _walk(doc) if n["id"] == "1:8")
    assert caps["characters"] == "Every piece is made to order" and caps["style"]["textCase"] == "UPPER"
    links = asyncio.run(figma.fills())
    hero = next(n for n in _walk(doc) if n["id"] == "1:4")
    assert asyncio.run(figma.picture(hero["fills"][0]["imageRef"], links)).exists(), "pictures are downloaded and found as fills"
    shots = asyncio.run(figma.render(["1:2", "1:6"], "png", 1))
    assert Image.open(shots["1:6"]).size == (132, 59) or abs(Image.open(shots["1:6"]).size[0] - button["absoluteBoundingBox"]["width"]) < 2
    assert "<svg" in asyncio.run(figma.render(["1:4"], "svg", 1))["1:4"].read_text()
    assert json.loads((figma.folder / "variables.json").read_text())["color/brand"] == "#e4572e"
    asyncio.run(figma.nodes(["1:2"]))
    reads = [c for c in Fake.calls if c[0] != "whoami"]
    assert len(reads) == 4, f"read once and kept; the screenshot comes with the code, so no extra read; {reads}"
    assert mcp.reads_left() == mcp.PER_DAY - 4


def test_reads_are_paced_under_figmas_limits(server, monkeypatch):
    mcp.ledger_path().write_text(json.dumps([__import__("time").time()] * mcp.PER_DAY))

    async def go():
        async with mcp.Desktop() as figma:
            await figma.metadata()
    with pytest.raises(mcp.DesktopError, match="used up"):
        asyncio.run(go())
    assert not Fake.calls, "nothing is sent once the day's reads are used"
    mcp.ledger_path().unlink()


def test_a_closed_desktop_app_says_what_to_do():
    got = asyncio.run(mcp.Desktop("http://127.0.0.1:9/mcp").__aenter__()) if False else None
    async def go():
        async with mcp.Desktop("http://127.0.0.1:9/mcp"):
            pass
    with pytest.raises(client.FigmaError, match="Enable desktop MCP server"):
        asyncio.run(go())
    assert got is None


def test_the_wrong_file_open_in_figma_is_caught(server):
    with pytest.raises(mcp.DesktopError, match="not the one in your link"):
        asyncio.run(desk.DeskFigma("DeskTestFile0123456789").outline("77:1"))


def _walk(n):
    yield n
    for k in n.get("children") or []:
        yield from _walk(k)


def test_a_desktop_reading_builds_an_exact_page(server, tmp_path):
    from app import fonts, sir, tokens
    from app.adapters import static
    from app.figma import assemble
    figma = desk.DeskFigma("DeskTestFile0123456789")
    asyncio.run(figma.outline("1:2"))
    doc = asyncio.run(figma.nodes(["1:2"]))["1:2"]["document"]
    d = decode.Decoder(doc, {})
    p = d.page()
    tk = decode.tokens([p])
    assert "Fraunces" in tk["families"]
    rows = [{"id": "1:2", "label": "Home", "slug": "", "path": "/"}, {"id": "9", "label": "Contact", "slug": "contact", "path": "/contact/"}]
    sem = assemble.meanings(p, rows, "1:2")
    fam = {f: asyncio.run(fonts.fetch_any(f, [400, 700], False)) for f in tk["families"]}
    site = sir.Site(brand="Brand", direction={"palette": assemble.palette(tk), "fonts": {"display": "Figtree", "text": "Figtree"}, "own_fonts": {"display": tk["families"][0], "text": tk["families"][-1]}, "look": {}, "scale": "measured", "weight": 600, "art": "bauhaus"},
                    typefaces=[v for v in fam.values() if v], exact={"legal_strip": False})
    tokens.normalise(site.direction)
    assemble.build(site, [p], rows[:1], [sem], {}, {}, fam, {}, {})
    asyncio.run(static.build(site, tmp_path / "b"))
    html = (tmp_path / "b/index.html").read_text()
    assert "Printed by hand in Jaipur" in html and "Talk to us" in html and "Every piece is made to order" in html
    assert "<h1" in html and html.count("<main") == 1
