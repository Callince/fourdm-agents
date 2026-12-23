"""Small helpers shared by the packages that read the site cache (site, style, compmap, products)."""
import re

_TOKEN = re.compile(r"[A-Za-zÀ-ɏ][A-Za-zÀ-ɏ'’]*[A-Za-zÀ-ɏ]|[A-Za-zÀ-ɏ]")
# words that carry no topic on a web page, on top of the English stop list
WEB_NOISE = frozenset("""home page click read more menu skip content main site website www com http https copyright rights reserved
login log sign cart checkout account search share view views posted comments comment reply email subscribe newsletter cookie cookies
privacy policy terms conditions faq faqs new best top get also just like make made use using one two three""".split())

_STOP = None


def stop_words():
    """English stop words (scikit-learn's list) plus web-page chrome words."""
    global _STOP
    if _STOP is None:
        from sklearn.feature_extraction.text import ENGLISH_STOP_WORDS
        _STOP = frozenset(ENGLISH_STOP_WORDS) | WEB_NOISE
    return _STOP


def tokens(text):
    return [t.lower().replace("’", "'") for t in _TOKEN.findall(text or "")]


def stem(word):
    """Very light stem so "teas"/"tea", "brewing"/"brew", "leaves"/"leaf" meet. Only used to compare terms, never shown."""
    w = word.lower()
    if w.endswith("'s"):
        w = w[:-2]
    if len(w) > 5 and w.endswith("ves"):
        return w[:-3] + "f"
    if len(w) > 4 and w.endswith("ies"):
        return w[:-3] + "y"
    if len(w) > 5 and w.endswith("ing"):
        w = w[:-3]
        if len(w) > 3 and w[-1] == w[-2]:
            w = w[:-1]
        return w
    if len(w) > 4 and w.endswith("es") and w[-3] in "sxz":
        return w[:-2]
    if len(w) > 3 and w.endswith("s") and not w.endswith("ss"):
        return w[:-1]
    return w


def content_terms(text, min_len=3):
    """Lower-case topic words of a text, in order, stop words removed."""
    sw = stop_words()
    return [t for t in tokens(text) if len(t) >= min_len and t not in sw]


def grams(text, min_len=3):
    """Set of topic unigrams and adjacent topic bigrams of one short text (a title or a heading)."""
    sw = stop_words()
    toks = tokens(text)
    out = set()
    prev = None
    for t in toks:
        ok = len(t) >= min_len and t not in sw
        if ok:
            out.add(t)
            if prev:
                out.add(prev + " " + t)
        prev = t if ok else None
    return out


def median(vals):
    vals = sorted(v for v in vals if v is not None)
    if not vals:
        return None
    n = len(vals)
    return float(vals[n // 2]) if n % 2 else (vals[n // 2 - 1] + vals[n // 2]) / 2.0


def mean(vals):
    vals = [v for v in vals if v is not None]
    return sum(vals) / float(len(vals)) if vals else None


def name_tokens(*names):
    """Tokens of brand / site names and domains, so a site's own name is never reported as a topic."""
    out = set()
    for n in names:
        if not n:
            continue
        n = re.sub(r"^https?://(www\.)?", "", str(n).lower())
        n = n.split("/")[0]
        for t in re.split(r"[^a-zà-ɏ]+", n):
            if len(t) >= 3 and t not in ("com", "www", "net", "org", "the", "and"):
                out.add(t)
    return out


def distinct_names(names, vocabularies):
    """Keep only the name tokens that at most one site uses in its own copy: "levista" is a name, but the "tea" in
    "Levista Tea" is the category's word (every site writes it) and stays a topic."""
    out = set()
    for t in names:
        if sum(1 for v in vocabularies if t in v) <= 1:
            out.add(t)
    return out


def has_name(term, names):
    return any(p in names for p in term.split())


def page_words(page):
    wc = page.get("word_count")
    if isinstance(wc, (int, float)) and wc > 0:
        return int(wc)
    return len((page.get("text") or "").split())
