"""leads_score — qualify present / future leads with a saved model.

Per lead: calibrated probability, label (Qualified / Not qualified at the model's threshold), a 3-tier band and
the columns that moved the score most. The explanation method is single-column occlusion: each column's features
are replaced by the training-typical value and the change in probability is the column's contribution for that
lead. It is cheap and model-agnostic; it ignores interactions between columns and says so in the output.
"""
import os

from pcm.util import log
from .common import clean_series, is_na, mask, norm_columns

REASON_METHOD = ("Single-column occlusion: for each lead, a column's features are replaced by the typical training value "
                 "(median / most common) and the change in the predicted probability is that column's contribution. "
                 "Columns are tested one at a time, so interactions between columns are not shown.")


def _frame(inp):
    import pandas as pd
    warnings = []
    if inp.get("rows") is not None:
        rows = inp["rows"]
        if not isinstance(rows, list) or not rows:
            raise ValueError("rows must be a non-empty list of objects")
        df = pd.DataFrame(rows, dtype=object)
        df.columns = norm_columns(list(df.columns))
        for c in df.columns:
            df[c] = clean_series(df[c])
        return df, warnings, {"kind": "rows"}
    path = inp.get("csv") or inp.get("path")
    if not path:
        raise ValueError("Provide rows, csv or path")
    from .ingest import load_table
    df, source, warnings = load_table(path)
    return df, warnings, source


def score(inp):
    import numpy as np
    import pandas as pd
    import joblib
    from .train import band_of
    from .features import norm_level

    mp = inp.get("model_path")
    if not mp or not os.path.exists(mp):
        raise ValueError("Model file not found — train a model first.")
    bundle = joblib.load(mp)
    fb, model, meta = bundle["fb"], bundle["model"], bundle["meta"]
    df, warnings, source = _frame(inp)
    limit = int(inp.get("limit", 20000))
    if len(df) > limit:
        warnings.append("Only the first %d of %d rows were scored." % (limit, len(df)))
        df = df.head(limit)
    if len(df) == 0:
        raise ValueError("No rows to score.")
    log("Scoring %d leads with %s" % (len(df), meta.get("algo_label")))

    need = meta["columns"]
    missing = [c for c in need if c not in df.columns]
    if len(missing) == len(need):
        raise ValueError("None of the model's columns are in this file (model expects: %s; file has: %s). Use the same column names as the training data." % (", ".join(need[:12]), ", ".join(list(df.columns)[:12])))
    if missing:
        warnings.append("Columns the model was trained on but this file lacks (treated as missing): %s." % ", ".join(missing))
    extra = [c for c in df.columns if c not in need]
    unseen = {}
    for c, lv in (meta.get("levels") or {}).items():
        if c in df.columns:
            known = set(lv)
            vals = df[c].map(norm_level)
            new = vals[~vals.isin(known)]
            if len(new):
                unseen[c] = {"rows": int(len(new)), "examples": sorted(set(new.tolist()))[:5]}
    if unseen:
        warnings.append("Values never seen in training (scored as an unknown / rare level): %s." % "; ".join("%s — %d rows (e.g. %s)" % (c, v["rows"], ", ".join(v["examples"][:3])) for c, v in unseen.items()))

    F = fb.transform(df)
    p = model.predict_proba(F)[:, 1]
    thr = float(meta["threshold"])
    cuts = meta["bands"]

    # per-lead contributions by occlusion
    groups, typical = meta["groups"], meta["typical"]
    deltas = {}
    for col, feats in groups.items():
        Fo = F.copy()
        for f in feats:
            t = typical.get(f)
            Fo[f] = (np.nan if t is None else t)
            if F[f].dtype != object:
                Fo[f] = Fo[f].astype("float64")
        deltas[col] = p - model.predict_proba(Fo)[:, 1]
    cols = list(deltas.keys())
    D = np.vstack([deltas[c] for c in cols]).T if cols else np.zeros((len(df), 0))
    kinds = meta["kinds"]

    def shown(col, i):
        k = kinds.get(col) or {}
        v = df[col].iloc[i] if col in df.columns else None
        if is_na(v):
            return "(blank)"
        if k.get("pii") == "email":
            return str(F[col + "__domain_type"].iloc[i]) + " address"
        if k.get("pii") == "phone":
            return "valid number" if F[col + "__valid"].iloc[i] == 1 else "invalid number"
        if k.get("type") == "text":
            return "%d characters" % len(str(v))
        return str(v)[:60]

    pii_cols = {c: (kinds.get(c) or {}).get("pii") for c in df.columns}
    from .common import infer_kinds
    for c, k in infer_kinds(df[[c for c in df.columns if c not in kinds]]).items() if extra else []:
        pii_cols[c] = k.get("pii")
    out = []
    recs = df.astype(object).where(df.notna(), None).to_dict(orient="records")
    for i in range(len(df)):
        order = np.argsort(-np.abs(D[i]))[:3] if D.shape[1] else []
        reasons = [{"feature": cols[j], "value": shown(cols[j], i), "effect": float(D[i, j]), "direction": "up" if D[i, j] > 0 else "down"} for j in order if abs(D[i, j]) >= 0.005]
        row = {c: (mask(v, pii_cols.get(c)) if pii_cols.get(c) else v) for c, v in recs[i].items()} if inp.get("mask_pii") else recs[i]
        out.append({"row": row, "probability": float(p[i]), "label": "Qualified" if p[i] >= thr else "Not qualified", "band": band_of(p[i], cuts), "reasons": reasons})
    q = int((p >= thr).sum())
    summary = {"rows": int(len(df)), "qualified": q, "qualified_rate": (q / float(len(df))) if len(df) else None, "mean_probability": float(np.mean(p)),
               "bands": {b: int(sum(1 for r in out if r["band"] == b)) for b in ("Hot", "Warm", "Cold")}, "threshold": thr}
    log("%d of %d qualified at threshold %.2f" % (q, len(df), thr))
    return {"rows": out, "summary": summary, "warnings": warnings, "missing_columns": missing, "extra_columns": extra, "unseen": unseen,
            "reason_method": REASON_METHOD, "source": source, "model": {"algo": meta.get("algo"), "algo_label": meta.get("algo_label"), "threshold": thr, "bands": cuts, "status": meta.get("status"), "holdout": meta.get("holdout")}}
