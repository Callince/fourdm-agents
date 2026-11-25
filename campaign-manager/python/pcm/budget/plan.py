"""Deterministic budget allocator. No randomness, no model: the same brief always yields the same split.

Input {currency, total, monthly[{month, amount}], user_split: bool, start_date, end_date, mediums[{platform, sub}],
       objective_text, objective (objective-agent output, optional), category, geography,
       past (past-agent output, optional), competitors (competitor-agent output, optional)}

Method (each step is reported in `method` and reflected in every `why`):
  1. objective type  → affinity score per medium archetype (house prior, basis "assumed")
  2. × own efficiency: (account cost per outcome / medium cost per outcome)^0.5, clamped 0.6–1.6 and shrunk towards 1
     when the medium has few measured outcomes (basis "observed")
  3. × competitor presence on the medium, clamped 0.9–1.15 (basis "estimated")
  4. normalise, cap any single medium at 45% (when 3+ mediums), round to whole currency units that sum EXACTLY to the total
  5. months: the split the user typed is kept as typed; otherwise active days × seasonal demand index × a first-month
     learning ramp
  6. platform × month matrix by iterative proportional fitting (upper funnel front-loaded, lower funnel back-loaded),
     rounded so that every row and column still adds up exactly.
"""
import datetime
import math

from pcm.util import log, safe_div
from pcm.budget import calendar as cal
from pcm.budget import mediums as M

CAP_SHARE = 0.45
RESERVE = {"with_history": 0.10, "no_history": 0.15}


def largest_remainder(values, total, unit=1):
    """Round non-negative floats to multiples of `unit` so they sum exactly to `total` (largest remainders get the leftover)."""
    total_u = int(round(total / unit))
    s = sum(values)
    if s <= 0 or not values:
        out = [0] * len(values)
        if values:
            out[0] = total_u
        return [v * unit for v in out]
    raw = [v / s * total_u for v in values]
    base = [int(math.floor(r)) for r in raw]
    left = total_u - sum(base)
    order = sorted(range(len(values)), key=lambda i: (-(raw[i] - base[i]), i))
    for i in order[:left]:
        base[i] += 1
    return [b * unit for b in base]


def controlled_round(matrix, row_totals, col_totals):
    """Integer matrix with the given integer row and column totals, as close as possible to the float matrix."""
    n, m = len(matrix), (len(matrix[0]) if matrix else 0)
    out = [[int(math.floor(max(0.0, v))) for v in row] for row in matrix]
    r = [int(row_totals[i]) - sum(out[i]) for i in range(n)]
    c = [int(col_totals[j]) - sum(out[i][j] for i in range(n)) for j in range(m)]
    frac = sorted(((matrix[i][j] - math.floor(matrix[i][j]), i, j) for i in range(n) for j in range(m)), reverse=True)
    guard = 0
    while any(x > 0 for x in r) and any(x > 0 for x in c) and guard < 10:
        guard += 1
        for _, i, j in frac:
            if r[i] > 0 and c[j] > 0:
                add = 1 if guard == 1 else min(r[i], c[j])
                out[i][j] += add
                r[i] -= add
                c[j] -= add
    return out


def ipf(seed, row_totals, col_totals, iters=60):
    n, m = len(seed), (len(seed[0]) if seed else 0)
    x = [[max(1e-12, float(v)) for v in row] for row in seed]
    for _ in range(iters):
        for i in range(n):
            s = sum(x[i])
            f = row_totals[i] / s if s > 0 else 0.0
            x[i] = [v * f for v in x[i]]
        for j in range(m):
            s = sum(x[i][j] for i in range(n))
            f = col_totals[j] / s if s > 0 else 0.0
            for i in range(n):
                x[i][j] *= f
    return x


def _past_index(past):
    """Own measured efficiency by (family, archetype) and by family, from the past agent's by_medium / by_platform."""
    by_arch, by_fam = {}, {}
    if not (isinstance(past, dict) and past.get("has_data")):
        return by_arch, by_fam, None

    def add(store, key, r):
        a = store.setdefault(key, {"spend": 0.0, "impressions": 0.0, "clicks": 0.0, "leads": 0.0, "conversions": 0.0, "sources": []})
        for k in ("spend", "impressions", "clicks", "leads", "conversions"):
            a[k] += M.num(r.get(k)) or 0.0
        a["sources"].append("%s · %s" % (r.get("platform", ""), r.get("medium", "")) if r.get("medium") else str(r.get("platform", "")))
    for r in past.get("by_medium") or []:
        if isinstance(r, dict):
            add(by_arch, (M.family(r.get("platform")), M.archetype(r.get("platform"), r.get("medium"))), r)
    for r in past.get("by_platform") or []:
        if isinstance(r, dict):
            add(by_fam, M.family(r.get("platform")), r)
    have = set(by_fam)
    for r in past.get("by_medium") or []:  # a family the platform table does not carry is rebuilt from its mediums
        if isinstance(r, dict) and M.family(r.get("platform")) not in have:
            add(by_fam, M.family(r.get("platform")), r)
    return by_arch, by_fam, past.get("totals") or {}


def measured(rec, outcome_key="leads"):
    if not rec:
        return None
    return {"spend": rec["spend"], "impressions": rec["impressions"], "clicks": rec["clicks"], "outcomes": rec[outcome_key],
            "cpm": safe_div(rec["spend"] * 1000.0, rec["impressions"]), "cpc": safe_div(rec["spend"], rec["clicks"]),
            "ctr": safe_div(rec["clicks"], rec["impressions"]), "cvr": safe_div(rec[outcome_key], rec["clicks"]),
            "cpl": safe_div(rec["spend"], rec[outcome_key]), "sources": sorted(set(rec["sources"]))[:6]}


def competitor_presence(competitors, medium_list):
    """Share of observed competitor activity per (family, archetype). Defensive: the competitor agent's shapes vary.
    Returns ({key: share}, n_competitors_seen, note)."""
    if not isinstance(competitors, dict):
        return {}, 0, "no competitor analysis available"
    weight = {}
    names = set()
    for r in competitors.get("by_medium") or []:
        if not isinstance(r, dict):
            continue
        plat = r.get("platform") or r.get("medium") or ""
        sub = r.get("medium") if r.get("platform") else (r.get("sub") or "")
        w = None
        for k in ("ads_observed", "ads", "active_ads", "count", "competitors", "share"):
            v = r.get(k)
            if isinstance(v, list):
                v = len(v)
            v = M.num(v)
            if v is not None and v > 0:
                w = v
                break
        if w is None:
            w = 1.0
        key = (M.family(plat), M.archetype(plat, sub or ""))
        weight[key] = weight.get(key, 0.0) + w
    for c in competitors.get("competitors") or []:
        if isinstance(c, dict):
            names.add(str(c.get("name", "")))
            if not competitors.get("by_medium"):
                for md in c.get("mediums") or []:
                    if isinstance(md, dict):
                        plat, sub = md.get("platform", ""), md.get("medium") or md.get("sub") or ""
                    else:  # "Meta · Facebook Feed"
                        parts = [x.strip() for x in str(md).split("·", 1)]
                        plat, sub = parts[0], (parts[1] if len(parts) > 1 else "")
                    key = (M.family(plat), M.archetype(plat, sub))
                    weight[key] = weight.get(key, 0.0) + 1.0
    tot = sum(weight.values())
    if tot <= 0:
        return {}, len(names), "the competitor analysis observed no advertising by medium"
    return {k: v / tot for k, v in weight.items()}, len(names), "share of observed competitor ads by medium (estimated — observation is partial)"


def plan(p):
    cur = p.get("currency") or "INR"
    months_in = [m for m in (p.get("monthly") or []) if isinstance(m, dict) and m.get("month")]
    total = M.num(p.get("total")) or 0.0
    start, end = p.get("start_date"), p.get("end_date")
    if not start or not end:
        if months_in:
            ms = sorted(m["month"] for m in months_in)
            start = start or ms[0] + "-01"
            end = end or cal.month_days(ms[-1])[1].isoformat()
        else:
            raise ValueError("The brief has no campaign period (start and end date) — the budget cannot be phased.")
    if datetime.date.fromisoformat(end) < datetime.date.fromisoformat(start):
        raise ValueError("The campaign end date is before its start date.")
    months = []
    d = datetime.date.fromisoformat(start).replace(day=1)
    while d <= datetime.date.fromisoformat(end) and len(months) < 60:
        months.append(d.strftime("%Y-%m"))
        d = (d.replace(day=28) + datetime.timedelta(days=4)).replace(day=1)
    typed = {m["month"]: M.num(m.get("amount")) or 0.0 for m in months_in}
    user_split = bool(p.get("user_split")) and sum(typed.get(m, 0.0) for m in months) > 0
    warnings, assumptions, risks = [], [], []
    total_stated = total
    if user_split:
        tsum = sum(typed.get(m, 0.0) for m in months)
        if total <= 0:
            total = tsum
        elif abs(tsum - total) > max(1.0, 0.001 * total):
            warnings.append("The monthly figures typed in the brief add up to %s but the total says %s. The plan follows the monthly figures as typed (%s) — correct the brief if the total is right." % (
                _m(tsum, cur), _m(total, cur), _m(tsum, cur)))
            total = tsum
    if total <= 0:
        raise ValueError("The brief has no budget figure — add a total (or monthly amounts) to the brief.")
    total = float(int(round(total)))
    unit = 1000 if total >= 1000000 else (100 if total >= 100000 else 1)
    if int(total) % unit:
        unit = 1

    category, geography = p.get("category") or "", p.get("geography") or ""
    tags = cal.category_tags(category)
    otype, ohow = M.objective_type(p.get("objective_text"), p.get("objective"))
    log("objective type: %s (%s)" % (otype, ohow))
    cost_metric = M.COST_METRIC[otype]

    # ── mediums ──
    seen, meds = set(), []
    for m in p.get("mediums") or []:
        if not isinstance(m, dict) or not (m.get("platform") or "").strip():
            continue
        key = (m["platform"].strip(), (m.get("sub") or "").strip())
        if key in seen:
            continue
        seen.add(key)
        fam, arch = M.family(key[0]), M.archetype(key[0], key[1])
        meds.append({"platform": key[0], "medium": key[1] or key[0], "family": fam, "archetype": arch, "stage": M.STAGE.get(arch, "mid")})
    if not meds:
        raise ValueError("No platforms or mediums are selected in the brief — choose them before the budget can be split.")

    by_arch, by_fam, ptotals = _past_index(p.get("past"))
    has_history = ptotals is not None
    acct = None
    if has_history:
        acct = {"cpl": M.num(ptotals.get("cpl")), "cpc": M.num(ptotals.get("cpc")), "cpm": M.num(ptotals.get("cpm"))}
    presence, n_comp, comp_note = competitor_presence(p.get("competitors"), meds)
    mean_presence = (sum(presence.values()) / len(presence)) if presence else None

    days_total = (datetime.date.fromisoformat(end) - datetime.date.fromisoformat(start)).days + 1
    weeks = days_total / 7.0
    n_months = max(1.0, days_total / 30.4)

    # ── score each medium ──
    for m in meds:
        aff = M.AFFINITY[otype].get(m["archetype"], 2.0)
        own = measured(by_arch.get((m["family"], m["archetype"])))
        level = "medium"
        if own is None or not own["spend"]:
            own = measured(by_fam.get(m["family"]))
            level = "platform"
        eff, eff_note, basis = 1.0, None, "assumed"
        if own and own["spend"] and acct and acct.get(cost_metric) and own.get(cost_metric):
            raw = (acct[cost_metric] / own[cost_metric]) ** 0.5
            raw = min(1.6, max(0.6, raw))
            vol = own["outcomes"] if cost_metric == "cpl" else (own["clicks"] / 40.0 if cost_metric == "cpc" else own["impressions"] / 4000.0)
            w = vol / (vol + 30.0)
            if level == "platform":
                w *= 0.5
            eff = 1.0 + (raw - 1.0) * w
            basis = "observed"
            eff_note = "own %s %s vs account %s (%s level, %s outcomes measured) → x%.2f" % (
                cost_metric.upper(), _m(own[cost_metric], cur), _m(acct[cost_metric], cur), level, "{:,.0f}".format(own["outcomes"]), eff)
        comp = 1.0
        comp_note_m = None
        if presence:
            sh = presence.get((m["family"], m["archetype"]), 0.0)
            comp = min(1.15, max(0.9, 1.0 + 0.5 * (sh - mean_presence)))
            comp_note_m = "competitors put %.0f%% of observed ads here → x%.2f" % (sh * 100, comp)
        m.update({"affinity": aff, "efficiency": eff, "competitor": comp, "score": aff * eff * comp, "own": own if (own and own["spend"]) else None,
                  "own_level": level if (own and own["spend"]) else None, "basis": basis, "eff_note": eff_note, "comp_note": comp_note_m})

    # ── normalise with a cap ──
    cap = CAP_SHARE if len(meds) >= 3 else 1.0
    shares = [m["score"] for m in meds]
    s = sum(shares)
    shares = [x / s for x in shares]
    capped = set()
    for _ in range(len(meds)):
        over = [i for i, x in enumerate(shares) if x > cap + 1e-12 and i not in capped]
        if not over:
            break
        for i in over:
            capped.add(i)
        free = sum(shares[i] for i in range(len(meds)) if i not in capped)
        room = 1.0 - cap * len(capped)
        shares = [cap if i in capped else (shares[i] / free * room if free > 0 else 0.0) for i in range(len(meds))]
    amounts = largest_remainder(shares, total, unit)
    for m, a, i in zip(meds, amounts, range(len(meds))):
        m["amount"] = float(a)
        m["share"] = a / total
        m["capped"] = i in capped

    reserve_share = RESERVE["with_history" if has_history else "no_history"]

    # ── minimum-viable checks ──
    for m in meds:
        need, rule = None, None
        cpl_est = (m["own"] or {}).get("cpl") or M.prior_for(m["archetype"], m["family"], tags, geography, cur)["cpl"]
        cpl_basis = "own measured CPL" if (m["own"] or {}).get("cpl") else "assumed CPL (house prior)"
        if m["archetype"] in M.MIN_MONTHLY_INR:
            need = M.MIN_MONTHLY_INR[m["archetype"]] * M.FX_PER_INR.get(cur, 1.0) * M.market_index(geography)[0] * n_months
            rule = "%s is bought for reach: below about %s a month the frequency is too thin to register (%s)" % (M.ARCHETYPE_LABEL[m["archetype"]], _m(need / n_months, cur), M.MARKET_NOTE)
        elif otype in ("lead_gen", "sales") and cpl_est:
            mv = M.MIN_VIABLE.get(m["family"], M.MIN_VIABLE["default"])
            events = mv["events_per_week"] * weeks if "events_per_week" in mv else mv["events_per_month"] * n_months
            need = events * cpl_est
            rule = "%s — %.0f outcomes over the period at %s %s" % (mv["rule"], events, cpl_basis, _m(cpl_est, cur))
        m["min_viable"] = need
        if need and m["amount"] < need:
            m["warning"] = "Below the minimum viable budget: %s allocated vs about %s needed (%s). Consolidate it into fewer ad sets, extend its share, or drop it." % (_m(m["amount"], cur), _m(need, cur), rule)
            warnings.append("%s · %s — %s" % (m["platform"], m["medium"], m["warning"]))
        else:
            m["warning"] = None

    for m in meds:
        bits = ["%s for a %s objective: affinity %s/10 (%s)" % (M.ARCHETYPE_LABEL.get(m["archetype"], m["archetype"]), otype.replace("_", "-"), ("%g" % m["affinity"]), "assumed")]
        bits.append(m["eff_note"] if m["eff_note"] else "no own history on this medium — no efficiency adjustment")
        if m["comp_note"]:
            bits.append(m["comp_note"] + " (estimated)")
        if m["capped"]:
            bits.append("capped at %.0f%% so no single medium carries the plan" % (cap * 100))
        m["why"] = "; ".join(bits) + "."

    # ── platform roll-up ──
    plats = []
    for m in meds:
        pl = next((x for x in plats if x["platform"] == m["platform"]), None)
        if not pl:
            pl = {"platform": m["platform"], "family": m["family"], "amount": 0.0, "mediums": []}
            plats.append(pl)
        pl["amount"] += m["amount"]
        pl["mediums"].append(m)
    for pl in plats:
        pl["share"] = pl["amount"] / total
        pl["test_reserve"] = round(pl["amount"] * reserve_share)
        top = sorted(pl["mediums"], key=lambda x: -x["amount"])
        obs = [x for x in pl["mediums"] if x["basis"] == "observed"]
        why = "%d medium%s: %s." % (len(top), "" if len(top) == 1 else "s", ", ".join("%s %s" % (x["medium"], _m(x["amount"], cur)) for x in top))
        if obs:
            o = max(obs, key=lambda x: x["amount"])
            why += " Own history: %s." % o["eff_note"]
        else:
            why += " No own history on this platform — weighted on the objective fit alone (assumed)."
        cn = [x["comp_note"] for x in pl["mediums"] if x["comp_note"]]
        if cn:
            why += " Competitors: %s (estimated)." % cn[0]
        ws = [x for x in pl["mediums"] if x["warning"]]
        if ws:
            why += " %d medium%s below minimum viable budget." % (len(ws), "" if len(ws) == 1 else "s")
        pl["why"] = why
        pl["basis"] = "observed" if obs else "assumed"
    plats.sort(key=lambda x: -x["amount"])

    # ── months ──
    events = cal.events_between(start, end, category, geography)
    idx = [cal.month_index(m, events, start, end) for m in months]
    ramp = [0.85 if (i == 0 and len(months) >= 3) else 1.0 for i in range(len(months))]
    seasonal_raw = [ix["days"] * ix["demand"] * r for ix, r in zip(idx, ramp)]
    ssum = sum(seasonal_raw) or 1.0
    suggested = [x / ssum for x in seasonal_raw]
    if user_split:
        month_amounts = [float(int(round(typed.get(m, 0.0)))) for m in months]
        diff = int(total) - int(sum(month_amounts))
        if diff:  # rounding crumbs only (a real mismatch was resolved above) — goes to the largest month
            month_amounts[month_amounts.index(max(month_amounts))] += diff
        split_source = "typed in the brief — kept exactly as typed"
    else:
        month_amounts = [float(x) for x in largest_remainder(seasonal_raw, total, unit)]
        split_source = "computed: active days x seasonal demand index" + (" x 0.85 first-month learning ramp" if len(months) >= 3 else "")
    by_month = []
    for m, a, ix, sg in zip(months, month_amounts, idx, suggested):
        w = a / total
        comment = None
        if user_split:
            gap = w - sg
            if abs(gap) >= 0.05:
                comment = "You allocated %.0f%% to this month; days and season alone suggest about %.0f%% (%s). Kept as typed." % (
                    w * 100, sg * 100, ", ".join(e["name"] for e in ix["events"]) or "no major event")
            else:
                comment = "In line with the seasonal suggestion (%.0f%%)." % (sg * 100)
        by_month.append({"month": m, "amount": a, "weight": w, "days": ix["days"], "suggested_weight": sg, "demand_index": ix["demand"], "cpm_index": ix["cpm"],
                         "events": [e["name"] + ("" if e["confidence"] in ("fixed", "high") else " (%s)" % e["date_label"]) for e in ix["events"]],
                         "event_detail": ix["events"], "comment": comment, "source": "user" if user_split else "computed"})
        if a > 0 and ix["cpm"] >= 1.15:
            risks.append("%s carries %s of the budget into an auction running about %.0f%% dearer than a normal month (%s) — assumed uplift, check against your own history." % (
                m, _m(a, cur), (ix["cpm"] - 1) * 100, ", ".join(e["name"] for e in ix["events"])))

    # ── medium × month matrix (IPF) then roll up to platform × month ──
    nm = len(months)
    seed = []
    for m in meds:
        row = []
        for j in range(nm):
            pos = (j / float(nm - 1)) if nm > 1 else 0.5
            tilt = {"upper": 1.25 - 0.5 * pos, "mid": 1.0, "lower": 0.8 + 0.4 * pos}[m["stage"]]
            row.append(max(1e-9, m["amount"]) * max(1e-9, month_amounts[j]) * tilt)
        seed.append(row)
    fitted = ipf(seed, [m["amount"] for m in meds], month_amounts)
    mm = controlled_round(fitted, [m["amount"] for m in meds], month_amounts)
    by_medium_month, by_platform_month = [], []
    for i, m in enumerate(meds):
        for j, mo in enumerate(months):
            by_medium_month.append({"platform": m["platform"], "medium": m["medium"], "month": mo, "amount": float(mm[i][j])})
    for pl in plats:
        for j, mo in enumerate(months):
            by_platform_month.append({"platform": pl["platform"], "month": mo, "amount": float(sum(mm[i][j] for i, m in enumerate(meds) if m["platform"] == pl["platform"]))})

    # ── funnel split ──
    guide = M.STAGE_GUIDE[otype]
    funnel = []
    for st in ("upper", "mid", "lower"):
        amt = sum(m["amount"] for m in meds if m["stage"] == st)
        present = any(m["stage"] == st for m in meds)
        note = None
        if not present:
            note = "No %s-funnel medium is selected in the brief." % st
        elif abs(amt / total - guide[st]) >= 0.10:
            note = "%.0f%% vs a guideline of about %.0f%% for a %s objective (assumed guideline)." % (amt / total * 100, guide[st] * 100, otype.replace("_", "-"))
        funnel.append({"stage": st, "amount": amt, "share": amt / total, "guide_share": guide[st], "mediums": [m["medium"] for m in meds if m["stage"] == st], "note": note})

    seasonality = [{"date": e["date"], "date_label": e["date_label"], "name": e["name"], "confidence": e["confidence"], "region": e["region"],
                    "relevance": e["relevance"], "demand_uplift": e["demand"], "cpm_uplift": e["cpm"], "note": e["note"], "basis": "assumed",
                    "window_start": e["window_start"], "window_end": e["window_end"],
                    "effect": "%s demand up to +%.0f%%, auction prices up to +%.0f%% at peak%s%s" % (
                        "High relevance to the category:" if e["relevance"] >= 1 else "General retail effect only (relevance %.0f%%):" % (e["relevance"] * 100),
                        e["demand"] * e["relevance"] * 100, e["cpm"] * (0.5 + 0.5 * e["relevance"]) * 100,
                        " — DATE TO CONFIRM" if e["confidence"] == "to_confirm" else (" — indicative season, no single date" if e["confidence"] == "season" else ""), " (assumed uplift)")} for e in events]
    years = sorted(set(int(m[:4]) for m in months))
    missing_years = [y for y in years if y not in cal.COVERED_YEARS]
    if missing_years:
        warnings.append("The seasonality calendar ships with %s only — no events are applied for %s." % (" and ".join(str(y) for y in cal.COVERED_YEARS), ", ".join(str(y) for y in missing_years)))

    # ── assumptions & risks ──
    assumptions.append("Objective read as %s (%s)." % (otype.replace("_", "-"), ohow))
    assumptions.append("Affinity of each medium to the objective, the funnel guideline and the minimum-viable rules of thumb are %s." % M.MARKET_NOTE)
    if has_history:
        n_obs = sum(1 for m in meds if m["basis"] == "observed")
        assumptions.append("Own efficiency applied to %d of %d mediums from the brand's measured history (%s to %s); the adjustment is the square root of the cost ratio, clamped to 0.6–1.6 and shrunk when volume is thin." % (
            n_obs, len(meds), (p.get("past") or {}).get("window", {}).get("from"), (p.get("past") or {}).get("window", {}).get("to")))
    else:
        assumptions.append("No past campaign data is connected — the split rests on objective fit alone and the test-and-learn reserve is raised to %.0f%%." % (reserve_share * 100))
        risks.append("With no own history every platform share is an assumption; re-run this agent after two weeks of delivery.")
    assumptions.append(("Competitor signal: %s across %d competitor%s; it moves a medium by at most -10%% / +15%%." % (comp_note, n_comp, "" if n_comp == 1 else "s")) if presence else "Competitor signal not applied: %s." % comp_note)
    assumptions.append("Seasonal uplifts are assumed planning factors per event, scaled by relevance to the category (%s) and by the share of each month inside the event window." % (", ".join(tags) or "no category match — general retail relevance"))
    assumptions.append("Monthly split %s." % split_source)
    assumptions.append("%.0f%% of every platform's budget is held as a test-and-learn reserve (new audiences, creative and placements), released to the winners after the first three weeks." % (reserve_share * 100))
    tc = [e for e in events if e["confidence"] == "to_confirm"]
    if tc:
        risks.append("Dates to confirm before flighting: %s." % "; ".join("%s (%s)" % (e["name"], e["note"] or e["date_label"]) for e in tc))
    if any(m["capped"] for m in meds):
        risks.append("%s hit the %.0f%% cap — the model wanted more there; revisit once the other mediums have been proven or disproven." % (", ".join(m["medium"] for m in meds if m["capped"]), cap * 100))
    single = max(plats, key=lambda x: x["share"])
    if single["share"] >= 0.6 and len(plats) > 1:
        risks.append("%s carries %.0f%% of the budget — a policy, tracking or auction shock there hits the whole plan." % (single["platform"], single["share"] * 100))
    for f in funnel:
        if f["note"] and f["mediums"]:
            risks.append("Funnel balance — %s: %s" % (f["stage"], f["note"]))
    if user_split and any(b["comment"] and "Kept as typed" in b["comment"] for b in by_month):
        risks.append("The typed monthly split differs from the seasonal suggestion in at least one month (see the month comments) — kept as typed.")

    log("allocated %s across %d platforms / %d mediums over %d months · %d seasonal events · %d warnings" % (_m(total, cur), len(plats), len(meds), len(months), len(events), len(warnings)))

    def med_out(m):
        return {"platform": m["platform"], "medium": m["medium"], "family": m["family"], "archetype": m["archetype"], "stage": m["stage"], "amount": m["amount"], "share": m["share"],
                "affinity": m["affinity"], "efficiency": m["efficiency"], "competitor": m["competitor"], "basis": m["basis"], "own_level": m["own_level"],
                "own": ({k: m["own"][k] for k in ("spend", "outcomes", "cpm", "cpc", "ctr", "cvr", "cpl")} if m["own"] else None),
                "min_viable": m["min_viable"], "warning": m["warning"], "capped": m["capped"], "why": m["why"]}
    return {
        "currency": cur, "total": total, "total_stated": total_stated, "objective_type": otype, "objective_source": ohow,
        "period": {"start": start, "end": end, "days": days_total, "months": months},
        "by_platform": [{"platform": x["platform"], "family": x["family"], "amount": x["amount"], "share": x["share"], "why": x["why"], "basis": x["basis"],
                         "test_reserve": float(x["test_reserve"]), "mediums": [m["medium"] for m in x["mediums"]]} for x in plats],
        "by_medium": [med_out(m) for m in sorted(meds, key=lambda x: -x["amount"])],
        "by_month": by_month,
        "by_platform_month": by_platform_month,
        "by_medium_month": by_medium_month,
        "funnel": funnel,
        "reserve": {"share": reserve_share, "amount": float(round(total * reserve_share)), "rule": "10% with own history, 15% without (assumed)", "has_history": has_history},
        "seasonality": seasonality,
        "user_split": user_split, "split_source": split_source,
        "warnings": warnings, "assumptions": assumptions, "risks": risks,
        "method": [
            "score = objective affinity (assumed) x own efficiency (observed, where measured) x competitor presence (estimated)",
            "own efficiency = sqrt(account cost per outcome / medium cost per outcome), clamped 0.6–1.6, shrunk by outcomes/(outcomes+30); halved when only platform-level history matches",
            "shares normalised, single-medium cap %.0f%% when 3+ mediums, rounded by largest remainder to sum exactly to the total" % (CAP_SHARE * 100),
            "platform x month by iterative proportional fitting: upper funnel front-loaded, lower funnel back-loaded, every row and column sums exactly",
        ],
    }


def _m(v, cur):
    if v is None:
        return "n/a"
    sym = {"INR": "₹", "USD": "$", "EUR": "€", "GBP": "£"}.get(cur, cur + " ")
    if cur == "INR" and abs(v) >= 1e5:
        return "%s%.2f lakh" % (sym, v / 1e5) if abs(v) < 1e7 else "%s%.2f crore" % (sym, v / 1e7)
    return "%s%s" % (sym, "{:,.0f}".format(v) if abs(v) >= 100 else "{:,.2f}".format(v))
