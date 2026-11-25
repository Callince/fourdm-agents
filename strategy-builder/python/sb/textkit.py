"""Text analytics shared by every package: tokens, phrases, word-cloud weights, distinctive vocabulary, tone markers.
Pure Python + scikit-learn (imported inside functions). No network."""
import math
import re
from collections import Counter

STOP = set("""a about above after again against all also am an and any are aren't as at be because been before being below between both but by can can't cannot could
couldn't did didn't do does doesn't doing don't down during each few for from further had hadn't has hasn't have haven't having he her here hers herself him himself his
how i if in into is isn't it its itself just let's me more most mustn't my myself no nor not now of off on once only or other ought our ours ourselves out over own same
shan't she should shouldn't so some such than that the their theirs them themselves then there these they this those through to too under until up us very was wasn't we
were weren't what when where which while who whom why will with won't would wouldn't you your yours yourself yourselves get got one two new like make made may much many
via per etc www com http https amp nbsp also us use using used view see click read know learn more home page menu login sign cart search skip content close open next
previous back top all rights reserved copyright privacy policy terms conditions cookie cookies accept subscribe newsletter email phone address contact follow share
inr rs mrp incl taxes tax free shipping add buy shop now today year years day days""".split())

WORD = re.compile(r"[a-zA-Z][a-zA-Z'&-]{1,}|[\u0900-\u097F]{2,}|[\u0B80-\u0BFF]{2,}|[\u0C00-\u0C7F]{2,}")


def tokens(text, extra_stop=()):
    stop = STOP | set(w.lower() for w in extra_stop)
    out = []
    for w in WORD.findall(text or ""):
        w = w.lower().strip("'-&")
        if len(w) > 2 and w not in stop and not w.isdigit():
            out.append(w)
    return out


def ngrams(toks, n):
    return [" ".join(toks[i:i + n]) for i in range(len(toks) - n + 1)]


def top_terms(texts, k=60, extra_stop=()):
    """Word-cloud weights for a body of text: single words and two-word phrases, weight 0–100 by frequency.
    A phrase outranks its member words when it explains most of their occurrences."""
    uni, bi = Counter(), Counter()
    for t in texts:
        # phrases never cross a sentence or a line
        for seg in re.split(r"[.!?\n|•·:;]+", t or ""):
            tk = tokens(seg, extra_stop)
            uni.update(tk)
            bi.update(ngrams(tk, 2))
    cand = Counter()
    for w, c in uni.items():
        if c >= 2:
            cand[w] = c
    for ph, c in bi.items():
        if c >= 2:
            a, b = ph.split(" ")
            if a == b:
                continue
            cand[ph] = c * 1.6
            for m in (a, b):   # the phrase carries its members
                if m in cand and c >= 0.6 * uni[m]:
                    cand[m] -= c
    top = [(w, c) for w, c in cand.most_common(k * 2) if c > 0][:k]
    if not top:
        return []
    mx = top[0][1]
    return [{"text": w, "weight": int(round(100.0 * c / mx)), "count": int(uni[w] if " " not in w else bi[w])} for w, c in top]


def distinctive(corpora, k=14, extra_stop=()):
    """corpora: {name: text}. → {name: [terms most characteristic of that body of text against the others]} and the
    vocabulary every body shares. TF-IDF over 1–2 word terms; with one corpus it is simply its top terms."""
    names = [n for n, t in corpora.items() if (t or "").strip()]
    if not names:
        return {"by": {}, "shared": []}
    if len(names) == 1:
        return {"by": {names[0]: [x["text"] for x in top_terms([corpora[names[0]]], k, extra_stop)]}, "shared": []}
    from sklearn.feature_extraction.text import TfidfVectorizer
    stop = sorted(STOP | set(w.lower() for w in extra_stop))
    try:
        vec = TfidfVectorizer(lowercase=True, stop_words=stop, ngram_range=(1, 2), token_pattern=r"[a-zA-Z][a-zA-Z'-]{2,}", max_features=6000, sublinear_tf=True)
        m = vec.fit_transform([corpora[n] for n in names])
    except ValueError:
        return {"by": {}, "shared": []}
    vocab = vec.get_feature_names_out()
    by = {}
    dense = m.toarray()
    for i, n in enumerate(names):
        idx = dense[i].argsort()[::-1][:k * 3]
        picked = []
        for j in idx:
            t = vocab[j]
            if dense[i][j] <= 0:
                break
            if any(t in p or p in t for p in picked):
                continue
            picked.append(t)
            if len(picked) >= k:
                break
        by[n] = picked
    present = (dense > 0).sum(axis=0)
    share_idx = [j for j in range(len(vocab)) if present[j] >= max(2, int(math.ceil(0.6 * len(names))))]
    share_idx.sort(key=lambda j: -dense[:, j].sum())
    return {"by": by, "shared": [vocab[j] for j in share_idx[:40]]}


TONE = {
    "premium": r"\b(premium|luxur\w+|exclusive|finest|crafted|artisan\w*|signature|heritage|bespoke|elegan\w+|curated)\b",
    "value": r"\b(afford\w+|cheap\w*|budget|save|saving\w*|discount\w*|offer\w*|deal\w*|lowest|value for money|emi|cashback|free)\b",
    "trust": r"\b(trust\w*|certif\w+|guarantee\w*|warrant\w+|authentic|genuine|safe\w*|tested|proven|award\w*|since \d{4}|years of|iso|fssai|bis)\b",
    "innovation": r"\b(innovat\w+|technolog\w+|smart|advanced|patent\w*|ai|engineer\w+|next[- ]gen\w*|first[- ]ever|breakthrough|digital)\b",
    "emotion": r"\b(love\w*|joy\w*|happ\w+|family|families|home|together|memor\w+|care\w*|heart\w*|dream\w*|celebrat\w+|pride|proud)\b",
    "health": r"\b(health\w*|natural\w*|organic|pure|purity|fresh\w*|nutri\w+|wellness|chemical[- ]free|no preservatives|immunity)\b",
    "sustainability": r"\b(sustainab\w+|eco[- ]?friendly|green|recycl\w+|carbon|planet|environment\w*|ethical\w*|plastic[- ]free|renewable)\b",
    "urgency": r"\b(now|today|hurry|limited|last chance|only \d+|ends|before it|don't miss|instant\w*)\b",
    "community": r"\b(community|communities|farmers?|local\w*|people|customers?|members?|together|our story|we believe)\b",
    "performance": r"\b(fast\w*|power\w*|performance|efficien\w+|durable|strong\w*|mileage|speed|range|reliab\w+)\b",
}


def tone_profile(text):
    """Share of the brand's own words that sit in each tone family (per 1,000 words). A profile, not a judgement."""
    words = max(1, len((text or "").split()))
    out = []
    for k, rx in TONE.items():
        n = len(re.findall(rx, text or "", flags=re.I))
        out.append({"tone": k, "hits": n, "per_1000_words": round(1000.0 * n / words, 2)})
    out.sort(key=lambda x: -x["per_1000_words"])
    return out


def readability(text):
    """Average sentence length and long-word share — a rough reading-ease signal for English copy."""
    sents = [s for s in re.split(r"[.!?]+\s", text or "") if len(s.split()) >= 3]
    words = re.findall(r"[A-Za-z']+", text or "")
    if not sents or not words:
        return {"sentences": 0, "avg_sentence_words": None, "long_word_share": None}
    longw = sum(1 for w in words if len(w) >= 9)
    return {"sentences": len(sents), "avg_sentence_words": round(float(len(words)) / len(sents), 1), "long_word_share": round(float(longw) / len(words), 3)}


CLAIM = re.compile(r"(?:\b(?:no\.?\s?1|number one|#1|india'?s (?:first|largest|best|most|leading|favourite|only)|world'?s (?:first|largest|best|most|leading)|leading|largest|trusted by|"
                   r"\d[\d,.]*\s?(?:\+|lakh|crore|million|billion|k)\b[^.]{0,60}|since \d{4}|\d+\s?(?:years|yrs)\b[^.]{0,40}|award[- ]winning|certified|100%\s?\w+|guarantee\w*)\b)", re.I)


def claims(texts, limit=24):
    """Sentences in the brand's own copy that carry a superlative, a number or a proof word — the claims it makes."""
    seen, out = set(), []
    for t in texts:
        for s in re.split(r"(?<=[.!?])\s+|\n+", t or ""):
            s = re.sub(r"\s+", " ", s).strip()
            if 25 <= len(s) <= 220 and CLAIM.search(s):
                k = s.lower()[:60]
                if k not in seen:
                    seen.add(k)
                    out.append(s)
                    if len(out) >= limit:
                        return out
    return out
