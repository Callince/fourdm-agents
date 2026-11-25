"""Evidence and accuracy auditor (Agent 22) — the code checks that are the floor under every report.

    audit_run {payload_path}   payload: {reports[{agent, output, markdown}], required{agent: [keys]}, tracked[], work_items[], merged[], brief_numbers[]}

Per report:
  • every required output key is present;
  • every action cites evidence, and every cited evidence id exists in that report's evidence[];
  • every number quoted in the markdown is traceable to a number in that agent's own output
    (tolerant of thousands separators, rounding to the decimals shown, % of a 0-1 ratio, k / M / lakh / crore).
Verdict: passed (nothing failed) · corrected (only near-miss rounding or a dangling evidence id, which the work plan
copy drops) · flagged (anything else) — with every flagged claim listed.
Across reports: one target page per keyword, the same metric not reported with two values, portfolio keywords ⊆ tracked
keywords, and the work plan covers every priority-1 action.

What is NOT checked (stated in the result): whole numbers under 100 in running prose with no unit ("top 10", "28 days")
— they are wording, not data; in tables they are checked.
"""
import bisect, json, math, os, re

from scm.util import log

COMMON = ["actions", "evidence", "coverage"]
WORKSTREAMS = ("technical", "content", "architecture", "authority", "ai", "local", "conversion", "tracking")
OWNERS = ("developer", "writer", "seo", "pr", "designer")
NUM = re.compile(r"(?<![A-Za-z0-9_./])([₹$€£]\s?)?(\d{1,3}(?:,\d{2,3})+(?:\.\d+)?|\d+(?:\.\d+)?)(\s?%|\s?(?:k|K|M|mn|bn|L|Cr|lakh|lakhs|crore|crores)\b)?(?![A-Za-z0-9_]|\.\d|:\d|/\d|-\d{2}\b)")
SCALE = {"k": 1e3, "K": 1e3, "M": 1e6, "mn": 1e6, "bn": 1e9, "L": 1e5, "lakh": 1e5, "lakhs": 1e5, "Cr": 1e7, "crore": 1e7, "crores": 1e7}
MONTHS = r"(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*"


def _clean(md):
    md = re.sub(r"```.*?```", " ", md, flags=re.S)
    md = re.sub(r"`[^`\n]*`", " ", md)
    md = re.sub(r"\]\([^)]*\)", "]", md)
    md = re.sub(r"https?://\S+", " ", md)
    md = re.sub(r"(?<![\w/])/[A-Za-z0-9_\-./{}]+", " ", md)                 # site paths (/s2/price)
    md = re.sub(r"\b\d{4}-\d{2}(?:-\d{2})?(?:T[\d:.]+Z?)?\b", " ", md)       # ISO dates and months
    md = re.sub(r"\b\d{1,2}\s+%s(?:\s+\d{4})?\b" % MONTHS, " ", md)          # 14 Nov 2026
    md = re.sub(r"\b%s\s+\d{1,2}(?:,\s*\d{4})?\b" % MONTHS, " ", md)         # Nov 14, 2026
    md = re.sub(r"\b%s\s+\d{4}\b" % MONTHS, " ", md)                         # Nov 2026
    md = re.sub(r"\b[A-Z]{1,5}-\d{1,4}\b", " ", md)                          # action / evidence ids
    md = re.sub(r"\b\d{1,2}:\d{2}(?::\d{2})?\b", " ", md)                    # clock times
    md = re.sub(r"\b(?:19|20)\d{2}\b", " ", md)                              # years
    return md


def _numbers_in_text(s):
    out = []
    for m in NUM.finditer(s):
        raw = m.group(2)
        try:
            v = float(raw.replace(",", ""))
        except ValueError:
            continue
        suffix = (m.group(3) or "").strip()
        dec = len(raw.split(".")[1]) if "." in raw else 0
        out.append({"text": m.group(0).strip(), "value": v, "dec": dec, "pct": suffix == "%", "scale": SCALE.get(suffix), "sep": "," in raw, "money": bool(m.group(1)), "start": m.start()})
    return out


def _pool(output, extra):
    """Every number the report may legitimately quote: numeric leaves, numbers inside its strings, list lengths."""
    vals = set()

    def walk(o, depth=0):
        if depth > 12:
            return
        if isinstance(o, bool) or o is None:
            return
        if isinstance(o, (int, float)):
            if math.isfinite(o):
                vals.add(abs(float(o)))
            return
        if isinstance(o, str):
            if len(o) < 20000:
                for n in _numbers_in_text(_clean(o)):
                    vals.add(abs(n["value"]) * (n["scale"] or 1))
                    vals.add(abs(n["value"]))
            return
        if isinstance(o, dict):
            vals.add(float(len(o)))
            for v in o.values():
                walk(v, depth + 1)
            return
        if isinstance(o, (list, tuple)):
            vals.add(float(len(o)))
            for v in o:
                walk(v, depth + 1)

    walk(output)
    for x in extra or []:
        if isinstance(x, (int, float)) and math.isfinite(x):
            vals.add(abs(float(x)))
    return sorted(vals)


def _nearest(pool, x):
    if not pool:
        return None
    i = bisect.bisect_left(pool, x)
    best = None
    for j in (i - 1, i):
        if 0 <= j < len(pool) and (best is None or abs(pool[j] - x) < abs(best - x)):
            best = pool[j]
    return best


def _match(pool, n):
    """Returns ('ok', v) | ('near', v) | ('miss', nearest). A markdown number matches an output number when it equals it
    after rounding to the decimals shown — directly, as a percentage of a 0-1 ratio, or through a k / M / lakh / crore suffix."""
    m, tol = n["value"], 0.5 * (10 ** -n["dec"]) + 1e-9
    cands = [(m, tol)]
    if n["scale"]:
        cands = [(m * n["scale"], tol * n["scale"])]
    if n["pct"]:
        cands.append((m / 100.0, tol / 100.0))
    best = None
    if not n["scale"] and abs(m - 100.0) <= tol:        # "out of 100", "100%" — a scale, not a measurement
        return "ok", 100.0
    for target, t in cands:
        v = _nearest(pool, target)
        if v is None:
            continue
        if abs(v - target) <= t or (target and abs(v - target) / abs(target) <= 0.0005):
            return "ok", v
        if best is None or abs(v - target) / max(abs(target), 1e-9) < best[1]:
            best = (v if target == cands[0][0] else v * 100.0, abs(v - target) / max(abs(target), 1e-9))
    digits = len(re.sub(r"[^0-9]", "", n["text"]).lstrip("0"))
    if best is not None and best[1] <= 0.01 and digits >= 3:
        return "near", best[0]
    return "miss", (best[0] if best else None)


def _md_numbers(md):
    """Numbers to check, with the line they sit on. Small bare integers are checked only inside table data cells."""
    out, skipped = [], 0
    for line in _clean(md).split("\n"):
        s = line.strip()
        if not s or re.match(r"^\|?\s*:?-{2,}", s):
            continue
        is_table = s.startswith("|")
        body = re.sub(r"^(#{1,6}\s+)?(\d+[.)]\s+)?", "", s) if not is_table else s
        first_end = body.find("|", 1) if is_table else -1
        for n in _numbers_in_text(body):
            small = n["value"] < 100 and n["dec"] == 0 and not n["pct"] and not n["scale"] and not n["money"] and not n["sep"]
            if small and (not is_table or n["start"] < first_end):
                skipped += 1
                continue
            n["line"] = re.sub(r"\s+", " ", s)[:220]
            out.append(n)
    return out, skipped


def _audit_report(r, required, brief_numbers):
    agent = r.get("agent")
    output = r.get("output") if isinstance(r.get("output"), dict) else {}
    md = r.get("markdown") or ""
    flagged, corrected, checks = [], [], 0

    for k in list(required or []) + COMMON:
        checks += 1
        if k not in output:                               # present-but-null is an honest "not available", not a missing key
            flagged.append({"kind": "missing_key", "claim": "output.%s" % k, "why": "The contract requires this key in the %s report's output; it is absent." % agent})

    ev = set()
    for e in output.get("evidence") or []:
        if isinstance(e, dict) and e.get("id"):
            ev.add(str(e["id"]))
    seen = set()
    for a in output.get("actions") or []:
        checks += 1
        if not isinstance(a, dict):
            flagged.append({"kind": "action_shape", "claim": "an action", "why": "The action is not an object."})
            continue
        aid = str(a.get("id") or "?")
        ids = [str(x) for x in (a.get("evidence_ids") or []) if isinstance(x, (str, int))]
        missing = [x for x in ids if x not in ev]
        if aid in seen:
            flagged.append({"kind": "action_shape", "claim": "action %s" % aid, "why": "Two actions share this id."})
        seen.add(aid)
        if not ids or len(missing) == len(ids):
            flagged.append({"kind": "no_evidence", "claim": "action %s — %s" % (aid, str(a.get("title") or "")[:120]), "why": "The action cites no evidence that exists in this report's evidence list%s." % ((" (cited: %s)" % ", ".join(missing[:4])) if missing else "")})
        elif missing:
            corrected.append({"kind": "dangling_evidence", "claim": "action %s cites %s" % (aid, ", ".join(missing[:4])), "to": "Those ids are not in the evidence list; the work plan copy keeps only the %d id(s) that exist." % (len(ids) - len(missing))})
        problems = []
        if not str(a.get("how_to") or "").strip():
            problems.append("no how-to steps")
        if a.get("workstream") not in WORKSTREAMS:
            problems.append("workstream %r is not one of the eight" % a.get("workstream"))
        if a.get("owner") not in OWNERS:
            problems.append("owner %r is not valid" % a.get("owner"))
        if a.get("priority") not in (1, 2, 3, 4):
            problems.append("priority %r is not 1-4" % a.get("priority"))
        imp = a.get("impact")
        if isinstance(imp, dict) and imp.get("basis") not in ("observed", "estimated", "assumed"):
            problems.append("impact carries no basis label")
        if problems:
            checks += 1
            flagged.append({"kind": "action_shape", "claim": "action %s" % aid, "why": "; ".join(problems) + "."})

    pool = _pool(output, brief_numbers)
    nums, skipped = _md_numbers(md)
    seen_claims = set()
    for n in nums:
        checks += 1
        status, v = _match(pool, n)
        if status == "ok":
            continue
        key = (n["text"], n["line"])
        if key in seen_claims:
            continue
        seen_claims.add(key)
        if status == "near":
            corrected.append({"kind": "rounding", "claim": "“%s” in: %s" % (n["text"], n["line"]), "to": "The stored value is %s (within 1%% — a rounding or stale-copy difference)." % ("%g" % v)})
        else:
            flagged.append({"kind": "untraceable_number", "claim": "“%s” in: %s" % (n["text"], n["line"]), "why": "This figure is not in the report's computed output%s." % ((" (nearest stored value: %g)" % v) if v is not None else "")})
    verdict = "flagged" if flagged else ("corrected" if corrected else "passed")
    return {"agent": agent, "verdict": verdict, "checks": checks, "failed": len(flagged) + len(corrected), "flagged": flagged[:60], "flagged_total": len(flagged), "corrected": corrected[:40], "corrected_total": len(corrected),
            "numbers_checked": len(nums), "small_numbers_not_checked": skipped, "words": len(re.findall(r"\w+", md)), "actions": len(output.get("actions") or [])}


def _path(u):
    u = str(u or "").strip().lower()
    u = re.sub(r"^https?://[^/]+", "", u)
    u = u.split("?")[0].split("#")[0].rstrip("/")
    return u or "/"


def _get(d, *keys):
    for k in keys:
        if not isinstance(d, dict):
            return None
        d = d.get(k)
    return d


def _rows(v):
    return [x for x in (v or []) if isinstance(x, dict)] if isinstance(v, list) else []


def _cross(reports, payload):
    out = {}
    by = dict((r.get("agent"), r.get("output") if isinstance(r.get("output"), dict) else {}) for r in reports)
    checks = []

    def add(check, status, note, items=None):
        checks.append({"check": check, "status": status, "note": note, "items": (items or [])[:25]})

    # 1. one target page per keyword
    pages = {}
    def put(kw, page, src):
        if kw and page:
            pages.setdefault(str(kw).strip().lower(), {}).setdefault(_path(page), set()).add(src)
    for r in _rows(_get(by, "keywords", "portfolio")):
        put(r.get("keyword"), r.get("target_page"), "keyword portfolio")
    for r in _rows(_get(by, "onpage", "briefs")):
        put(r.get("keyword"), r.get("page"), "on-page brief")
    for r in _rows(_get(by, "architecture", "cannibalisation")):
        put(r.get("keyword"), r.get("keep"), "architecture (page to keep)")
    for r in _rows(payload.get("tracked_rows")):
        put(r.get("keyword"), r.get("target_url"), "tracked keywords")
    if not pages:
        add("One target page per keyword", "n/a", "No keyword carries a target page yet (keyword portfolio, on-page briefs and architecture decisions are all empty).")
    else:
        bad = [{"keyword": k, "pages": ["%s (%s)" % (p, ", ".join(sorted(s))) for p, s in v.items()]} for k, v in pages.items() if len(v) > 1]
        add("One target page per keyword", "fail" if bad else "pass", ("%d keyword(s) are pointed at two different pages by different reports." % len(bad)) if bad else "%d keyword(s) checked; each has a single target page across the portfolio, briefs, architecture decisions and the tracked list." % len(pages), bad)

    # 2. the same metric must not carry two values
    pairs = []
    def cmp(label, a, b, tol=0.005, src=""):
        if isinstance(a, bool) or isinstance(b, bool) or not isinstance(a, (int, float)) or not isinstance(b, (int, float)):
            return
        same = abs(a - b) <= max(tol * max(abs(a), abs(b)), 0.51 if float(a).is_integer() and float(b).is_integer() else 1e-9)
        pairs.append({"metric": label, "a": a, "b": b, "same": same, "where": src})
    past = by.get("past") or {}
    mon = _rows(past.get("monthly"))
    if mon and isinstance(_get(past, "totals", "clicks"), (int, float)):
        cmp("Search Console clicks (past: totals vs sum of months)", _get(past, "totals", "clicks"), sum(r.get("clicks") or 0 for r in mon), 0.02, "past.totals.clicks vs Σ past.monthly.clicks")
    obj_ = by.get("objective") or {}
    pk = str(_get(obj_, "primary", "kpi") or "").lower()
    for k in _rows(obj_.get("kpis")):
        if pk and str(k.get("kpi") or "").lower() == pk:
            cmp("Primary KPI baseline (objective)", _get(obj_, "primary", "baseline"), k.get("baseline"), src="objective.primary.baseline vs objective.kpis[]")
            cmp("Primary KPI target (objective)", _get(obj_, "primary", "target"), k.get("target"), src="objective.primary.target vs objective.kpis[]")
    comp = by.get("competitors") or {}
    brand_overall = next((r.get("sov") for r in _rows(_get(comp, "sov", "overall")) if r.get("is_brand")), None)
    tr_sov = _get(by, "tracking", "sov", "brand")
    cmp("Brand share of voice (competitors vs live tracking)", brand_overall, tr_sov, 0.01, "competitors.sov.overall[brand] vs tracking.sov.brand")
    cmp("Technical health score (technical vs live tracking)", _get(by, "technical", "score"), _get(by, "tracking", "technical", "score") if _get(by, "tracking", "technical", "score_source") != "live re-check" else None, src="technical.score vs tracking.technical.score")
    cmp("Tracked keyword count (keywords vs tracked list)", _get(by, "keywords", "tracked"), payload.get("tracked_count"), src="keywords.tracked vs count(tracked_keywords)")
    cmp("Work plan size (architect vs work_items)", _get(by, "architect", "items"), payload.get("work_items_count"), src="architect.items vs count(work_items)")
    wm, fm = _get(by, "keywords", "model", "status"), _get(by, "forecast", "models", "win_probability", "status")
    if isinstance(wm, str) and isinstance(fm, str):
        pairs.append({"metric": "Win-probability model status (keywords vs forecast)", "a": wm, "b": fm, "same": wm == fm, "where": "keywords.model.status vs forecast.models.win_probability.status"})
    for w in ("30", "60"):
        a, t = _get(by, "analyser", "windows", w, "counts"), _get(by, "tracking", "status_board", w)
        if isinstance(a, dict) and isinstance(t, dict) and "fallback" not in str(t.get("computed_by") or ""):
            for s in ("winning", "lost", "retention"):
                cmp("Keyword %s, %s-day window (analyser vs live tracking)" % (s, w), a.get(s), t.get(s), 0.05, "analyser.windows[%s].counts vs tracking.status_board[%s]" % (w, w))
    if not pairs:
        add("The same metric is not reported with two values", "n/a", "No metric is reported by two places yet.")
    else:
        bad = [p for p in pairs if not p["same"]]
        add("The same metric is not reported with two values", "fail" if bad else "pass", ("%d of %d shared metric(s) disagree." % (len(bad), len(pairs))) if bad else "%d shared metric(s) compared; all agree." % len(pairs), bad or pairs)

    # 3. portfolio ⊆ tracked keywords
    port = [str(r.get("keyword")).strip().lower() for r in _rows(_get(by, "keywords", "portfolio")) if r.get("keyword")]
    tracked = set(str(k).strip().lower() for k in (payload.get("tracked") or []))
    if not port:
        add("Every portfolio keyword is tracked", "n/a", "There is no keyword portfolio.")
    else:
        miss = [k for k in port if k not in tracked]
        add("Every portfolio keyword is tracked", "fail" if miss else "pass", ("%d of %d portfolio keyword(s) are not in the tracked list (%d tracked)." % (len(miss), len(port), len(tracked))) if miss else "All %d portfolio keyword(s) are in the tracked list (%d tracked)." % (len(port), len(tracked)), [{"keyword": k} for k in miss])

    # 4. the work plan covers every priority-1 action
    have = set("%s|%s" % (w.get("agent"), w.get("action_id")) for w in _rows(payload.get("work_items")))
    for m in _rows(payload.get("merged")):
        d = m.get("dropped") or {}
        have.add("%s|%s" % (d.get("agent"), d.get("id")))
    p1 = []
    for agent, o in by.items():
        if agent in ("architect", "tracking", "auditor"):
            continue
        for a in _rows(o.get("actions")):
            if a.get("priority") == 1 and a.get("id"):
                p1.append((agent, str(a["id"]), str(a.get("title") or "")[:100]))
    if "architect" not in by:
        add("The work plan covers every priority-1 action", "n/a", "The campaign architect has no finished run.")
    elif not p1:
        add("The work plan covers every priority-1 action", "n/a", "No upstream agent returned a priority-1 action.")
    else:
        miss = [{"agent": a, "action_id": i, "title": t} for a, i, t in p1 if "%s|%s" % (a, i) not in have]
        add("The work plan covers every priority-1 action", "fail" if miss else "pass", ("%d of %d priority-1 action(s) are not in the work plan." % (len(miss), len(p1))) if miss else "All %d priority-1 action(s) are in the work plan (directly or merged into a duplicate)." % len(p1), miss)
    out["cross_checks"] = checks
    return checks


def run(inp):
    path = inp.get("payload_path")
    if path:
        with open(path, "r", encoding="utf-8") as fh:
            payload = json.load(fh)
        try:
            os.remove(path)
        except OSError:
            pass
    else:
        payload = inp
    reports = [r for r in (payload.get("reports") or []) if isinstance(r, dict) and r.get("agent")]
    required = payload.get("required") or {}
    out = []
    for r in reports:
        res = _audit_report(r, required.get(r["agent"]) or [], payload.get("brief_numbers") or [])
        log("audit %s: %s — %d check(s), %d flagged, %d corrected" % (res["agent"], res["verdict"], res["checks"], res["flagged_total"], res["corrected_total"]))
        out.append(res)
    cross = _cross(reports, payload)
    tot = {"reports": len(out), "passed": sum(1 for r in out if r["verdict"] == "passed"), "corrected": sum(1 for r in out if r["verdict"] == "corrected"), "flagged": sum(1 for r in out if r["verdict"] == "flagged"),
           "checks": sum(r["checks"] for r in out), "failed": sum(r["failed"] for r in out), "numbers_checked": sum(r["numbers_checked"] for r in out),
           "cross_checks": len(cross), "cross_failed": sum(1 for c in cross if c["status"] == "fail"), "cross_passed": sum(1 for c in cross if c["status"] == "pass")}
    return {"reports": out, "cross_checks": cross, "totals": tot,
            "method": {"numbers": "A number in a report passes when it equals a number in that agent's stored output after rounding to the decimals shown (also as a percentage of a 0–1 ratio, or through k / M / lakh / crore).",
                       "not_checked": "Whole numbers under 100 in running prose with no unit (for example “top 10”, “28 days”) are wording, not data, and are not checked; inside tables they are.",
                       "corrected": "“Corrected” = only near-miss rounding (within 1%) or a dangling evidence id; the exports print the stored value / drop the dangling id.", "flagged": "“Flagged” = at least one claim could not be traced, a required key is missing, or an action has no evidence."}}


COMMANDS = {"audit_run": run}
