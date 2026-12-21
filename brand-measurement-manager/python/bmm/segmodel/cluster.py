"""Clustering for behavioural segments: a k-means baseline, bootstrap stability, and a small Keras autoencoder
whose 4-d embedding is clustered and compared with the baseline. Deterministic for a given seed."""
import os
from bmm.util import log

MIN_SHARE = 0.03          # a segment must hold at least 3% of the sessions (or users)
MIN_ROWS = 5              # and at least 5 rows
STABLE, DOUBTFUL = 0.75, 0.60   # Jaccard thresholds (Hennig): stable >= 0.75, doubtful 0.60-0.75, unstable below
SIL_MARGIN = 0.05         # the embedding may be at most this much worse on silhouette
STAB_MARGIN = 0.02        # and must beat the baseline on stability by at least this much
K_TOLERANCE = 0.04        # among valid k, take the largest whose silhouette is within this of the best: more segments to act on at near-equal separation
AE_MIN_ROWS = {"cell": 300, "user": 1000}


def quiet_tf():
    """TensorFlow's C++ start-up lines must not flood the live work log."""
    os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "3")
    import tensorflow as tf
    try:
        tf.get_logger().setLevel("ERROR")
        import absl.logging
        absl.logging.set_verbosity(absl.logging.ERROR)
    except Exception:
        pass
    return tf


def weighted_silhouette(X, labels, w, seed=7, max_n=4000):
    """Mean silhouette weighted by `w` (sessions or users). Sampled above max_n rows."""
    import numpy as np
    from sklearn.metrics import silhouette_samples
    n = len(labels)
    if len(set(labels.tolist())) < 2 or n < 3:
        return None
    idx = np.arange(n)
    if n > max_n:
        idx = np.sort(np.random.default_rng(seed).choice(n, size=max_n, replace=False))
        if len(set(labels[idx].tolist())) < 2:
            return None
    s = silhouette_samples(X[idx], labels[idx])
    ww = w[idx]
    return float((s * ww).sum() / ww.sum()) if ww.sum() > 0 else None


def _relabel(labels, w):
    """Clusters ordered by weight, largest first, so the same data always gives the same segment numbers."""
    import numpy as np
    ks = sorted(set(labels.tolist()), key=lambda k: (-float(w[labels == k].sum()), int(np.flatnonzero(labels == k)[0])))
    m = {k: i for i, k in enumerate(ks)}
    return np.array([m[k] for k in labels.tolist()], dtype=int)


def _centers(X, labels, w, k):
    import numpy as np
    out = np.zeros((k, X.shape[1]))
    for j in range(k):
        m = labels == j
        out[j] = (X[m] * w[m, None]).sum(axis=0) / max(float(w[m].sum()), 1e-12)
    return out


def kmeans_select(X, w, k_range, seed, n_init=10, score_X=None):
    """K-means for every k in k_range; among those where every cluster passes the minimum size, pick the largest k whose
    weighted silhouette is within K_TOLERANCE of the best. `score_X` scores the silhouette in another space (the original one, for an embedding)."""
    import numpy as np
    from sklearn.cluster import KMeans
    n = len(X)
    scores, fallback, cands = [], None, []
    sw = float(w.sum())
    for k in k_range:
        if k < 2 or k >= n:
            continue
        km = KMeans(n_clusters=int(k), n_init=n_init, random_state=seed)
        labels = _relabel(km.fit_predict(X, sample_weight=w), w)
        shares = [float(w[labels == j].sum()) / sw for j in range(k)]
        rows = [int((labels == j).sum()) for j in range(k)]
        valid = min(shares) >= MIN_SHARE and min(rows) >= MIN_ROWS
        sil = weighted_silhouette(X, labels, w, seed)
        scores.append({"k": int(k), "silhouette": sil, "min_share": min(shares), "valid": bool(valid)})
        cand = {"k": int(k), "labels": labels, "silhouette": sil}
        if valid and sil is not None:
            cands.append(cand)
        if fallback is None or min(shares) > fallback[0]:
            fallback = (min(shares), cand)
    best = None
    if cands:
        top = max(c["silhouette"] for c in cands)
        best = max((c for c in cands if c["silhouette"] >= top - K_TOLERANCE), key=lambda c: c["k"])
    if best is None:
        if fallback is None:
            raise ValueError("There are too few rows to form segments (need more rows than segments).")
        best = fallback[1]
        best["relaxed"] = True
    best["centers"] = _centers(X, best["labels"], w, best["k"])
    best["scores"] = scores
    if score_X is not None:
        best["silhouette_embedding"] = best["silhouette"]
        best["silhouette"] = weighted_silhouette(score_X, best["labels"], w, seed)
    return best


def stability(X, w, labels, k, seed, n_boot=20):
    """Bootstrap Jaccard stability: re-cluster resamples of the rows and, for each original cluster, take the best
    weighted Jaccard overlap with any cluster of the resample. Mean over resamples, per cluster and overall."""
    import numpy as np
    from sklearn.cluster import KMeans
    rng = np.random.default_rng(seed + 101)
    n = len(X)
    acc = np.zeros(k)
    cnt = np.zeros(k)
    for b in range(n_boot):
        idx = np.unique(rng.integers(0, n, size=n))
        if len(idx) <= k:
            continue
        lb = KMeans(n_clusters=k, n_init=3, random_state=seed + b).fit_predict(X[idx], sample_weight=w[idx])
        lo, wi = labels[idx], w[idx]
        for j in range(k):
            a = lo == j
            wa = float(wi[a].sum())
            if wa <= 0:
                continue
            best = 0.0
            for c in range(k):
                bm = lb == c
                inter = float(wi[a & bm].sum())
                union = wa + float(wi[bm].sum()) - inter
                if union > 0:
                    best = max(best, inter / union)
            acc[j] += best
            cnt[j] += 1
    per = [float(acc[j] / cnt[j]) if cnt[j] else None for j in range(k)]
    sw = [float(w[labels == j].sum()) for j in range(k)]
    ok = [(p, s) for p, s in zip(per, sw) if p is not None]
    overall = sum(p * s for p, s in ok) / sum(s for _, s in ok) if ok else None
    return {"overall": overall, "per_cluster": per, "resamples": int(n_boot)}


def verdict(j):
    if j is None:
        return "unverified"
    return "stable" if j >= STABLE else "doubtful" if j >= DOUBTFUL else "unstable"


def tf_available():
    """(ok, reason). BMM_NO_TF=1 forces the baseline path."""
    if os.environ.get("BMM_NO_TF") == "1":
        return False, "TensorFlow is switched off for this run (BMM_NO_TF=1)"
    try:
        quiet_tf()
        return True, ""
    except Exception as e:  # pragma: no cover - depends on the machine
        return False, "TensorFlow could not be imported (%s)" % type(e).__name__


def autoencoder(X, seed, fast=False, max_train=20000):
    """A dense autoencoder d -> 16 -> 4 -> 16 -> d (Keras). 20% of the rows are held out for the reconstruction loss and
    early stopping; PCA with 4 components, fitted on the same training rows, is the scikit-learn baseline for it.
    Returns {Z (embedding of every row), encoder, heldout_mse, pca_heldout_mse, epochs, params}."""
    import numpy as np
    tf = quiet_tf()
    from sklearn.decomposition import PCA
    tf.keras.utils.set_random_seed(int(seed))
    try:
        tf.config.experimental.enable_op_determinism()
    except Exception:
        pass
    n, d = X.shape
    rng = np.random.default_rng(seed + 303)
    perm = rng.permutation(n)
    n_val = max(2, int(round(n * 0.2)))
    va, tr = perm[:n_val], perm[n_val:]
    if len(tr) > max_train:
        tr = tr[:max_train]
    Xtr, Xva = X[tr].astype("float32"), X[va].astype("float32")
    inp = tf.keras.Input(shape=(d,))
    h = tf.keras.layers.Dense(16, activation="relu")(inp)
    z = tf.keras.layers.Dense(4, name="embedding")(h)
    h2 = tf.keras.layers.Dense(16, activation="relu")(z)
    out = tf.keras.layers.Dense(d)(h2)
    model = tf.keras.Model(inp, out)
    model.compile(optimizer=tf.keras.optimizers.Adam(learning_rate=0.005), loss="mse")
    es = tf.keras.callbacks.EarlyStopping(monitor="val_loss", patience=15 if fast else 25, restore_best_weights=True)
    hist = model.fit(Xtr, Xtr, validation_data=(Xva, Xva), epochs=150 if fast else 400, batch_size=32 if len(tr) < 4000 else 256, shuffle=True, verbose=0, callbacks=[es])
    heldout = float(np.mean((model.predict(Xva, verbose=0) - Xva) ** 2))
    pca = PCA(n_components=min(4, d, len(tr) - 1), random_state=seed).fit(Xtr)
    pca_mse = float(np.mean((pca.inverse_transform(pca.transform(Xva)) - Xva) ** 2))
    encoder = tf.keras.Model(inp, z)
    Z = encoder.predict(X.astype("float32"), verbose=0, batch_size=1024).astype(float)
    return {"Z": Z, "encoder": encoder, "heldout_mse": heldout, "pca_heldout_mse": pca_mse, "epochs": int(len(hist.history["loss"])),
            "params": int(model.count_params()), "holdout_rows": int(len(va)), "train_rows": int(len(tr))}


def fit_segments(X, w, level, k_range, seed, fast=False):
    """Baseline against autoencoder; returns the chosen labelling and the honest comparison."""
    import numpy as np
    n_boot = 10 if fast else 25
    log("k-means on %d rows x %d features, k in %s" % (X.shape[0], X.shape[1], list(k_range)))
    base = kmeans_select(X, w, k_range, seed)
    bstab = stability(X, w, base["labels"], base["k"], seed, n_boot)
    log("baseline: k=%d, silhouette %.3f, stability %.2f" % (base["k"], base["silhouette"] or 0, bstab["overall"] or 0))
    compared = {
        "baseline": {"k": base["k"], "silhouette": base["silhouette"], "stability": bstab["overall"], "stability_by_segment": bstab["per_cluster"], "k_scores": base["scores"], "relaxed_size": bool(base.get("relaxed"))},
        "autoencoder": None, "chosen": "baseline", "reason": "", "fallback": None,
        "rule": "The autoencoder embedding is used only when its bootstrap stability beats the baseline by at least %.2f and its silhouette in the original standardised space is not more than %.2f lower." % (STAB_MARGIN, SIL_MARGIN),
        "margins": {"stability": STAB_MARGIN, "silhouette": SIL_MARGIN}, "resamples": n_boot,
    }
    chosen = {"kind": "baseline", "labels": base["labels"], "k": base["k"], "centers": base["centers"], "space": X, "encoder": None, "emb_stats": None,
              "silhouette": base["silhouette"], "stability": bstab}
    need = AE_MIN_ROWS.get(level, 300)
    ok, why = tf_available()
    if X.shape[0] < need:
        compared["fallback"] = "The autoencoder was not trained: %d rows, below the %d it needs at this level. The k-means baseline is used." % (X.shape[0], need)
    elif not ok:
        compared["fallback"] = "%s. The k-means baseline is used." % why
    else:
        try:
            log("training the autoencoder (%d -> 16 -> 4 -> 16 -> %d), 20%% of rows held out" % (X.shape[1], X.shape[1]))
            ae = autoencoder(X, seed, fast)
            Z = ae["Z"]
            mu, sd = Z.mean(axis=0), Z.std(axis=0)
            sd = np.where(sd > 1e-9, sd, 1.0)
            Zs = (Z - mu) / sd
            emb = kmeans_select(Zs, w, k_range, seed, score_X=X)
            estab = stability(Zs, w, emb["labels"], emb["k"], seed, n_boot)
            compared["autoencoder"] = {
                "k": emb["k"], "silhouette": emb["silhouette"], "silhouette_embedding": emb.get("silhouette_embedding"), "stability": estab["overall"],
                "stability_by_segment": estab["per_cluster"], "heldout_mse": ae["heldout_mse"], "pca_heldout_mse": ae["pca_heldout_mse"], "epochs": ae["epochs"],
                "params": ae["params"], "holdout_rows": ae["holdout_rows"], "train_rows": ae["train_rows"], "architecture": "%d-16-4-16-%d dense, ReLU, Adam, early stopping" % (X.shape[1], X.shape[1]),
            }
            log("autoencoder: k=%d, silhouette %.3f (original space), stability %.2f, held-out MSE %.3f against PCA %.3f" % (
                emb["k"], emb["silhouette"] or 0, estab["overall"] or 0, ae["heldout_mse"], ae["pca_heldout_mse"]))
            wins = (estab["overall"] is not None and bstab["overall"] is not None and estab["overall"] >= bstab["overall"] + STAB_MARGIN
                    and emb["silhouette"] is not None and base["silhouette"] is not None and emb["silhouette"] >= base["silhouette"] - SIL_MARGIN)
            if wins:
                compared["chosen"] = "autoencoder"
                compared["reason"] = "The embedding is more stable than the baseline and its silhouette is within the margin, so the embedding is used."
                chosen = {"kind": "autoencoder", "labels": emb["labels"], "k": emb["k"], "centers": emb["centers"], "space": Zs, "encoder": ae["encoder"],
                          "emb_stats": {"mu": mu.tolist(), "sd": sd.tolist()}, "silhouette": emb["silhouette"], "stability": estab}
            else:
                compared["reason"] = "The embedding did not beat the baseline on stability by the margin, or lost too much silhouette, so the k-means baseline is used."
        except Exception as e:
            compared["fallback"] = "The autoencoder could not be trained (%s). The k-means baseline is used." % (str(e)[:160] or type(e).__name__)
    if not compared["reason"]:
        compared["reason"] = compared["fallback"] or "The k-means baseline is used."
    return chosen, compared


def assign(X, chosen_kind, centers, encoder=None, emb_stats=None):
    """Nearest fitted centre for new rows (in the embedding when that was chosen)."""
    import numpy as np
    S = X
    if chosen_kind == "autoencoder":
        Z = encoder.predict(X.astype("float32"), verbose=0, batch_size=1024).astype(float)
        S = (Z - np.array(emb_stats["mu"])) / np.array(emb_stats["sd"])
    C = np.asarray(centers, dtype=float)
    d = ((S[:, None, :] - C[None, :, :]) ** 2).sum(axis=2)
    return d.argmin(axis=1)
