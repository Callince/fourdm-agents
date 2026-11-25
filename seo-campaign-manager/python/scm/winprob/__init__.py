"""Keyword win-probability model (scikit-learn).

Learns from the brand's OWN ranking history: a keyword that stood at position p (difficulty d, competitors already in
the top 10, recent trend ...) on day t — did it reach the top 3 / the top 10 within the campaign period that followed?
Validation is time-based and purged: the model is fitted on the earliest start dates whose whole outcome window ends
before the hold-out starts, and every metric is measured on the later, unseen start dates only.
When the history is too thin it says so (status "insufficient_data", with how much more is needed) and the caller
falls back to a transparent rule, labelled "assumed". A target is never reported as an achieved accuracy.
"""
import math, os
from scm.util import log, safe_div

FEATURES = ["start_pos", "log_start_pos", "difficulty", "difficulty_missing", "log_volume", "volume_missing", "comp_top10", "comp_known", "is_brand", "n_words", "slope_28", "vol_28"]
TARGETS = {"top3": 3.0, "top10": 10.0}
STEP = 7
MIN_TRAIN, MIN_TEST, MIN_CLASS_TRAIN, MIN_CLASS_TEST = 120, 40, 10, 5
UNRANKED = 101.0


def rule_probability(position, difficulty, months, target):
    """Transparent fallback (basis "assumed"): a logistic in ln(position), difficulty and period length.
       top10: sigmoid(2.2 - 1.45*ln(pos/10) - 2.2*difficulty/100 + 0.25*ln(months))
       top3 : sigmoid(0.6 - 1.60*ln(pos/3)  - 2.6*difficulty/100 + 0.25*ln(months))"""
    pos = UNRANKED if position is None or not math.isfinite(float(position)) else max(1.0, float(position))
    d = 50.0 if difficulty is None or not math.isfinite(float(difficulty)) else min(100.0, max(0.0, float(difficulty)))
    m = max(1.0, float(months or 1))
    if target == "top3":
        z = 0.6 - 1.6 * math.log(pos / 3.0) - 2.6 * d / 100.0 + 0.25 * math.log(m)
    else:
        z = 2.2 - 1.45 * math.log(pos / 10.0) - 2.2 * d / 100.0 + 0.25 * math.log(m)
    return 1.0 / (1.0 + math.exp(-z))


RULE_NOTE = ("rule-based probability (assumed, not a trained model): top10 = sigmoid(2.2 - 1.45*ln(position/10) - 2.2*difficulty/100 + 0.25*ln(months)); "
             "top3 = sigmoid(0.6 - 1.6*ln(position/3) - 2.6*difficulty/100 + 0.25*ln(months)); a keyword that does not rank counts as position 101; unknown difficulty counts as 50")


def _feature_row(start_pos, meta, slope, vol, brand):
    d, v, c = meta.get("difficulty"), meta.get("volume"), meta.get("comp_top10")
    ok = lambda x: x is not None and isinstance(x, (int, float)) and math.isfinite(float(x))
    return [start_pos, math.log(start_pos), float(d) if ok(d) else float("nan"), 0.0 if ok(d) else 1.0, math.log1p(float(v)) if ok(v) and v >= 0 else float("nan"), 0.0 if ok(v) else 1.0,
            float(c) if ok(c) else 0.0, 1.0 if ok(c) else 0.0, 1.0 if brand else 0.0, float(len(str(meta.get("keyword", "")).split())), slope, vol]


def build_samples(df, meta, horizon, brand_terms=None):
    """df: keyword, date, position (daily). → (X rows, {target: labels}, start day index, start position, span days)."""
    import numpy as np, pandas as pd
    from scm.kwselect.common import is_brand
    df = df.dropna(subset=["position"]).copy()
    df["date"] = pd.to_datetime(df["date"], errors="coerce")
    df = df.dropna(subset=["date"])
    if df.empty:
        return [], {t: [] for t in TARGETS}, [], [], 0, None
    days = pd.date_range(df["date"].min(), df["date"].max(), freq="D")
    wide = df.pivot_table(index="date", columns="keyword", values="position", aggfunc="mean").reindex(days)
    roll = wide.rolling(7, min_periods=2).mean()
    A = roll.to_numpy()
    n = len(days)
    X, Y, S, P = [], {t: [] for t in TARGETS}, [], []
    for j, kw in enumerate(wide.columns):
        col = A[:, j]
        m = dict(meta.get(kw) or {}, keyword=kw)
        brand = is_brand(kw, brand_terms)
        for s in range(STEP, n - horizon, STEP):
            p = col[s]
            if not np.isfinite(p):
                continue
            prev = col[max(0, s - 28):s + 1]
            prev = prev[np.isfinite(prev)]
            slope = float(prev[-1] - prev[0]) if len(prev) >= 2 else 0.0
            vol = float(np.std(prev)) if len(prev) >= 2 else 0.0
            fut = col[s + STEP:s + horizon + 1]
            fut = fut[np.isfinite(fut)]
            best = float(fut.min()) if len(fut) else float("inf")     # never seen again = fell out of the results
            X.append(_feature_row(float(p), m, slope, vol, brand))
            for t, lim in TARGETS.items():
                Y[t].append(1 if best <= lim else 0)
            S.append(s)
            P.append(float(p))
    return X, Y, S, P, n, days[0].date().isoformat()


def train(inp):
    """inp: {path | rows, meta:{kw:{difficulty, volume, comp_top10}}, horizon_days, model_path, brand_terms}"""
    import numpy as np, pandas as pd
    from scm.kwselect.common import read_csv
    horizon = int(inp.get("horizon_days") or 180)
    df = pd.DataFrame(inp["rows"], columns=["keyword", "date", "position"]) if inp.get("rows") is not None else read_csv(inp.get("path"))
    out = {"status": "insufficient_data", "algo": None, "horizon_days": horizon, "features": FEATURES, "path": None, "metrics": {}, "need": None, "fallback": RULE_NOTE,
           "validation": "time-based hold-out, purged: fitted on start dates whose outcome window ends before the hold-out begins; metrics measured on the later start dates only. "
                         "The hold-out is later in time but covers the same keywords, so it shows how the model carries forward in time, not how it performs on keywords the brand has never ranked for"}
    if df.empty or not {"keyword", "date", "position"} <= set(df.columns):
        out["need"] = "no ranking history is stored yet - at least %d days of daily positions are needed (two campaign periods of %d days plus 8 weeks)" % (2 * horizon + 56, horizon)
        return out
    df["position"] = pd.to_numeric(df["position"], errors="coerce")
    X, Y, S, P, span, first = build_samples(df, inp.get("meta") or {}, horizon, inp.get("brand_terms"))
    out["history_days"], out["history_from"], out["keywords"] = span, first, int(df["keyword"].nunique())
    need_days = 2 * horizon + 56
    if span < need_days or not X:
        out["need"] = "%d days of ranking history are stored; %d are needed to train and then test on a later, unseen period of %d days - %d more days" % (span, need_days, horizon, max(0, need_days - span))
        log("win-probability: history too short (%d of %d days) - falling back to the stated rule" % (span, need_days))
        return out
    X, S, P = np.array(X, dtype=float), np.array(S), np.array(P)
    med = np.nanmedian(X, axis=0)
    med = np.where(np.isfinite(med), med, 0.0)
    Xi = np.where(np.isfinite(X), X, med)
    lo, hi = S.min(), S.max()
    test_start = hi - max(28, int(0.25 * (hi - lo)))
    tr_mask, te_mask = S + horizon <= test_start, S >= test_start
    from sklearn.ensemble import GradientBoostingClassifier
    from sklearn.metrics import accuracy_score, precision_score, recall_score, roc_auc_score, brier_score_loss
    models, hold = {}, {}
    for t, lim in TARGETS.items():
        y = np.array(Y[t])
        inside = P <= lim
        hold[t] = {"rate": safe_div(int(y[inside].sum()), int(inside.sum())), "n": int(inside.sum())}   # already inside: share still/again inside within the period (observed)
        use = ~inside
        tr, te = tr_mask & use, te_mask & use
        m = {"status": "insufficient_data", "n_train": int(tr.sum()), "n_test": int(te.sum()), "positives_train": int(y[tr].sum()), "positives_test": int(y[te].sum())}
        pos_tr, neg_tr, pos_te, neg_te = int(y[tr].sum()), int((1 - y[tr]).sum()), int(y[te].sum()), int((1 - y[te]).sum())
        if tr.sum() < MIN_TRAIN or te.sum() < MIN_TEST or min(pos_tr, neg_tr) < MIN_CLASS_TRAIN or min(pos_te, neg_te) < MIN_CLASS_TEST:
            m["need"] = ("too few examples of keywords starting outside the %s to train and test honestly: %d training / %d hold-out examples (need %d / %d), "
                         "with %d wins and %d misses in training (need %d of each) and %d / %d in the hold-out (need %d of each). More tracked keywords or a longer history fixes this."
                         % (t.replace("top", "top "), int(tr.sum()), int(te.sum()), MIN_TRAIN, MIN_TEST, pos_tr, neg_tr, MIN_CLASS_TRAIN, pos_te, neg_te, MIN_CLASS_TEST))
            out["metrics"][t] = m
            continue
        clf = GradientBoostingClassifier(n_estimators=120, max_depth=3, learning_rate=0.06, subsample=0.8, random_state=7)
        clf.fit(Xi[tr], y[tr])
        pr = clf.predict_proba(Xi[te])[:, 1]
        pred = (pr >= 0.5).astype(int)
        m.update({"status": "ready", "accuracy": float(accuracy_score(y[te], pred)), "precision": float(precision_score(y[te], pred, zero_division=0)) if pred.sum() else None,
                  "recall": float(recall_score(y[te], pred, zero_division=0)), "roc_auc": float(roc_auc_score(y[te], pr)), "brier": float(brier_score_loss(y[te], pr)),
                  "base_rate": safe_div(pos_te, int(te.sum())), "measured_on": "hold-out (later start dates the model never saw)"})
        if m["accuracy"] >= 0.99:
            m["caution"] = ("a near-perfect score means that, in this history, the outcome was almost entirely decided by the starting position (few keywords crossed the line) - "
                            "it does not mean rankings are this predictable; expect lower scores as more varied history accumulates")
        # majority-class baseline, so the accuracy can be judged
        m["baseline_accuracy"] = max(m["base_rate"], 1 - m["base_rate"]) if m["base_rate"] is not None else None
        final = GradientBoostingClassifier(n_estimators=120, max_depth=3, learning_rate=0.06, subsample=0.8, random_state=7)
        final.fit(Xi[use], y[use])
        m["importance"] = sorted([{"feature": f, "importance": round(float(v), 4)} for f, v in zip(FEATURES, final.feature_importances_)], key=lambda x: -x["importance"])[:6]
        m["note"] = "metrics come from the model fitted on the earlier period; the stored model is refitted on all history with the same settings"
        models[t] = final
        out["metrics"][t] = m
        log("win-probability %s: hold-out accuracy %.3f, precision %s, recall %.3f, AUC %.3f on %d unseen examples" % (t, m["accuracy"], "%.3f" % m["precision"] if m["precision"] is not None else "n/a", m["recall"], m["roc_auc"], m["n_test"]))
    out["hold_rates"] = hold
    if models:
        out["status"], out["algo"] = "ready", "sklearn GradientBoostingClassifier"
        path = inp.get("model_path")
        if path:
            import joblib
            os.makedirs(os.path.dirname(path), exist_ok=True)
            joblib.dump({"models": models, "medians": med.tolist(), "features": FEATURES, "horizon": horizon, "hold": hold}, path)
            out["path"] = path
        out["_fitted"] = {"models": models, "medians": med.tolist(), "hold": hold}
    else:
        out["need"] = "; ".join("%s: %s" % (t, m.get("need")) for t, m in out["metrics"].items())
        log("win-probability: not enough examples to train - falling back to the stated rule")
    return out


def predict(fitted, rows, months):
    """rows: [{keyword, position (None = not ranking), difficulty, volume, comp_top10, slope_28?, vol_28?, is_brand}] → [{top3, top10, basis}]"""
    import numpy as np
    fitted = fitted or {}
    models, med, hold = fitted.get("models") or {}, fitted.get("medians"), fitted.get("hold") or {}
    out = []
    X = None
    if models:
        X = np.array([_feature_row(float(x["position"]) if x.get("position") is not None else UNRANKED, x, float(x.get("slope_28") or 0.0), float(x.get("vol_28") or 0.0), x.get("is_brand")) for x in rows], dtype=float)
        X = np.where(np.isfinite(X), X, np.array(med)) if len(rows) else X
    pr = {t: (models[t].predict_proba(X)[:, 1] if t in models and len(rows) else None) for t in TARGETS}
    for i, x in enumerate(rows):
        res, basis = {}, {}
        for t, lim in TARGETS.items():
            pos = x.get("position")
            if pos is not None and pos <= lim and (hold.get(t) or {}).get("rate") is not None and hold[t]["n"] >= 20:
                res[t], basis[t] = float(hold[t]["rate"]), "observed"       # already inside: the brand's own measured hold rate
            elif pr[t] is not None:
                res[t], basis[t] = float(pr[t][i]), "estimated"
            else:
                res[t], basis[t] = rule_probability(pos, x.get("difficulty"), months, t), "assumed"
        if res["top3"] > res["top10"]:
            res["top3"] = res["top10"]
        out.append({"top3": round(res["top3"], 4), "top10": round(res["top10"], 4), "basis_top3": basis["top3"], "basis_top10": basis["top10"]})
    return out


def train_command(inp):
    out = train(inp)
    out.pop("_fitted", None)
    return out


COMMANDS = {"winprob_train": train_command}
