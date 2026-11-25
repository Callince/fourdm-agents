"""AIQ — the engines behind the question page.

    aiq_analyze  {rows}                          pandas: every cut of the brand's past campaign data a question can need
    aiq_model    {rows, plan?, weeks?, target?, model_dir?, budget_s?}
                                                 scikit-learn: a regression (leads from spend) and a classification
                                                 (will this week be cost-efficient?) learnt from weekly history, tuned in
                                                 rounds, scored on weeks the models never saw, then applied to the plan
    aiq_scrape   {urls, label?, max_pages?, budget_s?}
                                                 Scrapy first, headless Chrome (Selenium) when a page is client-rendered

Honesty rules: accuracy is whatever the held-out weeks say — never the training fit. When it is under the
target the status is "below_target" and the reasons are listed; nothing is rounded up.
"""
import math
import os
import time

from pcm.util import log

NUM = ["spend", "impressions", "clicks", "leads", "conversions", "revenue"]
DIMS = ["platform", "medium", "campaign", "objective", "adset", "audience"]


def _df(rows):
    import pandas as pd
    df = pd.DataFrame(rows or [])
    if df.empty:
        return df
    df["date"] = pd.to_datetime(df["date"], errors="coerce")
    df = df[df["date"].notna()].copy()
    for c in NUM:
        df[c] = pd.to_numeric(df[c], errors="coerce").fillna(0.0) if c in df else 0.0
    for c in DIMS:
        df[c] = df[c].fillna("").astype(str) if c in df else ""
    return df


def _div(a, b):
    return (a / b) if b else None


def _kpis(s):
    sp, im, cl, ld, cv, rv = (float(s[c]) for c in NUM)
    return {"spend": round(sp, 2), "impressions": round(im), "clicks": round(cl), "leads": round(ld, 1), "conversions": round(cv, 1), "revenue": round(rv, 2),
            "ctr": _div(cl, im), "cpc": _div(sp, cl), "cpm": _div(sp * 1000, im), "cpl": _div(sp, ld), "lead_rate": _div(ld, cl), "roas": _div(rv, sp)}


def _table(df, by, top=15, sort="spend", min_spend=0.0):
    g = df.groupby(by, as_index=False)[NUM].sum()
    g = g[g["spend"] > min_spend].sort_values(sort, ascending=False).head(top)
    total = float(df["spend"].sum()) or 1.0
    out = []
    for _, r in g.iterrows():
        k = _kpis(r)
        k["spend_share"] = r["spend"] / total
        for b in ([by] if isinstance(by, str) else by):
            k[b] = r[b]
        out.append(k)
    return out


def analyze(inp):
    import numpy as np
    import pandas as pd
    df = _df(inp.get("rows"))
    if df.empty:
        return {"has_data": False, "note": "No past campaign rows are stored for this brand. Connect the ad accounts (or load the demo) first."}
    out = {"has_data": True, "rows": int(len(df)), "window": {"from": df["date"].min().date().isoformat(), "to": df["date"].max().date().isoformat(), "days": int(df["date"].nunique())}}
    out["totals"] = _kpis(df[NUM].sum())
    out["by_platform"] = _table(df, "platform", 10)
    out["by_medium"] = _table(df, ["platform", "medium"], 20)
    out["by_objective"] = _table(df, "objective", 10)
    out["by_campaign"] = _table(df, ["platform", "campaign"], 20)
    aud = df[df["audience"] != ""]
    out["by_audience"] = _table(aud, "audience", 12) if len(aud) else []
    m = df.assign(month=df["date"].dt.strftime("%Y-%m"))
    out["by_month"] = sorted(_table(m, "month", 36), key=lambda r: r["month"])
    wd = df.assign(weekday=df["date"].dt.day_name())
    out["by_weekday"] = _table(wd, "weekday", 7)

    # Lead-producing segments, cheapest first — only where there is enough volume to believe the rate.
    seg = df.groupby(["platform", "medium", "campaign"], as_index=False)[NUM].sum()
    seg = seg[(seg["leads"] >= max(10.0, seg["leads"].sum() * 0.005)) & (seg["spend"] > 0)]
    seg["cpl"] = seg["spend"] / seg["leads"]
    cols = ["platform", "medium", "campaign", "spend", "leads", "cpl"]
    out["cheapest_lead_sources"] = seg.sort_values("cpl").head(8)[cols].to_dict("records")
    out["costliest_lead_sources"] = seg.sort_values("cpl", ascending=False).head(8)[cols].to_dict("records")
    z = df.groupby(["platform", "medium", "campaign"], as_index=False)[NUM].sum()
    z = z[(z["leads"] <= 0) & (z["spend"] > 0)].sort_values("spend", ascending=False)
    out["spend_with_no_leads"] = {"total": float(z["spend"].sum()), "share_of_spend": float(z["spend"].sum()) / (float(df["spend"].sum()) or 1.0), "largest": z.head(8)[["platform", "medium", "campaign", "spend", "clicks"]].to_dict("records")}

    # Concentration: how few campaigns carry the leads.
    c = df.groupby(["platform", "campaign"])["leads"].sum().sort_values(ascending=False)
    if c.sum() > 0:
        k = max(1, int(math.ceil(len(c) * 0.2)))
        out["concentration"] = {"campaigns": int(len(c)), "top_20pct_campaigns": k, "their_share_of_leads": float(c.head(k).sum() / c.sum())}

    # Weekly trend with a fitted slope — "is CPL getting better or worse, and is that real?"
    w = df.set_index("date")[NUM].resample("W").sum()
    w = w[w["spend"] > 0]
    w["cpl"] = w["spend"] / w["leads"].where(w["leads"] > 0)
    out["weekly"] = [{"week": i.date().isoformat(), "spend": float(r["spend"]), "leads": float(r["leads"]), "cpl": None if pd.isna(r["cpl"]) else float(r["cpl"])} for i, r in w.tail(26).iterrows()]
    ok = w[w["cpl"].notna()]
    if len(ok) >= 6:
        from scipy import stats
        x = np.arange(len(ok), dtype=float)
        lr = stats.linregress(x, ok["cpl"].to_numpy())
        out["cpl_trend"] = {"weeks": int(len(ok)), "change_per_week_pct": float(lr.slope / ok["cpl"].mean()), "r2": float(lr.rvalue ** 2), "p_value": float(lr.pvalue),
                            "reading": ("rising" if lr.slope > 0 else "falling") if lr.pvalue < 0.05 else "no reliable trend (the week-to-week noise is larger than the drift)"}

    # Diminishing returns: elasticity of leads to spend per platform·medium (log-log fit on days).
    el = []
    d = df.groupby(["platform", "medium", "date"], as_index=False)[["spend", "leads"]].sum()
    for (p, md), g in d.groupby(["platform", "medium"]):
        g = g[(g["spend"] > 0) & (g["leads"] > 0)]
        if len(g) < 20 or g["spend"].nunique() < 8:
            continue
        from scipy import stats
        lr = stats.linregress(np.log(g["spend"].to_numpy()), np.log(g["leads"].to_numpy()))
        el.append({"platform": p, "medium": md, "days": int(len(g)), "elasticity": float(lr.slope), "r2": float(lr.rvalue ** 2),
                   "reading": "no usable relationship between a day's spend and its leads (the fit explains under 10% of the variation)" if lr.rvalue ** 2 < 0.1 else "higher-spend days did not bring more leads" if lr.slope <= 0
                   else "leads grow about in step with spend" if lr.slope >= 0.9 else "diminishing returns: 10%% more spend has bought about %.0f%% more leads" % (lr.slope * 10)})
    out["spend_elasticity"] = sorted(el, key=lambda r: r["elasticity"])[:14]

    # Days that do not look like the rest.
    dd = df.groupby("date")[["spend", "leads"]].sum()
    dd = dd[dd["leads"] > 0]
    if len(dd) >= 20:
        cpl = dd["spend"] / dd["leads"]
        zs = (cpl - cpl.mean()) / (cpl.std() or 1.0)
        bad = zs[zs.abs() > 3].sort_values(ascending=False).head(6)
        out["unusual_days"] = [{"date": i.date().isoformat(), "cpl": float(cpl[i]), "z": float(v)} for i, v in bad.items()]
    return out


# ───────────────────────── machine learning ─────────────────────────

CATS = ["platform", "medium", "objective"]
BASE = ["expected_leads_log", "log_spend", "month", "woy", "age_weeks", "lag1_cpl", "lag1_ctr", "lag1_lead_rate", "lag1_log_spend", "lag1_log_leads", "roll4_cpl", "roll4_lead_rate", "roll4_log_spend", "hist_cpl"]
EXTRA = ["roll8_cpl", "spend_vs_roll4", "lag2_cpl", "roll4_ctr", "seg_weeks_with_leads"]


def _weekly(df):
    import numpy as np
    seg = ["platform", "medium", "campaign", "objective"]
    df = df.copy()
    df["week"] = df["date"].dt.to_period("W").dt.start_time
    w = df.groupby(seg + ["week"], as_index=False)[NUM].sum()
    w = w[w["spend"] > 0].sort_values(seg + ["week"]).reset_index(drop=True)
    g = w.groupby(seg, sort=False)
    sh = lambda col, k=1: g[col].shift(k)
    roll = lambda col, n: g[col].transform(lambda s: s.shift(1).rolling(n, min_periods=1).sum())
    safe = lambda a, b: (a / b.where(b > 0))
    w["log_spend"] = np.log1p(w["spend"])
    w["month"] = w["week"].dt.month
    w["woy"] = w["week"].dt.isocalendar().week.astype(int)
    w["age_weeks"] = g.cumcount()
    w["lag1_cpl"] = safe(sh("spend"), sh("leads"))
    w["lag2_cpl"] = safe(sh("spend", 2), sh("leads", 2))
    w["lag1_ctr"] = safe(sh("clicks"), sh("impressions"))
    w["lag1_lead_rate"] = safe(sh("leads"), sh("clicks"))
    w["lag1_log_spend"] = np.log1p(sh("spend"))
    w["lag1_log_leads"] = np.log1p(sh("leads"))
    r4s, r4l, r4c, r4i = roll("spend", 4), roll("leads", 4), roll("clicks", 4), roll("impressions", 4)
    w["roll4_cpl"] = safe(r4s, r4l)
    w["roll4_lead_rate"] = safe(r4l, r4c)
    w["roll4_ctr"] = safe(r4c, r4i)
    w["roll4_log_spend"] = np.log1p(r4s / 4.0)
    w["roll8_cpl"] = safe(roll("spend", 8), roll("leads", 8))
    cs, cl = g["spend"].cumsum() - w["spend"], g["leads"].cumsum() - w["leads"]
    w["hist_cpl"] = safe(cs, cl)
    w["seg_weeks_with_leads"] = g["leads"].transform(lambda s: (s.shift(1) > 0).cumsum())
    w["spend_vs_roll4"] = safe(w["spend"], r4s / 4.0)
    ref = w["roll4_cpl"].fillna(w["hist_cpl"])
    w["expected_leads_log"] = np.log1p(safe(w["spend"], ref))
    return w


def _folds(weeks, n=4):
    """Expanding-window folds on time: always train on earlier weeks, validate on the weeks that follow."""
    import numpy as np
    u = np.sort(weeks.unique())
    if len(u) < n + 2:
        return []
    cuts = np.linspace(len(u) * 0.4, len(u), n + 1).astype(int)
    out = []
    for a, b in zip(cuts[:-1], cuts[1:]):
        tr, va = np.where(weeks.isin(u[:a]))[0], np.where(weeks.isin(u[a:b]))[0]
        if len(tr) >= 30 and len(va) >= 8:
            out.append((tr, va))
    return out


def _pipe(model, feats, linear=False):
    from sklearn.compose import ColumnTransformer
    from sklearn.impute import SimpleImputer
    from sklearn.pipeline import Pipeline
    from sklearn.preprocessing import OneHotEncoder, StandardScaler
    num = [("imp", SimpleImputer(strategy="median", add_indicator=True))] + ([("sc", StandardScaler())] if linear else [])
    pre = ColumnTransformer([("cat", OneHotEncoder(handle_unknown="ignore", min_frequency=2), CATS), ("num", Pipeline(num), feats)])
    return Pipeline([("pre", pre), ("m", model)])


def _candidates(kind, seed):
    from sklearn.ensemble import (ExtraTreesClassifier, ExtraTreesRegressor, GradientBoostingClassifier, GradientBoostingRegressor, HistGradientBoostingClassifier,
                                  HistGradientBoostingRegressor, RandomForestClassifier, RandomForestRegressor)
    from sklearn.dummy import DummyRegressor
    from sklearn.linear_model import LogisticRegression, Ridge
    if kind == "reg":
        return {
            # No correction at all: leads = spend ÷ the segment's recent cost per lead. Every model has to beat this to be used.
            "recent_cost_rule": (DummyRegressor(strategy="constant", constant=0.0), False, {}),
            "ridge": (Ridge(alpha=1.0), True, {"m__alpha": [0.03, 0.1, 0.3, 1, 3, 10, 30]}),
            "random_forest": (RandomForestRegressor(n_estimators=200, min_samples_leaf=3, random_state=seed, n_jobs=-1), False, {"m__n_estimators": [200, 400], "m__min_samples_leaf": [1, 2, 3, 5, 8], "m__max_features": [0.4, 0.6, 0.8, 1.0], "m__max_depth": [None, 8, 14]}),
            "extra_trees": (ExtraTreesRegressor(n_estimators=200, min_samples_leaf=2, random_state=seed, n_jobs=-1), False, {"m__n_estimators": [200, 400], "m__min_samples_leaf": [1, 2, 3, 5], "m__max_features": [0.4, 0.6, 0.8, 1.0]}),
            "hist_gradient_boosting": (HistGradientBoostingRegressor(random_state=seed), False, {"m__learning_rate": [0.03, 0.05, 0.08, 0.12], "m__max_iter": [150, 300, 500], "m__max_leaf_nodes": [7, 15, 31], "m__min_samples_leaf": [5, 10, 20], "m__l2_regularization": [0, 0.1, 1.0]}),
            "gradient_boosting": (GradientBoostingRegressor(random_state=seed), False, {"m__learning_rate": [0.03, 0.06, 0.1], "m__n_estimators": [150, 300, 500], "m__max_depth": [2, 3, 4], "m__subsample": [0.7, 0.85, 1.0]}),
        }
    return {
        "logistic": (LogisticRegression(max_iter=2000, C=1.0), True, {"m__C": [0.03, 0.1, 0.3, 1, 3, 10]}),
        "random_forest": (RandomForestClassifier(n_estimators=200, min_samples_leaf=3, random_state=seed, n_jobs=-1), False, {"m__n_estimators": [200, 400], "m__min_samples_leaf": [1, 2, 3, 5, 8], "m__max_features": [0.4, 0.6, 0.8, "sqrt"], "m__class_weight": [None, "balanced"]}),
        "extra_trees": (ExtraTreesClassifier(n_estimators=200, min_samples_leaf=2, random_state=seed, n_jobs=-1), False, {"m__n_estimators": [200, 400], "m__min_samples_leaf": [1, 2, 3, 5], "m__max_features": [0.4, 0.6, 0.8, "sqrt"]}),
        "hist_gradient_boosting": (HistGradientBoostingClassifier(random_state=seed), False, {"m__learning_rate": [0.03, 0.05, 0.08, 0.12], "m__max_iter": [150, 300, 500], "m__max_leaf_nodes": [7, 15, 31], "m__min_samples_leaf": [5, 10, 20], "m__l2_regularization": [0, 0.1, 1.0]}),
        "gradient_boosting": (GradientBoostingClassifier(random_state=seed), False, {"m__learning_rate": [0.03, 0.06, 0.1], "m__n_estimators": [150, 300, 500], "m__max_depth": [2, 3, 4], "m__subsample": [0.7, 0.85, 1.0]}),
    }


def _reg_acc(y_log, p_log):
    """Volume-weighted accuracy of predicted leads: 1 − Σ|predicted − actual| ÷ Σ actual."""
    import numpy as np
    a, p = np.expm1(y_log), np.clip(np.expm1(p_log), 0, None)
    return float(1 - np.abs(p - a).sum() / max(1e-9, a.sum()))


def _score(kind, y, p, base=None):
    """Regression is learnt as a correction to `base` (log leads expected from the segment's recent cost)."""
    from sklearn.metrics import accuracy_score
    return _reg_acc(y + base, p + base) if kind == "reg" else float(accuracy_score(y, p))


def _reg_scorer(est, X, y):
    b = X["expected_leads_log"].to_numpy()
    return _reg_acc(y.to_numpy() + b, est.predict(X) + b)


def _cv(kind, pipe, X, y, folds):
    import numpy as np
    from sklearn.base import clone
    s = []
    for tr, va in folds:
        m = clone(pipe).fit(X.iloc[tr], y.iloc[tr])
        s.append(_score(kind, y.iloc[va].to_numpy(), m.predict(X.iloc[va]), X["expected_leads_log"].iloc[va].to_numpy()))
    return float(np.mean(s)) if s else float("nan")


def _search(kind, X, y, folds, target, seed, deadline):
    """Tune in rounds until the cross-validated score reaches the target or the time budget ends."""
    import numpy as np
    from sklearn.model_selection import ParameterSampler
    rounds, tried = [], []
    cands = _candidates(kind, seed)
    best = {"cv": -1e9}

    def consider(name, model, linear, feats, params, label):
        pipe = _pipe(model, feats, linear)
        if params:
            pipe.set_params(**params)
        cv = _cv(kind, pipe, X, y, folds)
        tried.append({"model": name, "features": "extended" if len(feats) > len(BASE) else "base", "params": {k[3:]: v for k, v in (params or {}).items()}, "cv": cv, "round": label})
        if cv == cv and cv > best["cv"]:
            best.update(cv=cv, name=name, linear=linear, feats=feats, params=params or {}, model=model)

    # Round 1 — every algorithm at its defaults on the base features.
    for name, (model, linear, _) in cands.items():
        consider(name, model, linear, BASE, None, 1)
    rounds.append({"round": 1, "what": "five algorithms at default settings, base features", "best_cv": best["cv"], "best": best["name"]})
    # Round 2 — extended features (expected leads from the segment's recent cost, longer memory, spend change).
    if time.time() < deadline:
        for name, (model, linear, _) in cands.items():
            consider(name, model, linear, BASE + EXTRA, None, 2)
        rounds.append({"round": 2, "what": "same algorithms with engineered features added", "best_cv": best["cv"], "best": best["name"]})
    # Rounds 3+ — random search of the hyper-parameters of the leading algorithms, widening each round.
    r = 3
    while best["cv"] < target and time.time() < deadline and r <= 6:
        order = sorted({t["model"]: max(x["cv"] for x in tried if x["model"] == t["model"]) for t in tried}.items(), key=lambda kv: -kv[1])
        for name, _ in order[: 2 if r == 3 else 3]:
            model, linear, space = cands[name]
            if not space:
                continue
            for params in ParameterSampler(space, n_iter=6 + 2 * (r - 3), random_state=seed + r):
                if time.time() >= deadline:
                    break
                consider(name, model, linear, best["feats"] if r % 2 else BASE + EXTRA, params, r)
        rounds.append({"round": r, "what": "random search of hyper-parameters on the leading algorithms", "best_cv": best["cv"], "best": best["name"]})
        r += 1
    return best, rounds, sorted(tried, key=lambda t: -(t["cv"] if t["cv"] == t["cv"] else -1e9))[:12]


def _importance(kind, pipe, X, y, feats, seed):
    from sklearn.inspection import permutation_importance
    scorer = _reg_scorer if kind == "reg" else "accuracy"
    try:
        r = permutation_importance(pipe, X, y, n_repeats=4, random_state=seed, scoring=scorer)
        cols = CATS + feats
        return sorted([{"feature": c, "drop_in_accuracy": float(v)} for c, v in zip(cols, r.importances_mean)], key=lambda d: -d["drop_in_accuracy"])[:10]
    except Exception as e:  # importance is a nicety, never a reason to fail the model
        log("importance skipped: %s" % e)
        return []


def _key(p):
    s = "".join(ch if ch.isalnum() else " " for ch in str(p).lower())
    if any(k in s for k in ("meta", "facebook", "instagram")):
        return "meta"
    if any(k in s for k in ("google", "youtube", "search", "pmax", "display")):
        return "google"
    return (s.split() or [""])[0]


def _tokens(s):
    return set(t for t in "".join(ch if ch.isalnum() else " " for ch in str(s).lower()).split() if len(t) > 2)


def model(inp):
    import numpy as np
    import pandas as pd
    t0 = time.time()
    seed = int(inp.get("seed", 42))
    target = float(inp.get("target", 0.95))
    deadline = t0 + float(inp.get("budget_s", 150))
    df = _df(inp.get("rows"))
    if df.empty:
        return {"status": "no_data", "note": "No past campaign rows to learn from."}
    w = _weekly(df)
    weeks = int(w["week"].nunique())
    if len(w) < 120 or weeks < 12:
        return {"status": "not_enough_data", "rows": int(len(w)), "weeks": weeks,
                "note": "Only %d campaign-weeks across %d weeks are stored. A pattern model needs at least 120 campaign-weeks over 12 weeks to be tested honestly; until then AIQ answers from the measured averages." % (len(w), weeks)}
    feats_all = BASE + EXTRA
    X = w[CATS + feats_all].replace([np.inf, -np.inf], np.nan)
    u = np.sort(w["week"].unique())
    cut = u[int(len(u) * 0.8)]
    tr, te = (w["week"] < cut).to_numpy(), (w["week"] >= cut).to_numpy()
    # A segment in its first week has no cost of its own yet: expect the training period's overall cost per lead.
    prior_cpl = float(w.loc[tr, "spend"].sum() / max(1.0, w.loc[tr, "leads"].sum()))
    X["expected_leads_log"] = X["expected_leads_log"].fillna(np.log1p(w["spend"] / prior_cpl))
    out = {"status": "ready", "target": target, "campaign_weeks": int(len(w)), "weeks": weeks, "train_rows": int(tr.sum()), "holdout_rows": int(te.sum()),
           "holdout_from": pd.Timestamp(cut).date().isoformat(), "split": "the most recent 20% of weeks are held out and never seen in training or tuning"}
    half = t0 + (deadline - t0) * 0.5
    fitted = {}
    for kind, dl in (("reg", half), ("clf", deadline)):
        if kind == "reg":
            y = np.log1p(w["leads"]) - X["expected_leads_log"]
            label = "leads from a week's spend (the segment's recent cost per lead, corrected by the learnt pattern)"
        else:
            med = float((w.loc[tr & (w["leads"] > 0), "spend"] / w.loc[tr & (w["leads"] > 0), "leads"]).median())
            y = ((w["leads"] > 0) & (w["spend"] / w["leads"].where(w["leads"] > 0) <= med)).astype(int)
            label = "whether a campaign-week comes in at or under the typical cost per lead (%.0f)" % med
        Xtr, ytr, Xte, yte = X[tr].reset_index(drop=True), y[tr].reset_index(drop=True), X[te].reset_index(drop=True), y[te].reset_index(drop=True)
        folds = _folds(w.loc[tr, "week"].reset_index(drop=True))
        if not folds or (kind == "clf" and ytr.nunique() < 2):
            out[kind] = {"status": "not_enough_data", "predicts": label}
            continue
        log("AIQ model: tuning the %s model on %d campaign-weeks" % ("regression" if kind == "reg" else "classification", int(tr.sum())))
        best, rounds, tried = _search(kind, Xtr, ytr, folds, target, seed, dl)
        pipe = _pipe(best["model"], best["feats"], best["linear"])
        pipe.set_params(**best["params"])
        cols = CATS + best["feats"]
        pipe.fit(Xtr[cols], ytr)
        pred = pipe.predict(Xte[cols])
        bte = Xte["expected_leads_log"].to_numpy()
        acc = _score(kind, yte.to_numpy(), pred, bte)
        m = {"predicts": label, "algorithm": best["name"], "features": "extended" if len(best["feats"]) > len(BASE) else "base", "params": {k[3:]: v for k, v in best["params"].items()},
             "cv_accuracy": best["cv"], "holdout_accuracy": acc, "target": target, "status": "ready" if acc >= target else "below_target", "rounds": rounds, "candidates": tried,
             "importance": _importance(kind, pipe, Xte[cols], yte, best["feats"], seed)}
        if kind == "reg":
            from sklearn.metrics import r2_score
            a, p = np.expm1(yte.to_numpy() + bte), np.clip(np.expm1(pred + bte), 0, None)
            naive = np.clip(np.expm1(bte), 0, None)
            m.update(accuracy_definition="1 − Σ|predicted leads − actual leads| ÷ Σ actual leads, on the held-out weeks", r2=float(r2_score(a, p)), mae_leads=float(np.abs(p - a).mean()),
                     total_actual=float(a.sum()), total_predicted=float(p.sum()), total_error=float(abs(p.sum() - a.sum()) / max(1e-9, a.sum())), period_total_accuracy=float(1 - abs(p.sum() - a.sum()) / max(1e-9, a.sum())),
                     baseline_accuracy=float(1 - np.abs(naive - a).sum() / max(1e-9, a.sum())), baseline="spend ÷ the segment's own last-4-week cost per lead")
        else:
            from sklearn.metrics import balanced_accuracy_score, confusion_matrix, f1_score, roc_auc_score
            base = float(max(yte.mean(), 1 - yte.mean()))
            m.update(accuracy_definition="share of held-out campaign-weeks classified correctly", balanced_accuracy=float(balanced_accuracy_score(yte, pred)), f1=float(f1_score(yte, pred, zero_division=0)),
                     baseline_accuracy=base, baseline="always guessing the more common class", confusion=confusion_matrix(yte, pred, labels=[0, 1]).tolist(), typical_cpl=med)
            try:
                m["roc_auc"] = float(roc_auc_score(yte, pipe.predict_proba(Xte[cols])[:, 1]))
            except Exception:
                pass
        if m["status"] == "below_target":
            why = []
            if int(tr.sum()) < 1500:
                why.append("only %d campaign-weeks of history to learn from" % int(tr.sum()))
            if acc - m["baseline_accuracy"] < 0.02:
                why.append("the simple baseline is already about as good, so the remaining error is week-to-week noise the history cannot explain")
            why.append("tuning ran %d rounds and %d configurations without reaching %.0f%% on unseen weeks" % (len(rounds), len(tried), target * 100))
            m["why_below_target"] = why
        out[kind] = m
        fitted[kind] = (pipe, cols)
    states = [out.get(k, {}).get("status") for k in ("reg", "clf")]
    out["status"] = "ready" if all(s == "ready" for s in states) else "below_target" if any(s in ("ready", "below_target") for s in states) else "not_enough_data"

    # Learnt patterns, in plain numbers: what the held-out weeks actually cost by platform · medium.
    recent = w[w["week"] >= u[max(0, len(u) - 8)]]
    pat = recent.groupby(["platform", "medium"], as_index=False)[["spend", "leads", "clicks"]].sum()
    pat = pat[pat["leads"] > 0]
    pat["cpl_last_8_weeks"] = pat["spend"] / pat["leads"]
    out["recent_cost_by_medium"] = pat.sort_values("cpl_last_8_weeks")[["platform", "medium", "spend", "leads", "cpl_last_8_weeks"]].head(20).to_dict("records")

    # Apply to the plan: what the learnt pattern says each line will cost, next to the benchmark the plan used.
    plan, n_weeks = inp.get("plan") or [], max(1.0, float(inp.get("weeks") or 4))
    preds = []
    if plan and "reg" in fitted:
        pipe, cols = fitted["reg"]
        last = w[w["week"] >= u[max(0, len(u) - 4)]]
        for line in plan:
            pk, mt = _key(line.get("platform")), _tokens(line.get("medium"))
            hit = last[[(_key(p) == pk) and (len(mt & _tokens(md)) / max(1, min(len(mt), len(_tokens(md)))) >= 0.5) for p, md in zip(last["platform"], last["medium"])]]
            budget = float(line.get("budget") or 0)
            if hit.empty or hit["leads"].sum() <= 0 or budget <= 0:
                preds.append({"campaign_name": line.get("campaign_name"), "predicted_leads": None, "reason": "no recent history for this medium in the connected accounts — the plan's benchmark stands unchallenged"})
                continue
            weekly = budget / n_weeks
            sp, ld, ck, im = (float(hit[c].sum()) for c in ("spend", "leads", "clicks", "impressions"))
            segs = max(1, hit.groupby(["platform", "medium", "campaign"]).ngroups)
            weekly = weekly / segs  # the model learnt at campaign level: predict one typical campaign of this medium, then scale back up
            seen_max = float(w.loc[w["medium"].isin(hit["medium"].unique()), "spend"].max())
            row = {"platform": hit["platform"].mode().iat[0], "medium": hit["medium"].mode().iat[0], "objective": hit["objective"].mode().iat[0], "log_spend": math.log1p(weekly), "month": int(inp.get("month") or last["month"].mode().iat[0]),
                   "woy": int(last["woy"].max()), "age_weeks": int(hit["age_weeks"].median()), "lag1_cpl": sp / ld, "lag2_cpl": sp / ld, "lag1_ctr": _div(ck, im), "lag1_lead_rate": _div(ld, ck), "lag1_log_spend": math.log1p(sp / 4 / segs),
                   "lag1_log_leads": math.log1p(ld / 4 / segs), "roll4_cpl": sp / ld, "roll4_lead_rate": _div(ld, ck), "roll4_ctr": _div(ck, im), "roll4_log_spend": math.log1p(sp / 4 / segs), "roll8_cpl": sp / ld,
                   "hist_cpl": sp / ld, "seg_weeks_with_leads": 4, "spend_vs_roll4": weekly / max(1e-9, sp / 4 / segs), "expected_leads_log": math.log1p(weekly / (sp / ld))}
            leads = float(np.clip(np.expm1(pipe.predict(pd.DataFrame([row])[cols])[0] + row["expected_leads_log"]), 0, None)) * n_weeks * segs
            weekly = weekly * segs
            bench = line.get("cpl")
            preds.append({"campaign_name": line.get("campaign_name"), "platform": line.get("platform"), "medium": line.get("medium"), "budget": budget, "predicted_leads": leads, "predicted_cpl": _div(budget, leads),
                          "benchmark_cpl": bench, "plan_leads": line.get("est_leads"), "recent_measured_cpl": sp / ld,
                          "extrapolated": weekly > seen_max * 1.5, "note": "weekly spend is above anything this medium has run at — treat as an extrapolation" if weekly > seen_max * 1.5 else ""})
        out["plan_predictions"] = preds
        ok = [p for p in preds if p.get("predicted_leads")]
        if ok:
            out["plan_summary"] = {"lines_predicted": len(ok), "lines_without_history": len(preds) - len(ok), "predicted_leads": sum(p["predicted_leads"] for p in ok),
                                   "plan_leads_same_lines": sum(float(p.get("plan_leads") or 0) for p in ok), "budget_same_lines": sum(p["budget"] for p in ok)}
    if inp.get("model_dir") and fitted:
        try:
            import joblib
            os.makedirs(inp["model_dir"], exist_ok=True)
            joblib.dump({k: v[0] for k, v in fitted.items()}, os.path.join(inp["model_dir"], "aiq-models.joblib"))
            out["path"] = os.path.join(inp["model_dir"], "aiq-models.joblib")
        except Exception as e:
            log("model not saved: %s" % e)
    out["seconds"] = round(time.time() - t0, 1)
    return out


# ───────────────────────── live reading of a site ─────────────────────────

def scrape(inp):
    from pcm.crawl import crawl_site
    urls = [u for u in (inp.get("urls") or []) if str(u).startswith(("http://", "https://"))][:3]
    if not urls:
        return {"pages": [], "gaps": ["no URL to read"], "method": "none"}
    r = crawl_site(urls, max_pages=int(inp.get("max_pages", 6)), budget_s=int(inp.get("budget_s", 45)), label=inp.get("label") or "site", selenium=True, selenium_pages=3, apify_token=inp.get("apify_token") or None)
    pages = []
    for p in r["pages"][: int(inp.get("max_pages", 6))]:
        pages.append({"url": p.get("url"), "kind": p.get("kind"), "title": p.get("title"), "meta_description": p.get("meta_description"), "h1": (p.get("h1") or [])[:3], "h2": (p.get("h2") or [])[:10],
                      "ctas": (p.get("ctas") or [])[:10], "forms": len(p.get("forms") or []), "prices": [x.get("text") for x in (p.get("prices") or [])[:8]], "tracking": p.get("tracking"),
                      "whatsapp": bool(p.get("whatsapp")), "word_count": p.get("word_count"), "text": (p.get("text") or "")[:1500]})
    return {"pages": pages, "method": r["method"], "notes": r["notes"], "gaps": r["gaps"], "seconds": r["seconds"], "read_at": time.strftime("%Y-%m-%d %H:%M UTC", time.gmtime())}


COMMANDS = {"aiq_analyze": analyze, "aiq_model": model, "aiq_scrape": scrape}
