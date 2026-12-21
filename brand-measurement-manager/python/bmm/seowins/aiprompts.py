"""AI-answer probes: the prompt set and the scoring of one answer. Ported from the SEO Campaign Manager
(python/scm/aivis: `prompts`, `score`, `score_many`). Text matching only — no model marks an answer.

AI answers vary between runs, so nothing here is a yes/no: every figure downstream is a rate over a number of answers.
"""
import re

STAGE_RULES = [
    ("local action", r"near me|showroom|dealer|test ride|service cent|in [a-z]+$|where (can|to)"),
    ("decision", r"price|cost|emi|loan|subsidy|offer|book|buy|worth|warranty|on[- ]road|cheapest"),
    ("consideration", r"\bvs\b|versus|best|top \d+|compare|comparison|which|review|alternative|better"),
    ("retention", r"service|maintenance|battery replacement|insurance|repair|how to charge|charging time"),
    ("awareness", r"what is|how (does|do|long|much|far)|why|is it|are there|guide|explain|range|battery life"),
]
_QWORD = r"(how|what|which|why|is|are|can|does|do|should|where|when)\b"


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
    """{ai_keywords[{keyword, cluster}], clusters[{cluster, head}], category, brand, competitors[names], cities[], country, cap}
    → [{prompt, cluster, stage, from}] — real buyer questions; nothing brand-leading except the brand checks."""
    cap = int(inp.get("cap") or 12)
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
            add(kw if re.match(_QWORD, kw.lower()) else "What should I know about %s" % kw, k.get("cluster"), "tracked question")
    for c in inp.get("clusters") or []:
        name = (c.get("cluster") or "").strip()
        if not name or name.lower() in ("brand", "other"):
            continue
        head = c.get("head") or name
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


def _dom(u):
    m = re.match(r"(?:https?://)?(?:www\.)?([^/\s:?#]+)", (u or "").strip().lower())
    return m.group(1) if m else ""


def score(inp):
    """{answer, urls[], brand_terms[], brand_domain, competitors[{name, domain}]} → {mentioned, cited, cited_url, competitors[], excerpt}
    A mention is the brand name as a whole word; a citation is a link to the brand's domain."""
    text = inp.get("answer") or ""
    low = text.lower()
    bd = (inp.get("brand_domain") or "").lower()
    urls = [u for u in (inp.get("urls") or []) if u] + re.findall(r"https?://[^\s)\]>\"']+", text)
    word = lambda t: re.search(r"(^|[^a-z0-9])%s([^a-z0-9]|$)" % re.escape(t.lower()), low) is not None
    terms = [t for t in (inp.get("brand_terms") or []) if t and len(t) > 2]
    mentioned = any(word(t) for t in terms)
    own = [u for u in urls if bd and (_dom(u) == bd or _dom(u).endswith("." + bd))]
    comps = []
    for c in inp.get("competitors") or []:
        n, dm = c.get("name") or "", (c.get("domain") or "").lower()
        if (n and word(n)) or (dm and any(_dom(u) == dm or _dom(u).endswith("." + dm) for u in urls)):
            comps.append(n or dm)
    srcs = []
    for u in urls:
        dm = _dom(u)
        if dm and dm not in srcs:
            srcs.append(dm)
    i = min([low.find(t.lower()) for t in terms if low.find(t.lower()) >= 0] or [-1]) if mentioned else -1
    return {"mentioned": mentioned, "cited": bool(own), "cited_url": own[0] if own else "", "competitors": comps, "sources": srcs[:25],
            "excerpt": re.sub(r"\s+", " ", text[max(0, i - 120): i + 280] if i >= 0 else text[:300]).strip()}


def score_many(inp):
    """{answers[{engine, prompt, cluster, answer, urls[]}], brand_terms, brand_domain, competitors} → {rows: [seo_ai_probes row]}"""
    rows = []
    for a in inp.get("answers") or []:
        r = score({"answer": a.get("answer"), "urls": a.get("urls"), "brand_terms": inp.get("brand_terms"), "brand_domain": inp.get("brand_domain"), "competitors": inp.get("competitors")})
        rows.append({"engine": a.get("engine"), "prompt": a.get("prompt"), "cluster": a.get("cluster") or "", "run": int(a.get("run") or 1), "stage": a.get("stage") or stage_of(a.get("prompt")),
                     "model": a.get("model") or "", "sources": r["sources"], "mentioned": r["mentioned"], "cited": r["cited"], "cited_url": r["cited_url"],
                     "sentiment": "", "competitors": r["competitors"], "answer_excerpt": r["excerpt"][:600], "source": a.get("source") or "dataforseo"})
    return {"rows": rows}


AI_BOTS = [  # (user-agent token, operator, what it does)
    ("GPTBot", "OpenAI", "collects pages for model training"),
    ("OAI-SearchBot", "OpenAI", "indexes pages so ChatGPT search can cite them"),
    ("ChatGPT-User", "OpenAI", "fetches a page when a ChatGPT user asks about it"),
    ("ClaudeBot", "Anthropic", "collects pages for Claude"),
    ("PerplexityBot", "Perplexity", "indexes pages so Perplexity can cite them"),
    ("Google-Extended", "Google", "controls use for Gemini training and grounding (not Search AI Overviews)"),
    ("Bingbot", "Microsoft", "the Bing index that Copilot answers are grounded on"),
]


def robots(inp):
    """{text} → {has_file, bots: [{bot, operator, purpose, allowed, rule}]}. A bot is blocked when its own group — or,
    failing that, the * group — disallows '/'. Ported from the SEO Campaign Manager (aivis_robots). A reading of access, not an audit."""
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
        return not dis or any(k == "allow" and v in ("/", "/*") for k, v in rules)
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
