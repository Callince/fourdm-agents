"""Release gates. Each returns machine-readable failures naming the page, the rule and the agent that owns the fix."""
from __future__ import annotations

import asyncio
import io
import json
import re
import shutil
import tempfile
from collections import Counter
from pathlib import Path
from urllib.parse import urldefrag, urljoin

import numpy as np
from bs4 import BeautifulSoup
from PIL import Image
from playwright.async_api import Error as BrowserError
from spellchecker import SpellChecker

from .. import browser, config, legal, research
from ..adapters import static
from ..sir import Site, site_text
from .serve import Server

WIDTHS = (320, 360, 375, 390, 414, 768, 1024, 1280, 1440, 1920)
BUDGET = {"html": 160_000, "css": 70_000, "js": 24_000, "font": 340_000, "image": 1_400_000}


def result(key: str, name: str, failures: list[dict], detail: str = "", score=None, status: str = "") -> dict:
    return {"gate": key, "name": name, "status": status or ("fail" if failures else "pass"), "detail": detail, "score": score, "failures": failures[:40]}


def fail(rule: str, owner: str, msg: str, page: str = "", **extra) -> dict:
    return {"rule": rule, "owner": owner, "msg": msg, "page": page, **extra}


def load_pages(root: Path) -> dict[str, BeautifulSoup]:
    out = {}
    for file in sorted(root.rglob("index.html")):
        rel = file.relative_to(root).parent.as_posix()
        out["/" if rel == "." else f"/{rel}/"] = BeautifulSoup(file.read_text(), "lxml")
    return out


# ---- static gates -------------------------------------------------------------------
def gate_build(root: Path, site: Site, pages: dict) -> dict:
    bad = [fail("missing-page", "Platform Engineer", f"{p.path} was not built", p.path) for p in site.pages if p.path not in pages]
    for path, soup in pages.items():
        ids = Counter(el["id"] for el in soup.select("[id]"))
        bad += [fail("duplicate-id", "Platform Engineer", f'id "{i}" used {n} times', path) for i, n in ids.items() if n > 1]
        for el in soup.find_all(string=re.compile(r"\{s\.|\{it\.|\{site\.|undefined|\bNone\b(?=\s*<)")):
            bad.append(fail("raw-template", "Platform Engineer", f"unrendered text: {str(el)[:60]}", path))
        for el in (soup.main or soup).find_all(string=re.compile(r"</?(p|br|ul|li|strong|em|div|span)\b[^>]*>")):
            if el.parent.name not in ("script", "style"):
                bad.append(fail("raw-markup", "Content Editor", f"markup shown as text: {str(el)[:60]}", path))
        for p in soup.select("p p, a a, button a, a button"):
            bad.append(fail("bad-nesting", "Platform Engineer", f"<{p.name}> nested illegally", path))
    return result("build", "Build", bad, f"{len(pages)} pages")


def gate_seo(root: Path, site: Site, pages: dict) -> dict:
    bad, titles, metas = [], Counter(), Counter()
    owner = "Tech-SEO Fixer"
    links: dict[str, set[str]] = {}
    for path, soup in pages.items():
        title = soup.title.get_text() if soup.title else ""
        meta = soup.find("meta", attrs={"name": "description"})
        description = meta["content"] if meta else ""
        titles[title] += 1
        metas[description] += 1
        if not 15 <= len(title) <= 65:
            bad.append(fail("title-length", owner, f"title is {len(title)} characters", path, actual=title))
        if not 60 <= len(description) <= 165:
            bad.append(fail("meta-length", owner, f"description is {len(description)} characters", path, actual=description))
        h1 = soup.find_all("h1")
        if len(h1) != 1:
            bad.append(fail("one-h1", owner, f"{len(h1)} H1 headings", path))
        last = 0
        for h in soup.select("main h1, main h2, main h3, main h4"):
            level = int(h.name[1])
            if level > last + 1:
                bad.append(fail("heading-order", owner, f"{h.name} follows h{last}: {h.get_text()[:40]}", path))
            last = level
        if not soup.select_one("link[rel=canonical][href]"):
            bad.append(fail("canonical", owner, "no canonical", path))
        if not soup.html.get("lang"):
            bad.append(fail("lang", owner, "no lang", path))
        for tag in ("og:title", "og:description", "og:image"):
            if not soup.find("meta", property=tag):
                bad.append(fail("social-card", owner, f"{tag} missing", path))
        ld = soup.find("script", type="application/ld+json")
        try:
            graph = json.loads(ld.string)["@graph"] if ld else []
            if not graph or any("@type" not in g for g in graph):
                bad.append(fail("structured-data", owner, "structured data incomplete", path))
        except (ValueError, KeyError, TypeError):
            bad.append(fail("structured-data", owner, "structured data does not parse", path))
        links[path] = set()
        for a in soup.select("a[href]"):
            href = urldefrag(a["href"])[0]
            if re.match(r"^(https?:|mailto:|tel:)", a["href"]) or not href:
                continue
            target = urljoin(path, href)
            links[path].add(target)
            if target not in pages:
                bad.append(fail("broken-link", owner, f"link to {target} goes nowhere", path))
            if not a.get_text(strip=True) and not a.find("img", alt=True) and not a.get("aria-label"):
                bad.append(fail("empty-link", owner, "link without a name", path))
    bad += [fail("duplicate-title", owner, f"{n} pages share: {t}") for t, n in titles.items() if n > 1]
    bad += [fail("duplicate-meta", owner, f"{n} pages share a description") for t, n in metas.items() if n > 1 and t]
    reached, queue = {"/"}, ["/"]
    while queue:
        for nxt in links.get(queue.pop(), ()):
            if nxt in pages and nxt not in reached:
                reached.add(nxt)
                queue.append(nxt)
    bad += [fail("orphan", owner, "no page links here", p) for p in pages if p not in reached]
    for file in ("sitemap.xml", "robots.txt", "404.html"):
        if not (root / file).exists():
            bad.append(fail("missing-file", owner, f"{file} missing"))
    return result("seo", "Technical SEO", bad, f"{sum(map(len, links.values()))} links checked")


def gate_media(root: Path, site: Site, pages: dict) -> dict:
    bad = []
    for path, soup in pages.items():
        for n, img in enumerate(soup.select("main img")):
            src = img.get("src", "")
            if not img.get("width") or not img.get("height"):
                bad.append(fail("image-size", "Tech-SEO Fixer", "no width/height", path, actual=src))
            if img.get("alt") is None or (not img["alt"].strip() and img.get("role") != "presentation" and not img.find_parent(attrs={"aria-hidden": "true"})):
                bad.append(fail("alt-missing", "Tech-SEO Fixer", "picture without alt text", path, actual=src))
            if not src.endswith((".webp", ".svg")):
                bad.append(fail("image-format", "Tech-SEO Fixer", "not WebP", path, actual=src))
            if img.get("fetchpriority") == "high" and img.get("loading") == "lazy":
                bad.append(fail("lcp-lazy", "Tech-SEO Fixer", "hero picture is lazy", path))
        for svg in soup.select("svg"):
            if not svg.get("viewbox") and not svg.get("viewBox"):
                bad.append(fail("svg-viewbox", "Vector Designer", "SVG without viewBox", path))
            if svg.get("aria-hidden") != "true" and svg.get("role") != "img":
                bad.append(fail("svg-name", "Vector Designer", "SVG neither named nor hidden", path))
    heavy = [f for f in root.rglob("*-480.webp") if f.stat().st_size > 140_000]
    bad += [fail("image-heavy", "Tech-SEO Fixer", f"{f.name} is {f.stat().st_size // 1024} KB at 480 px") for f in heavy]
    count = len(list(root.rglob("*.avif")))
    return result("media", "Media", bad, f"{count} AVIF files with WebP fallback" if count else "Vector artwork only")


def gate_content(root: Path, site: Site, pages: dict, facts_text: str, approved: set[str]) -> dict:
    bad, owner = [], "Content Editor"
    legal_paths = {p.path for p in site.pages if p.id in ("privacy", "terms", "accessibility", "credits")}
    spell = SpellChecker()
    allowed = {w.lower() for w in re.findall(r"[A-Za-z']+", facts_text)} | {w.lower() for w in re.findall(r"[A-Za-z']+", site.brand + " " + site.category)}
    words = Counter()
    from ..ops import signature_lines
    from ..sir import texts
    known = set(re.findall(r"\d+", facts_text.replace(",", "")))
    everywhere = [("", "", t) for t in (site.footer_line, site.tagline, site.cta.get("label", "")) if t]
    for p in site.pages:
        if p.path in legal_paths:
            continue
        lines = everywhere + [(p.path, "", p.title), (p.path, "", p.description)]
        everywhere = []
        for s in p.sections:
            lines += [(p.path, s.id, t) for t in (signature_lines(s) if s.type == "bespoke" else texts(s.content))]
            for item in (s.content.get("items") or []) if s.type == "stats" else []:
                if not set(re.findall(r"\d+", str(item.get("value", "")).replace(",", ""))) <= known:
                    bad.append(fail("unproven-stat", owner, f'figure not confirmed: "{item.get("value")} {item.get("label")}"', p.path, section=s.id))
        for where, sid, line in lines:
                at = dict(page=where, section=sid, line=line)
                if m := re.search(legal.PLACEHOLDER, line):
                    bad.append(fail("placeholder", owner, f'placeholder text "{m.group()}"', **at))
                if m := re.search(legal.BANNED_STYLE, line):
                    bad.append(fail("house-style", owner, f'house style bans "{m.group()}"', **at))
                if "—" in line or "!" in line:
                    bad.append(fail("punctuation", owner, "em dash or exclamation mark", **at))
                for claim in legal.claims(line, facts_text):
                    if claim["text"].lower() not in approved:
                        bad.append(fail("unproven-claim", owner, f'{claim["kind"]} not confirmed: "{claim["text"]}"', **at))
                for dark in legal.dark_patterns(line):
                    bad.append(fail("dark-pattern", owner, f'{dark["kind"]}: "{dark["text"]}"', **at))
                for w in re.findall(r"\b[a-z]{4,}\b", line):
                    words[w] += 1
    from ..humanlook import writing
    mine = [t for p in site.pages if p.path not in legal_paths for s in p.sections for t in (signature_lines(s) if s.type == "bespoke" else texts(s.content))]
    flagged = {f["line"] for f in bad}
    bad += [fail("house-style", owner, f"reads machine-made: {w['tell']}", line=w["line"]) for w in writing(mine) if w["line"] and w["line"] not in flagged][:10]
    unknown = [w for w in spell.unknown(words) if w not in allowed and not british(w, spell)]
    detail = f"{sum(words.values())} words"
    if unknown:
        detail += f"; unusual words for a human eye: {', '.join(sorted(unknown)[:12])}"
    return result("content", "Content and claims", bad, detail)


def british(word: str, spell: SpellChecker) -> bool:
    """Accept British forms the American dictionary rejects."""
    for a, b in (("our", "or"), ("ise", "ize"), ("ising", "izing"), ("ised", "ized"), ("isation", "ization"), ("yse", "yze"), ("ll", "l"), ("tre", "ter"), ("ogue", "og"), ("ence", "ense"), ("ae", "e")):
        if a in word and not spell.unknown([word.replace(a, b)]):
            return True
    return bool(re.search(r"(s|ed|ing|ly|less|ness|able)$", word)) and not spell.unknown([re.sub(r"(s|ed|ing|ly|less|ness|able)$", "", word)])


SECRETS = re.compile(r"(sk-ant-[\w-]{10}|sk-[A-Za-z0-9]{32,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{30}|-----BEGIN [A-Z ]*PRIVATE KEY|AIza[\w-]{30}|xox[bp]-[\w-]{10})")


def gate_security(root: Path, site: Site, pages: dict) -> dict:
    bad, owner = [], "Security Agent"
    heads = static.security_headers(site)
    for key in ("Content-Security-Policy", "Strict-Transport-Security", "X-Content-Type-Options", "Referrer-Policy", "Permissions-Policy"):
        if key not in heads:
            bad.append(fail("header", owner, f"{key} missing"))
    if "unsafe-inline" in re.search(r"script-src[^;]*", heads["Content-Security-Policy"]).group():
        bad.append(fail("csp", owner, "inline scripts allowed"))
    for path, soup in pages.items():
        for s in soup.find_all("script"):
            if s.get("type") != "application/ld+json" and not s.get("src"):
                bad.append(fail("inline-script", owner, "inline script", path))
        for el in soup.find_all(True):
            if any(a.startswith("on") for a in el.attrs):
                bad.append(fail("event-handler", owner, f"inline handler on <{el.name}>", path))
        for el in soup.select("a[href], form[action], img[src], script[src], iframe"):
            value = el.get("href") or el.get("src") or el.get("action") or ""
            if el.name == "iframe" or value.lower().startswith(("javascript:", "http:", "data:text")):
                bad.append(fail("unsafe-url", owner, f"{el.name}: {value[:60]}", path))
    for file in root.rglob("*"):
        if file.suffix in (".html", ".js", ".css", ".json") and (m := SECRETS.search(file.read_text(errors="ignore"))):
            bad.append(fail("secret", owner, f"possible secret in {file.name}: {m.group()[:8]}…"))
    return result("security", "Security", bad, f"{len(heads)} headers, no inline script")


def gate_privacy(root: Path, site: Site, pages: dict) -> dict:
    bad, owner = [], "Compliance Officer"
    third = re.compile(r"(?:src|href)=\"https?://(?!schema\.org)([^/\"]+)")
    for path, soup in pages.items():
        for el in soup.select("script[src], link[rel=stylesheet], img[src], source[srcset]"):
            url = el.get("src") or el.get("href") or ""
            if url.startswith("http"):
                bad.append(fail("third-party", owner, f"loads {url[:60]} before consent", path))
        if not any("privacy" in a["href"] for a in soup.select("footer a[href]")):
            bad.append(fail("privacy-link", owner, "no privacy link in the footer", path))
        for form in soup.find_all("form"):
            box = form.select_one("input[type=checkbox][name=consent]")
            if box is None or box.has_attr("checked") or not box.has_attr("required"):
                if form.get("method") != "dialog" and not (form.has_attr("data-fxform") and soup.select_one("dialog#fx-consent")):
                    bad.append(fail("consent", owner, "form needs an unticked, required consent box", path))
    _ = third
    return result("privacy", "Privacy", bad, "No cookies or trackers load before consent")


def gate_licence(job_dir: Path, site: Site) -> dict:
    from ..media import ledger
    rows = {r["asset"]: r for r in ledger(job_dir)}
    bad = [fail("no-licence", "Compliance Officer", f"{a.id} has no licence record") for a in site.assets.values() if a.media and a.id not in rows]
    return result("licence", "Licences", bad, f"{len(rows)} assets recorded")


def gate_budget(root: Path, pages: dict, exact: bool = False) -> dict:
    size = lambda pattern: sum(f.stat().st_size for f in root.rglob(pattern))
    weights = {"css": size("site.css"), "js": size("site.js"), "html": max((f.stat().st_size for f in root.rglob("index.html")), default=0)}
    home = pages.get("/")
    fonts = {u for u in (l["href"] for l in (home.select("link[as=font]") if home else []))}
    weights["font"] = sum((root / f).stat().st_size for f in fonts if (root / f).exists())
    bad = [fail("weight", "Code Optimiser Manager", f"{k} is {v // 1024} KB, budget {BUDGET[k] // 1024} KB") for k, v in weights.items() if v > BUDGET[k] * (4 if exact else 1)]
    return result("weight", "Code weight", bad, ", ".join(f"{k} {v // 1024} KB" for k, v in weights.items()))


# ---- browser gates ---------------------------------------------------------------------
def cut_short(failure: str | None) -> bool:
    """A load the browser itself abandoned (the test moved to the next page) is not a fault of the site."""
    return any(k in (failure or "") for k in ("ERR_ABORTED", "NS_BINDING_ABORTED", "cancelled", "canceled", "Load request cancelled"))


def loading_noise(text: str) -> bool:
    """A console line about a resource is only a fault when the server actually refused it."""
    return text.startswith("Failed to load resource") and not re.search(r"status of [45]\d\d", text)


async def really_missing(tab, urls: list[str]) -> list[str]:
    """Ask again for every file that failed to load. Only what is still missing is reported."""
    out = []
    for url in list(dict.fromkeys(urls))[:20]:
        try:
            r = await tab.request.get(url, timeout=8000)
            if r.status >= 400:
                out.append(url)
        except Exception:  # noqa: BLE001 - a second failure is a real one
            out.append(url)
    return out


PROBE = """() => {
  const out = [], vw = document.documentElement.clientWidth;
  const label = el => (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/)[0] : el.tagName.toLowerCase()) + ' "' + (el.textContent || '').trim().slice(0, 28) + '"';
  const section = el => el.closest('section')?.id || el.closest('header,footer')?.className || '';
  if (document.documentElement.scrollWidth > vw + 1) {
    let worst = null, by = 1;
    document.querySelectorAll('main *, header *, footer *').forEach(el => {
      if (el.closest('.strip, .track, .table')) return;
      const r = el.getBoundingClientRect();
      if (r.right - vw > by && r.width) { by = r.right - vw; worst = el; }
    });
    out.push({ rule: 'overflow', msg: 'page scrolls sideways' + (worst ? ' because of ' + label(worst) : ''), section: worst ? section(worst) : '' });
  }
  document.querySelectorAll('h1, h2, h3, h4, .btn, .lede, .tag').forEach(el => {
    if (el.closest('.strip, .track, .table, [aria-hidden=true]')) return;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return;
    if (!el.closest('.slide, [data-slide]') && (r.right > vw + 2 || r.left < -2)) out.push({ rule: 'clipped', msg: label(el) + ' runs off screen', section: section(el) });
    if (el.scrollWidth > el.clientWidth + 3 && getComputedStyle(el).overflow === 'hidden') out.push({ rule: 'clipped', msg: label(el) + ' is cut off', section: section(el) });
  });
  document.querySelectorAll('a[href], button, input:not([type=hidden]), select, textarea, summary').forEach(el => {
    if (el.closest('.trap, .skip') || el.classList.contains('skip')) return;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || getComputedStyle(el).visibility === 'hidden') return;
    const inline = getComputedStyle(el).display === 'inline' && el.closest('p, label, li p, dd');
    if (!inline && (r.width < 24 || r.height < 24)) out.push({ rule: 'tap-target', msg: label(el) + ' is ' + Math.round(r.width) + 'x' + Math.round(r.height), section: section(el) });
    if (el.matches('.btn.primary') && r.height < 43.5) out.push({ rule: 'tap-primary', msg: label(el) + ' is ' + Math.round(r.height) + ' px tall', section: section(el) });
  });
  return out;
}"""
OVERLAP = """() => {
  const out = [];
  document.querySelectorAll('section.s').forEach(s => {
    const els = [...s.querySelectorAll('h1, h2, h3, p, .btn, figcaption, dd')].filter(e => !e.closest('[aria-hidden=true], .track, .strip, details:not([open]) .a') && e.getBoundingClientRect().width);
    for (let i = 0; i < els.length; i++) for (let j = i + 1; j < Math.min(els.length, i + 14); j++) {
      if (els[i].contains(els[j]) || els[j].contains(els[i])) continue;
      const a = els[i].getBoundingClientRect(), b = els[j].getBoundingClientRect();
      const w = Math.min(a.right, b.right) - Math.max(a.left, b.left), h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (w > 8 && h > Math.min(a.height, b.height) * .35) out.push({ rule: 'overlap', msg: '"' + els[i].textContent.trim().slice(0, 24) + '" overlaps "' + els[j].textContent.trim().slice(0, 24) + '"', section: s.id });
    }
  });
  return out.slice(0, 6);
}"""


async def gate_responsive(server: Server, paths: list[str]) -> dict:
    bad = []

    async def one(path: str):
        async with browser.page(1440, 900, reduced_motion="reduce") as tab:
            await tab.goto(server.url + path, wait_until="load")
            await browser.settle(tab)
            for width in WIDTHS:
                await tab.set_viewport_size({"width": width, "height": 900})
                await tab.wait_for_timeout(110)
                for row in await tab.evaluate(PROBE):
                    bad.append(fail(row["rule"], "Layout Designer", row["msg"], path, section=row["section"], viewport=width))
                if width in (360, 1024, 1440):
                    for row in await tab.evaluate(OVERLAP):
                        bad.append(fail(row["rule"], "Layout Designer", row["msg"], path, section=row["section"], viewport=width))

    await asyncio.gather(*(one(p) for p in paths))
    return result("responsive", "Responsive", dedupe(bad), f"{len(paths)} pages at {len(WIDTHS)} widths")


def dedupe(rows: list[dict]) -> list[dict]:
    seen, out = {}, []
    for r in rows:
        key = (r["rule"], r["page"], r["msg"][:60])
        if key in seen:
            seen[key]["count"] = seen[key].get("count", 1) + 1
            continue
        seen[key] = r
        out.append(r)
    return out


async def gate_access(server: Server, paths: list[str]) -> dict:
    axe = (config.TOOLS / "node_modules/axe-core/axe.min.js").read_text()
    bad, checked = [], 0

    async def one(path: str, width: int):
        nonlocal checked
        async with browser.page(width, 900, reduced_motion="reduce", bypass_csp=True) as tab:
            await tab.goto(server.url + path, wait_until="load")
            await browser.settle(tab)
            await tab.evaluate(axe)
            found = await tab.evaluate("""async () => (await axe.run(document, { runOnly: ['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa'] }))
              .violations.flatMap(v => v.nodes.slice(0, 5).map(n => ({ rule: v.id, impact: v.impact, target: n.target.join(' ').slice(0, 120), msg: v.help, data: n.any?.[0]?.message?.slice(0, 160), section: (() => { try { return document.querySelector(n.target[0])?.closest('section')?.id || ''; } catch { return ''; } })() })))""")
            checked += 1
            for f in found:
                if f["impact"] in ("serious", "critical"):
                    bad.append(fail(f["rule"], "CSS Styling Director", f'{f["msg"]}: {f["target"]}. {f["data"] or ""}', path, viewport=width, selector=f["target"], section=f["section"]))

    await asyncio.gather(*(one(p, w) for p in paths for w in (390, 1440)))
    return result("access", "Accessibility", dedupe(bad), f"axe-core WCAG 2.2 AA, {checked} runs")


OVER = """() => [...document.querySelectorAll('.s-hero-cinema .copy :is(.eyebrow, h1, em, .lede, .btn.ghost), .tile:has(picture) :is(h3, p, .btn)')].filter(e => e.getClientRects().length && e.textContent.trim()).map((e, n) => {
  e.dataset.over = n; const r = e.getBoundingClientRect(), c = getComputedStyle(e), size = parseFloat(c.fontSize);
  return { n, x: r.x + scrollX, y: r.y + scrollY, w: r.width, h: r.height, color: c.color, large: size >= 24 || (size >= 18.6 && +c.fontWeight >= 700), text: e.textContent.trim().slice(0, 30), section: e.closest('section').id };
})"""


async def gate_over_pictures(server: Server, paths: list[str]) -> dict:
    """axe cannot judge text over photographs, so the pixels behind each line are measured with the text hidden."""
    bad, checked = [], 0
    for path in paths:
        for width in (390, 1440):
            async with browser.page(width, 900, reduced_motion="reduce") as tab:
                await tab.goto(server.url + path, wait_until="load")
                await browser.settle(tab)
                rows = await tab.evaluate(OVER)
                if not rows:
                    continue
                await tab.evaluate(
                    "document.querySelectorAll('[data-over]').forEach(e => { e.style.setProperty('transition', 'none'); e.style.setProperty('color', 'transparent', 'important'); e.style.setProperty('border-color', 'transparent', 'important'); e.querySelectorAll('*').forEach(x => x.style.setProperty('opacity', '0')); })")
                shot = Image.open(io.BytesIO(await tab.screenshot(full_page=True))).convert("RGB")
                for r in rows:
                    box = (max(0, int(r["x"])), max(0, int(r["y"])), min(shot.width, int(r["x"] + r["w"])), min(shot.height, int(r["y"] + r["h"])))
                    if box[2] - box[0] < 4 or box[3] - box[1] < 4:
                        continue
                    checked += 1
                    ratio = picture_contrast(np.asarray(shot.crop(box)), r["color"])
                    if ratio < (3.0 if r["large"] else 4.5):
                        bad.append(fail("picture-contrast", "CSS Styling Director", f'"{r["text"]}" over a picture is {ratio:.1f} to 1', path, section=r["section"], viewport=width))
    return result("overpic", "Text over pictures", dedupe(bad), f"{checked} text blocks measured" if checked else "No text sits over pictures")


def picture_contrast(pixels: np.ndarray, css_color: str) -> float:
    """Ratio against the least helpful tenth of the background, which is where reading fails first."""
    lum = lambda rgb: np.dot(np.where(rgb <= 0.03928, rgb / 12.92, ((rgb + 0.055) / 1.055) ** 2.4), [0.2126, 0.7152, 0.0722])
    nums = [float(v) for v in re.findall(r"[\d.]+", css_color)[:3]]
    if css_color.startswith("color("):
        nums = [v * 255 for v in [float(x) for x in re.findall(r"(?<![a-z])[\d.]+", css_color)][-3:]]
    fore = float(lum(np.array(nums) / 255))
    back = lum(pixels.reshape(-1, 3) / 255.0)
    worst = float(np.percentile(back, 90 if fore > back.mean() else 10))
    high, low = max(fore, worst), min(fore, worst)
    return (high + 0.05) / (low + 0.05)


async def gate_human(server: Server) -> dict:
    """Does the home page show the habits of a tool? A judgement, so it advises and never blocks."""
    from ..humanlook import PROBE as TELLS, measure
    async with browser.page(1440, 900, reduced_motion="reduce") as tab:
        await tab.goto(server.url + "/", wait_until="load")
        await browser.settle(tab)
        m = measure(await tab.evaluate(TELLS))
    rows = [fail("machine-look", "Design Jury", f"{t['tell']} ({t['points']} points)", "/", section=(t["sections"] or [""])[0]) for t in m["tells"]]
    return result("human", "Human touch", rows if m["score"] < 72 else [], f"{m['score']} of 100" + (f", mainly: {m['tells'][0]['tell']}" if m["tells"] else ", no machine habits found"), m["score"], status="warn" if m["score"] < 72 else "")


async def gate_flows_exact(server: Server, site: Site) -> dict:
    """A supplied design brings its own menu and forms, so the flows are found on the page: every page, the phone menu, and each form."""
    bad, steps, owner = [], 0, "QA Agent"
    async with browser.page(1440, 900, reduced_motion="reduce") as tab:
        errors: list[str] = []
        tab.on("pageerror", lambda e: errors.append(str(e)[:120]))
        failed: list[str] = []
        tab.on("requestfailed", lambda r: None if cut_short(r.failure) else failed.append(r.url))
        for p in site.pages:
            response = await tab.goto(server.url + p.path, wait_until="load")
            steps += 1
            if not response or response.status != 200:
                bad.append(fail("status", owner, f"answers {response.status if response else 'nothing'}", p.path))
            form = tab.locator("form[data-fxform]").first
            if await tab.locator("form[data-fxform]").count():
                for field in await form.locator(":is(input,textarea,select)").all():
                    kind, tag = await field.get_attribute("type"), await field.evaluate("e => e.tagName")
                    if not await field.is_visible() or kind == "file":
                        continue
                    if kind == "checkbox":
                        await field.check()
                    elif tag == "SELECT":
                        continue
                    else:
                        await field.fill({"email": "test@example.org", "tel": "+910000000000", "number": "3", "date": "2030-01-01"}.get(kind, "Test entry"))
                for pick in await form.locator("select").all():
                    if await pick.locator("option").count() > 1:
                        await pick.select_option(index=1)
                    else:
                        await pick.evaluate("e => e.required = false")
                await form.evaluate("f => f.requestSubmit()")
                steps += 1
                if not await tab.locator("#fx-consent[open]").count():
                    bad.append(fail("form-consent", owner, "the form does not ask for consent before sending", p.path))
        await tab.set_viewport_size({"width": 390, "height": 844})
        await tab.goto(server.url + "/", wait_until="load")
        if await tab.locator("[data-menu]").count():
            await tab.locator("[data-menu]").first.click()
            steps += 1
            if not await tab.locator("#fx-drop.open a").count():
                bad.append(fail("menu", owner, "the phone menu does not open", "/"))
        errors += [f"failed {u[-60:]}" for u in await really_missing(tab, failed)]
        bad += [fail("script-error", owner, e, "/") for e in dict.fromkeys(errors)]
    return result("flows", "User flows", bad, f"{steps} steps run")


async def gate_flows(server: Server, site: Site) -> dict:
    """The flows from the architecture pack, run as tests: navigation, calls to action, form states, keyboard."""
    bad, steps = [], 0
    owner = "QA Agent"
    async with browser.page(1440, 900, reduced_motion="reduce") as tab:
        errors: list[str] = []
        tab.on("pageerror", lambda e: errors.append(str(e)[:120]))
        tab.on("console", lambda m: errors.append(m.text[:140]) if m.type == "error" and not loading_noise(m.text) else None)
        failed: list[str] = []
        tab.on("requestfailed", lambda r: None if cut_short(r.failure) else failed.append(r.url))
        await tab.goto(server.url + "/", wait_until="load")
        hero = tab.locator("main section").first.locator(".btn.primary")
        if site.cta.get("label") and await hero.count():
            box = await hero.first.bounding_box()
            if not box or box["y"] + box["height"] > 900:
                bad.append(fail("cta-fold", "Form and CTA Designer", "primary action is below the first screen on desktop", "/"))
        for p in site.nav()[:6]:
            await tab.goto(server.url + "/", wait_until="load")
            await tab.locator(".nav ul").get_by_role("link", name=p.label, exact=True).first.click()
            await tab.wait_for_load_state()
            steps += 1
            if not tab.url.rstrip("/").endswith(p.path.rstrip("/")):
                bad.append(fail("nav", owner, f"{p.label} led to {tab.url}", "/"))
        for p in site.pages:
            response = await tab.goto(server.url + p.path, wait_until="load")
            steps += 1
            if response.status != 200:
                bad.append(fail("status", owner, f"HTTP {response.status}", p.path))
        if site.page("contact"):
            await tab.goto(server.url + "/contact/", wait_until="load")
            submit = tab.locator("form.form button[type=submit]").first
            if await submit.count():
                await submit.click()
                steps += 1
                if not await tab.locator("form .err:not(:empty)").count():
                    bad.append(fail("form-empty", owner, "empty form gave no error message", "/contact/"))
                email = tab.locator("form input[type=email]").first
                if await email.count():
                    await email.fill("not-an-email")
                    await email.blur()
                    if not await tab.locator("form [aria-invalid=true]").count():
                        bad.append(fail("form-email", owner, "bad email accepted", "/contact/"))
                for field in await tab.locator("form :is(input:not([name=website]),textarea,select):visible").all():
                    kind, tag = await field.get_attribute("type"), await field.evaluate("e => e.tagName")
                    if kind == "checkbox":
                        await field.check()
                    elif tag == "SELECT":
                        await field.select_option(index=1)
                    else:
                        await field.fill({"email": "test@example.org", "tel": "+910000000000", "number": "3", "date": "2030-01-01", "url": "https://example.org"}.get(kind, "Test entry"))
                await tab.evaluate("document.querySelector('form.form').dataset.mail = ''")
                await submit.click()
                await tab.wait_for_timeout(300)
                steps += 1
                endpoint = await tab.locator("form.form").first.get_attribute("data-endpoint")
                if not endpoint and not (await tab.locator("form .status").first.inner_text()).strip():
                    bad.append(fail("form-silent", owner, "form submit said nothing", "/contact/"))
        await tab.goto(server.url + "/", wait_until="load")
        await tab.keyboard.press("Tab")
        if "skip" not in (await tab.evaluate("document.activeElement.className") or ""):
            bad.append(fail("skip-link", owner, "first Tab stop is not the skip link", "/"))
        for _ in range(8):
            await tab.keyboard.press("Tab")
        ring = await tab.evaluate("(() => { const s = getComputedStyle(document.activeElement); return s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 2; })()")
        if not ring:
            bad.append(fail("focus-ring", "CSS Styling Director", "focused control has no visible outline", "/"))
        errors += [f"failed {u[-60:]}" for u in await really_missing(tab, failed)]
        bad += [fail("console", owner, e, "/") for e in dict.fromkeys(errors)]
    async with browser.page(390, 844, has_touch=True) as tab:
        await tab.goto(server.url + "/", wait_until="load")
        await tab.locator(".menu").click()
        steps += 1
        if not await tab.locator(".nav").is_visible():
            bad.append(fail("mobile-menu", owner, "menu does not open on a phone", "/"))
        await tab.keyboard.press("Escape")
        if await tab.locator(".nav").is_visible():
            bad.append(fail("mobile-menu", owner, "menu does not close with Escape", "/"))
    return result("flows", "User flows", bad, f"{steps} steps run")


async def gate_cta(server: Server, paths: list[str]) -> dict:
    bad, count = [], 0
    async with browser.page(1440, 900, reduced_motion="reduce") as tab:
        for path in paths:
            await tab.goto(server.url + path, wait_until="load")
            rows = await tab.evaluate("""() => [...document.querySelectorAll('main .btn, main [data-event=cta_primary]')].map(b => ({ t: b.textContent.trim(), e: b.dataset.event || '', h: b.getAttribute('href') || '', k: b.className }))""")
            count += len(rows)
            for r in rows:
                if not r["t"] or r["t"].lower() in ("click here", "read more here", "submit", "learn more"):
                    bad.append(fail("cta-name", "Form and CTA Designer", f'unclear label "{r["t"]}"', path))
                if not r["e"]:
                    bad.append(fail("cta-event", "Form and CTA Designer", f'"{r["t"]}" fires no event', path))
            if not any("primary" in r["k"] or r["e"] == "cta_primary" for r in rows) and not path.startswith(("/privacy", "/terms", "/accessibility", "/credits")):
                bad.append(fail("cta-none", "Form and CTA Designer", "page has no primary action", path))
    return result("cta", "Calls to action", bad, f"{count} checked")


async def gate_browsers(server: Server, paths: list[str]) -> dict:
    bad, ran = [], []
    for engine in ("webkit", "firefox"):
        try:
            async with browser.page(1280, 860, engine=engine, reduced_motion="reduce") as tab:
                errors: list[str] = []
                tab.on("pageerror", lambda e: errors.append(str(e)[:120]))
                for path in paths:
                    for width in (390, 1280):
                        await tab.set_viewport_size({"width": width, "height": 860})
                        await tab.goto(server.url + path, wait_until="load")
                        await browser.settle(tab)
                        for row in await tab.evaluate(PROBE):
                            if row["rule"] in ("overflow", "clipped"):
                                bad.append(fail(row["rule"], "Layout Designer", f"{engine}: {row['msg']}", path, section=row["section"], viewport=width))
                bad += [fail("script-error", "QA Agent", f"{engine}: {e}", paths[0]) for e in dict.fromkeys(errors)]
            ran.append(engine)
        except BrowserError as err:
            bad.append(fail("engine", "QA Agent", f"{engine} could not run: {str(err)[:100]}"))
        await browser.release(engine)
    return result("browsers", "Cross-browser", dedupe(bad), "Chromium, " + ", ".join(e.title() for e in ran))


async def gate_performance(server: Server, paths: list[str]) -> dict:
    """Lighthouse, mobile profile. One run at a time so runs do not disturb each other."""
    node = shutil.which("node") or "/usr/local/bin/node"
    cli = config.TOOLS / "node_modules/lighthouse/cli/index.js"
    chrome = (await browser.get()).browser_type.executable_path
    bad, rows = [], []
    for path in paths:
        best = None
        for _ in range(2):
            with tempfile.TemporaryDirectory() as tmp:
                out = Path(tmp) / "r.json"
                proc = await asyncio.create_subprocess_exec(
                    node, str(cli), server.url + path, "--quiet", "--output=json", f"--output-path={out}", "--only-categories=performance,best-practices",
                    "--form-factor=mobile", "--chrome-flags=--headless=new --no-sandbox --disable-gpu", env={"CHROME_PATH": chrome, "PATH": "/usr/local/bin:/usr/bin:/bin", "HOME": str(Path.home())},
                    stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE)
                try:
                    _, err = await asyncio.wait_for(proc.communicate(), 120)
                except asyncio.TimeoutError:
                    proc.kill()
                    continue
                if not out.exists():
                    best = best or {"error": err.decode()[-160:]}
                    continue
                data = json.loads(out.read_text())
                a = data["audits"]
                if data.get("runtimeError") or any("numericValue" not in a.get(k, {}) for k in ("largest-contentful-paint", "cumulative-layout-shift", "total-blocking-time", "first-contentful-paint", "total-byte-weight")):
                    best = best or {"error": str((data.get("runtimeError") or {}).get("message", "the page was not measured"))[:160]}
                    continue
                run = {"path": path, "score": round((data["categories"]["performance"]["score"] or 0) * 100), "lcp": round(a["largest-contentful-paint"]["numericValue"] / 1000, 2),
                       "cls": round(a["cumulative-layout-shift"]["numericValue"], 3), "tbt": round(a["total-blocking-time"]["numericValue"]), "fcp": round(a["first-contentful-paint"]["numericValue"] / 1000, 2),
                       "weight": round(a["total-byte-weight"]["numericValue"] / 1024)}
                if not best or "error" in best or run["score"] > best["score"]:
                    best = run
            if best and best.get("score", 0) >= 90 and best.get("lcp", 9) <= 2.5:
                break
        if not best or "error" in best:
            bad.append(fail("lighthouse", "Tech-SEO Fixer", f"Lighthouse could not run: {(best or {}).get('error', 'timeout')}", path))
            continue
        rows.append(best)
        if best["score"] < 90:
            bad.append(fail("score", "Tech-SEO Fixer", f"mobile score {best['score']}", path, **{"metrics": best}))
        if best["lcp"] > 2.5:
            bad.append(fail("lcp", "Tech-SEO Fixer", f"LCP {best['lcp']} s", path, metrics=best))
        if best["cls"] > 0.1:
            bad.append(fail("cls", "Tech-SEO Fixer", f"CLS {best['cls']}", path, metrics=best))
    score = min((r["score"] for r in rows), default=None)
    out = result("performance", "Performance (lab)", bad, "; ".join(f"{r['path']} {r['score']}, LCP {r['lcp']} s, CLS {r['cls']}" for r in rows), score)
    out["rows"] = rows
    return out


async def gate_original(shot: Path, corpus: list[dict]) -> dict:
    """Blocks a design whose first screen sits too close to any single reference."""
    files = [config.CORPUS / f"{r['host']}.jpg" for r in corpus if (config.CORPUS / f"{r['host']}.jpg").exists()]
    if not files or not shot.exists():
        return result("original", "Originality", [], "No reference screens were captured on this run", status="warn")

    def compare():
        mine = research.fingerprint(shot)
        return sorted(((research.similarity(mine, research.fingerprint(f)), f.stem) for f in files), reverse=True)

    scores = await asyncio.to_thread(compare)
    top, name = scores[0]
    bad = [fail("too-close", "CSS Styling Director", f"first screen is {top:.0%} similar to {name}", "/")] if top > 0.72 else []
    return result("original", "Originality", bad, f"Closest of {len(scores)} references: {name} at {top:.0%} (limit 72%)", round((1 - top) * 100))


async def capture(server: Server, out: Path, paths: list[str], full: bool = True) -> dict[str, dict[str, str]]:
    """Screens for the report, the reviewer and the originality gate."""
    out.mkdir(parents=True, exist_ok=True)
    shots: dict[str, dict[str, str]] = {}

    async def one(path: str, name: str, width: int, height: int):
        async with browser.page(width, height, reduced_motion="reduce") as tab:
            await tab.goto(server.url + path, wait_until="load")
            await browser.settle(tab)
            stem = (path.strip("/").replace("/", "-") or "home") + f"-{name}"
            first = await tab.screenshot(type="jpeg", quality=80, path=str(out / f"{stem}-top.jpg"))
            del first
            if full:
                await tab.screenshot(type="jpeg", quality=72, full_page=True, path=str(out / f"{stem}.jpg"))
                with Image.open(out / f"{stem}.jpg") as img:
                    if img.height > 9000:
                        img.crop((0, 0, img.width, 9000)).save(out / f"{stem}.jpg", quality=72)
            shots.setdefault(path, {})[name] = f"{stem}.jpg"

    await asyncio.gather(*(one(p, n, w, h) for p in paths for n, w, h in (("desktop", 1440, 900), ("tablet", 820, 1100), ("mobile", 390, 844))))
    return shots


def tiles(path: Path, out: Path, count: int = 3) -> list[Path]:
    """Cut a tall capture into readable pieces for the reviewer."""
    made = []
    with Image.open(path) as img:
        h = min(img.height, 8200)
        step = max(1, h // count)
        for n in range(count):
            piece = img.crop((0, n * step, img.width, min(h, (n + 1) * step)))
            target = out / f"{path.stem}-t{n}.jpg"
            piece.save(target, quality=78)
            made.append(target)
    return made


SEEN = """() => {
  const out = [];
  for (const el of document.querySelectorAll('main [data-reveal]')) {
    if (!el.getClientRects().length) continue;
    const style = getComputedStyle(el), child = el.firstElementChild ? getComputedStyle(el.firstElementChild) : style;
    const clipped = [style.clipPath, child.clipPath].some(c => /inset\\(.*(9\\d|100)%/.test(c));
    if (Number(style.opacity) < .98 || clipped) out.push([el.closest('[id]')?.id || '', 'content', (el.textContent || el.querySelector('img')?.alt || '').trim().slice(0, 50)]);
  }
  for (const img of document.querySelectorAll('main img')) if (!img.naturalWidth && img.getClientRects().length && !img.closest('[data-slide]')) out.push([img.closest('[id]')?.id || '', 'picture', img.alt.slice(0, 50)]);
  return out;
}"""


async def gate_seen(server: Server, paths: list[str]) -> dict:
    """Scroll each page the way a visitor does, with motion on, and confirm everything really appears."""
    bad, count = [], 0

    async def visit(width: int, height: int):
        nonlocal bad, count
        async with browser.page(width, height) as tab:
            for path in paths:
                await tab.goto(server.url + path, wait_until="load")
                total = await tab.evaluate("document.documentElement.scrollHeight")
                for y in range(0, total, int(height * .6)):
                    await tab.evaluate("y => scrollTo({top: y, behavior: 'instant'})", y)
                    await tab.wait_for_timeout(110)
                await tab.wait_for_timeout(1700)
                rows = await tab.evaluate(SEEN)
                count += 1
                bad += [fail("never-appears", "Motion Designer", f"{kind} never appears for a visitor: {what or 'unnamed'}", path, section=sid, viewport=width) for sid, kind, what in rows]

    await asyncio.gather(visit(1440, 900), visit(390, 844))
    return result("seen", "Seen as a visitor", dedupe(bad), f"{count} full scrolls with motion on")


_slow = asyncio.Lock()  # other engines and Lighthouse are shared, so two jobs take turns


async def guarded(key: str, name: str, make) -> dict:
    """A check that breaks is tried once more, then reported red. It never takes the build down with it."""
    for attempt in range(2):
        try:
            value = make()
            return await value if asyncio.iscoroutine(value) else value
        except asyncio.CancelledError:
            raise
        except Exception as err:  # any fault in a check is a red check, not a crash
            from .. import blockers
            if isinstance(err, blockers.Blocked):
                raise  # credits, key, network: the person is asked, the check is not marked red for it
            problem = f"{type(err).__name__}: {str(err)[:140]}"
    return result(key, name, [fail("check-error", "QA Agent", f"this check could not finish ({problem})")])


async def run_all(job_dir: Path, root: Path, site: Site, facts_text: str, approved: set[str], corpus: list[dict], on_gate, lighthouse_paths: int = 2,
                  engines: bool = True, extra: list[dict] | None = None, exact: bool = False) -> dict:
    """Every gate. Nothing is skipped quietly: a gate that cannot run reports itself as a failure or a warning."""
    pages = load_pages(root)
    out: list[dict] = []

    def keep(r: dict):
        out.append(r)
        on_gate(r)

    for gate, key, name in ((gate_build, "build", "Build"), (gate_seo, "seo", "Technical SEO"), (gate_media, "media", "Media"), (gate_security, "security", "Security"), (gate_privacy, "privacy", "Privacy")):
        keep(await guarded(key, name, lambda gate=gate: gate(root, site, pages)))
    keep(await guarded("content", "Content and claims", lambda: gate_content(root, site, pages, facts_text, approved)))
    for gate in extra or []:
        keep(gate)
    keep(await guarded("licence", "Licences", lambda: gate_licence(job_dir, site)))
    keep(await guarded("budget", "Code weight", lambda: gate_budget(root, pages, exact)))
    paths = list(pages)
    main_paths = [p.path for p in site.pages if p.id not in ("terms", "accessibility", "credits") and p.path in pages]
    with Server(root, static.security_headers(site)) as server:
        shots_dir = job_dir / "shots"
        shutil.rmtree(shots_dir, ignore_errors=True)
        shots, *rest = await asyncio.gather(capture(server, shots_dir, main_paths), guarded("responsive", "Responsive", lambda: gate_responsive(server, main_paths)),
                                            guarded("access", "Accessibility", lambda: gate_access(server, main_paths)), guarded("over", "Text over pictures", lambda: gate_over_pictures(server, main_paths)),
                                            guarded("flows", "User flows", lambda: gate_flows_exact(server, site) if exact else gate_flows(server, site)), guarded("cta", "Calls to action", lambda: gate_cta(server, paths)), guarded("seen", "Seen as a visitor", lambda: gate_seen(server, main_paths)), *([] if exact else [guarded("human", "Human touch", lambda: gate_human(server))]))
        for r in rest:
            keep(r)
        if not exact:
            keep(await guarded("original", "Originality", lambda: gate_original(shots_dir / "home-desktop-top.jpg", corpus)))
        async with _slow:
            if engines:
                keep(await guarded("browsers", "Cross-browser", lambda: gate_browsers(server, main_paths[:2] + (["/contact/"] if "/contact/" in main_paths[2:] else []))))
            keep(await guarded("performance", "Performance (lab)", lambda: gate_performance(server, main_paths[:lighthouse_paths])))
    return {"gates": out, "shots": shots, "green": all(g["status"] != "fail" for g in out), "text_words": len(site_text(site).split())}
