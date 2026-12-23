"""The final gate and the content score. No model anywhere: every part is measured.

    similarity      how alike the outputs of one run are — in words, in structure and in their openings
    content_score   per output: human (AI check gate), seo, keywords, brief, voice, originality, grammar → overall, pass / fail and the reasons

A part that cannot be measured (a package missing, nothing to compare with, no keywords planned) is None with a note — never a made-up number.
"""
import difflib
import json
import os
import re

from cgm.textstats import md_to_text, sentences, voice_distance, voice_gaps, voice_score, voice_vector, words
from cgm.util import log, safe_div

DEFAULT_WEIGHTS = {"human": 0.30, "seo": 0.15, "keywords": 0.15, "brief": 0.15, "voice": 0.05, "originality": 0.10, "grammar": 0.10}
PARTS = ["human", "seo", "keywords", "brief", "voice", "originality", "grammar"]
_STOP = set("a an the in of for to and or on at by with from is are be as it its this that your you our we i was were has have had not but if so than then".split())


def _blocks(md):
    from cgm.kw import md_blocks
    return md_blocks(md)


def _shape(md):
    """The skeleton of a text: block-type sequence, heading count, words per section, opening sentence and its type."""
    blocks = _blocks(md)
    seq, sections, heads = [], [0], 0
    for b in blocks:
        n = len(words(b["text"]))
        if b["type"] == "heading":
            seq.append("h%d" % b["level"])
            heads += 1
            sections.append(0)
        else:
            seq.append({"paragraph": "p", "list": "l", "table": "t"}.get(b["type"], "p"))
            sections[-1] += n
    sections = [s for s in sections if s > 0]
    body = " ".join(b["text"] for b in blocks if b["type"] in ("paragraph", "list"))
    first = (sentences(body) or [""])[0]
    low = first.strip().lower()
    if not low:
        otype = None
    elif low.rstrip("\"'”’) ").endswith("?"):
        otype = "question"
    elif low.rstrip("\"'”’) ").endswith("!"):
        otype = "exclamation"
    elif re.match(r"^\W*\d", low):
        otype = "number"
    elif re.match(r"^\W*(?:imagine|picture|think|consider|meet|stop|start|let's|lets|look|take|try|forget)\b", low):
        otype = "imperative"
    elif re.match(r"^\W*(?:in|when|if|as|while|for|with|from|whether|by|after|before|at|on)\b", low):
        otype = "lead-in clause"
    elif re.match(r"^\W*(?:i|we|my|our)\b", low):
        otype = "first person"
    elif re.match(r"^\W*(?:you|your)\b", low):
        otype = "second person"
    else:
        otype = "statement"
    return {"seq": seq, "heads": heads, "sections": sections, "opening_type": otype, "opening": words(body)[:40], "body": body}


def _structure_similarity(a, b):
    """0..1, or None when both texts are too small to have a structure (fewer than 3 blocks each)."""
    if len(a["seq"]) < 3 and len(b["seq"]) < 3:
        return None
    seq = difflib.SequenceMatcher(None, a["seq"], b["seq"], autojunk=False).ratio()
    opening = 1.0 if (a["opening_type"] and a["opening_type"] == b["opening_type"]) else 0.0
    hmax = max(a["heads"], b["heads"])
    heads = 1.0 if hmax == 0 else 1.0 - abs(a["heads"] - b["heads"]) / float(hmax)
    sa, sb = a["sections"], b["sections"]
    if sa and sb:
        ta, tb = float(sum(sa)), float(sum(sb))
        n = max(len(sa), len(sb))
        pa = [x / ta for x in sa] + [0.0] * (n - len(sa))
        pb = [x / tb for x in sb] + [0.0] * (n - len(sb))
        sizes = 1.0 - 0.5 * sum(abs(x - y) for x, y in zip(pa, pb))
    else:
        sizes = 0.0
    return round(0.5 * seq + 0.15 * opening + 0.15 * heads + 0.2 * sizes, 3)


def _opening_similarity(a, b):
    if not a or not b:
        return None
    ca, cb = set(w for w in a if w not in _STOP), set(w for w in b if w not in _STOP)
    jac = safe_div(len(ca & cb), len(ca | cb)) or 0.0
    run = difflib.SequenceMatcher(None, a, b, autojunk=False).ratio()
    return round(0.5 * jac + 0.5 * run, 3)


def _tfidf_matrix(texts, background=None):
    """Pairwise cosine of TF-IDF word 1–2-grams, or None when the texts carry no words. `background` (the brand's and
    competitors' own pages) teaches the weighting which words the whole category shares, so two texts are not called
    alike merely for both saying the brand's name and its product words."""
    from sklearn.feature_extraction.text import TfidfVectorizer
    from sklearn.metrics.pairwise import linear_kernel
    try:
        vec = TfidfVectorizer(ngram_range=(1, 2), sublinear_tf=True, stop_words="english", max_features=200000)
        vec.fit(list(texts) + [b for b in (background or []) if b and b.strip()])
        m = vec.transform(texts)
    except ValueError:
        return None
    return linear_kernel(m, m)


# Two pieces of the same format share most of their skeleton by definition (a heading, paragraphs, a heading…), so
# structure only counts against originality above this level, where the outline itself has been reused.
STRUCTURE_FLOOR = 0.6


def _shared_phrases(a, b, limit=8):
    """The distinctive 2–4 word phrases two texts both use (what makes them read alike), longest first."""
    def grams(t):
        ws = [w for w in words(t)]
        out = set()
        for n in (4, 3, 2):
            for i in range(len(ws) - n + 1):
                g = ws[i:i + n]
                if g[0] in _STOP or g[-1] in _STOP or sum(1 for w in g if w not in _STOP) < 2:
                    continue
                out.add(" ".join(g))
        return out
    both = grams(a) & grams(b)
    keep = []
    for g in sorted(both, key=lambda s: (-len(s.split()), s)):
        if not any(g in k for k in keep):
            keep.append(g)
    return keep[:limit]


def similarity(inp):
    inp = inp or {}
    texts = [t for t in (inp.get("texts") or []) if isinstance(t, dict)]
    notes = []
    items = []
    for n, t in enumerate(texts):
        md = t.get("text") or ""
        sh = _shape(md if isinstance(md, str) else "")
        plain = " ".join(b["text"] for b in _blocks(md if isinstance(md, str) else ""))
        items.append({"idx": t.get("idx", n + 1), "shape": sh, "plain": plain})
    usable = [i for i in items if len(words(i["plain"])) >= 5]
    skipped = [i["idx"] for i in items if i not in usable]
    if skipped:
        notes.append("Too short to compare (under 5 words): %s." % ", ".join(str(s) for s in skipped))
    pairs, nearest, maxc = [], {}, {}
    background = [str(b) for b in (inp.get("background") or []) if isinstance(b, str)][:600]
    if len(usable) >= 2:
        sim = _tfidf_matrix([i["plain"] for i in usable], background)
        if sim is None:
            notes.append("The texts have no comparable words.")
        flat = 0
        for x in range(len(usable)):
            for y in range(x + 1, len(usable)):
                a, b = usable[x], usable[y]
                ts = round(float(min(1.0, sim[x][y])), 3) if sim is not None else None
                ss = _structure_similarity(a["shape"], b["shape"])
                os_ = _opening_similarity(a["shape"]["opening"], b["shape"]["opening"])
                got = [(0.6, ts), (0.25, ss), (0.15, os_)]
                wsum = sum(w for w, v in got if v is not None)
                combined = round(sum(w * v for w, v in got if v is not None) / wsum, 3) if wsum else None
                if ss is None:
                    flat += 1
                # what originality is scored on: the words first, the opening, and only the part of the outline that goes beyond the format
                excess = None if ss is None else max(0.0, (ss - STRUCTURE_FLOOR) / (1.0 - STRUCTURE_FLOOR))
                got2 = [(0.7, ts), (0.15, os_), (0.15, excess)]
                w2 = sum(w for w, v in got2 if v is not None)
                overlap = round(sum(w * v for w, v in got2 if v is not None) / w2, 3) if w2 else None
                pairs.append({"a": a["idx"], "b": b["idx"], "text_similarity": ts, "structure_similarity": ss, "opening_similarity": os_, "combined": combined, "overlap": overlap})
                if combined is not None:
                    for me, other, mine, theirs in ((a["idx"], b["idx"], a, b), (b["idx"], a["idx"], b, a)):
                        if str(me) not in nearest or (overlap or 0) > (nearest[str(me)].get("overlap") or 0):
                            nearest[str(me)] = {"idx": other, "combined": combined, "overlap": overlap, "text_similarity": ts, "structure_similarity": ss, "opening_similarity": os_,
                                                "same_opening_type": bool(mine["shape"]["opening_type"] and mine["shape"]["opening_type"] == theirs["shape"]["opening_type"]),
                                                "outline": " ".join(mine["shape"]["seq"])[:400], "other_outline": " ".join(theirs["shape"]["seq"])[:400],
                                                "shared_phrases": _shared_phrases(mine["plain"], theirs["plain"])}
                    for me, other in ((a["idx"], b["idx"]), (b["idx"], a["idx"])):
                        if combined > maxc.get(str(me), (-1, None))[0]:
                            maxc[str(me)] = (combined, other)
        for k, (c_, o_) in maxc.items():
            if k in nearest:
                nearest[k]["max_combined"], nearest[k]["max_combined_idx"] = c_, o_
        if flat:
            notes.append("%d pair%s of texts under three blocks each: no structure to compare, so the score rests on words and opening only." % (flat, "" if flat == 1 else "s"))
    elif texts:
        notes.append("Fewer than two texts to compare.")
    scored = [p for p in pairs if p["combined"] is not None]
    top = max(scored, key=lambda p: p["combined"]) if scored else None
    return {"pairs": pairs, "max": ({"a": top["a"], "b": top["b"], "combined": top["combined"]} if top else None), "nearest": nearest, "notes": notes}


# ----------------------------------------------------------------------------------------------------------------------
# content_score
# ----------------------------------------------------------------------------------------------------------------------
def _optional(module, attr):
    """→ (callable|None, note|None). A package that is missing or broken gives that part None, never a crash."""
    try:
        import importlib
        fn = getattr(importlib.import_module(module), attr)
        return fn, None
    except Exception as e:
        return None, "%s.%s is not available (%s: %s)." % (module, attr, type(e).__name__, str(e)[:120])


def _meta_strings(meta):
    out = []

    def walk(v):
        if isinstance(v, str):
            out.append(v)
        elif isinstance(v, dict):
            for x in v.values():
                walk(x)
        elif isinstance(v, (list, tuple)):
            for x in v:
                walk(x)
    walk(meta or {})
    return out


def _phrase_in(phrase, haystack_low):
    p = re.sub(r"\s+", " ", str(phrase or "").strip().lower())
    if not p:
        return False
    return re.search(r"(?<![a-z0-9])%s(?![a-z0-9])" % re.escape(p).replace(r"\ ", r"\s+"), haystack_low) is not None


def _competitor_pages(cache_dir, keys, notes, quiet=()):
    pages = []
    if not cache_dir or not keys:
        return pages
    for key in keys:
        path = os.path.join(str(cache_dir), "%s.json" % key)
        if not os.path.isfile(path):
            if key not in quiet:
                notes.append("Competitor cache '%s' is missing; it was left out of the originality check." % key)
            continue
        try:
            with open(path, "r", encoding="utf-8") as f:
                d = json.load(f)
        except Exception as e:
            notes.append("Competitor cache '%s' could not be read (%s)." % (key, type(e).__name__))
            continue
        for p in (d.get("pages") or []) if isinstance(d, dict) else []:
            if isinstance(p, dict) and len(words(p.get("text") or "")) >= 40:
                pages.append({"url": p.get("url"), "text": str(p.get("text"))[:8000], "own": key in quiet})
    return pages[:500]


def _competitor_overlap(plains, pages):
    """Per output: the competitor page it is closest to (TF-IDF word 1–2-gram cosine). → [ {max_similarity, url}|None ]"""
    if not pages or not any(p.strip() for p in plains):
        return [None] * len(plains)
    from sklearn.feature_extraction.text import TfidfVectorizer
    from sklearn.metrics.pairwise import linear_kernel
    try:
        vec = TfidfVectorizer(ngram_range=(1, 2), sublinear_tf=True, stop_words="english", max_features=200000)
        m = vec.fit_transform([p["text"] for p in pages] + [t or "_" for t in plains])
    except ValueError:
        return [None] * len(plains)
    sims = linear_kernel(m[len(pages):], m[:len(pages)])
    out = []
    for i, t in enumerate(plains):
        if not t.strip():
            out.append(None)
            continue
        j = int(sims[i].argmax())
        out.append({"max_similarity": round(float(min(1.0, sims[i][j])), 3), "url": pages[j]["url"], "own_site": bool(pages[j].get("own")),
                    "shared_phrases": _shared_phrases(t, pages[j]["text"], 6) if sims[i][j] >= 0.25 else []})
    return out


def _originality(x):
    if x is None:
        return None
    return int(round(100.0 * max(0.0, min(1.0, (0.7 - x) / 0.5))))


def content_score(inp):
    inp = inp or {}
    outputs = [o for o in (inp.get("outputs") or []) if isinstance(o, dict)]
    try:
        threshold = float(inp.get("threshold") if inp.get("threshold") is not None else 95)
        sim_limit = float(inp.get("similarity_limit") if inp.get("similarity_limit") is not None else 0.42)
    except (TypeError, ValueError):
        raise ValueError("content_score: threshold and similarity_limit must be numbers")
    weights = dict(DEFAULT_WEIGHTS)
    for k, v in (inp.get("weights") or {}).items():
        if k in weights:
            try:
                weights[k] = max(0.0, float(v))
            except (TypeError, ValueError):
                raise ValueError("content_score: weight '%s' must be a number" % k)
    notes = []
    scan, n1 = _optional("cgm.aigate", "scan")
    kw_check, n2 = _optional("cgm.kw", "check")
    seo_check, n3 = _optional("cgm.seoplan", "check")
    for n in (n1, n2, n3):
        if n:
            notes.append(n + " That part of the score is empty.")
    allow = [str(a) for a in (inp.get("allow") or []) if str(a).strip()]
    banned = [str(b) for b in (inp.get("banned_terms") or []) if str(b).strip()]
    must = [str(m) for m in (inp.get("must_include") or []) if str(m).strip()]
    cta = str(inp.get("call_to_action") or "").strip()
    voice = inp.get("voice") if isinstance(inp.get("voice"), dict) else None

    plains = [md_to_text(o.get("text") or "") for o in outputs]
    own_keys = [str(k) for k in (inp.get("own_keys") or []) if k]
    comp_pages = _competitor_pages(inp.get("cache_dir"), list(inp.get("competitor_keys") or []) + own_keys, notes, quiet=tuple(own_keys))
    sim = similarity({"texts": [{"idx": o.get("idx", n + 1), "text": o.get("text") or ""} for n, o in enumerate(outputs)], "background": [p["text"] for p in comp_pages]})
    overlaps = _competitor_overlap(plains, comp_pages)
    if not comp_pages:
        notes.append("No page of the brand or of a competitor was available to compare with, so originality rests on the outputs compared with one another.")

    results = []
    for n, o in enumerate(outputs):
        idx = o.get("idx", n + 1)
        text = o.get("text") or ""
        if not isinstance(text, str):
            raise ValueError("content_score: output %s has a text that is not a string" % idx)
        meta = o.get("meta") if isinstance(o.get("meta"), dict) else {}
        kind, item = o.get("kind"), (o.get("item") if isinstance(o.get("item"), dict) else None)
        title = str(o.get("title") or "")
        blocks = _blocks(text)
        full = " ".join(b["text"] for b in blocks)
        n_words = len(words(full))
        parts = dict((p, None) for p in PARTS)
        fail, detail = [], {}

        # human — the AI check gate
        gate = None
        if scan is not None and n_words:
            kws = ([item.get("primary")] if item and item.get("primary") else []) + list((item or {}).get("secondary") or []) + list((item or {}).get("long_tail") or [])
            try:
                gate = scan({"text": text, "kind": kind, "platform": o.get("platform"), "allow": allow + [k for k in kws if k], "banned_terms": banned,
                             "voice": voice, "threshold": threshold})
            except Exception as e:
                notes.append("Output %s: the AI check gate failed (%s: %s)." % (idx, type(e).__name__, str(e)[:120]))
        if isinstance(gate, dict) and gate.get("score") is not None:
            parts["human"] = max(0, min(100, int(round(float(gate["score"])))))
            detail["gate"] = {"score": gate.get("score"), "blocking": gate.get("blocking") or [], "hits": (gate.get("hits") or [])[:8],
                              "notes": gate.get("notes") or [], "verdict": gate.get("verdict")}
        else:
            detail["gate"] = None

        # seo
        seo = None
        if seo_check is not None:
            try:
                seo = seo_check({"text": text, "title": title, "meta": meta, "requirements": inp.get("requirements"), "item": item, "kind": kind, "brand_domain": inp.get("brand_domain")})
                parts["seo"] = seo.get("score")
            except Exception as e:
                notes.append("Output %s: the SEO check failed (%s: %s)." % (idx, type(e).__name__, str(e)[:120]))
        detail["seo"] = seo

        # keywords
        kwr = None
        if kw_check is not None:
            try:
                kwr = kw_check({"text": text, "meta": meta, "item": item or {}, "density": inp.get("density") or {}, "kind": kind})
                parts["keywords"] = kwr.get("score")
            except Exception as e:
                notes.append("Output %s: the keyword check failed (%s: %s)." % (idx, type(e).__name__, str(e)[:120]))
        detail["keywords"] = kwr

        # brief
        hay = re.sub(r"\s+", " ", " ".join([title, full] + _meta_strings(meta)).lower().replace("’", "'"))
        target = o.get("word_target")
        try:
            target = int(target) if target else None
        except (TypeError, ValueError):
            target = None
        gap_pct = safe_div(100.0 * (n_words - target), target) if target else None
        pen = 0.0
        if gap_pct is not None and abs(gap_pct) > 10:
            pen += min(40.0, 2.0 * (abs(gap_pct) - 10))
        must_rows = [{"text": m, "found": _phrase_in(m, hay)} for m in must]
        pen += 12 * sum(1 for m in must_rows if not m["found"])
        banned_found = [b for b in banned if _phrase_in(b, hay)]
        pen += 20 * len(banned_found)
        cta_found = None
        if cta:
            cta_words = [w for w in words(cta) if w not in _STOP]
            tail = " ".join(words(full)[-max(60, n_words // 3):]) + " " + " ".join(str(x).lower() for x in _meta_strings({"c": meta.get("cta")}))
            cta_found = _phrase_in(cta, hay) or (bool(cta_words) and all(re.search(r"\b%s" % re.escape(w), tail) for w in cta_words))
            if not cta_found:
                pen += 10
        parts["brief"] = int(round(max(0.0, 100.0 - pen))) if n_words else 0
        detail["brief"] = {"word_target": target, "words": n_words, "word_gap_pct": (round(gap_pct, 1) if gap_pct is not None else None),
                           "must_include": must_rows, "banned_found": banned_found, "cta_found": cta_found}

        # voice
        vd = None
        if voice:
            paras = [b["text"] for b in blocks if b["type"] == "paragraph"]
            vv = voice_vector(plains[n], paras)
            vd = voice_distance(vv, voice)
            if vd is not None:
                parts["voice"] = voice_score(vd, voice)
                own = voice.get("_own") if isinstance(voice.get("_own"), dict) else None
                detail["voice"] = {"distance": vd, "gaps": voice_gaps(vv, voice), "reference": voice.get("_basis") or "the brand's pages",
                                   "own_median": (own or {}).get("median"), "own_p75": (own or {}).get("p75"), "own_n": (own or {}).get("n")}
        detail["voice_distance"] = vd

        # originality
        near = sim["nearest"].get(str(idx))
        ov = overlaps[n]
        xs = [v for v in ((near or {}).get("overlap"), (ov or {}).get("max_similarity")) if v is not None]
        parts["originality"] = _originality(max(xs)) if xs else None
        detail["nearest"] = near
        detail["competitor_overlap"] = ov

        # grammar
        rem = o.get("grammar_remaining")
        try:
            rem = None if rem is None or isinstance(rem, bool) else int(rem)
        except (TypeError, ValueError):
            rem = None
        if rem is not None and n_words:
            parts["grammar"] = int(round(max(0.0, 100.0 - 4.0 * rem * 500.0 / n_words)))
        detail["grammar_remaining"] = rem

        have = [(weights[p], parts[p]) for p in PARTS if parts[p] is not None and weights[p] > 0]
        wsum = sum(w for w, _v in have)
        overall = int(round(sum(w * v for w, v in have) / wsum)) if wsum else None

        blocking = (detail["gate"] or {}).get("blocking") or []
        if not n_words:
            fail.append("The output is empty.")
        if parts["human"] is None:
            fail.append("The AI check gate could not be run, so the text is not cleared as human-grade.")
        elif parts["human"] < threshold:
            fail.append("Human score %d is under the threshold of %g." % (parts["human"], threshold))
        if blocking:
            terms = ", ".join("\"%s\"" % (b.get("term") if isinstance(b, dict) else b) for b in blocking[:5])
            fail.append("%d blocking hit%s in the AI check gate: %s." % (len(blocking), "" if len(blocking) == 1 else "s", terms))
        if near and near.get("max_combined", near["combined"]) > sim_limit:
            fail.append("Too close to output %s: similarity %.2f, the limit is %.2f." % (near.get("max_combined_idx", near["idx"]), near.get("max_combined", near["combined"]), sim_limit))
        if overall is None:
            fail.append("No part of the score could be measured.")
        elif overall < 80:
            low = sorted([(parts[p], p) for p in PARTS if parts[p] is not None])[:2]
            fail.append("Overall %d is under 80 (lowest parts: %s)." % (overall, ", ".join("%s %d" % (p, v) for v, p in low)))
        results.append({"idx": idx, "overall": overall, "pass": not fail, "fail_reasons": fail, "words": n_words, "parts": parts, "detail": detail})

    scored = [r for r in results if r["overall"] is not None]
    humans = [r["parts"]["human"] for r in results if r["parts"]["human"] is not None]
    avg = safe_div(sum(r["overall"] for r in scored), len(scored))
    havg = safe_div(sum(humans), len(humans))
    lowest = min(scored, key=lambda r: r["overall"]) if scored else None
    summary = {"outputs": len(results), "average": (round(avg, 1) if avg is not None else None), "passed": sum(1 for r in results if r["pass"]),
               "failed": sum(1 for r in results if not r["pass"]), "human_average": (round(havg, 1) if havg is not None else None),
               "lowest": ({"idx": lowest["idx"], "overall": lowest["overall"]} if lowest else None)}
    if not outputs:
        notes.append("No outputs were given.")
    log("content_score: %d outputs, average %s, %d passed, %d failed" % (summary["outputs"], summary["average"], summary["passed"], summary["failed"]))
    return {"outputs": results, "similarity": sim, "summary": summary, "notes": notes}


def voice_check(inp):
    """One text against the brand's voice reference → distance, score on the brand's own scale, and what to change."""
    inp = inp or {}
    voice = inp.get("voice") if isinstance(inp.get("voice"), dict) else None
    text = inp.get("text") or ""
    if not voice or not isinstance(text, str):
        return {"score": None, "distance": None, "gaps": []}
    paras = [b["text"] for b in _blocks(text) if b["type"] == "paragraph"]
    vv = voice_vector(md_to_text(text), paras)
    vd = voice_distance(vv, voice)
    return {"score": voice_score(vd, voice), "distance": vd, "gaps": voice_gaps(vv, voice), "measured": vv}


def voice_examples(inp):
    """For each subject, a few passages from the brand's own articles that are closest to it — given to a writing model
    as a pattern of how the brand sounds. → {"examples": {idx: [{"text", "url"}]}}"""
    inp = inp or {}
    notes = []
    keys = [str(k) for k in (inp.get("keys") or ["brand-editorial"]) if k]
    pages = _competitor_pages(inp.get("cache_dir"), keys, notes, quiet=tuple(keys))
    queries = [q for q in (inp.get("queries") or []) if isinstance(q, dict)]
    n = max(1, min(5, int(inp.get("n") or 3)))
    passages = []
    for pg in pages:
        sents = [x.strip() for x in sentences(pg["text"]) if x.strip()]
        sents = sents[2:] if len(sents) > 8 else sents            # the page furniture (blog name, date, byline) comes first
        i = 0
        while i < len(sents):
            chunk, count = [], 0
            while i < len(sents) and count < 70:
                chunk.append(sents[i])
                count += len(words(sents[i]))
                i += 1
            if 55 <= count <= 130:
                passages.append({"text": " ".join(chunk), "url": pg.get("url")})
    out = {}
    if not passages or not queries:
        return {"examples": out, "passages": len(passages), "notes": notes}
    from sklearn.feature_extraction.text import TfidfVectorizer
    from sklearn.metrics.pairwise import cosine_similarity
    vec = TfidfVectorizer(stop_words="english", ngram_range=(1, 2), sublinear_tf=True)
    m = vec.fit_transform([x["text"] for x in passages])
    given = set()
    for q in queries:
        sims = cosine_similarity(vec.transform([str(q.get("text") or "")]), m)[0]
        picked, urls = [], set()
        for j in sorted(range(len(passages)), key=lambda j: -sims[j]):
            if j in given or passages[j]["url"] in urls:          # a different article each time, and no passage twice
                continue
            picked.append(passages[j])
            urls.add(passages[j]["url"])
            given.add(j)
            if len(picked) >= n:
                break
        out[str(q.get("idx"))] = picked
    return {"examples": out, "passages": len(passages), "notes": notes}


COMMANDS = {"similarity": similarity, "content_score": content_score, "voice_check": voice_check, "voice_examples": voice_examples}
