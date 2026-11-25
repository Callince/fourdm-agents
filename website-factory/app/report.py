"""Release report: what was verified, what was assumed, what needs a person."""
from __future__ import annotations

import datetime as dt
import html
import json
from pathlib import Path

from . import legal, media, store

STATUS = {"pass": ("Passed", "#0a7d4b"), "fail": ("Failed", "#c2261d"), "warn": ("Note", "#8a5a00")}


def signoff_items(job: str, site) -> list[str]:
    facts, sector = store.memo_get(job, "facts") or {}, store.memo_get(job, "sector") or {}
    items = ["Every fact, price, offer and contact detail on the site is correct", "The brand name, logo and look feel right for us", "The privacy, terms and cookie wording has been reviewed by someone qualified"]
    if site.form_endpoint:
        items.append("A real enquiry was sent through the live form and arrived")
    else:
        items.append("We understand the form opens the visitor's email app until a delivery address is connected")
    if not facts.get("domain"):
        items.append("The placeholder web address will be replaced before launch")
    if any(a.origin == "generated" for a in site.assets.values()):
        items.append("AI-made pictures show our real products, people and premises fairly, or have been replaced with our own photographs" if site.objective != "commerce" else "AI-made product pictures have been replaced with photographs of the real products, or are clearly labelled as illustrations")
    for checks in sector.values():
        items += checks
    if getattr(site, "exact", None):
        left, kind = store.memo_get(job, "design_open") or {}, store.memo_get(job, "type") or {}
        items = [i for i in items if "look feel right" not in i]
        if left.get("unproven"):
            items.append(f"These statements in the design have evidence behind them, or will be changed before launch: {'; '.join(u[:60] for u in left['unproven'][:6])}" + (f" and {len(left['unproven']) - 6} more" if len(left["unproven"]) > 6 else ""))
        if left.get("dummy"):
            items.append(f"Placeholder text in the design will be replaced before launch ({len(left['dummy'])} lines, for example \"{left['dummy'][0][:50]}\")")
        if kind.get("missing"):
            items.append(f"We accept the stand-in for {', '.join(kind['missing'])}, or will supply the licensed font files")
        items.append("We own or have licensed every picture, logo and trademark in the design file")
        items.append("The phone layout, which the design does not draw, is approved")
        owned = [g for g in (store.memo_get(job, "gates") or {}).get("gates", []) if g["status"] == "warn" and g["detail"].startswith("Comes from the design")]
        if owned:
            items.append("We know these points come from the design itself and accept them: " + ", ".join(f"{g['name']} ({len(g['failures'])})" for g in owned))
    if any(g["name"] == "Statements" and g["status"] == "warn" for g in (store.memo_get(job, "gates") or {}).get("gates", [])):
        items.append("Someone read every line for accuracy, because the automatic fact audit did not run")
    items.append("A short keyboard and screen-reader pass was done on the main pages")
    return items


def write(job: str, folder: Path, site) -> Path:
    e = lambda v: html.escape(str(v))
    row, outcome = store.job(job), store.memo_get(job, "gates") or {"gates": [], "shots": {}, "green": False}
    from .stages import is_released
    released = is_released(job, site)
    strategy, direction, digest = (store.memo_get(job, k) or {} for k in ("strategy", "direction", "digest"))
    signed, history = store.memo_get(job, "signed") or {}, store.memo_get(job, "history") or []
    critiques = [c for c in (store.memo_get(job, f"critique:{n}") for n in range(3)) if c]
    variant = store.memo_get(job, "variant") or {}
    spend = store.q("SELECT agent, model, SUM(usd) usd, SUM(tin) tin, SUM(tout) tout, COUNT(*) n FROM spend WHERE job=? GROUP BY agent, model ORDER BY usd DESC", job)
    answers = [q for q in store.questions(job) if q["answered"]]
    gates = "".join(
        f'<tr><td><b>{e(g["name"])}</b></td><td><span class="pill" style="--c:{STATUS[g["status"]][1]}">{STATUS[g["status"]][0]}</span></td><td>{e(g["detail"])}'
        + ("<ul>" + "".join(f'<li>{e(f["page"])} {e(f["msg"])} <i>{e(f["owner"])}</i></li>' for f in g["failures"][:12]) + "</ul>" if g["failures"] else "") + "</td></tr>" for g in outcome["gates"])
    shots = "".join(f'<figure><img src="shots/{e(s["desktop"])}" alt="Desktop, {e(p)}" loading="lazy"><img class="m" src="shots/{e(s.get("mobile", s["desktop"]))}" alt="Mobile, {e(p)}" loading="lazy"><figcaption>{e(p)}</figcaption></figure>'
                    for p, s in outcome["shots"].items() if "desktop" in s)
    li = lambda rows: "".join(f"<li>{e(r)}</li>" for r in rows) or "<li>None</li>"
    score = critiques[-1]["scores"] if critiques else {}
    body = f"""<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Release report: {e(site.brand)}</title><style>
body{{font:16px/1.55 system-ui,sans-serif;color:#17202e;background:#f6f7fb;margin:0}}main{{max-width:1080px;margin:auto;padding:2.5rem 1.25rem 5rem}}h1{{font-size:2.4rem;line-height:1.1;margin:.2em 0}}h2{{margin:2.6rem 0 .8rem;font-size:1.35rem}}
section{{background:#fff;border-radius:14px;padding:1.2rem 1.4rem}}table{{width:100%;border-collapse:collapse}}td,th{{text-align:left;vertical-align:top;padding:.65rem .5rem;border-bottom:1px solid #e6e9f0}}td ul{{margin:.4rem 0 0;padding-left:1.1rem;font-size:.9rem;color:#54606f}}
.pill{{color:#fff;background:var(--c);border-radius:99px;padding:.15rem .7rem;font-size:.85rem;white-space:nowrap}}.banner{{padding:1.1rem 1.4rem;border-radius:14px;color:#fff;font-size:1.15rem;background:{'#0a7d4b' if released else '#26346b' if outcome['green'] else '#c2261d'}}}
.shots{{display:grid;gap:1.4rem}}figure{{margin:0;display:grid;grid-template-columns:1fr 190px;gap:.8rem;align-items:start}}figure img{{width:100%;max-height:620px;object-fit:cover;object-position:top;border-radius:10px;border:1px solid #e1e5ee}}figcaption{{grid-column:1/-1;color:#54606f}}
.sw{{display:flex;gap:.4rem}}.sw i{{width:3.2rem;height:3.2rem;border-radius:10px}}@media(max-width:700px){{figure{{grid-template-columns:1fr 34%}}td:nth-child(3){{min-width:12rem}}section{{overflow:auto}}}}</style></head><body><main>
<p>{dt.datetime.now():%d %B %Y}. Site version {site.version}. {e(row['tier'].title())} run.</p><h1>{e(site.brand)} release report</h1>
<p class="banner">{'Released. Signed off by ' + e(signed.get('by') or 'the client') + '.' if released else 'Every gate is green. Waiting for sign-off.' if outcome['green'] else 'Not released. Some gates are red.'}</p>
<h2>What was verified</h2><section><table>{gates}</table></section>
<h2>What needs a person</h2><section><ul>{li(signed.get('items') or signoff_items(job, site))}</ul></section>
<h2>What no machine can prove</h2><section><ul>{li(legal.REPORT_NOTES)}</ul></section>
<h2>Assumptions made</h2><section><ul>{li((row['state']).get('assumptions', []))}</ul></section>
<h2>Design direction</h2><section><p><b>{e(direction.get('name', ''))}.</b> {e(direction.get('idea', ''))}</p><p>{e(strategy.get('promise', ''))}</p><div class="sw">{''.join(f'<i style="background:{e(c)}" title="{e(k)} {e(c)}"></i>' for k, c in direction.get('palette', {}).items())}</div>
<p>Type: {e(direction.get('fonts', {}).get('display', ''))} with {e(direction.get('fonts', {}).get('text', ''))}. Corpus: {e(digest.get('studied', 0))} sites studied, {e(digest.get('skipped', 0))} skipped by robots.txt, terms, opt-out signals or bot protection.</p>
<p>{e(critiques[-1]['verdict']) if critiques else 'No model design review on this run.'}</p><p>{e(', '.join(f'{k.replace("_", " ")} {v}' for k, v in score.items()))}</p>
<p>{('Opening chosen: ' + e(variant['chosen']) + '. Also offered: ' + e(', '.join(v for v in variant['offered'] if v != variant['chosen']))) if variant else ''}</p></section>
<h2>Pages</h2><section class="shots">{shots}</section>
<h2>Repair rounds</h2><section><ul>{li(f"Round {h['attempt']}: {h['failures']} findings" + (f" in {', '.join(h['failed'])}" if h['failed'] else ', all green') for h in history)}</ul></section>
<h2>Licences</h2><section><table>{''.join(f"<tr><td>{e(r['asset'])}</td><td>{e(r['origin'])}</td><td>{e(r['licence'])}</td><td>{e(r['source'])}</td></tr>" for r in media.ledger(folder))}<tr><td>Fonts</td><td>Google Fonts</td><td>SIL Open Font Licence</td><td>{e(', '.join(direction.get('fonts', {}).values()))}</td></tr><tr><td>Icons</td><td>Lucide</td><td>ISC</td><td>lucide.dev</td></tr></table></section>
<h2>Decisions</h2><section><table>{''.join(f"<tr><td>{e(q['spec'].get('title', q['key']))}</td><td>{e(q['by'])}</td><td>{e(json.dumps(q['answer'], ensure_ascii=False)[:220])}</td></tr>" for q in answers)}</table></section>
<h2>Cost</h2><section><table>{''.join(f"<tr><td>{e(s['agent'])}</td><td>{e(s['model'])}</td><td>{s['n']} calls</td><td>${s['usd']:.4f}</td></tr>" for s in spend)}<tr><td><b>Total</b></td><td></td><td></td><td><b>${store.spent(job):.3f}</b></td></tr></table></section></main></body></html>"""
    path = folder / "report.html"
    path.write_text(body)
    return path
