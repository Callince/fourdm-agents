"""Content engine (phase 4): every check on a draft is computed in code; a model may write the draft, never judge it.

  content_scan     the humanity scanner, ported line for line from content-team/agents/humanity.js: a 115-term lexicon
                   (severity 3/2/1), 16 sentence constructions, sentence-length rhythm (coefficient of variation),
                   paragraph uniformity and heading parallelism. Score = 100 − penalties; pass ≥ 85; severity-3 hits block.
  content_dossier  the fact ledger a draft may draw on, built from stored data only (crawled page text, the brand
                   agent's facts, keyword and Search Console figures): [{id, fact, figure, source, url, date, type}].
  content_claims   every sentence of the draft that states a number or names a proper noun is a claim; a claim is
                   verified only when each of its numbers and names appears in one dossier fact (or the brand's own
                   names). Otherwise it is "unverified" and fails the content gate.
  content_budget   per-section word budget ({min, max}) checked by count, and the page total.
  content_check    all of the above for one draft: {human, claims, budget, pass}.

Input draft shape (content-team's): {sections: [{heading, text | bullets[] | table}]}.
"""
import math, re

LEXICON = [
    ("delve", 3, "The single most recognised LLM word. Never use it."),
    ("delving", 3, "As above."),
    ("tapestry", 3, 'Machine metaphor. No human writes "a rich tapestry of".'),
    ("testament to", 3, 'Machine cliché for "proves" or "shows".'),
    ("navigating the", 3, '"Navigating the landscape/complexities" is pure LLM filler.'),
    ("in the realm of", 3, 'Say "in" or name the field.'),
    ("realm of", 3, "As above."),
    ("embark on", 3, 'Machine grandiosity for "start".'),
    ("embark upon", 3, "As above."),
    ("unlock the", 3, '"Unlock the potential/power of" — marketing-bot phrasing.'),
    ("unleash", 3, "As above."),
    ("ever-evolving", 3, "Machine filler adjective."),
    ("ever-changing", 3, "As above."),
    ("fast-paced", 3, '"In today\'s fast-paced world" is the canonical AI opener.'),
    ("in today's", 3, "Canonical AI opener. Delete and start with the actual point."),
    ("in conclusion", 3, "Nobody writes this outside a school essay. Just conclude."),
    ("it is worth noting", 3, "If it were worth noting you would have noted it."),
    ("it's worth noting", 3, "As above."),
    ("it is important to note", 3, "As above."),
    ("dive into", 3, 'Machine transition. So is "let\'s dive in".'),
    ("deep dive", 3, "As above."),
    ("game-changer", 3, "Dead metaphor, heavily over-produced by models."),
    ("game changer", 3, "As above."),
    ("best-in-class", 3, "Unfalsifiable brochure claim. Say what it does."),
    ("cutting-edge", 3, "As above."),
    ("state-of-the-art", 3, "As above."),
    ("the world of", 3, '"The world of X" — filler. Just say X.'),
    ("when it comes to", 3, "Machine transition. Rewrite the sentence to start with the subject."),
    ("that being said", 3, 'Machine hinge. Use "but" or start a new sentence.'),
    ("at the end of the day", 3, "Filler."),
    ("a myriad of", 3, '"Myriad" takes no "of", and either way it is machine vocabulary.'),
    ("plethora", 3, 'Machine vocabulary. Say "many" or give the number.'),
    ("multifaceted", 3, "Machine adjective."),
    ("holistic", 3, "Machine adjective, unless it is genuinely a term of art here."),
    ("paradigm shift", 3, "Dead metaphor."),
    ("synergy", 3, "Consultancy filler."),
    ("synergies", 3, "As above."),
    ("as an ai", 3, "Model self-reference has leaked into the draft. Remove entirely."),
    ("language model", 3, "Model self-reference. Remove."),
    ("i cannot", 3, "Assistant voice has leaked into the copy."),
    ("certainly!", 3, "Assistant voice. Remove."),
    ("let's explore", 3, "Assistant voice."),
    ("let us explore", 3, "Assistant voice."),
    ("in this article, we will", 3, "Never announce the article inside the article."),
    ("this article will", 3, "As above."),
    ("this blog will", 3, "As above."),
    ("we will explore", 3, "As above."),
    ("leverage", 2, 'Say "use". Reserve "leverage" for finance.'),
    ("leveraging", 2, "As above."),
    ("harness", 2, 'Say "use".'),
    ("harnessing", 2, "As above."),
    ("utilise", 2, 'Say "use".'),
    ("utilize", 2, 'Say "use".'),
    ("seamless", 2, "Over-produced. Say what actually happens without friction."),
    ("seamlessly", 2, "As above."),
    ("robust", 2, "Over-produced adjective. Say what makes it strong."),
    ("elevate", 2, 'Marketing-bot verb. Say "improve" and by how much.'),
    ("elevating", 2, "As above."),
    ("streamline", 2, "Over-produced. Name the step being removed."),
    ("empower", 2, "Over-produced. Say what the reader can now do."),
    ("transformative", 2, "Unfalsifiable. Give the change and the number."),
    ("revolutionise", 2, "As above."),
    ("revolutionize", 2, "As above."),
    ("unparalleled", 2, "Unfalsifiable superlative."),
    ("unwavering", 2, "Brochure adjective."),
    ("meticulous", 2, "Brochure adjective."),
    ("meticulously", 2, "As above."),
    ("bespoke", 2, "Over-produced unless the trade genuinely uses it."),
    ("curated", 2, "Over-produced outside museums."),
    ("vibrant", 2, "Over-produced adjective."),
    ("pivotal", 2, "Over-produced. Say why it matters."),
    ("crucial", 2, "Over-produced intensifier."),
    ("vital", 2, "Over-produced intensifier."),
    ("paramount", 2, "Over-produced intensifier."),
    ("underscore", 2, 'Machine verb for "shows".'),
    ("underscores", 2, "As above."),
    ("showcasing", 2, 'Machine verb. Say "showing" or name the thing.'),
    ("boasts", 2, 'Brochure verb. Say "has".'),
    ("nestled", 2, "Travel-brochure verb."),
    ("treasure trove", 2, "Dead metaphor."),
    ("landscape of", 2, '"The X landscape" — filler noun.'),
    ("in the ever", 2, 'Start of "in the ever-evolving landscape of".'),
    ("furthermore", 2, 'Machine connective. Use "and", or start a new sentence.'),
    ("moreover", 2, "As above."),
    ("additionally", 2, "As above."),
    ("consequently", 2, 'Machine connective. Use "so".'),
    ("nevertheless", 2, 'Machine connective. Use "but" or "even so".'),
    ("notably", 2, "Machine connective."),
    ("importantly", 2, "Machine connective."),
    ("ultimately", 2, "Machine connective."),
    ("essentially", 2, "Machine hedge."),
    ("fundamentally", 2, "Machine hedge."),
    ("arguably", 2, "Machine hedge."),
    ("aims to", 2, "Hedge. Say what it does."),
    ("seeks to", 2, "As above."),
    ("serves as", 2, 'Machine copula. Say "is".'),
    ("plays a role", 2, "Say what it actually does."),
    ("plays a crucial role", 3, "Canonical machine sentence. Rewrite entirely."),
    ("plays a vital role", 3, "As above."),
    ("a wide range of", 2, "Filler. Give the range."),
    ("a variety of", 2, "Filler. Name them or give the number."),
    ("various", 1, "Vague. Name them."),
    ("numerous", 1, "Vague. Give the number."),
    ("significant", 1, "Vague intensifier. Give the figure."),
    ("comprehensive", 1, "Self-praise. Let the content be comprehensive."),
    ("cater to", 1, "Over-produced."),
    ("ensure", 1, "Over-produced in volume."),
    ("enhance", 1, 'Over-produced. Say "improve" and quantify.'),
    ("facilitate", 1, 'Say "help" or name the action.'),
    ("optimal", 1, "Over-produced unless it is a measured optimum."),
    ("key", 1, 'Over-produced as an adjective ("key factor", "key benefit").'),
]

_I = re.I
CONSTRUCTIONS = [
    (re.compile(r"\bit'?s not (just|only) [^.,;]{2,60},? it'?s\b", _I), 3, '"It\'s not just X, it\'s Y" — the most over-produced LLM sentence shape. Rewrite as a plain statement.'),
    (re.compile(r"\bnot only [^.,;]{2,60},? but also\b", _I), 3, '"Not only X but also Y" — machine construction. Split into two sentences or use "and".'),
    (re.compile(r"\bwhether you'?re [^.,;]{2,60} or\b", _I), 3, '"Whether you\'re X or Y" — machine audience-hedge opener. Address one reader.'),
    (re.compile(r"\bfrom [^.,;]{2,40} to [^.,;]{2,40}, ", _I), 2, '"From X to Y, ..." — machine scene-setting opener. Start with the point.'),
    (re.compile(r"\bmore than just\b", _I), 3, '"More than just X" — machine construction.'),
    (re.compile(r"\bin an era (where|of)\b", _I), 3, '"In an era where..." — machine opener.'),
    (re.compile(r"\bas we (move|look) (forward|ahead|into)\b", _I), 3, "Machine closer."),
    (re.compile(r"\bthe key (is|to) (understanding|remember)", _I), 2, "Machine summarising tic."),
    (re.compile(r"\bby (understanding|leveraging|embracing) [^.,;]{2,60}, you can\b", _I), 3, '"By doing X, you can Y" — machine payoff sentence.'),
    (re.compile(r"\bremember,? (that )?\b", _I), 2, "Assistant voice addressing the reader as a student."),
    (re.compile(r"\bhere'?s (the thing|what|why|how)\b", _I), 2, "Blog-bot hook. Cut it and make the point."),
    (re.compile(r"\bthink of it (as|like)\b", _I), 2, "Machine analogy scaffold."),
    (re.compile(r"\bthe short answer is\b", _I), 2, "Assistant voice."),
    (re.compile(r"\blet'?s (take a look|break (it|this) down|get started)\b", _I), 3, "Assistant voice."),
    (re.compile(u"[\U0001F300-\U0001FAFF☀-➿]"), 2, "Emoji in body copy. Remove unless the brand voice explicitly uses them."),
    (re.compile(r"\bkey takeaways?\b", _I), 2, '"Key takeaways" box is a machine-content signature. Fold the substance into the prose.'),
]


def _jround(x, nd=0):
    """JavaScript Math.round (half up), at nd decimals."""
    f = 10 ** nd
    return math.floor(x * f + 0.5) / f if nd else int(math.floor(x + 0.5))


def prose_of(output):
    out = {"prose": [], "headings": [], "tables": 0}
    if not isinstance(output, dict) or not isinstance(output.get("sections"), list):
        return out
    for s in output["sections"]:
        s = s or {}
        if s.get("heading"):
            out["headings"].append(str(s["heading"]))
        if s.get("text"):
            out["prose"].append({"heading": s.get("heading") or "", "text": str(s["text"])})
        elif isinstance(s.get("bullets"), list):
            out["prose"].append({"heading": s.get("heading") or "", "text": "\n".join(str(b) for b in s["bullets"])})
        elif s.get("table"):
            out["tables"] += 1
    return out


def word_count(text):
    t = re.sub(r"<[^>]+>", " ", str(text or ""))
    t = re.sub(r"https?://\S+", " ", t)
    t = re.sub(r"[#*_`>|]", " ", t)
    return len([w for w in re.split(r"\s+", t) if re.search(r"[a-z0-9]", w, re.I)])


ABBR = re.compile(r"\b(mr|mrs|ms|dr|prof|sr|jr|st|vs|etc|e\.g|i\.e|inc|ltd|co|no|fig|approx|est)\.", re.I)
_SPLIT = re.compile(u"(?<=[.!?])[\\s\\n]+(?=[A-Z0-9\"'“])")


def sentences(text):
    guarded = ABBR.sub(lambda m: m.group(0).replace(".", "\x01", 1), str(text or ""))
    return [s for s in (p.replace("\x01", ".").strip() for p in _SPLIT.split(guarded)) if len(s) > 1]


def rhythm(text):
    lens = [n for n in (len([w for w in re.split(r"\s+", s) if w]) for s in sentences(text)) if n > 0]
    if len(lens) < 6:
        return {"n": len(lens), "mean": 0, "cv": 1, "short": 0, "long": 0, "enough": False}
    mean = sum(lens) / float(len(lens))
    sd = math.sqrt(sum((x - mean) ** 2 for x in lens) / len(lens))
    return {"n": len(lens), "mean": _jround(mean, 1), "cv": _jround(sd / (mean or 1), 3),
            "short": len([n for n in lens if n <= 6]), "long": len([n for n in lens if n >= 30]), "enough": True}


def paragraph_shape(text):
    paras = [p for p in (x.strip() for x in re.split(r"\n{2,}", str(text or ""))) if len(p) > 40]
    if len(paras) < 4:
        return {"n": len(paras), "uniform": False, "mode": 0, "modeShare": 0}
    counts = [len(sentences(p)) for p in paras]
    freq = {}
    for c in counts:
        freq[c] = freq.get(c, 0) + 1
    # JS: Object.entries lists integer keys ascending, then a stable sort by frequency
    mode, hits = sorted(sorted(freq.items()), key=lambda kv: -kv[1])[0]
    share = hits / float(len(counts))
    return {"n": len(paras), "uniform": share >= 0.6, "mode": mode, "modeShare": _jround(share * 100)}


def heading_shape(headings):
    hs = [h for h in (headings or []) if h and len(h) > 3]
    if len(hs) < 4:
        return {"n": len(hs), "parallel": False, "share": 0, "pattern": ""}

    def first(h):
        parts = h.strip().split()
        return re.sub(r"[^a-z]", "", (parts[0] if parts else "").lower())
    ing = len([h for h in hs if re.search(r"ing$", first(h))])
    how = len([h for h in hs if re.match(r"how\b", h.strip(), re.I)])
    share = max(ing, how) / float(len(hs))
    return {"n": len(hs), "parallel": share >= 0.5, "share": _jround(share * 100),
            "pattern": 'gerund-initial ("Understanding…", "Choosing…")' if ing >= how else '"How to…" repeated'}


def lexical_hits(prose, extra_banned=None):
    hits = []
    extras = [(w, 3, "On the brief's banned-terms list — this brand never uses this word.")
              for w in (str(x or "").strip().lower() for x in (extra_banned or [])) if w]
    for p in prose:
        heading, text = p["heading"], p["text"]
        sents = sentences(text)
        for w, sev, why in LEXICON + extras:
            rx = re.compile(r"(?<![a-z0-9])%s(?![a-z0-9])" % re.escape(w), re.I)
            found = rx.findall(text)
            if not found:
                continue
            loose = re.compile(re.escape(w), re.I)
            where = next((s for s in sents if rx.search(s) or loose.search(s)), "")
            hits.append({"kind": "lexical", "term": w, "count": len(found), "severity": sev, "why": why, "section": heading, "example": where[:220]})
        for rx, sev, why in CONSTRUCTIONS:
            found = [m.group(0) for m in rx.finditer(text)]
            if not found:
                continue
            where = next((s for s in sents if rx.search(s)), found[0])
            hits.append({"kind": "construction", "term": found[0][:60], "count": len(found), "severity": sev, "why": why, "section": heading, "example": str(where)[:220]})
    merged = {}
    order = []
    for h in hits:
        k = "%s:%s" % (h["kind"], h["term"].lower())
        if k in merged:
            merged[k]["count"] += h["count"]
            if h["section"] not in merged[k]["sections"]:
                merged[k]["sections"].append(h["section"])
        else:
            d = dict(h)
            d["sections"] = [h["section"]]
            merged[k] = d
            order.append(k)
    out = []
    for k in order:
        d = merged[k]
        d["sections"] = [s for s in d["sections"] if s][:6]
        out.append(d)
    out.sort(key=lambda h: -(h["severity"] * h["count"]))
    return out


def score(hits, rh, paras, heads, words):
    penalty, notes = 0.0, []
    per1k = 1000.0 / words if words > 0 else 1
    lex = sum((h["severity"] ** 2) * h["count"] for h in hits) * per1k * 0.9
    penalty += min(55, lex)
    if lex > 4:
        notes.append("Machine vocabulary: %d flagged terms across %d distinct tells." % (sum(h["count"] for h in hits), len(hits)))
    if rh["enough"]:
        if rh["cv"] < 0.30:
            penalty += 22
            notes.append("Sentence rhythm is mechanical (variation %s; human writing sits near 0.6). Every sentence is roughly %s words." % (rh["cv"], rh["mean"]))
        elif rh["cv"] < 0.42:
            penalty += 12
            notes.append("Sentence rhythm is flat (variation %s; target above 0.55)." % rh["cv"])
        elif rh["cv"] < 0.52:
            penalty += 5
            notes.append("Sentence rhythm is slightly even (variation %s)." % rh["cv"])
        if rh["short"] == 0 and rh["n"] > 25:
            penalty += 6
            notes.append("Not one short sentence in the whole piece. People write short sentences for emphasis.")
    if paras["uniform"]:
        penalty += 9
        notes.append("%s%% of paragraphs are exactly %s sentences long — a machine signature." % (paras["modeShare"], paras["mode"]))
    if heads["parallel"]:
        penalty += 7
        notes.append("%s%% of headings follow the same pattern: %s." % (heads["share"], heads["pattern"]))
    return max(0, _jround(100 - penalty)), notes


def analyse(output, banned=None, threshold=85):
    p = prose_of(output)
    text = "\n\n".join(x["text"] for x in p["prose"])
    words = word_count(text)
    hits = lexical_hits(p["prose"], banned)
    rh = rhythm(text)
    paras = paragraph_shape(text)
    heads = heading_shape(p["headings"])
    value, notes = score(hits, rh, paras, heads, words)
    return {"score": value, "pass": value >= threshold, "limit": threshold, "words": words, "tables": p["tables"], "rhythm": rh,
            "paragraphs": paras, "headings": heads, "hits": hits, "notes": notes, "blocking": [h for h in hits if h["severity"] == 3]}


def scan(inp):
    return analyse(inp.get("draft") or {}, inp.get("banned_terms"), inp.get("threshold") or 85)


# ── fact dossier ───────────────────────────────────────────────────────────────
NUM = re.compile(r"(?<![\w.])[$₹€£]?\d[\d,]*(?:\.\d+)?\s*(?:%|percent|k|m|bn|million|billion|lakh|crore)?(?![\w])", re.I)
_STOP = set("""The A An And But Or If In On At To For Of By With From As It Its This That These Those We Our You Your They Their
He She His Her Is Are Was Were Be Been Not No Yes Here There When Where Why How What Which Who Each Every All Some Most
Many More Less Few One Two Three Four Five Six Seven Eight Nine Ten First Second Third Next Last Also Then So Because
While During After Before Since Until Until Unlike Like Today Monday Tuesday Wednesday Thursday Friday Saturday Sunday
January February March April May June July August September October November December Q FAQ FAQs""".split())


def _norm_num(tok):
    t = tok.lower().replace(",", "").replace(" ", "")
    t = t.replace("percent", "%")
    for c in "$₹€£":
        t = t.replace(c, "")
    mult = {"k": 1e3, "m": 1e6, "million": 1e6, "bn": 1e9, "billion": 1e9, "lakh": 1e5, "crore": 1e7}
    pct = t.endswith("%")
    t = t.rstrip("%")
    m = re.match(r"^(\d+(?:\.\d+)?)([a-z]*)$", t)
    if not m:
        return t
    v = float(m.group(1)) * mult.get(m.group(2), 1)
    s = ("%f" % v).rstrip("0").rstrip(".")
    return s + ("%" if pct else "")


def numbers(text):
    return [_norm_num(m.group(0)) for m in NUM.finditer(str(text or ""))]


def entities(sentence):
    """Capitalised words that are not the sentence's first word and not common function words — proper names."""
    words = re.findall(r"[A-Za-z][A-Za-z&'\-]+", sentence)
    out = []
    for i, w in enumerate(words):
        base = w[:-2] if w.endswith("'s") else w
        if i == 0 or not w[0].isupper() or base in _STOP:
            continue
        out.append(base.lower())
    return out


def dossier(inp):
    """Fact ledger from stored data. inp: {facts: [{fact, figure?, source, url?, date?, type}], pages: [{url, text, date?}]}"""
    ledger = []

    def add(fact, figure, source, url, date, typ):
        fact = re.sub(r"\s+", " ", str(fact or "")).strip()
        if not fact or len(fact) > 400:
            return
        ledger.append({"id": "F-%03d" % (len(ledger) + 1), "fact": fact, "figure": figure, "source": source, "url": url or "", "date": date or "", "type": typ})
    for f in inp.get("facts") or []:
        add(f.get("fact"), f.get("figure"), f.get("source") or "stored data", f.get("url"), f.get("date"), f.get("type") or "data")
    for pg in (inp.get("pages") or [])[:200]:
        for s in sentences(re.sub(r"\s+", " ", str(pg.get("text") or ""))):
            if 20 <= len(s) <= 400 and (NUM.search(s) or entities(s)):
                add(s, None, "the brand's own page (crawl)", pg.get("url"), pg.get("date"), "site")
    seen, out = set(), []
    for f in ledger:
        k = f["fact"].lower()
        if k not in seen:
            seen.add(k)
            out.append(f)
    for i, f in enumerate(out):
        f["id"] = "F-%03d" % (i + 1)
    return {"facts": out[:3000], "count": len(out)}


def claims(inp):
    """inp: {draft | text, dossier: {facts}, allow: [brand names, product names…]}"""
    text = inp.get("text")
    if text is None:
        text = "\n\n".join(p["text"] for p in prose_of(inp.get("draft") or {})["prose"])
    facts = (inp.get("dossier") or {}).get("facts") or []
    index = []
    for f in facts:
        blob = "%s %s" % (f.get("fact") or "", f.get("figure") if f.get("figure") is not None else "")
        index.append((f["id"], set(numbers(blob)), blob.lower()))
    allow = set(str(a).lower() for a in (inp.get("allow") or []) if a)
    allow_words = set(w for a in allow for w in re.findall(r"[a-z][a-z&'\-]+", a))
    checked, verified, unverified = 0, [], []
    for s in sentences(re.sub(r"<[^>]+>", " ", text)):
        nums = numbers(s)
        ents = [e for e in entities(s) if e not in allow_words]
        if not nums and not ents:
            continue
        checked += 1
        support = []
        for fid, fnums, blob in index:
            if all(n in fnums for n in nums) and all(re.search(r"(?<![a-z0-9])%s(?![a-z0-9])" % re.escape(e), blob) for e in ents):
                support.append(fid)
                if len(support) >= 3:
                    break
        if support:
            verified.append({"claim": s[:300], "fact_ids": support})
        else:
            missing = [n for n in nums if not any(n in fn for _, fn, _ in index)] + [e for e in ents if not any(e in b for _, _, b in index)]
            unverified.append({"claim": s[:300], "numbers": nums, "names": ents, "not_in_dossier": missing[:10]})
    return {"checked": checked, "verified": verified, "unverified": unverified,
            "method": "A sentence with a number or a proper name is a claim. It is verified when one dossier fact contains every number and name in it (brand and product names excepted)."}


def budget(inp):
    """inp: {draft, budgets: {heading or '*': {min, max}}, total: {min, max}}"""
    p = prose_of(inp.get("draft") or {})
    bs = inp.get("budgets") or {}
    rows, fails = [], []
    for x in p["prose"]:
        n = word_count(x["text"])
        b = bs.get(x["heading"]) or bs.get("*")
        ok = True
        if b:
            ok = (b.get("min") is None or n >= b["min"]) and (b.get("max") is None or n <= b["max"])
        rows.append({"heading": x["heading"], "words": n, "budget": b, "ok": ok})
        if not ok:
            fails.append("%s: %d words (budget %s–%s)" % (x["heading"] or "(untitled)", n, b.get("min", "—"), b.get("max", "—")))
    total = sum(r["words"] for r in rows)
    t = inp.get("total") or {}
    if t and ((t.get("min") is not None and total < t["min"]) or (t.get("max") is not None and total > t["max"])):
        fails.append("page total %d words (budget %s–%s)" % (total, t.get("min", "—"), t.get("max", "—")))
    return {"sections": rows, "total": total, "ok": not fails, "failures": fails}


def check(inp):
    draft = inp.get("draft") or {}
    h = analyse(draft, inp.get("banned_terms"), inp.get("threshold") or 85)
    cl = claims({"draft": draft, "dossier": inp.get("dossier"), "allow": inp.get("allow")})
    bd = budget({"draft": draft, "budgets": inp.get("budgets"), "total": inp.get("total")})
    human = {"score": h["score"], "pass": h["pass"] and not h["blocking"], "limit": h["limit"], "words": h["words"],
             "hits": ["%s ×%d" % (x["term"], x["count"]) for x in h["hits"][:12]], "blocking": [x["term"] for x in h["blocking"]], "notes": h["notes"]}
    return {"human": human, "claims": {"checked": cl["checked"], "verified": len(cl["verified"]), "unverified": [u["claim"] for u in cl["unverified"]], "detail": cl},
            "budget": bd, "pass": human["pass"] and not cl["unverified"] and bd["ok"]}


def check_many(inp):
    """{items: [{key, draft, budgets?, total?}], dossier, allow, banned_terms} → {results: {key: check}} — one call for a batch."""
    out = {}
    for it in inp.get("items") or []:
        out[it["key"]] = check({"draft": it.get("draft"), "dossier": inp.get("dossier"), "allow": inp.get("allow"), "banned_terms": inp.get("banned_terms"),
                                "budgets": it.get("budgets"), "total": it.get("total"), "threshold": inp.get("threshold")})
    return {"results": out}


def to_html(inp):
    """{sections: [{heading, text | bullets}]} → body HTML (headings as h2, blank-line paragraphs as <p>, bullets as <ul>)."""
    import html as H
    out = []
    for s in (inp.get("draft") or {}).get("sections") or []:
        if s.get("heading"):
            out.append("<h2>%s</h2>" % H.escape(str(s["heading"])))
        if s.get("text"):
            for para in re.split(r"\n{2,}", str(s["text"])):
                if para.strip():
                    out.append("<p>%s</p>" % H.escape(para.strip()).replace("\n", "<br>"))
        elif isinstance(s.get("bullets"), list):
            out.append("<ul>%s</ul>" % "".join("<li>%s</li>" % H.escape(str(b)) for b in s["bullets"]))
    return {"html": "\n".join(out)}


COMMANDS = {"content_check_many": check_many, "content_html": to_html, "content_scan": scan, "content_dossier": dossier, "content_claims": claims, "content_budget": budget, "content_check": check}
