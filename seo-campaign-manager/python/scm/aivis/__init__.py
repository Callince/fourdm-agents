"""AI visibility (Agent 9).

aivis_prompts     the prompt set: buyer questions by journey stage, from the AI-type keywords and the clusters.
aivis_demo        rows for `ai_probes` for the demo brand (several runs per prompt per engine), from scm.demoworld.
aivis_score       mark one engine answer: is the brand mentioned, cited, which competitors and sources.
aivis_analyse     pandas over the stored probes: rates WITH the number of runs, share of voice, trusted sources.
aivis_robots      which AI crawlers a robots.txt lets in.
aivis_readiness   readiness checks from the site crawl.

AI answers vary between runs, so nothing here is a yes/no: every figure is a rate over `runs`.
"""
import math, os, re

ENGINES = ["chatgpt", "claude", "perplexity", "gemini", "copilot", "google_ai_overview", "google_ai_mode"]
ENGINE_LABEL = {"chatgpt": "ChatGPT", "claude": "Claude", "perplexity": "Perplexity", "gemini": "Gemini", "copilot": "Microsoft Copilot", "google_ai_overview": "Google AI Overviews", "google_ai_mode": "Google AI Mode"}
AI_BOTS = [  # (user-agent token, operator, what it does)
    ("GPTBot", "OpenAI", "collects pages for model training"),
    ("OAI-SearchBot", "OpenAI", "indexes pages so ChatGPT search can cite them"),
    ("ChatGPT-User", "OpenAI", "fetches a page when a ChatGPT user asks about it"),
    ("ClaudeBot", "Anthropic", "collects pages for Claude"),
    ("PerplexityBot", "Perplexity", "indexes pages so Perplexity can cite them"),
    ("Google-Extended", "Google", "controls use for Gemini training and grounding (not Search AI Overviews)"),
    ("Bingbot", "Microsoft", "the Bing index that Copilot answers are grounded on"),
]
STAGE_RULES = [
    ("local action", r"near me|showroom|dealer|test ride|service cent|in [a-z]+$|where (can|to)"),
    ("decision", r"price|cost|emi|loan|subsidy|offer|book|buy|worth|warranty|on[- ]road|cheapest"),
    ("consideration", r"\bvs\b|versus|best|top \d+|compare|comparison|which|review|alternative|better"),
    ("retention", r"service|maintenance|battery replacement|insurance|repair|how to charge|charging time"),
    ("awareness", r"what is|how (does|do|long|much|far)|why|is it|are there|guide|explain|range|battery life"),
]


def stage_of(prompt):
    p = (prompt or "").lower()
    for stage, pat in STAGE_RULES:
        if re.search(pat, p):
            return stage
    return "awareness"


def _q(s):
    s = s.strip().rstrip("?")
    return s[:1].upper() + s[1:] + "?"


def prompts(inp):
    """{ai_keywords[{keyword, cluster}], clusters[{cluster, keywords[]|top}], category, brand, competitors[names], cities[], cap}
    → [{prompt, cluster, stage, from}] — real questions only; nothing brand-leading except one brand check per set."""
    cap = int(inp.get("cap") or 24)
    cat = re.sub(r"\s*\(.*?\)", "", (inp.get("category") or "").strip()).lower() or "this category"
    brand = inp.get("brand") or ""
    comps = [c for c in (inp.get("competitors") or []) if c][:3]
    cities = [c for c in (inp.get("cities") or []) if c][:2]
    out, seen = [], set()

    def add(text, cluster, src, stage=None):
        t = _q(text)
        k = t.lower()
        if k in seen or len(t) < 12:
            return
        seen.add(k)
        out.append({"prompt": t, "cluster": cluster or "", "stage": stage or stage_of(t), "from": src})

    for k in inp.get("ai_keywords") or []:
        kw = (k.get("keyword") or "").strip()
        if kw:
            add(kw if re.match(r"(how|what|which|why|is|are|can|does|do|should|where|when)\b", kw.lower()) else "What should I know about %s" % kw, k.get("cluster"), "keyword portfolio (AI type)")
    for c in inp.get("clusters") or []:
        name = (c.get("cluster") or "").strip()
        if not name or name.lower() in ("brand", "other"):
            continue
        head = (c.get("head") or (c.get("keywords") or [name])[0] or name)
        if isinstance(head, dict):
            head = head.get("keyword") or name
        if " vs " in str(head).lower():
            continue
        add("What should I know about %s before buying" % head, name, "cluster question")
    add("Which are the best brands for %s in %s" % (cat, inp.get("country") or "India"), "", "category question", "consideration")
    add("Is it worth buying %s right now" % cat, "", "category question", "decision")
    if comps:
        add("%s vs %s — which should I buy" % (comps[0], comps[1] if len(comps) > 1 else brand), "", "comparison question", "consideration")
    if brand:
        add("Is %s a good brand for %s" % (brand, cat), "brand", "brand check", "decision")
        if comps:
            add("%s vs %s — which is better" % (brand, comps[0]), "brand", "brand check", "consideration")
    for city in cities:
        add("Where can I buy or test %s in %s" % (cat, city), "", "local question", "local action")
    return out[:cap]


# ───────────────────────── demo rows ─────────────────────────
DEMO_SOURCES = [("bikedekho.com", 0.62), ("zigwheels.com", 0.55), ("youtube.com", 0.5), ("reddit.com", 0.42), ("team-bhp.com", 0.36), ("autocarindia.com", 0.33), ("wikipedia.org", 0.3),
                ("quora.com", 0.22), ("economictimes.example", 0.2), ("evreporter.example", 0.18)]
ENGINE_BIAS = {"chatgpt": 1.0, "claude": 0.8, "perplexity": 1.15, "gemini": 0.9, "copilot": 0.85, "google_ai_overview": 0.7}
CITES = {"chatgpt": 0.55, "claude": 0.2, "perplexity": 0.95, "gemini": 0.5, "copilot": 0.8, "google_ai_overview": 0.9}


def demo(inp=None):
    """→ {rows: [ai_probes row]}. 5 runs per prompt per engine so the rates are real rates. Source 'demo'."""
    from scm import demoworld as W
    inp = inp or {}
    runs = int(inp.get("runs") or 5)
    kws = W.keywords()
    ai_kw = [{"keyword": k["keyword"], "cluster": k["cluster"]} for k in kws if k["kw_type"] == "ai"]
    clusters = []
    for name, (_p, _t, _i, _a, items) in W.CLUSTERS.items():
        clusters.append({"cluster": name, "head": items[0][0]})
    ps = inp.get("prompts") or prompts({"ai_keywords": ai_kw, "clusters": clusters, "category": "electric scooters", "brand": W.BRAND, "competitors": [n for n, _d, _a, _s in W.COMPETITORS[:4]], "cities": W.CITIES, "cap": 22})
    aff = dict((n, v[3]) for n, v in W.CLUSTERS.items())
    page = dict((n, v[0]) for n, v in W.CLUSTERS.items())
    rows = []
    for p in ps:
        a = 1.0 if p["cluster"] == "brand" else aff.get(p["cluster"], 0.4)
        for eng in W.AI_ENGINES:
            bias = ENGINE_BIAS.get(eng, 0.8)
            p_m = 0.97 if p["cluster"] == "brand" else min(0.9, W.BRAND_STRENGTH * a * bias * (0.55 + W.h("pm", p["prompt"], eng)))
            for run in range(1, runs + 1):
                mentioned = W.h("m", p["prompt"], eng, run) < p_m
                cited = mentioned and W.h("c", p["prompt"], eng, run) < CITES.get(eng, 0.5) * (0.35 + 0.5 * a)
                comps = [n for n, d, _au, s in W.COMPETITORS[:4] if W.h("cm", p["prompt"], eng, run, d) < s * bias * 0.85]
                srcs = [d for d, w in DEMO_SOURCES if W.h("s", p["prompt"], eng, run, d) < w * CITES.get(eng, 0.5)]
                srcs += [d for n, d, _au, s in W.COMPETITORS[:4] if n in comps and W.h("cs", p["prompt"], eng, run, d) < 0.45 * CITES.get(eng, 0.5)]
                if cited:
                    srcs.append(W.DOMAIN)
                sent = None if not mentioned else ("positive" if W.h("se", p["prompt"], eng, run) < 0.5 + 0.3 * a else "neutral" if W.h("se2", p["prompt"], eng, run) < 0.85 else "negative")
                rows.append({"engine": eng, "prompt": p["prompt"], "cluster": p["cluster"], "run": run, "mentioned": mentioned, "cited": cited,
                             "cited_url": "https://%s%s" % (W.DOMAIN, page.get(p["cluster"], "/")) if cited else "", "sentiment": sent, "competitors": comps, "sources": srcs,
                             "answer_excerpt": "[synthetic demo answer] %s%s" % ("Names %s among the options. " % W.BRAND if mentioned else "Does not name %s. " % W.BRAND, ("Also names: %s." % ", ".join(comps)) if comps else ""), "source": "demo"})
    return {"rows": rows, "prompts": ps}


# ───────────────────────── scoring one real answer ─────────────────────────
def _dom(u):
    m = re.match(r"(?:https?://)?(?:www\.)?([^/\s:?#]+)", (u or "").strip().lower())
    return m.group(1) if m else ""


def score(inp):
    """{answer, urls[], brand_terms[], brand_domain, competitors[{name, domain}]} → {mentioned, cited, cited_url, competitors[], sources[], excerpt}
    Text matching only — no model. A mention is the brand name as a whole word; a citation is a link to the brand's domain."""
    text = inp.get("answer") or ""
    low = text.lower()
    bd = (inp.get("brand_domain") or "").lower()
    urls = [u for u in (inp.get("urls") or []) if u] + re.findall(r"https?://[^\s)\]>\"']+", text)
    word = lambda t: re.search(r"(^|[^a-z0-9])%s([^a-z0-9]|$)" % re.escape(t.lower()), low) is not None
    mentioned = any(word(t) for t in (inp.get("brand_terms") or []) if t and len(t) > 2)
    own = [u for u in urls if bd and (_dom(u) == bd or _dom(u).endswith("." + bd))]
    comps = []
    for c in inp.get("competitors") or []:
        n, d = c.get("name") or "", (c.get("domain") or "").lower()
        if (n and word(n)) or (d and any(_dom(u) == d or _dom(u).endswith("." + d) for u in urls)):
            comps.append(n or d)
    srcs = []
    for u in urls:
        d = _dom(u)
        if d and d not in srcs:
            srcs.append(d)
    i = low.find((inp.get("brand_terms") or [""])[0].lower()) if mentioned else -1
    return {"mentioned": mentioned, "cited": bool(own), "cited_url": own[0] if own else "", "competitors": comps, "sources": srcs[:25], "excerpt": re.sub(r"\s+", " ", text[max(0, i - 120): i + 280] if i >= 0 else text[:300]).strip()}


def score_many(inp):
    """{answers[{engine, prompt, cluster, run, answer, urls[]}], brand_terms, brand_domain, competitors} → {rows: [ai_probes row]}"""
    rows = []
    for a in inp.get("answers") or []:
        r = score({"answer": a.get("answer"), "urls": a.get("urls"), "brand_terms": inp.get("brand_terms"), "brand_domain": inp.get("brand_domain"), "competitors": inp.get("competitors")})
        rows.append({"engine": a.get("engine"), "prompt": a.get("prompt"), "cluster": a.get("cluster") or "", "run": int(a.get("run") or 1), "mentioned": r["mentioned"], "cited": r["cited"], "cited_url": r["cited_url"],
                     "sentiment": None, "competitors": r["competitors"], "sources": r["sources"], "answer_excerpt": r["excerpt"], "source": a.get("source") or "dataforseo"})
    return {"rows": rows}


# ───────────────────────── analysis ─────────────────────────
def wilson(k, n, z=1.96):
    """95% interval for a rate k/n — shown so a rate on few runs is not over-read."""
    if not n:
        return None
    p = k / float(n)
    d = 1 + z * z / n
    c = (p + z * z / (2 * n)) / d
    h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return [round(max(0.0, c - h), 4), round(min(1.0, c + h), 4)]


def _list(v):
    import json
    if isinstance(v, list):
        return v
    if not isinstance(v, str) or not v.strip():
        return []
    try:
        x = json.loads(v)
        return x if isinstance(x, list) else []
    except Exception:
        return []


def analyse(inp):
    """{path, brand, brand_domain, competitors[{name, domain}], prompt_set[], brand_ref_domains?[], engines_expected?[]}"""
    import pandas as pd
    from scm.util import safe_div, log
    brand, bd = inp.get("brand") or "the brand", (inp.get("brand_domain") or "").lower()
    comps = inp.get("competitors") or []
    expected = inp.get("engines_expected") or ENGINES
    pset = inp.get("prompt_set") or []
    stage_by = dict((p["prompt"].lower(), p.get("stage")) for p in pset)
    refs = inp.get("brand_ref_domains")
    refset = set(d.lower() for d in refs) if refs is not None else None
    path = inp.get("path")
    from scm.algo.rows import read_rows
    df = read_rows(path, inp.get("keep") is True, dtype={"prompt": str, "cluster": str, "cited_url": str})
    none = lambda e: {"engine": e, "label": ENGINE_LABEL.get(e, e), "prompts": 0, "runs": 0, "mention_rate": None, "citation_rate": None, "sov": None, "mention_ci": None, "basis": "not measured", "sources": []}
    if df is None or df.empty:
        return {"has_data": False, "engines": [none(e) for e in expected], "prompts": [], "sov_by_cluster": [], "sov_by_engine": [], "trusted_sources": [], "overall": {"runs": 0, "prompts": 0, "mention_rate": None, "citation_rate": None, "sov": None},
                "gaps": [], "unmeasured_prompts": [p["prompt"] for p in pset], "by_stage": [], "sentiment": []}
    tf = lambda s: s.astype(str).str.lower().isin(["true", "t", "1"])
    df["mentioned"], df["cited"] = tf(df["mentioned"]), tf(df["cited"])
    for c in ("cluster", "cited_url", "prompt", "source"):
        df[c] = df[c].fillna("").astype(str)
    df["comp"] = df["competitors"].map(_list)
    df["src"] = df["sources"].map(_list)
    df["stage"] = df["prompt"].map(lambda p: stage_by.get(p.lower()) or stage_of(p))
    canon = {}
    for c in comps:
        n = c.get("name") or c.get("domain")
        canon[(c.get("name") or "").lower()] = n
        canon[(c.get("domain") or "").lower()] = n
    df["comp"] = df["comp"].map(lambda xs: sorted(set(canon.get(str(x).lower(), str(x)) for x in xs)))
    df["n_comp"] = df["comp"].map(len)
    log("ai: %d probe runs across %d prompts and %d engines" % (len(df), df["prompt"].nunique(), df["engine"].nunique()))

    def sov(x):
        b = int(x["mentioned"].sum())
        return safe_div(b, b + int(x["n_comp"].sum()))

    def comp_rates(x):
        cnt = {}
        for xs in x["comp"]:
            for n in xs:
                cnt[n] = cnt.get(n, 0) + 1
        return cnt

    engines = []
    for e in list(dict.fromkeys(list(expected) + sorted(df["engine"].unique()))):
        x = df[df["engine"] == e]
        if x.empty:
            engines.append(none(e))
            continue
        n, k = len(x), int(x["mentioned"].sum())
        engines.append({"engine": e, "label": ENGINE_LABEL.get(e, e), "prompts": int(x["prompt"].nunique()), "runs": n, "mention_rate": safe_div(k, n), "citation_rate": safe_div(int(x["cited"].sum()), n), "sov": sov(x),
                        "mention_ci": wilson(k, n), "basis": "observed", "sources": sorted(set(x["source"]))})
    out = {"has_data": True, "engines": engines}
    n, k = len(df), int(df["mentioned"].sum())
    out["overall"] = {"runs": n, "prompts": int(df["prompt"].nunique()), "mention_rate": safe_div(k, n), "citation_rate": safe_div(int(df["cited"].sum()), n), "sov": sov(df), "mention_ci": wilson(k, n)}
    pr = []
    for (p, e), x in df.groupby(["prompt", "engine"], sort=False):
        cr = comp_rates(x)
        urls = x[x["cited_url"] != ""]["cited_url"]
        sent = x["sentiment"].dropna().astype(str)
        pr.append({"prompt": p, "cluster": x["cluster"].iloc[0], "stage": x["stage"].iloc[0], "engine": e, "runs": len(x), "mention_rate": safe_div(int(x["mentioned"].sum()), len(x)), "citation_rate": safe_div(int(x["cited"].sum()), len(x)),
                   "cited_url": urls.mode().iloc[0] if len(urls) else "", "competitors": [c for c, _v in sorted(cr.items(), key=lambda kv: (-kv[1], kv[0]))][:5], "sentiment": sent.mode().iloc[0] if len(sent) else None,
                   "accurate": None})
    out["prompts"] = pr
    # share of voice by cluster and by engine against each competitor (share of all brand + competitor namings)
    def shares(x):
        cr = comp_rates(x)
        b = int(x["mentioned"].sum())
        tot = b + sum(cr.values())
        s = dict((c, safe_div(v, tot)) for c, v in cr.items())
        lead = max(list(s.items()) + [(brand, safe_div(b, tot))], key=lambda kv: kv[1] or 0)[0] if tot else None
        return {"brand_sov": safe_div(b, tot), "shares": s, "leader": lead, "runs": len(x), "mention_rate": safe_div(b, len(x))}
    out["sov_by_cluster"] = [dict({"cluster": c or "(general)"}, **shares(x)) for c, x in df.groupby("cluster")]
    out["sov_by_engine"] = [dict({"engine": e, "label": ENGINE_LABEL.get(e, e)}, **shares(x)) for e, x in df.groupby("engine")]
    out["by_stage"] = [{"stage": s, "runs": len(x), "prompts": int(x["prompt"].nunique()), "mention_rate": safe_div(int(x["mentioned"].sum()), len(x)), "citation_rate": safe_div(int(x["cited"].sum()), len(x))} for s, x in df.groupby("stage")]
    cr = comp_rates(df)
    out["competitor_mentions"] = [{"name": c, "runs_named": v, "mention_rate": safe_div(v, n)} for c, v in sorted(cr.items(), key=lambda kv: (-kv[1], kv[0]))]
    sent = df[df["mentioned"]]["sentiment"].dropna().astype(str)
    out["sentiment"] = [{"sentiment": s, "runs": int(v), "share": safe_div(int(v), len(sent))} for s, v in sent.value_counts().items()]
    # trusted third-party sources: domains the engines cite, excluding the brand's own site
    cnt, runs_with = {}, {}
    comp_domains = set((c.get("domain") or "").lower() for c in comps)
    for xs in df["src"]:
        for d in set(str(s).lower() for s in xs):
            cnt[d] = cnt.get(d, 0) + 1
    cited_runs = int((df["src"].map(len) > 0).sum())
    ts = []
    for d, v in sorted(cnt.items(), key=lambda kv: (-kv[1], kv[0])):
        if d == bd or d.endswith("." + bd):
            continue
        ts.append({"domain": d, "citations": v, "share_of_runs": safe_div(v, n), "kind": "competitor" if d in comp_domains else "third party",
                   "brand_present": None if refset is None or d in comp_domains else bool(d in refset), "presence_basis": "the brand's backlink profile lists a link from this domain" if refset is not None else "not checked — no backlink data"})
    out["trusted_sources"] = ts[:40]
    out["runs_with_sources"] = cited_runs
    # where competitors are named and the brand is not
    gaps = []
    for p, x in df.groupby("prompt"):
        mr = safe_div(int(x["mentioned"].sum()), len(x))
        c = comp_rates(x)
        top = sorted(c.items(), key=lambda kv: (-kv[1], kv[0]))[:3]
        if top and (mr or 0) < 0.2 and top[0][1] / float(len(x)) >= 0.5:
            gaps.append({"prompt": p, "cluster": x["cluster"].iloc[0], "stage": x["stage"].iloc[0], "runs": len(x), "brand_mention_rate": mr, "named_instead": [{"name": a, "rate": safe_div(b, len(x))} for a, b in top]})
    gaps.sort(key=lambda g: (g["brand_mention_rate"] or 0, g["prompt"]))
    out["gaps"] = gaps[:25]
    have = set(df["prompt"].str.lower())
    out["unmeasured_prompts"] = [p["prompt"] for p in pset if p["prompt"].lower() not in have]
    return out


# ───────────────────────── readiness ─────────────────────────
def robots(inp):
    """{text} → {bots: [{bot, operator, purpose, allowed, rule}], has_file}. A bot is blocked when its own group — or,
    failing that, the * group — disallows '/'."""
    text = inp.get("text")
    if text is None:
        return {"has_file": None, "bots": [dict(bot=b, operator=o, purpose=w, allowed=None, rule="robots.txt was not read") for b, o, w in AI_BOTS]}
    groups, cur, last_was_agent = {}, [], False
    for line in text.splitlines():
        line = line.split("#", 1)[0].strip()
        if ":" not in line:
            continue
        k, v = [x.strip() for x in line.split(":", 1)]
        k = k.lower()
        if k == "user-agent":
            if not last_was_agent:
                cur = []
            cur.append(v.lower())
            groups.setdefault(v.lower(), [])
            last_was_agent = True
        elif k in ("disallow", "allow"):
            for a in cur:
                groups[a].append((k, v))
            last_was_agent = False
    def verdict(rules):
        dis = any(k == "disallow" and v == "/" for k, v in rules)
        allow_root = any(k == "allow" and v in ("/", "/*") for k, v in rules)
        return not dis or allow_root
    out = []
    for bot, op, what in AI_BOTS:
        own = groups.get(bot.lower())
        if own is not None:
            ok = verdict(own)
            rule = "its own group %s" % ("allows crawling" if ok else "has Disallow: /")
        elif "*" in groups:
            ok = verdict(groups["*"])
            rule = "no group of its own; the * group %s" % ("allows crawling" if ok else "has Disallow: /")
        else:
            ok, rule = True, "not mentioned — allowed by default"
        out.append({"bot": bot, "operator": op, "purpose": what, "allowed": ok, "rule": rule})
    return {"has_file": True, "bots": out}


def readiness(inp):
    """{pages_path? (own crawl csv), robots_text?, technical_js?[], brand, brand_terms[]} → {checks[{check, status, note, value}], bots[]}"""
    import json
    import pandas as pd
    from scm.util import safe_div
    checks = []
    rb = robots({"text": inp.get("robots_text")})
    need = ["OAI-SearchBot", "ChatGPT-User", "ClaudeBot", "PerplexityBot", "GPTBot", "Google-Extended", "Bingbot"]
    if rb["has_file"] is None:
        checks.append({"check": "AI crawlers allowed in robots.txt", "status": "warn", "note": inp.get("robots_note") or "robots.txt could not be read, so this is not verified.", "value": None})
    else:
        blocked = [b["bot"] for b in rb["bots"] if b["bot"] in need and b["allowed"] is False]
        checks.append({"check": "AI crawlers allowed in robots.txt", "status": "fail" if any(b in blocked for b in ("OAI-SearchBot", "ChatGPT-User", "PerplexityBot", "ClaudeBot", "Bingbot")) else "warn" if blocked else "pass",
                       "note": ("Blocked: %s. " % ", ".join(blocked) if blocked else "GPTBot, OAI-SearchBot, ChatGPT-User, ClaudeBot, PerplexityBot, Google-Extended and Bingbot are all allowed. ") + "(robots.txt as read for this run)", "value": len(blocked)})
    path = inp.get("pages_path")
    from scm.algo.rows import read_rows
    df = read_rows(inp.get("pages_path"), inp.get("keep") is True)
    if df is None or df.empty:
        for c in ("Content readable without JavaScript", "Answer-first passages", "Entity consistency (Organization markup and sameAs)", "Structured data coverage", "Freshness signals"):
            checks.append({"check": c, "status": "warn", "note": "Not checked — the site crawl has not run (Technical SEO agent), so there are no pages to read.", "value": None})
        return {"checks": checks, "bots": rb["bots"], "pages": 0}
    J = lambda v: (json.loads(v) if isinstance(v, str) and v.strip()[:1] in "[{" else None)
    df["page_type"] = df["page_type"].fillna("").astype(str)
    n = len(df)
    # 1. readable without JavaScript: words in the raw HTML against the rendered page
    rd = [J(v) for v in df["render_diff"]] if "render_diff" in df else []
    pairs = [(r.get("words_raw"), r.get("words_rendered")) for r in rd if isinstance(r, dict) and r.get("words_rendered")]
    if pairs:
        bad = sum(1 for a, b in pairs if (a or 0) < 0.7 * b)
        checks.append({"check": "Content readable without JavaScript", "status": "fail" if bad > len(pairs) * 0.3 else "warn" if bad else "pass",
                       "note": "%d of %d rendered pages show under 70%% of their words in the raw HTML. AI crawlers do not run JavaScript." % (bad, len(pairs)), "value": safe_div(bad, len(pairs))})
    elif inp.get("technical_js"):
        risky = [t for t in inp["technical_js"] if str(t.get("risk", "")).lower() in ("high", "medium")]
        checks.append({"check": "Content readable without JavaScript", "status": "fail" if any(str(t.get("risk")).lower() == "high" for t in risky) else "warn" if risky else "pass",
                       "note": "%d of %d templates carry a JavaScript-rendering risk according to the Technical SEO agent." % (len(risky), len(inp["technical_js"])), "value": safe_div(len(risky), len(inp["technical_js"]))})
    else:
        checks.append({"check": "Content readable without JavaScript", "status": "warn", "note": "No rendered-versus-raw comparison is stored for this crawl, so this is not verified.", "value": None})
    # 2. answer-first passages: content pages with at least one heading phrased as a question
    content = df[df["page_type"].isin(["article", "faq", "service", "category", "product"])]
    def has_q(v):
        hs = J(v) or []
        return any(isinstance(h, dict) and str(h.get("text", "")).strip().endswith("?") or re.match(r"(how|what|which|why|is|are|can|does|do|should|where|when)\b", str(h.get("text", "") if isinstance(h, dict) else h).lower()) for h in hs)
    if len(content) and "headings" in df:
        q = int(content["headings"].map(has_q).sum())
        sh = safe_div(q, len(content))
        checks.append({"check": "Answer-first passages", "status": "pass" if sh >= 0.5 else "warn" if sh >= 0.2 else "fail", "note": "%d of %d content pages carry a question-style heading (a proxy for an answer-first passage)." % (q, len(content)), "value": sh})
    else:
        checks.append({"check": "Answer-first passages", "status": "warn", "note": "No content pages with headings in the crawl.", "value": None})
    # 3. entity consistency
    types = [set(str(t) for t in (J(v) or [])) for v in df["schema_types"]] if "schema_types" in df else [set()] * n
    org_pages = sum(1 for t in types if t & {"Organization", "Corporation", "LocalBusiness", "AutomotiveBusiness", "Brand"})
    same_as = 0
    for v in (df["schema_raw"] if "schema_raw" in df else []):
        if isinstance(v, str) and '"sameAs"' in v:
            same_as = max(same_as, len(re.findall(r"https?://", v[v.find('"sameAs"'): v.find('"sameAs"') + 1500].split("]")[0])))
    terms = [t.lower() for t in (inp.get("brand_terms") or []) if t]
    titled = int(df["title"].fillna("").astype(str).str.lower().map(lambda t: any(b in t for b in terms)).sum()) if terms else None
    st = "pass" if org_pages and same_as >= 3 else "warn" if org_pages else "fail"
    checks.append({"check": "Entity consistency (Organization markup and sameAs)", "status": st, "value": same_as,
                   "note": "Organization-type markup on %d page(s); %d sameAs profile link(s) found%s." % (org_pages, same_as, "" if titled is None else "; the brand name is in the title of %d of %d pages" % (titled, n))})
    # 4. schema coverage
    with_schema = sum(1 for t in types if t)
    sh = safe_div(with_schema, n)
    all_types = set().union(*types) if types else set()
    want = [t for t in ("FAQPage", "Article", "Product", "BreadcrumbList", "Organization") if t not in all_types and not (t == "Article" and all_types & {"BlogPosting", "NewsArticle"})]
    checks.append({"check": "Structured data coverage", "status": "pass" if sh >= 0.7 and len(want) <= 1 else "warn" if sh >= 0.3 else "fail", "value": sh,
                   "note": "%d of %d crawled pages carry structured data%s." % (with_schema, n, ("; not found anywhere: %s" % ", ".join(want)) if want else "")})
    # 5. freshness
    dated = sum(1 for v in (df["schema_raw"] if "schema_raw" in df else []) if isinstance(v, str) and ("dateModified" in v or "datePublished" in v))
    arts = int((df["page_type"] == "article").sum())
    checks.append({"check": "Freshness signals", "status": "pass" if arts and dated >= arts * 0.7 else "warn" if dated else "fail" if arts else "warn", "value": safe_div(dated, arts),
                   "note": "%d page(s) declare datePublished / dateModified in markup against %d article page(s). Engines prefer sources they can date." % (dated, arts)})
    return {"checks": checks, "bots": rb["bots"], "pages": int(n)}


DEMO_ROBOTS = "User-agent: *\nDisallow: /api/\nDisallow: /search\nDisallow: /owners/account\n"


def demo_robots(_inp=None):
    """The demo site's robots.txt — the same text the demo site crawl uses, so the two agents agree."""
    try:
        from scm.sitecrawl.demo import ROBOTS_TXT
        return {"text": ROBOTS_TXT}
    except Exception:
        return {"text": DEMO_ROBOTS}


COMMANDS = {"aivis_prompts": prompts, "aivis_demo": demo, "aivis_score": score, "aivis_score_many": score_many, "aivis_analyse": analyse, "aivis_robots": robots, "aivis_readiness": readiness,
            "aivis_demo_robots": demo_robots}
