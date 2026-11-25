"""leads_train — the scikit-learn pipeline, built so the reported accuracy can be trusted.

The rules this file keeps:
  * the held-out test split is created first and evaluated exactly once, at the very end (evaluate_holdout);
  * every choice — which columns are leaks, which model, which hyper-parameters, calibration, the decision
    threshold — is made by select_and_fit(), which receives TRAINING rows only;
  * preprocessing (imputation, scaling, rare-level grouping, one-hot) is inside the pipeline, so it is re-fitted
    in every cross-validation fold;
  * plain accuracy is always returned next to the majority-class baseline and a bootstrap confidence interval;
  * status is "ready" only when held-out accuracy ≥ the target (and above the baseline); otherwise
    "below_target" with a diagnosis computed from the data.
"""
import json
import os
import platform
import time

from pcm.util import log
from .common import VERSION, best_created_col, clean_series, infer_kinds, parse_dates

MIN_LABELLED = 100
MIN_MINORITY = 20
STEPS = 12

LABELS = {
    "logistic_regression": "Logistic regression",
    "random_forest": "Random forest",
    "extra_trees": "Extra trees",
    "hist_gradient_boosting": "Hist gradient boosting",
    "soft_voting_ensemble": "Soft-voting ensemble",
}


def step(i, msg):
    log("[%d/%d] %s" % (i, STEPS, msg))


def read_csv(path):
    import pandas as pd
    df = pd.read_csv(path, dtype=str, keep_default_na=False)
    for c in df.columns:
        df[c] = clean_series(df[c])
    return df


def _norm(v):
    return str(v).strip().casefold()


def build_target(df, target, positive, negative=None, open_values=None):
    """→ (labelled DataFrame without the target, y, report). Rows whose outcome is open/unknown are excluded."""
    import numpy as np
    from .ingest import classify_value
    if target not in df.columns:
        raise ValueError("Outcome column %r is not in the dataset (columns: %s)." % (target, ", ".join(df.columns[:30])))
    pos = set(_norm(v) for v in (positive or []))
    if not pos:
        raise ValueError("Choose at least one value of %r that means the lead was qualified." % target)
    neg = set(_norm(v) for v in (negative or []))
    opn = set(_norm(v) for v in (open_values or []))
    s = df[target]
    norm = s.map(lambda v: None if v is None else _norm(v))
    cls = {}
    for v in s.dropna().unique():
        nv = _norm(v)
        if nv in pos:
            cls[nv] = "positive"
        elif neg:
            cls[nv] = "negative" if nv in neg else "open"
        elif opn:
            cls[nv] = "open" if nv in opn else "negative"
        else:
            cls[nv] = "open" if classify_value(v) == "open" else "negative"
    role = norm.map(lambda v: "missing" if v is None else cls.get(v, "open"))
    keep = role.isin(["positive", "negative"]).to_numpy()
    y = (role[keep] == "positive").astype(int).to_numpy()
    vc = s.astype(object).where(s.notna(), None).map(lambda v: "(blank)" if v is None else str(v)).value_counts()
    values = [{"value": str(v), "count": int(c), "role": ("missing" if v == "(blank)" else cls.get(_norm(v), "open"))} for v, c in vc.items()]
    rep = {
        "column": target,
        "values": values,
        "positive_values": [v["value"] for v in values if v["role"] == "positive"],
        "negative_values": [v["value"] for v in values if v["role"] == "negative"],
        "excluded_values": [v for v in values if v["role"] in ("open", "missing")],
        "n_positive": int(y.sum()), "n_negative": int(len(y) - y.sum()),
        "n_excluded": int((~keep).sum()), "n_total": int(len(df)),
        "positive_rate": float(np.mean(y)) if len(y) else None,
        "negative_rule": "the values you marked negative" if neg else ("every value not marked positive or open" if opn else "every value that is not positive and does not look like an open/in-progress state"),
    }
    X = df.loc[keep].drop(columns=[target]).reset_index(drop=True)
    return X, y, rep


def split_train_test(X, y, kinds, seed=42, test_size=0.2, mode="auto"):
    """→ (X_train, y_train, X_test, y_test, info). Time-based when a lead-creation date exists (train on the
    past, test on the most recent leads — how the model will really be used); stratified random otherwise."""
    import numpy as np
    from sklearn.model_selection import train_test_split
    n = len(y)
    info = {"test_size": test_size, "method": None, "date_column": None, "reason": None}
    col = best_created_col(X, kinds) if mode in ("auto", "time") else None
    if col:
        dt, _ = parse_dates(X[col])
        order = np.argsort(dt.fillna(dt.min()).to_numpy(), kind="stable")
        n_test = max(1, int(round(n * test_size)))
        tr, te = order[:-n_test], order[-n_test:]
        ok = len(np.unique(y[te])) == 2 and len(np.unique(y[tr])) == 2 and min(np.bincount(y[te], minlength=2)) >= 5
        if ok:
            dtr, dte = dt.iloc[tr].dropna(), dt.iloc[te].dropna()
            info.update({"method": "time", "date_column": col,
                         "train_range": {"from": str(dtr.min().date()), "to": str(dtr.max().date())} if len(dtr) else None,
                         "test_range": {"from": str(dte.min().date()), "to": str(dte.max().date())} if len(dte) else None,
                         "reason": "A lead-creation date (%s) exists, so the model is trained on the older %d%% and tested on the most recent %d%% — the same direction it will be used in." % (col, round(100 * (1 - test_size)), round(100 * test_size))})
            return X.iloc[tr].reset_index(drop=True), y[tr], X.iloc[te].reset_index(drop=True), y[te], info
        info["reason"] = "A time-based split on %s would leave too few leads of one outcome in the most recent %d%%, so a stratified random split was used instead." % (col, round(100 * test_size))
    idx = np.arange(n)
    tr, te = train_test_split(idx, test_size=test_size, random_state=seed, stratify=y)
    info["method"] = "stratified_random"
    if not info["reason"]:
        info["reason"] = "No usable lead-creation date column, so a stratified random %d/%d split was used (both parts keep the same share of qualified leads)." % (round(100 * (1 - test_size)), round(100 * test_size))
    return X.iloc[tr].reset_index(drop=True), y[tr], X.iloc[te].reset_index(drop=True), y[te], info


# ───────────────────────── model selection — TRAINING DATA ONLY ─────────────────────────

def base_models(seed, n_estimators):
    from sklearn.ensemble import ExtraTreesClassifier, HistGradientBoostingClassifier, RandomForestClassifier
    from sklearn.linear_model import LogisticRegression
    return {
        "logistic_regression": LogisticRegression(C=1.0, max_iter=3000),
        "random_forest": RandomForestClassifier(n_estimators=n_estimators, min_samples_leaf=2, n_jobs=-1, random_state=seed),
        "extra_trees": ExtraTreesClassifier(n_estimators=n_estimators, min_samples_leaf=2, n_jobs=-1, random_state=seed),
        "hist_gradient_boosting": HistGradientBoostingClassifier(max_iter=200, learning_rate=0.08, early_stopping=False, random_state=seed),
    }


SEARCH = {
    "logistic_regression": {"clf__C": [0.03, 0.1, 0.3, 1.0, 3.0, 10.0], "clf__class_weight": [None, "balanced"]},
    "random_forest": {"clf__max_depth": [None, 8, 14, 20], "clf__min_samples_leaf": [1, 2, 4, 8], "clf__max_features": ["sqrt", 0.3, 0.5]},
    "extra_trees": {"clf__max_depth": [None, 8, 14, 20], "clf__min_samples_leaf": [1, 2, 4, 8], "clf__max_features": ["sqrt", 0.3, 0.5]},
    "hist_gradient_boosting": {"clf__learning_rate": [0.03, 0.06, 0.1], "clf__max_leaf_nodes": [15, 31, 63], "clf__min_samples_leaf": [10, 20, 40],
                               "clf__l2_regularization": [0.0, 0.1, 1.0], "clf__max_iter": [150, 300]},
}


def make_pipe(model, n_rows):
    from sklearn.pipeline import Pipeline
    from .features import make_preprocessor
    return Pipeline([("prep", make_preprocessor(n_rows)), ("clf", model)])


def cv_scores(pipe, F, y, skf):
    """Out-of-fold predictions on the training part → scores at the neutral 0.5 threshold."""
    import numpy as np
    from sklearn.base import clone
    from sklearn.metrics import accuracy_score, balanced_accuracy_score, f1_score, roc_auc_score
    t0 = time.time()
    oof = np.zeros(len(y))
    fold_acc = []
    for tr, va in skf.split(F, y):
        m = clone(pipe).fit(F.iloc[tr], y[tr])
        p = m.predict_proba(F.iloc[va])[:, 1]
        oof[va] = p
        fold_acc.append(float(accuracy_score(y[va], (p >= 0.5).astype(int))))
    pred = (oof >= 0.5).astype(int)
    return {"cv_accuracy": float(accuracy_score(y, pred)), "cv_accuracy_std": float(np.std(fold_acc)), "cv_balanced_accuracy": float(balanced_accuracy_score(y, pred)),
            "cv_f1": float(f1_score(y, pred, zero_division=0)), "cv_roc_auc": float(roc_auc_score(y, oof)), "fit_seconds": round(time.time() - t0, 2)}, oof


def choose_threshold(y, p, objective="accuracy"):
    import numpy as np
    from sklearn.metrics import accuracy_score, balanced_accuracy_score, f1_score
    fn = {"accuracy": accuracy_score, "balanced_accuracy": balanced_accuracy_score, "f1": lambda a, b: f1_score(a, b, zero_division=0)}.get(objective, accuracy_score)
    grid = np.round(np.arange(0.05, 0.951, 0.01), 2)
    scores = np.array([fn(y, (p >= t).astype(int)) for t in grid])
    best = scores.max()
    ties = grid[scores >= best - 1e-12]
    t = float(ties[np.argmin(np.abs(ties - 0.5))])
    curve = [{"threshold": float(g), "score": float(s)} for g, s in zip(grid[::3], scores[::3])]
    return t, float(best), curve


def select_and_fit(F, y, seed=42, cv_folds=5, n_estimators=300, search_iter=6, threshold_objective="accuracy", step0=6):
    """Everything that is *chosen* is chosen here, from training rows only. Never pass held-out rows to this function."""
    import numpy as np
    from sklearn.base import clone
    from sklearn.calibration import CalibratedClassifierCV
    from sklearn.ensemble import VotingClassifier
    from sklearn.model_selection import RandomizedSearchCV, StratifiedKFold, cross_val_predict

    n = len(y)
    folds = int(max(2, min(cv_folds, np.bincount(y).min())))
    skf = StratifiedKFold(folds, shuffle=True, random_state=seed)
    models = base_models(seed, n_estimators)
    cands, pipes = [], {}

    step(step0, "Comparing %d candidate models with %d-fold cross-validation on the training rows" % (len(models) + 1, folds))
    for name, model in models.items():
        pipe = make_pipe(model, n)
        sc, _ = cv_scores(pipe, F, y, skf)
        pipes[name] = pipe
        cands.append(dict(name=name, label=LABELS[name], stage="default", params={}, **sc))
        log("    %-24s CV accuracy %.4f ± %.4f · ROC-AUC %.4f" % (LABELS[name], sc["cv_accuracy"], sc["cv_accuracy_std"], sc["cv_roc_auc"]))

    rank = lambda c: (round(c["cv_accuracy"], 4), round(c["cv_roc_auc"], 4))
    top = sorted(cands, key=rank, reverse=True)

    step(step0 + 1, "Light hyper-parameter search on the best two (%s, %s)" % (top[0]["label"], top[1]["label"]))
    tuned_models = {}
    if search_iter > 0:
        inner = StratifiedKFold(int(max(2, min(3, np.bincount(y).min()))), shuffle=True, random_state=seed + 1)
        for c in top[:2]:
            name = c["name"]
            space = SEARCH[name]
            total = 1
            for v in space.values():
                total *= len(v)
            rs = RandomizedSearchCV(make_pipe(clone(models[name]), n), space, n_iter=min(search_iter, total), cv=inner, scoring="accuracy", random_state=seed, n_jobs=1, refit=False)
            rs.fit(F, y)
            params = rs.best_params_
            pipe = make_pipe(clone(models[name]), n).set_params(**params)
            sc, _ = cv_scores(pipe, F, y, skf)
            clean = {k.replace("clf__", ""): v for k, v in params.items()}
            log("    %-24s tuned → CV accuracy %.4f (%s)" % (LABELS[name], sc["cv_accuracy"], ", ".join("%s=%s" % kv for kv in clean.items())))
            key = name + "__tuned"
            pipes[key] = pipe
            tuned_models[name] = pipe.named_steps["clf"]
            cands.append(dict(name=name, label=LABELS[name] + " (tuned)", stage="tuned", params=clean, **sc))

    # soft-voting ensemble of the three best base models (tuned settings where they exist)
    members = [(c["name"], clone(tuned_models.get(c["name"], models[c["name"]]))) for c in top[:3]]
    ens = make_pipe(VotingClassifier(estimators=members, voting="soft"), n)
    sc, _ = cv_scores(ens, F, y, skf)
    pipes["soft_voting_ensemble"] = ens
    cands.append(dict(name="soft_voting_ensemble", label=LABELS["soft_voting_ensemble"], stage="ensemble", params={"members": [m[0] for m in members]}, **sc))
    log("    %-24s CV accuracy %.4f · ROC-AUC %.4f" % (LABELS["soft_voting_ensemble"], sc["cv_accuracy"], sc["cv_roc_auc"]))

    best = sorted(cands, key=rank, reverse=True)[0]
    best_key = best["name"] + ("__tuned" if best["stage"] == "tuned" else "")
    best_pipe = pipes[best_key]
    for c in cands:
        c["selected"] = c is best
    log("    Selected: %s (CV accuracy %.4f)" % (best["label"], best["cv_accuracy"]))

    step(step0 + 2, "Calibrating probabilities and choosing the decision threshold on out-of-fold predictions")
    method = "isotonic" if n >= 1500 else "sigmoid"
    inner_cv = int(max(2, min(3, np.bincount(y).min())))
    cal = CalibratedClassifierCV(clone(best_pipe), method=method, cv=inner_cv, ensemble=False)
    oof = cross_val_predict(cal, F, y, cv=skf, method="predict_proba")[:, 1]
    thr, thr_score, thr_curve = choose_threshold(y, oof, threshold_objective)
    final = clone(cal).fit(F, y)
    log("    Threshold %.2f (out-of-fold %s %.4f) · calibration: %s" % (thr, threshold_objective, thr_score, method))
    return {"model": final, "uncalibrated": best_pipe, "threshold": thr, "threshold_objective": threshold_objective, "threshold_cv_score": thr_score,
            "threshold_curve": thr_curve, "calibration": method, "candidates": cands, "best": best, "oof": oof, "cv_folds": folds}


# ───────────────────────── held-out evaluation — called once ─────────────────────────

def _thin(points, k=60):
    if len(points) <= k:
        return points
    import numpy as np
    idx = np.unique(np.linspace(0, len(points) - 1, k).round().astype(int))
    return [points[i] for i in idx]


def evaluate_holdout(model, F_test, y_test, threshold, majority_class, seed=42):
    import numpy as np
    from sklearn.metrics import (accuracy_score, average_precision_score, balanced_accuracy_score, brier_score_loss, confusion_matrix, f1_score,
                                 precision_recall_curve, precision_score, recall_score, roc_auc_score, roc_curve)
    p = model.predict_proba(F_test)[:, 1]
    pred = (p >= threshold).astype(int)
    acc = float(accuracy_score(y_test, pred))
    tn, fp, fn, tp = [int(v) for v in confusion_matrix(y_test, pred, labels=[0, 1]).ravel()]
    two = len(np.unique(y_test)) == 2
    rng = np.random.default_rng(seed)
    n = len(y_test)
    correct = (pred == y_test).astype(float)
    boots = np.array([correct[rng.integers(0, n, n)].mean() for _ in range(2000)])
    base_acc = float(np.mean(y_test == majority_class))
    m = {
        "accuracy": acc,
        "balanced_accuracy": float(balanced_accuracy_score(y_test, pred)) if two else None,
        "precision": float(precision_score(y_test, pred, zero_division=0)) if (tp + fp) else None,
        "recall": float(recall_score(y_test, pred, zero_division=0)) if (tp + fn) else None,
        "specificity": (tn / float(tn + fp)) if (tn + fp) else None,
        "f1": float(f1_score(y_test, pred, zero_division=0)) if (tp + fp + fn) else None,
        "roc_auc": float(roc_auc_score(y_test, p)) if two else None,
        "pr_auc": float(average_precision_score(y_test, p)) if two else None,
        "brier": float(brier_score_loss(y_test, p)),
        "confusion": {"tn": tn, "fp": fp, "fn": fn, "tp": tp},
        "support": {"positive": int(y_test.sum()), "negative": int(n - y_test.sum()), "total": int(n)},
        "baseline": {"majority_class": "Qualified" if majority_class == 1 else "Not qualified", "accuracy": base_acc,
                     "note": "Accuracy of always predicting the commonest outcome in the training rows."},
        "lift_over_baseline": acc - base_acc,
        "ci": {"low": float(np.percentile(boots, 2.5)), "high": float(np.percentile(boots, 97.5)), "level": 0.95, "method": "bootstrap, 2,000 resamples of the held-out leads"},
        "errors": int(fp + fn),
        "threshold": threshold,
        "basis": "observed",
    }
    curves = {"roc": [], "pr": [], "calibration": []}
    if two:
        fpr, tpr, _ = roc_curve(y_test, p)
        curves["roc"] = _thin([{"fpr": float(a), "tpr": float(b)} for a, b in zip(fpr, tpr)])
        pr, rc, _ = precision_recall_curve(y_test, p)
        curves["pr"] = _thin([{"recall": float(b), "precision": float(a)} for a, b in zip(pr, rc)][::-1])
    edges = np.linspace(0, 1, 11)
    for lo, hi in zip(edges[:-1], edges[1:]):
        sel = (p >= lo) & ((p < hi) if hi < 1 else (p <= hi))
        if sel.sum():
            curves["calibration"].append({"bin": "%d–%d%%" % (round(lo * 100), round(hi * 100)), "predicted": float(p[sel].mean()), "observed": float(y_test[sel].mean()), "n": int(sel.sum())})
    m["curves"] = curves
    return m, p


def group_importance(model, F_test, y_test, threshold, groups, kinds, seed=42, repeats=5):
    """Permutation importance per ORIGINAL column: all the features derived from a column are shuffled together."""
    import numpy as np
    from sklearn.metrics import accuracy_score, roc_auc_score
    rng = np.random.default_rng(seed)
    p0 = model.predict_proba(F_test)[:, 1]
    acc0 = accuracy_score(y_test, (p0 >= threshold).astype(int))
    two = len(np.unique(y_test)) == 2
    auc0 = roc_auc_score(y_test, p0) if two else None
    out = []
    for col, feats in groups.items():
        da, du = [], []
        for _ in range(repeats):
            perm = rng.permutation(len(F_test))
            Fp = F_test.copy()
            Fp[feats] = F_test[feats].to_numpy()[perm]
            p = model.predict_proba(Fp)[:, 1]
            da.append(acc0 - accuracy_score(y_test, (p >= threshold).astype(int)))
            if two:
                du.append(auc0 - roc_auc_score(y_test, p))
        out.append({"feature": col, "type": (kinds.get(col) or {}).get("pii") or (kinds.get(col) or {}).get("type"), "derived": feats,
                    "accuracy_drop": float(np.mean(da)), "accuracy_drop_std": float(np.std(da)), "auc_drop": float(np.mean(du)) if du else None})
    out.sort(key=lambda r: (-(r["auc_drop"] if r["auc_drop"] is not None else r["accuracy_drop"]), -r["accuracy_drop"]))
    return out


def learning_curve_points(pipe, F, y, seed=42):
    """Cross-validated accuracy against training size — training rows only. Shows whether more data of the same kind would help."""
    import numpy as np
    from sklearn.model_selection import StratifiedKFold, learning_curve
    folds = int(max(2, min(4, np.bincount(y).min())))
    sizes = np.array([0.1, 0.2, 0.35, 0.5, 0.7, 1.0])
    try:
        ns, tr, va = learning_curve(pipe, F, y, train_sizes=sizes, cv=StratifiedKFold(folds, shuffle=True, random_state=seed), scoring="accuracy", n_jobs=1, shuffle=True, random_state=seed)
    except Exception as e:
        return {"points": [], "verdict": "unavailable", "note": "Learning curve could not be computed: %s" % e}
    pts = [{"n": int(n), "train_accuracy": float(a.mean()), "cv_accuracy": float(b.mean()), "cv_std": float(b.std())} for n, a, b in zip(ns, tr, va)]
    pts = [p for p in pts if p["cv_accuracy"] == p["cv_accuracy"]]
    res = {"points": pts, "verdict": "unavailable", "last_gain": None, "ceiling": None}
    if len(pts) >= 3:
        gain = pts[-1]["cv_accuracy"] - pts[-2]["cv_accuracy"]
        res["last_gain"] = gain
        res["verdict"] = "still_rising" if gain > 0.004 else ("plateau" if gain < 0.002 else "flattening")
        # inverse-power-law fit  acc(n) = a − b / sqrt(n): `a` is where the curve is heading with these columns
        x = np.array([1.0 / np.sqrt(p["n"]) for p in pts])
        yv = np.array([p["cv_accuracy"] for p in pts])
        A = np.vstack([np.ones_like(x), -x]).T
        (a, b), _, _, _ = np.linalg.lstsq(A, yv, rcond=None)
        if b > 0 and 0 < a <= 1.0:
            res["ceiling"] = {"accuracy": float(min(a, 1.0)), "basis": "estimated", "method": "least-squares fit of accuracy = a − b/√n to the cross-validated points; a is the level the curve approaches with unlimited rows of the same kind"}
    return res


# ───────────────────────── diagnosis ─────────────────────────

def diagnose(ctx):
    """What is limiting accuracy, from the numbers — and what data would raise it."""
    import numpy as np
    m, target_acc = ctx["metrics"], ctx["target_accuracy"]
    out = []
    n_tr, n_te = ctx["n_train"], ctx["n_test"]
    acc, lo, hi = m["accuracy"], m["ci"]["low"], m["ci"]["high"]
    allowed = int(np.floor((1 - target_acc) * n_te + 1e-9))

    # rows
    lc = ctx["learning_curve"]
    ceil = (lc.get("ceiling") or {}).get("accuracy")
    if n_tr < 1000:
        sev = "high"
        finding = "Only %s leads with a known outcome were available for training (%s held out). At this size the estimate itself is loose: the 95%% interval is %.1f–%.1f%%." % ("{:,}".format(n_tr), "{:,}".format(n_te), 100 * lo, 100 * hi)
    elif lc["verdict"] == "still_rising":
        sev = "medium"
        finding = "Cross-validated accuracy was still climbing as rows were added (+%.2f points between %s and %s training leads)." % (100 * lc["last_gain"], "{:,}".format(lc["points"][-2]["n"]), "{:,}".format(lc["points"][-1]["n"]))
    else:
        sev = "low"
        finding = "Row count is not the bottleneck: accuracy has %s (%+.2f points over the last %s leads added)." % ("levelled off" if lc["verdict"] == "plateau" else "nearly levelled off", 100 * (lc.get("last_gain") or 0), "{:,}".format(lc["points"][-1]["n"] - lc["points"][-2]["n"]) if len(lc["points"]) >= 2 else "—")
    if ceil is not None:
        finding += " Extrapolating the curve, unlimited rows of the same kind point to about %.1f%% (an estimate)." % (100 * ceil)
    action = "More closed leads with the same columns." if sev != "low" else "More rows alone will not reach the target — the columns need to carry more signal (see ‘Weak features’)."
    out.append({"factor": "too_few_rows", "title": "Amount of data", "severity": sev, "finding": finding, "action": action})

    # label noise
    oof, ytr = ctx["oof"], ctx["y_train"]
    conf_wrong = float(np.mean(((oof >= 0.9) & (ytr == 0)) | ((oof <= 0.1) & (ytr == 1))))
    exp_acc = float(np.mean(np.maximum(oof, 1 - oof)))
    tw = ctx["twins"]
    sev = "high" if conf_wrong >= 0.03 else ("medium" if conf_wrong >= 0.01 else "low")
    finding = "%.1f%% of training leads have an outcome that contradicts a confident (≥90%%) cross-validated prediction — typical of mis-recorded or inconsistent outcomes." % (100 * conf_wrong)
    if tw["groups"]:
        finding += " %d leads sit in %d groups with identical field values but different outcomes." % (tw["rows"], tw["groups"])
    out.append({"factor": "label_noise", "title": "Outcome (label) consistency", "severity": sev, "finding": finding,
                "action": "Audit how outcomes are recorded: one definition of ‘qualified’, applied the same way by every agent; re-check the leads the model is confidently ‘wrong’ about.", "confident_contradictions": conf_wrong, "expected_accuracy_from_confidence": exp_acc})

    # weak features
    auc = m.get("roc_auc")
    imp = ctx["importance"]
    strong = [r for r in imp if (r["auc_drop"] or 0) >= 0.01]
    best_single = max([(r["evidence"].get("single_auc") or 0, r["column"]) for r in ctx["report"] if r["action"] != "dropped"] or [(0, None)])
    if auc is None:
        sev, finding = "medium", "ROC-AUC could not be computed (the held-out leads contain one outcome only)."
    else:
        sev = "high" if (auc < 0.85 or exp_acc < target_acc - 0.05) else ("medium" if auc < 0.95 else "low")
        finding = "The model ranks leads with ROC-AUC %.3f; %d of %d usable columns move it measurably." % (auc, len(strong), len(imp))
        if best_single[1]:
            finding += " The strongest single column (%s) reaches AUC %.3f by itself." % (best_single[1], best_single[0])
        finding += " The calibrated probabilities say that even always picking the likelier outcome, only about %.1f%% can be right with these columns (model-based estimate) — the rest is decided by things the file does not record." % (100 * exp_acc)
        finding += " For %.0f%% accuracy the two outcomes must be almost fully separable by fields known when a lead arrives (AUC well above 0.99)." % (100 * target_acc)
    out.append({"factor": "weak_features", "title": "Signal in the columns", "severity": sev, "finding": finding,
                "action": "Capture more about intent before the outcome is known: qualification-call answers (budget confirmed, decision-maker, timeline), on-site behaviour (pages viewed, time on site, repeat visits), form completeness, prior enquiries, dealer/agent assignment, distance to outlet."})

    # class balance
    rate = ctx["target"]["positive_rate"]
    minority = min(rate, 1 - rate)
    base = m["baseline"]["accuracy"]
    sev = "high" if minority < 0.05 else ("medium" if minority < 0.15 else "low")
    finding = "%.1f%% of closed leads are qualified. Always predicting ‘%s’ already scores %.1f%% on the held-out leads; the model scores %.1f%% (%+.1f points)." % (100 * rate, m["baseline"]["majority_class"], 100 * base, 100 * acc, 100 * (acc - base))
    if minority < 0.15:
        finding += " With classes this uneven, plain accuracy flatters any model — read balanced accuracy (%s) and recall (%s) first." % ("%.1f%%" % (100 * m["balanced_accuracy"]) if m["balanced_accuracy"] is not None else "—", "%.1f%%" % (100 * m["recall"]) if m["recall"] is not None else "—")
    out.append({"factor": "class_imbalance", "title": "Class balance", "severity": sev, "finding": finding, "action": "More examples of the rarer outcome." if minority < 0.15 else "No action needed."})

    # missing outcomes
    t = ctx["target"]
    share = t["n_excluded"] / float(max(t["n_total"], 1))
    sev = "high" if share >= 0.4 else ("medium" if share >= 0.15 else "low")
    ex = ", ".join("%s (%s)" % (v["value"], "{:,}".format(v["count"])) for v in t["excluded_values"][:5]) or "none"
    out.append({"factor": "missing_outcome", "title": "Leads without an outcome", "severity": sev,
                "finding": "%s of %s rows (%.1f%%) have no final outcome and were left out of training: %s." % ("{:,}".format(t["n_excluded"]), "{:,}".format(t["n_total"]), 100 * share, ex),
                "action": "Close the loop on open leads — each one that gets a final outcome becomes training data." if share >= 0.15 else "No action needed."})

    # drift (time split only)
    if ctx["split"]["method"] == "time":
        gap = ctx["cv_at_threshold"] - acc
        sev = "high" if gap >= 0.04 else ("medium" if gap >= 0.02 else "low")
        out.append({"factor": "drift", "title": "Change over time", "severity": sev,
                    "finding": "Cross-validated accuracy inside the older leads is %.1f%%; on the most recent leads it is %.1f%% (%+.1f points)." % (100 * ctx["cv_at_threshold"], 100 * acc, -100 * gap) + (" Recent leads behave differently from the history the model learnt from." if gap >= 0.02 else " No sign of the recent leads behaving differently."),
                    "action": "Retrain regularly and weight recent months; check whether campaigns, sources or the qualification process changed." if gap >= 0.02 else "Retrain when new closed leads accumulate."})

    dropped = [r for r in ctx["report"] if r["action"] == "dropped" and r["rule"] in ("post_outcome_name", "filled_after_outcome", "near_perfect_proxy")]
    if dropped:
        out.append({"factor": "leakage_removed", "title": "Columns withheld as leaks", "severity": "info",
                    "finding": "%d column%s were withheld because they are only known after the outcome (%s). Using them would raise the measured accuracy — and make the model useless on a new lead, which does not have them." % (len(dropped), "" if len(dropped) == 1 else "s", ", ".join(r["column"] for r in dropped[:8])),
                    "action": "Force-keep a column only if it is genuinely filled in before the lead is qualified."})
    return out, allowed


def find_twins(F, y):
    """Leads with identical feature vectors but different outcomes — irreducible disagreement in the data itself."""
    import numpy as np
    import pandas as pd
    try:
        key = pd.util.hash_pandas_object(F, index=False)
    except Exception:
        return {"groups": 0, "rows": 0}
    g = pd.DataFrame({"k": key.to_numpy(), "y": y}).groupby("k")["y"].agg(["count", "nunique"])
    conflict = g[(g["count"] > 1) & (g["nunique"] > 1)]
    return {"groups": int(len(conflict)), "rows": int(conflict["count"].sum())}


def band_cuts(threshold):
    return {"hot": float(max(threshold, 0.70)), "cold": float(min(threshold, 0.30))}


def band_of(p, cuts):
    return "Hot" if p >= cuts["hot"] else ("Cold" if p < cuts["cold"] else "Warm")


# ───────────────────────── command ─────────────────────────

def train(inp):
    import numpy as np
    import pandas as pd
    import joblib
    import sklearn
    from .features import LeadFeatureBuilder, leakage_guard

    t_start = time.time()
    csv = inp.get("csv")
    target = inp.get("target")
    model_dir = inp.get("model_dir")
    if not csv or not target or not model_dir:
        raise ValueError("csv, target and model_dir are required")
    target_acc = float(inp.get("target_accuracy", 0.98))
    if not (0.5 <= target_acc <= 1.0):
        raise ValueError("target_accuracy must be between 0.5 and 1.0")
    seed = int(inp.get("seed", 42))
    force_keep = list(inp.get("force_keep") or [])
    exclude = set(inp.get("exclude_columns") or [])

    step(1, "Loading the dataset")
    df = read_csv(csv)
    n_raw = len(df)
    df = df.drop_duplicates().reset_index(drop=True)
    dup_removed = n_raw - len(df)
    log("    %s rows × %d columns%s" % ("{:,}".format(len(df)), df.shape[1], (" (%d exact duplicates removed)" % dup_removed) if dup_removed else ""))

    step(2, "Building the outcome from “%s”" % target)
    X, y, trep = build_target(df, target, inp.get("positive_values"), inp.get("negative_values"), inp.get("open_values"))
    trep["n_total"] = int(len(df))
    log("    %s qualified · %s not qualified · %s left out (open or blank outcome)" % ("{:,}".format(trep["n_positive"]), "{:,}".format(trep["n_negative"]), "{:,}".format(trep["n_excluded"])))
    n = len(y)
    if n < MIN_LABELLED:
        raise ValueError("Too little data to train honestly: only %d leads have a known outcome (%d qualified, %d not). At least %d are needed to hold a test set back at all — and thousands before a 98%% claim could be verified." % (n, trep["n_positive"], trep["n_negative"], MIN_LABELLED))
    minority = int(min(trep["n_positive"], trep["n_negative"]))
    if minority == 0:
        raise ValueError("Every lead with a known outcome is %s — there is nothing to tell apart. Check which values of “%s” count as qualified." % ("qualified" if trep["n_negative"] == 0 else "not qualified", target))
    if minority < MIN_MINORITY:
        raise ValueError("Too few examples of the rarer outcome: %d (need at least %d). A model cannot learn — or be tested on — an outcome it has barely seen." % (minority, MIN_MINORITY))

    kinds = infer_kinds(X)
    step(3, "Holding back a test set (it is not looked at again until the final evaluation)")
    X_train, y_train, X_test, y_test, split = split_train_test(X, y, kinds, seed=seed, test_size=float(inp.get("test_size", 0.2)), mode=inp.get("split", "auto"))
    split.update({"train_rows": int(len(y_train)), "test_rows": int(len(y_test)), "train_positive_rate": float(np.mean(y_train)), "test_positive_rate": float(np.mean(y_test))})
    log("    %s split: %s training leads, %s held out" % ("Time-based" if split["method"] == "time" else "Stratified random", "{:,}".format(len(y_train)), "{:,}".format(len(y_test))))
    primary = split.get("date_column") or best_created_col(X_train, kinds)

    step(4, "Leakage guard: checking every column on the training rows")
    usable = X_train[[c for c in X_train.columns if c not in exclude]]
    kept, report = leakage_guard(usable, y_train, kinds, primary, force_keep=force_keep, seed=seed)
    for c in sorted(exclude & set(X_train.columns)):
        report.append({"column": c, "action": "dropped", "rule": "excluded_by_user", "reason": "Excluded by you.", "type": kinds[c]["type"], "evidence": {}})
    for r in report:
        if r["action"] == "dropped":
            log("    dropped %-28s %s" % (r["column"], r["reason"]))
        elif r["action"] == "forced":
            log("    FORCED  %-28s kept at your request" % r["column"])
    if not kept:
        raise ValueError("No usable columns are left after removing identifiers and post-outcome fields — there is nothing to learn from.")

    step(5, "Engineering features from %d columns" % len(kept))
    fb = LeadFeatureBuilder(kinds=kept, primary_date=primary if primary in kept else None)
    F_train = fb.fit(X_train).transform(X_train)
    log("    %d features: %s" % (F_train.shape[1], ", ".join(F_train.columns[:14]) + (" …" if F_train.shape[1] > 14 else "")))

    sel = select_and_fit(F_train, y_train, seed=seed, cv_folds=int(inp.get("cv_folds", 5)), n_estimators=int(inp.get("n_estimators", 300)),
                         search_iter=int(inp.get("search_iter", 6)), threshold_objective=inp.get("threshold_objective", "accuracy"), step0=6)
    model, thr = sel["model"], sel["threshold"]

    step(9, "Final evaluation on the %s held-out leads" % "{:,}".format(len(y_test)))
    F_test = fb.transform(X_test)
    majority = int(np.mean(y_train) >= 0.5)
    metrics, p_test = evaluate_holdout(model, F_test, y_test, thr, majority, seed=seed)
    log("    Held-out accuracy %.2f%% (95%% CI %.2f–%.2f%%) · majority baseline %.2f%% · target %.0f%%" % (100 * metrics["accuracy"], 100 * metrics["ci"]["low"], 100 * metrics["ci"]["high"], 100 * metrics["baseline"]["accuracy"], 100 * target_acc))

    step(10, "Permutation importance per column (held-out leads, explanation only)")
    importance = group_importance(model, F_test, y_test, thr, fb.groups_, kept, seed=seed, repeats=int(inp.get("importance_repeats", 5)))

    step(11, "Learning curve: would more data help?")
    lc = learning_curve_points(sel["uncalibrated"], F_train, y_train, seed=seed)

    oof = sel["oof"]
    cv_at_thr = float(np.mean((oof >= thr).astype(int) == y_train))
    cuts = band_cuts(thr)
    bands = []
    for name in ("Hot", "Warm", "Cold"):
        selb = np.array([band_of(v, cuts) == name for v in oof])
        bands.append({"band": name, "share": float(selb.mean()), "qualified_rate": float(y_train[selb].mean()) if selb.any() else None, "n": int(selb.sum()),
                      "basis": "observed", "note": "share of training leads in this band that were actually qualified (out-of-fold predictions)"})

    ctx = {"metrics": metrics, "target_accuracy": target_acc, "n_train": int(len(y_train)), "n_test": int(len(y_test)), "learning_curve": lc, "oof": oof, "y_train": y_train,
           "twins": find_twins(F_train, y_train), "importance": importance, "report": report, "target": trep, "split": split, "cv_at_threshold": cv_at_thr}
    diagnosis, allowed = diagnose(ctx)

    acc = metrics["accuracy"]
    met = bool(acc >= target_acc and acc > metrics["baseline"]["accuracy"])
    status = "ready" if met else "below_target"
    if met:
        headline = "Target met: %.2f%% held-out accuracy against a %.0f%% target." % (100 * acc, 100 * target_acc)
        detail = "Measured once on %s leads the model never saw (%d errors; the majority-class baseline is %.1f%%)." % ("{:,}".format(len(y_test)), metrics["errors"], 100 * metrics["baseline"]["accuracy"])
        if metrics["ci"]["low"] < target_acc:
            detail += " The 95%% interval reaches down to %.2f%%, so on another sample of this size it could land below the target." % (100 * metrics["ci"]["low"])
    elif acc >= target_acc:
        headline = "Not ready: %.2f%% accuracy reaches the %.0f%% figure, but so does always predicting ‘%s’ (%.2f%%)." % (100 * acc, 100 * target_acc, metrics["baseline"]["majority_class"], 100 * metrics["baseline"]["accuracy"])
        detail = "The model adds nothing over the majority-class baseline on the held-out leads, so the figure is not evidence that it can qualify leads."
    else:
        headline = "Target not met: %.2f%% held-out accuracy against a %.0f%% target." % (100 * acc, 100 * target_acc)
        prio = {"weak_features": 0, "too_few_rows": 1, "class_imbalance": 2, "label_noise": 3, "drift": 4, "missing_outcome": 5}
        worst = sorted([d for d in diagnosis if d["severity"] in ("high", "medium")], key=lambda d: (0 if d["severity"] == "high" else 1, prio.get(d["factor"], 9)))
        detail = "The model got %d of %s held-out leads wrong; %.0f%% allows %d. " % (metrics["errors"], "{:,}".format(len(y_test)), 100 * target_acc, allowed)
        detail += ("Main limit — %s. %s" % (worst[0]["title"].lower(), worst[0]["finding"].split(". ")[0].rstrip(".") + ".")) if worst else "No single cause stands out; see the diagnosis."
    verdict = {"met": met, "headline": headline, "detail": detail, "errors": metrics["errors"], "errors_allowed": allowed,
               "gap_points": round(100 * (target_acc - acc), 2), "ci_below_target": bool(metrics["ci"]["low"] < target_acc)}
    log("    " + headline)

    step(12, "Saving the model")
    os.makedirs(model_dir, exist_ok=True)
    typical = {}
    for c in F_train.columns:
        if F_train[c].dtype == object:
            mode = F_train[c].mode()
            typical[c] = str(mode.iloc[0]) if len(mode) else "(missing)"
        else:
            med = F_train[c].median()
            typical[c] = None if pd.isna(med) else float(med)
    levels = {c: sorted(set(F_train[c].tolist()))[:500] for c in fb.categorical_ if c in kept}
    sidecar = {
        "pcm_leads_version": VERSION, "trained_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "algo": sel["best"]["name"], "algo_label": sel["best"]["label"],
        "target": target, "positive_values": trep["positive_values"], "negative_values": trep["negative_values"],
        "columns": list(kept.keys()), "kinds": kept, "raw_columns": list(X.columns), "features": list(F_train.columns), "dtypes": {c: str(F_train[c].dtype) for c in F_train.columns},
        "groups": fb.groups_, "typical": typical, "levels": levels, "primary_date": fb.primary_date, "reference_date": str(fb.ref_date_) if fb.ref_date_ is not None else None,
        "threshold": thr, "bands": cuts, "band_stats": bands, "target_accuracy": target_acc, "status": status,
        "holdout": {"accuracy": acc, "ci": metrics["ci"], "baseline": metrics["baseline"]["accuracy"], "n": int(len(y_test))},
        "versions": {"python": platform.python_version(), "scikit_learn": sklearn.__version__, "pandas": pd.__version__, "numpy": np.__version__, "joblib": joblib.__version__},
        "seed": seed,
    }
    model_path = os.path.join(model_dir, "model.joblib")
    joblib.dump({"fb": fb, "model": model, "meta": sidecar}, model_path, compress=3)
    with open(os.path.join(model_dir, "model.json"), "w") as f:
        json.dump(sidecar, f, indent=1, default=str)
    log("    Saved %s (%.1f MB) · %.0fs in total" % (os.path.basename(model_path), os.path.getsize(model_path) / 1e6, time.time() - t_start))

    return {
        "status": status, "algo": sel["best"]["name"], "algo_label": sel["best"]["label"], "target_accuracy": target_acc, "verdict": verdict,
        "metrics": dict(metrics, cv_accuracy_at_threshold=cv_at_thr, calibration=sel["calibration"], threshold_objective=sel["threshold_objective"],
                        threshold_note="Chosen on out-of-fold predictions from the training rows (never on the held-out leads)."),
        "candidates": sel["candidates"],
        "features": {"used": list(kept.keys()), "n_features": int(F_train.shape[1]), "report": report, "importance": importance,
                     "dropped": [r for r in report if r["action"] == "dropped"], "forced": [r["column"] for r in report if r["action"] == "forced"],
                     "importance_method": "Permutation importance on the held-out leads: all features derived from a column are shuffled together (%d repeats); the bar is the drop in ROC-AUC / accuracy." % int(inp.get("importance_repeats", 5))},
        "split": split, "target": trep, "learning_curve": lc, "diagnosis": diagnosis, "bands": {"cuts": cuts, "stats": bands},
        "data": {"rows_in_file": int(n_raw), "duplicates_removed": int(dup_removed), "rows_labelled": int(n), "rows_excluded": int(trep["n_excluded"]),
                 "train_rows": int(len(y_train)), "test_rows": int(len(y_test))},
        "selection": {"cv_folds": sel["cv_folds"], "threshold": thr, "threshold_curve": sel["threshold_curve"],
                      "note": "Leak detection, model comparison, hyper-parameter search, calibration and the threshold all used the training rows only. The held-out leads were scored once."},
        "model_path": model_path, "sidecar_path": os.path.join(model_dir, "model.json"), "seconds": round(time.time() - t_start, 1), "versions": sidecar["versions"],
    }
