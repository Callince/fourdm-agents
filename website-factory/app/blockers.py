"""Problems outside the app that only a person can fix: credits run out, a key refused, no internet, a service down,
a full disk, the project's spending limit. The build never breaks on these and never quietly does worse work instead:
it pauses at the step it reached, shows a card that says what happened and what to do, and carries on from that step
once the person has acted. Nothing done before the pause is lost or paid for twice (finished work is kept)."""
from __future__ import annotations

import re

import httpx


class Blocked(Exception):
    """Raised instead of failing. `kind` picks the card; `service` names what refused."""

    def __init__(self, kind: str, service: str, detail: str = ""):
        super().__init__(f"{service}: {kind}: {detail}"[:400])
        self.kind, self.service, self.detail = kind, service, detail


PATTERNS = [
    ("credits", r"credit balance is too low|insufficient[_ ]credits|exhausted balance|payment required|\b402\b|billing|quota exceeded|out of credits"),
    ("key", r"invalid x-api-key|authentication_error|invalid api key|\b401\b|unauthori[sz]ed|permission_error|key.*(revoked|disabled)"),
    ("network", r"connecterror|connecttimeout|apiconnectionerror|name or service not known|nodename nor servname|network is unreachable|temporary failure in name resolution|could not be reached|connection refused"),
    ("busy", r"overloaded|\b529\b|\b503\b|service unavailable|rate.?limit|\b429\b"),
    ("disk", r"no space left|enospc|errno 28"),
]


def kind_of(text: str) -> str:
    low = text.lower()
    return next((k for k, p in PATTERNS if re.search(p, low)), "")


def from_failures(tried: list[str]) -> Blocked | None:
    """Every route a model call took failed. If all failed for one outside reason, that reason is the blocker."""
    kinds = [kind_of(t) for t in tried]
    if not tried or not all(kinds):
        return None
    worst = next((k for k in ("credits", "key", "disk", "network", "busy") if k in kinds), kinds[0])
    service = " and ".join(dict.fromkeys(t.split(":")[0] for t in tried))
    return Blocked(worst, service, tried[0])


CARDS = {
    "credits": ("{service} has run out of credit", "The build is paused at this step; nothing finished so far is lost. Add credit to {service}, then press \"I've done it, carry on\". "
                "Anthropic: console.anthropic.com → Billing. OpenRouter: openrouter.ai → Credits."),
    "key": ("{service} refused the key", "The key in Settings was turned down (it may have been revoked or mistyped). Paste a working key in Settings, then carry on."),
    "network": ("No internet connection", "This step needs the internet and could not reach {service}. Check the Wi-Fi or network, then carry on. Everything done so far is kept."),
    "busy": ("{service} is busy right now", "The service is overloaded and asked us to wait. Carry on in a few minutes; everything done so far is kept."),
    "disk": ("The disk is full", "There is no room left to save the build. Free a few GB (System Settings → General → Storage), then carry on."),
    "budget": ("This project reached its spending limit", "Raise the limit to finish this step, or stop here and keep what is built."),
}


def card(b: Blocked) -> dict:
    title, body = CARDS.get(b.kind, ("{service} stopped this step", "Fix what the message says, then carry on."))
    options = [{"value": "go", "label": "I've done it, carry on"}, {"value": "pause", "label": "Pause the project"}]
    return {"title": title.format(service=b.service), "body": body.format(service=b.service) + (f"\n\nWhat it said: {b.detail[:200]}" if b.detail else ""), "options": options}


async def online() -> bool:
    """Free check that the internet and Anthropic are reachable (no model call, no charge)."""
    try:
        async with httpx.AsyncClient(timeout=6) as http:
            r = await http.get("https://api.anthropic.com/v1/models")
            return r.status_code in (200, 401, 403)
    except httpx.HTTPError:
        return False
