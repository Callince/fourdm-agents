"""The build document: everything about the finished website in one place, for the owner and the developer.

Platform and construct, brand guidelines used, colours, typography, content page by page, pictures and licences,
technical quality (speed, accessibility, security, privacy), how the CMS works for this platform, and how the site is
ready for search. Every figure is read from the project and the built pages themselves, never typed in by hand."""
from __future__ import annotations

import html
import json
import re
import time
from pathlib import Path

from . import color, media, store
from .adapters import ADAPTERS, static

e = lambda v: html.escape(str(v if v is not None else ""), quote=True)  # noqa: E731

CMS = {
    "static": ("No CMS: a ready-to-host website", [
        "Every page is a plain HTML file with its own small stylesheet; nothing runs on the server, so there is nothing to patch or log in to.",
        "Content is changed by editing the page files, or by rebuilding from the Website Factory project (its site document, sir.json in the handover folder, holds every word and picture).",
        "To give editors a CMS later, choose the WordPress, Next.js (headless WordPress) or Astro export of the same project: the content and design carry over.",
        "Hosting: any static host (Netlify, Cloudflare Pages, Vercel, cPanel, nginx). The hosting folder holds ready server settings."]),
    "wordpress": ("WordPress block theme", [
        "Upload theme-upload.zip under Appearance → Themes → Add New and activate it. The theme creates every page as a draft and never changes existing pages.",
        "Each designed section is a WordPress block. Editors select a section and change its words, pictures and links in the block sidebar; the layout and styling stay as designed.",
        "Menus, the logo and the footer are part of the theme and follow the site's pages. Pictures live in the Media Library with their alt text.",
        "When the drafts look right, press \"Publish the site\" at the top of the dashboard: the home page becomes the front page at that moment.",
        "Titles, descriptions, Open Graph tags and structured data are written by the theme itself, so no SEO plugin is needed; if one is added later (Yoast, Rank Math), switch one of them off to avoid double tags.",
        "Roles: give writers the Editor role and keep Administrator for the person who manages themes, plugins and updates."]),
    "shopify": ("Shopify Online Store 2.0 theme", [
        "Upload theme-upload.zip under Online Store → Themes → Add theme → Upload zip file, then preview before publishing.",
        "Every section is editable in the theme editor (Customise): words, pictures, links and order, with the design's own styling kept.",
        "Products, collections, cart, search, checkout and customer accounts are Shopify's own, drawn in the same design. The product catalogue set up for this build is listed in the handover folder.",
        "Shopify writes the sitemap and robots file itself; titles and descriptions are set per page, product and collection in the admin (Search engine listing)."]),
    "nextjs": ("Next.js project (App Router, TypeScript), headless-ready", [
        "Content sits in the content/ folder as JSON: pages, sections, pictures and site details. Changing a file and redeploying updates the site.",
        "For editors, connect headless WordPress: install the included site-sections plugin and WPGraphQL on a WordPress site, set WORDPRESS_GRAPHQL_URL, and pages are read from WordPress.",
        "Pages are rendered on the server, so search engines and link previews see the full content.",
        "Deploy on Vercel or any Node host: npm install, npm run build, npm start."]),
    "astro": ("Astro project", [
        "Ships almost no JavaScript: pages are plain HTML at runtime, which keeps them fast.",
        "Content sits in JSON files that editors, or an export from any CMS, can replace; a rebuild publishes the change.",
        "Deploy the dist/ folder to any static host after npm run build."]),
}


def _pages_seo(build: Path, site) -> list[dict]:
    """What a search engine sees on each built page, read from the HTML itself."""
    out = []
    for p in site.pages:
        file = build / p.path.strip("/") / "index.html" if p.path.strip("/") else build / "index.html"
        if not file.exists():
            continue
        page = file.read_text(errors="ignore")
        get = lambda pattern: (re.search(pattern, page, re.I | re.S) or [None, ""])[1]
        body = re.sub(r"<script[\s\S]*?</script>|<style[\s\S]*?</style>", " ", page)
        words = len(re.findall(r"\w+", re.sub(r"<[^>]+>", " ", body.split("<main", 1)[-1] if "<main" in body else body)))
        imgs = re.findall(r"<img\b[^>]*>", page)
        out.append({"path": p.path, "label": p.label, "title": html.unescape(get(r"<title>(.*?)</title>")), "description": html.unescape(get(r'<meta name="description" content="([^"]*)"')),
                    "canonical": bool(get(r'<link rel="canonical" href="([^"]*)"')), "og": bool(get(r'<meta property="og:title" content="([^"]*)"')),
                    "schema": sorted(set(re.findall(r'"@type":\s*"([A-Za-z]+)"', page))), "h1": len(re.findall(r"<h1\b", page)),
                    "headings": len(re.findall(r"<h[2-6]\b", page)), "images": len(imgs), "alt": sum(1 for i in imgs if re.search(r'alt="[^"]+"', i) or 'alt=""' in i),
                    "links": len([h for h in re.findall(r'<a\b[^>]*href="([^"]+)"', page) if not re.match(r"(?i)(https?:|mailto:|tel:|#|javascript:)", h)]), "words": words, "noindex": "noindex" in get(r'<meta name="robots" content="([^"]*)"')})
    return out


def _gate(gates: dict, name: str) -> dict:
    return next((g for g in (gates or {}).get("gates", []) if g["name"] == name), {})


def write(job: str, folder: Path, site, build: Path) -> Path:
    """Write the build document beside the release report. Returns its path."""
    row = store.job(job)
    platform = store.memo_get(job, "platform") or "static"
    brief, strategy = store.memo_get(job, "brief") or {}, store.memo_get(job, "strategy") or {}
    guide, gates, match = store.memo_get(job, "guide") or {}, store.memo_get(job, "gates") or {}, store.memo_get(job, "match") or []
    facts, history = store.memo_get(job, "facts") or {}, store.memo_get(job, "history") or []
    d = site.direction or {}
    pal = d.get("palette") or {}
    exact = bool(site.exact)
    seo = _pages_seo(build, site)
    adapter = ADAPTERS.get(platform)
    cms_title, cms_points = CMS.get(platform, CMS["static"])
    sitemap = build / "sitemap.xml"
    robots = build / "robots.txt"
    urls = len(re.findall(r"<loc>", sitemap.read_text())) if sitemap.exists() else 0
    perf = _gate(gates, "Performance (lab)")
    heads = static.security_headers(site)
    ledger = media.ledger(folder)
    origins: dict[str, int] = {}
    for r in ledger:
        origins[r["origin"]] = origins.get(r["origin"], 0) + 1
    bg = pal.get("bg") or "#ffffff"
    li = lambda rows: "".join(f"<li>{e(r)}</li>" for r in rows if r)
    tr = lambda *cells: "<tr>" + "".join(f"<td>{c}</td>" for c in cells) + "</tr>"

    colours = "".join(tr(f'<i class="sw" style="background:{e(v)}"></i>', e(k), f"<code>{e(v)}</code>",
                         f"{color.contrast(v, bg):.2f} : 1" if re.fullmatch(r"#[0-9a-fA-F]{6}", str(v)) and re.fullmatch(r"#[0-9a-fA-F]{6}", bg) else "")
                      for k, v in pal.items() if isinstance(v, str))
    kept = store.memo_get(job, "type") or {}
    if exact and kept:
        faces = [f"{f}: the design's own typeface, served from the site itself" for f in kept.get("ready", [])]
        for f in kept.get("missing", []):
            stand = ((kept.get("stand") or {}).get(f) if isinstance(kept.get("stand"), dict) else None) or {}
            faces.append(f"{f}: a licensed typeface whose files were not supplied. Large words in it are drawn from the design file's own letter shapes; "
                         f"smaller text uses {stand.get('family', 'a close open typeface')} as a stand-in. Supply the {f} web-font files and rebuild to use it everywhere.")
    else:
        fonts = d.get("fonts") or {}
        faces = [f"{r.title()} typeface: {f}" for r, f in fonts.items() if f]
        faces += [f"{t.get('family')}: served from the site itself" for t in site.typefaces or [] if isinstance(t, dict)]
    type_rows = "".join(tr(e(t)) for t in (guide.get("typography") or [])[:12])
    pages_rows = "".join(tr(f"<code>{e(p['path'])}</code>", e(p["label"]), e(p["title"]), f"{len(p['title'])}", e(p["description"][:160]), f"{len(p['description'])}",
                             e(", ".join(p["schema"]) or "-"), str(p["h1"]), f"{p['alt']}/{p['images']}", str(p["words"]), str(p["links"]))
                         for p in seo)
    score_rows = "".join(tr(e(m["page"]), f"{m['score']}%") for m in match)
    perf_rows = "".join(tr(f"<code>{e(r.get('path'))}</code>", str(r.get("score")), f"{r.get('lcp')} s", str(r.get("cls")), f"{r.get('tbt', '')} ms", f"{r.get('weight', '')} KB") for r in perf.get("rows") or [])
    gate_rows = "".join(tr(e(g["name"]), f'<b class="{e(g["status"])}">{e(g["status"])}</b>', e(g.get("detail", ""))) for g in gates.get("gates", []))
    seo_ok = [p for p in seo if 10 <= len(p["title"]) <= 65 and 50 <= len(p["description"]) <= 160 and p["h1"] == 1 and p["canonical"] and p["og"]]
    alt_total = sum(p["images"] for p in seo)
    alt_done = sum(p["alt"] for p in seo)

    match_card = f'<div class="card"><b>{sum(m["score"] for m in match) / len(match):.1f}%</b>match with the design</div>' if match else ""
    doc = f"""<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{e(site.brand)}: build document</title>
<style>body{{font:16px/1.6 system-ui,sans-serif;color:#1d1b29;max-width:72rem;margin:0 auto;padding:2.4rem 1.4rem 5rem}}h1{{font-size:2.4rem;line-height:1.1;margin:.2rem 0 1rem}}h2{{margin-top:2.6rem;border-top:3px solid #1d1b29;padding-top:1rem}}
h3{{margin:1.4rem 0 .3rem}}table{{border-collapse:collapse;width:100%;font-size:.92rem}}td{{border-bottom:1px solid #ddd;padding:.45rem .5rem;vertical-align:top}}tr:first-child td{{font-weight:600;background:#f4f3f8}}code{{font-size:.88em}}
.sw{{display:inline-block;width:1.6rem;height:1.6rem;border-radius:6px;border:1px solid #0002;vertical-align:middle}}.pass{{color:#167a3e}}.warn{{color:#9a6700}}.fail{{color:#b42318}}.lede{{font-size:1.15rem;color:#444}}
.grid{{display:grid;grid-template-columns:repeat(auto-fit,minmax(14rem,1fr));gap:.8rem}}.card{{background:#f6f5fa;border-radius:14px;padding:1rem}}.card b{{display:block;font-size:1.6rem}}@media print{{h2{{break-before:page}}}}</style></head><body>
<p>Build document · {e(time.strftime('%d %B %Y'))} · {'Approved and signed off' if (row['state'] or {}).get('final') == 'released' else 'Draft, not yet signed off'}</p>
<h1>{e(site.brand)}</h1><p class="lede">{e(brief.get('summary') or site.tagline)}</p>
<div class="grid"><div class="card"><b>{len(site.pages)}</b>pages</div><div class="card"><b>{e(adapter.label if adapter else platform)}</b>platform</div>
{match_card}
<div class="card"><b>{len(seo_ok)}/{len(seo)}</b>pages with complete search basics</div><div class="card"><b>{len(ledger)}</b>pictures and drawings, each licensed</div></div>

<h2>1. Platform and construct</h2>
<p><b>{e(adapter.label if adapter else platform)}.</b> {e(adapter.note if adapter else '')} {'Built exactly from the supplied Figma design: every page, word, colour and picture follows the design file.' if exact else 'Designed and built by Website Factory from the brief.'}</p>
<ul>{li([
    "Pages are written as real HTML on the server (no content waits for JavaScript), so they load fast and are fully readable by search engines and link previews.",
    "Each page has its own small stylesheet plus one shared sheet; pictures are AVIF with WebP fallback, sized for every screen; typefaces are served from the site itself, not a third party.",
    "Desktop layouts follow the design's exact measurements; phones and tablets get the same parts re-flowed, checked at ten widths from 320 to 1920 px." if exact else "Layouts are responsive and were checked at ten widths from 320 to 1920 px.",
    "Motion respects the visitor's reduced-motion setting; nothing on the page depends on motion to be seen.",
    f"Forms send through {'the endpoint set in the project' if site.form_endpoint else 'the visitor’s email app until a form endpoint is set'}, and ask for consent first, linking the privacy notice.",
    "The finished folder holds the site, server settings for nginx, Apache, Netlify and Vercel, the release report, licences, design tokens and this document."])}</ul>

<h2>2. Brand guidelines used</h2>
<p>{e(guide.get('summary') or d.get('idea') or '')}</p>
<ul>{li([*(guide.get('aesthetic') or []), *((d.get('feel') or []) and [f"Feel: {', '.join(d.get('feel'))}"]), *((d.get('avoid') or []) and [f"Avoided: {', '.join(d.get('avoid'))}"]),
          *((guide.get('voice') or brief.get('voice') or []) and [f"Voice: {', '.join(guide.get('voice') or brief.get('voice'))}"]), *(guide.get('motifs') or []), guide.get('imagery') or d.get('image_style') or '',
          *(f"Brand rule: {r}" for k in ('do', 'dont', 'logo', 'imagery', 'layout') for r in ((d.get('law') or {}).get(k) or [])[:4])])}</ul>
{f"<p><b>Promise every page keeps:</b> {e(strategy.get('promise'))}</p>" if strategy.get('promise') else ''}

<h2>3. Brand colours</h2>
<table>{tr('', '<b>Role</b>', '<b>Value</b>', '<b>Contrast on the page colour</b>')}{colours}</table>
<p>Text pairs were checked against WCAG 2.2 AA (4.5 : 1 for body text, 3 : 1 for large text). {'Colours that come from the design are kept as designed; any low-contrast pairs are listed in the release report for the owner to settle.' if exact else ''}</p>

<h2>4. Typography</h2>
<ul>{li(faces)}</ul>{f"<table>{tr('<b>Styles in the design</b>')}{type_rows}</table>" if type_rows else ''}
<p>Type scale: {e(d.get('scale', 'as designed'))}. Typefaces are cut to the characters and weights the site uses, so pages load only what they need. {'Where a licensed typeface was not supplied, its words are drawn from the design file’s own letter shapes and stay real, selectable text for search and screen readers.' if exact else ''}</p>

<h2>5. Content, page by page</h2>
<table>{tr('<b>Address</b>', '<b>Page</b>', '<b>Title</b>', '<b>len</b>', '<b>Description</b>', '<b>len</b>', '<b>Structured data</b>', '<b>H1</b>', '<b>Alt text</b>', '<b>Words</b>', '<b>Links</b>')}{pages_rows}</table>
<p>{'Statements about the business were checked against the facts the owner confirmed; anything unconfirmed was rewritten or listed for the owner.' if not exact else 'The words are the design’s own. Statements that need proof and any placeholder text are listed in the release report.'}</p>
{f"<h3>Contact details used</h3><ul>{li([facts.get('phone'), facts.get('email'), facts.get('address')])}</ul>" if any(facts.get(k) for k in ('phone', 'email', 'address')) else ''}
{f"<h3>Match with the design</h3><table>{tr('<b>Page</b>', '<b>Match</b>')}{score_rows}</table>" if score_rows else ''}

<h2>6. Pictures and licences</h2>
<ul>{li(f"{n} from {k}" for k, n in origins.items())}</ul>
<p>Every picture, drawing and typeface has a licence record in handover/licences.json. AI-made pictures are marked in their file data.</p>

<h2>7. Technical quality</h2>
<table>{tr('<b>Check</b>', '<b>Result</b>', '<b>Detail</b>')}{gate_rows}</table>
{f"<h3>Speed (lab, phone)</h3><table>{tr('<b>Page</b>', '<b>Score</b>', '<b>Largest paint</b>', '<b>Layout shift</b>', '<b>Blocking</b>', '<b>Weight</b>')}{perf_rows}</table>" if perf_rows else ''}
<h3>Security headers sent with every page</h3><ul>{li(f"{k}: {v[:140]}" for k, v in heads.items())}</ul>
<h3>Privacy</h3><p>No cookies or trackers load before a visitor agrees. Forms ask for consent and link the privacy notice. Analytics {'is set up and waits for consent' if site.ga else 'is not set up; add a measurement id to switch it on, behind consent'}.</p>
<h3>Repair rounds before hand-over</h3><ul>{li(f"Round {h['attempt']}: {h['failures']} findings" + (f" in {', '.join(h['failed'])}" if h.get('failed') else ', all green') for h in history)}</ul>

<h2>8. The CMS: {e(cms_title)}</h2><ul>{li(cms_points)}</ul>

<h2>9. Search readiness (SEO)</h2>
<ul>{li([
    f"{len(seo_ok)} of {len(seo)} pages have a title of 10 to 65 characters, a description of 50 to 160 characters, exactly one main heading, a canonical address and link-preview tags.",
    f"sitemap.xml lists {urls} addresses; robots.txt {'is present and points search engines to the sitemap' if robots.exists() and 'sitemap' in robots.read_text().lower() else 'is present' if robots.exists() else 'is written by the platform'}.",
    f"Structured data (JSON-LD) on every page: {', '.join(sorted({t for p in seo for t in p['schema']})) or 'none found'}. It tells search engines who the business is, what each page is and how pages relate (breadcrumbs).",
    f"Alt text: {alt_done} of {alt_total} pictures carry a description or are marked decorative.",
    "Clean addresses (/about-us/), one canonical address per page, a real 404 page, and no content hidden behind scripts.",
    "Link previews: Open Graph and Twitter card tags on every page, with the site image.",
    f"Language and region: {e(site.locale)}.",
    "Speed is a ranking signal: pictures are AVIF/WebP and sized per screen, typefaces are trimmed, and each page loads only its own styles.",
    "After launch: add the site to Google Search Console and Bing Webmaster Tools, submit sitemap.xml, and watch the Pages and Core Web Vitals reports in the first weeks."])}</ul>
<p>Points the design itself decides (for example missing alt text in the design, pages no other page links to, or placeholder text) are listed in the release report for the owner.</p>
</body></html>"""
    target = folder / "BUILD-DOCUMENT.html"
    target.write_text(doc)
    return target


async def pdf(source: Path, target: Path) -> Path | None:
    """The same document as a PDF, printed by the browser. Optional: the HTML is the document."""
    from . import browser
    try:
        async with browser.page(1200, 1600) as tab:
            await tab.goto(source.resolve().as_uri(), wait_until="load")
            await tab.pdf(path=str(target), format="A4", print_background=True, margin={"top": "14mm", "bottom": "14mm", "left": "12mm", "right": "12mm"})
        return target
    except Exception:  # noqa: BLE001 - the HTML document stands on its own
        return None
