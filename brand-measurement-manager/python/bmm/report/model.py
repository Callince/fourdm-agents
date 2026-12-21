"""The report's reading of the input document: tidy text, pair a figure with its comparison, find facts that chart together.

Nothing here computes a figure. `value` is used only to order bars and to size them; every printed number is a `display`
string that arrived in the input.
"""
import re

PARTS = [
    (1, "Part 1 · Performance", "Campaigns and spend, how far the funnel is filled, and which narratives work."),
    (2, "Part 2 · Website audience", "How people move through the site, who they are, the segments worth nurturing, and brand connect."),
    (3, "Part 3 · SEO achievements", "What organic search achieved in the period and what it did for the brand."),
]
KIND = {"win": "Win", "risk": "Risk", "opportunity": "Opportunity", "learning": "Learning"}
HORIZON = {"now": "Do now", "next": "Do next", "later": "Later"}
PREV_SUFFIX = (".prev", ".before")
SIDE_SUFFIX = (".prev", ".before", ".change", ".baseline", ".vs_baseline")
METRIC_WORDS = re.compile(
    r"\b(spend|share|ctr|cpc|cpm|cpa|roas|rate|clicks?|sessions?|score|fill|reach|reached|cost|conversions?|impressions?|position|lift|visitors?|users?|"
    r"key events?|views?|revenue|frequency|leads?|engaged|engagement|change|trend|interval|size|available|planned|pages per session|"
    r"difference|relative|against|versus|low end|high end|other|rest|average|index|ctr|cvr|low|high|diff|ci|prev|before|after|start|end)\b", re.I)
# a ranking position is better when it is smaller, so it is never drawn as a bar
NO_BARS = re.compile(r"\bposition\b", re.I)
_CTRL = re.compile(u"[\x00-\x08\x0b\x0c\x0e-\x1f￾￿]")


def clean(s):
    """Text safe for an Office file: no control characters, single spaces."""
    if s is None:
        return ""
    return _CTRL.sub("", str(s)).replace("\r", "").strip()


def num(v):
    try:
        if v is None or isinstance(v, bool):
            return None
        f = float(v)
        return f if f == f and abs(f) != float("inf") else None
    except (TypeError, ValueError):
        return None


def cut(text, limit):
    """Shorten at a sentence end where one exists inside the limit, else at a word, with an ellipsis. Never alters a figure."""
    t = clean(text)
    if len(t) <= limit:
        return t
    head = t[:limit]
    stop = max(head.rfind(". "), head.rfind("; "))
    if stop >= limit * 0.5:
        return head[: stop + 1]
    sp = head.rfind(" ")
    return (head[:sp] if sp > limit * 0.5 else head).rstrip(" ,;:") + "…"


def basis_of(f):
    b = (f or {}).get("basis") or "observed"
    return b if b in ("observed", "estimated", "assumed") else "observed"


def marked(f):
    """The display string, with a mark when the figure was not directly observed."""
    d = clean((f or {}).get("display"))
    b = basis_of(f)
    return d if b == "observed" or not d else "%s (%s)" % (d, b)


def base_label(label):
    return re.sub(r",\s*(this period|the period|now)\s*$", "", clean(label), flags=re.I)


def facts_of(section):
    out, seen = [], set()
    for f in (section or {}).get("facts") or []:
        if not isinstance(f, dict) or not f.get("id") or f["id"] in seen or not clean(f.get("display")):
            continue
        seen.add(f["id"])
        out.append(f)
    return out


def _is_side(f):
    i = f["id"]
    if i.endswith((".prev", ".change", ".baseline", ".vs_baseline")):
        return True
    return i.endswith(".before") and "comparison period" in clean(f.get("label")).lower()


def trios(facts):
    """Figures that come with a comparison: [{fact, prev, change, label}] in the order the module listed them."""
    by = {f["id"]: f for f in facts}
    rows = []
    for f in facts:
        if _is_side(f):
            continue
        prev = by.get(f["id"] + ".prev")
        if prev is None:
            b = by.get(f["id"] + ".before")
            prev = b if b is not None and _is_side(b) else None
        chg = by.get(f["id"] + ".change")
        if prev is not None or chg is not None:
            rows.append({"fact": f, "prev": prev, "change": chg, "label": base_label(f.get("label"))})
    return rows


def singles(facts):
    """Facts that are not one side of a comparison row (those are printed in the KPI table)."""
    paired = set()
    for r in trios(facts):
        paired.add(r["fact"]["id"])
        for k in ("prev", "change"):
            if r[k] is not None:
                paired.add(r[k]["id"])
    return [f for f in facts if f["id"] not in paired and not f["id"].endswith((".baseline", ".vs_baseline"))]


def display_class(f):
    """What kind of figure a display string is, so only like is charted with like."""
    u = clean(f.get("unit")).lower()
    d = clean(f.get("display"))
    if d[:1] in u"+-−":
        return "signed"
    if u in ("currency", "money") or d[:1] in u"₹$€£" or re.match(r"^(AED|INR|USD|EUR|GBP)\s", d):
        return "currency"
    if u in ("pct", "percent") or d.endswith("%"):
        return "pct"
    if u == "pts" or d.endswith("pts") or d.endswith("points"):
        return "pts"
    if u == "x" or d.endswith(u"×") or re.match(r"^[\d.,]+x$", d):
        return "x"
    if re.match(r"^[\d.,]+(\s?(K|L|Cr|M|B|k|m))?$", d):
        return "count" if u in ("", "count", "int", "num", "index", "score") else u
    return "text"


def _tokens(s):
    return clean(s).split(" ")


def _common(labels):
    toks = [_tokens(l) for l in labels]
    n = min(len(t) for t in toks)
    p = 0
    while p < n and all(t[p] == toks[0][p] for t in toks):
        p += 1
    s = 0
    while s < n - p and all(t[-1 - s] == toks[0][-1 - s] for t in toks):
        s += 1
    return p, s, toks


_EDGE = u" ,;:—–-·"


def families(facts, limit=3, max_bars=10):
    """Sets of facts that are the same measure across different things (platforms, segments, narratives …), found from
    ids that differ in one place and labels that differ in one span. Returned largest first:
    [{title, group, cls, rows: [{label, value, display, basis}], of}]"""
    pool = [f for f in facts if not _is_side(f) and not f["id"].endswith((".baseline", ".vs_baseline")) and num(f.get("value")) is not None
            and "comparison period" not in clean(f.get("label")).lower()]
    buckets = {}
    for f in pool:
        parts = f["id"].split(".")
        cls = display_class(f)
        if len(parts) < 3 or cls in ("text", "signed"):
            continue
        for i in range(1, len(parts)):
            key = (len(parts), tuple(parts[:i]), tuple(parts[i + 1:]), clean(f.get("group")), cls)
            buckets.setdefault(key, []).append(f)
    found = []
    for key, members in buckets.items():
        if len(members) < 3:
            continue
        labels = [base_label(m.get("label")) for m in members]
        p, s, toks = _common(labels)
        # a bracket opened in the part that varies is closed there too: "(Google" + "Ads)" stays whole
        while s > 0 and any(" ".join(t[p:len(t) - s]).count("(") != " ".join(t[p:len(t) - s]).count(")") for t in toks):
            s -= 1
        if p + s == 0:
            continue
        varying = [m["id"].split(".")[len(key[1])].replace("_", " ") for m in members]
        if sum(1 for v in varying if METRIC_WORDS.search(v)) * 2 >= len(varying):
            continue
        resid = [" ".join(t[p:len(t) - s]).strip(_EDGE + u"“”\"'") for t in toks]
        if any(not r for r in resid) or len(set(resid)) < len(resid):
            continue
        const = " ".join(toks[0][:p] + toks[0][len(toks[0]) - s:])
        # the constant part must name the measure; the part that varies must name the thing, not another measure
        if NO_BARS.search(const) or not METRIC_WORDS.search(const) or sum(1 for r in resid if METRIC_WORDS.search(r)) * 2 > len(resid):
            continue
        head, tail = " ".join(toks[0][:p]).strip(_EDGE), " ".join(toks[0][len(toks[0]) - s:]).strip(_EDGE)
        title = (head + u" … " + tail) if head and tail else ((head + u" …") if head else (u"… " + tail))
        title = title[:1].upper() + title[1:]
        rows = [{"label": r, "value": num(m.get("value")), "display": clean(m.get("display")), "basis": basis_of(m)} for r, m in zip(resid, members)]
        rows.sort(key=lambda r: (-abs(r["value"]), r["label"]))
        found.append({"title": title, "group": key[3], "cls": key[4], "rows": rows[:max_bars], "of": len(rows), "ids": sorted(m["id"] for m in members)})
    found.sort(key=lambda b: (-len(b["rows"]), b["title"]))
    picked, used, groups = [], set(), set()
    for prefer_new_group in (True, False):
        for b in found:
            if len(picked) >= limit:
                break
            ids = set(b["ids"])
            if ids & used or (prefer_new_group and b["group"] in groups):
                continue
            picked.append(b)
            used |= ids
            groups.add(b["group"])
    return picked


def compare_rows(facts, limit=6):
    """Comparison rows where both sides carry a number, for the now-against-before chart."""
    rows = []
    for r in trios(facts):
        a, b = num(r["fact"].get("value")), num((r["prev"] or {}).get("value"))
        if a is None or b is None or (a == 0 and b == 0) or a < 0 or b < 0:
            continue
        rows.append({"label": r["label"], "now": a, "before": b, "now_display": clean(r["fact"].get("display")), "before_display": clean(r["prev"].get("display")),
                     "change_display": clean((r["change"] or {}).get("display")), "basis": basis_of(r["fact"])})
        if len(rows) >= limit:
            break
    return rows


def md_blocks(text):
    """Very small markdown → [("h"|"p"|"li", text)] with **bold** left in place for the writer to split."""
    out = []
    for block in re.split(r"\n{2,}", clean(text)):
        lines = [l.strip() for l in block.split("\n") if l.strip()]
        para = []
        for l in lines:
            if re.match(r"^#{1,4}\s+", l):
                if para:
                    out.append(("p", " ".join(para)))
                    para = []
                out.append(("h", re.sub(r"^#{1,4}\s+", "", l)))
            elif re.match(u"^[-*•]\\s+", l):
                if para:
                    out.append(("p", " ".join(para)))
                    para = []
                out.append(("li", re.sub(u"^[-*•]\\s+", "", l)))
            else:
                para.append(l)
        if para:
            out.append(("p", " ".join(para)))
    return out


def bold_runs(text):
    """"a **b** c" → [("a ", False), ("b", True), (" c", False)]"""
    out = []
    for i, piece in enumerate(re.split(r"\*\*([^*]+)\*\*", text)):
        if piece:
            out.append((piece, i % 2 == 1))
    return out


def plain(text):
    return re.sub(r"\*\*([^*]+)\*\*", r"\1", clean(text))


def source_line(src, what="read"):
    """How a read was produced, in words — printed wherever a headline or finding appears."""
    s = src or {}
    if s.get("source") == "council":
        who = ""
        if s.get("analysts_of"):
            who = ", %s of %s analysts answered" % (s.get("analysts") or 0, s["analysts_of"])
        when = " on %s" % clean(s.get("read_at"))[:10] if s.get("read_at") else ""
        return "Insight council %s%s%s." % (what, when, who)
    return "Rules %s: written by code from thresholds on the measured figures. No council read exists for this period." % what


def all_gaps(doc):
    """[(section title, gap)] without repeats."""
    out, seen = [], set()
    for g in doc.get("gaps") or []:
        t = clean(g)
        if t and t not in seen:
            seen.add(t)
            out.append(("Whole report", t))
    for s in doc.get("sections") or []:
        if s.get("error"):
            t = "%s could not be measured for this period: %s" % (clean(s.get("title")), clean(s["error"]))
            if t not in seen:
                seen.add(t)
                out.append((clean(s.get("title")), t))
        for g in s.get("gaps") or []:
            t = clean(g)
            if t and t not in seen:
                seen.add(t)
                out.append((clean(s.get("title")), t))
    return out


def method_notes(doc):
    cmp_ = doc.get("compare")
    notes = [
        "Every figure in this report was computed from stored rows of the brand's own accounts (ad platforms, GA4, Search Console, organic social) for the period shown. No model supplied or computed a number.",
        ("Changes compare the period with %s to %s." % (cmp_.get("from"), cmp_.get("to"))) if cmp_ else "No comparison period was chosen, so no changes are shown.",
        "A figure marked estimated or assumed was not directly observed. Reach is not additive across periods: where a platform gave no exact figure, the report states a floor.",
        "A dash means the figure could not be measured. Nothing is filled in; the section on what could not be measured lists each gap and its cause.",
        "Charts are drawn from the same figures as the tables. Bar lengths use the stored values; every label is the figure exactly as printed in the tables.",
        "Findings marked as a council read were written by several models reading the same facts, merged by a chair and checked against the figures. Findings marked as a rules read were written by code from thresholds.",
    ]
    if doc.get("is_demo"):
        notes.insert(0, "This report is built on the demo brand: synthetic data that runs through the same measurement as a real brand.")
    for m in doc.get("method") or []:
        if clean(m):
            notes.append(clean(m))
    return notes
