"""The Source Library. Everything read from a design, a document or a site is kept here, and every agent builds from it."""
from __future__ import annotations

import json
import secrets
import shutil
import time
from pathlib import Path

from . import store

KINDS = ("offer", "fact", "product", "people", "place", "texture", "rule", "color", "gradient", "font", "type", "spacing", "radius", "shadow", "button", "logo", "icon", "picture", "pattern", "page", "section", "copy", "contact", "link", "guideline", "component", "placeholder")


def source(job: str, kind: str, name: str, ref: str = "", stamp: str = "") -> str:
    """Start a source afresh. Reading the same thing again replaces what it gave before."""
    for old in store.q("SELECT id FROM sources WHERE job=? AND kind=? AND ref=?", job, kind, ref):
        store.x("DELETE FROM parts WHERE source=?", old["id"])
        store.x("DELETE FROM sources WHERE id=?", old["id"])
    sid = secrets.token_hex(5)
    store.x("INSERT INTO sources VALUES(?,?,?,?,?,?,?,?)", sid, job, kind, name[:120], ref[:400], stamp, "{}", time.time())
    return sid


def summary(sid: str, value: dict) -> None:
    store.x("UPDATE sources SET summary=? WHERE id=?", json.dumps(value), sid)


def put(sid: str, job: str, kind: str, name: str, value, file: str = "", uses: int = 1) -> int:
    i = store.x("INSERT INTO parts(source,job,kind,name,value,file,uses,at) VALUES(?,?,?,?,?,?,?,?)", sid, job, kind, str(name)[:160], json.dumps(value), file, int(uses), time.time())
    index(job, i, kind, name, value)
    return i


def index(job: str, part: int, kind: str, name, value) -> None:
    """Everything is findable by the words that describe it."""
    said = " ".join(str(v) for k, v in value.items() if k in ("text", "about", "subject", "use", "mood", "role", "page", "platform", "description")) if isinstance(value, dict) else str(value)
    store.x("DELETE FROM part_words WHERE rowid=?", part)
    store.x("INSERT INTO part_words(rowid,job,kind,words) VALUES(?,?,?,?)", part, job, kind, f"{name} {said}"[:4000])


def change(job: str, part: int, kind: str = "", name: str = "", **more) -> None:
    """What an agent learns about a part is written back to it."""
    row = get(job, part)
    if row:
        value = {**row["value"], **more} if isinstance(row["value"], dict) else more
        store.x("UPDATE parts SET kind=?, name=?, value=? WHERE id=?", kind or row["kind"], (name or row["name"])[:160], json.dumps(value), part)
        index(job, part, kind or row["kind"], name or row["name"], value)


def search(job: str, words: str, kinds: tuple = (), limit: int = 12) -> list[dict]:
    """The call any agent makes: describe what is needed, get the closest parts, best first."""
    import re
    terms = list(dict.fromkeys(re.findall(r"[a-z0-9]{3,}", words.lower())))[:24]
    if not terms:
        return []
    for old in store.q("SELECT * FROM parts WHERE job=? AND id NOT IN (SELECT rowid FROM part_words WHERE job=?)", job, job):  # saved before the index existed
        index(job, old["id"], old["kind"], old["name"], json.loads(old["value"]))
    rows = store.q("SELECT rowid, bm25(part_words) score FROM part_words WHERE part_words MATCH ? AND job=? ORDER BY score LIMIT 120", " OR ".join(f'"{t}"' for t in terms), job)
    out = []
    for r in rows:
        p = get(job, r["rowid"])
        if p and (not kinds or p["kind"] in kinds):
            out.append({**p, "score": -r["score"]})
    return out[:limit]


PICTURES = ("picture", "product", "people", "place", "texture")


def usable(p: dict) -> bool:
    """Rights decide. A part without a right to be used is only ever looked at."""
    v = p["value"] if isinstance(p["value"], dict) else {}
    rights = str(v.get("rights", "own"))
    return not v.get("refused") and (rights == "own" or rights.startswith("licensed"))


def pick(job: str, words: str, shape: str, used: set[int]) -> dict | None:
    """The best unused picture for a place in the design: what it shows, how good it is, and whether its shape fits."""
    ratio = {"landscape": 1.5, "portrait": 0.8, "square": 1.0}.get(shape, 1.5)
    pool = {p["id"]: {**p, "score": 0.0} for p in find(job, limit=1200) if p["kind"] in PICTURES and p["file"] and not p["file"].endswith(".svg") and usable(p) and p["id"] not in used}
    for hit in search(job, words, PICTURES, 60):
        if hit["id"] in pool:
            pool[hit["id"]]["score"] = min(10.0, hit["score"])
    best, top = None, -1.0
    for p in pool.values():
        v = p["value"]
        w, h = v.get("w") or 1200, v.get("h") or 900
        fit = 1 - min(1.0, abs((w / max(h, 1)) / ratio - 1) / 1.2)
        rank = p["score"] * 1.3 + (v.get("quality") or 50) / 22 + fit * 1.6 - (2.5 if v.get("words_on_it") else 0)
        if rank > top and (p["score"] > 0.4 or (v.get("quality") or 0) >= 62):
            best, top = p, rank
    return best


def get(job: str, part: int) -> dict | None:
    rows = store.q("SELECT * FROM parts WHERE job=? AND id=?", job, part)
    return {**rows[0], "value": json.loads(rows[0]["value"])} if rows else None


def find(job: str, kind: str = "", text: str = "", limit: int = 200) -> list[dict]:
    """What any agent may call: parts of one kind, or matching some words."""
    sql, args = "SELECT * FROM parts WHERE job=?", [job]
    if kind:
        sql += " AND kind=?"
        args.append(kind)
    if text:
        sql += " AND (name LIKE ? OR value LIKE ?)"
        args += [f"%{text}%"] * 2
    return [{**r, "value": json.loads(r["value"])} for r in store.q(sql + " ORDER BY uses DESC, id LIMIT ?", *args, limit)]


def sources(job: str) -> list[dict]:
    return [{**r, "summary": json.loads(r["summary"] or "{}"), "parts": {k["kind"]: k["n"] for k in store.q("SELECT kind, COUNT(*) n FROM parts WHERE source=? GROUP BY kind", r["id"])}} for r in store.q("SELECT * FROM sources WHERE job=? ORDER BY at", job)]


def save_tokens(sid: str, job: str, tk: dict) -> None:
    for c in tk.get("colors", []):
        put(sid, job, "color", c["value"], {"value": c["value"], "as": c.get("as", [])}, uses=c.get("uses", 1))
    for f in tk.get("families", []):
        put(sid, job, "font", f, {"family": f})
    for t in tk.get("type", []):
        put(sid, job, "type", f"{t['family']} {t['weight']} {t['size']}", t, uses=t.get("uses", 1))
    for kind, rows in (("radius", tk.get("radius", [])), ("spacing", tk.get("spacing", [])), ("gradient", tk.get("gradients", [])), ("shadow", tk.get("shadows", [])), ("button", tk.get("buttons", []))):
        for r in rows:
            put(sid, job, kind, str(r.get("value", r.get("background", kind))), r, uses=r.get("uses", 1))


def brief(job: str, limit: int = 8000) -> str:
    """The library in a form a prompt can carry."""
    if not sources(job):
        return ""
    line = lambda kind, n, show: ", ".join(show(p) for p in find(job, kind, limit=n))
    out = [f"COLOURS {line('color', 12, lambda p: p['name'] + ' x' + str(p['uses']))}", f"TYPEFACES {line('font', 6, lambda p: p['name'])}", f"TYPE SIZES {line('type', 10, lambda p: p['name'])}",
           f"CORNERS {line('radius', 5, lambda p: p['name'])} SPACING {line('spacing', 6, lambda p: p['name'])}", f"LOGOS {line('logo', 4, lambda p: '#' + str(p['id']) + ' ' + p['name'])}",
           f"PICTURES {line('picture', 24, lambda p: '#' + str(p['id']) + ' ' + p['name'][:40])}", "GUIDELINES " + json.dumps([p["value"] for p in find(job, "guideline", limit=4)], ensure_ascii=False)[:1800],
           "COPY " + " | ".join(p["name"] for p in find(job, "copy", limit=30))[:1500]]
    law = rules(job)
    if law:
        out.insert(0, "BRAND RULES, NEVER BROKEN " + json.dumps(law, ensure_ascii=False)[:2600])
    facts = [p["name"] for p in find(job, "fact", limit=14)]
    if facts:
        out.append("SEEN ONLINE, NOT YET CONFIRMED BY THE CLIENT: " + " | ".join(facts)[:700])
    offers = [p["name"] for p in find(job, "offer", limit=20)]
    if offers:
        out.append("PRODUCTS AND SERVICES " + ", ".join(offers)[:700])
    return "SOURCE LIBRARY (the client's own material: follow it before anything else)\n" + "\n".join(o for o in out if not o.endswith(" "))[:limit]


def rules(job: str) -> dict:
    """What the brand's own guidelines lay down, merged across documents. Empty when none were supplied."""
    out: dict = {}
    for p in find(job, "rule", limit=40):
        for k, v in (p["value"] or {}).items():
            if isinstance(v, list):
                out[k] = out.get(k, []) + [x for x in v if x not in out.get(k, [])]
            elif isinstance(v, dict):
                out[k] = {**v, **out.get(k, {})}
            elif v and not out.get(k):
                out[k] = v
    return out


def keep_file(job: str, path: Path, name: str) -> str:
    """Copy a file into the project's library folder. Returns its name there."""
    folder = store.job_dir(job) / "library"
    folder.mkdir(exist_ok=True)
    target = folder / f"{secrets.token_hex(4)}-{name[-60:]}"
    shutil.copy(path, target)
    return target.name
