"""Platform adapters. Each turns the SIR and a verified build into something a client can host."""
from __future__ import annotations

import shutil
from dataclasses import dataclass
from pathlib import Path
from typing import Awaitable, Callable

from ..sir import Site
from . import astro, nextjs, shopify, wordpress


@dataclass(frozen=True)
class Adapter:
    key: str
    label: str
    note: str
    export: Callable[[Site, Path, Path], Awaitable[None]] | None
    locked: str = ""


async def copy_static(site: Site, build: Path, out: Path) -> None:
    shutil.copytree(build, out, dirs_exist_ok=True)


ADAPTERS = {a.key: a for a in (
    Adapter("static", "Ready-to-host website", "Plain files for Netlify, Cloudflare, Vercel or any server. Fastest pages.", copy_static),
    Adapter("nextjs", "Next.js project", "TypeScript, server components, headless WordPress ready.", nextjs.export),
    Adapter("astro", "Astro project", "Almost no JavaScript. Strong for content and search.", astro.export),
    Adapter("wordpress", "WordPress block theme", "Your team edits each section in the block editor.", wordpress.export),
    Adapter("shopify", "Shopify store", "An editable Online Store theme with products, cart and checkout.", shopify.export),
    Adapter("wagtail", "Django + Wagtail", "Editorial sites and institutions.", None, "Planned. Not in this version."),
    Adapter("react", "React (Vite)", "Client-side rendering.", None, "Not offered: content rendered in the browser is weak for search. Choose Next.js or Astro."),
)}
