"""Shared helpers for every pcm package."""
import datetime, math, sys


def log(*parts):
    """Progress line → the builder's live work log (stderr)."""
    sys.stderr.write(" ".join(str(p) for p in parts).rstrip() + "\n")
    sys.stderr.flush()


def to_jsonable(o):
    """numpy / pandas / datetime → plain JSON; NaN and ±inf → None."""
    if o is None or isinstance(o, (bool, str, int)):
        return o
    if isinstance(o, float):
        return o if math.isfinite(o) else None
    if isinstance(o, dict):
        return {str(k): to_jsonable(v) for k, v in o.items()}
    if isinstance(o, (list, tuple, set)):
        return [to_jsonable(v) for v in o]
    if isinstance(o, (datetime.datetime, datetime.date)):
        return o.isoformat()
    mod = type(o).__module__ or ""
    if mod.startswith("numpy"):
        import numpy as np
        if isinstance(o, np.ndarray):
            return [to_jsonable(v) for v in o.tolist()]
        if isinstance(o, np.generic):
            return to_jsonable(o.item())
    if mod.startswith("pandas"):
        import pandas as pd
        if isinstance(o, pd.DataFrame):
            return to_jsonable(o.to_dict(orient="records"))
        if isinstance(o, pd.Series):
            return to_jsonable(o.to_dict())
        if isinstance(o, pd.Timestamp):
            return None if pd.isna(o) else o.isoformat()
        if o is pd.NaT or o is pd.NA:
            return None
    return str(o)


def safe_div(a, b):
    """a / b, or None when b is 0 / missing — a ratio that cannot be computed is absent, never 0."""
    try:
        if a is None or b is None or float(b) == 0:
            return None
        v = float(a) / float(b)
        return v if math.isfinite(v) else None
    except Exception:
        return None
