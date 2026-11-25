"""The app's own health: everything a build depends on outside its code, checked before work starts and repaired
where it can be, so a build never fails halfway because a part of the machine went missing.

Checked: the browser engines the checks run in, the Node tools (Figma readers, Shopify theme check, accessibility),
free disk space, and the model client. A missing browser engine is reinstalled with Playwright's own installer.
Anything that cannot be repaired here is reported in plain words, and the build waits instead of failing."""
from __future__ import annotations

import asyncio
import shutil
import sys
import time
from pathlib import Path

from . import config

ENGINES = ("chromium", "chromium-headless-shell", "firefox", "webkit")
NODE_TOOLS = ("figma_render.mjs", "figfile.mjs", "themecheck.mjs")
NODE_PACKAGES = ("react", "react-dom", "esbuild", "tailwindcss", "axe-core", "@shopify/theme-check-node")
MIN_FREE_GB = 2.0

_lock = asyncio.Lock()
_last: dict = {"at": 0.0, "problems": [], "repaired": []}


def engines_missing() -> list[str]:
    """Which browser engines Playwright expects but cannot find on disk."""
    cache = Path.home() / "Library" / "Caches" / "ms-playwright"
    if not cache.exists():
        return list(ENGINES)
    names = {p.name.split("-")[0] for p in cache.iterdir() if p.is_dir()}
    wanted = {"chromium": "chromium", "chromium-headless-shell": "chromium_headless_shell", "firefox": "firefox", "webkit": "webkit"}
    missing = [e for e, folder in wanted.items() if folder not in names]
    for folder in cache.iterdir():  # a folder can exist but be emptied by a clean-up
        if folder.is_dir() and not any(folder.iterdir()):
            missing += [e for e, f in wanted.items() if folder.name.startswith(f) and e not in missing]
    return missing


async def install_engines(which: list[str]) -> str:
    """Playwright's own installer, for this app's own Playwright version."""
    proc = await asyncio.create_subprocess_exec(sys.executable, "-m", "playwright", "install", *which, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT)
    out, _ = await asyncio.wait_for(proc.communicate(), 900)
    return "" if proc.returncode == 0 else out.decode()[-400:]


def node_problems() -> list[str]:
    tools = config.ROOT / "tools"
    out = []
    if not shutil.which("node"):
        out.append("Node.js is not installed, so Figma files and Shopify themes cannot be read")
    out += [f"tools/{t} is missing" for t in NODE_TOOLS if not (tools / t).exists()]
    out += [f"the Node package {p} is missing (run npm install in the tools folder)" for p in NODE_PACKAGES if not (tools / "node_modules" / p).exists()]
    return out


def free_gb() -> float:
    return shutil.disk_usage(config.DATA if config.DATA.exists() else Path.home()).free / 1e9


async def check(repair: bool = True) -> dict:
    """Look at everything; repair what can be repaired. Returns the problems still open."""
    async with _lock:
        problems, repaired = [], []
        missing = engines_missing()
        if missing and repair:
            if free_gb() < 1.0:
                problems.append(f"browser engines missing ({', '.join(missing)}), and there is not enough disk space to reinstall them")
            else:
                trouble = await install_engines(missing)
                if trouble:
                    problems.append(f"browser engines missing ({', '.join(missing)}) and could not be reinstalled: {trouble[-160:]}")
                else:
                    repaired.append(f"reinstalled browser engines: {', '.join(missing)}")
                    from . import browser
                    await browser.forget()
        elif missing:
            problems.append(f"browser engines missing: {', '.join(missing)}")
        problems += node_problems()
        gb = free_gb()
        if gb < MIN_FREE_GB:
            problems.append(f"only {gb:.1f} GB of disk space is free; builds need at least {MIN_FREE_GB:.0f} GB")
        try:
            from . import llm
            await llm._client().close()
        except Exception as err:  # noqa: BLE001
            problems.append(f"the model client cannot start: {type(err).__name__}: {str(err)[:160]}")
        _last.update({"at": time.time(), "problems": problems, "repaired": repaired})
        return dict(_last)


def last() -> dict:
    return dict(_last)


def environmental(err: BaseException) -> bool:
    """A failure that comes from the machine, not the work: the build should wait for a repair, not end."""
    text = f"{type(err).__name__}: {err}"
    return any(k in text for k in ("Executable doesn't exist", "playwright install", "No space left", "ENOSPC", "Errno 28", "Browser closed", "browserType.launch"))
