"""Makes every line break where the design breaks it. Two copies of a typeface rarely have identical widths, so spacing is tuned to the design's own measure."""
from __future__ import annotations

from .. import browser
from .decode import everything

MEASURE = """async jobs => {
  await document.fonts.ready;
  const out = {};
  const lines = el => {
    const r = document.createRange(), rows = [], boxes = [], walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) { if (walk.currentNode.parentElement.closest('.sr')) continue; r.selectNodeContents(walk.currentNode); boxes.push(...r.getClientRects()); }
    for (const b of boxes) {
      if (b.width < .5) continue;
      const mid = (b.top + b.bottom) / 2, row = rows.find(x => Math.abs(x.mid - mid) < Math.max(4, b.height * .45));
      if (row) { row.l = Math.min(row.l, b.left); row.r = Math.max(row.r, b.right); } else rows.push({ mid, l: b.left, r: b.right });
    }
    return { count: rows.length, wide: Math.max(0, ...rows.map(x => x.r - x.l)) };
  };
  for (const j of jobs) {
    const el = document.querySelector(`[data-n="${CSS.escape(j.id)}"]`);
    if (!el) continue;
    const size = parseFloat(getComputedStyle(el).fontSize);
    let best = null;
    const trial = (em, slack = 0) => {
      el.style.setProperty('letter-spacing', `${j.ls + em}em`, 'important');
      if (j.box) el.style.width = `${j.box + 1.2 + slack}px`;
      const m = lines(el);
      const cost = (m.count === j.lines ? 0 : 1000 * Math.abs(m.count - j.lines)) + Math.abs(m.wide - j.ink) + Math.abs(em) * 4 + slack * .05;
      if (!best || cost < best.cost) best = { cost, em, slack, count: m.count, wide: m.wide };
      return m;
    };
    const first = trial(0);
    if (first.count === j.lines && Math.abs(first.wide - j.ink) < 1.2) { el.style.letterSpacing = ''; el.style.width = ''; continue; }
    for (const slack of j.box ? [0, 4, 10] : [0]) for (let em = -0.12; em <= 0.1201; em += 0.01) trial(em, slack);
    const near = best.em, room = best.slack;
    for (let em = near - 0.009; em <= near + 0.0091; em += 0.0015) trial(em, room);
    el.style.letterSpacing = ''; el.style.width = '';
    out[j.id] = { slack: best.slack, em: Math.round(best.em * 10000) / 10000, ok: best.count === j.lines, off: Math.round(best.wide - j.ink) };
  }
  return out;
}"""


async def tune(url: str, page: dict) -> dict[str, dict]:
    """Letter-spacing per text so its lines match the design. Run on a marked draft at the design's own width."""
    jobs = []
    for n in everything(page):
        if n["t"] != "text" or not n.get("ink") or n["ink"][2] < 2:
            continue
        t = n["text"]
        lh = t["lh"] or t["size"] * 1.2
        exact = t.get("fig_lines")  # from the design file itself: no estimate needed
        lines = len(exact) if exact else max(1, round(n["h"] / lh))
        ink = max(l["w"] for l in exact) if exact else n["ink"][2]
        jobs.append({"id": n["id"], "ls": (t.get("ls") or 0) / t["size"], "lines": lines, "ink": ink, "box": n["w"] if t["auto"] != "WIDTH_AND_HEIGHT" else 0})
    async with browser.page(round(page["w"]), 1000, reduced_motion="reduce") as tab:
        await tab.goto(url, wait_until="load")
        await tab.add_style_tag(content="html{scrollbar-width:none}*{transition:none!important}")
        return await tab.evaluate(MEASURE, jobs)
