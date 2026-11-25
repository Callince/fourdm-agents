"""Serves a build the way the supported hosts do (security headers, gzip, keep-alive), on a private port for the gates."""
from __future__ import annotations

import gzip
import io
import os
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


COMPRESS = (".html", ".css", ".js", ".svg", ".json", ".xml", ".txt")


class Handler(SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    extra: dict[str, str] = {}
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".avif": "image/avif", ".webp": "image/webp", ".woff2": "font/woff2",
                      ".js": "text/javascript", ".svg": "image/svg+xml"}

    def __init__(self, *args, headers_to_add=None, **kw):
        self.headers_to_add = headers_to_add or {}
        super().__init__(*args, **kw)

    def send_head(self):
        """Text files are gzipped, as Netlify, Cloudflare and Vercel do."""
        path = self.translate_path(self.path)
        if os.path.isdir(path) and self.path.split("?")[0].endswith("/"):
            path = os.path.join(path, "index.html")
        if "gzip" not in self.headers.get("Accept-Encoding", "") or not path.endswith(COMPRESS) or not os.path.isfile(path):
            return super().send_head()
        with open(path, "rb") as file:
            body = gzip.compress(file.read(), 6)
        self.send_response(200)
        self.send_header("Content-Type", self.guess_type(path))
        self.send_header("Content-Encoding", "gzip")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        return io.BytesIO(body)

    def end_headers(self):
        for key, value in self.headers_to_add.items():
            # The test server is plain http on loopback, so the upgrade directive is left out here only.
            self.send_header(key, value.replace("; upgrade-insecure-requests", ""))
        if any(self.path.startswith(p) for p in ("/fonts/", "/media/")):
            self.send_header("Cache-Control", "public, max-age=31536000, immutable")
        super().end_headers()

    def log_message(self, *args):
        pass


class Quiet(ThreadingHTTPServer):
    def handle_error(self, request, client_address):  # a browser that closes early is not an event
        pass


class Server:
    def __init__(self, root: Path, headers: dict[str, str]):
        self.httpd = Quiet(("127.0.0.1", 0), partial(Handler, directory=str(root), headers_to_add=headers))
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.httpd.shutdown()
        self.httpd.server_close()
