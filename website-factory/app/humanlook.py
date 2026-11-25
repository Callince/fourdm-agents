"""Measures the habits that make a page look machine-made: sameness, safe symmetry, stock devices and even-toned writing."""
from __future__ import annotations

import re
import statistics

PROBE = """() => {
  const secs = [...document.querySelectorAll('main > section, main .fx .band')].filter(s => s.getBoundingClientRect().height > 80);
  const vw = innerWidth;
  const box = e => e.getBoundingClientRect();
  return secs.map(s => {
    const r = box(s);
    const heads = [...s.querySelectorAll('h1,h2,h3')].filter(h => box(h).width);
    const first = heads[0];
    const before = first && first.previousElementSibling, after = first && first.nextElementSibling;
    const eyebrow = Boolean(before && before.textContent.trim().length < 40 && parseFloat(getComputedStyle(before).fontSize) < 18 && before.tagName === 'P');
    const lede = Boolean(after && after.tagName === 'P');
    const groups = [...s.querySelectorAll('ul,ol,div')].map(g => [...g.children].filter(c => box(c).width > 120 && box(c).height > 90)).filter(c => c.length >= 3);
    const equal = groups.filter(c => { const w = c.map(x => box(x).width), h = c.map(x => box(x).height), k = c.map(x => [...x.children].map(y => y.tagName).join()); return Math.max(...w) - Math.min(...w) < 6 && Math.max(...h) - Math.min(...h) < 90 && new Set(k).size === 1 && Math.abs(box(c[0]).top - box(c[1]).top) < 6; }).length;
    const icons = [...s.querySelectorAll('svg')].filter(v => { const b = box(v), p = v.parentElement && getComputedStyle(v.parentElement); return b.width > 14 && b.width < 44 && p && p.backgroundColor !== 'rgba(0, 0, 0, 0)' && parseFloat(p.borderRadius) > 3; }).length;
    const texts = [...s.querySelectorAll('h1,h2,h3,p,li')].filter(t => box(t).width && t.textContent.trim().length > 12);
    const pics = [...s.querySelectorAll('img, .art, svg')].map(box).filter(b => b.width > 140 && b.height > 100);
    const bleed = pics.some(b => b.left <= 2 || b.right >= vw - 2) || [...s.querySelectorAll('*')].some(e => { const b = box(e), p = getComputedStyle(e).position; return (p === 'absolute' || p === 'relative') && b.width > 60 && (b.top < r.top - 6 || b.bottom > r.bottom + 6); });
    const overlap = texts.some(t => pics.some(p => { const b = box(t); return b.left < p.right && b.right > p.left && b.top < p.bottom && b.bottom > p.top && b.width < vw * .9; }));
    return { id: s.id, h: r.height, eyebrow, lede, equal, icons, center: texts.length ? texts.filter(t => getComputedStyle(t).textAlign === 'center').length / texts.length : 0, lefts: [...new Set(texts.map(t => Math.round(box(t).left / 24)))].length,
      sizes: heads.map(h => parseFloat(getComputedStyle(h).fontSize)), ratios: pics.map(b => Math.round(b.width / b.height * 5) / 5), bleed, overlap, buttons: s.querySelectorAll('.btn, [data-event=cta_primary]').length, words: s.innerText.split(/\\s+/).length,
      bg: getComputedStyle(s).backgroundColor };
  });
}"""
STOCK = [(r"\bnot (just|only|merely)\b[^.]{3,70}\b(but|it'?s)\b", "the 'not just X but Y' turn"), (r"\b\w+, \w+,? and \w+\.", "lists of three"), (r"\bwhere \w+ meets \w+\b", "'where X meets Y'"), (r"\b(more than just|redefin\w+|reimagin\w+|crafted with|thoughtfully|curated|effortless\w*|timeless|bespoke solutions?|tailored to|designed to|ensur\w+ that|at the heart of|journey|experience the|discover the|your trusted|passion for|committed to|dedicated to|world of|elevat\w+|vibrant|bustling|rich tapestry|stands? as|in every (bite|drop|stitch|detail))\b", "stock phrases")]


def measure(rows: list[dict]) -> dict:
    """Score out of 100, with each tell named and the sections that show it."""
    tells: list[dict] = []
    cost = 0.0

    def tell(name: str, points: float, where: list[str]):
        nonlocal cost
        if points > 0.4:
            cost += points
            tells.append({"tell": name, "points": round(points, 1), "sections": where[:6]})
    n = max(len(rows), 1)
    body = rows[1:] or rows
    trio = [r for r in body if r["eyebrow"] and r["lede"]]
    tell("most sections open the same way: small label, heading, sentence", min(18, max(0, len(trio) - 1) * 4.5), [r["id"] for r in trio])
    grids = [r for r in rows if r["equal"]]
    tell("rows of identical cards", min(18, sum(r["equal"] for r in grids) * 5 - 4), [r["id"] for r in grids])
    icons = [r for r in rows if r["icons"] >= 3]
    tell("icons in little tinted boxes", min(10, len(icons) * 5), [r["id"] for r in icons])
    centred = [r for r in body if r["center"] > 0.8 and r["words"] > 8]
    tell("centred text again and again", min(10, max(0, len(centred) - 1) * 4), [r["id"] for r in centred])
    heights = [r["h"] for r in body]
    if len(heights) >= 4:
        spread = statistics.pstdev(heights) / max(statistics.mean(heights), 1)
        tell("every section is about as tall as the next", max(0, (0.3 - spread) * 30), [])
    sizes = [s for r in rows for s in r["sizes"]]
    if sizes:
        tell("timid type: the largest heading is not much larger than the rest", max(0, (3.0 - max(sizes) / max(min(sizes), 12)) * 6), [])
    flat = [r for r in rows if not r["bleed"] and not r["overlap"]]
    tell("nothing leaves its box: no bleeds, no overlaps", max(0, (len(flat) / n - 0.55) * 26), [r["id"] for r in flat])
    ratios = {x for r in rows for x in r["ratios"]}
    tell("all pictures share one shape", 6 if ratios and len(ratios) < 3 else 0, [])
    narrow = [r for r in body if r["lefts"] <= 1 and r["words"] > 14]
    tell("everything hangs from one left edge", min(8, max(0, len(narrow) - 2) * 2), [r["id"] for r in narrow])
    pairs = [r for r in rows if r["buttons"] == 2]
    tell("the same two buttons side by side, over and over", min(8, max(0, len(pairs) - 1) * 3), [r["id"] for r in pairs])
    return {"score": round(max(0, 100 - cost)), "tells": sorted(tells, key=lambda t: -t["points"])}


def writing(lines: list[str]) -> list[dict]:
    """The same for words: phrases machines reach for, and sentences that are all one length."""
    out = []
    for line in lines:
        for pattern, name in STOCK:
            m = re.search(pattern, line, re.I)
            if m and name != "lists of three":
                out.append({"line": line, "tell": f"{name}: \"{m.group()[:50]}\""})
                break
    triples = [x for x in lines if re.search(STOCK[1][0], x)]
    out += [{"line": x, "tell": "another list of three"} for x in triples[2:]]
    lengths = [len(s.split()) for x in lines for s in re.split(r"(?<=[.!?])\s+", x) if len(s.split()) > 2]
    if len(lengths) > 12 and statistics.pstdev(lengths) < 3.2:
        out.append({"line": "", "tell": "sentences are nearly all the same length"})
    return out
