"""Paths, constants and settings for the Website Factory."""
from __future__ import annotations

import json
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = Path(os.environ.get("WF_DATA", ROOT / "data"))
JOBS = DATA / "jobs"
CORPUS = DATA / "corpus"
FONTS = DATA / "fonts"
WEB = ROOT / "web"
TOOLS = ROOT / "tools"
DB = DATA / "factory.db"
SETTINGS_FILE = DATA / "settings.json"
SHARED_KEYS = Path.home() / ".config/fourdm/connectors.json"

PORT = int(os.environ.get("PORT", "5090"))
CRAWLER_UA = (
    "Mozilla/5.0 (compatible; WebsiteFactoryResearch/1.0; design-pattern research; honours robots.txt)"
)
CRAWLER_TOKEN = "WebsiteFactoryResearch"
CORPUS_DAYS = 90

for folder in (DATA, JOBS, CORPUS, FONTS):
    folder.mkdir(parents=True, exist_ok=True)

KEY_NAMES = ("anthropic_key", "openrouter_key", "fal_key", "figma_token")

DEFAULTS = {
    "budget_usd": 2.5,
    "autopilot_seconds": 45,
    "provider": "anthropic",
    # Role -> model. The build document asks for Opus on strategy and review,
    # Sonnet on generation and Haiku on bulk checks.
    "models": {
        "director": "anthropic/claude-opus-5-5",
        "maker": "anthropic/claude-sonnet-5-5",
        "bulk": "anthropic/claude-haiku-5-5",
        "reviewer": "anthropic/claude-opus-5-5",
    },
    "openrouter_fallback": True,
}


def _read(path: Path) -> dict:
    try:
        return json.loads(path.read_text())
    except (OSError, ValueError):
        return {}


def settings() -> dict:
    """Saved settings over defaults. Secrets are resolved separately by `secret`."""
    saved = _read(SETTINGS_FILE)
    merged = {**DEFAULTS, **{k: v for k, v in saved.items() if k not in KEY_NAMES}}
    merged["models"] = {**DEFAULTS["models"], **saved.get("models", {})}
    return merged


def save_settings(patch: dict) -> None:
    saved = _read(SETTINGS_FILE)
    for key, value in patch.items():
        if key in KEY_NAMES and value == "":
            saved.pop(key, None)
        else:
            saved[key] = value
    SETTINGS_FILE.touch(mode=0o600, exist_ok=True)
    SETTINGS_FILE.write_text(json.dumps(saved, indent=1))
    SETTINGS_FILE.chmod(0o600)


ENV_NAMES = {"anthropic_key": "ANTHROPIC_API_KEY", "openrouter_key": "OPENROUTER_API_KEY", "fal_key": "FAL_KEY", "figma_token": "FIGMA_TOKEN"}


def secret(name: str) -> str:
    """App setting first, then the store shared by the other fourdm apps, then the environment (.env)."""
    return (_read(SETTINGS_FILE).get(name) or _read(SHARED_KEYS).get(name) or os.environ.get(ENV_NAMES.get(name, ""), "")).strip()


def secret_status() -> dict:
    own, shared = _read(SETTINGS_FILE), _read(SHARED_KEYS)
    out = {}
    for name in KEY_NAMES:
        source = "app" if own.get(name) else "shared" if shared.get(name) else "env" if os.environ.get(ENV_NAMES.get(name, "")) else ""
        value = secret(name)
        out[name] = {"set": bool(value), "source": source, "tail": value[-4:] if value else ""}
    return out
