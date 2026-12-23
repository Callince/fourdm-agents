"""Measured writing style of a site (or of raw texts), and the brand compared with its category.

    style_profile  {cache_dir?, key?, label?, texts?:[{text, source?}], kinds?}       → Profile
    style_compare  {cache_dir, brand_key="brand", competitor_keys[], top_terms=30}   → brand vs category

Units: the voice-vector measures keep the units of `cgm.textstats.voice_vector` (person and contractions per 100 words,
question/exclamation rate in % of sentences, em-dashes and emoji per 1,000 words). Every `share` and `passive_rate`
is a fraction 0..1. Nothing is estimated: a measure the text is too short for is None and named in `gaps`.
"""
import math
import re

from cgm.textstats import EMOJI, VOICE_KEYS, md_parts, sentences, voice_vector, words, voice_distance
from cgm.util import log, safe_div

ENOUGH_WORDS = 400
AI_SAMPLE_WORDS = 1500

# numeric Profile measures compared across sites: (key, label, smallest difference worth reporting, unit, decimals)
METRICS = [
    ("sentence_len_mean", "Average sentence length", 2.0, "words", 1),
    ("sentence_len_cv", "Sentence-length variation", 0.08, "", 2),
    ("paragraph_len_mean", "Average paragraph length", 10.0, "words", 0),
    ("word_len_mean", "Average word length", 0.15, "letters", 2),
    ("flesch", "Reading ease (Flesch)", 5.0, "", 1),
    ("grade", "Reading grade (Flesch-Kincaid)", 1.0, "", 1),
    ("first_plural", "We / our", 0.4, "per 100 words", 2),
    ("second", "You / your", 0.5, "per 100 words", 2),
    ("first_singular", "I / my", 0.3, "per 100 words", 2),
    ("question_rate", "Questions", 2.0, "% of sentences", 1),
    ("exclamation_rate", "Exclamations", 1.5, "% of sentences", 1),
    ("contraction_rate", "Contractions", 0.4, "per 100 words", 2),
    ("passive_rate", "Passive sentences", 0.04, "% of sentences", 3),
    ("emdash_per_1k", "Em-dashes", 1.0, "per 1,000 words", 2),
    ("emoji_per_1k", "Emoji", 0.5, "per 1,000 words", 2),
    ("ttr", "Vocabulary variety (type/token)", 0.03, "", 3),
    ("formality", "Formality", 5.0, "of 100", 0),
    ("heading_avg_words", "Heading length", 1.0, "words", 1),
]

_BE = r"(?:is|are|was|were|be|been|being|am|'s|'re|gets?|got)"
_IRREGULAR = ("made|grown|known|given|taken|seen|done|built|sold|found|kept|held|shown|chosen|written|brought|bought|sent|"
              "left|drawn|driven|eaten|drunk|put|set|cut|laid|paid|said|told|thought|taught|won|worn|spread|run|read|led|"
              "hand-picked|handpicked|sun-dried|hand-rolled|picked|plucked|brewn")
_PASSIVE = re.compile(r"\b%s\s+(?:(?:not|never|always|often|still|also|just|only|now|then|usually|being|\w+ly)\s+){0,2}(?:\w+ed|%s)\b" % (_BE, _IRREGULAR), re.I)
_NOT_PARTICIPLE = re.compile(r"\b(?:need|indeed|speed|seed|feed|bed|red|hundred|sacred|naked|wicked|beloved|excited|interested|pleased|delighted|tired|"
                             r"committed|dedicated|inspired|supposed|used|based|located|thrilled|proud)$", re.I)

_CTA = re.compile(
    r"\b(?:(?:shop|buy|order|book|call|subscribe|register|enquire|apply|download|explore|discover|browse|try|taste|join|start|contact|visit|"
    r"find|view|see|read|learn|get|grab|claim|add)\s+(?:now|today|online|here|more|us|our\s+\w+|the\s+\w+|your\s+\w+|a\s+\w+|all(?:\s+\w+)?|to\s+(?:cart|bag|basket))|"
    r"sign\s+up(?:\s+(?:now|today|for\s+\w+))?|get\s+started|add\s+to\s+(?:cart|bag|basket)|free\s+(?:shipping|delivery|trial|sample)s?)\b", re.I)

# en-GB / en-US markers
_OUR = "colo|flavo|favo|hono|labo|neighbo|behavio|humo|harbo|rumo|savo|vigo|odo|armo|endeavo|tumo|vapo"
_GB = [re.compile(r"\b(?:%s)ur(?:s|ed|ing|ful|ite|ites|able|less|y|some|hood|al)?\b" % _OUR, re.I),
       re.compile(r"\b(?:cent|lit|fib|theat|calib|lust|somb|meag)re(?:s|d)?\b", re.I),
       re.compile(r"\b(?:grey|catalogue|jewellery|aluminium|cosy|mould|ageing|fulfil|enrol|skilful|speciality|doughnut|yoghurt|plough|"
                  r"travelled|travelling|traveller|labelled|labelling|modelling|cancelled|cancelling|defence|offence|whilst|amongst|"
                  r"organisation|organisations|programme|programmes|flavoursome)\b", re.I)]
_US = [re.compile(r"\b(?:%s)r(?:s|ed|ing|ful|ite|ites|able|less|y|some|hood|al)?\b" % _OUR, re.I),
       re.compile(r"\b(?:lit|fib|theat|calib|lust|somb|meag)er(?:s|ed)?\b|\bcenter(?:s|ed)?\b", re.I),
       re.compile(r"\b(?:gray|catalog|jewelry|aluminum|cozy|mold|aging|fulfill|enroll|skillful|specialty|donut|yogurt|plow|"
                  r"traveled|traveling|traveler|labeled|labeling|modeling|canceled|canceling|defense|offense|"
                  r"organization|organizations|flavorful)\b", re.I)]
_IZE_STEMS = ("organi|reali|recogni|speciali|optimi|customi|personali|prioriti|minimi|maximi|emphasi|summari|apologi|categori|familiari|"
              "moderni|standardi|utili|visuali|harmoni|energi|revitali|moisturi|authori|characteri|memori|normali|populari|stabili|symboli|"
              "critici|finali|capitali|civili|neutrali|oxidi|fertili|pasteuri|crystalli|aromati|caramel|mechani|sterili|commerciali|"
              "locali|globali|digiti|monetis|generali|hydroly|analy|cataly")
_ISE = re.compile(r"\b(?:%s)(?:se|ses|sed|sing|sation|sations|ser|sers)\b" % _IZE_STEMS.replace("monetis", "moneti"), re.I)
_IZE = re.compile(r"\b(?:%s)(?:ze|zes|zed|zing|zation|zations|zer|zers)\b" % _IZE_STEMS.replace("monetis", "moneti"), re.I)

_DATE = re.compile(r"\b(?:\d{1,2}(?:st|nd|rd|th)?\s+)?(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|"
                   r"oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(?:\d{1,2}(?:st|nd|rd|th)?,?\s+)?(20[0-3]\d)\b|\b(20[0-3]\d)[-/](?:0?[1-9]|1[0-2])[-/]\d{1,2}\b", re.I)
_URL_DATE = re.compile(r"/(20[0-3]\d)/(?:0?[1-9]|1[0-2])(?:/|$)")


def _r(v, nd):
    if v is None:
        return None
    v = round(float(v), nd)
    return int(v) if nd == 0 else v


def _end_stop(text):
    """A page's copy as one block that cannot run into the next page's first sentence."""
    t = re.sub(r"\s+", " ", text or "").strip()
    return t if not t or t[-1] in ".!?…\"'”’)" else t + "."


# ───────────────────────── documents ─────────────────────────

def _docs_from_cache(doc, kinds=None):
    """Cached pages → documents. Cached body text is one block per page (the crawler does not keep paragraph breaks)."""
    out = []
    for p in doc.get("pages") or []:
        kind = p.get("kind") or "other"
        if kinds and kind not in kinds:
            continue
        text = p.get("text") or ""
        paras = [x for x in re.split(r"\n\s*\n", text) if x.strip()]
        heads = [h for k in ("h1", "h2", "h3") for h in (p.get(k) or []) if isinstance(h, str) and h.strip()]
        links = [(l.get("text") or "").strip() for l in (p.get("internal_links") or []) if isinstance(l, dict)]
        out.append({"url": p.get("url") or "", "title": p.get("title") or "", "kind": kind, "text": text,
                    "paragraphs": paras if len(paras) > 1 else None, "headings": heads, "link_texts": links,
                    "page_words": p.get("word_count") if isinstance(p.get("word_count"), (int, float)) else None, "cached_words": len(text.split())})
    return out


def _docs_from_texts(texts):
    out = []
    for i, t in enumerate(texts or []):
        if isinstance(t, str):
            t = {"text": t}
        if not isinstance(t, dict):
            continue
        parts = md_parts(t.get("text") or "")
        paras = parts["paragraphs"]
        body = "\n\n".join(paras + parts["bullets"])
        out.append({"url": t.get("url") or "", "title": t.get("title") or t.get("source") or "Text %d" % (i + 1), "kind": t.get("kind") or "text",
                    "text": body, "paragraphs": paras, "headings": [h["text"] for h in parts["headings"]], "link_texts": [l["text"] for l in parts["links"]],
                    "page_words": None, "cached_words": 0})
    return out


def _is_prose(sentence):
    """False for runs of crawled text that are not sentences: product grids, filter bars, price lists, menus.
    Running English is 35-55 % function words; a grid of names and prices has almost none."""
    from cgm.site.common import stop_words
    toks = re.findall(r"[A-Za-z0-9₹$€£%.,:'’-]+", sentence)
    n = len(toks)
    if n < 6:
        return True
    if n > 80:
        return False
    sw = stop_words()
    func = sum(1 for t in toks if t.lower().strip(".,:'’-") in sw)
    digits = sum(1 for t in toks if re.search(r"\d", t))
    return func / float(n) >= 0.2 and digits / float(n) <= 0.3


def _keep_prose(docs):
    """Crawled pages only: drop the non-sentence runs before anything is measured. → words left out"""
    dropped = 0
    for d in docs:
        ss = sentences(d["text"])
        keep = [x for x in ss if _is_prose(x)]
        if len(keep) != len(ss):
            dropped += sum(len(x.split()) for x in ss if not _is_prose(x))
            d["text"] = " ".join(keep)
    return dropped


def _strip_boilerplate(docs):
    """Sentences repeated on many pages (delivery banners, sign-up blurbs) are measured once, not once per page. → count removed"""
    if len(docs) < 3:
        for d in docs:
            d["sents"] = sentences(d["text"])
        return 0
    per, seen_in = [], {}
    for d in docs:
        ss = sentences(d["text"])
        per.append(ss)
        for k in set(re.sub(r"\W+", " ", s.lower()).strip() for s in ss):
            seen_in[k] = seen_in.get(k, 0) + 1
    floor = max(3, int(math.ceil(0.3 * len(docs))))
    used, removed = set(), 0
    for d, ss in zip(docs, per):
        keep = []
        for s in ss:
            k = re.sub(r"\W+", " ", s.lower()).strip()
            if seen_in.get(k, 0) >= floor and len(k.split()) >= 4:
                if k in used:
                    removed += 1
                    continue
                used.add(k)
            keep.append(s)
        if len(keep) != len(ss):
            d["text"] = " ".join(keep)
        d["sents"] = keep
    return removed


# ───────────────────────── measures ─────────────────────────

def _passive_share(sents):
    if not sents:
        return None
    n = 0
    for s in sents:
        for m in _PASSIVE.finditer(s):
            if not _NOT_PARTICIPLE.search(m.group(0)):
                n += 1
                break
    return n / float(len(sents))


def _heading_style(heads):
    heads = [h.strip() for h in heads if h and h.strip()]
    n = len(heads)
    if not n:
        return {"count": 0, "avg_words": None, "question_share": None, "title_case_share": None, "numbered_share": None, "colon_share": None}
    small = set("a an and as at but by for from in into of on or the to vs via with".split())

    def title_case(h):
        ws = [w for w in re.findall(r"[A-Za-z][A-Za-z'’-]*", h)]
        big = [w for w in ws if w.lower() not in small]
        return len(ws) >= 2 and len(big) >= 2 and all(w[0].isupper() for w in big)
    f = float(n)
    return {"count": n, "avg_words": round(sum(len(h.split()) for h in heads) / f, 1),
            "question_share": round(sum(1 for h in heads if h.rstrip().endswith("?")) / f, 3),
            "title_case_share": round(sum(1 for h in heads if title_case(h)) / f, 3),
            "numbered_share": round(sum(1 for h in heads if re.match(r"^\s*(?:#?\d+[.):]?\s|step\s+\d)", h, re.I) or re.match(r"^\d+\s+\w+", h)) / f, 3),
            "colon_share": round(sum(1 for h in heads if re.search(r"\w\s?[:–—]\s+\S", h)) / f, 3)}


def _cta_phrases(docs, limit=10):
    counts = {}
    for d in docs:
        for m in _CTA.finditer(d["text"]):
            k = re.sub(r"\s+", " ", m.group(0).lower())
            counts[k] = counts.get(k, 0) + 1
        for t in d.get("link_texts") or []:
            if t and len(t.split()) <= 5 and _CTA.search(t):
                k = re.sub(r"\s+", " ", t.lower()).strip(" →>»!.")
                counts[k] = counts.get(k, 0) + 1
    top = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))[:limit]
    return [{"text": k, "count": c} for k, c in top]


def _spelling(text):
    gb = sum(len(rx.findall(text)) for rx in _GB) + len(_ISE.findall(text))
    us = sum(len(rx.findall(text)) for rx in _US) + len(_IZE.findall(text))
    total = gb + us
    if total < 2:
        verdict = "unknown"
    elif gb / float(total) >= 0.8:
        verdict = "en-GB"
    elif us / float(total) >= 0.8:
        verdict = "en-US"
    else:
        verdict = "mixed"
    return verdict, {"gb": gb, "us": us}


def _formality(v, passive, ws):
    """0-100. Contractions, second person, questions and exclamations lower it; long words and passives raise it."""
    if not ws or v.get("word_len_mean") is None:
        return None
    long_share = sum(1 for w in ws if len(w) >= 7) / float(len(ws))
    score = 60.0
    score -= 3.0 * (v.get("contraction_rate") or 0.0)
    score -= 2.0 * (v.get("second") or 0.0)
    score -= 0.3 * (v.get("question_rate") or 0.0)
    score -= 0.6 * (v.get("exclamation_rate") or 0.0)
    score += 10.0 * (v["word_len_mean"] - 4.7)
    score += 60.0 * (long_share - 0.22)
    score += 30.0 * (passive or 0.0)
    return int(round(max(0.0, min(100.0, score))))


def _openers(sents, limit=8):
    counts, n = {}, 0
    for s in sents:
        ws = words(s)
        if len(ws) < 3:
            continue
        n += 1
        k = " ".join(ws[:2])
        counts[k] = counts.get(k, 0) + 1
    if not n:
        return []
    top = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))[:limit]
    return [{"opener": k, "share": round(c / float(n), 3)} for k, c in top if c >= 2 or n < 12]


def _bigrams(docs, limit=15):
    from cgm.site.common import stop_words
    sw = stop_words()
    counts = {}
    for d in docs:
        for s in d["sents"]:
            ws = words(s)
            for a, b in zip(ws, ws[1:]):
                if len(a) > 2 and len(b) > 2 and a not in sw and b not in sw:
                    counts[a + " " + b] = counts.get(a + " " + b, 0) + 1
    top = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))
    return [k for k, c in top if c >= 2][:limit]


def _tfidf(docs):
    """One TF-IDF matrix over the documents that carry text. → (matrix, terms, row→doc index) or (None, [], [])"""
    rows = [i for i, d in enumerate(docs) if len(d["text"].split()) >= 5]
    if not rows:
        return None, [], []
    from sklearn.feature_extraction.text import TfidfVectorizer
    from cgm.site.common import stop_words
    # contractions ("you'll", "don't") are style, not topic: they are dropped before terms are counted
    vec = TfidfVectorizer(stop_words=sorted(stop_words()), ngram_range=(1, 2), sublinear_tf=True, max_features=6000,
                          preprocessor=lambda t: re.sub(r"[A-Za-z]+['’][A-Za-z]+", " ", t.lower()),
                          token_pattern=r"(?u)\b[A-Za-zÀ-ɏ][A-Za-zÀ-ɏ-]{2,}\b", min_df=2 if len(rows) >= 8 else 1)
    import warnings
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            m = vec.fit_transform([docs[i]["text"] for i in rows])
    except ValueError:  # nothing but stop words, or no term on two pages
        return None, [], []
    return m, list(vec.get_feature_names_out()), rows


def _top_terms(m, terms, n):
    if m is None:
        return []
    import numpy as np
    score = np.asarray(m.mean(axis=0)).ravel()
    order = np.argsort(-score)
    out = []
    for j in order:
        if score[j] <= 0 or len(out) >= n:
            break
        out.append(terms[j])
    return out


def _clusters(m, terms, rows, docs):
    """TF-IDF + KMeans, k by silhouette from 2..6. Skipped under 6 pages with text."""
    if m is None or m.shape[0] < 6:
        return []
    import numpy as np
    from sklearn.cluster import KMeans
    from sklearn.metrics import silhouette_score
    best = None
    for k in range(2, min(6, m.shape[0] - 1) + 1):
        try:
            km = KMeans(n_clusters=k, n_init=5, random_state=7).fit(m)
            if len(set(km.labels_)) < 2:
                continue
            s = silhouette_score(m, km.labels_, metric="cosine")
        except Exception:
            continue
        if best is None or s > best[0] + 1e-9:
            best = (s, km)
    if best is None:
        return []
    km = best[1]
    out = []
    total = float(m.shape[0])
    for c in range(km.n_clusters):
        idx = [i for i, l in enumerate(km.labels_) if l == c]
        if not idx:
            continue
        centre = np.asarray(m[idx].mean(axis=0)).ravel()
        top = [terms[j] for j in np.argsort(-centre)[:8] if centre[j] > 0]
        names = []
        for t in top:  # label: the two strongest terms that do not repeat each other's words
            if not any(set(t.split()) & set(x.split()) for x in names):
                names.append(t)
            if len(names) == 2:
                break
        out.append({"label": " / ".join(names) if names else "cluster %d" % (c + 1), "terms": top[:6], "pages": len(idx), "share": round(len(idx) / total, 3),
                    "urls": [docs[rows[i]]["url"] for i in idx if docs[rows[i]]["url"]][:5]})
    out.sort(key=lambda c: -c["pages"])
    return out


def _samples(m, rows, docs, limit=4):
    """Pages closest to the corpus centre (≥ 60 words), one per kind first."""
    cand = [(r, i) for r, i in enumerate(rows) if len(docs[i]["text"].split()) >= 60] if m is not None else []
    if not cand:
        cand_docs = sorted([d for d in docs if d["text"].strip()], key=lambda d: -len(d["text"]))
    else:
        import numpy as np
        centre = np.asarray(m.mean(axis=0)).ravel()
        norm = float(np.linalg.norm(centre)) or 1.0
        sim = m.dot(centre) / norm
        ranked = sorted(cand, key=lambda ri: -float(sim[ri[0]]))
        cand_docs = [docs[i] for _r_, i in ranked]
    picked, kinds = [], set()
    for d in cand_docs:  # one per kind first
        if d["kind"] not in kinds:
            picked.append(d)
            kinds.add(d["kind"])
    for d in cand_docs:
        if d not in picked:
            picked.append(d)
    out = []
    for d in picked[:limit]:
        t = re.sub(r"\s+", " ", d["text"]).strip()
        ex = t[:350]
        if len(t) > 350:
            ex = ex.rsplit(" ", 1)[0] + "…"
        out.append({"url": d["url"], "title": d["title"], "excerpt": ex})
    return out


def _ai_likeness(docs, gaps):
    """`cgm.aigate.scan` over the longest pages. score = 100 − the gate's human score (higher reads more machine-written)."""
    try:
        from cgm.aigate import scan
    except Exception:
        gaps.append("AI-likeness was not measured: the AI check gate (cgm.aigate) is not available.")
        return None
    chosen, n = [], 0
    for d in sorted(docs, key=lambda d: -len(d["text"])):
        w = len(d["text"].split())
        if w < 40:
            continue
        take = d["text"]
        if n + w > AI_SAMPLE_WORDS:
            take = " ".join(take.split()[:max(0, AI_SAMPLE_WORDS - n)])
        if take.strip():
            chosen.append(take)
            n += len(take.split())
        if n >= AI_SAMPLE_WORDS:
            break
    if n < 80:
        gaps.append("AI-likeness was not measured: under 80 words of running copy to sample.")
        return None
    try:
        res = scan({"text": "\n\n".join(chosen), "kind": "blog"})
        gate = res.get("score")
        if gate is None:
            raise ValueError("no score")
        tells = [{"term": h.get("term"), "count": h.get("count")} for h in (res.get("hits") or []) if h.get("term")][:8]
        return {"score": int(round(100 - float(gate))), "gate_score": gate, "sampled_words": n, "top_tells": tells}
    except Exception as e:
        gaps.append("AI-likeness was not measured: the AI check gate failed (%s)." % type(e).__name__)
        return None


def _grade(text, gaps=None):
    """Flesch-Kincaid grade from textstat. textstat counts syllables with the CMU pronouncing dictionary and would try to
    download it when it is not installed; a measurement never goes to the network, so in that case the same published
    formula is applied with this engine's own syllable counter, and the profile says so."""
    try:
        import nltk
        nltk.data.find("corpora/cmudict")
        import textstat
        return round(float(textstat.flesch_kincaid_grade(text)), 1)
    except Exception:
        pass
    from cgm.textstats import syllables
    ws, ss = words(text), sentences(text)
    if len(ws) < 30 or not ss:
        return None
    if gaps is not None:
        gaps.append("Reading grade: textstat's pronouncing dictionary is not installed, so the Flesch-Kincaid formula was applied with the engine's own syllable counter.")
    return round(0.39 * len(ws) / float(len(ss)) + 11.8 * sum(syllables(w) for w in ws) / float(len(ws)) - 15.59, 1)


# ───────────────────────── profile ─────────────────────────

def build_profile(label, docs, top_terms=30, gaps=None, with_ai=True, crawled=False):
    """Profile of a list of documents (see `_docs_from_cache` / `_docs_from_texts`)."""
    gaps = [] if gaps is None else gaps
    listing_words = _keep_prose(docs) if crawled else 0
    removed = _strip_boilerplate(docs)
    text_docs = [d for d in docs if d["text"].strip()]
    empty = len(docs) - len(text_docs)
    if empty and docs:
        gaps.append("%d of %d pages carry no %s and are not measured." % (empty, len(docs), "running copy (listings, grids or empty pages)" if listing_words else "body text"))
    full = "\n\n".join(_end_stop(d["text"]) for d in text_docs)
    ws = words(full)
    n = len(ws)
    enough = n >= ENOUGH_WORDS
    sents = [s for d in text_docs for s in d["sents"]]

    paragraphs = []
    para_known = bool(text_docs) and all(d["paragraphs"] is not None for d in text_docs)
    if para_known:
        paragraphs = [p for d in text_docs for p in d["paragraphs"]]
    voice = voice_vector(full, paragraphs)
    if text_docs and not para_known:
        gaps.append("Paragraph length is not measured: the cached page text does not keep paragraph breaks.")
    if not enough:
        voice = dict((k, None) for k in VOICE_KEYS)
        gaps.append("Only %d words of copy were read — under the %d needed to measure a writing style, so the numeric measures are empty." % (n, ENOUGH_WORDS))

    passive = _passive_share(sents) if enough else None
    emoji = len([e for e in EMOJI.findall(full) if e != "️"])
    heads = [h for d in docs for h in d["headings"]]
    m, terms, rows = _tfidf(docs)
    spelling, spell_counts = _spelling(full)
    kinds = {}
    for d in docs:
        kinds[d["kind"]] = kinds.get(d["kind"], 0) + 1
    truncated = sum(1 for d in docs if d.get("page_words") and d["page_words"] > d["cached_words"] * 1.15 + 20)
    if truncated:
        gaps.append("%d page(s) are longer than the copy kept in the cache; style is measured on the first part of each." % truncated)
    notes = []
    if listing_words:
        notes.append("%d words of product-grid, price-list and menu text are not sentences and were left out of the style measures." % listing_words)
    if removed:
        notes.append("%d repeated boilerplate sentence(s) (the same line on many pages) were counted once." % removed)

    prof = {
        "label": label, "pages": len(docs), "words": n, "voice": voice,
        "sentence_len_mean": voice["sentence_len_mean"], "sentence_len_cv": voice["sentence_len_cv"],
        "paragraph_len_mean": voice["paragraph_len_mean"], "word_len_mean": voice["word_len_mean"],
        "readability": {"flesch": voice["flesch"], "grade": _grade(full, notes) if enough else None},
        "person": {"first_plural": voice["first_plural"], "second": voice["second"], "first_singular": voice["first_singular"]},
        "question_rate": voice["question_rate"], "exclamation_rate": voice["exclamation_rate"], "contraction_rate": voice["contraction_rate"],
        "passive_rate": _r(passive, 3), "emdash_per_1k": voice["emdash_per_1k"],
        "emoji_per_1k": _r(safe_div(emoji * 1000.0, n), 2) if enough else None, "ttr": voice["ttr"],
        "top_openers": _openers(sents) if enough else [], "top_bigrams": _bigrams(text_docs) if enough else [],
        "top_terms": _top_terms(m, terms, int(top_terms)),
        "heading_style": _heading_style(heads), "cta_phrases": _cta_phrases(docs),
        "spelling": spelling, "spelling_counts": spell_counts,
        "formality": _formality(voice, passive, ws) if enough else None,
        "ai_likeness": _ai_likeness(text_docs, gaps) if (with_ai and enough) else None,
        "content_types": [{"kind": k, "pages": c, "share": round(c / float(len(docs)), 3)} for k, c in sorted(kinds.items(), key=lambda kv: (-kv[1], kv[0]))],
        "clusters": _clusters(m, terms, rows, docs),
        "samples": _samples(m, rows, docs),
        "enough": enough, "gaps": gaps, "notes": notes,
    }
    if 0 < len(text_docs) < 6:
        notes.append("Topic clusters need at least 6 pages with text; %d were read." % len(text_docs))
    # How far the brand's own pages sit from its own profile: the scale a "voice match" is read on.
    own = sorted(x for x in (voice_distance(voice_vector(d["text"]), voice) for d in text_docs if len(d["text"].split()) >= 200) if x is not None) if enough else []
    if len(own) >= 6:
        prof["voice_own"] = {"n": len(own), "median": round(own[len(own) // 2], 3), "p75": round(own[min(len(own) - 1, int(len(own) * 0.75))], 3),
                             "basis": "%d of the brand's own pages of 200+ words" % len(own)}
    else:
        prof["voice_own"] = None
    return prof


def style_profile(inp):
    gaps = []
    kinds = [k for k in (inp.get("kinds") or []) if isinstance(k, str)] or None
    docs, label = [], inp.get("label")
    if inp.get("texts"):
        docs = _docs_from_texts(inp["texts"])
        label = label or "Texts"
    elif inp.get("cache_dir") and inp.get("key"):
        from cgm.site import load_cache
        doc, gap = load_cache(inp["cache_dir"], inp["key"])
        if gap:
            gaps.append(gap)
        label = label or doc.get("label") or inp["key"]
        docs = _docs_from_cache(doc, kinds)
        if kinds and doc["pages"] and not docs:
            gaps.append("%s: none of the %d cached pages is of kind %s." % (label, len(doc["pages"]), ", ".join(kinds)))
    else:
        raise ValueError("style_profile needs either `texts` or `cache_dir` + `key`.")
    log("Measuring the writing style of %s (%d page(s))" % (label, len(docs)))
    return build_profile(label, docs, top_terms=inp.get("top_terms") or 30, gaps=gaps, crawled=not inp.get("texts"))


# ───────────────────────── compare ─────────────────────────

def _flat(profile):
    """The numeric measures of a Profile under flat names."""
    out = {}
    for k, _l, _t, _u, _d in METRICS:
        if k == "flesch":
            out[k] = profile["readability"]["flesch"]
        elif k == "grade":
            out[k] = profile["readability"]["grade"]
        elif k in ("first_plural", "second", "first_singular"):
            out[k] = profile["person"][k]
        elif k == "heading_avg_words":
            out[k] = profile["heading_style"]["avg_words"]
        else:
            out[k] = profile.get(k)
    return out


def _vocab(docs):
    from cgm.site.common import grams
    out = set()
    for d in docs:
        out |= grams(d["text"])
        for h in d["headings"]:
            out |= grams(h)
    return out


def _fmt(v, nd):
    if v is None:
        return "n/a"
    return ("%d" % round(v)) if nd == 0 else "%.*f" % (nd, v)


def _dated(pages):
    n = 0
    for p in pages:
        if _URL_DATE.search(p.get("url") or "") or _DATE.search((p.get("text") or "")[:1500]):
            n += 1
    return n


def style_compare(inp):
    from cgm.site import load_cache
    from cgm.site.common import median, mean, name_tokens, distinct_names, has_name, page_words
    cache_dir = inp.get("cache_dir")
    if not cache_dir:
        raise ValueError("style_compare needs `cache_dir`.")
    brand_key = inp.get("brand_key") or "brand"
    comp_keys = [k for k in (inp.get("competitor_keys") or []) if k]
    top_n = max(5, min(100, int(inp.get("top_terms") or 30)))
    gaps = []

    bdoc, gap = load_cache(cache_dir, brand_key)
    if gap:
        gaps.append(gap)
    bdocs = _docs_from_cache(bdoc)
    brand = None
    if bdocs:
        g = []
        brand = build_profile(bdoc["label"], bdocs, top_terms=top_n, gaps=g, crawled=True)
        gaps.extend("%s: %s" % (bdoc["label"], x) for x in g)
    log("Style: %s measured (%d pages)" % (bdoc["label"], len(bdocs)))

    comps, comp_docs, comp_pages, comp_names = [], [], [], []
    for k in comp_keys:
        cdoc, gap = load_cache(cache_dir, k)
        comp_names.append(cdoc.get("url"))
        if gap:
            gaps.append(gap)
        docs = _docs_from_cache(cdoc)
        if not docs:
            comps.append({"key": k, "label": cdoc["label"], "profile": None})
            comp_docs.append([])
            continue
        g = []
        prof = build_profile(cdoc["label"], docs, top_terms=top_n, gaps=g, crawled=True)
        if not prof["enough"]:
            gaps.append("%s: only %d words read — its numbers are left out of the category figures." % (cdoc["label"], prof["words"]))
        comps.append({"key": k, "label": cdoc["label"], "profile": prof})
        comp_docs.append(docs)
        comp_pages.extend((cdoc["label"], p) for p in cdoc["pages"])
    log("Style: %d competitor site(s) measured" % sum(1 for c in comps if c["profile"]))

    # category = median over competitor sites that have enough copy
    measured = [c["profile"] for c in comps if c["profile"] and c["profile"]["enough"]]
    flats = [_flat(p) for p in measured]
    category = {}
    for k, _l, _t, _u, nd in METRICS:
        category[k] = _r(median([f[k] for f in flats]), max(nd, 1) if k != "formality" else 0)
    category["pages"] = sum(c["profile"]["pages"] for c in comps if c["profile"])
    category["sites"] = len(measured)
    if comp_keys and not measured:
        gaps.append("No competitor site has enough copy to measure, so there is no category figure to compare with.")

    deltas = []
    bflat = _flat(brand) if brand and brand["enough"] else {}
    for k, lab, tol, unit, nd in METRICS:
        b, c = bflat.get(k), category.get(k)
        if b is None or c is None:
            continue
        gap_v = round(float(b) - float(c), 3)
        direction = "same" if abs(gap_v) < tol else ("higher" if gap_v > 0 else "lower")
        u = (" " + unit) if unit else ""
        sb, sc, sg = _fmt(b, nd), _fmt(c, nd), _fmt(abs(gap_v), max(nd, 1))
        if k == "passive_rate":  # stored as a share 0..1, read as a percentage
            sb, sc, sg = _fmt(b * 100, 1), _fmt(c * 100, 1), _fmt(abs(gap_v) * 100, 1) + " points"
        if direction == "same":
            note = "%s: %s%s for %s, %s for the category (median of %d site%s) — in line." % (lab, sb, u, brand["label"], sc, len(measured), "" if len(measured) == 1 else "s")
        else:
            note = "%s: %s%s for %s against a category median of %s — %s %s." % (lab, sb, u, brand["label"], sc, sg, direction)
        deltas.append({"metric": k, "label": lab, "brand": b, "category": c, "gap": gap_v, "direction": direction, "note": note, "_weight": abs(gap_v) / tol})

    # topics
    vocabs = [_vocab(bdocs)] + [_vocab(d) for d in comp_docs]
    names = distinct_names(name_tokens(bdoc.get("label"), bdoc.get("url"), *(comp_names + [c["label"] for c in comps])), vocabs)
    b_terms = [t for t in (brand["top_terms"] if brand else []) if not has_name(t, names)]
    comp_terms, comp_rank = {}, {}
    for c in comps:
        for r, t in enumerate(c["profile"]["top_terms"] if c["profile"] else []):
            if not has_name(t, names):
                comp_terms[t] = comp_terms.get(t, 0) + 1
                comp_rank[t] = min(r, comp_rank.get(t, r))
    comp_vocab = set().union(*vocabs[1:]) if len(vocabs) > 1 else set()
    have_comp = any(c["profile"] for c in comps)
    topics = {
        "brand_clusters": [dict((k, v) for k, v in c.items() if k != "urls") for c in (brand["clusters"] if brand else [])],
        "brand_only_terms": [t for t in b_terms if t not in comp_vocab][:top_n] if have_comp else [],
        "competitor_only_terms": [{"term": t, "sites": n} for t, n in sorted(comp_terms.items(), key=lambda kv: (-kv[1], comp_rank[kv[0]], kv[0])) if t not in vocabs[0]][:top_n] if brand else [],
        "shared_terms": [t for t in b_terms if t in comp_terms][:top_n],
    }

    # depth (whole-page word counts, not the cached excerpt)
    b_words = [page_words(p) for p in bdoc["pages"]]
    c_words = [page_words(p) for _l, p in comp_pages]
    deepest = None
    if comp_pages:
        lab, p = max(comp_pages, key=lambda lp: page_words(lp[1]))
        deepest = {"label": lab, "url": p.get("url"), "words": page_words(p)}
    depth = {"brand_avg_words": _r(mean(b_words), 0), "brand_median_words": _r(median(b_words), 0),
             "category_avg_words": _r(mean(c_words), 0), "category_median_words": _r(median(c_words), 0), "deepest": deepest}

    dated = _dated(bdoc["pages"])
    if not bdoc["pages"]:
        fnote = "No brand pages were read, so nothing can be said about how recent the content is."
    elif dated:
        fnote = "%d of %d brand pages show a date in their URL or opening copy. The crawl keeps no publish-date field, so pages dated only in markup are not counted." % (dated, len(bdoc["pages"]))
    else:
        fnote = "None of the %d brand pages shows a date in its URL or opening copy. The crawl keeps no publish-date field, so freshness cannot be confirmed either way." % len(bdoc["pages"])
    freshness = {"brand_dated_pages": dated, "note": fnote}

    takeaways = []
    for d in sorted([d for d in deltas if d["direction"] != "same"], key=lambda d: -d["_weight"])[:5]:
        takeaways.append(d["note"])
    if depth["brand_median_words"] is not None and depth["category_median_words"] is not None:
        takeaways.append("A typical %s page runs %d words; a typical competitor page runs %d." % (bdoc["label"], depth["brand_median_words"], depth["category_median_words"])
                         + (" The longest competitor page read is %d words (%s)." % (deepest["words"], deepest["label"]) if deepest else ""))
    if topics["competitor_only_terms"]:
        top = topics["competitor_only_terms"][:6]
        takeaways.append("Topics competitors write about that %s's pages never mention: %s." % (bdoc["label"], ", ".join("%s (%d site%s)" % (t["term"], t["sites"], "" if t["sites"] == 1 else "s") for t in top)))
    if topics["brand_only_terms"]:
        takeaways.append("Terms only %s uses among the sites read: %s." % (bdoc["label"], ", ".join(topics["brand_only_terms"][:6])))
    if brand and brand["spelling"] in ("en-GB", "en-US", "mixed"):
        sc = brand["spelling_counts"]
        takeaways.append("%s spells in %s (%d British and %d American spellings counted)." % (bdoc["label"], "a mix of British and American English" if brand["spelling"] == "mixed" else brand["spelling"], sc["gb"], sc["us"]))
    for d in deltas:
        del d["_weight"]
    if brand is None:
        gaps.append("There is no brand profile, so no deltas or takeaways about the brand can be written.")
    elif not brand["enough"]:
        gaps.append("%s has too little copy to compare with the category." % bdoc["label"])

    return {"brand": brand, "competitors": comps, "category": category, "deltas": deltas, "topics": topics, "depth": depth,
            "freshness": freshness, "takeaways": takeaways, "gaps": gaps}


COMMANDS = {"style_profile": style_profile, "style_compare": style_compare}
