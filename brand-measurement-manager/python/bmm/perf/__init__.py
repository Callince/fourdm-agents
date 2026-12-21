"""Performance statistics for the measurement pages (slice B1).

Commands
  perf_significance   each row of a grouping against the rest of the rows: difference, interval, significant or not
  perf_trend          direction of each daily metric (robust slope) and the days that stand out
  perf_concentration  how concentrated spend is: top-N share, HHI, effective number of entities
  perf_export_xlsx    a lens table as a workbook

Every figure is computed here from the rows handed in; nothing is modelled. Heavy libraries are imported inside functions.
"""
import math
import os

from bmm.util import log, safe_div, to_jsonable

# Minimum samples below which a comparison is "too little data". Stated in every result.
MIN = {
    "ctr": {"impressions": 1000, "clicks": 20},
    "cvr": {"clicks": 100, "conversions": 10},
    "cpa": {"conversions": 30, "days": 7},
}
MIN_TREND_DAYS = 14
ANOMALY_Z = 3.5


def _f(v):
    try:
        x = float(v)
        return x if math.isfinite(x) else 0.0
    except (TypeError, ValueError):
        return 0.0


def _newcombe(k1, n1, k2, n2):
    """Difference of two proportions with Newcombe's hybrid-score interval (built from two Wilson intervals)."""
    from bmm.stats import proportion_ci
    l1, u1 = proportion_ci(k1, n1)
    l2, u2 = proportion_ci(k2, n2)
    if l1 is None or l2 is None:
        return None, None, None
    p1, p2 = k1 / n1, k2 / n2
    d = p1 - p2
    return d, d - math.sqrt((p1 - l1) ** 2 + (u2 - p2) ** 2), d + math.sqrt((u1 - p1) ** 2 + (p2 - l2) ** 2)


def _read_daily(inp):
    """→ {key: {date: (spend, conversions)}} from `daily` rows or a CSV path (removed after reading), or None."""
    rows = inp.get("daily")
    path = inp.get("daily_csv")
    if rows is None and path:
        import pandas as pd
        try:
            df = pd.read_csv(path, dtype={"key": str, "date": str}, keep_default_na=False)
        finally:
            try:
                os.remove(path)
            except OSError:
                pass
        rows = df.to_dict(orient="records")
    if not rows:
        return None
    out = {}
    for r in rows:
        out.setdefault(str(r.get("key", "")), {})[str(r.get("date"))] = (_f(r.get("spend")), _f(r.get("conversions")))
    return out


def significance(inp):
    """{rows:[{key,label,impressions,clicks,conversions,spend}], metric, daily?|daily_csv?} → each row against the rest.

    ctr, cvr: difference of two proportions, Newcombe interval from Wilson score intervals.
    cpa: relative difference of cost per conversion. With daily rows the interval is a bootstrap over days
         (bmm.stats.delta_ci on (spend, conversions) pairs); without them conversions are treated as Poisson counts
         and the interval is on the log of the ratio. A lower CPA is the better one."""
    from bmm.stats import delta_ci
    metric = inp.get("metric") or "ctr"
    if metric not in MIN:
        raise ValueError("metric must be ctr, cvr or cpa")
    rows = [r for r in (inp.get("rows") or []) if isinstance(r, dict)]
    mins = MIN[metric]
    tot = {k: sum(_f(r.get(k)) for r in rows) for k in ("impressions", "clicks", "conversions", "spend")}
    daily = _read_daily(inp) if metric == "cpa" else None
    all_days = sorted({d for v in (daily or {}).values() for d in v})
    out = []
    for r in rows:
        key = str(r.get("key", ""))
        a = {k: _f(r.get(k)) for k in tot}
        b = {k: max(0.0, tot[k] - a[k]) for k in tot}
        res = {"key": key, "label": r.get("label", key), "value": None, "rest_value": None, "diff": None, "rel_diff": None, "low": None, "high": None,
               "significant": None, "sample_ok": False, "verdict": "thin", "sample": ""}
        if metric in ("ctr", "cvr"):
            num, den = ("clicks", "impressions") if metric == "ctr" else ("conversions", "clicks")
            res["value"], res["rest_value"] = safe_div(a[num], a[den]), safe_div(b[num], b[den])
            res["sample"] = "%s %s, %s %s" % ("{:,.0f}".format(a[den]), den, "{:,.0f}".format(a[num]), num)
            ok = a[den] >= mins[den] and b[den] >= mins[den] and (a[num] + b[num]) >= mins[num] and a[num] <= a[den] and b[num] <= b[den]
            res["sample_ok"] = bool(ok)
            if ok:
                d, lo, hi = _newcombe(a[num], a[den], b[num], b[den])
                if d is not None:
                    res.update(diff=d, low=lo, high=hi, rel_diff=safe_div(d, res["rest_value"]), significant=bool(lo > 0 or hi < 0))
                    res["verdict"] = "same" if not res["significant"] else ("better" if d > 0 else "worse")
        else:
            res["value"], res["rest_value"] = safe_div(a["spend"], a["conversions"]), safe_div(b["spend"], b["conversions"])
            res["sample"] = "%s conversions" % "{:,.0f}".format(a["conversions"])
            ok = a["conversions"] >= mins["conversions"] and b["conversions"] >= mins["conversions"] and a["spend"] > 0 and b["spend"] > 0
            mine = (daily or {}).get(key)
            use_days = bool(ok and mine and len(mine) >= mins["days"])
            if use_days:
                rest = []
                for d in all_days:
                    sp = sum(v[d][0] for k2, v in daily.items() if k2 != key and d in v)
                    cv = sum(v[d][1] for k2, v in daily.items() if k2 != key and d in v)
                    if sp or cv:
                        rest.append((sp, cv))
                use_days = len(rest) >= mins["days"]
            res["sample_ok"] = bool(ok)
            if ok and use_days:
                # change from the rest (a) to this row (b): relative, ratio of sums resampled over days
                ci = delta_ci(rest, [mine[d] for d in sorted(mine)], relative=True, n=1000)
                res.update(diff=(res["value"] - res["rest_value"]), rel_diff=ci["delta"], low=ci["low"], high=ci["high"], significant=ci["significant"])
                res["sample"] += ", %d days" % len(mine)
            elif ok:
                lr = math.log(res["value"] / res["rest_value"])
                se = math.sqrt(1.0 / a["conversions"] + 1.0 / b["conversions"])
                lo, hi = math.exp(lr - 1.96 * se) - 1, math.exp(lr + 1.96 * se) - 1
                res.update(diff=(res["value"] - res["rest_value"]), rel_diff=math.exp(lr) - 1, low=lo, high=hi, significant=bool(lo > 0 or hi < 0))
            if ok and res["significant"] is not None:
                res["verdict"] = "same" if not res["significant"] else ("better" if res["rel_diff"] < 0 else "worse")
            elif ok:
                res["verdict"], res["sample_ok"] = "thin", False
        if len(rows) < 2:
            res.update(verdict="thin", sample_ok=False, significant=None)
        out.append(res)
    if metric == "cpa":
        method = ("Relative difference in cost per conversion against all other rows; 95% interval by bootstrap over days (ratio of sums, 1,000 resamples)"
                  if daily else "Relative difference in cost per conversion against all other rows; 95% interval on the log ratio with conversions treated as Poisson counts")
        method += ". Needs at least %d conversions on each side%s." % (mins["conversions"], " and %d days" % mins["days"] if daily else "")
    else:
        den, num = ("impressions", "clicks") if metric == "ctr" else ("clicks", "conversions")
        method = ("Difference of two proportions (%s) against all other rows; 95%% Newcombe interval built from Wilson score intervals. "
                  "Needs at least %s %s on each side and %d %s in all.") % ("CTR" if metric == "ctr" else "conversion rate", "{:,}".format(mins[den]), den, mins[num], num)
    return to_jsonable({"metric": metric, "rows": out, "method": method, "minimums": mins})


TREND_METRICS = [("spend", "Spend"), ("impressions", "Impressions"), ("clicks", "Clicks"), ("conversions", "Conversions"), ("ctr", "CTR"), ("cpa", "Cost per conversion")]


def trend(inp):
    """{rows:[{date,spend,impressions,clicks,conversions}]} or {csv} → per metric: direction (Theil–Sen slope with its
    95% interval), the change across the period along that slope, and anomalies (robust z of the residual after a
    weekly decomposition, |z| ≥ 3.5)."""
    import numpy as np
    from bmm.stats import robust_z, stl_like
    rows = inp.get("rows")
    if rows is None and inp.get("csv"):
        import pandas as pd
        path = inp["csv"]
        try:
            rows = pd.read_csv(path).to_dict(orient="records")
        finally:
            try:
                os.remove(path)
            except OSError:
                pass
    rows = sorted([r for r in (rows or []) if r.get("date") and r.get("spend") is not None], key=lambda r: str(r["date"]))
    n = len(rows)
    dates = [str(r["date"])[:10] for r in rows]
    cols = {k: np.array([_f(r.get(k)) for r in rows], dtype=float) for k in ("spend", "impressions", "clicks", "conversions")}
    out = []
    for key, label in TREND_METRICS:
        if key == "ctr":
            with np.errstate(divide="ignore", invalid="ignore"):
                y = np.where(cols["impressions"] > 0, cols["clicks"] / cols["impressions"], np.nan)
        elif key == "cpa":
            with np.errstate(divide="ignore", invalid="ignore"):
                y = np.where(cols["conversions"] > 0, cols["spend"] / cols["conversions"], np.nan)
        else:
            y = cols[key] if n else np.array([])
        ok = np.isfinite(y) if n else np.array([], dtype=bool)
        m = {"metric": key, "label": label, "direction": "thin", "change": None, "slope": None, "slope_low": None, "slope_high": None, "n": int(ok.sum()) if n else 0, "anomalies": []}
        if n and ok.sum() >= MIN_TREND_DAYS and not np.all(y[ok] == 0):
            from scipy.stats import theilslopes
            x = np.arange(n, dtype=float)[ok]
            slope, intercept, lo, hi = theilslopes(y[ok], x)
            start, end = intercept + slope * x[0], intercept + slope * x[-1]
            level = float(np.median(y[ok]))
            change = safe_div(end - start, abs(start)) if start > 0 else None
            real = (lo > 0 or hi < 0) and level > 0 and abs(slope * (x[-1] - x[0])) >= 0.05 * abs(level)
            m.update(slope=float(slope), slope_low=float(lo), slope_high=float(hi), change=change, direction=("up" if slope > 0 else "down") if real else "flat")
            # anomalies: what the weekly pattern and the trend do not explain
            filled = y.copy()
            if (~ok).any():
                filled[~ok] = np.interp(np.arange(n)[~ok], np.arange(n)[ok], y[ok])
            dec = stl_like(filled.tolist(), period=7)
            resid = np.array(dec["resid"], dtype=float)
            z = np.array(robust_z(resid.tolist()), dtype=float)
            exp = np.array(dec["trend"], dtype=float) + np.array(dec["seasonal"], dtype=float)
            material = np.abs(y - exp) >= 0.1 * abs(level)   # a tiny wobble on a very steady series is not an event
            for i in np.where(ok & np.isfinite(z) & (np.abs(z) >= ANOMALY_Z) & material)[0]:
                m["anomalies"].append({"date": dates[i], "value": float(y[i]), "expected": float(exp[i]), "size": float(y[i] - exp[i]), "z": float(z[i]), "direction": "high" if z[i] > 0 else "low"})
            m["anomalies"] = sorted(m["anomalies"], key=lambda a: -abs(a["z"]))[:6]
        out.append(m)
    log("trend on %d days: %s" % (n, ", ".join("%s %s" % (m["metric"], m["direction"]) for m in out)))
    return to_jsonable({
        "metrics": out, "min_days": MIN_TREND_DAYS,
        "method": ("Direction: Theil–Sen slope of the daily values; called up or down only when its 95%% interval excludes zero and the move across the period is at least 5%% of the median day. "
                   "Unusual days: the value left after removing a centred moving-average trend and the weekday pattern, flagged when its median/MAD z-score is %.1f or more and it is at least 10%% of the median day away from what was expected. Needs %d days.") % (ANOMALY_Z, MIN_TREND_DAYS),
    })


def concentration(inp):
    """{rows:[{key,label,spend}], top_n?} → shares of the largest entities, HHI (sum of squared shares) and the
    effective number of entities (1 / HHI)."""
    rows = [{"key": str(r.get("key", "")), "label": r.get("label", r.get("key", "")), "spend": _f(r.get("spend"))} for r in (inp.get("rows") or []) if isinstance(r, dict)]
    rows = sorted([r for r in rows if r["spend"] > 0], key=lambda r: -r["spend"])
    total = sum(r["spend"] for r in rows)
    top_n = int(inp.get("top_n") or 5)
    method = "Shares of spend by entity; HHI is the sum of squared shares (1 = all spend in one entity), effective number = 1 ÷ HHI. Concentrated at HHI 0.25 or more, moderate from 0.15."
    if not rows or total <= 0:
        return {"n": 0, "top": [], "top1_share": None, "top3_share": None, "top5_share": None, "hhi": None, "effective_n": None, "level": "thin", "method": method}
    shares = [r["spend"] / total for r in rows]
    hhi = sum(s * s for s in shares)
    cum = lambda k: sum(shares[:k]) if len(shares) >= 1 else None
    return to_jsonable({
        "n": len(rows), "top": [{"key": r["key"], "label": r["label"], "share": s} for r, s in list(zip(rows, shares))[:top_n]],
        "top1_share": cum(1), "top3_share": cum(3), "top5_share": cum(5), "hhi": hhi, "effective_n": safe_div(1.0, hhi),
        "level": "thin" if len(rows) < 2 else "concentrated" if hhi >= 0.25 else "moderate" if hhi >= 0.15 else "spread", "method": method,
    })


def export_xlsx(inp):
    """{path, title, subtitle, columns:[{key,label,unit}], rows:[{…}], total?, notes?[], currency} → writes the workbook, returns {path, rows}."""
    import xlsxwriter
    path = inp["path"]
    cols = inp.get("columns") or []
    rows = inp.get("rows") or []
    cur = inp.get("currency") or "INR"
    sym = {"INR": "₹", "USD": "$", "EUR": "€", "GBP": "£"}.get(cur, cur + " ")
    wb = xlsxwriter.Workbook(path, {"nan_inf_to_errors": True})
    ws = wb.add_worksheet("Table")
    f_title = wb.add_format({"bold": True, "font_size": 14})
    f_sub = wb.add_format({"font_color": "#666666"})
    f_head = wb.add_format({"bold": True, "bg_color": "#EDE9FE", "border": 1, "text_wrap": True, "valign": "top"})
    grouping = "#,##,##0" if cur == "INR" else "#,##0"
    fmts = {
        "money": wb.add_format({"num_format": '"%s"%s.00' % (sym, grouping)}), "int": wb.add_format({"num_format": grouping}),
        "pct": wb.add_format({"num_format": "0.00%"}), "x": wb.add_format({"num_format": '0.00"x"'}), "text": wb.add_format({}),
    }
    bold = {k: wb.add_format({"bold": True, "top": 1, "num_format": v.num_format}) for k, v in fmts.items()}
    ws.write(0, 0, inp.get("title") or "Performance", f_title)
    ws.write(1, 0, inp.get("subtitle") or "", f_sub)
    head = 3
    for c, col in enumerate(cols):
        ws.write(head, c, col.get("label", col.get("key")), f_head)
        ws.set_column(c, c, 34 if c == 0 else 16)

    def put(r, row, table):
        for c, col in enumerate(cols):
            v = row.get(col["key"])
            unit = col.get("unit") or "text"
            if v is None or (isinstance(v, float) and not math.isfinite(v)):
                ws.write(r, c, "—", table["text"])
            elif unit == "text" or isinstance(v, str):
                ws.write(r, c, str(v), table["text"])
            else:
                ws.write_number(r, c, float(v), table.get(unit, table["int"]))
    for i, row in enumerate(rows):
        put(head + 1 + i, row, fmts)
    r = head + 1 + len(rows)
    if inp.get("total"):
        put(r, inp["total"], bold)
        r += 1
    ws.freeze_panes(head + 1, 1)
    notes = [n for n in (inp.get("notes") or []) if n]
    if notes:
        wn = wb.add_worksheet("Notes")
        wn.set_column(0, 0, 140)
        for i, n in enumerate(notes):
            wn.write(i, 0, str(n))
    wb.close()
    return {"path": path, "rows": len(rows)}


COMMANDS = {
    "perf_significance": significance,
    "perf_trend": trend,
    "perf_concentration": concentration,
    "perf_export_xlsx": export_xlsx,
}
