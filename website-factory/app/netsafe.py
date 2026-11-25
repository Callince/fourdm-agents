"""Outbound networking with SSRF protection, robots.txt, reservation signals and politeness."""
from __future__ import annotations

import asyncio
import ipaddress
import re
import socket
import time
from urllib.parse import urljoin, urlsplit
from urllib.robotparser import RobotFileParser

import httpx

from . import config

MAX_BYTES = 6_000_000
# Hosts whose terms prohibit automated collection or that sit behind a login. Never fetched,
# whatever robots.txt says. The list is deliberately conservative and can be extended.
TERMS_DENYLIST = (
    "facebook.com", "instagram.com", "linkedin.com", "x.com", "twitter.com", "tiktok.com", "pinterest.com",
    "behance.net", "dribbble.com", "amazon.com", "amazon.in", "flipkart.com", "awwwards.com", "cssdesignawards.com",
    "thefwa.com", "webbyawards.com", "gettyimages.com", "shutterstock.com", "istockphoto.com",
)


class Blocked(Exception):
    """The fetch was refused by one of our own rules."""


def normalise(url: str) -> str:
    url = url.strip()
    if not url:
        return ""
    if "://" not in url:
        url = "https://" + url
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError as err:
        raise Blocked("That is not a valid web address.") from err
    if parts.scheme not in ("http", "https") or not parts.hostname or "." not in parts.hostname:
        raise Blocked("Only public http(s) addresses can be read.")
    if re.fullmatch(r"[\d.]+|.*\.(local|internal|localhost|test|lan)", parts.hostname):
        raise Blocked("Only named public websites can be read.")
    if parts.username or parts.password:
        raise Blocked("Addresses with embedded credentials are not allowed.")
    if port not in (None, 80, 443):
        raise Blocked("Only the standard web ports are allowed.")
    return url


def host(url: str) -> str:
    try:
        return (urlsplit(url).hostname or "").lower().removeprefix("www.")
    except ValueError:
        return ""


def _public_ip(name: str) -> bool:
    try:
        infos = socket.getaddrinfo(name, None)
    except OSError:
        return False
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        mapped = getattr(ip, "ipv4_mapped", None)
        ip = mapped or ip
        if not ip.is_global or ip.is_multicast:
            return False
    return bool(infos)


async def assert_public(url: str) -> str:
    url = normalise(url)
    name = urlsplit(url).hostname or ""
    if not await asyncio.to_thread(_public_ip, name):
        raise Blocked(f"{name} does not resolve to a public address.")
    return url


def terms_denied(url: str) -> bool:
    name = host(url)
    return any(name == d or name.endswith("." + d) for d in TERMS_DENYLIST)


def client(**kw) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        headers={"User-Agent": config.CRAWLER_UA, "Accept-Language": "en", "Accept": "text/html,*/*;q=0.8"},
        timeout=httpx.Timeout(15, connect=8), follow_redirects=False, http2=False, **kw)


async def get(url: str, http: httpx.AsyncClient, limit: int = MAX_BYTES) -> httpx.Response:
    """GET with every redirect hop re-checked, and the body capped."""
    try:
        return await _get(url, http, limit)
    except (httpx.InvalidURL, ValueError) as err:  # UnicodeError is a ValueError
        raise Blocked("That address could not be read.") from err


async def _get(url: str, http: httpx.AsyncClient, limit: int) -> httpx.Response:
    for _ in range(6):
        url = await assert_public(url)
        async with http.stream("GET", url) as response:
            if response.is_redirect and response.headers.get("location"):
                url = urljoin(url, response.headers["location"])
                continue
            body = bytearray()
            async for chunk in response.aiter_bytes():
                body += chunk
                if len(body) > limit:
                    break
            # aiter_bytes has already decoded the body, so drop the transfer headers.
            headers = {k: v for k, v in response.headers.items()
                       if k not in ("content-encoding", "content-length", "transfer-encoding")}
            return httpx.Response(response.status_code, headers=headers, content=bytes(body), request=response.request)
    raise Blocked("Too many redirects.")


class Manners:
    """robots.txt, crawl delay and text-and-data-mining reservations, cached per host."""

    def __init__(self, min_gap: float = 1.0):
        self._robots: dict[str, RobotFileParser | None] = {}
        self._last: dict[str, float] = {}
        self._locks: dict[str, asyncio.Lock] = {}
        self.min_gap = min_gap

    async def allowed(self, url: str, http: httpx.AsyncClient) -> tuple[bool, str]:
        if terms_denied(url):
            return False, "site terms prohibit automated collection"
        name = urlsplit(url).netloc
        if name not in self._robots:
            self._robots[name] = await self._load(url, http)
        parser = self._robots[name]
        if parser is None:
            return False, "robots.txt could not be read, so the site is skipped"
        if not parser.can_fetch(config.CRAWLER_TOKEN, url):
            return False, "robots.txt disallows"
        return True, ""

    async def _load(self, url: str, http: httpx.AsyncClient) -> RobotFileParser | None:
        parser = RobotFileParser()
        try:
            response = await get(urljoin(url, "/robots.txt"), http, 500_000)
        except (httpx.HTTPError, Blocked):
            return None
        if response.status_code in (401, 403) or response.status_code >= 500:
            return None
        is_text = "html" not in response.headers.get("content-type", "")
        lines = response.text.splitlines() if response.status_code == 200 and is_text else []
        parser.parse(lines)
        return parser

    async def wait(self, url: str) -> None:
        name = urlsplit(url).netloc
        lock = self._locks.setdefault(name, asyncio.Lock())
        async with lock:
            parser = self._robots.get(name)
            delay = min(float((parser and parser.crawl_delay(config.CRAWLER_TOKEN)) or 0), 10)
            gap = max(self.min_gap, delay) - (time.monotonic() - self._last.get(name, 0))
            if gap > 0:
                await asyncio.sleep(gap)
            self._last[name] = time.monotonic()


def reserved(response: httpx.Response) -> str:
    """Return the reason when a page opts out of text-and-data mining or AI use."""
    if response.headers.get("tdm-reservation", "").strip() == "1":
        return "TDM reservation header"
    tags = response.headers.get("x-robots-tag", "").lower()
    if "noai" in tags or "noimageai" in tags:
        return "X-Robots-Tag: noai"
    head = response.text[:20000].lower()
    if 'name="tdm-reservation" content="1"' in head or 'content="noai' in head:
        return "page-level AI/TDM opt-out"
    return ""


def challenge(response: httpx.Response) -> bool:
    """Bot-protection or CAPTCHA pages are skipped, never worked around."""
    if response.status_code in (401, 403, 407, 429, 503):
        return True
    text = response.text[:6000].lower()
    return any(s in text for s in ("cf-challenge", "captcha", "just a moment...", "access denied", "px-captcha"))
