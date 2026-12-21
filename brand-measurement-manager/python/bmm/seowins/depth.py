"""The deeper reads of the SEO achievements page, following the SEO Campaign Manager's logic flow:

  ai_depth        the AI-answers analysis (scm.aivis.analyse): rates with n and a Wilson interval, share of voice against
                  the named competitors, by journey stage, by cluster, per question, the sources the engines cite, the
                  questions where a competitor is named and the brand is not, and the runs over time
  keyword_status  every keyword as won / retained / lost (scm.analyser.classify): tolerance of one position, the top-3
                  rule, the sustained rule, the page-one and page-two lines, sub-tags, clicks at stake
  narratives      one story per keyword theme: what it earned, how its keywords moved, what shipped on its page, whether
                  the AI engines name the brand for it — and a verdict from stated rules
  scores          a 0–100 score per measured aspect and an index over the measured ones (scm.score: a pillar with no data
                  drops out and its weight is spread over the rest; nothing unmeasured is scored as zero)

Everything is computed in code from stored rows. No model writes a number here.
"""
import datetime, math, re

from bmm.util import safe_div
from .core import PAGE_ONE, TOP3, d, delta, iso, num

ENGINE_LABEL = {"chatgpt": "ChatGPT", "claude": "Claude", "perplexity": "Perplexity", "gemini": "Gemini", "copilot": "Microsoft Copilot",
                "google_ai_overview": "Google AI Overviews", "google_ai_mode": "Google AI Mode"}
STAGE_ORDER = ["awareness", "consideration", "decision", "local action", "retention"]
TOL = 1.0                    # positions; a move inside it is "held"
PAGE_TWO = 20.5
VOLATILE_STD, VOLATILE_MIN = 3.0, 6
AI_LATE_DAYS = 28            # AI answers read up to this many days after a period stand in for it when none were read inside it


def _wilson(k, n):
    from bmm.stats import proportion_ci
    lo, hi = proportion_ci(k, n)
    return [lo, hi]


def _list(v):
    import json
    if isinstance(v, list):
        return v
    if isinstance(v, str) and v.strip()[:1] == "[":
        try:
            x = json.loads(v)
            return x if isinstance(x, list) else []
        except Exception:
            return []
    return []


def _path(u):
    p = re.sub(r"^https?://[^/]+", "", (u or "").strip())
    p = re.sub(r"[?#].*$", "", p)
    return (re.sub(r"/+$", "", p) or "/").lower()


def ai_rows(pack):
    """The raw probe rows of the bundle, each with its run day parsed."""
    out = []
    for r in pack.inp.get("ai_rows") or []:
        day = d(r.get("day"))
        if day:
            out.append(dict(r, _day=day, _comp=[str(x) for x in _list(r.get("competitors"))], _src=[str(x).lower() for x in _list(r.get("sources"))]))
    return out


def ai_window(pack, days):
    """The run days whose AI answers describe the period → (first, last, late). The period itself when an answer was read
    inside it; otherwise the AI_LATE_DAYS after it ends (a run is stamped with the day it ran, and every date preset ends
    yesterday at the latest), with late = True so the page says so."""
    lo, hi = pack.period
    if any(lo <= x <= hi for x in days):
        return lo, hi, False
    end = hi + datetime.timedelta(days=AI_LATE_DAYS)
    return (hi + datetime.timedelta(days=1), end, True) if any(hi < x <= end for x in days) else (lo, hi, False)


def ai_aggregate(rows):
    """Raw rows → the per engine × run-day counts the `ai` block reads."""
    agg = {}
    for r in rows:
        if r.get("mentioned") is None:
            continue
        a = agg.setdefault((r.get("engine") or "", r["_day"]), {"engine": r.get("engine") or "", "run": iso(r["_day"]), "n": 0, "mentioned": 0, "cited": 0})
        a["n"] += 1
        a["mentioned"] += 1 if r.get("mentioned") else 0
        a["cited"] += 1 if r.get("cited") else 0
    return sorted(agg.values(), key=lambda a: (a["run"], a["engine"]))


def ai_depth(pack, base):
    """Add the deep analysis to the `ai` block `base` (in place) and return it."""
    from .aiprompts import stage_of
    rows = [r for r in ai_rows(pack) if r.get("mentioned") is not None]
    lo, hi, _late = ai_window(pack, [r["_day"] for r in rows])
    rows = [r for r in rows if lo <= r["_day"] <= hi]
    brand = pack.brand
    bd = (pack.inp.get("brand_domain") or "").lower()
    comps = pack.inp.get("competitors") or []
    comp_domains = set((c.get("domain") or "").lower() for c in comps if c.get("domain"))
    canon = {}
    for c in comps:
        n = c.get("name") or c.get("domain")
        canon[(c.get("name") or "").lower()] = n
        canon[(c.get("domain") or "").lower()] = n
    base.update({"sov": None, "by_stage": [], "by_cluster": [], "sov_by_engine": [], "questions": [], "competitors": [], "sources": [], "lost_questions": [], "sentiment": [], "run_series": [],
                 "referrals": None, "readiness": pack.inp.get("ai_readiness"), "questions_asked": 0, "answers_with_sources": 0})
    # referrals from AI engines (GA4) are reported even when no engine answer was read
    ref = pack.inp.get("ai_referrals") or {}
    now = ref.get("now") or []
    if ref.get("has_ga4"):
        tot = lambda rs, k: sum(float(x.get(k) or 0) for x in rs)
        before = ref.get("before")
        base["referrals"] = {"sessions": delta(tot(now, "sessions"), tot(before, "sessions") if before is not None else None), "key_events": delta(tot(now, "key_events"), tot(before, "key_events") if before is not None else None),
                             "engines": [{"engine": x.get("engine"), "label": ENGINE_LABEL.get(x.get("engine"), x.get("engine")), "sessions": float(x.get("sessions") or 0), "engaged_sessions": float(x.get("engaged_sessions") or 0),
                                          "key_events": float(x.get("key_events") or 0), "key_event_rate": safe_div(float(x.get("key_events") or 0), float(x.get("sessions") or 0))} for x in sorted(now, key=lambda x: -float(x.get("sessions") or 0))],
                             "note": "GA4 sessions whose source is chatgpt.com, perplexity.ai, claude.ai, gemini.google.com or copilot.microsoft.com. Observed, and an undercount: many AI apps pass no referrer."}
    else:
        base["gaps"].append("GA4 has no rows, so visits sent by AI engines cannot be read.")
    if not rows:
        return base
    for r in rows:
        r["_comp"] = sorted(set(canon.get(x.lower(), x) for x in r["_comp"]))
        r["_stage"] = r.get("stage") or stage_of(r.get("prompt"))
    n = len(rows)

    def comp_counts(rs):
        cnt = {}
        for r in rs:
            for c in r["_comp"]:
                cnt[c] = cnt.get(c, 0) + 1
        return cnt

    def rate(rs):
        k, c = sum(1 for r in rs if r.get("mentioned")), sum(1 for r in rs if r.get("cited"))
        return {"n": len(rs), "mentions": k, "cited": c, "mention_rate": safe_div(k, len(rs)), "citation_rate": safe_div(c, len(rs)), "mention_ci": _wilson(k, len(rs))}

    def shares(rs):
        cr = comp_counts(rs)
        b = sum(1 for r in rs if r.get("mentioned"))
        tot = b + sum(cr.values())
        named = sorted(((c, safe_div(v, tot)) for c, v in cr.items()), key=lambda kv: (-(kv[1] or 0), kv[0]))
        lead = max(named + [(brand, safe_div(b, tot))], key=lambda kv: kv[1] or 0)[0] if tot else None
        return {"brand_sov": safe_div(b, tot), "leader": lead, "leader_is_brand": lead == brand, "shares": [{"name": c, "share": s} for c, s in named[:6]]}

    base["sov"] = dict(shares(rows), note="The brand's namings as a share of all brand and competitor namings in the same answers.")
    base["questions_asked"] = len(set(r.get("prompt") for r in rows))
    groups = {}
    for r in rows:
        groups.setdefault(r["_stage"], []).append(r)
    base["by_stage"] = [dict({"stage": s, "questions": len(set(r.get("prompt") for r in rs))}, **rate(rs)) for s, rs in sorted(groups.items(), key=lambda kv: STAGE_ORDER.index(kv[0]) if kv[0] in STAGE_ORDER else 99)]
    groups = {}
    for r in rows:
        groups.setdefault(r.get("cluster") or "", []).append(r)
    base["by_cluster"] = sorted([dict({"cluster": c or "General questions", "key": c, "questions": len(set(r.get("prompt") for r in rs))}, **dict(rate(rs), **shares(rs))) for c, rs in groups.items()], key=lambda x: (-(x["n"]), x["cluster"]))
    groups = {}
    for r in rows:
        groups.setdefault(r.get("engine") or "", []).append(r)
    base["sov_by_engine"] = [dict({"engine": e, "label": ENGINE_LABEL.get(e, e)}, **shares(rs)) for e, rs in sorted(groups.items())]
    cr = comp_counts(rows)
    base["competitors"] = [{"name": c, "answers": v, "mention_rate": safe_div(v, n)} for c, v in sorted(cr.items(), key=lambda kv: (-kv[1], kv[0]))]
    # per question, with each engine's rate
    groups = {}
    for r in rows:
        groups.setdefault(r.get("prompt") or "", []).append(r)
    qs, lost = [], []
    for p, rs in groups.items():
        cc = comp_counts(rs)
        top = sorted(cc.items(), key=lambda kv: (-kv[1], kv[0]))[:3]
        by_e = {}
        for r in rs:
            by_e.setdefault(r.get("engine") or "", []).append(r)
        cited = [r.get("cited_url") for r in rs if r.get("cited_url")]
        hit = next((r for r in rs if r.get("mentioned")), rs[0])
        q = dict({"prompt": p, "cluster": rs[0].get("cluster") or "", "stage": rs[0]["_stage"], "engines": [{"engine": e, "label": ENGINE_LABEL.get(e, e), "n": len(x), "mentions": sum(1 for r in x if r.get("mentioned")), "cited": sum(1 for r in x if r.get("cited"))} for e, x in sorted(by_e.items())],
                  "named_instead": [{"name": a, "rate": safe_div(b, len(rs))} for a, b in top], "cited_url": max(set(cited), key=cited.count) if cited else "", "excerpt": (hit.get("answer_excerpt") or "")[:320]}, **rate(rs))
        qs.append(q)
        # the Campaign Manager's rule: the brand in under 20% of the answers while one competitor is in at least half
        if top and (q["mention_rate"] or 0) < 0.2 and top[0][1] / float(len(rs)) >= 0.5:
            lost.append({"prompt": p, "cluster": q["cluster"], "stage": q["stage"], "n": len(rs), "mention_rate": q["mention_rate"], "named_instead": q["named_instead"]})
    base["questions"] = sorted(qs, key=lambda q: (-(q["mention_rate"] or 0), -(q["citation_rate"] or 0), q["prompt"]))
    base["lost_questions"] = sorted(lost, key=lambda g: (g["mention_rate"] or 0, g["prompt"]))[:25]
    # the sources the engines cite, the brand's own site left out
    cnt = {}
    with_src = 0
    for r in rows:
        srcs = set(r["_src"])
        with_src += 1 if srcs else 0
        for s in srcs:
            cnt[s] = cnt.get(s, 0) + 1
    base["answers_with_sources"] = with_src
    own_cites = sum(v for s, v in cnt.items() if bd and (s == bd or s.endswith("." + bd)))
    base["sources"] = [{"domain": s, "answers": v, "share": safe_div(v, n), "kind": "competitor" if s in comp_domains else "third party"} for s, v in sorted(cnt.items(), key=lambda kv: (-kv[1], kv[0]))
                       if not (bd and (s == bd or s.endswith("." + bd)))][:30]
    base["own_site_share"] = safe_div(own_cites, sum(cnt.values())) if cnt else None
    sent = [str(r.get("sentiment")) for r in rows if r.get("mentioned") and r.get("sentiment")]
    base["sentiment"] = [{"sentiment": s, "answers": sent.count(s), "share": safe_div(sent.count(s), len(sent))} for s in sorted(set(sent), key=lambda s: -sent.count(s))]
    days = sorted(set(r["_day"] for r in rows))
    base["run_series"] = [dict({"run": iso(x)}, **rate([r for r in rows if r["_day"] == x])) for x in days]
    if not with_src:
        base["gaps"].append("None of the stored answers carries a list of cited sources, so the sources the engines trust are not shown (answers read before sources were stored, or engines that returned no links).")
    if not comps:
        base["gaps"].append("The brief names no competitors, so share of voice in AI answers cannot be compared with anyone.")
    base["method"] += (" Share of voice = the brand's namings ÷ all brand and competitor namings in the same answers. A question counts as lost to a competitor when the brand is in under 20% of its answers and one competitor is in at least half. "
                       "Sources are the domains the answers link to, the brand's own site left out. Journey stage is read from the wording of the question.")
    return base


# ───────────────────────── keywords: won / retained / lost ─────────────────────────
def keyword_status(pack, rankings, ai_block=None, readings=None):
    gaps = []
    out = {"available": False, "gaps": gaps, "counts": {"won": 0, "retained": 0, "lost": 0, "not_ranking": 0}, "clicks": {"won": None, "retained": None, "lost_before": None, "lost_now": None}, "clicks_lost": None,
           "rows": [], "total": 0, "by_cluster": [], "tags": {}, "tolerance": TOL, "implicit": bool(rankings.get("implicit")), "start_date": rankings.get("start_date"), "end_date": rankings.get("end_date"),
           "method": ("Each keyword is placed by its position at the start of the period and at its end (the same two readings the Rankings tab shows), with the SEO Campaign Manager's rules and a tolerance of %g position: "
                      "WON = in the top 3 at the end; or up by more than the tolerance and the gain held through the second half of the period; or newly ranking on page one. "
                      "LOST = no longer in the results; or down by more than the tolerance; or across the page-one or page-two line the wrong way. RETAINED = everything else that ranks. "
                      "Tags: new, slipping (top 3 but falling), striking distance (positions 4–20), volatile (consecutive readings swing by 3 or more positions around the trend). "
                      "Clicks are Search Console clicks of the exact query in the period; for lost keywords, the clicks they brought in the comparison period." % TOL)}
    rows = rankings.get("rows") or []
    if not rankings.get("available") or not rows:
        gaps.append((rankings.get("gaps") or ["No position readings for this period, so keywords cannot be placed as won, retained or lost."])[0])
        return out
    qp = pack.frame("gsc_qp")
    before_clicks = {}
    has_before = False
    if len(qp):
        b = qp[qp["w"] == "before"]
        has_before = len(b) > 0
        if has_before:
            before_clicks = b.groupby(b["query"].str.lower())["clicks"].sum().to_dict()
    mentioned_prompts = [str(q["prompt"]).lower() for q in ((ai_block or {}).get("questions") or []) if (q.get("mentions") or 0) > 0 or (q.get("cited") or 0) > 0]
    mid = pack.period[0] + (pack.period[1] - pack.period[0]) / 2
    res = []
    for r in rows:
        prev, now_ = r.get("before"), r.get("after")
        if prev is None and now_ is None:
            out["counts"]["not_ranking"] += 1
            continue
        dlt = (prev - now_) if prev is not None and now_ is not None else None
        tags = []
        sustained = True
        rd = (readings or {}).get(r["keyword"])
        inp = [x for x in (rd["rows"] if rd else []) if x[1] is not None and pack.period[0] <= x[0] <= pack.period[1]]
        if len(inp) >= 4:
            h1, h2 = [x[1] for x in inp if x[0] < mid], [x[1] for x in inp if x[0] >= mid]
            if h1 and h2:
                sustained = sum(h2) / len(h2) <= sum(h1) / len(h1) + TOL
            if len(inp) >= VOLATILE_MIN:
                # swings between consecutive readings, so a steady climb is not called volatile
                df = [inp[i][1] - inp[i - 1][1] for i in range(1, len(inp))]
                m = sum(df) / len(df)
                if math.sqrt(sum((x - m) ** 2 for x in df) / max(1, len(df) - 1)) >= VOLATILE_STD:
                    tags.append("volatile")
        if now_ is None:
            status = "lost"
        elif prev is None:
            tags.append("new")
            status = "won" if now_ <= PAGE_ONE else "retained"
        elif now_ < TOP3:
            status = "won"
            if dlt < -TOL:
                tags.append("slipping")
        elif dlt > TOL and sustained:
            status = "won"
        elif dlt < -TOL or (prev <= PAGE_ONE < now_) or (prev <= PAGE_TWO < now_):
            status = "lost"
        else:
            status = "retained"
            if dlt > TOL and not sustained and "volatile" not in tags:
                tags.append("volatile")
        if now_ is not None and TOP3 <= now_ <= PAGE_TWO:
            tags.append("striking distance")
        moved = dlt is not None and abs(dlt) > TOL
        if now_ is None:
            why = "No longer in the results read (position %.1f at the start)." % prev
        elif prev is None:
            why = "Started ranking in the period, at position %.1f." % now_
        elif not moved and status == "lost":
            why = "Fell out of the top %d: %.1f to %.1f — a small move, but across the line." % (10 if prev <= PAGE_ONE else 20, prev, now_)
        elif not moved:
            why = "Held at %.1f (%.1f at the start), inside the tolerance of %g." % (now_, prev, TOL) if status != "won" else "Holds a top-3 position: %.1f (%.1f at the start)." % (now_, prev)
        elif dlt > 0:
            why = "Up %.1f places: %.1f to %.1f%s." % (dlt, prev, now_, "" if status == "won" else ", but the gain did not hold through the second half of the period")
        else:
            why = "Down %.1f places: %.1f to %.1f%s." % (-dlt, prev, now_, " — still in the top 3" if status == "won" else "")
        kw = r["keyword"]
        cb = before_clicks.get(kw.lower()) if has_before else None
        if has_before and cb is None:
            cb = 0.0
        res.append({"keyword": kw, "cluster": r.get("cluster") or "", "kw_type": r.get("kw_type") or "", "status": status, "tags": tags, "before": prev, "after": now_, "change": dlt, "url": r.get("url") or "", "source": r.get("source") or "",
                    "clicks": r.get("clicks"), "clicks_before": cb, "impressions": r.get("impressions"), "volume": r.get("volume"), "reason": why,
                    "ai": any(kw.lower() in p for p in mentioned_prompts) if len(kw) >= 6 else False})
    stake = lambda x: max(x["clicks"] or 0, x["clicks_before"] or 0)
    order = {"lost": 0, "won": 1, "retained": 2}
    res.sort(key=lambda x: (order[x["status"]], -stake(x), x["keyword"]))
    for s in ("won", "retained", "lost"):
        out["counts"][s] = sum(1 for x in res if x["status"] == s)
    cs = lambda s, k: sum((x[k] or 0) for x in res if x["status"] == s)
    any_clicks = any(x["clicks"] is not None for x in res)
    out["clicks"] = {"won": cs("won", "clicks") if any_clicks else None, "retained": cs("retained", "clicks") if any_clicks else None,
                     "lost_before": cs("lost", "clicks_before") if has_before else None, "lost_now": cs("lost", "clicks") if any_clicks else None}
    out["clicks_lost"] = sum(max(0, (x["clicks_before"] or 0) - (x["clicks"] or 0)) for x in res if x["status"] == "lost") if has_before else None
    tags = {}
    for x in res:
        for t in x["tags"]:
            tags[t] = tags.get(t, 0) + 1
    out["tags"] = tags
    cl = {}
    for x in res:
        c = cl.setdefault(x["cluster"] or "", {"cluster": x["cluster"] or "No cluster", "keywords": 0, "won": 0, "retained": 0, "lost": 0, "clicks": 0.0, "clicks_before": 0.0})
        c["keywords"] += 1
        c[x["status"]] += 1
        c["clicks"] += x["clicks"] or 0
        c["clicks_before"] += x["clicks_before"] or 0
    out["by_cluster"] = sorted(cl.values(), key=lambda c: (-(c["won"] - c["lost"]), -c["clicks"], c["cluster"]))
    out["rows"], out["total"], out["available"] = res[:600], len(res), True
    if not has_before:
        gaps.append("No comparison period is selected (or Search Console has no rows for it), so the clicks lost keywords used to bring are not shown.")
    if out["counts"]["not_ranking"]:
        gaps.append("%d keyword(s) rank at neither end of the period and are left out of won, retained and lost." % out["counts"]["not_ranking"])
    if rankings.get("sources", {}).get("gsc") and len(rankings.get("sources") or {}) == 1:
        gaps.append("Positions here are Search Console averages over the searches where the site was shown; a rank tracker (DataForSEO key) gives one neutral reading per keyword.")
    return out


# ───────────────────────── winning narratives ─────────────────────────
def _theme_of(x):
    """A keyword's theme: its cluster when it has one; otherwise brand searches, or the section of the site that ranks for it."""
    if x["cluster"]:
        return x["cluster"], "cluster"
    if x["kw_type"] == "brand":
        return "Brand searches", "brand"
    p = _path(x["url"]) if x["url"] else ""
    seg = p.strip("/").split("/")[0] if p and p != "/" else ""
    if seg:
        return "/%s pages" % seg, "site section"
    return ("Home page" if p == "/" else "Other searches"), "site section"


def narratives(pack, status, ai_block=None):
    gaps = []
    out = {"available": False, "gaps": gaps, "items": [], "basis": "", "counts": {"winning": 0, "emerging": 0, "holding": 0, "losing": 0},
           "method": ("Keywords are grouped into themes: by their cluster where one is set, otherwise brand searches and the site section that ranks for them. For each theme: Search Console clicks of its keywords in the period "
                      "against the comparison period, how its keywords moved (won / retained / lost), its strongest keywords and page, the SEO work shipped on its pages, and how often the AI engines name the brand for its questions. "
                      "Verdict rules: WINNING = clicks up by 5% or more and at least as many keywords won as lost; EMERGING = clicks where there were none before, or more than half of its ranking keywords are new; "
                      "LOSING = clicks down by 5% or more and more keywords lost than won; otherwise HOLDING. A theme needs two keywords to be listed.")}
    rows = status.get("rows") or []
    if not status.get("available") or not rows:
        gaps.append("Narratives need keywords with position readings in the period. " + ((status.get("gaps") or [""])[0]))
        return out
    themes = {}
    kinds = set()
    for x in rows:
        name, kind = _theme_of(x)
        kinds.add(kind)
        themes.setdefault(name, {"kind": kind, "rows": []})["rows"].append(x)
    work = pack.inp.get("work") or []
    ai_by_cluster = dict(((c.get("key") or ""), c) for c in ((ai_block or {}).get("by_cluster") or []))
    total_clicks = sum((x["clicks"] or 0) for x in rows)
    has_before = any(x["clicks_before"] is not None for x in rows)
    items = []
    for name, t in themes.items():
        rs = t["rows"]
        if len(rs) < 2:
            continue
        clicks, before = sum((x["clicks"] or 0) for x in rs), (sum((x["clicks_before"] or 0) for x in rs) if has_before else None)
        dl = delta(clicks, before)
        won, kept, lost = [sum(1 for x in rs if x["status"] == s) for s in ("won", "retained", "lost")]
        new = sum(1 for x in rs if "new" in x["tags"])
        ranking = [x for x in rs if x["after"] is not None]
        p1s, p1e = sum(1 for x in rs if x["before"] is not None and x["before"] < PAGE_ONE), sum(1 for x in rs if x["after"] is not None and x["after"] < PAGE_ONE)
        t3s, t3e = sum(1 for x in rs if x["before"] is not None and x["before"] < TOP3), sum(1 for x in rs if x["after"] is not None and x["after"] < TOP3)
        both = [x for x in rs if x["before"] is not None and x["after"] is not None]
        pages = {}
        for x in rs:
            if x["url"]:
                pages[_path(x["url"])] = pages.get(_path(x["url"]), 0) + (x["clicks"] or 0)
        top_page = max(pages.items(), key=lambda kv: kv[1])[0] if pages else ""
        kws = set(x["keyword"] for x in rs)
        shipped = [{"title": w.get("title"), "done_on": w.get("done_on")} for w in work if (w.get("page") and top_page and _path(w["page"]) == top_page and t["kind"] != "brand") or kws & set(str(k).lower() for k in (w.get("keywords") or []) if k)]
        ai = ai_by_cluster.get(name if t["kind"] == "cluster" else "\x00")
        ch = dl.get("change")
        if (before == 0 and clicks > 0) or (ranking and new > len(ranking) / 2.0):
            verdict = "emerging"
        elif ch is not None and ch >= 0.05 and won >= lost:
            verdict = "winning"
        elif ch is not None and ch <= -0.05 and lost > won:
            verdict = "losing"
        elif ch is None and won > lost and won >= len(rs) / 2.0:
            verdict = "winning"
        else:
            verdict = "holding"
        drivers = sorted([x for x in rs if x["status"] == "won"], key=lambda x: (-(x["clicks"] or 0), x["after"] if x["after"] is not None else 999))[:4]
        drags = sorted([x for x in rs if x["status"] == "lost"], key=lambda x: -(x["clicks_before"] or 0))[:3]
        kw = lambda x: {"keyword": x["keyword"], "before": x["before"], "after": x["after"], "clicks": x["clicks"], "clicks_before": x["clicks_before"], "tags": x["tags"]}
        items.append({"theme": name, "kind": t["kind"], "verdict": verdict, "keywords": len(rs), "clicks": dl, "gain": (clicks - before) if before is not None else None, "share_of_clicks": safe_div(clicks, total_clicks),
                      "won": won, "retained": kept, "lost": lost, "new": new, "page_one": delta(p1e, p1s), "top3": delta(t3e, t3s),
                      "avg_position": delta(safe_div(sum(x["after"] for x in both), len(both)), safe_div(sum(x["before"] for x in both), len(both))),
                      "top_page": top_page, "drivers": [kw(x) for x in drivers], "drags": [kw(x) for x in drags], "shipped": shipped[:4],
                      "ai": {"n": ai["n"], "questions": ai["questions"], "mention_rate": ai["mention_rate"], "citation_rate": ai["citation_rate"], "leader": ai.get("leader"), "brand_sov": ai.get("brand_sov")} if ai else None})
    if not items:
        gaps.append("No theme holds two or more keywords with readings. Set a cluster on the tracked keywords (Keywords tab or an import) to read narratives by cluster.")
        return out
    rank = {"winning": 0, "emerging": 1, "holding": 2, "losing": 3}
    items.sort(key=lambda i: (rank[i["verdict"]], -(i["gain"] if i["gain"] is not None else i["clicks"]["now"] or 0), i["theme"]))
    for i in items:
        out["counts"][i["verdict"]] += 1
    out["items"], out["available"] = items[:40], True
    out["basis"] = "keyword clusters" if kinds == {"cluster"} else "keyword clusters where set, otherwise the site section that ranks" if "cluster" in kinds else "brand searches and the site section that ranks (no keyword has a cluster)"
    if "cluster" not in kinds:
        gaps.append("No tracked keyword has a cluster, so themes are read from the site section that ranks for each keyword. Clusters set on the Keywords tab give sharper narratives.")
    if not has_before:
        gaps.append("No comparison period is selected, so a theme's clicks cannot be compared and verdicts rest on keyword movement alone.")
    return out


# ───────────────────────── scores by aspect ─────────────────────────
PILLARS = [("visibility", "Search visibility", 0.20), ("positions", "Keyword positions", 0.20), ("momentum", "Keyword momentum", 0.15), ("ai", "Presence in AI answers", 0.15),
           ("authority", "Authority", 0.12), ("quality", "Traffic quality", 0.10), ("reach", "Non-brand reach", 0.08)]
BANDS = [(75, "strong"), (50, "solid"), (25, "developing"), (0, "early")]


def _clip(v):
    return None if v is None else round(max(0.0, min(100.0, float(v))), 1)


def scores(pack, blocks, status):
    """0–100 per measured aspect, and an index over the measured ones. A measurement of where the brand stands, not an audit of the site."""
    V, R, TV, AU, AI, BI = [blocks.get(k) or {} for k in ("visibility", "rankings", "traffic_value", "authority", "ai", "brand_impact")]
    P = {}

    def put(key, now, before, basis, method, detail, need=None, interval=None):
        P[key] = {"key": key, "score": _clip(now), "before": _clip(before), "basis": basis if now is not None else "not measured", "method": method, "detail": detail if now is not None else (need or "Not measured."), "interval": interval}

    sos = BI.get("share_of_search") or {}
    rows = sos.get("rows") or []
    lead = max(rows, key=lambda r: r.get("share") or 0) if rows else None
    b = sos.get("brand_share") if sos.get("available") else None
    put("visibility", 100.0 * b / lead["share"] if b is not None and lead and lead.get("share") else None, None, "estimated",
        "100 × the brand's search share of voice ÷ the leader's share, among the brand and the named competitors (third-party estimated organic traffic).",
        "Search share of voice %.1f%% against the leader's %.1f%% (%s)." % (100 * (b or 0), 100 * ((lead or {}).get("share") or 0), "the brand leads" if lead and lead.get("is_brand") else (lead or {}).get("domain", "")),
        sos.get("needs") or "Needs competitor visibility data for the brand and the competitors named in the brief.")
    if R.get("available") and R.get("tracked"):
        bands = dict((x["band"], x) for x in R.get("bands") or [])
        f = lambda k: 100.0 * (bands.get("top3", {}).get(k, 0) + 0.6 * bands.get("p4_10", {}).get(k, 0) + 0.25 * bands.get("p11_20", {}).get(k, 0)) / R["tracked"]
        put("positions", f("end"), f("start"), "observed", "100 × (keywords in the top 3 + 0.6 × those in positions 4–10 + 0.25 × those in 11–20) ÷ keywords read. Start of the period against its end.",
            "%d of %d keywords on page one at the end, %d in the top 3." % (R["page_one"]["now"] or 0, R["tracked"], R["top3"]["now"] or 0))
    else:
        put("positions", None, None, "", "100 × weighted share of keywords in the top 3, positions 4–10 and 11–20.", "", (R.get("gaps") or ["Needs position readings in the period."])[0])
    c = status.get("counts") or {}
    placed = (c.get("won") or 0) + (c.get("retained") or 0) + (c.get("lost") or 0)
    put("momentum", 100.0 * (c.get("won", 0) + 0.5 * c.get("retained", 0)) / placed if status.get("available") and placed else None, None, "observed",
        "100 × (keywords won + 0.5 × keywords retained) ÷ keywords placed. 50 means as much was held as moved; above 50 means more was won than lost.",
        "%d won, %d retained, %d lost." % (c.get("won", 0), c.get("retained", 0), c.get("lost", 0)), "Needs keywords placed as won, retained or lost.")
    O = AI.get("overall") or {}
    mr = O.get("mention_rate")
    ci = O.get("mention_ci") or [None, None]
    first = (O.get("first") or {}).get("mention_rate") if len(AI.get("runs") or []) > 1 else None
    put("ai", 100.0 * mr if mr is not None and O.get("n") else None, 100.0 * first if first is not None else None, "observed", "100 × the share of AI answers that name the brand (Wilson 95% interval). First run in the period against all of it.",
        "Named in %d of %d answers across %d engine(s)." % (O.get("mentions") or 0, O.get("n") or 0, len(AI.get("engines") or [])), (AI.get("gaps") or ["Needs AI-answer probes in the period."])[0],
        [round(100 * x, 1) for x in ci] if ci[0] is not None and ci[1] is not None else None)
    dr_now, dr_before = (AU.get("closing") or {}).get("domain_rank"), (AU.get("opening") or {}).get("domain_rank")
    put("authority", dr_now / 10.0 if AU.get("available") and dr_now is not None else None, dr_before / 10.0 if dr_before is not None and (AU.get("snapshots") or 0) > 1 else None, "estimated",
        "The link index's own domain rank (0–1000) ÷ 10. Opening snapshot against the closing one. A third-party estimate.",
        "Domain rank %s with %s referring domains." % (("%d" % dr_now) if dr_now is not None else "—", ("%d" % (AU.get("ref_domains") or {}).get("now")) if (AU.get("ref_domains") or {}).get("now") is not None else "—"),
        (AU.get("gaps") or ["Needs an authority snapshot with a domain rank (DataForSEO key, then Update rankings)."])[0] if not AU.get("available") else "The stored snapshots carry referring domains but no domain rank.")
    er = ((TV.get("organic") or {}).get("engaged_rate") or {}).get("vs_compare") or {}
    put("quality", 100.0 * er["now"] if er.get("now") is not None else None, 100.0 * er["before"] if er.get("before") is not None else None, "observed",
        "100 × the engaged-session rate of organic sessions (GA4). The period against the comparison period.", "%.1f%% of organic sessions were engaged." % (100 * (er.get("now") or 0)), (TV.get("gaps") or ["Needs GA4 rows in the period."])[0])
    nb = V.get("non_brand") or {}
    tot = (V.get("totals") or {}).get("clicks", {}).get("vs_compare") or {}
    nbc = (nb.get("clicks") or {}).get("vs_compare") or {}
    share_before = safe_div(nbc.get("before"), tot.get("before")) if nbc.get("before") is not None and tot.get("before") else None
    put("reach", 100.0 * nb["share_of_clicks"] if nb.get("share_of_clicks") is not None else None, 100.0 * share_before if share_before is not None else None, "observed",
        "100 × the share of organic clicks that come from searches without the brand's name — people the site reached who were not already looking for it.",
        "%.1f%% of organic clicks are non-brand." % (100 * (nb.get("share_of_clicks") or 0)), (V.get("gaps") or ["Needs Search Console rows and brand terms in the brief."])[0])
    s = w = sb = wb = 0.0
    pillars = []
    for key, label, weight in PILLARS:
        p = dict(P[key], label=label, weight=weight)
        p["band"] = next(name for cut, name in BANDS if p["score"] >= cut) if p["score"] is not None else None
        p["change"] = round(p["score"] - p["before"], 1) if p["score"] is not None and p["before"] is not None else None
        if p["score"] is not None:
            s += p["score"] * weight
            w += weight
        pillars.append(p)
    # the index at the start, on the SAME pillars: a pillar with no earlier value keeps today's, so only measured change moves it
    for p in pillars:
        if p["score"] is not None:
            sb += (p["before"] if p["before"] is not None else p["score"]) * p["weight"]
            wb += p["weight"]
    measured = [p["key"] for p in pillars if p["score"] is not None]
    index = round(s / w, 1) if w else None
    with_before = [p for p in pillars if p["change"] is not None]
    gaps = ["%s is not scored: %s" % (p["label"], p["detail"]) for p in pillars if p["score"] is None]
    return {"available": index is not None, "index": index, "index_before": round(sb / wb, 1) if wb and with_before else None, "band": next(name for cut, name in BANDS if index >= cut) if index is not None else None,
            "pillars": pillars, "measured": len(measured), "total": len(PILLARS), "weight_measured": round(w, 2), "compared": len(with_before), "gaps": gaps,
            "note": "The index is the weighted mean of the %d of %d aspects that were measured; an aspect with no data is left out and its weight spread over the rest, never scored as zero. An index on a different set of aspects is not comparable with an earlier one." % (len(measured), len(PILLARS)),
            "method": ("Each aspect is scored 0–100 in code from the figures on this page — no model writes a number and nothing here audits the site. Weights: " + ", ".join("%s %d%%" % (l.lower(), round(wt * 100)) for _k, l, wt in PILLARS) +
                       ". Bands: 75+ strong, 50–74 solid, 25–49 developing, under 25 early. The earlier index uses the same aspects, changing only those with an earlier value.")}
