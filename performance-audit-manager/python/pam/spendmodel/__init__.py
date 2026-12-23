"""Competitor spend model and its display rules (slice D, SPEC "Competitor modelling and the accuracy framework").

What is learnt: the log of DAILY SPEND PER ACTIVE AD, from a brand's public footprint (active-ad count, median run
days, new creatives per week, format mix, placements) plus category, geography and platform.

Method actually used (pymc is not installed, so this is NOT the hierarchical Bayesian regression the product
document names): a regularised log-linear model — scikit-learn `BayesianRidge` on standardised footprint features
with one-hot category / geography / platform effects. The ridge prior shrinks every category effect towards the
global mean, which approximates partial pooling by category: a thin category borrows the global level. A between-
brand variance is estimated from the training residuals and added to the predictive variance, so the 80% band
reflects that a new brand is not one of the training brands.

Validation: leave ONE BRAND out at a time (never a row): pairwise ranking accuracy and 80%-band coverage are
measured only on brands the model did not train on. Accuracy is measured, never promised.
"""
import math

from pam.util import log

Z80 = 1.2816  # two-sided 80% band of a normal
TARGETS = {"pairwise": 0.90, "spend_band": 0.80, "activity": 0.95, "themes": 0.90}
MIN_BRANDS = 8
DRIFT_POINTS = 0.10
METHOD = ("Regularised log-linear model (scikit-learn BayesianRidge) of daily spend per active ad on the public footprint, with category, "
          "geography and platform effects shrunk towards the global mean (an approximation of partial pooling by category; not a full hierarchical Bayesian model)")
NUM = ["log_active", "log_run_days", "log_new_pw", "video_share", "carousel_share", "log_placements"]


def _f(v, d=0.0):
    try:
        x = float(v)
        return x if math.isfinite(x) else d
    except (TypeError, ValueError):
        return d


def _days(month):
    import calendar
    try:
        y, m = int(str(month)[:4]), int(str(month)[5:7])
        return calendar.monthrange(y, m)[1]
    except (ValueError, IndexError):
        return 30


def features(fp):
    """Footprint → numeric feature row. Missing parts are 0 (the standardiser centres them)."""
    fp = fp or {}
    mix = fp.get("format_mix") or {}
    tot = sum(_f(v) for v in mix.values()) or 0.0
    share = lambda keys: (sum(_f(mix.get(k)) for k in keys) / tot) if tot else 0.0  # noqa: E731
    return {
        "log_active": math.log(max(_f(fp.get("active_ads")), 1.0)),
        "log_run_days": math.log1p(max(_f(fp.get("run_days")), 0.0)),
        "log_new_pw": math.log1p(max(_f(fp.get("new_creatives_per_week")), 0.0)),
        "video_share": _f(fp.get("video_share"), share(["video"])),
        "carousel_share": _f(fp.get("carousel_share"), share(["carousel", "dco", "multi_image"])),
        "log_placements": math.log1p(max(_f(fp.get("placements")), 0.0)),
    }


def _design(rows, cats, geos, plats, mu=None, sd=None):
    import numpy as np
    X = np.array([[r["x"][k] for k in NUM] for r in rows], dtype=float)
    if mu is None:
        mu = X.mean(axis=0)
        sd = X.std(axis=0)
        sd[sd < 1e-9] = 1.0
    X = (X - mu) / sd
    D = np.zeros((len(rows), len(cats) + len(geos) + len(plats)))
    for i, r in enumerate(rows):
        if r["category"] in cats:
            D[i, cats.index(r["category"])] = 1.0
        if r["geo"] in geos:
            D[i, len(cats) + geos.index(r["geo"])] = 1.0
        if r["platform"] in plats:
            D[i, len(cats) + len(geos) + plats.index(r["platform"])] = 1.0
    return np.hstack([X, D]), mu, sd


def _fit(train):
    """→ a predictor closure and the pieces needed for the band."""
    import numpy as np
    from sklearn.linear_model import BayesianRidge
    cats = sorted(set(r["category"] for r in train))
    geos = sorted(set(r["geo"] for r in train))
    plats = sorted(set(r["platform"] for r in train))
    # A dummy that is the same for every row carries nothing (the intercept has it).
    cats = cats if len(cats) > 1 else []
    geos = geos if len(geos) > 1 else []
    plats = plats if len(plats) > 1 else []
    X, mu, sd = _design(train, cats, geos, plats)
    y = np.array([r["y"] for r in train], dtype=float)
    m = BayesianRidge(fit_intercept=True, compute_score=False)
    m.fit(X, y)
    resid = y - m.predict(X)
    # Between-brand variance: brands differ by more than the row noise explains.
    by = {}
    for r, e in zip(train, resid):
        by.setdefault(r["brand"], []).append(float(e))
    means = np.array([np.mean(v) for v in by.values()])
    within = float(np.mean([np.var(v) for v in by.values()])) if by else 0.0
    n_avg = float(np.mean([len(v) for v in by.values()])) if by else 1.0
    tau2 = max(0.0, float(np.var(means, ddof=1) if len(means) > 1 else 0.0) - within / max(n_avg, 1.0))
    cat_sd = float(np.std(m.coef_[len(NUM):len(NUM) + len(cats)])) if cats else 0.0

    def predict(rows):
        Xp, _, _ = _design(rows, cats, geos, plats, mu, sd)
        mean, std = m.predict(Xp, return_std=True)
        out = []
        for r, a, s in zip(rows, mean, std):
            extra = cat_sd ** 2 if (cats and r["category"] not in cats) else 0.0   # an unseen category sits at the global mean, with the spread of the known ones
            out.append((float(a), float(math.sqrt(s * s + tau2 + extra))))
        return out
    return predict, {"cats": cats, "tau": math.sqrt(tau2), "sigma": float(math.sqrt(1.0 / m.alpha_)) if m.alpha_ > 0 else None,
                     "coef": dict(zip(NUM, [float(c) for c in m.coef_[:len(NUM)]])), "category_effects": dict(zip(cats, [float(c) for c in m.coef_[len(NUM):len(NUM) + len(cats)]]))}


def _rows(points):
    rows = []
    for p in points or []:
        fp = p.get("footprint") or {}
        active = _f(fp.get("active_ads"))
        truth = _f(p.get("truth"))
        if active < 1 or truth <= 0:
            continue
        days = _days(p.get("month"))
        rows.append({"brand": str(p.get("brand_key")), "category": str(p.get("category_key") or ""), "geo": str(p.get("geo") or ""), "platform": str(p.get("platform") or ""),
                     "month": str(p.get("month"))[:7], "x": features(fp), "exposure": math.log(active * days), "y": math.log(truth / (active * days)), "truth": truth})
    return rows


def sig_floor(v, digits=2):
    if v is None or v <= 0:
        return v
    e = math.floor(math.log10(v)) - (digits - 1)
    return math.floor(v / 10 ** e) * 10 ** e


def sig_ceil(v, digits=2):
    if v is None or v <= 0:
        return v
    e = math.floor(math.log10(v)) - (digits - 1)
    return math.ceil(v / 10 ** e) * 10 ** e


def validate(rows):
    """Leave one brand out. → metrics measured only on held-out brands."""
    brands = sorted(set(r["brand"] for r in rows))
    held = []
    for b in brands:
        train = [r for r in rows if r["brand"] != b]
        test = [r for r in rows if r["brand"] == b]
        predict, _ = _fit(train)
        for r, (mu, sd) in zip(test, predict(test)):
            held.append({"brand": b, "platform": r["platform"], "month": r["month"], "true_log": r["y"] + r["exposure"], "pred_log": mu + r["exposure"],
                         "low": mu - Z80 * sd + r["exposure"], "high": mu + Z80 * sd + r["exposure"]})
    inside = [1.0 if h["low"] <= h["true_log"] <= h["high"] else 0.0 for h in held]
    coverage = sum(inside) / len(inside) if inside else None
    ok = tot = 0
    groups = {}
    for h in held:
        groups.setdefault((h["platform"], h["month"]), []).append(h)
    for g in groups.values():
        for i in range(len(g)):
            for j in range(i + 1, len(g)):
                if g[i]["brand"] == g[j]["brand"] or g[i]["true_log"] == g[j]["true_log"]:
                    continue
                tot += 1
                if (g[i]["pred_log"] - g[j]["pred_log"]) * (g[i]["true_log"] - g[j]["true_log"]) > 0:
                    ok += 1
    pairwise = (ok / float(tot)) if tot else None
    ape = [abs(math.exp(h["pred_log"]) - math.exp(h["true_log"])) / math.exp(h["true_log"]) for h in held]
    ape.sort()
    mape = (sum(ape) / len(ape)) if ape else None
    by_plat = {}
    for p in sorted(set(h["platform"] for h in held)):
        hs = [h for h in held if h["platform"] == p]
        by_plat[p] = {"points": len(hs), "band_coverage": sum(1.0 for h in hs if h["low"] <= h["true_log"] <= h["high"]) / len(hs)}
    return {"pairwise_accuracy": pairwise, "pairs": tot, "band_coverage": coverage, "mape": mape, "median_ape": ape[len(ape) // 2] if ape else None, "held_out_points": len(held), "by_platform": by_plat}


def display_rules(model, modelled_ok=True, targets=None):
    """The SPEC's display rules, applied mechanically. `model` = {status, pairwise_accuracy, band_coverage, paused[]}.

    - fewer than the minimum calibration brands → "not_calibrated": no spend range, no rank.
    - rank is shown only if pairwise accuracy on held-out brands meets its target.
    - spend is always a low–high range, never a point; if the band's coverage misses its target it is "directional".
    - a metric whose accuracy drifted more than 10 points since the last calibration is paused.
    - when the user has not agreed to modelled data, figures are computed but not shown.
    """
    t = dict(TARGETS)
    t.update(targets or {})
    status = model.get("status")
    paused = set(model.get("paused") or [])
    pw, cov = model.get("pairwise_accuracy"), model.get("band_coverage")
    acc = {
        "pairwise": {"target": t["pairwise"], "measured": pw, "label": "not_calibrated" if status == "not_calibrated" or pw is None else ("validated" if pw >= t["pairwise"] else "directional")},
        "spend_band": {"target": t["spend_band"], "measured": cov, "label": "not_calibrated" if status == "not_calibrated" or cov is None else ("range" if cov >= t["spend_band"] else "directional")},
    }
    rank = {"shown": False, "why_not": ""}
    spend = {"shown": False, "label": acc["spend_band"]["label"], "why_not": ""}
    ask = "Modelled competitor figures are computed but hidden: nobody has yet confirmed on the brief that modelled data may be used for this audit."
    if status == "not_calibrated":
        why = "The spend model is not calibrated: it needs at least %d client brands with a public footprint and true spend, and has %d." % (int(model.get("min_brands") or MIN_BRANDS), int(model.get("n_brands") or 0))
        rank["why_not"] = spend["why_not"] = why
    else:
        if "pairwise" in paused:
            rank["why_not"] = "Paused: pairwise ranking accuracy drifted more than 10 points since the last calibration."
            acc["pairwise"]["label"] = "directional"
        elif pw is None or pw < t["pairwise"]:
            rank["why_not"] = "Not shown: pairwise ranking accuracy on held-out brands is %s, below the %d%% target." % ("not measurable" if pw is None else "%d%%" % round(pw * 100), round(t["pairwise"] * 100))
        elif modelled_ok is not True:
            rank["why_not"] = ask
        else:
            rank["shown"] = True
        if "spend_band" in paused:
            spend["why_not"] = "Paused: the spend band's coverage drifted more than 10 points since the last calibration."
            spend["label"] = acc["spend_band"]["label"] = "directional"
        elif modelled_ok is not True:
            spend["why_not"] = ask
        else:
            spend["shown"] = True
    return {"rank": rank, "spend": spend, "accuracy": acc, "targets": t}


def fit(inp):
    """{points:[{brand_key, category_key, geo, platform, month, footprint, truth}], predict:[{key, platform, category_key, geo, month?, footprint}],
        min_brands?: 8, baseline?: {pairwise_accuracy, band_coverage}, modelled_ok?: bool}
    → {model, display, predictions[{key, platform, low, high, mid, days, category_seen}]}"""
    min_brands = int(inp.get("min_brands") or MIN_BRANDS)
    rows = _rows(inp.get("points"))
    brands = sorted(set(r["brand"] for r in rows))
    model = {"status": "ready", "n_brands": len(brands), "n_points": len(rows), "min_brands": min_brands, "method": METHOD, "validation": "leave-one-brand-out",
             "pairwise_accuracy": None, "band_coverage": None, "mape": None, "paused": [], "drift": {}}
    preds = []
    if len(brands) < min_brands:
        model["status"] = "not_calibrated"
        log("spend model: %d calibration brand(s), %d needed — not calibrated, no spend range is produced" % (len(brands), min_brands))
        return {"model": model, "display": display_rules(model, inp.get("modelled_ok")), "predictions": preds}

    v = validate(rows)
    model.update({k: v[k] for k in ("pairwise_accuracy", "band_coverage", "mape", "median_ape", "pairs", "held_out_points", "by_platform")})
    log("spend model: %d brands, %d brand-months; held-out pairwise accuracy %.0f%% over %d pairs, 80%% band covers %.0f%% of true values" % (
        len(brands), len(rows), 100 * (v["pairwise_accuracy"] or 0), v["pairs"], 100 * (v["band_coverage"] or 0)))
    base = inp.get("baseline") or {}
    for metric, key in (("pairwise", "pairwise_accuracy"), ("spend_band", "band_coverage")):
        b, now = base.get(key), model.get(key)
        if b is not None and now is not None:
            model["drift"][metric] = round(float(now) - float(b), 4)
            if float(b) - float(now) > DRIFT_POINTS + 1e-9:
                model["paused"].append(metric)
    if model["paused"]:
        model["status"] = "paused"
        log("spend model: %s drifted more than 10 points since the last calibration — paused" % ", ".join(model["paused"]))

    predict, info = _fit(rows)
    model.update({"between_brand_sd": info["tau"], "noise_sd": info["sigma"], "coefficients": info["coef"], "category_effects": info["category_effects"]})
    targets = []
    for i, p in enumerate(inp.get("predict") or []):
        fp = p.get("footprint") or {}
        active = _f(fp.get("active_ads"))
        if active < 1:
            preds.append({"i": i, "key": p.get("key"), "platform": p.get("platform"), "low": None, "high": None, "mid": None, "note": "no active ads seen on this platform"})
            continue
        days = _days(p.get("month")) if p.get("month") else 30
        targets.append((i, p, {"brand": "?", "category": str(p.get("category_key") or ""), "geo": str(p.get("geo") or ""), "platform": str(p.get("platform") or ""), "x": features(fp)}, active, days))
    if targets:
        for (i, p, r, active, days), (mu, sd) in zip(targets, predict([t[2] for t in targets])):
            scale = active * days
            preds.append({"i": i, "key": p.get("key"), "platform": p.get("platform"), "low": sig_floor(math.exp(mu - Z80 * sd) * scale), "high": sig_ceil(math.exp(mu + Z80 * sd) * scale),
                          "mid": math.exp(mu) * scale, "days": days, "category_seen": (not info["cats"]) or r["category"] in info["cats"]})
    preds.sort(key=lambda x: x.pop("i"))
    return {"model": model, "display": display_rules(model, inp.get("modelled_ok")), "predictions": preds}


def traffic(inp):
    """Organic search traffic: the median of the available third-party sources, corrected by the category's bias against
    client truth where client truth exists; otherwise a range that says it is uncorrected.
    {targets:[{key, sources:{name: est}}], calibration:[{brand_key, category_key, footprint:{est_traffic:{name: est}}, truth}], category_key, min_brands?: 3}
    → {targets:[{key, low, high, mid, sources_used, corrected}], category:{brands, bias, error_pct, corrected, note}}"""
    def med(vals):
        v = sorted(x for x in vals if x is not None and x > 0)
        if not v:
            return None
        h = len(v) // 2
        return v[h] if len(v) % 2 else (v[h - 1] + v[h]) / 2.0

    cat = str(inp.get("category_key") or "")
    by = {}
    for p in inp.get("calibration") or []:
        if str(p.get("category_key") or "") != cat:
            continue
        est = med([_f(x, None) for x in ((p.get("footprint") or {}).get("est_traffic") or {}).values()])
        tr = _f(p.get("truth"), None)
        if est and tr and tr > 0:
            by.setdefault(str(p.get("brand_key")), []).append(math.log(tr / est))
    brands = sorted(by)
    need = int(inp.get("min_brands") or 3)
    info = {"brands": len(brands), "bias": None, "error_pct": None, "corrected": False, "note": ""}
    lo_f, hi_f, bias = 0.5, 2.0, 1.0
    if len(brands) >= need:
        bm = dict((b, sum(v) / len(v)) for b, v in by.items())
        # Leave one brand out: the error of a brand corrected by the bias of the others.
        errs = []
        for b in brands:
            others = [bm[o] for o in brands if o != b]
            errs.append(abs(math.exp(med_signed(others) - bm[b]) - 1.0))
        allv = sorted(bm.values())
        centre = med_signed(allv)
        bias = math.exp(centre)
        dev = sorted(x - centre for x in allv)
        lo_f = math.exp(dev[max(0, int(math.floor(0.1 * (len(dev) - 1))))])
        hi_f = math.exp(dev[min(len(dev) - 1, int(math.ceil(0.9 * (len(dev) - 1))))])
        errs.sort()
        info.update({"bias": bias, "error_pct": errs[len(errs) // 2] * 100.0, "corrected": True,
                     "note": "Corrected by this category's bias against %d client brands' Search Console clicks (error measured leaving one brand out)." % len(brands)})
    else:
        info["note"] = ("No bias correction: client truth exists for %d brand(s) in this category and %d are needed. The range is the third-party estimate "
                        "halved and doubled — an assumed band, not a measured one." % (len(brands), need))
    out = []
    for t in inp.get("targets") or []:
        src = dict((k, _f(v, None)) for k, v in (t.get("sources") or {}).items())
        vals = [v for v in src.values() if v is not None and v > 0]
        m = med(vals)
        if m is None:
            out.append({"key": t.get("key"), "low": None, "high": None, "mid": None, "sources_used": [], "corrected": info["corrected"]})
            continue
        low, high = m * bias * lo_f, m * bias * hi_f
        if not info["corrected"] and len(vals) > 1:   # the sources themselves disagree: the band must at least span them
            low, high = min(low, min(vals)), max(high, max(vals))
        out.append({"key": t.get("key"), "low": sig_floor(low), "high": sig_ceil(high), "mid": m * bias, "sources_used": sorted(k for k, v in src.items() if v), "corrected": info["corrected"]})
    return {"targets": out, "category": info}


def med_signed(vals):
    v = sorted(vals)
    h = len(v) // 2
    return v[h] if len(v) % 2 else (v[h - 1] + v[h]) / 2.0


COMMANDS = {"spendmodel_fit": fit, "spendmodel_traffic": traffic, "spendmodel_display": lambda inp: display_rules(inp.get("model") or {}, inp.get("modelled_ok"), inp.get("targets"))}
