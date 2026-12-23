"""Shared text measurements. Every package that measures prose uses these, so a "sentence", a "word" and the
voice vector mean the same thing in the style profile, the AI check gate and the content score.

    md_to_text(md)            markdown → plain prose (headings, links, emphasis, tables and code removed)
    md_parts(md)              → {headings:[{level,text}], paragraphs:[str], bullets:[str], links:[{text,url}], images:[{alt,url}], tables:int}
    sentences(text)           → [str]
    words(text)               → [str] (lower-case word tokens)
    voice_vector(text)        → dict of the VOICE_KEYS below (None where the text is too short to measure)
    voice_distance(a, b)      → 0..1 (0 = same measured style), or None when either side is missing
"""
import math
import re

VOICE_KEYS = ["sentence_len_mean", "sentence_len_cv", "paragraph_len_mean", "word_len_mean", "flesch", "first_plural", "second",
              "first_singular", "question_rate", "exclamation_rate", "contraction_rate", "emdash_per_1k", "ttr"]
# the spread a human-written corpus typically shows on each measure: distances are in these units
_SCALE = {"sentence_len_mean": 6.0, "sentence_len_cv": 0.2, "paragraph_len_mean": 30.0, "word_len_mean": 0.5, "flesch": 15.0, "first_plural": 1.2,
          "second": 1.5, "first_singular": 0.8, "question_rate": 6.0, "exclamation_rate": 4.0, "contraction_rate": 1.2, "emdash_per_1k": 3.0, "ttr": 0.08}

_ABBR = re.compile(r"\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e|No|Inc|Ltd|Co|Rs|approx)\.$", re.I)
_WORD = re.compile(r"[A-Za-zÀ-ɏ][A-Za-zÀ-ɏ'’-]*")
_CONTRACTION = re.compile(r"\b[A-Za-z]+['’](?:t|s|re|ve|ll|d|m)\b", re.I)
EMOJI = re.compile("[\U0001F300-\U0001FAFF\U00002600-\U000027BF\U0001F000-\U0001F2FF\U00002B00-\U00002BFF\U0000FE0F]")


def md_parts(md):
    md = md or ""
    headings, paragraphs, bullets, links, images = [], [], [], [], []
    tables = 0
    in_code = False
    buf = []

    def flush():
        if buf:
            t = " ".join(buf).strip()
            if t:
                paragraphs.append(t)
            del buf[:]
    for m in re.finditer(r"!\[([^\]]*)\]\(([^)\s]+)[^)]*\)", md):
        images.append({"alt": m.group(1).strip(), "url": m.group(2)})
    no_img = re.sub(r"!\[([^\]]*)\]\(([^)]*)\)", "", md)
    for m in re.finditer(r"\[([^\]]+)\]\(([^)\s]+)[^)]*\)", no_img):
        links.append({"text": m.group(1).strip(), "url": m.group(2)})
    prev_table = False
    for raw in no_img.splitlines():
        line = raw.rstrip()
        if line.strip().startswith("```"):
            in_code = not in_code
            flush()
            continue
        if in_code:
            continue
        s = line.strip()
        if not s:
            flush()
            prev_table = False
            continue
        h = re.match(r"^(#{1,6})\s+(.*?)\s*#*$", s)
        if h:
            flush()
            headings.append({"level": len(h.group(1)), "text": _inline(h.group(2))})
            continue
        if s.startswith("|"):
            flush()
            if not prev_table:
                tables += 1
            prev_table = True
            continue
        prev_table = False
        b = re.match(r"^(?:[-*+•]|\d+[.)])\s+(.*)$", s)
        if b:
            flush()
            bullets.append(_inline(b.group(1)))
            continue
        if re.match(r"^(?:-{3,}|\*{3,}|_{3,})$", s):
            flush()
            continue
        buf.append(_inline(s.lstrip("> ")))
    flush()
    return {"headings": headings, "paragraphs": paragraphs, "bullets": bullets, "links": links, "images": images, "tables": tables}


def _inline(s):
    s = re.sub(r"\[([^\]]+)\]\(([^)]*)\)", r"\1", s)
    s = re.sub(r"(\*\*|__)(.*?)\1", r"\2", s)
    s = re.sub(r"(?<!\w)([*_])(.+?)\1(?!\w)", r"\2", s)
    s = re.sub(r"`([^`]*)`", r"\1", s)
    return re.sub(r"\s+", " ", s).strip()


def md_to_text(md):
    p = md_parts(md)
    return "\n\n".join(p["paragraphs"] + p["bullets"])


def sentences(text):
    text = re.sub(r"\s+", " ", text or "").strip()
    if not text:
        return []
    out, start = [], 0
    for m in re.finditer(r"[.!?…]+[\"'”’)\]]*\s+(?=[\"'“‘(\[]?[A-Z0-9À-ɏ])", text):
        cand = text[start:m.end()].strip()
        if _ABBR.search(cand.rstrip("\"'”’)] ")) or re.search(r"\b[A-Z]\.$", cand):
            continue
        out.append(cand)
        start = m.end()
    tail = text[start:].strip()
    if tail:
        out.append(tail)
    return out


def words(text):
    return [w.lower() for w in _WORD.findall(text or "")]


def syllables(word):
    w = re.sub(r"[^a-z]", "", word.lower())
    if not w:
        return 0
    if len(w) <= 3:
        return 1
    w = re.sub(r"(?:[^laeiouy]es|ed|[^laeiouy]e)$", "", w)
    w = re.sub(r"^y", "", w)
    return max(1, len(re.findall(r"[aeiouy]{1,2}", w)))


def flesch(text):
    ws, ss = words(text), sentences(text)
    if len(ws) < 30 or not ss:
        return None
    return round(206.835 - 1.015 * (len(ws) / float(len(ss))) - 84.6 * (sum(syllables(w) for w in ws) / float(len(ws))), 1)


def _cv(vals):
    if len(vals) < 4:
        return None
    mean = sum(vals) / float(len(vals))
    if mean == 0:
        return None
    return math.sqrt(sum((v - mean) ** 2 for v in vals) / float(len(vals))) / mean


def voice_vector(text, paragraphs=None):
    """Measured style of a body of prose. `text` is plain prose; `paragraphs` (optional) the paragraph list it came from."""
    ws = words(text)
    n = len(ws)
    v = dict((k, None) for k in VOICE_KEYS)
    if n < 40:
        return v
    ss = sentences(text)
    lens = [len(words(s)) for s in ss if words(s)]
    per100 = 100.0 / n
    count = lambda *xs: sum(1 for w in ws if w in xs)
    v["sentence_len_mean"] = round(sum(lens) / float(len(lens)), 2) if lens else None
    cv = _cv(lens)
    v["sentence_len_cv"] = round(cv, 3) if cv is not None else None
    paras = paragraphs if paragraphs is not None else [p for p in re.split(r"\n\s*\n", text) if p.strip()]
    pl = [len(words(p)) for p in paras if words(p)]
    v["paragraph_len_mean"] = round(sum(pl) / float(len(pl)), 1) if pl else None
    v["word_len_mean"] = round(sum(len(w) for w in ws) / float(n), 2)
    v["flesch"] = flesch(text)
    v["first_plural"] = round(count("we", "our", "us", "ours", "we're", "we've", "we'll") * per100, 2)
    v["second"] = round(count("you", "your", "yours", "you're", "you'll", "you've") * per100, 2)
    v["first_singular"] = round(count("i", "my", "me", "mine", "i'm", "i've", "i'll") * per100, 2)
    ns = float(len(ss)) or 1.0
    v["question_rate"] = round(100.0 * sum(1 for s in ss if s.rstrip("\"'”’) ").endswith("?")) / ns, 1)
    v["exclamation_rate"] = round(100.0 * sum(1 for s in ss if s.rstrip("\"'”’) ").endswith("!")) / ns, 1)
    v["contraction_rate"] = round(len(_CONTRACTION.findall(text)) * per100, 2)
    v["emdash_per_1k"] = round((text.count("—") + text.count(" -- ")) * 1000.0 / n, 2)
    # type/token ratio over the first 400 tokens, so texts of different lengths compare
    head = ws[:400]
    v["ttr"] = round(len(set(head)) / float(len(head)), 3)
    return v


# Two measures the AI check gate itself rules on (it allows no em dashes and no exclamation marks in running copy), so a
# brand that uses them cannot be matched on them without failing the gate. They are measured and shown, never scored.
GATE_GOVERNED = ("emdash_per_1k", "exclamation_rate")
# How far a brand's own articles sit from that brand's measured profile (median and upper quartile of the distance),
# used when a brand has too few pages to measure its own spread. Measured on human-written brand blogs.
DEFAULT_OWN = {"median": 0.25, "p75": 0.32, "n": 0, "basis": "default"}
_ADVICE = {
    "sentence_len_mean": ("Sentences run long: split the longest ones.", "Sentences run short: join some related short sentences and let a few carry a clause or a list."),
    "sentence_len_cv": ("Sentence lengths swing more than the brand's do: even out the extremes a little.", "Sentence lengths are too even: mix clearly short and clearly long sentences."),
    "paragraph_len_mean": ("Paragraphs are longer than the brand's: break them up.", "Paragraphs are shorter than the brand's: merge some."),
    "word_len_mean": ("Words are longer than the brand's: prefer the shorter everyday word.", "Words are shorter and plainer than the brand's: use the exact trade terms and fuller descriptive words the brand uses (the specific noun, the proper name of the method or product) instead of the simplest word."),
    "flesch": ("The text is easier to read than the brand's own writing: carry more detail per sentence, with the brand's fuller vocabulary.", "The text is harder to read than the brand's own writing: shorter sentences, simpler words."),
    "first_plural": ("\"We / our\" is used more than the brand uses it: recast some of those sentences around the subject or the reader.", "The brand says \"we / our\" more often: speak as the brand in a few more places."),
    "second": ("\"You / your\" is used more than the brand uses it: turn some into plain statements.", "The brand addresses the reader as \"you\" more often: speak to the reader directly in more sentences."),
    "first_singular": ("\"I / my\" is used more than the brand uses it.", "The brand writes in the first person singular more often."),
    "question_rate": ("More questions than the brand asks: turn some into statements.", "The brand asks its reader questions; this text asks almost none. Put a few real questions in the running text (not only in headings), each answered at once."),
    "contraction_rate": ("More contractions than the brand uses: write some out in full.", "Fewer contractions than the brand uses: contract where a person speaking would (it's, don't, you'll)."),
    "ttr": ("Vocabulary is more varied than the brand's.", "Vocabulary repeats more than the brand's: vary the wording."),
}
_LABEL = {"sentence_len_mean": "words per sentence", "sentence_len_cv": "sentence-length variation", "paragraph_len_mean": "words per paragraph", "word_len_mean": "letters per word",
          "flesch": "Flesch reading ease", "first_plural": "\"we / our\" per 100 words", "second": "\"you / your\" per 100 words", "first_singular": "\"I / my\" per 100 words",
          "question_rate": "% of sentences that are questions", "contraction_rate": "contractions per 100 words", "ttr": "vocabulary variety"}


def _own(ref):
    o = (ref or {}).get("_own") if isinstance(ref, dict) else None
    try:
        if isinstance(o, dict) and float(o.get("median")) > 0 and float(o.get("p75")) >= float(o.get("median")):
            return {"median": float(o["median"]), "p75": float(o["p75"]), "n": int(o.get("n") or 0), "basis": o.get("basis") or "the brand's own pages"}
    except (TypeError, ValueError):
        pass
    return dict(DEFAULT_OWN)


def voice_score(distance, ref=None):
    """0..100 from a voice distance, on the brand's own scale: 85 is as close to the brand's measured profile as the
    brand's typical own page is, 80 is the upper quartile of its own pages, and it falls away beyond that."""
    if distance is None:
        return None
    o = _own(ref)
    d, med, p75 = float(distance), o["median"], max(o["p75"], o["median"] + 0.02)
    if d <= 0.5 * med:
        s = 100.0
    elif d <= med:
        s = 100.0 - 15.0 * (d - 0.5 * med) / (0.5 * med)
    elif d <= p75:
        s = 85.0 - 5.0 * (d - med) / (p75 - med)
    else:
        s = 80.0 - 80.0 * (d - p75) / 0.35
    return int(round(max(0.0, min(100.0, s))))


def voice_gaps(vec, ref, limit=6):
    """The measures that pull a text away from the brand's voice, largest first, each with what to change."""
    out = []
    if not vec or not ref:
        return out
    for k in VOICE_KEYS:
        if k in GATE_GOVERNED:
            continue
        x, y = vec.get(k), ref.get(k)
        if x is None or y is None:
            continue
        g = abs(float(x) - float(y)) / _SCALE[k]
        if g < 0.45:
            continue
        hi, lo = _ADVICE[k]
        out.append({"measure": k, "label": _LABEL[k], "yours": x, "brand": y, "gap": round(min(3.0, g), 2), "advice": hi if float(x) > float(y) else lo})
    out.sort(key=lambda r: -r["gap"])
    return out[:limit]


def voice_distance(a, b):
    """Mean scaled gap over the measures both sides have, squashed to 0..1 (0.0 same, ~0.5 clearly different)."""
    if not a or not b:
        return None
    gaps = []
    for k in VOICE_KEYS:
        if k in GATE_GOVERNED:
            continue
        x, y = a.get(k), b.get(k)
        if x is None or y is None:
            continue
        gaps.append(min(3.0, abs(float(x) - float(y)) / _SCALE[k]))
    if len(gaps) < 5:
        return None
    return round(1.0 - math.exp(-(sum(gaps) / len(gaps)) / 1.5), 3)
