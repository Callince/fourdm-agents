"""bmm.segmodel — behavioural audience segments, their movement and a propensity model.

Commands
  segmodel_fit         rows csv -> features -> k-means baseline against a Keras autoencoder embedding -> profiled segments
                       (also runs the trend and the propensity model in the same process when asked, to load TensorFlow once)
  segmodel_trend       assign the comparison period to the fitted segments and report how each one moved
  segmodel_propensity  probability that a visit group / user reaches a key event, on a time-split holdout

Heavy libraries are imported inside the functions. BMM_NO_TF=1 forces the scikit-learn baseline paths.
"""
import hashlib
import os
import time
from bmm.util import log, safe_div
from .fmt import diff_prop, fmt_int

DEFAULT_K = [3, 4, 5, 6, 7, 8]
MIN_ROWS = {"cell": 24, "user": 200}


def _read(path, delete=True):
    import pandas as pd
    if not path or not os.path.exists(path):
        raise ValueError("segmodel: the rows file is missing")
    try:
        return pd.read_csv(path, keep_default_na=False, na_values=[""], low_memory=False)
    finally:
        if delete:
            try:
                os.remove(path)
            except OSError:
                pass


def _slice(df, p):
    if not p or "date" not in df.columns:
        return df
    d = df["date"].astype(str).str[:10]
    return df[(d >= p["from"]) & (d <= p["to"])]


def _units(df, level, pages):
    from . import features as F
    return F.build_users(df) if level == "user" else F.build_cells(df, pages)


def _method_text(level, compared, chosen, n_rows):
    what = "users" if level == "user" else "visit groups"
    st = chosen["stability"]["overall"]
    core = "(k=%d, silhouette %s, bootstrap Jaccard stability %s over %d resamples)" % (
        chosen["k"], "%.2f" % chosen["silhouette"] if chosen["silhouette"] is not None else "n/a", "%.2f" % st if st is not None else "n/a", compared["resamples"])
    if chosen["kind"] == "autoencoder":
        return "K-means on a 4-d Keras autoencoder embedding of %s %s %s; silhouette measured in the original standardised space." % (fmt_int(n_rows), what, core)
    return "K-means on robust-standardised features of %s %s %s." % (fmt_int(n_rows), what, core)


def _trend(units_cmp, scaler, chosen_kind, centers, encoder, emb_stats, segments, level):
    """How each fitted segment moved: comparison-period rows are assigned to the nearest fitted centre."""
    from . import features as F
    from .cluster import assign
    if units_cmp is None or not len(units_cmp):
        return None
    Xc = F.transform(units_cmp, scaler)
    lab = assign(Xc, chosen_kind, centers, encoder, emb_stats)
    tot_b = float(units_cmp["w"].sum())
    tot_n = sum(s["size"] for s in segments)
    out = []
    for s in segments:
        m = lab == s["idx"]
        seg = units_cmp[m]
        wb = float(seg["w"].sum())
        nb, kb = float(seg["conv_n"].sum()), float(seg["conv_k"].sum())
        d = diff_prop(kb, nb, s["converting"], s["size"] if level == "user" else s["sessions"])
        rate_b = safe_div(kb, nb)
        out.append({
            "idx": s["idx"], "size_before": wb, "size_now": s["size"], "size_change": safe_div(s["size"] - wb, wb),
            "share_before": safe_div(wb, tot_b), "share_now": safe_div(s["size"], tot_n),
            "share_change_pts": (safe_div(s["size"], tot_n) - safe_div(wb, tot_b)) if tot_b and tot_n and safe_div(wb, tot_b) is not None else None,
            "rate_before": rate_b, "rate_now": s["key_event_rate"], "rate_change": d["delta"], "rate_low": d["low"], "rate_high": d["high"],
            "rate_significant": d["significant"], "rate_change_rel": safe_div(d["delta"], rate_b) if d["delta"] is not None else None,
            "engaged_before": safe_div(float(seg["engaged_sessions"].sum()), float(seg["sessions"].sum())), "engaged_now": s["engaged_rate"],
            "rows_before": int(m.sum()),
        })
    return {"segments": out, "total_before": tot_b, "total_now": tot_n,
            "method": "Comparison-period rows were assigned to the nearest fitted segment centre; rate changes carry a 95% interval for a difference of two proportions."}


def _apply_trend_tiers(segments, trend):
    from .profile import fmt_pct
    if not trend:
        return
    by = {t["idx"]: t for t in trend["segments"]}
    for s in segments:
        t = by.get(s["idx"])
        s["trend"] = t
        if t and t.get("rate_significant") and (t.get("rate_change") or 0) < 0 and (t.get("rate_change_rel") or 0) <= -0.15 and s["tier"] != "cold":
            s["tier"] = "at_risk"
            s["tier_reason"] = "Its key-event rate fell from %s to %s against the comparison period, and the interval of the fall excludes zero." % (fmt_pct(t["rate_before"], 2), fmt_pct(t["rate_now"], 2))


def fit(inp):
    import numpy as np
    from . import features as F
    from . import cluster as C
    from . import profile as P
    t0 = time.time()
    level = inp.get("level") or "cell"
    seed = int(inp.get("seed", 7))
    fast = bool(inp.get("fast"))
    k_range = [int(k) for k in (inp.get("k_range") or DEFAULT_K)]
    period, compare = inp.get("period"), inp.get("compare")
    pages = inp.get("pages") or {}
    gaps = []
    df = _read(inp.get("rows"), delete=not inp.get("keep_rows"))
    now = _slice(df, period) if level != "user" else df
    units, specs, notes = _units(now, level, pages)
    gaps += notes
    if level != "user" and not pages:
        gaps.append("The site's pages have not been read yet, so page types come from path rules (for example a path with 'price' is a pricing page).")
    need = MIN_ROWS.get(level, 24)
    if len(units) < need:
        return {"level": level, "fitted": False, "segments": [], "compared": None, "method": "No segments: too little data.",
                "gaps": gaps + ["Too little data to form segments: %d %s in this period, and the method needs at least %d." % (len(units), "users" if level == "user" else "visit groups", need)],
                "overall": P.overall_of(units, level) if len(units) else None, "ms": int((time.time() - t0) * 1000)}
    log("%s level: %s %s, %s sessions" % (level, fmt_int(len(units)), "users" if level == "user" else "visit groups", fmt_int(units["sessions"].sum())))
    scaler = F.fit_scaler(units, specs)
    X = F.transform(units, scaler)
    w = units["w"].to_numpy(float)
    k_range = [k for k in k_range if 2 <= k < len(units)] or [2]
    chosen, compared = C.fit_segments(X, w, level, k_range, seed, fast)
    labels = chosen["labels"]
    overall = P.overall_of(units, level)
    segments = P.profile_segments(units, labels, scaler, level, chosen["stability"], overall)
    pts, cents, expl = P.map_points(chosen["space"], units, labels, level, seed)
    for s in segments:
        c = next((c for c in cents if c["seg"] == s["idx"]), None)
        s["xy"] = {"x": c["x"], "y": c["y"]} if c else None
    # the comparison period, assigned to the same segments
    trend = None
    if compare and level != "user":
        cmp_df = _slice(df, compare)
        if len(cmp_df) and float(cmp_df["sessions"].sum()) > 0:
            cu, _, _ = F.build_cells(cmp_df, pages)
            trend = _trend(cu, scaler, chosen["kind"], chosen["centers"], chosen["encoder"], chosen["emb_stats"], segments, level)
        else:
            gaps.append("There is no GA4 data for the comparison period (%s to %s), so segment movement is not shown." % (compare["from"], compare["to"]))
    elif level == "user":
        gaps.append("User-level rows cover the whole pulled window, not the period picked, and carry no dates: movement against a comparison period is not available at this level.")
    _apply_trend_tiers(segments, trend)
    # persist the model
    model = None
    if inp.get("model_dir"):
        import joblib
        os.makedirs(inp["model_dir"], exist_ok=True)
        mp = os.path.join(inp["model_dir"], "segmodel.joblib")
        ep = None
        if chosen["kind"] == "autoencoder" and chosen["encoder"] is not None:
            ep = os.path.join(inp["model_dir"], "segmodel_encoder.keras")
            chosen["encoder"].save(ep)
        joblib.dump({"level": level, "kind": chosen["kind"], "k": chosen["k"], "centers": np.asarray(chosen["centers"]).tolist(), "scaler": scaler, "emb_stats": chosen["emb_stats"],
                     "encoder_path": ep, "seed": seed, "segments": [{"idx": s["idx"], "key": s["key"], "draft_name": s["draft_name"]} for s in segments], "period": period}, mp)
        model = {"path": mp, "encoder_path": ep}
    # propensity in the same process (TensorFlow is already loaded)
    prop = None
    if inp.get("propensity"):
        try:
            from .propensity import fit_propensity, rows_from_daily
            if level == "user":
                cols = [c for c in ("sessions", "days_active", "device", "city_tier", "channel_group", "paid", "f_engaged_rate", "f_secs", "f_views") if c in units.columns]
                pr = units[cols].rename(columns={"f_engaged_rate": "engaged_rate", "f_secs": "secs_per_session", "f_views": "views_per_session"}).copy()
                pr["n"], pr["k"] = 1.0, units["conv_k"].to_numpy(float)
                prop = fit_propensity(pr, seed, fast, unit="users")
            else:
                prop = fit_propensity(rows_from_daily(now, pages), seed, fast, unit="sessions")
        except Exception as e:
            prop = {"shown": False, "status": "none", "reason": "The propensity model could not be fitted (%s)." % (str(e)[:160] or type(e).__name__), "method": "No model.", "auc": {}, "brier": {}, "calibration": [], "drivers": []}
    sizes = [s["size"] for s in segments]
    h = hashlib.sha1(",".join(str(int(v)) for v in labels.tolist()).encode()).hexdigest()[:16]
    method = _method_text(level, compared, chosen, len(units))
    log("chosen: %s — %d segments in %.1f s" % (compared["chosen"], len(segments), time.time() - t0))
    return {
        "level": level, "fitted": True, "method": method, "compared": compared, "segments": segments, "overall": overall,
        "assignments": {"rows": int(len(units)), "total": float(sum(sizes)), "by_segment": [{"idx": s["idx"], "rows": s["rows"], "size": s["size"]} for s in segments], "hash": h},
        "map": {"points": pts, "centroids": cents, "explained": expl, "space": "the autoencoder embedding" if chosen["kind"] == "autoencoder" else "the standardised features",
                "method": "PCA to two dimensions of %s" % ("the autoencoder embedding" if chosen["kind"] == "autoencoder" else "the standardised features")},
        "cuts": P.cuts_of(units), "trend": trend, "propensity": prop, "model": model,
        "features": [{"key": p["key"], "label": p["label"], "kind": p["kind"], "overall": p["overall"]} for p in scaler],
        "tier_rules": P.TIER_RULES,
        "minimums": {"rows": need, "segment_share": C.MIN_SHARE, "segment_rows": C.MIN_ROWS, "autoencoder_rows": C.AE_MIN_ROWS.get(level), "stable": C.STABLE, "doubtful": C.DOUBTFUL},
        "gaps": gaps, "seed": seed, "k_range": k_range, "period": period, "compare": compare, "ms": int((time.time() - t0) * 1000),
    }


def trend(inp):
    """Standalone: load the stored model and assign another period's rows to its segments."""
    import joblib
    from . import features as F
    bundle = joblib.load(inp["model"])
    df = _read(inp.get("rows"), delete=not inp.get("keep_rows"))
    df = _slice(df, inp.get("compare"))
    encoder = None
    if bundle["kind"] == "autoencoder":
        from .cluster import quiet_tf
        tf = quiet_tf()
        encoder = tf.keras.models.load_model(bundle["encoder_path"])
    units, _, _ = _units(df, bundle["level"], inp.get("pages") or {})
    segs = inp.get("segments") or []
    return _trend(units, bundle["scaler"], bundle["kind"], bundle["centers"], encoder, bundle["emb_stats"], segs, bundle["level"])


def propensity(inp):
    from .propensity import fit_propensity, rows_from_daily
    df = _read(inp.get("rows"), delete=not inp.get("keep_rows"))
    if inp.get("daily"):
        df = rows_from_daily(_slice(df, inp.get("period")), inp.get("pages") or {})
    return fit_propensity(df, int(inp.get("seed", 7)), bool(inp.get("fast")), unit=inp.get("unit") or "sessions")


COMMANDS = {"segmodel_fit": fit, "segmodel_trend": trend, "segmodel_propensity": propensity}
