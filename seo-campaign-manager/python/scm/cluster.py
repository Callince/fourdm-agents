"""Keyword clustering shared by every slice (lead-owned). Deterministic, no network, no model.

    from scm.cluster import cluster_keywords
    mapping = cluster_keywords(["electric scooter price", ...], seeds={"price": ["electric scooter price", "on road price"]})
    # → {"electric scooter price": "price", ...}

Seeds are existing clusters (name → example keywords): a keyword joins the nearest seed when it is close enough,
otherwise keywords are grouped among themselves and each new group is named after its most typical keyword.
"""
import re

STOP = set("a an the of in on for to and or is are with near me my best top vs how what which why when does do can i you it at by from".split())


def _tokens(s):
    return [t for t in re.findall(r"[a-z0-9]+", s.lower()) if t not in STOP]


def cluster_keywords(keywords, seeds=None, threshold=0.34, min_seed_sim=0.30, brand_terms=None, brand_cluster="brand"):
    from sklearn.feature_extraction.text import TfidfVectorizer
    from sklearn.cluster import AgglomerativeClustering
    import numpy as np

    kws = sorted(set(k.strip().lower() for k in keywords if k and k.strip()))
    out = {}
    if brand_terms:
        bt = [b.lower() for b in brand_terms if b]
        for k in kws:
            if any(re.search(r"(^|[^a-z0-9])%s([^a-z0-9]|$)" % re.escape(b), k) for b in bt):
                out[k] = brand_cluster
    rest = [k for k in kws if k not in out]
    if not rest:
        return out
    seeds = {n: [x.lower() for x in v if x] for n, v in (seeds or {}).items() if v and n != brand_cluster}
    corpus = rest + [" ".join(v) for v in seeds.values()]
    vec = TfidfVectorizer(tokenizer=_tokens, lowercase=True, token_pattern=None, ngram_range=(1, 2), sublinear_tf=True, max_df=(0.45 if len(corpus) >= 12 else 1.0))
    try:
        X = vec.fit_transform(corpus)
    except ValueError:  # nothing but stop words
        return dict(out, **{k: "other" for k in rest})
    K = X[: len(rest)]
    left = list(range(len(rest)))
    if seeds:
        S = X[len(rest):]
        sim = (K @ S.T).toarray()
        names = list(seeds.keys())
        left = []
        for i, k in enumerate(rest):
            j = int(sim[i].argmax())
            if sim[i, j] >= min_seed_sim:
                out[k] = names[j]
            else:
                left.append(i)
    if len(left) == 1:
        out[rest[left[0]]] = rest[left[0]]
    elif left:
        D = K[left].toarray()
        if len(left) > 6000:  # agglomerative is O(n²): keep it bounded
            for i in left:
                t = _tokens(rest[i])
                out[rest[i]] = " ".join(t[:2]) or "other"
            return out
        norm = np.linalg.norm(D, axis=1, keepdims=True)
        zero = [n for n in range(len(left)) if norm[n, 0] == 0]
        for n in zero:  # only very common words: nothing to group it by
            out[rest[left[n]]] = "general"
        keep = [n for n in range(len(left)) if norm[n, 0] != 0]
        left = [left[n] for n in keep]
        D = D[keep] / norm[keep]
        if len(left) < 2:
            for i in left:
                out[rest[i]] = rest[i]
            return out
        # cosine distances from one sparse product, handed over precomputed: the "cosine" metric works them out pair by
        # pair on dense rows, which took minutes on a few thousand keywords
        Kl = K[left]
        dist = np.clip(1 - (Kl @ Kl.T).toarray() / (norm[keep] * norm[keep].T), 0, 2)
        np.fill_diagonal(dist, 0)
        labels = AgglomerativeClustering(n_clusters=None, distance_threshold=1 - threshold, metric="precomputed", linkage="average").fit_predict(dist)
        for lab in sorted(set(labels)):
            idx = [n for n, l in enumerate(labels) if l == lab]
            centre = D[idx].mean(axis=0)
            best = idx[int((D[idx] @ centre).argmax())]
            name = rest[left[best]]
            for n in idx:
                out[rest[left[n]]] = name
    return out
