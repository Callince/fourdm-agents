"""Which users convert, and what marks them out: a gradient-boosted classifier on GA4 user features.

Method actually used: scikit-learn HistGradientBoostingClassifier, with PERMUTATION importance on a held-out quarter of the
users for the drivers (lightgbm and SHAP, named in the product document, are not installed — this is said in the output).
Minimum-data rule: about 1,000 converting users. Below it nothing is fitted and the count is reported.
"""
MIN_CONVERTERS = 1000
MINIMUM_RULE = "about 1,000 converting users"
METHOD = "scikit-learn HistGradientBoostingClassifier; drivers by permutation importance on a 25% hold-out (SHAP is not installed, so it is not used)"
NUMERIC = ["sessions", "engaged_sessions", "engagement_seconds", "pages", "days_active"]
CATEGORICAL = ["device", "city", "first_source_medium"]


def fit(users, min_converters=MIN_CONVERTERS, seed=11, max_rows=200000):
    """users: DataFrame of ga4_users rows → {status, converters, auc, drivers[], method, minimum_rule, note}."""
    import numpy as np
    from pam.util import log
    y = users["converted"].astype(str).str.lower().isin(["true", "t", "1"]).to_numpy()
    n_conv = int(y.sum())
    base = {"method": METHOD, "minimum_rule": MINIMUM_RULE, "converters": n_conv, "users": int(len(users)), "auc": None, "drivers": []}
    if n_conv < min_converters:
        base.update(status="below_minimum", fallback="No model. The segment sizes and the tier mix (computed directly) stand in for it.",
                    note="%d converting users in the user-level data — below the minimum of %s, so no conversion-driver model was fitted." % (n_conv, MINIMUM_RULE))
        return base
    if len(users) - n_conv < 50:
        base.update(status="below_minimum", fallback="No model.", note="Almost every user row is a converter — there is no contrast to learn from.")
        return base
    from sklearn.ensemble import HistGradientBoostingClassifier
    from sklearn.inspection import permutation_importance
    from sklearn.metrics import roc_auc_score
    from sklearn.model_selection import train_test_split
    import pandas as pd
    u = users
    if len(u) > max_rows:  # keep every converter, sample the rest (deterministic)
        rng = np.random.default_rng(seed)
        keep = y | (rng.random(len(u)) < (max_rows - n_conv) / float(max(1, len(u) - n_conv)))
        u, y = u[keep], y[keep]
    x = pd.DataFrame(index=u.index)
    for c in NUMERIC:
        x[c] = u[c].astype(float) if c in u else 0.0
    with np.errstate(divide="ignore", invalid="ignore"):
        x["engaged_share"] = np.where(x["sessions"] > 0, x["engaged_sessions"] / x["sessions"], 0.0)
        x["seconds_per_session"] = np.where(x["sessions"] > 0, x["engagement_seconds"] / x["sessions"], 0.0)
        x["pages_per_session"] = np.where(x["sessions"] > 0, x["pages"] / x["sessions"], 0.0)
    cats = []
    for c in CATEGORICAL:
        if c in u and u[c].astype(str).str.len().gt(0).any():
            v = u[c].astype(str).fillna("")
            top = v.value_counts().index[:20]
            x[c] = pd.Categorical(v.where(v.isin(top), "(other)")).codes.astype(float)
            cats.append(c)
    cols = list(x.columns)
    xtr, xte, ytr, yte = train_test_split(x.to_numpy(dtype=float), y, test_size=0.25, random_state=seed, stratify=y)
    model = HistGradientBoostingClassifier(max_iter=120, learning_rate=0.08, max_leaf_nodes=15, l2_regularization=1.0, random_state=seed,
                                           categorical_features=[cols.index(c) for c in cats] or None)
    model.fit(xtr, ytr)
    p = model.predict_proba(xte)[:, 1]
    auc = float(roc_auc_score(yte, p))
    pi = permutation_importance(model, xte, yte, scoring="roc_auc", n_repeats=5, random_state=seed)
    drivers = []
    for i, c in enumerate(cols):
        imp = float(pi.importances_mean[i])
        if c in cats:
            direction = "varies by value"
        else:
            col = xte[:, i]
            r = np.corrcoef(np.argsort(np.argsort(col)), np.argsort(np.argsort(p)))[0, 1] if np.ptp(col) > 0 else 0.0
            direction = "higher → more likely" if r > 0.05 else ("higher → less likely" if r < -0.05 else "no clear direction")
        drivers.append({"feature": c, "direction": direction, "importance": imp, "importance_sd": float(pi.importances_std[i])})
    drivers.sort(key=lambda d: -d["importance"])
    log("lookalike: fitted on %d users (%d converters), hold-out AUC %.3f" % (len(u), n_conv, auc))
    base.update(status="ready", auc=auc, drivers=drivers[:10], fallback=None, holdout_users=int(len(yte)),
                note="Hold-out AUC on a quarter of the users kept out of training. Importance = the drop in AUC when the feature is shuffled (permutation importance) — "
                     "it ranks what the model leans on; it is not a causal effect. Key events are left out of the features because they are the outcome.")
    return base


def run(inp):
    import os
    import pandas as pd
    path = inp["users_csv"]
    try:
        users = pd.read_csv(path, keep_default_na=False, na_values=[""])
    finally:
        if inp.get("delete", True):
            try:
                os.remove(path)
            except Exception:
                pass
    return fit(users, int(inp.get("min_converters", MIN_CONVERTERS)))


COMMANDS = {"lookalike_fit": run}
