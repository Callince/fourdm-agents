"""Site Intermediate Representation: one versioned JSON document every adapter builds from."""
from __future__ import annotations

import re
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator

from . import library

TONES = Literal["base", "tint", "accent", "second", "deep"]


class Section(BaseModel):
    id: str
    type: str
    tone: TONES = "base"
    content: dict[str, Any] = Field(default_factory=dict)

    @field_validator("type")
    @classmethod
    def known(cls, value: str) -> str:
        if value not in library.SECTIONS:
            raise ValueError(f"unknown section {value}")
        return value


class Page(BaseModel):
    id: str
    path: str
    label: str
    title: str
    description: str
    keyword: str = ""
    purpose: str = ""
    schema_type: str = "WebPage"
    in_nav: bool = True
    noindex: bool = False
    sections: list[Section] = Field(default_factory=list)

    @field_validator("path")
    @classmethod
    def tidy(cls, value: str) -> str:
        bits = re.sub(r"[^a-z0-9/-]+", "-", value.lower()).strip("/-")
        return "/" if bits in ("", "home", "index") else f"/{bits}/"


class Asset(BaseModel):
    id: str
    shape: Literal["landscape", "portrait", "square"] = "landscape"
    brief: str = ""
    alt: str = ""
    origin: str = "pending"  # pending | upload | own-site | generated | cc0 | vector
    licence: str = ""
    source: str = ""
    media: dict[str, Any] = Field(default_factory=dict)  # responsive manifest, or {"svg": name}


class Site(BaseModel):
    version: int = 1
    brand: str
    tagline: str = ""
    url: str = ""
    locale: str = "en-IN"
    category: str = ""
    objective: str = ""
    region: str = "IN"
    phone: str = ""
    email: str = ""
    address: str = ""
    hours: str = ""
    social: list[str] = Field(default_factory=list)
    logo: str = ""
    notice: str = ""
    ga: str = ""
    form_endpoint: str = ""
    cta: dict[str, str] = Field(default_factory=dict)
    footer_line: str = ""
    direction: dict[str, Any] = Field(default_factory=dict)
    pages: list[Page] = Field(default_factory=list)
    assets: dict[str, Asset] = Field(default_factory=dict)
    bespoke_css: str = ""
    exact: dict[str, Any] = Field(default_factory=dict)  # set when the site is built from a supplied design, exactly
    typefaces: list[dict[str, Any]] = Field(default_factory=list)  # extra families the design uses

    def page(self, pid: str) -> Page | None:
        return next((p for p in self.pages if p.id == pid), None)

    def nav(self) -> list[Page]:
        return [p for p in self.pages if p.in_nav and p.path != "/" and not p.noindex]


def adopt_images(site: Site, content: Any) -> Any:
    """Replace image briefs in content with asset ids, registering each as a pending asset."""
    if isinstance(content, dict):
        if "brief" in content and "shape" in content:
            aid = f"a{len(site.assets) + 1}"
            while aid in site.assets:
                aid = f"a{int(aid[1:]) + 1}"
            site.assets[aid] = Asset(id=aid, **content)
            return aid
        return {k: adopt_images(site, v) for k, v in content.items()}
    if isinstance(content, list):
        return [adopt_images(site, v) for v in content]
    return content


def texts(content: Any, key: str = "") -> list[str]:
    """Every visible string in a section's content."""
    if isinstance(content, dict):
        return [t for k, v in content.items() if k not in ("href", "icon", "image", "image2", "image3", "art", "form", "html", "css")
                for t in texts(v, k)]
    if isinstance(content, list):
        return [t for v in content for t in texts(v, key)]
    return [content] if isinstance(content, str) else []


def site_text(site: Site) -> str:
    out = []
    for p in site.pages:
        out += [p.title, p.description]
        for s in p.sections:
            out += texts(s.content)
            if s.type == "bespoke":
                out.append(re.sub(r"<[^>]+>", " ", s.content.get("html", "")))
    return "\n".join(out)
