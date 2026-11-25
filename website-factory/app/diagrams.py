"""Experience architecture pack: Mermaid source (diffable) plus an SVG sitemap drawn here."""
from __future__ import annotations

import html
import re


def _id(text: str) -> str:
    return re.sub(r"\W", "_", text) or "n"


def _label(text: str) -> str:
    return re.sub(r'["\[\]{}|<>]', "", str(text))[:70]


def pack(plan: dict) -> dict[str, str]:
    pages = plan["pages"]
    site = ["flowchart TD", '  home["Home"]'] + [f'  home --> {_id(p["id"])}["{_label(p["label"])}<br/>{p["path"]}"]' for p in pages if p["id"] != "home"]
    journeys = ["flowchart LR"]
    for n, j in enumerate(plan.get("journeys", [])):
        path = [str(x) for x in j.get("path", [])]
        journeys.append(f'  subgraph s{n}["{_label(j.get("segment", ""))}"]')
        chain = [f'e{n}(["{_label(j.get("entry", "search"))}"])'] + [f'p{n}_{i}["{_label(x)}"]' for i, x in enumerate(path)]
        journeys.append("    " + " --> ".join(chain))
        journeys.append(f'    p{n}_{max(0, len(path) - 1)} -. "risk: {_label(j.get("risk", ""))}" .-> r{n}{{{{"{_label(j.get("answer", ""))}"}}}}')
        journeys.append("  end")
    flows = ["flowchart TD"]
    for n, f in enumerate(plan.get("flows", [])):
        steps = [_label(s) for s in f.get("steps", [])]
        flows.append(f'  subgraph f{n}["{_label(f.get("name", ""))}"]')
        flows.append("    " + " --> ".join(f's{n}_{i}["{s}"]' for i, s in enumerate(steps)))
        for i, e in enumerate(f.get("edge", [])):
            flows.append(f'    s{n}_{max(0, len(steps) - 1)} -. edge .-> x{n}_{i}("{_label(e)}")')
        flows.append("  end")
    wires = []
    for p in pages:
        wires.append(f"## {p['label']} ({p['path']})\nPurpose: {p.get('purpose', '')}\nTarget phrase: {p.get('keyword', '')}\n")
        wires += [f"{i}. {s['type']} ({s.get('tone', 'base')}): {s.get('job', '')}" for i, s in enumerate(p["sections"], 1)]
        wires.append("")
    return {"sitemap.mmd": "\n".join(site), "journeys.mmd": "\n".join(journeys), "flows.mmd": "\n".join(flows), "page-plans.md": "\n".join(wires), "sitemap.svg": sitemap(plan)}


def sitemap(plan: dict) -> str:
    """Sitemap flowchart with each page's section stack, coloured through CSS classes in the app."""
    pages = plan["pages"]
    cols, w, gap = max(1, len(pages) - 1), 168, 22
    width = max(720, cols * (w + gap) + gap)
    tallest = max(len(p["sections"]) for p in pages[1:]) if len(pages) > 1 else 1
    home_h = 46 + len(pages[0]["sections"]) * 13
    height = home_h + 120 + tallest * 24 + 60
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" role="img" aria-label="Sitemap" font-family="inherit">']
    cx = width / 2
    out.append(f'<g class="sm-node"><rect class="sm-home" x="{cx - 110}" y="12" width="220" height="{home_h}" rx="14"/><text x="{cx}" y="40" text-anchor="middle" class="sm-t">Home</text>')
    for i, s in enumerate(pages[0]["sections"]):
        out.append(f'<rect class="sm-{s.get("tone", "base")}" x="{cx - 88}" y="{52 + i * 13}" width="176" height="9" rx="3"/>')
    out.append("</g>")
    start = (width - (cols * (w + gap) - gap)) / 2
    for i, p in enumerate(pages[1:]):
        x, y = start + i * (w + gap), home_h + 78
        out.append(f'<path class="sm-line" d="M{cx} {home_h + 12}C{cx} {home_h + 50} {x + w / 2} {home_h + 34} {x + w / 2} {y}"/>')
        out.append(f'<g class="sm-node"><rect class="sm-page" x="{x}" y="{y}" width="{w}" height="{58 + len(p["sections"]) * 24}" rx="14"/><text x="{x + 16}" y="{y + 28}" class="sm-t">{html.escape(p["label"][:18])}</text>')
        out.append(f'<text x="{x + 16}" y="{y + 45}" class="sm-p">{html.escape(p["path"][:24])}</text>')
        for k, s in enumerate(p["sections"]):
            out.append(f'<rect class="sm-{s.get("tone", "base")}" x="{x + 14}" y="{y + 56 + k * 24}" width="{w - 28}" height="18" rx="5"/><text x="{x + 22}" y="{y + 69 + k * 24}" class="sm-s sm-s-{s.get("tone", "base")}">{html.escape(s["type"])}</text>')
        out.append("</g>")
    return "".join(out) + "</svg>"
