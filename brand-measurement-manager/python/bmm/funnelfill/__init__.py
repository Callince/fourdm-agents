"""bmm.funnelfill — audience funnel fill (slice B2).

Fill = unique people reached in a period ÷ the audience that exists in the planned segment.

Reach is NOT additive, so it is never summed and called reach. For every unit of delivery (a campaign, or an ad set when
only part of a campaign belongs to a segment) and every period:

  observed    a platform reach row that lies inside the period and covers every day the unit delivered in it
  estimated   no such row: the floor is the largest reported sub-period (a row cut by the period edge counts for the
              share of its impressions that fall inside), the ceiling is the sum of sub-periods (never above impressions)

A segment made of several units has no de-duplicated figure: floor = the largest unit, ceiling = the sum, capped at
the available audience. The reported value of an estimate is always the floor ("at least").

Commands
  funnelfill_compute      matching, reach resolution with ranges, stage roll-up, cumulative curve, pace
  funnelfill_parse_plan   a media plan (.xlsx / .csv) → planned segments
  funnelfill_demo_plan    the demo brand's planned segments (derived from bmm.demoworld)
"""
import datetime
import math
import re

from bmm.util import log, safe_div

STAGES = ["awareness", "consideration", "conversion", "retargeting"]
STAGE_LABEL = {"awareness": "Awareness", "consideration": "Consideration", "conversion": "Conversion", "retargeting": "Retargeting"}
_STAGE_ALIAS = [
    ("retargeting", r"retarget|remarket|retention|loyal|crm|re-?engage|rtg|existing"),
    ("awareness", r"aware|tofu|top|reach|brand|upper|video view"),
    ("consideration", r"consider|mofu|mid|traffic|engage|interest|evaluat"),
    ("conversion", r"conver|bofu|bottom|lead|sale|purchase|perform|lower|action|acquisition"),
]
MATCH_KEYS = ["platforms", "funnel_stages", "audience_types", "campaign_like", "adset_like", "audience_like"]
METRICS = ["spend", "impressions", "clicks", "link_clicks", "conversions", "leads", "video_views", "engagements"]
PACE_MIN_POINTS = 6
PACE_HORIZON_WEEKS = 104


def norm_stage(v):
    """Any spelling of a funnel stage → awareness | consideration | conversion | retargeting | ''."""
    t = str(v or "").strip().lower()
    if t in STAGES:
        return t
    for key, rx in _STAGE_ALIAS:
        if t and re.search(rx, t):
            return key
    return ""


def _ord(v):
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return int(v)
    if isinstance(v, datetime.datetime):
        return v.date().toordinal()
    if isinstance(v, datetime.date):
        return v.toordinal()
    y, m, d = str(v)[:10].split("-")
    return datetime.date(int(y), int(m), int(d)).toordinal()


def _iso(o):
    return datetime.date.fromordinal(int(o)).isoformat()


def _frame(inp, key, cols):
    """Rows as a DataFrame: `<key>_path` (a temp CSV, removed after reading) or `<key>` (a list of dicts)."""
    import os
    import pandas as pd
    path = inp.get(key + "_path")
    if path:
        try:
            df = pd.read_csv(path, keep_default_na=False, dtype=str)
        except Exception:
            df = pd.DataFrame(columns=cols)
        try:
            os.remove(path)
        except OSError:
            pass
    else:
        df = pd.DataFrame(inp.get(key) or [], columns=None)
    for c in cols:
        if c not in df.columns:
            df[c] = ""
    return df[cols].copy() if len(df) else pd.DataFrame(columns=cols)


def _num(df, cols):
    import pandas as pd
    for c in cols:
        df[c] = pd.to_numeric(df[c], errors="coerce").fillna(0.0)
    return df


# ───────────── matching ─────────────
def _rules(seg):
    """The segment's matching rules, lower-cased. A segment with no rule at all claims the delivery of its own
    platform and funnel stage."""
    raw = seg.get("match") or {}
    if not isinstance(raw, dict):
        raw = {}
    out = {}
    for k in MATCH_KEYS:
        v = raw.get(k)
        if isinstance(v, str):
            v = [v]
        vals = [str(x).strip().lower() for x in (v or []) if x is not None]
        if k in ("campaign_like", "adset_like", "audience_like"):
            vals = [x for x in vals if x]
        if k == "funnel_stages":
            vals = [norm_stage(x) or x for x in vals if x]
        out[k] = vals
    plat = str(seg.get("platform") or "").strip().lower()
    if not out["platforms"] and plat:
        out["platforms"] = [plat]
    if not any(out[k] for k in MATCH_KEYS if k != "platforms"):
        st = norm_stage(seg.get("funnel_stage"))
        if st:
            out["funnel_stages"] = [st]
    return out


def _belongs(rule, e):
    if rule["platforms"] and e["platform"] not in rule["platforms"]:
        return False
    if rule["funnel_stages"] and e["funnel_stage"] not in rule["funnel_stages"]:
        return False
    if rule["audience_types"] and e["audience_type"] not in rule["audience_types"]:
        return False
    if rule["campaign_like"] and not any(p in e["campaign_l"] for p in rule["campaign_like"]):
        return False
    if rule["adset_like"] and not any(p in e["adset_l"] for p in rule["adset_like"]):
        return False
    if rule["audience_like"] and not any(p in e["audience_l"] for p in rule["audience_like"]):
        return False
    return True


def match_entities(segments, entities):
    """→ {(platform, campaign_l, adset_l): segment id | None}. An entity belongs to the first segment by `sort`
    whose every non-empty rule matches."""
    segs = sorted(segments, key=lambda s: (s.get("sort") or 0, str(s.get("name") or "")))
    rules = [(s["id"], _rules(s)) for s in segs]
    out = {}
    for e in entities:
        hit = None
        for sid, r in rules:
            if _belongs(r, e):
                hit = sid
                break
        out[(e["platform"], e["campaign_l"], e["adset_l"])] = hit
    return out


# ───────────── reach of one unit in one period ─────────────
def unit_reach(rows, days, imps, p0, p1):
    """Reach of one unit (a campaign or an ad set) in [p0, p1] (ordinals, inclusive).

    rows = (start[], end[], reach[]) numpy arrays of the platform's reach rows for the unit; days / imps = its daily
    impressions (sorted ordinals). → None when the unit did not deliver in the period, else
    {value, low, high, basis, kind: exact | floor | none, impressions, row?: (start, end)}."""
    import numpy as np
    m = (days >= p0) & (days <= p1) & (imps > 0)
    if not m.any():
        return None
    act = days[m]
    a0, a1 = int(act[0]), int(act[-1])
    total = float(imps[m].sum())
    none = {"value": None, "low": None, "high": total, "basis": "estimated", "kind": "none", "impressions": total}
    if rows is None or not len(rows[0]):
        return none
    s, e, r = rows
    ok = np.isfinite(r) & (r > 0)
    exact = ok & (s >= p0) & (e <= p1) & (s <= a0) & (e >= a1)
    if exact.any():
        idx = np.where(exact)[0]
        i = int(idx[np.argmin((e - s)[idx])])
        v = float(r[i])
        return {"value": v, "low": v, "high": v, "basis": "observed", "kind": "exact", "impressions": total, "row": (int(s[i]), int(e[i]))}
    inter = ok & (e >= p0) & (s <= p1)
    if not inter.any():
        return none
    idx = np.where(inter)[0]
    floors = []
    for i in idx:
        if s[i] >= p0 and e[i] <= p1:
            floors.append(float(r[i]))
        else:
            in_row = float(imps[(days >= s[i]) & (days <= e[i])].sum())
            both = float(imps[(days >= max(s[i], p0)) & (days <= min(e[i], p1))].sum())
            if in_row > 0 and both > 0:
                floors.append(float(r[i]) * both / in_row)
    low = max(floors) if floors else None
    span = (e - s)[idx]
    day_imps = np.zeros(p1 - p0 + 1)
    day_imps[act - p0] = imps[m]

    def cover(order):
        used = np.zeros(p1 - p0 + 1, dtype=bool)
        tot = 0.0
        for i in order:
            lo, hi = max(int(s[i]), p0) - p0, min(int(e[i]), p1) - p0
            if used[lo:hi + 1].any():
                continue
            used[lo:hi + 1] = True
            tot += float(r[i])
        return tot + float(day_imps[~used].sum())      # days no reach row covers: at most their impressions

    high = min(cover(idx[np.argsort(-span, kind="stable")]), cover(idx[np.argsort(span, kind="stable")]), total)
    if low is not None:
        low = min(low, high)
    return {"value": low, "low": low, "high": high, "basis": "estimated", "kind": "floor" if low is not None else "none", "impressions": total}


def combine(units, available=None):
    """Several units → one Measured. One exact unit is observed; anything else is a floor (the largest unit) and a
    ceiling (the sum, capped at the available audience)."""
    units = [u for u in units if u is not None]
    if not units:
        return {"value": None, "basis": "observed", "low": None, "high": None, "kind": "no_delivery", "units": 0, "unknown": 0}
    known = [u for u in units if u["value"] is not None]
    unknown = len(units) - len(known)
    if len(units) == 1 and units[0]["kind"] == "exact":
        u = units[0]
        return {"value": u["value"], "basis": "observed", "low": u["value"], "high": u["value"], "kind": "exact", "units": 1, "unknown": 0, "row": u.get("row")}
    if not known:
        return {"value": None, "basis": "estimated", "low": None, "high": None, "kind": "none", "units": len(units), "unknown": unknown}
    low = max(u["low"] for u in known)
    high = sum((u["high"] if u["high"] is not None else u["impressions"]) for u in units)
    if available is not None and available > 0:
        high = min(high, float(available))
    high = max(high, low)
    kind = "floor" if len(units) == 1 else "overlap"
    return {"value": low, "basis": "estimated", "low": low, "high": high, "kind": kind, "units": len(units), "unknown": unknown,
            "all_exact": all(u["kind"] == "exact" for u in units)}


def _note(m, what="campaigns or ad sets"):
    k = m.get("kind")
    if k == "exact":
        row = m.get("row")
        return "As the platform reported it for %s to %s." % (_iso(row[0]), _iso(row[1])) if row else "As the platform reported it."
    if k == "no_delivery":
        return "No delivery in this period."
    if k == "none":
        return "The platform reported no reach for this delivery."
    if k == "floor":
        return "No single reach figure covers these dates. The value is the largest reported sub-period; the ceiling is the sum of sub-periods."
    txt = "Overlap between the %d %s is unknown. The value is the largest one; the ceiling is their sum." % (m.get("units", 0), what)
    if m.get("unknown"):
        txt += " %d of them report no reach." % m["unknown"]
    return txt


def _measured(m, what="campaigns or ad sets"):
    return {"value": m["value"], "basis": m["basis"], "low": m["low"], "high": m["high"], "note": _note(m, what)}


# ───────────── pace ─────────────
def pace(points, available, last_date):
    """When does the cumulative reach get to 50% / 80% of the available audience at the current rate?

    points = weekly cumulative reach (floats, oldest first). A saturation curve R(t) = L(1 − e^(−t/τ)) is fitted with
    scipy when there are at least 6 weekly points and it fits (r² ≥ 0.8); otherwise the pace is linear over the last
    four weeks, and says so. → {method, kind: saturation | linear, weekly_new, asymptote, targets[]} or None."""
    import numpy as np
    pts = [float(p) for p in points if p is not None]
    if available is None or available <= 0 or len(pts) < 2:
        return None
    y = np.array(pts)
    n = len(y)
    cur = float(y[-1])
    k = min(4, n - 1)
    rate = float((y[-1] - y[-1 - k]) / k)
    out = {"kind": "linear", "method": "linear pace over the last %d week%s" % (k, "" if k == 1 else "s"), "weekly_new": rate, "asymptote": None, "r2": None, "points": n, "basis": "estimated"}
    fit = None
    if n >= PACE_MIN_POINTS and cur > 0:
        try:
            from scipy.optimize import curve_fit
            t = np.arange(1, n + 1, dtype=float)

            def f(tt, L, tau):
                return L * (1.0 - np.exp(-tt / tau))
            (L, tau), _ = curve_fit(f, t, y, p0=[max(cur * 1.5, 1.0), max(n / 2.0, 1.0)], bounds=([cur * 0.999, 0.05], [max(cur * 200.0, 1.0), 5000.0]), maxfev=20000)
            ss_res = float(((y - f(t, L, tau)) ** 2).sum())
            ss_tot = float(((y - y.mean()) ** 2).sum())
            r2 = 1.0 - ss_res / ss_tot if ss_tot > 0 else None
            if r2 is not None and r2 >= 0.8 and math.isfinite(L) and math.isfinite(tau):
                fit = (float(L), float(tau), float(r2))
        except Exception:
            fit = None
    if fit:
        L, tau, r2 = fit
        out.update(kind="saturation", method="saturation curve fitted to %d weekly points (scipy curve_fit, r² %.2f)" % (n, r2), asymptote=L, r2=r2)
    targets = []
    for share in (0.5, 0.8):
        goal = share * float(available)
        if cur >= goal:
            first = next((i for i, v in enumerate(pts) if v >= goal), n - 1)
            targets.append({"share": share, "status": "reached", "date": _iso(last_date - 7 * (n - 1 - first)), "weeks": 0})
            continue
        weeks = None
        if fit:
            L, tau, _ = fit
            if L > goal * 1.0001:
                t_goal = -tau * math.log(1.0 - goal / L)
                weeks = max(0.0, t_goal - n)
        elif rate > 0:
            weeks = (goal - cur) / rate
        if weeks is None or not math.isfinite(weeks) or weeks > PACE_HORIZON_WEEKS:
            targets.append({"share": share, "status": "will_not", "date": None, "weeks": None})
        else:
            targets.append({"share": share, "status": "on_pace", "date": _iso(last_date + int(math.ceil(weeks * 7))), "weeks": round(weeks, 1)})
    out["targets"] = targets
    return out


def _pool_curve(sums, end_value):
    """Cumulative reach through a single-pool overlap model fitted to the period's exact reach: N(1 − e^(−S/N)) with N
    solved so the last point equals the reported reach. `sums` = running sum of sub-period reach."""
    s_end = sums[-1]
    if not s_end or end_value is None or end_value >= s_end * 0.999:
        return list(sums)
    lo, hi = end_value, max(end_value * 1e6, 1.0)
    for _ in range(200):
        mid = (lo + hi) / 2.0
        if mid * (1.0 - math.exp(-s_end / mid)) < end_value:
            lo = mid
        else:
            hi = mid
    n = (lo + hi) / 2.0
    return [n * (1.0 - math.exp(-s / n)) for s in sums]


# ───────────── the command ─────────────
class _World(object):
    """The inputs, indexed once."""

    def __init__(self, inp):
        import numpy as np
        import pandas as pd
        ent = _frame(inp, "entities", ["platform", "campaign", "adset", "funnel_stage", "audience", "audience_type"])
        for c in ent.columns:
            ent[c] = ent[c].astype(str)
        ent["platform"] = ent["platform"].str.strip().str.lower()
        ent["campaign_l"] = ent["campaign"].str.lower()
        ent["adset_l"] = ent["adset"].str.lower()
        ent["audience_l"] = ent["audience"].str.lower()
        ent["audience_type"] = ent["audience_type"].str.strip().str.lower()
        ent["funnel_stage"] = [norm_stage(x) for x in ent["funnel_stage"]]
        ent = ent.drop_duplicates(["platform", "campaign_l", "adset_l"]).reset_index(drop=True)
        self.entities = ent.to_dict(orient="records")
        self.ent_by_key = dict(((e["platform"], e["campaign_l"], e["adset_l"]), e) for e in self.entities)

        f = _frame(inp, "facts", ["platform", "campaign", "adset", "date"] + METRICS)
        f = _num(f, METRICS)
        f["platform"] = f["platform"].astype(str).str.strip().str.lower()
        f["campaign_l"] = f["campaign"].astype(str).str.lower()
        f["adset_l"] = f["adset"].astype(str).str.lower()
        f["d"] = [_ord(x) for x in f["date"]]
        self.camp_name = dict(((e["platform"], e["campaign_l"]), e["campaign"]) for e in self.entities)
        for p_, c_, n_ in zip(f["platform"], f["campaign_l"], f["campaign"].astype(str)):
            self.camp_name.setdefault((p_, c_), n_)
        if len(f):
            f = f.groupby(["platform", "campaign_l", "adset_l", "d"], as_index=False)[METRICS].sum()
            f["d"] = f["d"].astype(int)
        else:
            f = pd.DataFrame(columns=["platform", "campaign_l", "adset_l", "d"] + METRICS)
        self.facts = f
        # an entity that delivered but is missing from dim_entity still counts (as unplanned, stage unknown)
        camp_stage = {}
        for e in self.entities:
            if e["funnel_stage"]:
                camp_stage.setdefault((e["platform"], e["campaign_l"]), e)
        for key in set(zip(f["platform"], f["campaign_l"], f["adset_l"])) if len(f) else []:
            if key not in self.ent_by_key:
                sib = camp_stage.get((key[0], key[1]), {})     # the same campaign, read at another level
                e = {"platform": key[0], "campaign": self.camp_name.get((key[0], key[1]), key[1]), "adset": key[2], "funnel_stage": sib.get("funnel_stage", ""), "audience": "",
                     "audience_type": sib.get("audience_type", ""), "campaign_l": key[1], "adset_l": key[2], "audience_l": ""}
                self.entities.append(e)
                self.ent_by_key[key] = e
        self.adset_imps, self.camp_imps = {}, {}
        if len(f):
            for key, g in f.groupby(["platform", "campaign_l", "adset_l"], sort=False):
                g = g.sort_values("d")
                self.adset_imps[key] = (g["d"].to_numpy(dtype=np.int64), g["impressions"].to_numpy(dtype=float))
            cg = f.groupby(["platform", "campaign_l", "d"], as_index=False)["impressions"].sum()
            for key, g in cg.groupby(["platform", "campaign_l"], sort=False):
                g = g.sort_values("d")
                self.camp_imps[key] = (g["d"].to_numpy(dtype=np.int64), g["impressions"].to_numpy(dtype=float))

        r = _frame(inp, "reach", ["platform", "level", "campaign", "adset", "period_start", "period_end", "reach"])
        r["reach"] = pd.to_numeric(r["reach"], errors="coerce")
        r = r[r["reach"].notna()]
        self.reach = {}
        self.reach_rows = int(len(r))
        if len(r):
            r["platform"] = r["platform"].astype(str).str.strip().str.lower()
            r["level"] = r["level"].astype(str).str.strip().str.lower()
            r["campaign_l"] = r["campaign"].astype(str).str.lower()
            r["adset_l"] = r["adset"].astype(str).str.lower()
            r["s"] = [_ord(x) for x in r["period_start"]]
            r["e"] = [_ord(x) for x in r["period_end"]]
            r = r.drop_duplicates(["platform", "level", "campaign_l", "adset_l", "s", "e"], keep="last")
            for key, g in r.groupby(["level", "platform", "campaign_l", "adset_l"], sort=False):
                self.reach[key] = (g["s"].to_numpy(dtype=np.int64), g["e"].to_numpy(dtype=np.int64), g["reach"].to_numpy(dtype=float))

        g4 = _frame(inp, "ga4", ["platform", "campaign", "date", "sessions", "engaged_sessions", "key_events"])
        g4 = _num(g4, ["sessions", "engaged_sessions", "key_events"])
        if len(g4):
            g4["platform"] = g4["platform"].astype(str).str.strip().str.lower()
            g4["campaign_l"] = g4["campaign"].astype(str).str.lower()
            g4["d"] = [_ord(x) for x in g4["date"]]
        self.ga4 = g4
        self.adsets_of = {}
        for (p, c, a) in self.ent_by_key:
            self.adsets_of.setdefault((p, c), []).append(a)

    def facts_in(self, p0, p1):
        f = self.facts
        return f[(f["d"] >= p0) & (f["d"] <= p1)] if len(f) else f

    def units_for(self, keys, p0, p1):
        """The reach units of a set of matched (platform, campaign, adset) keys in a period: a whole campaign where
        every ad set that delivered in the period is in the set, otherwise its ad sets one by one."""
        import numpy as np
        by_camp = {}
        for (p, c, a) in keys:
            by_camp.setdefault((p, c), set()).add(a)
        units = []
        for (p, c), mine in sorted(by_camp.items()):
            delivering = []
            for a in self.adsets_of.get((p, c), []):
                d, i = self.adset_imps.get((p, c, a), (None, None))
                if d is not None and ((d >= p0) & (d <= p1) & (i > 0)).any():
                    delivering.append(a)
            if not any(a in mine for a in delivering):
                continue
            whole = all(a in mine for a in delivering)
            if whole and (("campaign", p, c, "") in self.reach or not any(("adset", p, c, a) in self.reach for a in delivering)):
                d, i = self.camp_imps[(p, c)]
                u = unit_reach(self.reach.get(("campaign", p, c, "")), d, i, p0, p1)
                if u:
                    u.update(level="campaign", platform=p, campaign=c, adset="")
                    units.append(u)
                continue
            for a in sorted(x for x in delivering if x in mine):
                d, i = self.adset_imps[(p, c, a)]
                rows = self.reach.get(("adset", p, c, a))
                if rows is None and ("campaign", p, c, "") in self.reach:
                    # part of a campaign with no ad-set reach: its share of the campaign's reach, by impressions
                    cd, ci = self.camp_imps[(p, c)]
                    cu = unit_reach(self.reach[("campaign", p, c, "")], cd, ci, p0, p1)
                    mine_imps = float(i[(d >= p0) & (d <= p1)].sum())
                    if cu and cu["value"] is not None and cu["impressions"] > 0:
                        v = cu["value"] * mine_imps / cu["impressions"]
                        u = {"value": v, "low": v, "high": min(cu["high"], mine_imps), "basis": "estimated", "kind": "floor", "impressions": mine_imps, "prorated": True}
                        u["high"] = max(u["high"], v)
                    else:
                        u = {"value": None, "low": None, "high": mine_imps, "basis": "estimated", "kind": "none", "impressions": mine_imps}
                else:
                    u = unit_reach(rows, d, i, p0, p1)
                if u:
                    u.update(level="adset", platform=p, campaign=c, adset=a)
                    units.append(u)
        return units


def _sum_metrics(frame):
    return dict((m, float(frame[m].sum()) if len(frame) else 0.0) for m in METRICS)


def _stage_available(segs):
    """Sum only where segments cannot share people: different platforms, or declared non-overlapping. Otherwise the
    largest, flagged. → (available | None, overlap_flag, note)"""
    known = [s for s in segs if s.get("available_size") is not None]
    if not known:
        return None, False, ""
    groups = {}
    for s in known:
        groups.setdefault(str(s.get("platform") or "").lower(), []).append(s)
    total, flagged = 0.0, False
    for plat, items in groups.items():
        if plat == "":
            continue
        if len(items) == 1 or all(bool((s.get("match") or {}).get("non_overlapping")) for s in items):
            total += sum(float(s["available_size"]) for s in items)
        else:
            total += max(float(s["available_size"]) for s in items)
            flagged = True
    cross = groups.get("")
    if cross:
        c = max(float(s["available_size"]) for s in cross) if not all(bool((s.get("match") or {}).get("non_overlapping")) for s in cross) else sum(float(s["available_size"]) for s in cross)
        if len(cross) > 1 and not all(bool((s.get("match") or {}).get("non_overlapping")) for s in cross):
            flagged = True
        if total > 0:
            flagged = True
        total = max(total, c)
    note = "Segments on the same platform may share people, so the largest one is used rather than their sum." if flagged else ""
    return total, flagged, note


def _fill_period(w, segments, assign, p0, p1, detail=False):
    """Fill of every segment and stage in one period."""
    f = w.facts_in(p0, p1)
    seg_of = [assign.get((p, c, a)) for p, c, a in zip(f["platform"], f["campaign_l"], f["adset_l"])] if len(f) else []
    f = f.assign(seg=seg_of) if len(f) else f.assign(seg=[])
    totals = _sum_metrics(f)
    out_segments, seg_units = [], {}
    for s in segments:
        sid = s["id"]
        keys = [k for k, v in assign.items() if v == sid]
        mine = f[f["seg"] == sid] if len(f) else f
        m = _sum_metrics(mine)
        avail = s.get("available_size")
        avail = float(avail) if avail is not None else None
        units = w.units_for(keys, p0, p1)
        seg_units[sid] = units
        r = combine(units, avail)
        reached = _measured(r)
        v = reached["value"]
        planned = s.get("planned_reach")
        row = {
            "id": sid, "name": s.get("name") or "", "funnel_stage": norm_stage(s.get("funnel_stage")) or "awareness", "platform": str(s.get("platform") or "").lower(),
            "available": {"value": avail, "basis": s.get("size_basis") or "assumed", "note": s.get("size_source") or ""},
            "planned_reach": float(planned) if planned is not None else None,
            "reached": reached,
            "fill": safe_div(v, avail), "fill_low": safe_div(reached["low"], avail), "fill_high": safe_div(reached["high"], avail),
            "vs_plan": safe_div(v, planned),
            "frequency": safe_div(m["impressions"], v), "spend": m["spend"], "impressions": m["impressions"], "clicks": m["clicks"], "link_clicks": m["link_clicks"], "conversions": m["conversions"],
            "cost_per_1000_reached": (safe_div(m["spend"], v) or 0) * 1000.0 if v else None,
            "matched_entities": len(units),
            "note": reached["note"],
        }
        if detail:
            matched = []
            if len(mine):
                g = mine.groupby(["platform", "campaign_l"], as_index=False)[METRICS].sum()
                for rec in g.to_dict(orient="records"):
                    us = [u for u in units if u["platform"] == rec["platform"] and u["campaign"] == rec["campaign_l"]]
                    mr = combine(us, None)
                    matched.append({"platform": rec["platform"], "campaign": w.camp_name.get((rec["platform"], rec["campaign_l"]), rec["campaign_l"]), "level": us[0]["level"] if us else "campaign",
                                    "ad_sets": len(set(mine[(mine["platform"] == rec["platform"]) & (mine["campaign_l"] == rec["campaign_l"])]["adset_l"])),
                                    "spend": rec["spend"], "impressions": rec["impressions"], "reached": _measured(mr, "ad sets")})
            row["matched"] = sorted(matched, key=lambda x: -x["spend"])
        out_segments.append(row)

    stages = []
    for st in STAGES:
        segs = [s for s in segments if (norm_stage(s.get("funnel_stage")) or "awareness") == st]
        rows = [r for r in out_segments if r["funnel_stage"] == st]
        avail, flagged, anote = _stage_available(segs)
        units = [u for s in segs for u in seg_units[s["id"]]]
        if len(rows) == 1:
            reached = dict(rows[0]["reached"])
        else:
            known = [r for r in rows if r["reached"]["value"] is not None]
            if not known:
                reached = {"value": None, "basis": "estimated" if rows else "observed", "low": None, "high": None, "note": "No planned segment in this stage." if not rows else "No reach is reported for this stage's delivery."}
            else:
                low = max(r["reached"]["value"] for r in known)
                high = sum((r["reached"]["high"] if r["reached"]["high"] is not None else r["impressions"]) for r in rows)
                if avail:
                    high = min(high, avail)
                high = max(high, low)
                reached = {"value": low, "basis": "estimated", "low": low, "high": high, "note": "Overlap between the %d segments of this stage is unknown. The value is the largest segment; the ceiling is their sum." % len(rows)}
        mine = f[f["seg"].isin([s["id"] for s in segs])] if len(f) else f
        m = _sum_metrics(mine)
        g = _ga4_for(w, mine, p0, p1)
        engaged_v = m["link_clicks"] if m["link_clicks"] > 0 else m["clicks"]
        engaged_note = "%s as the platforms report them: actions, not unique people." % ("Link clicks" if m["link_clicks"] > 0 else "Clicks")
        if g["sessions"] is not None:
            engaged_note += " Analytics tied %d%% of these clicks to site sessions." % round(100 * (g["coverage"] or 0))
        stages.append({
            "stage": st, "label": STAGE_LABEL[st], "available": avail, "available_overlap": flagged, "available_note": anote,
            "reached": reached, "fill": safe_div(reached["value"], avail), "fill_low": safe_div(reached.get("low"), avail), "fill_high": safe_div(reached.get("high"), avail),
            "engaged": {"value": engaged_v if rows else None, "basis": "observed", "note": engaged_note if rows else "No planned segment in this stage."},
            "converted": {"value": m["conversions"] if rows else None, "basis": "observed", "note": "Conversions as the platforms report them." if rows else "No planned segment in this stage."},
            "spend": m["spend"], "segments": len(rows), "impressions": m["impressions"], "clicks": m["clicks"], "link_clicks": m["link_clicks"], "conversions": m["conversions"], "leads": m["leads"],
            "video_views": m["video_views"], "engagements": m["engagements"],
            "sessions": g["sessions"], "engaged_sessions": g["engaged_sessions"], "key_events": g["key_events"], "ga4_coverage": g["coverage"], "ga4_basis": g["basis"],
            "frequency": safe_div(m["impressions"], reached["value"]),
        })

    planned = f[f["seg"].notna()] if len(f) else f
    pm = _sum_metrics(planned)
    un = f[f["seg"].isna()] if len(f) else f
    um = _sum_metrics(un)
    un_rows = []
    if len(un):
        g = un.groupby(["platform", "campaign_l"], as_index=False)[METRICS].sum()
        for rec in g.sort_values("spend", ascending=False).to_dict(orient="records"):
            keys = [(rec["platform"], rec["campaign_l"], a) for a in w.adsets_of.get((rec["platform"], rec["campaign_l"]), []) if assign.get((rec["platform"], rec["campaign_l"], a)) is None]
            e0 = w.ent_by_key.get(keys[0]) if keys else None
            mr = combine(w.units_for(keys, p0, p1), None)
            un_rows.append({"platform": rec["platform"], "campaign": w.camp_name.get((rec["platform"], rec["campaign_l"]), rec["campaign_l"]), "funnel_stage": (e0 or {}).get("funnel_stage") or "",
                            "audience_type": (e0 or {}).get("audience_type") or "", "spend": rec["spend"], "impressions": rec["impressions"], "clicks": rec["clicks"], "conversions": rec["conversions"],
                            "reached": _measured(mr, "ad sets")})
    un_entities = len(set(zip(un["platform"], un["campaign_l"], un["adset_l"]))) if len(un) else 0

    stage_avails = [s["available"] for s in stages if s["available"] is not None]
    t_avail = max(stage_avails) if stage_avails else None
    known = [s for s in stages if s["reached"]["value"] is not None]
    seg_rows_known = [r for r in out_segments if r["reached"]["value"] is not None]
    if len(out_segments) == 1:
        t_reach = dict(out_segments[0]["reached"])
    elif not known:
        t_reach = {"value": None, "basis": "estimated", "low": None, "high": None, "note": "No reach is reported for the planned delivery." if out_segments else "No audience plan yet."}
    else:
        low = max(r["reached"]["value"] for r in seg_rows_known)
        high = sum((r["reached"]["high"] if r["reached"]["high"] is not None else r["impressions"]) for r in out_segments)
        if t_avail:
            high = min(high, t_avail)
        high = max(high, low)
        t_reach = {"value": low, "basis": "estimated", "low": low, "high": high,
                   "note": "People move down the funnel, so stages share people. The value is the largest segment; the ceiling is the sum of all segments."}
    top = stages[0]
    return {
        "period": {"from": _iso(p0), "to": _iso(p1)},
        "total": {"available": t_avail, "reached": t_reach, "fill": safe_div(t_reach["value"], t_avail), "spend": pm["spend"], "impressions": pm["impressions"], "clicks": pm["clicks"], "conversions": pm["conversions"]},
        "top_of_funnel": {"reach": top["reached"], "impressions": top["impressions"], "frequency": safe_div(top["impressions"], top["reached"]["value"]), "available": top["available"], "fill": top["fill"],
                          "spend": top["spend"], "cost_per_1000_reached": (safe_div(top["spend"], top["reached"]["value"]) or 0) * 1000.0 if top["reached"]["value"] else None},
        "stages": stages, "segments": out_segments,
        "unplanned": {"spend": um["spend"], "impressions": um["impressions"], "entities": un_entities, "clicks": um["clicks"], "conversions": um["conversions"], "rows": un_rows[:60]},
        "all_delivery": totals,
    }


def _ga4_for(w, mine, p0, p1):
    """GA4 sessions tied to the campaigns of a slice of delivery. A campaign that is only partly in the slice gives its
    share by link clicks (then the figure is an estimate)."""
    none = {"sessions": None, "engaged_sessions": None, "key_events": None, "coverage": None, "basis": "observed"}
    g4 = w.ga4
    if not len(g4) or not len(mine):
        return none
    g = g4[(g4["d"] >= p0) & (g4["d"] <= p1)]
    if not len(g):
        return none
    gs = g.groupby(["platform", "campaign_l"], as_index=False)[["sessions", "engaged_sessions", "key_events"]].sum()
    allf = w.facts_in(p0, p1)
    key = "link_clicks" if float(allf["link_clicks"].sum()) > 0 else "clicks"
    camp_all = allf.groupby(["platform", "campaign_l"], as_index=False)[key].sum().rename(columns={key: "all_clicks"})
    camp_mine = mine.groupby(["platform", "campaign_l"], as_index=False)[key].sum().rename(columns={key: "my_clicks"})
    j = camp_mine.merge(camp_all, on=["platform", "campaign_l"], how="left").merge(gs, on=["platform", "campaign_l"], how="left")
    j["share"] = [safe_div(a, b) if b else 0.0 for a, b in zip(j["my_clicks"], j["all_clicks"])]
    j["share"] = j["share"].fillna(0.0).clip(0, 1)
    has = j["sessions"].notna()
    if not has.any():
        return none
    jj = j[has]
    partial = bool(((jj["share"] > 0) & (jj["share"] < 0.999)).any())
    tot_clicks = float(j["my_clicks"].sum())
    return {"sessions": float((jj["sessions"] * jj["share"]).sum()), "engaged_sessions": float((jj["engaged_sessions"] * jj["share"]).sum()), "key_events": float((jj["key_events"] * jj["share"]).sum()),
            "coverage": safe_div(float(jj["my_clicks"].sum()), tot_clicks), "basis": "estimated" if partial else "observed"}


def _week_ends(p0, p1):
    """Sundays inside [p0, p1], plus p1 itself."""
    out = []
    d = p0 + (6 - datetime.date.fromordinal(p0).weekday())
    while d < p1:
        out.append(d)
        d += 7
    out.append(p1)
    return out


def _curves(w, segments, assign, t0, t1):
    """Weekly cumulative reach from t0, per segment and per stage, with the pace towards 50% and 80% fill."""
    ends = _week_ends(t0, t1)
    if len(ends) > 110:
        ends = ends[-110:]
    by_seg, pace_by = {}, {}
    for s in segments:
        sid = s["id"]
        keys = [k for k, v in assign.items() if v == sid]
        avail = float(s["available_size"]) if s.get("available_size") is not None else None
        pts = []
        for e in ends:
            m = combine(w.units_for(keys, t0, e), avail)
            pts.append(m)
        if not any(p["value"] is not None for p in pts):
            by_seg[sid] = {"basis": "estimated", "method": "", "points": []}
            pace_by[sid] = None
            continue
        vals = [p["value"] for p in pts]
        all_exact = all(p["kind"] in ("exact", "no_delivery") for p in pts)
        method = "Each point is the platform's own cumulative reach."
        if not all_exact:
            last = pts[-1]
            if last["kind"] == "exact":
                sums = [(p["high"] if p["high"] is not None else 0.0) for p in pts]
                model = _pool_curve(sums, last["value"])
                vals = [max(p["low"] or 0.0, min(mv, p["high"] if p["high"] is not None else mv)) if p["kind"] != "exact" else p["value"] for p, mv in zip(pts, model)]
                method = "Weekly reach de-duplicated with a single-pool overlap model fitted to the period's reported reach."
            else:
                method = "Each point is the floor: the largest reach reported for any sub-period so far. The band runs up to the sum of sub-periods."
        # a cumulative count never falls
        run = 0.0
        clean = []
        for v in vals:
            run = max(run, v or 0.0)
            clean.append(run)
        by_seg[sid] = {"basis": "observed" if all_exact else "estimated", "method": method,
                       "points": [{"date": _iso(e), "value": c, "low": p["low"], "high": p["high"], "fill": safe_div(c, avail)} for e, c, p in zip(ends, clean, pts)]}
        weekly = clean[:-1] if len(ends) > 1 and (ends[-1] - ends[-2]) < 7 and len(clean) > 2 else clean
        last_date = ends[len(weekly) - 1]
        pc = pace(weekly, avail, last_date) if avail else None
        if pc is not None:
            d_all, i_all = [], []
            for k in keys:
                d, i = w.adset_imps.get(k, (None, None))
                if d is not None:
                    d_all.append(d)
                    i_all.append(i)
            recent = sum(float(i[(d > t1 - 14) & (d <= t1)].sum()) for d, i in zip(d_all, i_all))
            pc["delivering"] = recent > 0
            if not pc["delivering"]:
                for t in pc["targets"]:
                    if t["status"] == "on_pace":
                        t.update(status="will_not", date=None, weeks=None)
        pace_by[sid] = pc
    by_stage = {}
    for st in STAGES:
        ids = [s["id"] for s in segments if (norm_stage(s.get("funnel_stage")) or "awareness") == st and by_seg.get(s["id"], {}).get("points")]
        if not ids:
            continue
        pts = []
        for j, e in enumerate(ends):
            vs = [by_seg[i]["points"][j]["value"] for i in ids]
            hs = [by_seg[i]["points"][j]["high"] if by_seg[i]["points"][j]["high"] is not None else by_seg[i]["points"][j]["value"] for i in ids]
            pts.append({"date": _iso(e), "value": max(vs), "low": max(vs), "high": sum(hs)})
        by_stage[st] = {"basis": by_seg[ids[0]]["basis"] if len(ids) == 1 else "estimated", "points": pts,
                        "method": by_seg[ids[0]]["method"] if len(ids) == 1 else "The largest segment of the stage at each point; the band runs up to the sum of its segments."}
    return by_seg, by_stage, pace_by


def compute(inp):
    """{segments[], entities|entities_path, facts|facts_path, reach|reach_path, ga4|ga4_path,
        periods: {now:{from,to}, to_date?:{from,to}, before?:{from,to}}}
    → {now: FunnelFill + detail, to_date, before, curves, stage_curves, gaps[], reach_rows}"""
    segments = [dict(s) for s in (inp.get("segments") or [])]
    for i, s in enumerate(segments):
        s.setdefault("id", "seg%d" % i)
        s["id"] = str(s["id"])
        if s.get("available_size") is not None:
            try:
                s["available_size"] = float(s["available_size"])
                if not math.isfinite(s["available_size"]) or s["available_size"] <= 0:
                    s["available_size"] = None
            except (TypeError, ValueError):
                s["available_size"] = None
        if s.get("planned_reach") is not None:
            try:
                s["planned_reach"] = float(s["planned_reach"]) if float(s["planned_reach"]) > 0 else None
            except (TypeError, ValueError):
                s["planned_reach"] = None
    segments.sort(key=lambda s: (s.get("sort") or 0, str(s.get("name") or "")))
    w = _World(inp)
    assign = match_entities(segments, w.entities)
    periods = inp.get("periods") or {}
    now = periods.get("now")
    if not now:
        raise ValueError("periods.now is required")
    p0, p1 = _ord(now["from"]), _ord(now["to"])
    out = {"now": _fill_period(w, segments, assign, p0, p1, detail=True), "to_date": None, "before": None, "reach_rows": w.reach_rows}
    td = periods.get("to_date")
    if td:
        out["to_date"] = _fill_period(w, segments, assign, _ord(td["from"]), _ord(td["to"]))
    bf = periods.get("before")
    if bf:
        out["before"] = _fill_period(w, segments, assign, _ord(bf["from"]), _ord(bf["to"]))
    c0, c1 = (_ord(td["from"]), _ord(td["to"])) if td else (p0, p1)
    if inp.get("curves", True) and segments:
        by_seg, by_stage, pace_by = _curves(w, segments, assign, c0, c1)
    else:
        by_seg, by_stage, pace_by = {}, {}, {}
    out["curves"], out["stage_curves"], out["pace"] = by_seg, by_stage, pace_by
    out["curve_period"] = {"from": _iso(c0), "to": _iso(c1)}

    gaps = []
    n = out["now"]
    est = [s for s in n["segments"] if s["reached"]["basis"] == "estimated" and s["reached"]["value"] is not None]
    none = [s for s in n["segments"] if s["reached"]["value"] is None and s["impressions"] > 0]
    no_size = [s for s in n["segments"] if s["available"]["value"] is None]
    idle = [s for s in n["segments"] if s["impressions"] <= 0]
    if est:
        gaps.append("Reach of %d segment%s is an estimate with a range: no single de-duplicated figure covers these dates or these campaigns together. Pull exact reach for the dates to narrow it." % (len(est), "" if len(est) == 1 else "s"))
    if none:
        gaps.append("The platform reports no reach for %s, so the fill cannot be measured there." % _names(none))
    if no_size:
        gaps.append("No available audience size has been entered for %s, so the fill is not computed. Add the platform's audience estimate in the plan." % _names(no_size))
    if idle:
        gaps.append("No delivery matched %s in this period. Check the matching rules or the dates." % _names(idle))
    if any(s["available_overlap"] for s in n["stages"]):
        gaps.append("Some stages hold several segments on one platform. They may share people, so the stage uses the largest segment as its available audience.")
    if n["unplanned"]["spend"] > 0:
        gaps.append("Some delivery matches no planned segment. It is listed under unplanned delivery and is left out of the fill.")
    miss = [s for s in n["stages"] if s["segments"] and s["ga4_coverage"] is not None and s["ga4_coverage"] < 0.95]
    if miss:
        gaps.append("Analytics could not be tied to every campaign in %s, so site sessions there undercount." % ", ".join(STAGE_LABEL[s["stage"]].lower() for s in miss))
    out["gaps"] = gaps
    log("funnel fill: %d segment(s), %d delivering entities, %d reach rows; %d estimated, %d with no available size" % (len(segments), len(w.adset_imps), w.reach_rows, len(est), len(no_size)))
    return out


def _names(rows):
    names = ["“%s”" % r["name"] for r in rows[:3]]
    more = len(rows) - len(names)
    return ", ".join(names) + (" and %d more" % more if more > 0 else "")


# ───────────── media-plan import ─────────────
_PLATFORMS = [
    ("meta", r"meta|facebook|instagram|\bfb\b|\big\b"),
    ("google_ads", r"google|youtube|\byt\b|search|pmax|performance max|display|demand gen|gdn|dv360"),
    ("linkedin", r"linkedin"), ("bing", r"bing|microsoft"), ("tiktok", r"tiktok"),
]
_COLS = {
    "name": ["name", "segment", "segmentname", "audiencesegment", "lineitem", "plannedsegment"],
    "stage": ["stage", "funnelstage", "funnel"],
    "platform": ["platform", "channel"],
    "available": ["availableaudience", "available", "audiencesize", "availablesize", "availableaudiencesize", "potentialreach", "universe", "tgsize", "estimatedaudiencesize", "audienceavailable", "totalaudience"],
    "planned_reach": ["plannedreach", "reach", "estreach", "estimatedreach", "targetreach", "reachgoal", "reachtarget"],
    "budget": ["budget", "plannedbudget", "spend", "cost", "plannedspend"],
    "audience": ["audience", "targetaudience"],
    "targeting": ["targeting"],
    "campaign": ["campaign", "campaignname"],
    "campaign_like": ["campaigncontains", "campaignlike", "campaignmatch"],
    "adset_like": ["adsetcontains", "adsetlike", "adgroupcontains"],
    "audience_like": ["audiencecontains", "audiencelike"],
    "audience_type": ["audiencetype"],
    "source": ["source", "sizesource", "audiencesource"],
    "notes": ["notes", "note", "rationale", "comments"],
    "est_impressions": ["estimpressions", "estimatedimpressions", "impressions"],
    "medium": ["medium", "mediumplacement", "placement"],
    "retargeting": ["retargeting", "isretargeting"],
}
_ALIAS = dict((a, k) for k, v in _COLS.items() for a in v)


def _hkey(h):
    return re.sub(r"[^a-z]", "", str(h or "").lower())


def parse_number(v):
    """'12,50,000', '1.2M', '5 lakh', '2.5 cr', '45k', '₹3,00,000' → float, or None."""
    if v is None or isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v) if math.isfinite(float(v)) else None
    t = re.sub(r"^(₹|rs\.?|inr)\s*", "", str(v).strip().lower().replace(",", "")).strip()
    m = re.match(r"^(-?\d+(?:\.\d+)?)\s*(k|m|mn|million|b|bn|billion|l|lac|lacs|lakh|lakhs|cr|crore|crores)?$", t)
    if not m:
        return None
    mult = {None: 1, "k": 1e3, "m": 1e6, "mn": 1e6, "million": 1e6, "b": 1e9, "bn": 1e9, "billion": 1e9, "l": 1e5, "lac": 1e5, "lacs": 1e5, "lakh": 1e5, "lakhs": 1e5, "cr": 1e7, "crore": 1e7, "crores": 1e7}[m.group(2)]
    return float(m.group(1)) * mult


def norm_platform(v):
    t = str(v or "").strip().lower()
    if not t or t in ("all", "any", "across platforms", "cross-platform", "-"):
        return ""
    for key, rx in _PLATFORMS:
        if re.search(rx, t):
            return key
    return ""


def _aud_type(text):
    t = str(text or "").lower()
    for key, rx in (("retargeting", r"retarget|remarket|\brtg\b|visitors|cart|engaged with"), ("lookalike", r"lookalike|look-alike|\blal\b|similar"),
                    ("keyword", r"keyword|search term|\bkw\b"), ("interest", r"interest|affinity|in-market|behaviou?r"), ("broad", r"broad|open targeting|advantage\+")):
        if re.search(rx, t):
            return key
    return ""


def _read_table(path, filename):
    """→ (sheet name, [rows as lists])."""
    low = (filename or path).lower()
    if low.endswith((".xlsx", ".xlsm")):
        import openpyxl
        wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
        best = None
        for ws in wb.worksheets:
            rows = [list(r) for r in ws.iter_rows(min_row=1, max_row=5000, values_only=True)]
            score = _header_row(rows)[1] + (3 if ws.title.strip().lower() == "media plan" else 0)
            if best is None or score > best[0]:
                best = (score, ws.title, rows)
        return (best[1], best[2]) if best else ("", [])
    import csv
    import io
    with open(path, "rb") as fh:
        raw = fh.read()
    text = None
    for enc in ("utf-8-sig", "utf-16", "latin-1"):
        try:
            text = raw.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    try:
        dialect = csv.Sniffer().sniff(text[:4000], delimiters=",;\t|")
    except Exception:
        dialect = csv.excel
    return ("", [list(r) for r in csv.reader(io.StringIO(text), dialect)])


def _header_row(rows):
    """→ (index of the header row, how many known columns it has)."""
    best = (-1, 0)
    for i, r in enumerate(rows[:20]):
        n = len(set(_ALIAS[_hkey(c)] for c in r if _hkey(c) in _ALIAS))
        if n > best[1]:
            best = (i, n)
    return best


def parse_plan(inp):
    """{path, filename?} → {segments[], warnings[], source: 'media_plan_export' | 'table', sheet, rows}

    Accepts a table with the columns name, stage, platform, available audience, planned reach, budget (any order, extra
    columns ignored; optional: campaign contains, ad set contains, audience contains, audience type, source, notes), and
    the media-plan workbook the Performance Campaign Manager exports (sheet "Media plan")."""
    path = inp.get("path")
    if not path:
        raise ValueError("path is required")
    filename = inp.get("filename") or path.split("/")[-1]
    sheet, rows = _read_table(path, filename)
    hi, known = _header_row(rows)
    if hi < 0 or known < 2:
        raise ValueError("No header row was found. The file needs columns such as name, stage, platform, available audience, planned reach, budget.")
    head = [_ALIAS.get(_hkey(c)) for c in rows[hi]]
    raw_head = [_hkey(c) for c in rows[hi]]
    pcm = "communicationnarrative" in raw_head or ("estimpressions" in raw_head and "funnelstage" in raw_head and "kpitarget" in raw_head)
    warnings, segs, seen = [], [], {}
    skipped = 0
    for r in rows[hi + 1:]:
        rec = {}
        for j, key in enumerate(head):
            if key and j < len(r) and r[j] not in (None, "") and key not in rec:
                rec[key] = r[j]
        if not rec:
            continue
        plat_text = str(rec.get("platform") or "")
        aud = str(rec.get("audience") or "").strip()
        name = str(rec.get("name") or "").strip()
        if str(name or plat_text).strip().lower() in ("total", "grand total", "totals"):
            continue
        stage = norm_stage(rec.get("stage"))
        platform = norm_platform(plat_text) or norm_platform(rec.get("medium"))
        if not name:
            bits = [plat_text.strip(), STAGE_LABEL.get(stage, ""), aud or str(rec.get("campaign") or "").strip()]
            name = " · ".join(b for b in bits if b)
        if not name:
            skipped += 1
            continue
        if not stage:
            stage = "retargeting" if str(rec.get("retargeting") or "").strip().lower() in ("yes", "true", "1", "y") else ""
        if not stage:
            warnings.append("“%s” has no recognisable funnel stage; it was set to awareness." % name[:60])
            stage = "awareness"
        if plat_text.strip() and not platform:
            warnings.append("“%s”: the platform “%s” is not one this app pulls; the segment is left across platforms." % (name[:60], plat_text.strip()[:30]))
        available = parse_number(rec.get("available"))
        planned = parse_number(rec.get("planned_reach"))
        budget = parse_number(rec.get("budget"))
        match = {}
        if platform:
            match["platforms"] = [platform]
        match["funnel_stages"] = [stage]
        at = str(rec.get("audience_type") or "").strip().lower() or _aud_type(" ".join([aud, str(rec.get("targeting") or ""), name]))
        if stage == "retargeting" and not at:
            at = "retargeting"
        if at == "retargeting":
            match.pop("funnel_stages", None)       # retargeting campaigns are often filed under conversion by their names
            match["audience_types"] = ["retargeting"]
        elif at:
            match["audience_types"] = [at]
        for key in ("campaign_like", "adset_like", "audience_like"):
            if rec.get(key):
                match[key] = [x.strip() for x in re.split(r"[;|]", str(rec[key])) if x.strip()]
        notes = [str(rec.get("notes") or "").strip()]
        if rec.get("targeting"):
            notes.append("Targeting: %s" % str(rec["targeting"]).strip())
        if aud and aud not in name:
            notes.append("Audience: %s" % aud)
        imps = parse_number(rec.get("est_impressions"))
        if imps:
            notes.append("The plan estimated %s impressions (impressions are not reach)." % format(int(round(imps)), ","))
        base = name[:120]
        seen[base] = seen.get(base, 0) + 1
        if seen[base] > 1:
            name = "%s (%d)" % (base, seen[base])
        segs.append({
            "name": name[:140], "funnel_stage": stage, "platform": platform,
            "available_size": available if available and available > 0 else None,
            "size_basis": "estimated" if available else "assumed",
            "size_source": (str(rec.get("source") or "").strip() or "Media plan: %s" % filename)[:200] if available else "",
            "planned_reach": planned if planned and planned > 0 else None,
            "planned_budget": budget if budget and budget > 0 else None,
            "match": match, "notes": " ".join(n for n in notes if n)[:600], "origin": "import",
        })
    if not segs:
        raise ValueError("The file has a header row but no plan rows under it.")
    missing = sum(1 for s in segs if s["available_size"] is None)
    if pcm:
        warnings.insert(0, "This is a media-plan export. It carries budgets and estimated impressions but no audience sizes: type the available audience of each segment from the platform's estimate.")
    elif missing:
        warnings.append("%d of %d rows have no available audience; their fill cannot be computed until it is entered." % (missing, len(segs)))
    if skipped:
        warnings.append("%d row(s) without a name, audience or platform were skipped." % skipped)
    warnings.append("Check the matching rules of each segment: by default a row claims the delivery of its platform and funnel stage.")
    log("media plan %s: %d segment(s) read%s" % (filename, len(segs), " (media-plan export)" if pcm else ""))
    return {"segments": segs[:200], "warnings": warnings[:20], "source": "media_plan_export" if pcm else "table", "sheet": sheet, "rows": len(segs)}


# ───────────── the demo brand's plan ─────────────
def demo_plan(_inp=None):
    """Nine planned segments for Voltra Motors. Sizes that have a designed pool in bmm.demoworld derive from it; the
    rest are fixed. One segment is nearly filled, one barely touched, one has no size yet, and the Google search
    segments overlap (flagged). The Kochi Reels campaign is deliberately not in the plan: it shows as unplanned."""
    from bmm import demoworld as W
    pool = lambda key: float(W.campaign(key)["reach"]["pool"])   # noqa: E731
    rtg = max(pool("bofu_rtg"), pool("display_rtg"))
    segs = [
        {"name": "Urban commuters 18–50, five cities", "funnel_stage": "awareness", "platform": "meta", "available_size": round(pool("tofu_video") * 1.25, -4), "size_basis": "observed",
         "size_source": "Meta Ads Manager audience estimate, at campaign set-up", "planned_reach": 3600000, "planned_budget": 750000,
         "match": {"platforms": ["meta"], "funnel_stages": ["awareness"]}, "notes": "S2 launch film, two flights."},
        {"name": "Auto and two-wheeler intenders on YouTube", "funnel_stage": "awareness", "platform": "google_ads", "available_size": round(pool("youtube") * 2.0, -4), "size_basis": "observed",
         "size_source": "Google Ads Reach Planner, five cities", "planned_reach": 2000000, "planned_budget": 350000,
         "match": {"platforms": ["google_ads"], "funnel_stages": ["awareness"]}, "notes": "In-stream, affinity and in-market audiences."},
        {"name": "EV-interest audience, Bengaluru and Chennai", "funnel_stage": "consideration", "platform": "meta", "available_size": 1450000, "size_basis": "observed",
         "size_source": "Meta Ads Manager audience estimate, at campaign set-up", "planned_reach": 1100000, "planned_budget": 450000,
         "match": {"platforms": ["meta"], "campaign_like": ["S2-Range"]}, "notes": "Range story for people already reading about electric vehicles."},
        {"name": "Site visitors, last 30 days", "funnel_stage": "retargeting", "platform": "", "available_size": round(rtg * 1.1, -3), "size_basis": "observed",
         "size_source": "GA4 audience size (30-day visitors)", "planned_reach": 45000, "planned_budget": 420000,
         "match": {"audience_types": ["retargeting"]}, "notes": "Meta and Google Display retargeting share one pool of visitors."},
        {"name": "Test-ride lookalikes 1%, Bengaluru", "funnel_stage": "conversion", "platform": "meta", "available_size": 1900000, "size_basis": "observed",
         "size_source": "Meta Ads Manager audience estimate, at campaign set-up", "planned_reach": 800000, "planned_budget": 700000,
         "match": {"platforms": ["meta"], "campaign_like": ["LAL-1pc"], "non_overlapping": True}, "notes": "Bengaluru only."},
        {"name": "Exchange prospects, Hyderabad and Pune", "funnel_stage": "conversion", "platform": "meta", "available_size": 7800000, "size_basis": "estimated",
         "size_source": "Media plan v3: adults 18–44 with a petrol two-wheeler, two cities", "planned_reach": 1500000, "planned_budget": 600000,
         "match": {"platforms": ["meta"], "campaign_like": ["Exchange-Offer"], "non_overlapping": True}, "notes": "Hyderabad and Pune only: no overlap with the Bengaluru lookalikes."},
        {"name": "People searching for Voltra", "funnel_stage": "conversion", "platform": "google_ads", "available_size": 310000, "size_basis": "estimated",
         "size_source": "Keyword Planner: people searching brand terms over six months", "planned_reach": None, "planned_budget": 320000,
         "match": {"platforms": ["google_ads"], "campaign_like": ["Search_Brand"]}, "notes": ""},
        {"name": "Category and competitor searchers", "funnel_stage": "conversion", "platform": "google_ads", "available_size": 2600000, "size_basis": "estimated",
         "size_source": "Keyword Planner: electric-scooter and competitor searches over six months", "planned_reach": 600000, "planned_budget": 1200000,
         "match": {"platforms": ["google_ads"], "campaign_like": ["Search_NonBrand", "Search_Competitor"]}, "notes": "People who search the category also search the brand: this segment overlaps the one above."},
        {"name": "Performance Max automated audience", "funnel_stage": "conversion", "platform": "google_ads", "available_size": None, "size_basis": "assumed",
         "size_source": "", "planned_reach": 1200000, "planned_budget": 800000,
         "match": {"platforms": ["google_ads"], "campaign_like": ["PMax"]}, "notes": "Google gives no audience size for Performance Max, so no fill can be computed until one is agreed."},
    ]
    for i, s in enumerate(segs):
        s["sort"] = i
        s["origin"] = "demo"
        s["available_size"] = float(s["available_size"]) if s["available_size"] is not None else None
    return {"segments": segs}


COMMANDS = {"funnelfill_compute": compute, "funnelfill_parse_plan": parse_plan, "funnelfill_demo_plan": demo_plan}
