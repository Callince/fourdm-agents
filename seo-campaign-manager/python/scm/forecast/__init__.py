"""Organic forecast (Agent 19): clicks / sessions / key events by month for the campaign period.

    forecast_run {gsc_path, ga4_path, months[], portfolio[], kw_clicks{}, kpis[], brief_targets{}, actions[], win_model}

Baseline case = what the brand's own history projects with no campaign (trend + weekday + annual seasonality,
ridge regression on log scale, scikit-learn). Campaign case = baseline + the keyword portfolio's incremental clicks,
each weighted by its win probability and ramped to its target month. Every case carries low / expected / high.
Error is MEASURED on time-based hold-outs (rolling origin) and returned — never a target. Too little history →
status "insufficient_data" and a labelled simple projection.
"""
import calendar, datetime, math, os

from scm.util import log, safe_div

MIN_DAYS = 425          # one full year to see every calendar month once + a 60-day hold-out
HORIZON = 60            # hold-out length (days) per fold
BLOCK = 30              # error is measured on 30-day sums (the unit the forecast is read in)
DAMP = 0.995            # per-day damping of the trend beyond the last observed day
SERIES = ["clicks", "non_brand_clicks", "impressions", "sessions", "engaged_sessions", "key_events"]
EFFORT_DEFAULT = {"technical": 4.0, "content": 6.0, "architecture": 3.0, "authority": 5.0, "ai": 4.0, "local": 3.0, "conversion": 4.0, "tracking": 2.0}
CLICK_METRICS = ("click", "session", "visit", "traffic")


def _read(path):
    import pandas as pd
    if not path or not os.path.exists(path):
        return pd.DataFrame()
    try:
        df = pd.read_csv(path)
    except pd.errors.EmptyDataError:                      # a query with no rows writes an empty file
        df = pd.DataFrame()
    finally:
        try:
            os.remove(path)
        except OSError:
            pass
    if df.empty or "date" not in df.columns:
        return pd.DataFrame()
    df["date"] = pd.to_datetime(df["date"], errors="coerce")
    df = df.dropna(subset=["date"]).sort_values("date")
    for c in df.columns:
        if c != "date":
            df[c] = pd.to_numeric(df[c], errors="coerce").fillna(0.0)
    return df


def _daily(df, col):
    """Continuous daily series (missing days inside the range are 0 rows in the source → filled 0)."""
    import pandas as pd
    if df.empty or col not in df.columns:
        return pd.Series(dtype=float)
    s = df.groupby("date")[col].sum()
    idx = pd.date_range(s.index.min(), s.index.max(), freq="D")
    return s.reindex(idx).fillna(0.0)


def _features(dates, origin, last_obs, seasonal):
    import numpy as np
    d = np.array([(x - origin).days for x in dates], dtype=float)
    last = float((last_obs - origin).days)
    # Damped trend: past the last observed day each extra day adds less and less.
    h = np.clip(d - last, 0, None)
    damped = np.where(h > 0, last + (DAMP * (1 - np.power(DAMP, h)) / (1 - DAMP)), d)
    cols = [damped / 365.0]
    dow = np.array([x.weekday() for x in dates])
    for k in range(6):
        cols.append((dow == k).astype(float))
    if seasonal:
        doy = np.array([x.timetuple().tm_yday for x in dates], dtype=float)
        for k in (1, 2):
            cols.append(np.sin(2 * math.pi * k * doy / 365.25))
            cols.append(np.cos(2 * math.pi * k * doy / 365.25))
    return np.column_stack(cols)


def _fit_predict(train, future_dates, method):
    """train: pd.Series indexed by day. Returns np.array of predictions for future_dates (>= 0)."""
    import numpy as np
    dates = list(train.index.to_pydatetime())
    fut = list(future_dates)
    if method == "naive":
        tail = train.iloc[-28:]
        by = tail.groupby(tail.index.weekday).mean()
        overall = float(tail.mean()) if len(tail) else 0.0
        return np.array([float(by.get(x.weekday(), overall)) for x in fut])
    from sklearn.linear_model import Ridge
    seasonal = (dates[-1] - dates[0]).days >= 365
    X = _features(dates, dates[0], dates[-1], seasonal)
    y = np.log1p(train.values.astype(float))
    m = Ridge(alpha=1.0)
    m.fit(X, y)
    p = np.expm1(m.predict(_features(fut, dates[0], dates[-1], seasonal)))
    return np.clip(p, 0, None)


def _backtest(s, method):
    """Rolling-origin hold-outs. Returns block errors (signed, on 30-day sums) and daily WAPE."""
    import numpy as np
    n = len(s)
    errs, abs_daily, tot_daily, folds = [], 0.0, 0.0, 0
    for k in (3, 2, 1):
        cut = n - HORIZON * k
        if cut < 300:
            continue
        train, test = s.iloc[:cut], s.iloc[cut:cut + HORIZON]
        if len(test) < HORIZON:
            continue
        pred = _fit_predict(train, list(test.index.to_pydatetime()), method)
        folds += 1
        abs_daily += float(np.abs(pred - test.values).sum())
        tot_daily += float(test.values.sum())
        for b in range(0, HORIZON, BLOCK):
            a = float(test.values[b:b + BLOCK].sum())
            if a > 0:
                errs.append((float(pred[b:b + BLOCK].sum()) - a) / a)
    return errs, safe_div(abs_daily, tot_daily), folds


def _model_series(s, months, name):
    """Forecast one daily series over the campaign months. Returns (rows, model_info)."""
    import numpy as np, pandas as pd
    info = {"series": name, "history_days": int(len(s)), "from": s.index.min().date().isoformat() if len(s) else None, "to": s.index.max().date().isoformat() if len(s) else None}
    if len(s) < 28 or float(s.sum()) <= 0:
        info.update({"status": "no_data", "note": "No %s rows are stored — nothing to forecast." % name.replace("_", " ")})
        return [], info
    last = s.index.max().to_pydatetime()
    end_y, end_m = [int(x) for x in months[-1].split("-")]
    end = datetime.datetime(end_y, end_m, calendar.monthrange(end_y, end_m)[1])
    fut = [last + datetime.timedelta(days=i) for i in range(1, max(0, (end - last).days) + 1)]
    if len(s) >= MIN_DAYS:
        cands = {}
        for method in ("ridge", "naive"):
            errs, wape, folds = _backtest(s, method)
            if errs:
                cands[method] = {"errs": errs, "mape": float(np.mean(np.abs(errs))), "bias": float(np.mean(errs)), "wape_daily": wape, "folds": folds}
        if cands:
            chosen = min(cands, key=lambda k: cands[k]["mape"])
            c = cands[chosen]
            band = float(np.percentile(np.abs(c["errs"]), 80))
            info.update({"status": "ready", "method": "ridge regression on log scale: damped trend + weekday + annual seasonality (2 harmonics)" if chosen == "ridge" else "last-28-day weekday profile carried forward (it beat the regression on the hold-outs)",
                         "algo": "sklearn.linear_model.Ridge" if chosen == "ridge" else "naive weekday profile", "chosen": chosen,
                         "metrics": {"mape": round(c["mape"], 4), "bias": round(c["bias"], 4), "wape_daily": None if c["wape_daily"] is None else round(c["wape_daily"], 4), "band_pct": round(band, 4),
                                     "folds": c["folds"], "blocks": len(c["errs"]), "holdout_days": HORIZON, "block_days": BLOCK,
                                     "naive_mape": round(cands["naive"]["mape"], 4) if "naive" in cands else None, "ridge_mape": round(cands["ridge"]["mape"], 4) if "ridge" in cands else None,
                                     "validation": "rolling-origin, time-based: each fold trains on days before the cut and is scored on the next %d days, in %d-day sums" % (HORIZON, BLOCK)}})
            pred = _fit_predict(s, fut, chosen) if fut else np.array([])
            widen = True
        else:
            info.update({"status": "insufficient_data"})
    if info.get("status") != "ready":
        need = MIN_DAYS - len(s)
        info.update({"status": "insufficient_data", "method": "simple projection: mean of the last 28 days carried forward (no trend, no seasonality) — labelled, not a model",
                     "algo": "last-28-day mean", "chosen": "simple",
                     "needed": {"days_have": int(len(s)), "days_needed": MIN_DAYS, "days_short": int(max(0, need)),
                                "note": "A validated forecast needs at least %d days (about 14 months) of daily history so every calendar month is seen once and a 60-day hold-out is left; %d days are stored, %d more are needed." % (MIN_DAYS, len(s), max(0, need))},
                     "metrics": {"mape": None, "band_pct": 0.25, "band_basis": "assumed ±25% — no hold-out could be run"}})
        mean28 = float(s.iloc[-28:].mean())
        pred = np.array([mean28] * len(fut))
        band, widen = 0.25, False
    fser = pd.Series(pred, index=pd.DatetimeIndex(fut)) if len(fut) else pd.Series(dtype=float)
    rows = []
    h = 0
    for mth in months:
        y, mo = [int(x) for x in mth.split("-")]
        a, b = datetime.datetime(y, mo, 1), datetime.datetime(y, mo, calendar.monthrange(y, mo)[1])
        act = s[(s.index >= a) & (s.index <= b)]
        fc = fser[(fser.index >= a) & (fser.index <= b)] if len(fser) else fser
        actual, fcast = float(act.sum()), float(fc.sum()) if len(fc) else 0.0
        if len(fc):
            h += 1
        bh = min(0.6, band * (math.sqrt(h) if widen else 1.0)) if len(fc) else 0.0
        rows.append({"month": mth, "baseline": round(actual + fcast, 1), "baseline_low": round(actual + fcast * (1 - bh), 1), "baseline_high": round(actual + fcast * (1 + bh), 1),
                     "actual_days": int(len(act)), "forecast_days": int(len(fc)), "actual_to_date": round(actual, 1) if len(act) else None, "band_pct": round(bh, 4)})
    return rows, info


def _prob(r):
    tp = r.get("target_position")
    p3, p10 = r.get("win_prob_top3"), r.get("win_prob_top10")
    p = p3 if (isinstance(tp, (int, float)) and tp <= 3 and isinstance(p3, (int, float))) else p10
    if not isinstance(p, (int, float)):
        p = p3
    return max(0.0, min(1.0, float(p))) if isinstance(p, (int, float)) else None


def _uplift(portfolio, months, kw_clicks, brand_only=None):
    """Expected incremental clicks per campaign month: sum p_i * inc_i * ramp_i(month); 80% band from the
    variance of that sum of independent wins (assumption). Returns (mu[], sd[], stats)."""
    n = len(months)
    mu, var, conv = [0.0] * n, [0.0] * n, [0.0] * n
    used = skipped = 0
    has_conv = False
    for r in portfolio:
        if not isinstance(r, dict):
            continue
        if brand_only is False and str(r.get("kw_type")) == "brand":
            continue
        p, ec = _prob(r), r.get("exp_clicks")
        if p is None or not isinstance(ec, (int, float)):
            skipped += 1
            continue
        inc = max(0.0, float(ec) - float(kw_clicks.get(str(r.get("keyword", "")).lower(), 0.0)))
        tm = months.index(r["target_month"]) if r.get("target_month") in months else n - 1
        xc = r.get("exp_conversions")
        share = (float(xc) / float(ec)) if isinstance(xc, (int, float)) and ec else None
        has_conv = has_conv or share is not None
        used += 1
        for i in range(n):
            ramp = min(1.0, (i + 1) / float(tm + 1))
            x = inc * ramp
            mu[i] += p * x
            var[i] += p * (1 - p) * x * x
            if share is not None:
                conv[i] += p * x * share
    return mu, [math.sqrt(v) for v in var], {"keywords_used": used, "keywords_without_probability_or_clicks": skipped, "conv": conv if has_conv else None}


def _kpi_series(name):
    k = str(name or "").lower()
    if "sov" in k or "share of voice" in k or "position" in k or "rank" in k:
        return None
    if "revenue" in k or "sale" in k:
        return None
    if "non" in k and "brand" in k:
        return "non_brand_clicks"
    if "impression" in k:
        return "impressions"
    if "engaged" in k:
        return "engaged_sessions"
    if "session" in k or "traffic" in k or "visit" in k:
        return "sessions"
    if "lead" in k or "enquir" in k or "inquir" in k or "key event" in k or "key_event" in k or "conversion" in k or "test ride" in k or "booking" in k:
        return "key_events"
    if "click" in k:
        return "clicks"
    return None


def _rank_actions(actions, portfolio, kw_clicks):
    """Every upstream action with an impact and an effort attached, ranked by impact per hour within its metric."""
    by_kw = {}
    for r in portfolio:
        if isinstance(r, dict) and r.get("keyword"):
            by_kw[str(r["keyword"]).lower()] = r
    by_cluster = {}
    for r in portfolio:
        if isinstance(r, dict) and r.get("cluster"):
            by_cluster.setdefault(str(r["cluster"]).lower(), []).append(r)

    def inc(r):
        p, ec = _prob(r), r.get("exp_clicks")
        if p is None or not isinstance(ec, (int, float)):
            return 0.0
        return p * max(0.0, float(ec) - float(kw_clicks.get(str(r.get("keyword", "")).lower(), 0.0)))

    out = []
    for a in actions:
        if not isinstance(a, dict):
            continue
        imp = a.get("impact") if isinstance(a.get("impact"), dict) else None
        eff, eff_basis = a.get("effort_hours"), "from the agent"
        if not isinstance(eff, (int, float)) or eff <= 0:
            eff, eff_basis = EFFORT_DEFAULT.get(str(a.get("workstream")), 4.0), "assumed (workstream default — the agent gave no effort)"
        impact_basis = "from the agent"
        if not imp or not isinstance(imp.get("value"), (int, float)):
            rows = [by_kw[k.lower()] for k in (a.get("keywords") or []) if isinstance(k, str) and k.lower() in by_kw]
            v = sum(inc(r) for r in rows)
            if v > 0:
                imp = {"metric": "clicks / month", "value": round(v, 1), "low": None, "high": None, "basis": "estimated"}
                impact_basis = "derived: win-probability-weighted incremental clicks of the %d portfolio keyword(s) this action serves (shared with other actions on the same keywords)" % len(rows)
            else:
                imp, impact_basis = (imp if imp else None), "not quantified — the agent gave no figure and the action maps to no portfolio keyword"
        val = imp.get("value") if imp else None
        per_h = safe_div(val, eff) if isinstance(val, (int, float)) else None
        out.append({"agent": a.get("agent"), "action_id": a.get("id"), "title": a.get("title"), "workstream": a.get("workstream"), "owner": a.get("owner"), "priority": a.get("priority") if isinstance(a.get("priority"), int) else 3,
                    "impact": imp, "impact_basis": impact_basis, "effort_hours": round(float(eff), 2), "effort_basis": eff_basis, "impact_per_hour": None if per_h is None else round(per_h, 3), "score": None})
    groups = {}
    for r in out:
        if r["impact_per_hour"] is not None:
            m = str((r["impact"] or {}).get("metric") or "").lower()
            g = "clicks" if any(x in m for x in CLICK_METRICS) else m
            groups.setdefault(g, []).append(r)
    for g, rows in groups.items():
        vals = sorted(x["impact_per_hour"] for x in rows)
        for x in rows:
            below = sum(1 for v in vals if v < x["impact_per_hour"])
            x["score"] = round(100.0 * (below + 1) / len(vals), 1)
    out.sort(key=lambda r: (r["priority"], -(r["score"] if r["score"] is not None else -1), -(r["impact_per_hour"] or 0)))
    for i, r in enumerate(out, 1):
        r["rank"] = i
    return out


def run(inp):
    import pandas as pd
    months = [m for m in (inp.get("months") or []) if isinstance(m, str) and len(m) == 7]
    gsc, ga4 = _read(inp.get("gsc_path")), _read(inp.get("ga4_path"))
    portfolio = [r for r in (inp.get("portfolio") or []) if isinstance(r, dict)]
    kw_clicks = dict((str(k).lower(), float(v)) for k, v in (inp.get("kw_clicks") or {}).items() if isinstance(v, (int, float)))
    assumptions, gaps = [], []
    if not months:
        gaps.append("The brief has no campaign period — the forecast has no months to cover.")
    daily = {}
    if not gsc.empty:
        gsc["non_brand_clicks"] = (gsc["clicks"] - gsc.get("brand_clicks", 0)).clip(lower=0)
        for c in ("clicks", "non_brand_clicks", "impressions"):
            daily[c] = _daily(gsc, c)
        assumptions.append({"assumption": "Non-brand clicks = all Search Console web clicks minus clicks on queries containing a brand term. Clicks on queries Google hides for privacy are counted as non-brand.", "basis": "assumed", "check": "Compare with the brand split in the past-performance report each month."})
    else:
        gaps.append("Search Console has no stored rows — clicks and impressions cannot be forecast.")
    if not ga4.empty:
        for c in ("sessions", "engaged_sessions", "key_events"):
            daily[c] = _daily(ga4, c)
    else:
        gaps.append("GA4 has no stored organic rows — sessions and key events cannot be forecast.")

    series, models = {}, {}
    for name in SERIES:
        if name not in daily or not months:
            continue
        rows, info = _model_series(daily[name], months, name)
        models[name] = info
        if rows:
            series[name] = rows
            log("forecast %s: %s%s" % (name, info["status"], (" · hold-out MAPE %.1f%% on %d blocks (naive %.1f%%)" % (100 * info["metrics"]["mape"], info["metrics"]["blocks"], 100 * (info["metrics"].get("naive_mape") or 0))) if info["status"] == "ready" else ""))

    # ── campaign case ──
    mu, sd, ust = _uplift(portfolio, months, kw_clicks) if months else ([], [], {})
    mu_nb, sd_nb, _ = _uplift(portfolio, months, kw_clicks, brand_only=False) if months else ([], [], {})
    ratios = {}
    if not gsc.empty and not ga4.empty:
        end = min(gsc["date"].max(), ga4["date"].max())
        a = end - pd.Timedelta(days=89)
        c90 = float(gsc[(gsc["date"] >= a) & (gsc["date"] <= end)]["clicks"].sum())
        g = ga4[(ga4["date"] >= a) & (ga4["date"] <= end)]
        s90, e90, k90 = float(g["sessions"].sum()), float(g["engaged_sessions"].sum()), float(g["key_events"].sum())
        ratios = {"sessions_per_click": safe_div(s90, c90), "engaged_share": safe_div(e90, s90), "cvr": safe_div(k90, s90), "window": "%s → %s" % (a.date().isoformat(), end.date().isoformat())}
    spc, cvr, eng = ratios.get("sessions_per_click"), ratios.get("cvr"), ratios.get("engaged_share")
    if portfolio:
        assumptions += [
            {"assumption": "Campaign case = baseline + for each portfolio keyword (expected monthly clicks at its target position − its Search Console clicks in the last 28 days, never below 0) × its win probability, ramped in a straight line from the first campaign month to the keyword's target month.", "basis": "estimated", "check": "Each month compare tracked positions with the target month in the keyword portfolio."},
            {"assumption": "Keyword wins are treated as independent when the range is worked out (80% band = ±1.28 standard deviations of the summed wins). An algorithm update moves many keywords together, so the true range is wider.", "basis": "assumed", "check": "Re-run the forecast after any confirmed core update."},
            {"assumption": "%d of %d portfolio keywords carry a win probability and an expected-clicks figure and are counted; %d are left out of the uplift." % (ust.get("keywords_used", 0), len(portfolio), ust.get("keywords_without_probability_or_clicks", 0)), "basis": "observed", "check": "Keyword selection report."}]
    else:
        gaps.append("No keyword portfolio was available — the campaign case equals the baseline (no uplift could be computed).")
    if spc is not None:
        assumptions.append({"assumption": "Extra clicks become sessions at the last-90-day ratio of organic sessions to Search Console clicks (%.3f)." % spc, "basis": "observed", "check": "GA4 organic sessions ÷ Search Console clicks, monthly."})
    if cvr is not None:
        assumptions.append({"assumption": "Extra sessions convert at the last-90-day organic key-event rate (%.2f%%)%s." % (100 * cvr, "; where the keyword portfolio gives its own expected conversions those are used instead" if ust.get("conv") else ""), "basis": "observed", "check": "GA4 organic key events ÷ sessions, monthly."})

    def up(name, i):
        """(mu, sd) of the uplift for series `name` in campaign month i, or None when it cannot be derived."""
        if not mu:
            return 0.0, 0.0
        if name == "clicks":
            return mu[i], sd[i]
        if name == "non_brand_clicks":
            return mu_nb[i], sd_nb[i]
        if name == "impressions":
            return None
        if name == "sessions":
            return (mu[i] * spc, sd[i] * spc) if spc is not None else None
        if name == "engaged_sessions":
            return (mu[i] * spc * eng, sd[i] * spc * eng) if spc is not None and eng is not None else None
        if name == "key_events":
            if ust.get("conv"):
                return ust["conv"][i], (sd[i] * safe_div(ust["conv"][i], mu[i])) if mu[i] else 0.0
            return (mu[i] * spc * cvr, sd[i] * spc * cvr) if spc is not None and cvr is not None else None
        return None

    for name, rows in series.items():
        for i, r in enumerate(rows):
            u = up(name, i)
            if u is None:
                r.update({"uplift": None, "expected": r["baseline"], "low": r["baseline_low"], "high": r["baseline_high"]})
            else:
                m_, s_ = u
                r.update({"uplift": round(m_, 1), "expected": round(r["baseline"] + m_, 1), "low": round(r["baseline_low"] + max(0.0, m_ - 1.28 * s_), 1), "high": round(r["baseline_high"] + m_ + 1.28 * s_, 1)})

    primary_series = "clicks" if "clicks" in series else (sorted(series)[0] if series else None)
    monthly = [{"month": r["month"], "baseline": r["baseline"], "expected": r["expected"], "low": r["low"], "high": r["high"], "baseline_low": r["baseline_low"], "baseline_high": r["baseline_high"],
                "uplift": r["uplift"], "actual_to_date": r["actual_to_date"], "actual_days": r["actual_days"]} for r in series.get(primary_series, [])] if primary_series else []

    # ── history by month (for the chart) ──
    history = []
    if daily:
        frame = pd.DataFrame(dict((k, v) for k, v in daily.items())).fillna(0.0)
        g = frame.groupby(frame.index.strftime("%Y-%m")).agg(["sum", "count"])
        for mth in g.index:
            row = {"month": mth}
            for k in daily:
                row[k] = round(float(g.loc[mth, (k, "sum")]), 1)
            y, mo = [int(x) for x in mth.split("-")]
            row["complete"] = bool(int(g.loc[mth, (list(daily)[0], "count")]) >= calendar.monthrange(y, mo)[1])
            history.append(row)

    # ── forecast vs objective ──
    kpis = []
    src = [k for k in (inp.get("kpis") or []) if isinstance(k, dict) and k.get("kpi")]
    if not src:
        bt = inp.get("brief_targets") or {}
        for key, label in (("non_brand_clicks", "Non-brand organic clicks"), ("organic_sessions", "Organic sessions"), ("leads", "Organic leads (key events)")):
            if isinstance(bt.get(key), (int, float)):
                src.append({"kpi": label, "target": bt[key], "baseline": None, "unit": "per month", "monthly": [], "_from_brief": True})
        if src:
            assumptions.append({"assumption": "The objective agent's KPI tree was not available, so the targets typed in the brief are used and read as the monthly level to reach in the final campaign month.", "basis": "assumed", "check": "Run the Objective agent."})
    for k in src:
        sname = _kpi_series(k.get("kpi"))
        rows = series.get(sname) if sname else None
        mt = [x for x in (k.get("monthly") or []) if isinstance(x, dict) and isinstance(x.get("target"), (int, float))]
        target = k.get("target") if isinstance(k.get("target"), (int, float)) else None
        entry = {"kpi": k.get("kpi"), "unit": k.get("unit"), "series": sname, "baseline_total": None, "expected_total": None, "low": None, "high": None, "target": target, "gap": None, "gap_pct": None, "compare": None, "verdict": None, "note": None}
        if not rows:
            entry["note"] = "Not forecast: %s." % ("this KPI is not a traffic or conversion series the forecast models (share of voice, rankings and revenue are tracked, not forecast)" if not sname else "no stored %s history" % sname.replace("_", " "))
            kpis.append(entry)
            continue
        if mt:
            tm = dict((x["month"], float(x["target"])) for x in mt if x.get("month"))
            use = [r for r in rows if r["month"] in tm]
            if use:
                entry.update({"compare": "period_total", "target": round(sum(tm[r["month"]] for r in use), 1), "baseline_total": round(sum(r["baseline"] for r in use), 1), "expected_total": round(sum(r["expected"] for r in use), 1),
                              "low": round(sum(r["low"] for r in use), 1), "high": round(sum(r["high"] for r in use), 1)})
        if entry["compare"] is None:
            last = rows[-1]
            entry.update({"compare": "final_month", "baseline_total": last["baseline"], "expected_total": last["expected"], "low": last["low"], "high": last["high"]})
        if isinstance(entry["target"], (int, float)):
            entry["gap"] = round(entry["target"] - entry["expected_total"], 1)
            entry["gap_pct"] = safe_div(entry["gap"], entry["target"])
            entry["verdict"] = "on track" if entry["expected_total"] >= entry["target"] else ("within range" if entry["high"] >= entry["target"] else "short")
        kpis.append(entry)

    ranked = _rank_actions(inp.get("actions") or [], portfolio, kw_clicks)

    # ── the gap and what would close it ──
    gap = None
    pk = None
    prim = str(inp.get("primary") or "").lower()
    for e in kpis:
        if e["gap"] is not None and (pk is None or (prim and str(e["kpi"]).lower() == prim)):
            pk = e if (pk is None or str(e["kpi"]).lower() == prim) else pk
    if pk:
        closes = []
        if pk["gap"] > 0:
            n_m = len(months) if pk["compare"] == "period_total" else 1
            per_month = pk["gap"] / float(n_m)
            if pk["series"] in ("clicks", "non_brand_clicks") and ust.get("keywords_used"):
                final = (mu_nb if pk["series"] == "non_brand_clicks" else mu)[-1] if mu else 0.0
                avg = safe_div(final, ust["keywords_used"])
                if avg:
                    closes.append({"lever": "More keywords of the same quality", "value": int(math.ceil(per_month / avg)), "unit": "extra portfolio keywords", "basis": "estimated",
                                   "detail": "Each counted portfolio keyword adds %.0f expected clicks a month at full ramp on average; the gap is %.0f a month." % (avg, per_month)})
            if pk["series"] in ("key_events",) and cvr and spc:
                closes.append({"lever": "Raise the organic key-event rate", "value": round(100 * safe_div(pk["target"], safe_div(pk["expected_total"], cvr)) if pk["expected_total"] else 0, 2), "unit": "% key-event rate needed (now %.2f%%)" % (100 * cvr), "basis": "estimated",
                               "detail": "At the forecast sessions, the target is reached when the key-event rate rises to this level — the conversion workstream's job."})
            top = [r for r in ranked if r["impact_per_hour"] is not None and any(x in str((r["impact"] or {}).get("metric") or "").lower() for x in CLICK_METRICS)][:8]
            if top:
                closes.append({"lever": "Do the highest impact-per-hour actions first", "value": round(sum((r["impact"] or {}).get("value") or 0 for r in top), 1), "unit": "clicks / month claimed by the top %d actions" % len(top), "basis": "estimated",
                               "detail": "; ".join("%s %s" % (r["agent"], r["action_id"]) for r in top)})
            closes.append({"lever": "Extend the period", "value": None, "unit": "", "basis": "assumed", "detail": "Keywords whose target month falls at or after the last campaign month are still ramping when the period ends; their full effect lands later."})
        gap = {"kpi": pk["kpi"], "compare": pk["compare"], "target": pk["target"], "expected": pk["expected_total"], "low": pk["low"], "high": pk["high"], "baseline": pk["baseline_total"], "gap": pk["gap"], "gap_pct": pk["gap_pct"],
               "verdict": pk["verdict"], "would_close": closes}

    main = models.get(primary_series) or {}
    status = main.get("status") or "insufficient_data"
    assumptions += [
        {"assumption": "Baseline = the brand's own history continued: damped trend (the trend flattens beyond the last observed day), weekday pattern and — with a year or more of data — annual seasonality.", "basis": "estimated", "check": "Forecast vs actual on the live dashboard, monthly; retrain when the measured error drifts."},
        {"assumption": "Ranges are the 80th percentile of the absolute error measured on hold-out 30-day sums, widened by √(months ahead).", "basis": "estimated" if status == "ready" else "assumed", "check": "ML panel on the live dashboard."},
        {"assumption": "No allowance is made for a search-engine core update, a site migration or a change in competitor behaviour during the period.", "basis": "assumed", "check": "Algorithm change log and alerts."}]
    return {
        "models": {"win_probability": inp.get("win_model") or {"status": "not_available", "metrics": None},
                   "forecast": {"status": status, "metrics": main.get("metrics"), "method": main.get("method"), "algo": main.get("algo"), "needed": main.get("needed"), "per_series": models}},
        "monthly": monthly, "primary_series": primary_series, "series": series, "history": history, "ratios": ratios, "kpis": kpis, "ranked_actions": ranked, "gap_to_objective": gap,
        "uplift": {"keywords_used": ust.get("keywords_used", 0), "keywords_skipped": ust.get("keywords_without_probability_or_clicks", 0), "by_month": [{"month": m, "clicks": round(mu[i], 1), "sd": round(sd[i], 1)} for i, m in enumerate(months)] if mu else []},
        "assumptions": assumptions, "gaps": gaps,
    }


COMMANDS = {"forecast_run": run}
