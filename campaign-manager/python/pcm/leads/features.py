"""Feature engineering + the leakage guard.

LeadFeatureBuilder turns raw string columns into model features. It never sees the labels: the only things it
learns in fit() are the column kinds it was given, the reference date for lead age, and date parsing conventions.
Scaling, imputation and rare-level grouping live in the ColumnTransformer that follows it, so they are re-fitted
inside every cross-validation fold.
"""
import re

import numpy as np
import pandas as pd
from sklearn.base import BaseEstimator, TransformerMixin

from .common import (CREATED_NAME_RE, email_domain_type, is_na, parse_dates, phone_valid, to_number)

MISSING = "(missing)"
DOW = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]


def norm_level(v):
    if is_na(v):
        return MISSING
    return re.sub(r"\s+", " ", str(v).strip()).casefold()


class LeadFeatureBuilder(BaseEstimator, TransformerMixin):
    """kinds: {raw column: {"type": numeric|categorical|datetime|text|pii, "pii": email|phone|None}} — only the
    columns that survived the leakage guard. primary_date: the lead-creation column (lead age is measured from it)."""

    def __init__(self, kinds=None, primary_date=None):
        self.kinds = kinds
        self.primary_date = primary_date

    def fit(self, X, y=None):
        self.kinds_ = dict(self.kinds or {})
        self.dayfirst_, self.has_time_ = {}, {}
        self.ref_date_ = None
        for c, k in self.kinds_.items():
            if k["type"] != "datetime":
                continue
            dt, dayfirst = parse_dates(X[c]) if c in X.columns else (pd.Series([], dtype="datetime64[ns]"), False)
            self.dayfirst_[c] = bool(dayfirst)
            d = dt.dropna()
            self.has_time_[c] = bool(len(d) and ((d.dt.hour != 0) | (d.dt.minute != 0)).mean() > 0.05)
            if c == self.primary_date and len(d):
                self.ref_date_ = d.max()
        self.groups_ = {}
        out = self._build(X)
        self.feature_names_ = list(out.columns)
        self.numeric_ = [c for c in out.columns if out[c].dtype != object]
        self.categorical_ = [c for c in out.columns if out[c].dtype == object]
        return self

    def _col(self, X, c):
        if c in X.columns:
            return X[c]
        return pd.Series([None] * len(X), index=X.index, dtype=object)

    def _dates(self, X, c):
        s = self._col(X, c)
        dt, _ = parse_dates(s, dayfirst=self.dayfirst_.get(c))
        return pd.to_datetime(dt, errors="coerce")

    def _build(self, X):
        feats = {}
        groups = {}
        primary_dt = None
        if self.primary_date and self.primary_date in self.kinds_:
            primary_dt = self._dates(X, self.primary_date)
        for c, k in self.kinds_.items():
            t = k["type"]
            s = self._col(X, c)
            names = []
            if t == "numeric":
                feats[c] = to_number(s).astype("float64")
                names.append(c)
            elif t == "categorical":
                feats[c] = s.map(norm_level).astype(object)
                names.append(c)
            elif t == "datetime":
                dt = primary_dt if (c == self.primary_date and primary_dt is not None) else self._dates(X, c)
                dow = dt.dt.dayofweek
                feats[c + "__weekday"] = dow.map(lambda d: MISSING if pd.isna(d) else DOW[int(d)]).astype(object)
                feats[c + "__is_weekend"] = (dow >= 5).astype("float64").where(dt.notna())
                feats[c + "__month"] = dt.dt.month.map(lambda m: MISSING if pd.isna(m) else "m%02d" % int(m)).astype(object)
                feats[c + "__day_of_month"] = dt.dt.day.astype("float64")
                names += [c + "__weekday", c + "__is_weekend", c + "__month", c + "__day_of_month"]
                if self.has_time_.get(c):
                    feats[c + "__hour"] = (dt.dt.hour + dt.dt.minute / 60.0).astype("float64")
                    names.append(c + "__hour")
                if c == self.primary_date and self.ref_date_ is not None:
                    age = (self.ref_date_ - dt).dt.total_seconds() / 86400.0
                    feats[c + "__lead_age_days"] = age.clip(lower=0).astype("float64")   # leads newer than the training data count as age 0
                    names.append(c + "__lead_age_days")
                elif primary_dt is not None:
                    feats[c + "__days_after_" + self.primary_date] = ((dt - primary_dt).dt.total_seconds() / 86400.0).astype("float64")
                    names.append(c + "__days_after_" + self.primary_date)
            elif t == "pii" and k.get("pii") == "email":
                feats[c + "__domain_type"] = s.map(email_domain_type).astype(object)
                names.append(c + "__domain_type")
            elif t == "pii" and k.get("pii") == "phone":
                feats[c + "__valid"] = s.map(lambda v: 1.0 if phone_valid(v) else 0.0).astype("float64")
                feats[c + "__missing"] = s.map(lambda v: 1.0 if is_na(v) else 0.0).astype("float64")
                names += [c + "__valid", c + "__missing"]
            elif t == "text":
                st = s.map(lambda v: "" if is_na(v) else str(v))
                feats[c + "__length"] = st.str.len().astype("float64")
                feats[c + "__words"] = st.str.split().map(len).astype("float64")
                names += [c + "__length", c + "__words"]
            if names:
                groups[c] = names
        self.groups_ = groups
        out = pd.DataFrame(feats, index=X.index)
        return out

    def transform(self, X):
        out = self._build(X)
        if hasattr(self, "feature_names_"):
            for c in self.feature_names_:
                if c not in out.columns:
                    out[c] = np.nan
            out = out[self.feature_names_]
        return out


def make_preprocessor(n_rows):
    """Imputation + scaling for numbers, rare-level grouping + one-hot for categories. Fitted inside each CV fold."""
    from sklearn.compose import ColumnTransformer, make_column_selector
    from sklearn.impute import SimpleImputer
    from sklearn.pipeline import Pipeline
    from sklearn.preprocessing import OneHotEncoder, StandardScaler
    rare = max(5, int(round(0.005 * n_rows)))
    num = Pipeline([("impute", SimpleImputer(strategy="median", add_indicator=True)), ("scale", StandardScaler())])
    cat = OneHotEncoder(handle_unknown="infrequent_if_exist", min_frequency=rare, sparse_output=False)
    return ColumnTransformer([("num", num, make_column_selector(dtype_exclude=object)), ("cat", cat, make_column_selector(dtype_include=object))],
                             remainder="drop", verbose_feature_names_out=False)


# ───────────────────────── leakage guard ─────────────────────────

STRONG_LEAK_RE = re.compile(r"((^|_)clos(e|ed|ing|ure)(_|$)|(^|_)won(_|$)|(^|_)lost(_|$)|(^|_)loss(_|$)|deal(?!er)|revenue|invoice|payment|(^|_)paid(_|$)|booking|booked|disqualif|reject|outcome|disposition|convert|conversion|remark|(^|_)notes?(_|$)|comment|feedback|reason|churn|cancel|sold|order_value|order_id|sale_value|sale_amount|sale_date|purchase_date|delivery|delivered)")
WEAK_LEAK_RE = re.compile(r"(status|stage|result|final|qualif|(^|_)sales?(_|$)|purchase(d)?(_|$)|(^|_)order(_|$))")
FREE_TEXT_LEAK_RE = re.compile(r"(remark|(^|_)notes?(_|$)|comment|feedback)")


def single_feature_power(X, y, col, kind, primary_date, seed=0):
    """Cross-validated AUC and accuracy of a shallow tree that sees ONLY this column (training rows only)."""
    from sklearn.model_selection import StratifiedKFold, cross_val_predict
    from sklearn.pipeline import Pipeline
    from sklearn.tree import DecisionTreeClassifier
    from sklearn.metrics import roc_auc_score, accuracy_score
    fb = LeadFeatureBuilder(kinds={col: kind}, primary_date=primary_date if col == primary_date else None)
    try:
        F = fb.fit(X).transform(X)
    except Exception:
        return None
    if F.shape[1] == 0:
        return None
    n = len(y)
    folds = int(min(3, np.bincount(y).min()))
    if folds < 2:
        return None
    pipe = Pipeline([("prep", make_preprocessor(n)), ("tree", DecisionTreeClassifier(max_depth=4, min_samples_leaf=max(3, int(0.005 * n)), random_state=seed))])
    try:
        p = cross_val_predict(pipe, F, y, cv=StratifiedKFold(folds, shuffle=True, random_state=seed), method="predict_proba")[:, 1]
        return {"auc": float(roc_auc_score(y, p)), "accuracy": float(accuracy_score(y, (p >= 0.5).astype(int)))}
    except Exception:
        return None


def leakage_guard(X, y, kinds, primary_date, force_keep=(), seed=0, auc_drop=0.985, acc_drop=0.97, auc_warn=0.92):
    """Decide, on TRAINING rows only, which columns may be used. → (kept kinds, report list).

    A column is dropped when it is an identifier / a personal name / empty / constant, when its name says it is
    written after the outcome (closed date, deal value, disqualification reason, notes…), when it is filled almost
    only for one outcome, or when it predicts the outcome nearly perfectly by itself. force_keep overrides all of it.
    """
    force = set(force_keep or [])
    majority = float(max(np.mean(y), 1 - np.mean(y)))
    report, kept = [], {}
    yb = np.asarray(y).astype(bool)
    for c in X.columns:
        k = kinds.get(c) or {"type": "empty", "pii": None}
        s = X[c]
        filled = s.notna().to_numpy()
        fill_pos = float(filled[yb].mean()) if yb.any() else None
        fill_neg = float(filled[~yb].mean()) if (~yb).any() else None
        ev = {"fill_positive": fill_pos, "fill_negative": fill_neg, "single_auc": None, "single_accuracy": None}
        rule, reason = None, None
        t = k["type"]
        if t in ("empty", "constant"):
            rule, reason = "no_information", "No information: the column is %s in the training rows." % ("empty" if t == "empty" else "the same value everywhere")
        elif t == "id":
            rule, reason = "identifier", "Identifier — unique per lead, so it cannot generalise to new leads."
        elif t == "pii" and k.get("pii") == "name":
            rule, reason = "personal_name", "A person's name — personal data with no legitimate signal; not used."
        usable = dict(k)
        if t in ("empty", "constant", "id") or (t == "pii" and k.get("pii") == "name"):
            usable = None
        power = None
        if usable is not None:
            power = single_feature_power(X, y, c, k, primary_date, seed)
            if power:
                ev["single_auc"], ev["single_accuracy"] = power["auc"], power["accuracy"]
        asym = abs(fill_pos - fill_neg) if (fill_pos is not None and fill_neg is not None) else 0.0
        auc = power["auc"] if power else None
        acc = power["accuracy"] if power else None
        warn = None
        if rule is None:
            if STRONG_LEAK_RE.search(c):
                what = "free-text notes written by sales after speaking to the lead" if FREE_TEXT_LEAK_RE.search(c) else "a field that is only known once the lead has been closed"
                rule, reason = "post_outcome_name", "Its name says it is %s — a new lead will not have it." % what
            elif asym >= 0.8:
                side = "positive" if fill_pos > fill_neg else "negative"
                rule, reason = "filled_after_outcome", "Filled for %.0f%% of positive and %.0f%% of negative leads — it is recorded only after a %s outcome." % (100 * fill_pos, 100 * fill_neg, side)
            elif auc is not None and (auc >= auc_drop or (acc is not None and acc >= acc_drop and acc > majority + 0.02)):
                rule, reason = "near_perfect_proxy", "On its own it predicts the outcome almost perfectly (single-column AUC %.3f, accuracy %.1f%%) — it is the outcome in another form." % (auc, 100 * acc)
            elif WEAK_LEAK_RE.search(c) and ((auc is not None and auc >= 0.80) or asym >= 0.5):
                rule, reason = "post_outcome_name", "Its name suggests a post-outcome field and it tracks the outcome closely on its own (single-column AUC %s)." % ("%.3f" % auc if auc is not None else "n/a")
            elif auc is not None and auc >= auc_warn:
                warn = "Very strong on its own (single-column AUC %.3f). Kept — but check it is known before the outcome." % auc
            elif asym >= 0.5:
                warn = "Filled much more often for one outcome (%.0f%% vs %.0f%%). Kept — check it is not recorded after the outcome." % (100 * fill_pos, 100 * fill_neg)
        if rule is not None and c in force and k["type"] not in ("empty", "constant"):
            fk = dict(k)
            if fk["type"] == "id" or (fk["type"] == "pii" and fk.get("pii") == "name"):
                fk = {"type": "categorical", "pii": None}
            kept[c] = fk
            report.append({"column": c, "action": "forced", "rule": rule, "reason": "Kept because you forced it. It would have been dropped: " + reason, "type": k["type"], "evidence": ev})
        elif rule is not None:
            report.append({"column": c, "action": "dropped", "rule": rule, "reason": reason, "type": k["type"], "evidence": ev})
        else:
            kept[c] = k
            report.append({"column": c, "action": "kept", "rule": None, "reason": warn, "type": k["type"], "evidence": ev, "warning": bool(warn)})
    return kept, report
