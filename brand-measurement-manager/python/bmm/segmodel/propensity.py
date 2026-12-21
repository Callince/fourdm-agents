"""Propensity to reach a key event.

Rows are visit-cell-days (n sessions, k of them with a key event) or users (n = 1, k = converted). Each row is
expanded into a positive and a negative example weighted by k and n - k, so the models see every session.
Three models are compared on a time-split holdout (the last quarter of the days): a logistic regression baseline,
gradient boosting (scikit-learn HistGradientBoostingClassifier) and a small Keras MLP. The model is shown only when
its holdout AUC is at least 0.70; a challenger replaces the logistic baseline only when it beats it.
"""
import os
from bmm.util import log, safe_div
from .fmt import fmt_pct

AUC_MIN = 0.70
BEAT_BY = 0.005
MIN_POS_TRAIN, MIN_POS_HOLD = 200, 50
LABELS = {
    "page_type": "Landing page type", "channel_group": "Channel", "device": "Device", "city": "City", "weekday": "Day of week", "paid": "Paid traffic",
    "new_share": "New-visitor share", "engaged_rate": "Engaged-session rate", "views_per_session": "Pages per session", "secs_per_session": "Engagement time per session",
    "sessions": "Sessions per user", "days_active": "Days active", "city_tier": "City tier",
}


def rows_from_daily(df, pages=None):
    """Daily GA4 rows -> cell-day rows for the propensity model (date, n, k, features)."""
    import numpy as np
    import pandas as pd
    from .features import channel_group, page_type_of, PAID_CHANNELS, PAID_RE
    d = df.copy()
    for c in ("landing_page", "channel", "source_medium", "device", "city"):
        d[c] = d[c].fillna("").astype(str) if c in d.columns else ""
    d["page_type"] = d["landing_page"].map({p: page_type_of(p, pages) for p in d["landing_page"].unique()})
    cg = {(c, sm): channel_group(c, sm) for c, sm in set(zip(d["channel"], d["source_medium"]))}
    d["channel_group"] = [cg[(c, sm)] for c, sm in zip(d["channel"], d["source_medium"])]
    d["paid"] = [1.0 if (c in PAID_CHANNELS or PAID_RE.search(sm or "")) else 0.0 for c, sm in zip(d["channel"], d["source_medium"])]
    g = d.groupby(["date", "page_type", "channel_group", "device", "city", "paid"], as_index=False)[["sessions", "engaged_sessions", "users", "new_users", "views", "key_events", "engagement_seconds"]].sum()
    g = g[g["sessions"] > 0].reset_index(drop=True)
    s = g["sessions"].to_numpy(float)
    out = pd.DataFrame({
        "date": g["date"].astype(str), "n": s, "k": np.minimum(g["key_events"].to_numpy(float), s),
        "page_type": g["page_type"], "channel_group": g["channel_group"], "device": g["device"], "city": g["city"],
        "weekday": pd.to_datetime(g["date"]).dt.day_name().str[:3], "paid": g["paid"],
        "new_share": np.clip(np.where(g["users"] > 0, g["new_users"] / g["users"].replace(0, np.nan), 0.5), 0, 1),
        "engaged_rate": np.clip(g["engaged_sessions"] / s, 0, 1), "views_per_session": g["views"] / s, "secs_per_session": g["engagement_seconds"] / s,
    })
    return out


def _auc(y, p, w):
    from sklearn.metrics import roc_auc_score
    try:
        return float(roc_auc_score(y, p, sample_weight=w))
    except Exception:
        return None


def _brier(y, p, w):
    import numpy as np
    return float(np.sum(w * (p - y) ** 2) / np.sum(w)) if np.sum(w) > 0 else None


def _expand(n, k):
    """Row weights for the positive and the negative copy of each row."""
    import numpy as np
    k = np.clip(k, 0, n)
    return k, n - k


def fit_propensity(rows, seed=7, fast=False, use_tf=True, unit="sessions"):
    import numpy as np
    import pandas as pd
    from sklearn.compose import ColumnTransformer
    from sklearn.preprocessing import OneHotEncoder, StandardScaler
    from sklearn.linear_model import LogisticRegression
    from sklearn.ensemble import HistGradientBoostingClassifier
    gates = {"auc_min": AUC_MIN, "beat_baseline_by": BEAT_BY, "min_positives_train": MIN_POS_TRAIN, "min_positives_holdout": MIN_POS_HOLD}
    none = {"shown": False, "status": "none", "chosen": None, "gates": gates, "auc": {}, "brier": {}, "calibration": [], "drivers": [], "unit": unit}
    df = rows.copy()
    if "n" not in df.columns:
        df["n"] = 1.0
    df["n"] = pd.to_numeric(df["n"], errors="coerce").fillna(0.0)
    df["k"] = np.clip(pd.to_numeric(df["k"], errors="coerce").fillna(0.0), 0, df["n"])
    df = df[df["n"] > 0].reset_index(drop=True)
    feats = [c for c in df.columns if c not in ("date", "n", "k")]
    cat = [c for c in feats if df[c].dtype == object]
    num = [c for c in feats if c not in cat]
    for c in num:
        df[c] = pd.to_numeric(df[c], errors="coerce").fillna(0.0)
    for c in cat:
        df[c] = df[c].fillna("").astype(str)
    if not feats or len(df) < 50:
        return dict(none, reason="Not enough rows for a propensity model (%d rows)." % len(df), method="No model: too little data.")
    # the holdout: the last quarter of the days; without dates, a seeded random quarter of the rows
    if "date" in df.columns and df["date"].nunique() >= 8:
        days = sorted(df["date"].astype(str).unique())
        cut = days[int(len(days) * 0.75)]
        hold = (df["date"].astype(str) >= cut).to_numpy()
        split = {"kind": "time", "train_to": days[int(len(days) * 0.75) - 1], "holdout_from": cut, "holdout_to": days[-1]}
    else:
        hold = np.zeros(len(df), dtype=bool)
        hold[np.random.default_rng(seed).permutation(len(df))[: max(1, len(df) // 4)]] = True
        split = {"kind": "random", "note": "No dates on these rows, so the holdout is a random quarter of them."}
    tr, ho = df[~hold].reset_index(drop=True), df[hold].reset_index(drop=True)
    if fast and len(tr) > 20000:
        tr = tr.sample(n=20000, random_state=seed).reset_index(drop=True)
    pos_tr, pos_ho = float(tr["k"].sum()), float(ho["k"].sum())
    base_rate = safe_div(float(df["k"].sum()), float(df["n"].sum()))
    split.update({"train_rows": int(len(tr)), "holdout_rows": int(len(ho)), "train_positives": pos_tr, "holdout_positives": pos_ho,
                  "train_n": float(tr["n"].sum()), "holdout_n": float(ho["n"].sum())})
    if pos_tr < MIN_POS_TRAIN or pos_ho < MIN_POS_HOLD or float(ho["n"].sum() - pos_ho) < MIN_POS_HOLD:
        return dict(none, holdout=split, base_rate=base_rate, method="No model: too few key events to train and test one.",
                    reason="Too little data for a propensity model: %d key events to train on and %d to test on; it needs %d and %d." % (pos_tr, pos_ho, MIN_POS_TRAIN, MIN_POS_HOLD))

    def stack(d):
        kp, kn = _expand(d["n"].to_numpy(float), d["k"].to_numpy(float))
        X2 = pd.concat([d[feats], d[feats]], ignore_index=True)
        y = np.concatenate([np.ones(len(d)), np.zeros(len(d))])
        w = np.concatenate([kp, kn])
        m = w > 0
        return X2[m].reset_index(drop=True), y[m], w[m]

    Xtr, ytr, wtr = stack(tr)
    Xho, yho, who = stack(ho)
    pre = ColumnTransformer([("cat", OneHotEncoder(handle_unknown="ignore", min_frequency=0.005, sparse_output=False), cat), ("num", StandardScaler(), num)])
    Ptr = pre.fit_transform(Xtr)
    wn = wtr / wtr.mean()
    preds, models = {}, {}
    log("propensity: %d training rows (%s %s), %d holdout rows" % (len(tr), "{:,}".format(int(tr["n"].sum())), unit, len(ho)))
    lr = LogisticRegression(max_iter=400, C=1.0).fit(Ptr, ytr, sample_weight=wn)
    models["logistic"] = lambda X: lr.predict_proba(pre.transform(X))[:, 1]
    gb = HistGradientBoostingClassifier(max_iter=120 if fast else 200, learning_rate=0.08, max_leaf_nodes=15, l2_regularization=1.0, random_state=seed).fit(Ptr, ytr, sample_weight=wn)
    models["gbm"] = lambda X: gb.predict_proba(pre.transform(X))[:, 1]
    notes = []
    if use_tf and os.environ.get("BMM_NO_TF") != "1":
        try:
            from .cluster import quiet_tf
            tf = quiet_tf()
            tf.keras.utils.set_random_seed(int(seed))
            try:
                tf.config.experimental.enable_op_determinism()
            except Exception:
                pass
            d = Ptr.shape[1]
            net = tf.keras.Sequential([tf.keras.Input(shape=(d,)), tf.keras.layers.Dense(16, activation="relu"), tf.keras.layers.Dense(8, activation="relu"), tf.keras.layers.Dense(1, activation="sigmoid")])
            net.compile(optimizer=tf.keras.optimizers.Adam(0.01), loss="binary_crossentropy")
            # validation for early stopping is carved from the training days, never from the holdout
            rng = np.random.default_rng(seed + 5)
            perm = rng.permutation(len(Ptr))
            nv = max(10, len(perm) // 5)
            vi, ti = perm[:nv], perm[nv:]
            net.fit(Ptr[ti].astype("float32"), ytr[ti], sample_weight=wn[ti], validation_data=(Ptr[vi].astype("float32"), ytr[vi], wn[vi]),
                    epochs=25 if fast else 60, batch_size=256, verbose=0, callbacks=[tf.keras.callbacks.EarlyStopping(patience=5, restore_best_weights=True)])
            models["mlp"] = lambda X: net.predict(pre.transform(X).astype("float32"), verbose=0, batch_size=4096).ravel()
            notes.append("Keras MLP: %d-16-8-1, %d parameters." % (d, net.count_params()))
        except Exception as e:
            notes.append("The Keras MLP was not trained (%s)." % (str(e)[:120] or type(e).__name__))
    else:
        notes.append("The Keras MLP was not trained (TensorFlow is switched off for this run).")
    auc, brier = {}, {}
    for name, f in models.items():
        p = np.clip(f(Xho), 1e-6, 1 - 1e-6)
        preds[name] = p
        auc[name], brier[name] = _auc(yho, p, who), _brier(yho, p, who)
    hold_rate = float(np.sum(who * yho) / np.sum(who))
    brier["base_rate"] = _brier(yho, np.full(len(yho), float(np.sum(wtr * ytr) / np.sum(wtr))), who)
    log("propensity holdout AUC: " + ", ".join("%s %.3f" % (k, v) for k, v in auc.items() if v is not None))
    challengers = [m for m in ("gbm", "mlp") if auc.get(m) is not None]
    best = max(challengers, key=lambda m: auc[m]) if challengers else None
    b_auc = auc.get("logistic") or 0.0
    beats = best is not None and auc[best] >= b_auc + BEAT_BY and (brier[best] is None or brier["logistic"] is None or brier[best] <= brier["logistic"] * 1.02)
    chosen = best if beats else "logistic"
    c_auc = auc.get(chosen)
    names = {"logistic": "logistic regression (the baseline)", "gbm": "gradient boosting (HistGradientBoostingClassifier)", "mlp": "a small Keras MLP"}
    res = dict(none, auc=auc, brier=brier, holdout=split, base_rate=base_rate, holdout_rate=hold_rate, notes=notes, chosen=chosen, beats_baseline=bool(beats))
    summary = "holdout AUC %s; logistic baseline %s" % ("%.2f" % c_auc if c_auc is not None else "n/a", "%.2f" % b_auc)
    if c_auc is None or c_auc < AUC_MIN:
        res.update({"reason": "Not enough signal for a propensity model: the best holdout AUC is %.2f, below the %.2f it needs to be shown." % (max([v for v in auc.values() if v is not None] or [0]), AUC_MIN),
                    "method": "No model shown (%s; %s split)." % (summary, split["kind"])})
        return res
    p = preds[chosen]
    # calibration: ten bins of equal weight by predicted probability
    order = np.argsort(p, kind="stable")
    cw = np.cumsum(who[order])
    edges = np.searchsorted(cw, np.linspace(0, cw[-1], 11)[1:-1])
    cal = []
    for i, idx in enumerate(np.split(order, edges)):
        if not len(idx):
            continue
        ww = who[idx]
        cal.append({"decile": i + 1, "predicted": float(np.sum(ww * p[idx]) / ww.sum()), "observed": float(np.sum(ww * yho[idx]) / ww.sum()), "n": float(ww.sum())})
    top = cal[-1] if cal else None
    # permutation importance on the holdout, on the original columns (five shuffles each)
    rng = np.random.default_rng(seed + 9)
    f = models[chosen]
    drivers = []
    for c in feats:
        drops = []
        for _ in range(3 if fast else 5):
            Xp = Xho.copy()
            Xp[c] = Xp[c].to_numpy()[rng.permutation(len(Xp))]
            a = _auc(yho, f(Xp), who)
            if a is not None:
                drops.append(c_auc - a)
        if drops:
            drivers.append({"feature": c, "label": LABELS.get(c, c.replace("_", " ").capitalize()), "importance": float(np.mean(drops))})
    drivers.sort(key=lambda d: -d["importance"])
    res.update({
        "shown": True, "status": "model" if beats else "baseline", "calibration": cal, "drivers": [d for d in drivers if d["importance"] > 0.001][:8],
        "top_decile": {"rate": top["observed"], "lift": safe_div(top["observed"], hold_rate), "display": fmt_pct(top["observed"], 2)} if top else None,
        "method": "%s, %s split, %s (Brier %.4f against %.4f for the base rate). Drivers by permutation importance on the holdout." % (
            names[chosen][0].upper() + names[chosen][1:], split["kind"], summary, brier[chosen], brier["base_rate"] or 0),
        "reason": ("The %s beats the logistic baseline on the holdout." % names[chosen]) if beats else "No challenger beat the logistic baseline by %.3f AUC, so the baseline is shown." % BEAT_BY,
    })
    return res
