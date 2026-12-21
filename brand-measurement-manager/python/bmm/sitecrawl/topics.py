"""Topics of a site's pages: TF-IDF over title, h1 and body, k-means, k chosen by silhouette, label from the top terms.

With fewer than four pages that carry text there is nothing to cluster: each page's topic is then its own top terms
(or its URL words) and the method text says so.
"""
import re

EXTRA_STOP = ["www", "com", "http", "https", "home", "page", "click", "read", "more", "menu", "cookie", "cookies", "privacy", "terms", "copyright", "rights", "reserved",
              "sign", "login", "log", "search", "skip", "content", "india", "new", "get", "know", "view", "see", "learn", "explore", "now", "today"]


def _doc(p):
    title, h1 = p.get("title") or "", p.get("h1") or ""
    return " ".join([title, title, title, h1, h1, p.get("text") or ""]).strip()


def _label(terms):
    """Top terms → a short label without repeating a word ('battery range', 'range' → 'Battery range')."""
    seen, out = set(), []
    for t in terms:
        ws = [w for w in t.split() if w not in seen]
        if not ws:
            continue
        seen.update(t.split())
        out.append(" ".join(ws))
        if len(out) >= 2:
            break
    s = " · ".join(out)
    return (s[:1].upper() + s[1:]) if s else ""


def assign_topics(pages, brand_terms=None, seed=7, k_max=8):
    """Adds `topic` to every page in place. → {method, k, silhouette, clustered, labels[]}"""
    from bmm.sitecrawl.parse import path_words
    docs_idx = [i for i, p in enumerate(pages) if len(_doc(p).split()) >= 5]
    stop_brand = set()
    for b in brand_terms or []:
        stop_brand.update(w for w in re.split(r"[^a-z0-9]+", str(b).lower()) if len(w) > 1)

    def fallback(p):
        w = [x for x in path_words(p.get("page_path") or "").split() if x not in stop_brand]
        return _label([" ".join(w[:2])]) if w else ("Home" if (p.get("page_type") == "home") else "")

    for p in pages:
        p["topic"] = ""
    if len(docs_idx) < 4:
        for p in pages:
            p["topic"] = fallback(p)
        return {"method": "URL words (fewer than four pages carried text, so there was nothing to cluster)", "k": 0, "silhouette": None, "clustered": 0, "labels": sorted(set(p["topic"] for p in pages if p["topic"]))}

    import numpy as np
    from sklearn.cluster import KMeans
    from sklearn.feature_extraction.text import TfidfVectorizer, ENGLISH_STOP_WORDS
    from sklearn.metrics import silhouette_score
    stop = list(set(ENGLISH_STOP_WORDS) | set(EXTRA_STOP) | stop_brand)
    docs = [_doc(pages[i]) for i in docs_idx]
    n = len(docs)
    vec = TfidfVectorizer(stop_words=stop, ngram_range=(1, 2), min_df=1, max_df=0.9 if n >= 8 else 1.0, sublinear_tf=True, max_features=4000,
                          token_pattern=r"(?u)\b[a-zA-Z][a-zA-Z-]{2,}\b")
    try:
        X = vec.fit_transform(docs)
    except ValueError:
        for p in pages:
            p["topic"] = fallback(p)
        return {"method": "URL words (the pages share no usable vocabulary)", "k": 0, "silhouette": None, "clustered": 0, "labels": sorted(set(p["topic"] for p in pages if p["topic"]))}
    terms = np.array(vec.get_feature_names_out())
    best = None
    for k in range(2, max(2, min(k_max, n - 1)) + 1):
        km = KMeans(n_clusters=k, n_init=10, random_state=seed)
        lab = km.fit_predict(X)
        if len(set(lab)) < 2:
            continue
        try:
            sil = float(silhouette_score(X, lab, metric="cosine"))
        except Exception:
            continue
        if best is None or sil > best[0] + 1e-9:
            best = (sil, k, lab, km.cluster_centers_)
    if best is None:
        for p in pages:
            p["topic"] = fallback(p)
        return {"method": "URL words (k-means found no separable groups)", "k": 0, "silhouette": None, "clustered": 0, "labels": sorted(set(p["topic"] for p in pages if p["topic"]))}
    sil, k, lab, centres = best
    labels = {}
    used = set()
    for c in range(k):
        order = np.argsort(-centres[c])
        top = [terms[j] for j in order[:8] if centres[c][j] > 0]
        name = _label(top) or "Topic %d" % (c + 1)
        if name in used:  # two clusters must not share a label
            name = _label(top[1:] + top[:1]) or "%s (%d)" % (name, c + 1)
        if name in used:
            name = "%s (%d)" % (name, c + 1)
        used.add(name)
        labels[c] = name
    for i, c in zip(docs_idx, lab):
        pages[i]["topic"] = labels[int(c)]
    for p in pages:
        if not p["topic"]:
            p["topic"] = fallback(p)
    return {"method": "TF-IDF (title ×3, h1 ×2, body; 1–2 word terms) + k-means, k chosen by cosine silhouette over k = 2…%d" % max(2, min(k_max, n - 1)),
            "k": int(k), "silhouette": round(sil, 3), "clustered": int(n), "labels": [labels[c] for c in range(k)]}
