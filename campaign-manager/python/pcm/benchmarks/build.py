"""Cost benchmarks per selected medium, the least-cost path and the forecast against the stated target.

Blend (log space, per metric):   benchmark = own^w x prior^(1-w)
    w grows with the brand's own measured volume on that medium:  w = n / (n + k)
        CPM: n = impressions, k = 200,000 · CTR: n = clicks, k = 300 · click→outcome rate: n = outcomes, k = 50
    w is halved when only platform-level history matches (the medium itself was never run).
    prior = house planning assumption for the medium archetype x category x market  (basis.market = "assumed")
then  CPM x competitor auction pressure (estimated, ≤ +12%) x seasonal CPM index for the campaign months (assumed),
      click→outcome rate x (1 + 0.25 x (seasonal demand index - 1)),
      CPC = CPM / (1000 x CTR),  CPL = CPC / rate.           A metric with no click path stays None.
Range: ± a spread that narrows as own evidence grows (15% … 60%), widened by the account's week-to-week volatility.

Response curve (assumed elasticity B = 0.8): average cost per outcome moves with (spend / reference spend)^(1-B),
clamped to 0.85x … 1.6x. The reference spend is the brand's own historical run-rate on the medium when measured,
otherwise the planned amount (no scale penalty can be inferred without history).
"""
import math

from pcm.util import log, safe_div
from pcm.budget import calendar as cal
from pcm.budget import mediums as M
from pcm.budget.plan import _past_index, measured, plan as budget_plan, _m, CAP_SHARE

B = 0.8
K = {"cpm": 200000.0, "ctr": 300.0, "cvr": 50.0}


def blend(own, prior, w):
    if own is None or own <= 0:
        return prior
    if prior is None or prior <= 0:
        return own if w >= 0.5 else None
    return math.exp(w * math.log(own) + (1.0 - w) * math.log(prior))


def competitor_counts(competitors):
    """{(family, archetype): number of competitors observed there}, total competitors, usable?"""
    counts, n = {}, 0
    if not isinstance(competitors, dict):
        return counts, 0
    for c in competitors.get("competitors") or []:
        if not isinstance(c, dict):
            continue
        n += 1
        keys = set()
        for md in c.get("mediums") or []:
            if isinstance(md, dict):
                plat, sub = md.get("platform") or md.get("medium") or "", (md.get("medium") if md.get("platform") else md.get("sub")) or ""
            else:  # "Meta · Facebook Feed" — the competitor agent's display string
                parts = [x.strip() for x in str(md).replace(" - ", " · ").split("·", 1)]
                plat, sub = parts[0], (parts[1] if len(parts) > 1 else "")
            keys.add((M.family(plat), M.archetype(plat, sub)))
            keys.add((M.family(plat), None))
        for k in keys:
            counts[k] = counts.get(k, 0) + 1
    return counts, n


def eff_cost(base, spend, ref):
    """Average cost per outcome at `spend`, given the benchmark `base` holds at `ref` spend."""
    if base is None or spend <= 0:
        return base
    if not ref or ref <= 0:
        return base
    return base * min(1.6, max(0.85, (spend / ref) ** (1.0 - B)))


def outcomes(metric, cost, spend):
    if cost is None or cost <= 0 or spend <= 0:
        return 0.0
    return spend / cost * (1000.0 if metric == "cpm" else 1.0)


def feasibility(target, fc, total, cur, word, qualified=False):
    """Plain-language verdict on the stated target vs the forecast range. All numbers computed here."""
    out = {"target_leads": target.get("leads"), "target_cpl": target.get("cpl"), "found": target.get("found") or [], "checks": [], "status": "no_target",
           "statement": "The objective text states no numeric %s or cost target, so there is nothing to test the forecast against." % word}
    if not fc.get("leads"):
        if target.get("leads") or target.get("cpl"):
            out.update({"status": "unknown", "statement": "A target is stated but no %s forecast could be computed for the selected mediums." % word})
        return out
    order = {"achievable": 0, "tight": 1, "stretch": 2, "not_achievable": 3}
    worst, lines = None, []
    T, C = target.get("leads"), target.get("cpl")
    if T:
        if fc["low"] >= T:
            st = "achievable"
        elif fc["leads"] >= T:
            st = "tight"
        elif fc["high"] >= T:
            st = "stretch"
        else:
            st = "not_achievable"
        need_cpl = total / T
        gap = fc["leads"] / T - 1.0
        need_budget = T * fc["cpl"]
        out["checks"].append({"metric": "volume", "target": T, "forecast": fc["leads"], "low": fc["low"], "high": fc["high"], "gap": gap, "status": st,
                              "required_blended_cost": need_cpl, "budget_needed_at_forecast_cost": need_budget})
        lines.append("Volume: the target is %s %ss; the forecast is %s (range %s–%s), %s the target by %.0f%%. Hitting it inside this budget needs a blended cost of %s per %s; the forecast blended cost is %s. At the forecast cost the target would need at least %s." % (
            "{:,.0f}".format(T), word, "{:,.0f}".format(fc["leads"]), "{:,.0f}".format(fc["low"]), "{:,.0f}".format(fc["high"]), "above" if gap >= 0 else "below", abs(gap) * 100,
            _m(need_cpl, cur), word, _m(fc["cpl"], cur), _m(need_budget, cur)))
        worst = st
    if C:
        if fc["cpl_high"] <= C:
            st = "achievable"
        elif fc["cpl"] <= C:
            st = "tight"
        elif fc["cpl_low"] <= C:
            st = "stretch"
        else:
            st = "not_achievable"
        out["checks"].append({"metric": "cost", "target": C, "forecast": fc["cpl"], "low": fc["cpl_low"], "high": fc["cpl_high"], "gap": fc["cpl"] / C - 1.0, "status": st})
        lines.append("Cost: the target is %s per %s; the forecast blended cost is %s (range %s–%s), %.0f%% %s the target." % (
            _m(C, cur), word, _m(fc["cpl"], cur), _m(fc["cpl_low"], cur), _m(fc["cpl_high"], cur), abs(fc["cpl"] / C - 1.0) * 100, "above" if fc["cpl"] > C else "below"))
        worst = st if worst is None or order[st] > order[worst] else worst
    if worst is None:
        return out
    head = {"achievable": "The stated target is achievable at this budget: even the cautious end of the forecast range clears it.",
            "tight": "The stated target is achievable but tight: the central forecast clears it, the cautious end of the range does not.",
            "stretch": "The stated target is a stretch: the central forecast misses it and only the favourable end of the range reaches it.",
            "not_achievable": "The stated target is NOT achievable at this budget on the current evidence: even the favourable end of the forecast range misses it."}[worst]
    if qualified and T and fc["leads"]:
        q = T / fc["leads"]
        out["qualification"] = {"min_rate": q if q <= 1 else None, "note": "The target is for QUALIFIED %ss; the forecast counts platform-reported %ss, and the qualification rate is not measured here." % (word, word)}
        lines.append(out["qualification"]["note"] + (" The volume target still holds only if at least %.0f%% of platform %ss qualify." % (q * 100, word) if q <= 1 else " Even if every platform %s qualified the volume target would be missed." % word))
    out.update({"status": worst, "statement": head + " " + " ".join(lines)})
    return out


def build(p):
    cur = p.get("currency") or "INR"
    category, geography = p.get("category") or "", p.get("geography") or ""
    tags = cal.category_tags(category)
    past = p.get("past") if isinstance(p.get("past"), dict) else None
    budget = p.get("budget") if isinstance(p.get("budget"), dict) and (p.get("budget") or {}).get("by_medium") else None
    notes = []
    if budget is None:
        log("no budget-agent output — computing the allocation here with the same allocator")
        budget = budget_plan({k: p.get(k) for k in ("currency", "total", "monthly", "user_split", "start_date", "end_date", "mediums", "objective_text", "objective", "category", "geography", "past", "competitors")})
        notes.append("The budget agent's output was not available — the planned amounts were recomputed here with the same allocator.")
    total = float(budget["total"])
    otype = budget.get("objective_type") or M.objective_type(p.get("objective_text"), p.get("objective"))[0]
    metric = M.COST_METRIC[otype]
    word = M.OUTCOME_LABEL[otype] if otype != "awareness" else "impression"
    outcome_key = "leads"
    if past and past.get("outcome_metric") == "conversions":
        outcome_key = "conversions"
    by_arch, by_fam, _tot = _past_index(past)
    counts, n_comp = competitor_counts(p.get("competitors"))
    volatility = M.num(((past or {}).get("benchmarks") or {}).get("weekly_volatility"))
    hist_days = M.num(((past or {}).get("window") or {}).get("days")) or 0.0

    months = budget.get("by_month") or []
    wsum = sum(M.num(m.get("amount")) or 0.0 for m in months)
    seas_cpm = (sum((M.num(m.get("amount")) or 0.0) * (M.num(m.get("cpm_index")) or 1.0) for m in months) / wsum) if wsum > 0 else 1.0
    seas_dem = (sum((M.num(m.get("amount")) or 0.0) * (M.num(m.get("demand_index")) or 1.0) for m in months) / wsum) if wsum > 0 else 1.0
    period_days = M.num((budget.get("period") or {}).get("days")) or 30.0
    n_months = max(1.0, period_days / 30.4)
    log("seasonal index for the campaign months (budget-weighted): CPM x%.2f, demand x%.2f" % (seas_cpm, seas_dem))

    rows = []
    for bm in budget["by_medium"]:
        fam, arch = bm.get("family") or M.family(bm["platform"]), bm.get("archetype") or M.archetype(bm["platform"], bm["medium"])
        prior = M.prior_for(arch, fam, tags, geography, cur)
        rec, level = by_arch.get((fam, arch)), "medium"
        if not rec or not rec["spend"]:
            rec, level = by_fam.get(fam), "platform"
        own = measured(rec, outcome_key) if rec and rec["spend"] else None
        lv = 1.0 if level == "medium" else 0.5
        w = {"cpm": 0.0, "ctr": 0.0, "cvr": 0.0}
        if own:
            w["cpm"] = lv * own["impressions"] / (own["impressions"] + K["cpm"])
            w["ctr"] = lv * own["clicks"] / (own["clicks"] + K["ctr"])
            w["cvr"] = lv * own["outcomes"] / (own["outcomes"] + K["cvr"])
        cpm0 = blend(own and own["cpm"], prior["cpm"], w["cpm"])
        ctr = blend(own and own["ctr"], prior["ctr"], w["ctr"])
        cvr0 = blend(own and own["cvr"], prior["cvr"], w["cvr"])
        nc = counts.get((fam, arch), 0)
        comp_adj = 1.0 + min(0.12, 0.03 * nc) if n_comp else 1.0
        cpm = cpm0 * comp_adj * seas_cpm if cpm0 else None
        cvr = min(0.95, cvr0 * (1.0 + 0.25 * (seas_dem - 1.0))) if cvr0 else None
        cpc = safe_div(cpm, 1000.0 * ctr) if (cpm and ctr) else None
        cpl = safe_div(cpc, cvr) if (cpc and cvr) else None
        wbar = (w["cpm"] + w["ctr"] + w["cvr"]) / 3.0 if arch != "ctv" else w["cpm"]
        conf = min(0.95, 0.2 + 0.7 * wbar + (0.05 if nc else 0.0))
        spread = 0.15 + 0.45 * (1.0 - wbar) + min(0.2, 0.5 * volatility if volatility else 0.0)
        primary = "cpl" if cpl else ("cpc" if cpc else "cpm")
        val = {"cpl": cpl, "cpc": cpc, "cpm": cpm}[primary]
        planned = float(M.num(bm.get("amount")) or 0.0)
        # reference spend: own run-rate on this medium scaled to the campaign length (medium-level history only)
        ref, scale_note = planned, None
        if own and level == "medium" and hist_days >= 28 and own["spend"] > 0:
            ref = own["spend"] / hist_days * period_days
            ratio = planned / ref if ref > 0 else None
            if ratio and ratio > 1.15 and {"cpl": cpl, "cpc": cpc, "cpm": cpm}[metric]:
                scale_note = "Planned spend is %.1fx this medium's historical run-rate (%s vs %s over an equal period): expect cost per %s about %.0f%% above the benchmark at that scale (assumed elasticity)." % (
                    ratio, _m(planned, cur), _m(ref, cur), word, (min(1.6, ratio ** (1 - B)) - 1) * 100)
        basis_label = "measured" if wbar >= 0.7 else ("estimated" if wbar >= 0.2 else "assumed")
        rows.append({
            "platform": bm["platform"], "medium": bm["medium"], "family": fam, "archetype": arch, "stage": bm.get("stage") or M.STAGE.get(arch, "mid"),
            "cpm": cpm, "cpc": cpc, "ctr": ctr, "cvr": cvr, "cpl": cpl,
            "range": {"metric": primary, "low": (val / (1.0 + spread)) if val else None, "high": (val * (1.0 + spread)) if val else None, "spread": spread},
            "ranges": {k: ({"low": v / (1.0 + spread), "high": v * (1.0 + spread)} if v else None) for k, v in (("cpm", cpm), ("cpc", cpc), ("cpl", cpl))},
            "confidence": "high" if conf >= 0.7 else ("medium" if conf >= 0.4 else "low"), "confidence_score": conf,
            "basis": {"own": "measured" if own else "none", "own_level": level if own else None, "own_weight": wbar,
                      "own_detail": ({"spend": own["spend"], "impressions": own["impressions"], "clicks": own["clicks"], "outcomes": own["outcomes"], "cpm": own["cpm"], "cpc": own["cpc"],
                                      "ctr": own["ctr"], "cvr": own["cvr"], "cpl": own["cpl"], "sources": own["sources"]} if own else None),
                      "competitor": "estimated" if (n_comp and nc) else "none", "competitor_adj": comp_adj, "competitors_active": nc,
                      "seasonal_adj": seas_cpm, "seasonal_demand_adj": seas_dem,
                      "market": "assumed", "market_note": M.MARKET_NOTE, "market_prior": {k: prior[k] for k in ("cpm", "ctr", "cvr", "cpc", "cpl")}, "market_scope": prior["market"], "fx_note": prior["fx_note"],
                      "label": basis_label},
            "basis_label": basis_label,
            "planned_amount": planned, "reference_spend": ref, "scale_note": scale_note,
            "role": ("Reach medium with no click path worth planning on — judge it on CPM and reach, not on cost per %s." % word) if (arch == "ctv" or not cpl) and metric == "cpl"
            else ("Upper-funnel: creates demand the lower funnel converts; its own cost per %s understates its job." % word if (bm.get("stage") or M.STAGE.get(arch)) == "upper" and metric == "cpl" else None),
        })
    n_meas = sum(1 for r in rows if r["basis_label"] == "measured")
    n_est = sum(1 for r in rows if r["basis_label"] == "estimated")
    log("benchmarks for %d mediums: %d measured-led, %d estimated (blend), %d assumed (house prior)" % (len(rows), n_meas, n_est, len(rows) - n_meas - n_est))

    # ── forecast on the planned allocation ──
    def med_forecast(r, spend):
        c = eff_cost(r[metric], spend, r["reference_spend"])
        return c, outcomes(metric, c, spend)

    fmeds, L, sig, sigsq = [], 0.0, 0.0, 0.0
    for r in rows:
        c, o = med_forecast(r, r["planned_amount"])
        s = r["range"]["spread"]
        L += o
        sig += o * s
        sigsq += (o * s) ** 2
        r["expected_cost_at_plan"] = c
        r["expected_outcomes"] = o
        fmeds.append({"platform": r["platform"], "medium": r["medium"], "spend": r["planned_amount"], "cost": c, "outcomes": o,
                      "low": o / (1.0 + s) if o else 0.0, "high": o * (1.0 + s), "basis": r["basis_label"]})
    sd = math.sqrt(0.5 * sigsq + 0.5 * sig * sig)  # ranges combined assuming errors are half-correlated across mediums
    k = 1000.0 if metric == "cpm" else 1.0
    fc = {"spend": total, "metric": metric, "outcome": word, "leads": L or None, "cpl": (total / L * k) if L else None,
          "low": (L / (1.0 + sd / L)) if L else None, "high": (L + sd) if L else None, "basis": "estimated", "by_medium": fmeds,
          "method": "sum over mediums of planned spend / expected cost per %s at that scale; range combines each medium's spread assuming half-correlated errors; blended cost counts ALL spend, including reach mediums that produce no %ss" % (word, word)}
    fc["cpl_low"] = (total / fc["high"] * k) if L else None
    fc["cpl_high"] = (total / fc["low"] * k) if L else None

    # ── least-cost path: greedy marginal allocation over outcome-capable, non-upper mediums ──
    movable = [r for r in rows if r[metric] and not (metric == "cpl" and r["stage"] == "upper")]
    protected = [r for r in rows if r not in movable]
    pool = sum(r["planned_amount"] for r in movable)
    cap = (CAP_SHARE if len(rows) >= 3 else 1.0) * total
    FLOOR = 0.30  # every chosen medium keeps 30% of its planned amount as a live test cell
    alloc = {id(r): FLOOR * r["planned_amount"] for r in movable}
    if movable and pool > 0:
        step = pool / 400.0
        left = pool - sum(alloc.values())
        while left > 1e-6:
            st = min(step, left)
            best, gain = None, -1.0
            for r in movable:
                a = alloc[id(r)]
                if a + st > cap + 1e-6:
                    continue
                g = med_forecast(r, a + st)[1] - (med_forecast(r, a)[1] if a > 0 else 0.0)
                if g > gain:
                    best, gain = r, g
            if best is None:  # every medium capped — spread the remainder pro rata
                for r in movable:
                    alloc[id(r)] += left / len(movable)
                break
            alloc[id(best)] += st
            left -= st
    Lc = sum(med_forecast(r, alloc[id(r)])[1] for r in movable) + sum(r["expected_outcomes"] for r in protected)
    path = []
    for r in sorted(rows, key=lambda x: (x[metric] is None, x[metric] or 0.0)):
        lc = alloc.get(id(r), r["planned_amount"])
        c2, o2 = med_forecast(r, lc)
        prot = r in protected
        path.append({"rank": len(path) + 1, "platform": r["platform"], "medium": r["medium"], "stage": r["stage"], "metric": metric, "expected_cost": r[metric],
                     "range": r["ranges"].get(metric) if metric in r["ranges"] else None, "basis": r["basis_label"], "confidence": r["confidence"],
                     "planned_amount": r["planned_amount"], "least_cost_amount": round(lc), "shift": round(lc - r["planned_amount"]),
                     "expected_outcomes_planned": r["expected_outcomes"], "expected_outcomes_least_cost": o2, "protected": prot,
                     "note": (r["role"] or "Kept at its planned amount: least-cost maths on last-touch cost would zero it, and the lower funnel depends on the demand it creates.") if prot
                     else ("Cheapest expected cost per %s — scale first, up to the %.0f%% single-medium cap." % (word, CAP_SHARE * 100) if len(path) == 0
                           else ("Receives more under least-cost." if lc > r["planned_amount"] * 1.03 else ("Gives budget up under least-cost." if lc < r["planned_amount"] * 0.97 else "About right as planned.")))})
    fc["least_cost"] = {"leads": Lc or None, "cpl": (total / Lc * k) if Lc else None, "gain": (Lc / L - 1.0) if L else None,
                        "note": "Reallocating only the movable (non-reach) budget towards the cheapest marginal %s: every chosen medium keeps %.0f%% of its planned amount as a live test cell and no medium exceeds %.0f%% of the budget. Compare, don't copy — it ignores the test-and-learn reserve and the risk of concentrating." % (word, FLOOR * 100, CAP_SHARE * 100)}

    target = M.parse_targets(p.get("objective_text"))
    obj = p.get("objective") if isinstance(p.get("objective"), dict) else {}
    for k_out, keys in (("leads", ("target_leads", "leads_target", "lead_target")), ("cpl", ("target_cpl", "cpl_target", "max_cpl"))):
        if target.get(k_out) is None:
            for kk in keys:
                v = M.num(obj.get(kk))
                if v:
                    target[k_out] = v
                    target["found"].append("%s from the objective agent" % kk)
                    break
    feas = feasibility(target, fc, total, cur, word, "qualif" in (p.get("objective_text") or "").lower()) if metric == "cpl" else {
        "status": "no_target", "target_leads": None, "target_cpl": None, "checks": [], "found": target.get("found") or [],
        "statement": "The objective is %s — the forecast is in %ss; no lead target is tested." % (otype.replace("_", "-"), word)}
    log("forecast: %s %ss at %s blended (range %s–%s) · target check: %s" % (
        "{:,.0f}".format(L), word, _m(fc["cpl"], cur), "{:,.0f}".format(fc["low"] or 0), "{:,.0f}".format(fc["high"] or 0), feas["status"]))

    # ── optimisations (each traceable to a number or an upstream agent) ──
    det = []

    def add(action, source, platform=None, basis="estimated"):
        det.append({"action": action, "source": source, "platform": platform, "basis": basis})
    if fc["least_cost"]["gain"] is not None and fc["least_cost"]["gain"] >= 0.03:
        ups = [x for x in path if x["shift"] > 0 and not x["protected"]][:2]
        downs = sorted([x for x in path if x["shift"] < 0 and not x["protected"]], key=lambda x: x["shift"])[:2]
        if ups and downs:
            add("Shift budget from %s to %s: the least-cost split forecasts %s %ss vs %s as planned (+%.0f%%) at %s blended." % (
                ", ".join("%s (%s)" % (x["medium"], _m(x["shift"], cur)) for x in downs), ", ".join("%s (+%s)" % (x["medium"], _m(x["shift"], cur)) for x in ups),
                "{:,.0f}".format(Lc), word, "{:,.0f}".format(L), fc["least_cost"]["gain"] * 100, _m(fc["least_cost"]["cpl"], cur)), "least-cost path")
    for r in rows:
        if r["scale_note"]:
            add("%s · %s — %s Scale in steps of no more than 20%% a week so the delivery system does not re-enter learning." % (r["platform"], r["medium"], r["scale_note"]), "response curve", r["platform"])
    for r in rows:
        if r["basis_label"] == "assumed" and r[metric]:
            add("%s · %s has no own history: run it as a test with a cost guardrail at %s per %s (the top of its range) and review after %d %ss." % (
                r["platform"], r["medium"], _m(r["ranges"][metric]["high"], cur), word, 50 if metric == "cpl" else 1000, word), "benchmark confidence", r["platform"], "assumed")
    hot = [m for m in months if (M.num(m.get("cpm_index")) or 1.0) >= 1.12]
    for m in hot[:3]:
        add("%s: auctions run about %.0f%% dearer (%s). Hold cost caps at the benchmark range, front-load prospecting in the weeks before, and reserve the peak days for retargeting and high-intent search." % (
            m["month"], ((M.num(m.get("cpm_index")) or 1.0) - 1) * 100, ", ".join(m.get("events") or []) or "seasonal pressure"), "seasonality calendar", None, "assumed")
    if feas["status"] in ("stretch", "not_achievable"):
        vol = next((c for c in feas["checks"] if c["metric"] == "volume"), None)
        if vol:
            add("Close the target gap before launch: either lift the budget towards %s, lower the target to about %s %ss, or improve click-to-%s rate by %.0f%% (landing page, form length, lead-form vs site)." % (
                _m(vol["budget_needed_at_forecast_cost"], cur), "{:,.0f}".format(fc["leads"]), word, word, max(0.0, -vol["gap"]) / max(1e-9, 1 + vol["gap"]) * 100), "target feasibility")
    for o in ((past or {}).get("optimisations") or [])[:4]:
        if isinstance(o, str):
            add(o, "past campaign analysis", None, "observed")
    alg = p.get("algorithms") if isinstance(p.get("algorithms"), dict) else {}
    for pl in (alg.get("platforms") or [])[:12]:
        if isinstance(pl, dict):
            for d in (pl.get("directives") or [])[:2]:
                if isinstance(d, str) and d.strip():
                    add("%s%s: %s" % (pl.get("platform", ""), (" · " + pl["medium"]) if pl.get("medium") else "", d.strip()), "platform algorithm agent", pl.get("platform"), "estimated")
    if not alg.get("platforms"):
        notes.append("The platform-algorithm agent's directives were not available — none are included in the optimisation list.")
    if not past or not past.get("has_data"):
        notes.append("No past campaign data — every benchmark below rests on the house planning priors (assumed) and should be replaced after two weeks of delivery.")
    if not n_comp:
        notes.append("No competitor analysis was available — no auction-pressure adjustment was applied.")

    return {
        "currency": cur, "objective_type": otype, "cost_metric": metric, "outcome": word,
        "benchmarks": [{k: v for k, v in r.items() if k not in ("reference_spend",)} for r in rows],
        "least_cost_path": path,
        "optimisations": [d["action"] for d in det],
        "optimisation_detail": det,
        "forecast": fc,
        "feasibility": feas,
        "seasonal": {"cpm_index": seas_cpm, "demand_index": seas_dem, "months": [{"month": m.get("month"), "cpm_index": m.get("cpm_index"), "demand_index": m.get("demand_index"), "events": m.get("events")} for m in months], "basis": "assumed"},
        "coverage": {"measured": n_meas, "estimated": n_est, "assumed": len(rows) - n_meas - n_est, "competitors_seen": n_comp, "has_history": bool(past and past.get("has_data"))},
        "notes": notes,
        "method": {"blend": "log-space blend of own measured history and the house prior; own weight = n/(n+k) with k = 200,000 impressions (CPM), 300 clicks (CTR), 50 outcomes (rate); halved for platform-level matches",
                   "competitor": "CPM +3% per competitor observed on the medium, capped at +12% (estimated)",
                   "seasonal": "budget-weighted CPM and demand index of the campaign months from the seasonality calendar (assumed)",
                   "curve": "average cost moves with (spend / reference spend)^%.1f, clamped 0.85x–1.6x (assumed elasticity)" % (1 - B),
                   "market": M.MARKET_NOTE},
    }
