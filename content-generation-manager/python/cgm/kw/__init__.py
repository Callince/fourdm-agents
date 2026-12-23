"""The keyword analyser.

    kw_extract   understand uploaded keyword files (tables with volume columns, plain lists, prose) and pull the keywords out
    kw_plan      group into primary / secondary / long-tail, cluster, set densities and placements, spread keywords over N outputs,
                 flag keywords that cannot be written verbatim and give their natural forms
    kw_check     check a finished text against its allocation: density, placement, stuffing, double wording, forced insertion

Every number is computed from the rows / text given. Nothing is estimated: a missing volume stays None.
Also exported for other packages: plan(inp), check(inp), md_blocks(md), kind_family(kind), natural_forms(keyword), stem(word), tokens(text).
"""
import math
import re

from cgm.textstats import md_parts, sentences, words
from cgm.util import log, safe_div

# ----------------------------------------------------------------------------------------------------------------------
# shared small tools
# ----------------------------------------------------------------------------------------------------------------------
STOP = set("a an the in of for to and or on at by with from is are be as it its this that your you our my near vs per".split())
_TOK = re.compile(r"[A-Za-z0-9À-ɏ]+(?:['’][A-Za-z]+)?")
QUESTION_WORDS = ("who", "what", "how", "why", "which", "when", "where", "can", "does", "do", "is", "are", "should", "will", "did")

KIND_FAMILY = {"blog": "article", "cluster": "article", "authority": "article", "website": "page", "landing": "page", "meta": "meta",
               "linkedin": "social", "social": "social", "calendar": "social", "copywriting": "copy", "utility": "utility", "general": "general"}


def kind_family(kind):
    """article | page | meta | social | copy | utility | general — what elements an output of this kind has."""
    k = str(kind or "").strip().lower().replace("-", "_").replace(" ", "_")
    if k in KIND_FAMILY:
        return KIND_FAMILY[k]
    if "landing" in k or "website" in k or "product" in k:
        return "page"
    if "blog" in k or "article" in k or "guide" in k:
        return "article"
    if "social" in k or "post" in k or "instagram" in k or "facebook" in k or "twitter" in k:
        return "social"
    return "general"


def tokens(text):
    """Lower-case word tokens, digits kept ("5g", "2026"), hyphenated words split."""
    return [t.lower().replace("’", "'") for t in _TOK.findall(text or "")]


def stem(w):
    """Light inflection stripping (plural, possessive) — enough to treat "scooters" and "scooter" as one word."""
    w = w.lower().replace("’", "'")
    if w.endswith("'s"):
        w = w[:-2]
    if len(w) > 4 and w.endswith("ies"):
        return w[:-3] + "y"
    if len(w) > 4 and re.search(r"(?:ch|sh|ss|x|z)es$", w):
        return w[:-2]
    if len(w) > 3 and w.endswith("s") and not w.endswith(("ss", "us", "is")):
        return w[:-1]
    return w


def _stems(text):
    return [stem(t) for t in tokens(text)]


def md_blocks(md):
    """Markdown → ordered blocks [{type:"heading"|"paragraph"|"list"|"table", level, text, items}] (text cleaned by textstats.md_parts)."""
    out, buf, kind = [], [], [None]
    in_code = False

    def flush():
        if not buf:
            return
        raw = "\n".join(buf)
        p = md_parts(raw)
        if kind[0] == "list":
            if p["bullets"]:
                out.append({"type": "list", "level": 0, "text": " ".join(p["bullets"]), "items": p["bullets"]})
        elif kind[0] == "table":
            rows = [[c.strip() for c in ln.strip().strip("|").split("|")] for ln in buf if not re.match(r"^\s*\|?[\s:|-]+\|?\s*$", ln)]
            out.append({"type": "table", "level": 0, "text": " ".join(" ".join(r) for r in rows), "items": rows})
        else:
            for t in p["paragraphs"]:
                out.append({"type": "paragraph", "level": 0, "text": t, "items": []})
        del buf[:]
        kind[0] = None
    for raw in (md or "").splitlines():
        s = raw.strip()
        if s.startswith("```"):
            flush()
            in_code = not in_code
            continue
        if in_code:
            continue
        if not s or re.match(r"^(?:-{3,}|\*{3,}|_{3,})$", s):
            flush()
            continue
        if re.match(r"^#{1,6}\s+\S", s):
            flush()
            hs = md_parts(s)["headings"]
            if hs:
                out.append({"type": "heading", "level": hs[0]["level"], "text": hs[0]["text"], "items": []})
            continue
        t = "table" if s.startswith("|") else "list" if re.match(r"^(?:[-*+•]|\d+[.)])\s+", s) else "paragraph"
        if t != kind[0]:
            flush()
            kind[0] = t
        buf.append(raw)
    flush()
    return out


# ----------------------------------------------------------------------------------------------------------------------
# kw_extract
# ----------------------------------------------------------------------------------------------------------------------
_HDR = [  # checked in this order: "keyword difficulty" must not be read as the keyword column
    ("difficulty", re.compile(r"^(?:kd|kd %|kd%|keyword difficulty|seo difficulty|difficulty|competition|comp)$")),
    ("volume", re.compile(r"^(?:volume|search volume|avg\.? monthly searches|average monthly searches|monthly searches|monthly search volume|msv|sv|searches|vol|global volume)$")),
    ("intent", re.compile(r"^(?:intent|search intent|intents)$")),
    ("type", re.compile(r"^(?:type|keyword type|category|group|keyword group|tier)$")),
    ("priority", re.compile(r"^(?:priority|prio|p)$")),
    ("impressions", re.compile(r"^(?:impressions|impressions now|impr|impr\.|gsc impressions|search impressions)$")),
    ("clicks", re.compile(r"^(?:clicks|clicks now|gsc clicks)$")),
    ("position", re.compile(r"^(?:position|position now|avg\.? position|average position|current position|rank|ranking|current rank|gsc position)$")),
    ("status", re.compile(r"^(?:status|state|movement)$")),
    ("cluster", re.compile(r"^(?:cluster|topic|topic cluster|theme|segment|pillar)$")),
    ("url", re.compile(r"^(?:url|ranking url|landing page|page|target url|ranking page)$")),
    ("keyword", re.compile(r"^(?:keyword|keywords|query|queries|search term|search terms|search query|term|terms|phrase|kw|keyphrase|key phrase|target keyword|focus keyword)$")),
]
_HEADERISH = set("keyword keywords query queries term terms volume kd difficulty intent type priority category group sv searches impressions clicks position status cluster".split())
_EXTRA = ("impressions", "clicks", "position", "status", "cluster", "priority", "url")
_TYPE_MAP = [
    ("long_tail", re.compile(r"long[\s_-]*tail|^lt$|^tertiary$|^p3$|^low$|^tail$")),
    ("secondary", re.compile(r"secondary|supporting|^support$|^p2$|^medium$|^related$|^lsi$")),
    ("primary", re.compile(r"primary|^main$|^head$|^focus$|^core$|^p1$|^high$|^pillar$|^seed$")),
]
_INTENTS = [("informational", "info"), ("commercial", "comm"), ("transactional", "trans"), ("navigational", "nav"), ("local", "local")]


def _norm_header(c):
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9%. ]+", " ", str(c or "").lower())).strip()


def _header_role(c):
    h = _norm_header(c)
    if not h or len(h) > 40:
        return None
    for role, rx in _HDR:
        if rx.match(h):
            return role
    return None


def _num(s):
    """'5,400' / '5.4K' / '1M' / '1K – 10K' → (number|None, was_range)."""
    t = str(s if s is not None else "").strip().lower().replace("%", "").replace("–", "-").replace("—", "-")
    if not t or t in ("-", "n/a", "na", "none", "null", "nan"):
        return None, False
    m = re.match(r"^([\d][\d,]*\.?\d*)\s*([km]?)(?:\s*(?:-|to)\s*([\d][\d,]*\.?\d*)\s*([km]?))?$", t)
    if not m:
        return None, False
    try:
        v = float(m.group(1).replace(",", "")) * {"": 1, "k": 1000, "m": 1000000}[m.group(2)]
    except ValueError:
        return None, False
    return v, bool(m.group(3))


def _declared(s):
    t = str(s or "").strip().lower()
    if not t:
        return None
    for name, rx in _TYPE_MAP:
        if rx.search(t):
            return name
    return None


def _intent(s):
    t = str(s or "").strip().lower()
    if not t:
        return None
    found = [full for full, pre in _INTENTS if re.search(r"\b" + pre, t)]
    if found:
        return ", ".join(found)
    if len(t) == 1 and t in "icnt":
        return {"i": "informational", "c": "commercial", "n": "navigational", "t": "transactional"}[t]
    return t[:40]


def _clean_kw(s):
    """→ (keyword|None, why rejected|None)."""
    raw = str(s if s is not None else "")
    t = re.sub(r"^\s*(?:[-*+•·▪◦]|\d{1,3}[.)])\s+", "", raw)
    t = re.sub(r"\s+", " ", t).strip().strip("\"'“”‘’`*_|").strip()
    t = t.rstrip(",;:").strip()
    if not t:
        return None, "empty"
    low = t.lower()
    if re.search(r"https?://|www\.", low):
        return None, "a URL, not a keyword"
    if not re.search(r"[a-zà-ɏ]", low):
        return None, "no letters"
    if low in _HEADERISH or _header_role(low):
        return None, "a column heading"
    n = len(low.split())
    if n > 10 or len(low) > 110:
        return None, "more than 10 words — reads as a sentence, not a search term"
    if n > 5 and re.search(r"[.!]$", low):
        return None, "a full sentence, not a search term"
    low = low.rstrip(".!").strip()
    if not low:
        return None, "empty"
    return low, None


class _Bag(object):
    """Collects keywords, merging duplicates (the first source wins; missing numbers are filled from later rows)."""

    def __init__(self):
        self.order, self.by = [], {}
        self.rejected = []
        self.range_seen = False

    def add(self, text, source, volume=None, difficulty=None, intent=None, declared=None, extra=None):
        kw, why = _clean_kw(text)
        if kw is None:
            if why != "empty":
                self.reject(text, why)
            return False
        k = self.by.get(kw)
        if k is None:
            k = {"keyword": kw, "volume": None, "difficulty": None, "intent": None, "declared_type": None, "source": source}
            self.by[kw] = k
            self.order.append(kw)
        for f, v in (extra or {}).items():
            if v is not None and k.get(f) is None:
                k[f] = v
        for f, v in (("volume", volume), ("difficulty", difficulty), ("intent", intent), ("declared_type", declared)):
            if k[f] is None and v is not None:
                k[f] = v
        return True

    def reject(self, text, why):
        if len(self.rejected) < 40:
            self.rejected.append({"text": re.sub(r"\s+", " ", str(text)).strip()[:140], "why": why})


def _vol(cell, bag):
    v, rng = _num(cell)
    if v is None:
        return None
    if rng:
        bag.range_seen = True
    return int(round(v))


def _split_delimited(text):
    """CSV-like text → rows, or None. Tab / pipe / semicolon / comma, a consistent column count on most lines."""
    import csv
    lines = [ln for ln in (text or "").splitlines() if ln.strip()]
    if len(lines) < 2:
        return None
    for d in ("\t", "|", ";", ","):
        with_d = [ln for ln in lines if d in ln]
        if len(with_d) < max(2, int(math.ceil(0.6 * len(lines)))):
            continue
        if d == "|":
            rows = [[c.strip() for c in ln.strip().strip("|").split("|")] for ln in with_d if not re.match(r"^\s*\|?[\s:|-]+\|?\s*$", ln)]
        else:
            try:
                rows = [[c.strip() for c in r] for r in csv.reader(with_d, delimiter=d)]
            except csv.Error:
                continue
        rows = [r for r in rows if any(c for c in r)]
        if len(rows) < 2:
            continue
        counts = {}
        for r in rows:
            counts[len(r)] = counts.get(len(r), 0) + 1
        mode = max(counts, key=lambda c: counts[c])
        if mode < 2 or counts[mode] < 0.7 * len(rows):
            continue
        rows = [r for r in rows if len(r) == mode]
        has_header = any(_header_role(c) for r in rows[:6] for c in r)
        numeric_col = any(sum(1 for r in rows if _num(r[j])[0] is not None) >= 0.6 * len(rows) for j in range(mode))
        if d == "," and not (has_header or numeric_col):
            continue  # a comma-separated list of phrases, not a table
        return rows
    return None


def _has_kw_header(rows):
    return any(_header_role(c) == "keyword" for r in (rows or [])[:6] for c in (r or []))


def _xlsx_tables(path, max_rows=20000):
    """Every sheet of a workbook as rows of text, read in full (a keyword export can run to thousands of rows)."""
    import openpyxl
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    out = []
    for ws in wb.worksheets:
        rows = []
        for row in ws.iter_rows(values_only=True):
            cells = ["" if v is None else str(v).strip()[:300] for v in row]
            if any(cells):
                rows.append(cells)
            if len(rows) >= max_rows:
                break
        if rows:
            out.append(rows)
    return out


def _read_table(rows, source, bag, need_header=False):
    """→ (columns {role: header text}, keywords added, note). columns is {} when no keyword column could be found."""
    if need_header and not _has_kw_header(rows):
        return {}, 0, ""
    rows = [[("" if c is None else str(c)).strip() for c in r] for r in (rows or []) if r is not None]
    rows = [r for r in rows if any(r)]
    if not rows:
        return {}, 0, "an empty table"
    cols, head_at = {}, None
    for i, r in enumerate(rows[:6]):
        roles = {}
        for j, c in enumerate(r):
            role = _header_role(c)
            if role and role not in roles:
                roles[role] = j
        if "keyword" in roles or len(roles) >= 2:
            cols, head_at = roles, i
            break
    width = max(len(r) for r in rows)
    body = rows[head_at + 1:] if head_at is not None else rows
    note = ""

    def col_stats(j):
        cells = [r[j] for r in body if j < len(r) and r[j]]
        nums = sum(1 for c in cells if _num(c)[0] is not None)
        return len(cells), nums
    if "keyword" not in cols:
        best, best_text = None, 0
        for j in range(width):
            if j in cols.values():
                continue
            n, nums = col_stats(j)
            text_cells = n - nums
            if text_cells > best_text:
                best, best_text = j, text_cells
        if best is None or best_text < max(1, 0.5 * len(body)):
            return {}, 0, "no column of keyword phrases could be found in the table"
        cols["keyword"] = best
        note = "no keyword heading — the column of phrases (column %d) was read as the keywords" % (best + 1)
    if head_at is None and "volume" not in cols:
        for j in range(width):
            if j == cols["keyword"]:
                continue
            n, nums = col_stats(j)
            if n and nums >= 0.8 * n:
                cols["volume"] = j
                note = (note + "; " if note else "no header row — ") + "the first numeric column (column %d) was read as search volume" % (j + 1)
                break
    header = rows[head_at] if head_at is not None else []
    named = dict((role, (header[j] if j < len(header) and header[j] else "column %d" % (j + 1))) for role, j in cols.items())
    added = 0

    def cell(r, role):
        j = cols.get(role)
        return r[j] if j is not None and j < len(r) else ""
    for r in body:
        kw = cell(r, "keyword")
        if not kw:
            continue
        d, _ = _num(cell(r, "difficulty"))
        extra = {}
        for f in ("impressions", "clicks", "position", "priority"):
            v, _r = _num(cell(r, f))
            if v is not None:
                extra[f] = round(v, 1) if f == "position" else int(round(v))
        for f in ("status", "cluster", "url"):
            if cell(r, f):
                extra[f] = cell(r, f)[:200].strip().lower() if f != "url" else cell(r, f)[:300]
        ok = bag.add(kw, source, volume=_vol(cell(r, "volume"), bag), difficulty=(round(d, 1) if d is not None else None),
                     intent=_intent(cell(r, "intent")), declared=_declared(cell(r, "type")) or _declared(cell(r, "priority")), extra=extra)
        added += 1 if ok else 0
    return named, added, note


_SECTION = re.compile(r"^(?:(?:the|our|target|seo|focus)\s+)*(primary|main|head|focus|secondary|supporting|long[\s-]*tail|related|lsi)?\s*(?:target\s+)?(?:seo\s+)?"
                      r"(keywords?|key\s*phrases?|search terms?|queries|terms)?(?:\s+list)?\s*[:\-–]?$", re.I)
_KW_LINE = re.compile(r"^(?:[-*+•]\s+)?((?:[A-Za-z][A-Za-z -]{0,30}\s)?(?:keywords?|key\s*phrases?|search terms?|queries))\s*(?:\([^)]*\))?\s*[:\-–]\s*(.*)$", re.I)
_LINE_VOL = re.compile(r"^(.*?[A-Za-zÀ-ɏ)\]\"'”])\s*(?:[-–—:|,\t]\s*|\s\(|\s{2,})(\d[\d,.]*\s*[kKmM]?)\)?\s*$")


def _section_type(line):
    """A list sub-heading such as 'Primary keywords:' → (is_heading, declared type|None)."""
    s = re.sub(r"^[#>*\s]+|[*\s]+$", "", line).strip()
    if not s or len(s.split()) > 6:
        return False, None
    m = _SECTION.match(s)
    if not m or not (m.group(1) or m.group(2)):
        return False, None
    if not m.group(2) and not s.endswith((":", "-", "–")):
        return False, None
    return True, _declared(m.group(1))


def _add_line(line, source, bag, declared):
    s = re.sub(r"^\s*(?:[-*+•·▪◦]|\d{1,3}[.)])\s+", "", line).strip()
    m = _LINE_VOL.match(s)
    if m:
        v = _vol(m.group(2), bag)
        if v is not None:
            return bag.add(m.group(1), source, volume=v, declared=declared)
    return bag.add(s, source, declared=declared)


def _split_items(s):
    return [p.strip() for p in re.split(r"\s*[,;|]\s*|\s+/\s+", s) if p.strip()]


def _keywordish(line):
    s = re.sub(r"^\s*(?:[-*+•·▪◦]|\d{1,3}[.)])\s+", "", line).strip()
    return bool(s) and len(s.split()) <= 8 and not re.search(r"[.!?]$", s)


def _read_list(lines, source, bag):
    added, declared = 0, None
    for ln in lines:
        is_head, typ = _section_type(ln)
        if is_head:
            declared = typ
            continue
        m = _KW_LINE.match(ln.strip())
        if m:
            d = _declared(m.group(1))
            for it in _split_items(m.group(2)):
                added += 1 if bag.add(it, source, declared=d) else 0
            if not m.group(2).strip():
                declared = d
            continue
        if not _keywordish(ln):
            bag.reject(ln, "a sentence inside a keyword list")
            continue
        items = _split_items(ln) if ln.count(",") >= 2 and not _LINE_VOL.match(ln.strip()) else [ln]
        for it in items:
            added += 1 if _add_line(it, source, bag, declared) else 0
    return added


def _read_prose(text, source, bag):
    """Only explicit keyword statements: 'keywords: a, b', the bullet lines under such a line, and quoted phrases."""
    added = 0
    lines = (text or "").splitlines()
    i = 0
    while i < len(lines):
        s = lines[i].strip()
        m = _KW_LINE.match(s)
        is_head, typ = _section_type(s) if not m else (False, None)
        if m or is_head:
            d = _declared(m.group(1)) if m else typ
            rest = m.group(2).strip() if m else ""
            if rest:
                rest = re.sub(r"\s+and\s+(?=[^,;]+$)", ", ", rest.rstrip("."))
                for it in _split_items(rest):
                    added += 1 if bag.add(it, source, declared=d) else 0
            else:
                j = i + 1
                while j < len(lines) and not lines[j].strip():
                    j += 1
                while j < len(lines) and lines[j].strip() and _keywordish(lines[j]) and not _section_type(lines[j])[0] and not _KW_LINE.match(lines[j].strip()):
                    for it in (_split_items(lines[j]) if lines[j].count(",") >= 2 else [lines[j]]):
                        added += 1 if _add_line(it, source, bag, d) else 0
                    j += 1
                i = j - 1
        i += 1
    for m in re.finditer(r"[\"“]([^\"“”\n]{2,80})[\"”]", text or ""):
        q = m.group(1).strip()
        if 1 <= len(q.split()) <= 7 and not re.search(r"[.!?,]$", q) and not re.search(r"[.!?]\s", q):
            added += 1 if bag.add(q, source) else 0
    return added


def kw_extract(inp):
    inp = inp or {}
    docs = inp.get("docs") or []
    seeds = inp.get("seeds") or []
    if not isinstance(docs, list) or not isinstance(seeds, list):
        raise ValueError("kw_extract: docs and seeds must be lists")
    bag, documents, gaps = _Bag(), [], []
    for s in seeds:
        if isinstance(s, str):
            s = {"keyword": s}
        if not isinstance(s, dict):
            continue
        v, _ = _num(s.get("volume"))
        bag.add(s.get("keyword"), "brief", volume=(int(round(v)) if v is not None else None), declared=_declared(s.get("type")))
    for n, d in enumerate(docs):
        if not isinstance(d, dict):
            continue
        name = str(d.get("filename") or "document %d" % (n + 1))
        text = d.get("text") or ""
        tables = [t for t in (d.get("tables") or []) if t]
        path = d.get("path")
        if not tables and path and str(path).lower().endswith((".xlsx", ".xlsm")):
            import os
            if os.path.isfile(str(path)):
                try:
                    tables = _xlsx_tables(str(path))
                except Exception as e:
                    gaps.append("%s: the workbook could not be opened in full (%s); the stored text was read instead." % (name, type(e).__name__))
        # in a workbook with a real keyword sheet, sheets without a keyword column (a summary, notes) are not keyword lists
        strict = any(_has_kw_header(t) for t in tables)
        before = len(bag.order)
        doc = {"filename": name, "understood_as": "empty", "columns": {}, "keywords_found": 0, "note": ""}
        notes, table_hit = [], False
        for t in tables:
            cols, _added, note = _read_table(t, name, bag, need_header=strict)
            if cols:
                table_hit = True
                for k, v in cols.items():
                    doc["columns"].setdefault(k, v)
            if note:
                notes.append(note)
        if not table_hit and text.strip():
            rows = _split_delimited(text)
            if rows:
                cols, _added, note = _read_table(rows, name, bag)
                if cols:
                    table_hit = True
                    doc["columns"] = cols
                if note:
                    notes.append(note)
        if table_hit:
            doc["understood_as"] = "keyword table"
            have = [k for k in ("keyword", "volume", "difficulty", "intent", "type") + _EXTRA if k in doc["columns"]]
            notes.insert(0, "A table with columns for: %s." % ", ".join(have))
            if "volume" not in doc["columns"]:
                notes.append("No search-volume column: Search Console impressions stand in for demand." if "impressions" in doc["columns"] else "No search-volume column, so these keywords carry no volume.")
        elif text.strip():
            lines = [ln for ln in text.splitlines() if ln.strip()]
            body = [ln for ln in lines if not _section_type(ln)[0] and not _KW_LINE.match(ln.strip())]
            share = safe_div(sum(1 for ln in body if _keywordish(ln)), len(body))
            single = len(body) == 1 and len(_split_items(body[0])) >= 3 and all(len(p.split()) <= 6 for p in _split_items(body[0])) and not body[0].strip().endswith(".")
            if (len(body) >= 2 and share is not None and share >= 0.7) or single or (not body and lines):
                doc["understood_as"] = "keyword list"
                _read_list(lines, name, bag)
                notes.append("A plain list: %d of %d lines are short phrases." % (sum(1 for ln in body if _keywordish(ln)), len(body)))
            else:
                doc["understood_as"] = "prose"
                _read_prose(text, name, bag)
                notes.append("Running text. Only phrases it states as keywords (after 'keywords:', in a list under such a line, or in quotation marks) were taken; nothing was mined from the sentences.")
        else:
            notes.append("The file has no readable text or table.")
        found = len(bag.order) - before
        doc["keywords_found"] = found
        if doc["understood_as"] != "empty" and found == 0:
            dup = "its keywords were already known from an earlier source" if any(True for _ in bag.order) and doc["understood_as"] != "prose" else "it names none explicitly"
            gaps.append("No new keywords came from %s (%s)." % (name, dup))
        if doc["understood_as"] == "empty":
            gaps.append("%s could not be read: no text and no table." % name)
        doc["note"] = " ".join(x if x.endswith(".") else x + "." for x in notes if x)
        documents.append(doc)
        log("kw_extract: %s → %s, %d keywords" % (name, doc["understood_as"], found))
    keywords = [bag.by[k] for k in bag.order]
    if bag.range_seen:
        gaps.append("Some volumes were given as a range (e.g. 1K–10K); the lower bound was used.")
    if not keywords:
        gaps.append("No keywords were found in the brief or the uploaded files.")
    elif not any(k["volume"] is not None for k in keywords) and not any(k.get("impressions") for k in keywords):
        gaps.append("No keyword has a search volume; grouping will rest on declared types and phrase length.")
    return {"keywords": keywords, "documents": documents, "rejected": bag.rejected[:40], "gaps": gaps}


# ----------------------------------------------------------------------------------------------------------------------
# natural forms (keywords that cannot be written verbatim)
# ----------------------------------------------------------------------------------------------------------------------
PLACES = set("""india usa uk uae us canada australia singapore dubai germany france china japan nepal bangladesh pakistan malaysia
qatar oman kuwait bahrain europe asia africa america england scotland ireland london
delhi mumbai bangalore bengaluru chennai kolkata hyderabad pune ahmedabad jaipur lucknow kochi coimbatore madurai surat nagpur indore
bhopal patna chandigarh gurgaon gurugram noida goa kerala karnataka maharashtra gujarat punjab rajasthan telangana assam mysore mysuru
trichy salem erode tirupur vizag visakhapatnam vijayawada thiruvananthapuram trivandrum mangalore nashik vadodara kanpur
york sydney melbourne toronto chicago texas california""".split())
PLACES_2 = set(["new delhi", "tamil nadu", "andhra pradesh", "uttar pradesh", "madhya pradesh", "west bengal", "new york", "los angeles", "san francisco",
                "sri lanka", "saudi arabia", "abu dhabi", "united states", "united kingdom", "south africa", "new zealand", "hong kong", "navi mumbai"])
_UPPER_PLACES = set(["usa", "uk", "uae", "us"])
_PLACE_PREP = set("in near from at to of across around for within into outside".split())
_MOVABLE = set("best cheapest cheap affordable latest premium good top-rated".split())
_SUPERLATIVE = set("best cheapest latest".split())


def _place_name(p):
    return p.upper() if p in _UPPER_PLACES else " ".join(w.capitalize() for w in p.split())


def natural_forms(keyword):
    """→ (forms[], reasons[]). forms is empty when the keyword already reads as written English."""
    toks = str(keyword or "").lower().split()
    if len(toks) < 2 or toks[0] in QUESTION_WORDS:
        return [], []
    reasons, core = [], list(toks)
    near_me = False
    if len(core) >= 3 and core[-2:] == ["near", "me"]:
        near_me, core = True, core[:-2]
        reasons.append("\"near me\" is the searcher's own wording; in copy it becomes \"near you\"")
    # a place that is not introduced by a preposition
    place, place_ok = None, False
    i = 0
    while i < len(core):
        two = " ".join(core[i:i + 2])
        p = two if two in PLACES_2 else core[i] if core[i] in PLACES else None
        if p and i > 0:
            n = len(p.split())
            if core[i - 1] in _PLACE_PREP:
                place_ok = True
            elif i + n == len(core):  # only a trailing bare place is moved; a place mid-phrase may be part of a name ("assam tea")
                place = p
                core = core[:i]
                reasons.append("the place \"%s\" has no preposition before it" % _place_name(p))
                break
            i += n
        else:
            i += 1
    moved_mod = None
    if len(core) >= 2 and core[-1] in _MOVABLE:
        moved_mod, core = core[-1], core[:-1]
        reasons.append("\"%s\" comes after the noun it describes" % moved_mod)
    elif len(core) >= 3 and core[-1] == "online" and core[-2] in _MOVABLE:
        moved_mod = core[-2]
        core = core[:-2] + ["online"]
        reasons.append("\"%s\" comes after the noun it describes" % moved_mod)
    verb = None
    if "buy" in core[1:]:
        j = core.index("buy", 1)
        if core[j - 1] not in ("to", "and", "or"):
            verb = "buy"
            core = core[:j] + core[j + 1:]
            reasons.append("the verb \"buy\" comes after its object")
    if not reasons or not core:
        return [], []
    # put capitals back on places already inside the phrase
    text = " ".join(core)
    for p in sorted(PLACES_2) + sorted(PLACES):
        if place_ok and re.search(r"\b(?:%s) %s\b" % ("|".join(_PLACE_PREP), re.escape(p)), text):
            text = re.sub(r"\b%s\b" % re.escape(p), _place_name(p), text)
    tail = (" in " + _place_name(place) if place else "") + (" near you" if near_me else "")
    forms = []
    if moved_mod:
        art = "the " if moved_mod in _SUPERLATIVE else ""
        lead = (verb + " ") if verb else ""
        forms.append("%s%s%s %s%s" % (lead, art, moved_mod, text, tail))
        if art:
            forms.append("%s%s %s%s" % (lead, moved_mod, text, tail))
    else:
        forms.append("%s%s%s" % ((verb + " ") if verb else "", text, tail))
    forms = [re.sub(r"\s+", " ", f).strip() for f in forms]
    forms = [f for f in forms if f.lower() != " ".join(toks)]
    out = []
    for f in forms:
        if f not in out:
            out.append(f)
    return (out, reasons) if out else ([], [])


# ----------------------------------------------------------------------------------------------------------------------
# kw_plan
# ----------------------------------------------------------------------------------------------------------------------
def _norm_keywords(raw):
    out, seen = [], {}
    if raw is not None and not isinstance(raw, (list, tuple)):
        raise ValueError("kw_plan: keywords must be a list")
    for k in raw or []:
        if isinstance(k, str):
            k = {"keyword": k}
        if not isinstance(k, dict):
            continue
        kw = re.sub(r"\s+", " ", str(k.get("keyword") or "")).strip().lower()
        if not kw or not re.search(r"[a-zà-ɏ0-9]", kw):
            continue
        v = k.get("volume")
        try:
            v = None if v is None or isinstance(v, bool) else float(v)
            v = None if v is None or not math.isfinite(v) or v < 0 else int(round(v))
        except (TypeError, ValueError):
            v = None
        d = _declared(k.get("declared_type") or k.get("type"))
        if kw in seen:
            o = seen[kw]
            if o["volume"] is None:
                o["volume"] = v
            if o["declared_type"] is None:
                o["declared_type"] = d
            continue
        o = {"keyword": kw, "volume": v, "words": len(kw.split()), "declared_type": d}
        for f in ("impressions", "clicks", "position", "priority"):
            try:
                x = k.get(f)
                o[f] = None if x is None or isinstance(x, bool) else float(x)
            except (TypeError, ValueError):
                o[f] = None
        o["status"] = (str(k.get("status")).strip().lower() or None) if k.get("status") else None
        o["file_cluster"] = (str(k.get("cluster")).strip().lower() or None) if k.get("cluster") else None
        seen[kw] = o
        out.append(o)
    return out


def _spell_fix(kws, brand_terms, gaps):
    """A search term typed with a slip ("lavista", "benifit") is written correctly in copy: the search engine reads both
    as one query. Only two corrections are made — a near-miss of a brand word, and a word one letter away from a word
    that other keywords in the same list spell the usual way — so a trade term is never "corrected"."""
    import difflib
    brand_toks = set(t for b in brand_terms for t in tokens(b) if len(t) >= 5)
    freq = {}
    for k in kws:
        for t in set(tokens(k["keyword"])):
            freq[t] = freq.get(t, 0) + 1
    common = [t for t, c in freq.items() if c >= 3 and len(t) >= 5]
    by_len = {}
    for t in common:
        by_len.setdefault(len(t), []).append(t)
    fixed, cache = [], {}

    def fix(t):
        if t in cache:
            return cache[t]
        out = t
        if len(t) >= 5 and t not in brand_toks and not t.isdigit():
            near = [b for b in brand_toks if abs(len(b) - len(t)) <= 1 and difflib.SequenceMatcher(None, t, b).ratio() >= 0.83]
            if near:
                out = near[0]
            elif freq.get(t, 0) <= 2:
                cands = [c for L in (len(t) - 1, len(t), len(t) + 1) for c in by_len.get(L, []) if c != t and c[0] == t[0] and freq[c] >= 5 * freq.get(t, 1)
                         and difflib.SequenceMatcher(None, t, c).ratio() >= 0.86 and stem(c) != stem(t)]
                if len(cands) == 1:
                    out = fix(cands[0])      # the word it is corrected to may itself be a slip of the brand's name
        cache[t] = out
        return out
    seen = dict((k["keyword"], k) for k in kws)
    keep = []
    for k in kws:
        toks = k["keyword"].split()
        new = " ".join(fix(t) if t == t.lower() and re.fullmatch(r"[a-z]+", t) else t for t in toks)
        if new != k["keyword"]:
            fixed.append({"typed": k["keyword"], "written": new})
            if new in seen and seen[new] is not k:
                o = seen[new]  # the correct spelling is already in the list: fold the demand into it
                for f in ("impressions", "clicks"):
                    if k.get(f):
                        o[f] = (o.get(f) or 0) + k[f]
                o.setdefault("also_typed", []).append(k["keyword"])
                continue
            k.setdefault("also_typed", []).append(k["keyword"])
            k["keyword"], k["words"] = new, len(new.split())
            seen[new] = k
        keep.append(k)
    if fixed:
        gaps.append("%d keyword%s typed with a spelling slip %s written correctly (e.g. \"%s\" → \"%s\"); a search engine reads both as the same query."
                    % (len(fixed), "" if len(fixed) == 1 else "s", "is" if len(fixed) == 1 else "are", fixed[0]["typed"], fixed[0]["written"]))
    return keep, fixed


def _idf(stem_sets):
    df = {}
    for ss in stem_sets:
        for s in ss:
            df[s] = df.get(s, 0) + 1
    n = float(len(stem_sets)) or 1.0
    return dict((s, math.log((n + 1.0) / (c + 1.0)) + 0.3) for s, c in df.items())


def _cover(kw_stems, text_stems, idf):
    """How much of a keyword's meaning a text carries: the idf-weighted share of the keyword's words found in it (0..1)."""
    tot = sum(idf.get(s, 1.0) for s in kw_stems)
    return (sum(idf.get(s, 1.0) for s in kw_stems if s in text_stems) / tot) if tot else 0.0


def _cluster(kws, gaps):
    """→ labels (one int per keyword). Char n-gram + word TF-IDF, average-linkage agglomerative clustering on cosine distance."""
    n = len(kws)
    if n <= 1:
        return [0] * n
    try:
        import numpy as np
        from sklearn.cluster import AgglomerativeClustering
        from sklearn.feature_extraction.text import TfidfVectorizer
        from sklearn.preprocessing import normalize
        texts = [k["keyword"] for k in kws]
        cap = 1200
        order = sorted(range(n), key=lambda i: -(kws[i]["volume"] or 0))
        fit_idx = sorted(order[:cap])
        fit_texts = [texts[i] for i in fit_idx]
        cv = TfidfVectorizer(analyzer="char_wb", ngram_range=(2, 4), sublinear_tf=True)
        wv = TfidfVectorizer(tokenizer=lambda s: [stem(t) for t in tokens(s) if t not in STOP] or ["_"], token_pattern=None, lowercase=False, sublinear_tf=True)
        c, w = cv.fit_transform(fit_texts).toarray(), wv.fit_transform(fit_texts).toarray()
        x = normalize(np.hstack([0.6 * c, 1.0 * w]))
        if len(fit_idx) == 1:
            labels_fit = [0]
        else:
            labels_fit = list(AgglomerativeClustering(n_clusters=None, metric="cosine", linkage="average", distance_threshold=0.72).fit(x).labels_)
        labels = [None] * n
        for i, lab in zip(fit_idx, labels_fit):
            labels[i] = int(lab)
        rest = [i for i in range(n) if labels[i] is None]
        if rest:
            k = max(labels_fit) + 1
            cent = normalize(np.vstack([x[[j for j, lab in enumerate(labels_fit) if lab == c_]].mean(axis=0) for c_ in range(k)]))
            xr = normalize(np.hstack([0.6 * cv.transform([texts[i] for i in rest]).toarray(), 1.0 * wv.transform([texts[i] for i in rest]).toarray()]))
            near = (xr @ cent.T).argmax(axis=1)
            for i, lab in zip(rest, near):
                labels[i] = int(lab)
            gaps.append("%d keywords: the %d with the highest volume were clustered and the rest joined their nearest cluster." % (n, cap))
        return labels
    except Exception as e:  # clustering is a convenience; the plan still stands without it
        gaps.append("Keywords could not be clustered (%s: %s); each keyword is its own cluster." % (type(e).__name__, e))
        return list(range(n))


def _contains(inner, outer):
    """Is the stemmed token sequence `inner` a contiguous part of `outer`?"""
    n = len(inner)
    return n > 0 and any(outer[i:i + n] == inner for i in range(len(outer) - n + 1))


def _uses(group, kw_words, wc):
    if not wc:
        return None
    kw_words = max(1, kw_words)
    if wc < 150:
        return {"min": 1, "max": 2} if group == "primary" else {"min": 0, "max": 1}
    if group == "primary":
        lo = max(2, min(12, int(math.ceil(0.006 * wc / kw_words))))
        hi = max(lo, min(12, int(math.floor(0.012 * wc / kw_words))))
        return {"min": lo, "max": hi}
    if group == "secondary":
        hi = 1 if wc < 400 else 2 if wc < 1000 else 3
        if kw_words >= 4:
            hi = min(hi, 2)
        return {"min": 1, "max": hi}
    return {"min": 1, "max": 2}


def density_for(word_count, primary_words=2, secondary_words=3, long_tail_words=5):
    """The density rule for ONE output of `word_count` words. Share = keyword occurrences × words in the keyword ÷ words in the text."""
    wc = word_count
    if not wc or wc <= 0:
        return None
    p, s, l = _uses("primary", primary_words, wc), _uses("secondary", secondary_words, wc), _uses("long_tail", long_tail_words, wc)
    if wc < 150:
        return {"word_count": wc,
                "primary": {"pct_min": round(100.0 * primary_words / wc, 2), "pct_max": round(200.0 * primary_words / wc, 2), "uses_min": 1, "uses_max": 2},
                "secondary": {"uses_min": 0, "uses_max": 1, "per": "keyword"}, "long_tail": {"uses_min": 0, "uses_max": 1, "per": "keyword"},
                "all_keywords_pct_max": None,
                "basis": "Under 150 words: the primary keyword once or twice, any other keyword at most once. A percentage means little at this length, so no share limit is set."}
    return {"word_count": wc,
            "primary": {"pct_min": 0.6, "pct_max": 1.2, "uses_min": p["min"], "uses_max": p["max"]},
            "secondary": {"uses_min": s["min"], "uses_max": s["max"], "per": "keyword"},
            "long_tail": {"uses_min": l["min"], "uses_max": l["max"], "per": "keyword"},
            "all_keywords_pct_max": 3.0,
            "basis": ("Share = uses × words in the keyword ÷ %d words. Primary 0.6–1.2 %% of the words (%d–%d uses of a %d-word keyword; never under 2 or over 12 uses); "
                      "each secondary %d–%d uses; each long-tail once, at most twice; all keywords together at most 3 %% of the words."
                      % (wc, p["min"], p["max"], primary_words, s["min"], s["max"]))}


_PLACEMENTS = {
    "meta_title": (["primary"], "The primary keyword once, as near the start of the meta title as reads naturally."),
    "meta_description": (["primary", "secondary"], "The primary keyword once and one secondary, inside a sentence a person would click."),
    "url_slug": (["primary"], "The primary keyword's words, hyphenated, with no filler words."),
    "h1": (["primary"], "The primary keyword (or its natural form) once in the H1."),
    "opening": (["primary"], "The primary keyword inside the first 100 words, in a sentence that would stand without it."),
    "h2": (["secondary", "long_tail"], "Secondary and long-tail keywords in the H2s they belong to — never the primary in every heading."),
    "body": (["primary", "secondary", "long_tail"], "Spread through the body within the density range; never twice in one sentence."),
    "alt_text": (["primary", "secondary"], "One image alt text describes the image and carries a keyword; the rest only describe."),
    "faq": (["long_tail"], "Question-form long-tail keywords become FAQ questions, answered directly."),
    "infographic": (["primary"], "When the output has an infographic, its title carries the primary keyword."),
    "closing": (["primary"], "The primary keyword once in the closing section."),
    "hashtags": (["primary", "secondary"], "The primary keyword and one secondary as hashtags (words joined), among the post's hashtags."),
    "hook": (["primary"], "The primary keyword in the opening line only when the line still reads as speech; otherwise in the next sentence."),
}
_FAMILY_PLACES = {
    "article": ["meta_title", "meta_description", "url_slug", "h1", "opening", "h2", "body", "alt_text", "faq", "infographic", "closing"],
    "page": ["meta_title", "meta_description", "url_slug", "h1", "opening", "h2", "body", "alt_text", "faq", "closing"],
    "meta": ["meta_title", "meta_description", "url_slug", "h1", "alt_text"],
    "social": ["hook", "body", "hashtags"],
    "copy": ["hook", "body"],
    "utility": ["opening", "body", "faq"],
    "general": ["opening", "body", "closing"],
}


def placements_for(kind):
    return [{"place": p, "groups": list(_PLACEMENTS[p][0]), "rule": _PLACEMENTS[p][1]} for p in _FAMILY_PLACES[kind_family(kind)]]


def kw_plan(inp):
    inp = inp or {}
    gaps = []
    kws = _norm_keywords(inp.get("keywords"))
    try:
        wc = int(inp.get("word_count") or 0)
    except (TypeError, ValueError):
        raise ValueError("kw_plan: word_count must be a number")
    try:
        n_out = max(1, int(inp.get("outputs_count") or 1))
    except (TypeError, ValueError):
        raise ValueError("kw_plan: outputs_count must be a number")
    kind = inp.get("kind")
    brand_terms = [str(b).strip().lower() for b in (inp.get("brand_terms") or []) if str(b).strip()]
    gsc = {}
    for r in inp.get("gsc") or []:
        if isinstance(r, dict) and r.get("query"):
            gsc[str(r["query"]).strip().lower()] = {"clicks": r.get("clicks"), "impressions": r.get("impressions"), "position": r.get("position")}
    if wc <= 0:
        gaps.append("No word count was given, so no density or use counts could be set.")
        wc = 0
    kws, corrections = _spell_fix(kws, brand_terms, gaps)
    demand_unit = "searches a month"
    if kws and not any(k["volume"] is not None for k in kws) and any(k.get("impressions") for k in kws):
        for k in kws:
            k["volume"] = int(round(k["impressions"])) if k.get("impressions") is not None else None
        demand_unit = "Search Console impressions in the file's period"
        gaps.append("The file has no search volume, so demand is read from its Search Console impressions.")
    # ---- the keywords that belong to this brief -------------------------------------------------------------------
    items_in = [i for i in (inp.get("items") or []) if isinstance(i, dict)]
    focus = " ".join(str(x) for x in [inp.get("focus") or "", inp.get("topic") or ""] if x)
    content = lambda text: set(s for t, s in zip(tokens(text), _stems(text)) if t not in STOP and not t.isdigit() and len(t) > 1)
    all_sets = [content(k["keyword"]) for k in kws]
    idf_all = _idf(all_sets)
    # the words that make a search a brand search: the brand's own name, not a category word that is part of it ("coffee")
    _df = {}
    for ss in all_sets:
        for x in ss:
            _df[x] = _df.get(x, 0) + 1
    _generic = content(focus) | set(x for x, c in _df.items() if c > 0.4 * max(1, len(all_sets)))
    brand_stems = set(stem(t) for b in brand_terms for t in tokens(b))
    brand_stems = (brand_stems - _generic) or brand_stems
    left_out = []
    if kws and (focus.strip() or items_in) and len(kws) > max(12, 4 * n_out):
        f_stems = content(focus)
        i_stems = [content(" ".join(str(i.get(f) or "") for f in ("topic", "angle", "reader_question", "target_keyword"))) for i in items_in]
        wanted = set(str(i.get("target_keyword") or "").strip().lower() for i in items_in)
        rel = []
        for k, ks in zip(kws, all_sets):
            core = ks - brand_stems or ks
            r = max([_cover(core, f_stems, idf_all)] + [_cover(core, s_, idf_all) for s_ in i_stems]) if core else 0.0
            if k["keyword"] in wanted:
                r = 1.0
            rel.append(r)
        keep = [i for i, r in enumerate(rel) if r >= 0.5]
        if len(keep) >= max(6, 3 * n_out):
            left_out = [kws[i]["keyword"] for i in sorted(range(len(kws)), key=lambda i: -(kws[i]["volume"] or 0)) if rel[i] < 0.5]
            kws = [kws[i] for i in keep]
            gaps.append("%d of %d keywords are on this brief's subject and are planned; %d are about other subjects and are left out (e.g. %s)."
                        % (len(kws), len(kws) + len(left_out), len(left_out), ", ".join(left_out[:5])))
    n = len(kws)
    placements = placements_for(kind)
    if n == 0:
        gaps.append("No keywords were given: the outputs are planned without keyword targets.")
        return {"groups": {"primary": [], "secondary": [], "long_tail": []}, "clusters": [], "density": density_for(wc), "placements": placements,
                "allocation": [{"idx": i + 1, "primary": None, "secondary": [], "long_tail": [], "uses": {}} for i in range(n_out)],
                "risks": [], "counts": {"total": 0, "primary": 0, "secondary": 0, "long_tail": 0}, "basis": "no keywords", "gaps": gaps}

    # ---- clusters -------------------------------------------------------------------------------------------------
    labels = _cluster(kws, gaps)
    members = {}
    for i, lab in enumerate(labels):
        members.setdefault(lab, []).append(i)
    stems_of = [_stems(k["keyword"]) for k in kws]
    any_volume = any(k["volume"] is not None for k in kws)

    def head_of(idxs):
        if any(kws[i]["volume"] is not None for i in idxs):
            return max(idxs, key=lambda i: (kws[i]["volume"] if kws[i]["volume"] is not None else -1, -kws[i]["words"]))
        inside = lambda i: sum(1 for j in idxs if j != i and _contains(stems_of[i], stems_of[j]))
        return max(idxs, key=lambda i: (inside(i), -kws[i]["words"], -len(kws[i]["keyword"])))
    clusters = []
    for lab, idxs in members.items():
        h = head_of(idxs)
        vols = [kws[i]["volume"] for i in idxs if kws[i]["volume"] is not None]
        clusters.append({"cluster": kws[h]["keyword"], "head": kws[h]["keyword"], "keywords": [kws[i]["keyword"] for i in idxs],
                         "volume": (sum(vols) if vols else None), "_idx": idxs, "_head": h})
        for i in idxs:
            kws[i]["cluster"] = kws[h]["keyword"]
    clusters.sort(key=lambda c: (-(c["volume"] if c["volume"] is not None else -1), -len(c["keywords"]), c["cluster"]))

    # ---- groups ---------------------------------------------------------------------------------------------------
    group, why = {}, {}
    for i, k in enumerate(kws):
        if k["declared_type"]:
            group[i], why[i] = k["declared_type"], "declared in the file or brief"
    declared_n = len(group)
    target = max(1, min(n_out, int(math.ceil(0.12 * n))))
    need = max(0, target - sum(1 for g in group.values() if g == "primary"))
    free = [i for i in range(n) if i not in group]
    with_vol = [i for i in free if kws[i]["volume"] is not None]
    used_rules = set()
    if with_vol:
        used_rules.add("volume")
        ranked = {}
        for c in clusters:
            ranked[c["cluster"]] = sorted([i for i in c["_idx"] if i in with_vol], key=lambda i: (-kws[i]["volume"], kws[i]["words"]))
        rnd = 0
        while need > 0:
            picks = [(kws[r[rnd]]["volume"], r[rnd]) for r in ranked.values() if len(r) > rnd]
            if not picks:
                break
            for _v, i in sorted(picks, key=lambda t: -t[0]):
                if need <= 0:
                    break
                group[i] = "primary"
                why[i] = ("highest demand in its cluster (%d %s)" if rnd == 0 else "next-highest demand in its cluster (%d %s)") % (kws[i]["volume"], demand_unit)
                need -= 1
            rnd += 1
        rest = [i for i in with_vol if i not in group]
        bottom = set()
        if len(with_vol) >= 3:
            asc = sorted(with_vol, key=lambda i: (kws[i]["volume"], -kws[i]["words"]))
            bottom = set(i for i in asc[:len(with_vol) // 3] if kws[i]["volume"] < kws[asc[-1]]["volume"])
        for i in rest:
            if kws[i]["words"] >= 4:
                group[i], why[i] = "long_tail", "4+ words (%d)" % kws[i]["words"]
            elif i in bottom:
                group[i], why[i] = "long_tail", "bottom third of the list by demand (%d %s)" % (kws[i]["volume"], demand_unit)
            else:
                group[i], why[i] = "secondary", "mid-demand supporting term (%d %s)" % (kws[i]["volume"], demand_unit)
        for i in free:
            if i not in group:
                if kws[i]["words"] >= 4:
                    group[i], why[i] = "long_tail", "4+ words (%d); no volume given" % kws[i]["words"]
                else:
                    group[i], why[i] = "secondary", "no volume given; under 4 words"
    elif free:
        used_rules.add("length")
        inside = dict((i, sum(1 for j in range(n) if j != i and _contains(stems_of[i], stems_of[j]))) for i in free)
        heads = sorted([i for i in free if kws[i]["words"] <= 2 and inside[i] > 0], key=lambda i: (-inside[i], kws[i]["words"], kws[i]["keyword"]))
        cap = max(n_out, int(math.ceil(0.12 * n)))
        cap = max(0, cap - sum(1 for g in group.values() if g == "primary"))
        seen_clusters = set()
        ordered = [i for i in heads if not (kws[i]["cluster"] in seen_clusters or seen_clusters.add(kws[i]["cluster"]))] + heads
        for i in ordered:
            if cap <= 0:
                break
            if i in group:
                continue
            group[i], why[i] = "primary", "head term: %d other keyword%s contain%s it" % (inside[i], "" if inside[i] == 1 else "s", "s" if inside[i] == 1 else "")
            cap -= 1
        if not any(g == "primary" for g in group.values()):
            for c in clusters:
                cand = sorted([i for i in c["_idx"] if i in free], key=lambda i: (kws[i]["words"], len(kws[i]["keyword"])))
                if cand and need > 0:
                    group[cand[0]], why[cand[0]] = "primary", "shortest term in its cluster (no head term is contained in the other keywords)"
                    need -= 1
        for i in free:
            if i not in group:
                if kws[i]["words"] >= 4:
                    group[i], why[i] = "long_tail", "4+ words (%d)" % kws[i]["words"]
                else:
                    group[i], why[i] = "secondary", "under 4 words and not a head term"
    if declared_n:
        used_rules.add("declared")
    basis_bits = []
    if "declared" in used_rules:
        basis_bits.append("declared: %d keyword%s typed by the file or brief" % (declared_n, "" if declared_n == 1 else "s"))
    if "volume" in used_rules:
        basis_bits.append("volume: the top keyword of each cluster is primary (about one per output, at most 12 % of the list), 4+ words or the bottom third by volume is long-tail, the rest secondary")
    if "length" in used_rules:
        basis_bits.append("length: no volumes, so 1–2 word head terms that other keywords contain are primary, 4+ words long-tail, the rest secondary")
    basis = "; ".join(basis_bits)
    if not any(g == "primary" for g in group.values()):
        gaps.append("No keyword qualifies as primary (every keyword was declared secondary or long-tail); outputs carry no primary keyword.")
    if not any_volume:
        gaps.append("No search volumes were given; nothing here is ranked by demand.")

    def K(i):
        k = kws[i]
        g = gsc.get(k["keyword"]) or ({"clicks": k.get("clicks"), "impressions": k.get("impressions"), "position": k.get("position")} if k.get("impressions") is not None or k.get("position") is not None else None)
        return {"keyword": k["keyword"], "volume": k["volume"], "words": k["words"], "cluster": k["cluster"], "basis": why[i], "gsc": g,
                "status": k.get("status"), "priority": k.get("priority"), "also_typed": k.get("also_typed") or []}
    order_key = lambda i: (-(kws[i]["volume"] if kws[i]["volume"] is not None else -1), kws[i]["words"], kws[i]["keyword"])
    by_group = dict((g, sorted([i for i in range(n) if group[i] == g], key=order_key)) for g in ("primary", "secondary", "long_tail"))
    groups = dict((g, [K(i) for i in idxs]) for g, idxs in by_group.items())

    # ---- density + allocation -------------------------------------------------------------------------------------
    med = lambda idxs, default: (sorted(kws[i]["words"] for i in idxs)[len(idxs) // 2] if idxs else default)
    density = density_for(wc, med(by_group["primary"], 2), med(by_group["secondary"], 3), med(by_group["long_tail"], 5))
    if wc and wc < 150:
        n_sec, n_lt = 1, (1 if wc >= 80 else 0)
    elif wc:
        n_sec, n_lt = max(1, min(6, int(round(wc / 300.0)))), max(1, min(5, int(round(wc / 350.0))))
    else:
        n_sec, n_lt = 2, 2
    # primaries ordered so neighbouring outputs lead with different clusters
    prim, pool, seen_c = [], list(by_group["primary"]), None
    while pool:
        pick = next((i for i in pool if kws[i]["cluster"] != seen_c), pool[0])
        prim.append(pick)
        pool.remove(pick)
        seen_c = kws[pick]["cluster"]
    used = dict((i, 0) for i in range(n))
    dup_key = [" ".join(sorted(set(s for s in stems_of[i] if s not in STOP))) or kws[i]["keyword"] for i in range(n)]

    def take(cands, k, cluster, taken_sets):
        chosen = []
        for _ in range(k):
            left = [i for i in cands if i not in chosen and dup_key[i] not in [dup_key[c] for c in chosen]]  # never two orderings of one phrase
            if not left:
                break
            chosen.append(min(left, key=lambda i: (used[i], 0 if kws[i]["cluster"] == cluster else 1, order_key(i))))
        # an identical set to an earlier output is avoided when a swap exists
        if chosen and tuple(sorted(chosen)) in taken_sets:
            spare = [i for i in cands if i not in chosen and dup_key[i] not in [dup_key[c] for c in chosen]]
            if spare:
                chosen[-1] = min(spare, key=lambda i: (used[i], order_key(i)))
        for i in chosen:
            used[i] += 1
        return chosen
    allocation, sec_sets, lt_sets = [], set(), set()
    for o in range(n_out):
        p = prim[o % len(prim)] if prim else None
        cl = kws[p]["cluster"] if p is not None else None
        secs = take(by_group["secondary"], n_sec, cl, sec_sets)
        lts = take(by_group["long_tail"], n_lt, cl, lt_sets)
        if wc >= 150:  # keep the minimum uses inside the 3 % share
            budget = 0.03 * wc

            def floor_words():
                t = (_uses("primary", kws[p]["words"], wc)["min"] * kws[p]["words"]) if p is not None else 0
                return t + sum(kws[i]["words"] for i in secs) + sum(kws[i]["words"] for i in lts)
            while floor_words() > budget and (lts or len(secs) > 1):
                dropped = lts.pop() if lts else secs.pop()
                used[dropped] -= 1
        sec_sets.add(tuple(sorted(secs)))
        lt_sets.add(tuple(sorted(lts)))
        uses = {}
        if wc:
            if p is not None:
                uses[kws[p]["keyword"]] = _uses("primary", kws[p]["words"], wc)
            for i in secs:
                uses[kws[i]["keyword"]] = _uses("secondary", kws[i]["words"], wc)
            for i in lts:
                uses[kws[i]["keyword"]] = _uses("long_tail", kws[i]["words"], wc)
        allocation.append({"idx": o + 1, "primary": (kws[p]["keyword"] if p is not None else None), "secondary": [kws[i]["keyword"] for i in secs],
                           "long_tail": [kws[i]["keyword"] for i in lts], "uses": uses})
    if prim and len(prim) < n_out:
        gaps.append("%d primary keyword%s for %d outputs: primaries repeat, and the outputs are told apart by their secondary and long-tail sets."
                    % (len(prim), "" if len(prim) == 1 else "s", n_out))
    unused = [kws[i]["keyword"] for i in range(n) if used[i] == 0 and i not in prim]
    if unused:
        gaps.append("%d keyword%s not placed in any output (the outputs are full at this word count): %s%s."
                    % (len(unused), " is" if len(unused) == 1 else "s are", ", ".join(unused[:8]), "…" if len(unused) > 8 else ""))

    # ---- topic-matched allocation ---------------------------------------------------------------------------------
    # When each output has a subject, its keywords are the ones about that subject: the primary is the output's own
    # target (or the best-matching term with the most demand), and the supporting terms are related to that primary.
    # No output is padded with a keyword that is about something else, and no keyword serves two outputs.
    matched = 0
    if items_in and n:
        sets = [content(k["keyword"]) for k in kws]
        idf = _idf(sets)
        _d = {}
        for ss in sets:
            for x in ss:
                _d[x] = _d.get(x, 0) + 1
        generic = set(x for x, c in _d.items() if c > 0.4 * n)      # the category word itself ("coffee"): says nothing about which subject
        vmax = float(max([k["volume"] or 0 for k in kws] + [1]))
        dem = lambda i: math.log1p(kws[i]["volume"] or 0) / math.log1p(vmax)
        pos_bonus = lambda i: 0.1 if (kws[i].get("position") is not None and 4 <= kws[i]["position"] <= 20) else 0.0   # within reach of page one
        by_kw = dict((k["keyword"], i) for i, k in enumerate(kws))
        taken_p, taken_s = set(), set()
        new_alloc = []
        for o in range(n_out):
            it = next((x for x in items_in if str(x.get("idx")) == str(o + 1)), None) or {}
            t_stems = content(" ".join(str(it.get(f) or "") for f in ("topic", "angle", "reader_question")))
            t_core = content(" ".join(str(it.get(f) or "") for f in ("topic", "reader_question"))) - brand_stems
            t_topic = (content(str(it.get("topic") or "")) - brand_stems - generic) or t_core
            shortlist = []
            p = by_kw.get(str(it.get("target_keyword") or "").strip().lower())
            if p is not None and p in taken_p:
                p = None
            if p is None and t_stems:
                # the keyword must be about the output's subject (its words are in the topic) and should name what is
                # particular to it (the topic's own distinctive words are in the keyword); demand decides between equals
                def fit(i):
                    core = sets[i] - brand_stems or sets[i]
                    return 0.75 * _cover(core, t_core, idf) + 0.25 * _cover(core, t_stems, idf)
                cands = [(i, fit(i)) for i in range(n) if i not in taken_p and 2 <= kws[i]["words"] <= 5 and (sets[i] - brand_stems - generic) & t_core]
                cands = [(i, r) for i, r in cands if r >= 0.6]
                # a keyword almost nobody searches is not what an output is built around when better-searched ones fit
                top = max([kws[i]["volume"] or 0 for i, _r in cands] + [0])
                if top:
                    floor = max(0.01 * top, min(20, 0.2 * top))
                    cands = [(i, r) for i, r in cands if (kws[i]["volume"] or 0) >= floor] or cands
                if cands:
                    own = lambda i: -1.0 if sets[i] & brand_stems else 0.0      # a brand search is a brand mention, not the subject
                    names = lambda i: len(t_topic & sets[i]) / float(len(t_topic) or 1)
                    rank = lambda t: (round(t[1], 1) + 1.2 * names(t[0]) + 0.5 * dem(t[0]) + pos_bonus(t[0]) + own(t[0]), -kws[t[0]]["words"])
                    ranked = sorted(cands, key=rank, reverse=True)
                    shortlist = [{"keyword": kws[i]["keyword"], "demand": kws[i]["volume"], "position": kws[i].get("position"), "status": kws[i].get("status")} for i, _r in ranked[:14]]
                    p = ranked[0][0]
            if p is None:
                old = allocation[o] if o < len(allocation) else None
                p = by_kw.get(old["primary"]) if old and old.get("primary") else None
                if p in taken_p:
                    p = next((i for i in by_group["primary"] if i not in taken_p), None)
            if p is None:
                new_alloc.append(allocation[o] if o < len(allocation) else {"idx": o + 1, "primary": None, "secondary": [], "long_tail": [], "uses": {}})
                continue
            taken_p.add(p)
            matched += 1
            anchor = sets[p] | t_core
            core_p = sets[p] - brand_stems or sets[p]

            def related(i):
                core = sets[i] - brand_stems or sets[i]
                r = 0.8 * _cover(core, anchor, idf) + 0.2 * _cover(core, anchor | t_stems, idf)
                share = _cover(core_p, sets[i], idf)                      # carries the primary's own words
                same = 0.15 if kws[i].get("file_cluster") and kws[i].get("file_cluster") == kws[p].get("file_cluster") else 0.0
                return r + 0.4 * share + same - (0.3 if sets[i] & brand_stems else 0.0)
            pool_i = [i for i in range(n) if i != p and i not in taken_p and i not in taken_s and dup_key[i] != dup_key[p] and (sets[i] - brand_stems - generic) & anchor]
            scored = sorted([(related(i), i) for i in pool_i], key=lambda t: (-round(t[0], 2), -dem(t[1]), kws[t[1]]["keyword"]))
            scored = [(r, i) for r, i in scored if r >= 0.75]
            secs, lts, keys = [], [], set([dup_key[p]])
            branded = 0
            for r, i in scored:
                if dup_key[i] in keys:
                    continue
                first = kws[i]["keyword"].split()[0]
                if first in STOP or (first.isdigit() and kws[i]["words"] <= 3):      # a fragment of a longer search, not a phrase to write
                    continue
                if sets[i] & brand_stems:
                    if branded >= 1:      # one brand search at most: the rest are brand mentions the text makes anyway
                        continue
                    branded += 1
                if kws[i]["words"] >= 4 or QUESTION_WORDS.count(kws[i]["keyword"].split()[0]):
                    if len(lts) < n_lt and kws[i]["words"] <= 9:
                        lts.append(i)
                        keys.add(dup_key[i])
                elif len(secs) < n_sec:
                    secs.append(i)
                    keys.add(dup_key[i])
                if len(secs) >= n_sec and len(lts) >= n_lt:
                    break
            if wc >= 150:
                budget = 0.03 * wc
                fw = lambda: _uses("primary", kws[p]["words"], wc)["min"] * kws[p]["words"] + sum(kws[i]["words"] for i in secs) + sum(kws[i]["words"] for i in lts)
                while fw() > budget and (lts or len(secs) > 1):
                    (lts if lts else secs).pop()
            taken_s.update(secs + lts)
            uses = {}
            if wc:
                uses[kws[p]["keyword"]] = _uses("primary", kws[p]["words"], wc)
                for i in secs:
                    uses[kws[i]["keyword"]] = _uses("secondary", kws[i]["words"], wc)
                for i in lts:
                    uses[kws[i]["keyword"]] = _uses("long_tail", kws[i]["words"], wc)
            new_alloc.append({"idx": o + 1, "primary": kws[p]["keyword"], "secondary": [kws[i]["keyword"] for i in secs], "long_tail": [kws[i]["keyword"] for i in lts], "uses": uses,
                              "matched_to": str(it.get("topic") or "")[:160], "candidates": shortlist,
                              "demand": {"primary": kws[p]["volume"], "position": kws[p].get("position"), "status": kws[p].get("status"), "unit": demand_unit}})
        if matched:
            allocation = new_alloc
            gaps[:] = [g for g in gaps if "primaries repeat" not in g and "not placed in any output" not in g]
            thin = [a["idx"] for a in allocation if a.get("primary") and len(a["secondary"]) + len(a["long_tail"]) < 2]
            if thin:
                gaps.append("Output%s %s: fewer than two supporting keywords in the list are about the same subject, so none was added to make up the number."
                            % ("" if len(thin) == 1 else "s", ", ".join(str(t) for t in thin)))
            basis = (basis + "; " if basis else "") + "allocation: each output takes the keywords about its own subject (%d of %d outputs matched), and no keyword serves two outputs" % (matched, n_out)

    # ---- risks ----------------------------------------------------------------------------------------------------
    risks, by_key = [], {}
    in_use = set(x for a_ in allocation for x in [a_.get("primary")] + list(a_.get("secondary") or []) + list(a_.get("long_tail") or []) if x)
    for i, k in enumerate(kws):
        if n > 150 and k["keyword"] not in in_use:
            by_key.setdefault(dup_key[i], []).append(k["keyword"])
            continue
        forms, reasons = natural_forms(k["keyword"])
        if forms:
            risks.append({"keyword": k["keyword"], "issue": "ungrammatical", "natural_forms": forms,
                          "note": "Cannot be written word for word: %s. Write the natural form; it is counted as the keyword." % "; ".join(reasons)})
        toks = k["keyword"].split()
        rep = [t for j, t in enumerate(toks) if j and toks[j - 1] == t]
        if rep:
            risks.append({"keyword": k["keyword"], "issue": "double_wording", "natural_forms": [],
                          "note": "The keyword itself repeats \"%s\"; written verbatim it reads as a typing error. Use it once at most, or rephrase." % rep[0]})
        hit = [b for b in brand_terms if re.search(r"(?<![a-z0-9])%s(?![a-z0-9])" % re.escape(b), k["keyword"])]
        if hit:
            risks.append({"keyword": k["keyword"], "issue": "brand_conflict", "natural_forms": [],
                          "note": "Contains the brand term \"%s\": write the brand name as the brand spells it; it is a brand mention, so do not count it toward keyword density." % hit[0]})
        if k["words"] >= 7 or len(k["keyword"]) > 60:
            risks.append({"keyword": k["keyword"], "issue": "too_long", "natural_forms": [],
                          "note": "%d words: it cannot sit in a title or heading verbatim. Use it once, as a sentence or an FAQ question." % k["words"]})
        by_key.setdefault(dup_key[i], []).append(k["keyword"])
    for key, same in by_key.items():
        if len(same) > 1:
            for kw in same[1:]:
                if n > 150 and kw not in in_use:
                    continue
                risks.append({"keyword": kw, "issue": "near_duplicate", "natural_forms": [],
                              "note": "Same words as \"%s\" in another order or number. One phrase serves both; do not write the two side by side." % same[0]})
    for c in clusters:
        del c["_idx"], c["_head"]
    counts = {"total": n, "primary": len(groups["primary"]), "secondary": len(groups["secondary"]), "long_tail": len(groups["long_tail"])}
    log("kw_plan: %d keywords → %d primary, %d secondary, %d long-tail in %d clusters; %d outputs"
        % (n, counts["primary"], counts["secondary"], counts["long_tail"], len(clusters), n_out))
    return {"groups": groups, "clusters": clusters[:400], "density": density, "placements": placements, "allocation": allocation, "risks": risks[:200],
            "counts": counts, "basis": basis, "gaps": gaps, "corrections": corrections[:60], "left_out": {"count": len(left_out), "examples": left_out[:30]},
            "demand_unit": demand_unit, "matched_outputs": matched}


# ----------------------------------------------------------------------------------------------------------------------
# kw_check
# ----------------------------------------------------------------------------------------------------------------------
def find_keyword(text, keyword):
    """Occurrences of `keyword` in `text` → [{"kind":"exact"|"variant", "start":token index, "end":token index (exclusive), "span":(char start, char end)}].
    exact = the same words in the same order; variant = inflected words, up to two small words between the keyword's words,
    or the keyword's words in another order with only small words between them (the natural form of a search phrase)."""
    spans = [(m.group(0).lower().replace("’", "'"), m.start(), m.end()) for m in _TOK.finditer(text or "")]
    raw = [s[0] for s in spans]
    st = [stem(t) for t in raw]
    kraw = tokens(keyword)
    if not kraw or not raw:
        return []
    kst = [stem(t) for t in kraw]
    content = [s for t, s in zip(kraw, kst) if t not in STOP] or kst
    n, out, i = len(kraw), [], 0
    while i < len(raw):
        end, kind = None, None
        if raw[i:i + n] == kraw:
            end, kind = i + n, "exact"
        elif st[i] == content[0]:
            p, ok = i + 1, True
            for c in content[1:]:
                skipped = 0
                while p < len(st) and st[p] != c and raw[p] in STOP and skipped < 2:
                    p += 1
                    skipped += 1
                if p < len(st) and st[p] == c:
                    p += 1
                else:
                    ok = False
                    break
            if ok:
                end, kind = p, "variant"
        if end is None and len(content) >= 2 and st[i] in content:
            need, p = list(content), i
            while p < len(st) and need and p - i < len(content) + 3:
                if st[p] in need:
                    need.remove(st[p])
                elif raw[p] not in STOP:
                    break
                p += 1
            if not need:
                end, kind = p, "variant"
        if end is not None:
            out.append({"kind": kind, "start": i, "end": end, "span": (spans[i][1], spans[end - 1][2])})
            i = end
        else:
            i += 1
    return out


_BARE_VERBS = "buy|order|purchase|get|find|hire|book|shop|download|compare|rent|sell"


def _forced_reasons(sentence, occ, keyword, is_paragraph):
    """Why this occurrence reads as pasted in rather than written. → [why]"""
    why = []
    a, b = occ["span"]
    before, after, piece = sentence[:a], sentence[b:], sentence[a:b]
    forms, _r = natural_forms(keyword)
    if occ["kind"] == "exact" and forms:
        why.append("the phrase is in search-query word order; a person would write \"%s\"" % forms[0])
    if not before.strip("\"'“‘([ ") and piece[:1].islower() and is_paragraph:
        why.append("the sentence starts with the keyword in lower-case")
    if is_paragraph and not before.strip() and not re.sub(r"[.!?…\"'”’)\s]+$", "", after):
        why.append("the keyword stands alone as a sentence")
    if re.search(r",\s*$", before) and re.match(r"\s*,", after):
        nxt = re.match(r"\s*,\s*(\w+)", after)
        prev_seg = before.rstrip().rstrip(",").split(",")[-1].strip() if "," in before.rstrip().rstrip(",") else None
        in_list = (nxt and nxt.group(1).lower() in ("and", "or")) or (prev_seg is not None and len(prev_seg.split()) <= 3)
        if not in_list:
            why.append("the keyword sits between commas with nothing linking it to the sentence")
    m = re.search(r"\b(for|of|with|in|on|about|at|the|a|an)\s+$", before, re.I)
    first = re.match(r"\w+", piece)
    if m and first and re.match(r"^(?:%s)$" % _BARE_VERBS, first.group(0), re.I) and occ["kind"] == "exact" and len(tokens(keyword)) >= 2:
        if not (m.group(1).lower() in ("the", "a", "an") and first.group(0).lower() in ("order", "purchase", "book", "shop", "rent", "find", "download", "hire")):
            why.append("\"%s %s …\" — a bare verb cannot follow \"%s\"" % (m.group(1), first.group(0), m.group(1)))
    if re.search(r"\b(?:a|an)\s+$", before, re.I) and re.match(r"(?:best|cheapest|latest|top)\b", piece, re.I):
        why.append("\"%s %s\" — a superlative takes \"the\"" % (before.split()[-1], piece.split()[0]))
    if re.search(r"\bnear me\b", piece, re.I) and not re.search(r"[\"“‘']\s*$", before):
        why.append("\"near me\" only makes sense typed by a searcher; in copy it is \"near you\"")
    low_places = [p for p in piece.split() if p in PLACES and p != "us"]  # case-sensitive: only a place written in lower-case
    if low_places and occ["kind"] == "exact":
        why.append("the place name \"%s\" is in lower-case, as typed into a search box" % low_places[0])
    return why


def _has(text, keyword):
    return bool(keyword) and bool(text) and bool(find_keyword(text, keyword))


def _strs(v):
    """Flatten a meta value (str, list of str, list of dicts) to a list of strings."""
    if v is None:
        return []
    if isinstance(v, str):
        return [v] if v.strip() else []
    if isinstance(v, dict):
        return [str(x) for x in v.values() if isinstance(x, str) and x.strip()]
    if isinstance(v, (list, tuple)):
        out = []
        for x in v:
            out.extend(_strs(x))
        return out
    return [str(v)]


def kw_check(inp):
    inp = inp or {}
    text = inp.get("text") or ""
    if not isinstance(text, str):
        raise ValueError("kw_check: text must be a string")
    meta = inp.get("meta") or {}
    item = inp.get("item") or {}
    kind = inp.get("kind")
    density = inp.get("density") or {}
    kw_groups = []
    if item.get("primary"):
        kw_groups.append((str(item["primary"]).strip().lower(), "primary"))
    for g in ("secondary", "long_tail"):
        for k in item.get(g) or []:
            if str(k).strip() and str(k).strip().lower() not in [x[0] for x in kw_groups]:
                kw_groups.append((str(k).strip().lower(), g))
    empty = {"score": None, "keywords": [], "placements": [], "stuffing": [], "double_wording": [], "forced": [], "total_keyword_pct": None,
             "notes": ["No keywords were planned for this output."]}
    if not kw_groups:
        return empty
    notes = []
    blocks = md_blocks(text)
    # units: every heading, list item and sentence, in reading order
    units = []
    for b in blocks:
        if b["type"] == "heading":
            units.append({"text": b["text"], "type": "heading", "level": b["level"]})
        elif b["type"] == "list":
            for it in b["items"]:
                for s in sentences(it):
                    units.append({"text": s, "type": "list"})
        elif b["type"] == "paragraph":
            for s in sentences(b["text"]):
                units.append({"text": s, "type": "paragraph"})
        elif b["type"] == "table":
            units.append({"text": b["text"], "type": "table"})
    all_text = "\n".join(u["text"] for u in units)
    total_words = len(words(all_text))
    total_tokens = sum(len(tokens(u["text"])) for u in units)
    if total_words == 0:
        notes.append("The text is empty: every keyword is missing and no density could be measured.")
    uses = item.get("uses") or {}
    result_kw, stuffing, forced, covered = [], [], [], 0
    covered_by_unit = [set() for _ in units]
    # longer keywords first, so a use of "tea powder" inside "assam tea powder" is known to be nested
    longer_ranges = [[] for _ in units]
    rows = {}
    for kw, grp in sorted(kw_groups, key=lambda t: -len(tokens(t[0]))):
        exact = variants = nested = 0
        in_units, alone_units, own_ranges = [], [], []
        for ui, u in enumerate(units):
            occ = find_keyword(u["text"], kw)
            in_units.append(len(occ))
            alone = 0
            for o in occ:
                if any(a <= o["start"] and o["end"] <= b and (b - a) > (o["end"] - o["start"]) for a, b in longer_ranges[ui]):
                    nested += 1
                else:
                    alone += 1
                own_ranges.append((ui, o["start"], o["end"]))
                if o["kind"] == "exact":
                    exact += 1
                else:
                    variants += 1
                covered_by_unit[ui].update(range(o["start"], o["end"]))
                if u["type"] in ("paragraph", "list") and len(forced) < 30:
                    reasons = _forced_reasons(u["text"], o, kw, u["type"] == "paragraph")
                    if reasons:
                        forced.append({"keyword": kw, "sentence": u["text"][:300], "why": "; ".join(reasons)})
            alone_units.append(alone)
        for ui, a, b in own_ranges:
            longer_ranges[ui].append((a, b))
        count = exact + variants
        rng = uses.get(kw) if isinstance(uses.get(kw), dict) else None
        if rng is None:
            rng = _uses(grp, len(kw.split()), total_words or density.get("word_count") or 0) or {"min": 1, "max": None}
        lo, hi = rng.get("min"), rng.get("max")
        if count == 0 and (lo or 0) >= 1:
            status = "missing"
        elif lo is not None and count < lo:
            status = "under"
        elif hi is not None and count - nested > hi:  # uses inside a longer planned keyword are that keyword's, not extra ones
            status = "over"
        else:
            status = "ok"
        pct = safe_div(100.0 * count * len(tokens(kw)), total_words)
        rows[kw] = {"keyword": kw, "group": grp, "count": count, "exact": exact, "variants": variants, "nested": nested, "min": lo, "max": hi, "status": status,
                    "density_pct": (round(pct, 2) if pct is not None else None)}
        # stuffing: twice in one sentence; in 3+ sentences in a row
        twice = [units[ui]["text"] for ui, c in enumerate(alone_units) if c >= 2 and units[ui]["type"] in ("paragraph", "list", "heading")]
        if twice:
            stuffing.append({"keyword": kw, "note": "Used twice in one sentence (%d sentence%s): \"%s\"" % (len(twice), "" if len(twice) == 1 else "s", twice[0][:200])})
        run = best = 0
        for ui, c in enumerate(in_units):
            if units[ui]["type"] != "paragraph":
                continue
            run = run + 1 if c else 0
            best = max(best, run)
        if best >= 3:
            stuffing.append({"keyword": kw, "note": "Appears in %d sentences in a row." % best})
    result_kw = [rows[kw] for kw, _g in kw_groups]
    covered = sum(len(s) for s in covered_by_unit)
    total_pct = safe_div(100.0 * covered, total_tokens)
    total_pct = round(total_pct, 2) if total_pct is not None else None
    pct_max = density.get("all_keywords_pct_max") if "all_keywords_pct_max" in density else (3.0 if total_words >= 150 else None)
    if total_pct is not None and pct_max is not None and total_pct > float(pct_max):
        stuffing.append({"keyword": "(all keywords)", "note": "Keywords make up %.2f %% of the words; the limit is %s %%." % (total_pct, pct_max)})

    # double wording: a keyword pasted so its words repeat back to back
    kw_tokens = set(t for kw, _g in kw_groups for t in tokens(kw) if t not in STOP)
    double, seen_d = [], set()
    for u in units:
        if u["type"] == "table":
            continue
        for seg in re.split(r"[,;:()\[\]\u2014\u2013\"\u201c\u201d|/]", u["text"]):  # a repeat across punctuation is a list, not a paste
            toks = tokens(seg)
            j = 0
            while j < len(toks):
                hit = None
                for size in (3, 2, 1):
                    a, b = toks[j:j + size], toks[j + size:j + 2 * size]
                    if len(b) == size and a == b and any(t in kw_tokens for t in a):
                        hit = " ".join(a + b)
                        j += 2 * size
                        break
                if hit:
                    if (hit, u["text"]) not in seen_d and len(double) < 20:
                        seen_d.add((hit, u["text"]))
                        double.append({"text": hit, "sentence": u["text"][:300]})
                else:
                    j += 1

    # placements
    primary = item.get("primary") and str(item["primary"]).strip().lower()
    secondary = [k for k, g in kw_groups if g == "secondary"]
    long_tail = [k for k, g in kw_groups if g == "long_tail"]
    lead = primary or (secondary[0] if secondary else kw_groups[0][0])
    heads = [b for b in blocks if b["type"] == "heading"]
    body_units = [u for u in units if u["type"] in ("paragraph", "list")]
    body_words_text = " ".join(u["text"] for u in body_units)
    opening = " ".join(body_words_text.split()[:100])
    closing = " ".join(body_words_text.split()[-120:])
    h1s = _strs(meta.get("h1")) or [h["text"] for h in heads if h["level"] == 1]
    h2s = [h["text"] for h in heads if h["level"] == 2]
    alts = [a.get("alt") for a in (meta.get("alt_texts") or []) if isinstance(a, dict) and a.get("alt")] + \
           [a for a in (meta.get("alt_texts") or []) if isinstance(a, str)] + [i["alt"] for i in md_parts(text)["images"] if i["alt"]]
    faq_q = [f.get("q") or f.get("question") or "" for f in (meta.get("faqs") or []) if isinstance(f, dict)] + \
            [h["text"] for h in heads if h["level"] >= 2 and h["text"].strip().endswith("?")]
    tags = [re.sub(r"[^a-z0-9]", "", str(t).lower()) for t in (meta.get("hashtags") or [])] + [m.lower() for m in re.findall(r"(?<!\w)#([A-Za-z0-9_]+)", text)]
    hook = (_strs(meta.get("hook")) or ([units[0]["text"]] if units else []))
    slug_text = " ".join(_strs(meta.get("slug"))).replace("-", " ").replace("_", " ").replace("/", " ")

    def any_kw(texts, kws_):
        for k in kws_:
            for t in texts:
                if _has(t, k):
                    return k
        return None

    def tag_hit(kws_):
        for k in kws_:
            joined = "".join(tokens(k))
            if joined and any(joined == t or (len(joined) > 5 and joined in t) for t in tags):
                return k
        return None

    def slug_hit(k):
        if not k:
            return None
        need = [s for t, s in zip(tokens(k), _stems(k)) if t not in STOP]
        have = _stems(slug_text)
        return k if need and all(s in have for s in need) else None
    lead_l = [lead]
    place_data = {
        "meta_title": (bool(_strs(meta.get("meta_title"))), lambda: any_kw(_strs(meta.get("meta_title")), lead_l)),
        "meta_description": (bool(_strs(meta.get("meta_description"))), lambda: any_kw(_strs(meta.get("meta_description")), lead_l)),
        "url_slug": (bool(slug_text.strip()), lambda: slug_hit(lead)),
        "h1": (bool(h1s), lambda: any_kw(h1s, lead_l)),
        "opening": (bool(opening), lambda: any_kw([opening], lead_l)),
        "h2": (bool(h2s), lambda: any_kw(h2s, secondary + long_tail + lead_l)),
        "body": (bool(body_words_text), lambda: any_kw([u["text"] for u in body_units], lead_l)),
        "alt_text": (bool(alts), lambda: any_kw(alts, lead_l + secondary)),
        "faq": (bool(faq_q), lambda: any_kw(faq_q + [f.get("a") or "" for f in (meta.get("faqs") or []) if isinstance(f, dict)], long_tail + lead_l)),
        "infographic": (bool(_strs(meta.get("infographic"))), lambda: any_kw(_strs(meta.get("infographic")), lead_l)),
        "closing": (bool(closing) and len(body_units) >= 4, lambda: any_kw([closing], lead_l)),
        "hashtags": (bool(tags), lambda: tag_hit(lead_l + secondary)),
        "hook": (bool(hook), lambda: any_kw(hook, lead_l)),
    }
    placements, missed, absent = [], [], []
    expected_places = set(_FAMILY_PLACES[kind_family(kind)])
    for place in ["meta_title", "meta_description", "url_slug", "h1", "opening", "h2", "body", "alt_text", "faq", "infographic", "closing", "hashtags", "hook"]:
        expected = place in expected_places
        if not expected:
            continue
        present, fn = place_data[place]
        hit_kw = fn() if present else None
        if place == "faq" and not long_tail:
            expected = False  # nothing was planned for the FAQ
        if place == "infographic" and not present:
            expected = False
        placements.append({"place": place, "expected": expected, "present": present, "hit": bool(hit_kw), "keyword": hit_kw or (lead if expected else None)})
        if expected and present and not hit_kw:
            missed.append(place)
        if expected and not present:
            absent.append(place)
    if absent:
        notes.append("Not supplied, so not checked: %s." % ", ".join(absent))

    # score
    score = 100.0
    weights = {"primary": {"missing": 30, "under": 10, "over": 12}, "secondary": {"missing": 8, "under": 3, "over": 6}, "long_tail": {"missing": 5, "under": 2, "over": 5}}
    caps, spent = {"primary": 40, "secondary": 24, "long_tail": 15}, {"primary": 0, "secondary": 0, "long_tail": 0}
    for k in result_kw:
        pen = weights[k["group"]].get(k["status"], 0)
        pen = min(pen, caps[k["group"]] - spent[k["group"]])
        spent[k["group"]] += pen
        score -= pen
    score -= min(30, 10 * len(stuffing))
    score -= min(20, 10 * len(double))
    score -= min(24, 8 * len(forced))
    heavy = {"meta_title": 6, "h1": 6, "opening": 6, "url_slug": 4, "meta_description": 4}
    score -= min(24, sum(heavy.get(p, 3) for p in missed))
    score = int(round(max(0.0, min(100.0, score))))
    for k in result_kw:
        if k["status"] == "missing":
            notes.append("\"%s\" (%s) is not in the text." % (k["keyword"], k["group"].replace("_", "-")))
        elif k["status"] == "over":
            notes.append("\"%s\" is used %d times on its own; the most that reads naturally here is %s." % (k["keyword"], k["count"] - k["nested"], k["max"]))
        elif k["status"] == "under":
            notes.append("\"%s\" is used %d time%s; the plan asks for at least %s." % (k["keyword"], k["count"], "" if k["count"] == 1 else "s", k["min"]))
    if missed:
        notes.append("Keyword not found where the plan places it: %s." % ", ".join(missed))
    return {"score": score, "keywords": result_kw, "placements": placements, "stuffing": stuffing, "double_wording": double, "forced": forced,
            "total_keyword_pct": total_pct, "notes": notes}


def plan(inp):
    return kw_plan(inp)


def check(inp):
    return kw_check(inp)


COMMANDS = {"kw_extract": kw_extract, "kw_plan": kw_plan, "kw_check": kw_check}
