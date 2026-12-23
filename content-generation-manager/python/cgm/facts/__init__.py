"""The fact table: every checkable figure the brand's own pages state, with where it was read.

fact_table  builds it from the crawl cache (and stores it beside the cache).
fact_pick   the facts nearest each output's subject, for the writer.
fact_check  every checkable figure in a written text, looked up in the table and in the brief: a figure found in
            neither is reported, with its sentence. Nothing here asks a model anything.

A "checkable figure" is one a reader could hold the brand to: a price, a percentage, a weight or pack size, a ratio, a
year, a large count. Small plain numbers and kitchen measures (two minutes, 3 steps, a cup, 200 ml) are not claims
about the brand and are left alone.
"""
import json
import os
import re

from cgm.textstats import md_to_text, sentences, words
from cgm.util import log

_NUM = r"\d[\d,]*(?:\.\d+)?"
_RX = [
    ("price", re.compile(r"(?:₹|rs\.?|inr|\$|usd|€|£)\s*(" + _NUM + r")(?:\s*/-)?|(" + _NUM + r")\s*(?:/-|rupees|rs\b)", re.I)),
    ("percent", re.compile(r"(" + _NUM + r")\s*(?:%|per\s?cent\b|percent\b)", re.I)),
    ("ratio", re.compile(r"\b(\d{1,3})\s*[:/]\s*(\d{1,3})\b(?!\s*(?:am|pm)\b)")),
    ("weight", re.compile(r"(" + _NUM + r")\s*(?:kg|kgs|g|gm|gms|grams?|mg|lbs?|oz)\b", re.I)),
    ("count", re.compile(r"(" + _NUM + r")\s*(?:\+\s*)?(?:million|billion|lakh|lakhs|crore|crores|thousand|acres|hectares|countries|cities|states|stores|outlets|farmers|customers|employees|years|packs?|sachets?|varieties|estates)\b", re.I)),
    ("year", re.compile(r"\b((?:18|19|20)\d{2})\b")),
    ("big", re.compile(r"(?<![\d.,:/-])(\d{3,}(?:,\d{3})*(?:\.\d+)?)(?![\d:/-]|\s*(?:ml|°|degrees|words|characters))", re.I)),
]
_STOP = set("is are was were has have with from of for the and in to it that this on at by as be our we you your".split())


def _n(s):
    s = str(s).replace(",", "")
    try:
        f = float(s)
        return ("%d" % f) if f == int(f) else ("%s" % f).rstrip("0").rstrip(".")
    except ValueError:
        return s


def figures(text):
    """→ [(kind, key, start, end)] where key is the normalised figure, e.g. 'price:234', 'ratio:80:20', 'weight:200'."""
    out, taken = [], []
    for kind, rx in _RX:
        for m in rx.finditer(text or ""):
            if any(a < m.end() and m.start() < b for a, b in taken):
                continue
            g = [x for x in m.groups() if x]
            if not g:
                continue
            if kind == "ratio":
                a, b = int(g[0]), int(g[1])
                if a + b not in (100, 10) and not (a <= 20 and b <= 20 and a != b):     # 80:20, 60:40, 7:3 — not a date or a time
                    continue
                key = "ratio:%d:%d" % (a, b)
            elif kind == "big":
                key = "num:" + _n(g[0])
            else:
                key = "%s:%s" % (kind, _n(g[0]))
            taken.append((m.start(), m.end()))
            out.append((kind, key, m.start(), m.end()))
    return sorted(out, key=lambda t: t[2])


def _loose(key):
    """A figure also counts as supported when the same number appears under another kind (Rs. 500 ↔ 'above 500')."""
    return key.split(":", 1)[1]


def _pages(cache_dir, keys):
    pages = []
    for key in keys:
        path = os.path.join(str(cache_dir or ""), "%s.json" % key)
        if not os.path.isfile(path):
            continue
        try:
            with open(path, "r", encoding="utf-8") as f:
                d = json.load(f)
        except Exception:
            continue
        for p in (d.get("pages") or []) if isinstance(d, dict) else []:
            if isinstance(p, dict) and (p.get("text") or "").strip():
                pages.append(p)
    return pages


def fact_table(inp):
    inp = inp or {}
    keys = [str(k) for k in (inp.get("keys") or ["brand", "brand-editorial"]) if k]
    pages = _pages(inp.get("cache_dir"), keys)
    numbers, facts, seen = {}, [], set()
    for p in pages:
        url = p.get("url") or ""
        text = "%s. %s. %s" % (p.get("title") or "", p.get("meta_description") or "", p.get("text") or "")
        for kind, key, a, b in figures(text):
            numbers.setdefault(key, url)
        for pr in p.get("prices") or []:
            if isinstance(pr, dict) and pr.get("value") is not None:
                numbers.setdefault("price:" + _n(pr["value"]), url)
        for s in sentences(p.get("text") or ""):
            s = " ".join(s.split())
            w = words(s)
            if not 7 <= len(w) <= 45:
                continue
            fg = figures(s)
            if not fg or sum(1 for x in w if x.lower() in _STOP) < 3:      # running prose, not a menu or a product grid
                continue
            if len(set(x.lower() for x in w)) < 0.6 * len(w):
                continue
            raw = [x for x in s.split() if x[:1].isalpha()]
            if sum(1 for x in raw if x[:1].isupper()) > 0.45 * len(raw) or sum(1 for x in raw if len(x) > 2 and x.isupper()) > 2:
                continue                                    # a menu, a product grid or a banner, not a statement
            k = re.sub(r"\W+", " ", s.lower())[:60]
            if k in seen:
                continue
            seen.add(k)
            facts.append({"id": "F%03d" % (len(facts) + 1), "text": s[:320], "figures": sorted(set(x[1] for x in fg)), "url": url, "page_kind": p.get("kind") or ""})
            if len(facts) >= 600:
                break
    table = {"keys": keys, "pages": len(pages), "facts": facts, "numbers": numbers}
    if inp.get("cache_dir") and pages and inp.get("store", True):
        try:
            with open(os.path.join(str(inp["cache_dir"]), "facts.json"), "w", encoding="utf-8") as f:
                json.dump(table, f)
        except Exception as e:
            log("fact_table: could not store the table (%s)" % type(e).__name__)
    log("fact_table: %d fact sentence(s) and %d distinct figure(s) from %d page(s)" % (len(facts), len(numbers), len(pages)))
    return {"pages": len(pages), "facts": len(facts), "figures": len(numbers), "sample": facts[:5]}


def _table(inp):
    path = os.path.join(str(inp.get("cache_dir") or ""), "facts.json")
    if not inp.get("rebuild") and os.path.isfile(path):
        try:
            newest = max([os.path.getmtime(os.path.join(str(inp["cache_dir"]), "%s.json" % k)) for k in ("brand", "brand-editorial") if os.path.isfile(os.path.join(str(inp["cache_dir"]), "%s.json" % k))] + [0])
            if os.path.getmtime(path) >= newest:
                with open(path, "r", encoding="utf-8") as f:
                    return json.load(f)
        except Exception:
            pass
    fact_table({"cache_dir": inp.get("cache_dir"), "keys": inp.get("keys")})
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {"facts": [], "numbers": {}, "pages": 0}


def fact_pick(inp):
    """The fact sentences nearest each subject. → {"facts": {idx: [{id, text, url}]}, "total": n}"""
    inp = inp or {}
    t = _table(inp)
    facts = t.get("facts") or []
    queries = [q for q in (inp.get("queries") or []) if isinstance(q, dict)]
    n = max(1, min(20, int(inp.get("n") or 10)))
    out = {}
    if not facts or not queries:
        return {"facts": out, "total": len(facts), "figures": len(t.get("numbers") or {})}
    from sklearn.feature_extraction.text import TfidfVectorizer
    from sklearn.metrics.pairwise import cosine_similarity
    vec = TfidfVectorizer(stop_words="english", ngram_range=(1, 2), sublinear_tf=True)
    m = vec.fit_transform([f["text"] for f in facts])
    used = {}
    for q in queries:
        sims = cosine_similarity(vec.transform([str(q.get("text") or "")]), m)[0]
        # a fact already given to two outputs is passed over while fresher ones fit, so outputs do not all lean on the same lines
        order = sorted(range(len(facts)), key=lambda j: -(sims[j] - 0.08 * used.get(j, 0)))
        pick = [j for j in order if sims[j] > 0.03][:n]
        for j in pick:
            used[j] = used.get(j, 0) + 1
        out[str(q.get("idx"))] = [{"id": facts[j]["id"], "text": facts[j]["text"], "url": facts[j]["url"]} for j in pick]
    return {"facts": out, "total": len(facts), "figures": len(t.get("numbers") or {})}


def fact_check(inp):
    """Every checkable figure in `text`, looked up in the brand's fact table and in `allowed_text` (the brief, the
    uploaded documents, the plan). → {"checked": n, "supported": n, "unsupported": [{figure, kind, sentence}], "table": bool}"""
    inp = inp or {}
    t = _table(inp)
    known = set(t.get("numbers") or {})
    for kind, key, a, b in figures(str(inp.get("allowed_text") or "")):
        known.add(key)
    loose = set(_loose(k) for k in known)
    plain = md_to_text(inp.get("text") or "")
    plain = re.sub(r"https?://\S+", " ", plain)
    this_year = int(inp.get("year") or 0)
    unsupported, checked, seen = [], 0, set()
    for s in sentences(plain):
        for kind, key, a, b in figures(s):
            if kind == "year" and this_year and abs(int(key.split(":")[1]) - this_year) <= 1:
                continue                                    # "in 2026" is the date of writing, not a claim
            checked += 1
            if key in known or _loose(key) in loose:
                continue
            if key in seen:
                continue
            seen.add(key)
            unsupported.append({"figure": s[a:b].strip(), "kind": kind, "sentence": " ".join(s.split())[:300]})
    return {"checked": checked, "supported": checked - len(unsupported), "unsupported": unsupported[:25], "table": bool(known), "table_figures": len(t.get("numbers") or {})}


COMMANDS = {"fact_table": fact_table, "fact_pick": fact_pick, "fact_check": fact_check}
