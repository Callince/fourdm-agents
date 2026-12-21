"""Markov-chain attribution: the removal effect of each channel over users' ordered touchpoint paths.

Method actually used: a first-order absorbing Markov chain fitted with numpy (the ChannelAttribution package named in the
product document is not installed). States: (start), every channel, (conversion), (null). The conversion probability from
(start) is solved exactly from the transition matrix; a channel's removal effect is the share of that probability lost when
every visit to the channel is sent to (null) instead. Needs user-level paths — the GA4 BigQuery export.
"""
START, CONV, NULL = "(start)", "(conversion)", "(null)"


def conversion_probability(trans, states, removed=None):
    """P(reach conversion | start) in the chain `trans` {(from, to): count}; `removed` = a channel sent to (null)."""
    import numpy as np
    transient = [s for s in states if s not in (CONV, NULL) and s != removed]
    idx = dict((s, i) for i, s in enumerate(transient))
    n = len(transient)
    q, r = np.zeros((n, n)), np.zeros(n)
    out = dict((s, 0.0) for s in transient)
    for (a, _b), c in trans.items():
        if a in out:
            out[a] += c
    for (a, b), c in trans.items():
        if a not in idx or out[a] <= 0:
            continue
        p = c / out[a]
        if b == CONV:
            r[idx[a]] += p
        elif b in idx:
            q[idx[a], idx[b]] += p
        # b == NULL or b == removed: absorbed without converting
    if START not in idx:
        return 0.0
    try:
        x = np.linalg.solve(np.eye(n) - q, r)
    except Exception:
        x = np.linalg.lstsq(np.eye(n) - q, r, rcond=None)[0]
    return float(max(0.0, min(1.0, x[idx[START]])))


def markov_removal(paths):
    """paths: iterable of (channels: list[str], converted: bool, weight: number).
    Returns {p_conversion, channels[{channel, removal_effect, share, touches}], paths, converting_paths}."""
    trans, touches, total, conv = {}, {}, 0.0, 0.0
    for chans, converted, w in paths:
        chans = [str(c).strip() or "(not set)" for c in (chans or [])]
        if not chans:
            continue
        w = float(w or 1.0)
        total += w
        conv += w if converted else 0.0
        seq = [START] + chans + [CONV if converted else NULL]
        for a, b in zip(seq[:-1], seq[1:]):
            trans[(a, b)] = trans.get((a, b), 0.0) + w
        for c in set(chans):
            touches[c] = touches.get(c, 0.0) + w
    states = sorted(set([a for a, _ in trans] + [b for _, b in trans]))
    base = conversion_probability(trans, states)
    rows = []
    for c in sorted(touches):
        without = conversion_probability(trans, states, removed=c)
        rows.append({"channel": c, "removal_effect": (1.0 - without / base) if base > 0 else None, "touches": touches[c]})
    tot = sum(r["removal_effect"] or 0.0 for r in rows)
    for r in rows:
        r["share"] = (r["removal_effect"] / tot) if tot > 0 and r["removal_effect"] is not None else None
    rows.sort(key=lambda r: -(r["removal_effect"] or 0.0))
    return {"p_conversion": base, "channels": rows, "paths": total, "converting_paths": conv}


def _parse(tp):
    import json
    if tp is None or (isinstance(tp, float) and tp != tp):
        return []
    if isinstance(tp, str):
        try:
            tp = json.loads(tp)
        except Exception:
            return [t for t in tp.replace(">", ",").split(",") if t.strip()]
    out = []
    for t in tp if isinstance(tp, list) else []:
        out.append(str(t.get("channel") or t.get("source_medium") or t.get("name") or "") if isinstance(t, dict) else str(t))
    return [t for t in out if t]


def from_users(users, ga4_channels=None, min_converting=30):
    """users: DataFrame with `touchpoints` (json list) and `converted`. ga4_channels: [{channel, key_events}] — GA4's own split."""
    from bmm.util import log
    paths = {}
    conv_col = users["converted"].astype(str).str.lower().isin(["true", "t", "1"])
    for tp, cv in zip(users["touchpoints"].tolist(), conv_col.tolist()):
        chans = tuple(_parse(tp))
        if chans:
            paths[(chans, bool(cv))] = paths.get((chans, bool(cv)), 0) + 1
    n_conv = sum(w for (_c, cv), w in paths.items() if cv)
    if not paths:
        return {"available": False, "method": "", "channels": [], "note": "The user rows carry no touchpoint paths, so the Markov removal effect cannot be computed.", "reason": "no touchpoints"}
    if n_conv < min_converting:
        return {"available": False, "method": "", "channels": [], "converting_paths": n_conv,
                "note": "Only %d converting paths with touchpoints — fewer than the %d needed for a stable removal effect." % (n_conv, min_converting), "reason": "below minimum"}
    res = markov_removal([(list(c), cv, w) for (c, cv), w in paths.items()])
    tot = sum(float(x.get("key_events") or 0) for x in (ga4_channels or []))
    ga4 = dict((str(x.get("channel")), (float(x.get("key_events") or 0) / tot) if tot > 0 else None) for x in (ga4_channels or []))
    chans = [{"channel": r["channel"], "removal_effect": r["removal_effect"], "markov_share": r["share"], "ga4_share": ga4.get(r["channel"]), "touches": r["touches"]} for r in res["channels"]]
    log("attribution: Markov removal effect over %d distinct paths (%d converting users), %d channels" % (len(paths), n_conv, len(chans)))
    return {"available": True, "method": "First-order Markov chain, removal effect (numpy; exact absorbing-chain solution)", "channels": chans,
            "p_conversion": res["p_conversion"], "paths": res["paths"], "converting_paths": res["converting_paths"],
            "note": "Removal effect = the share of conversions lost if the channel were taken out of every path. GA4 share = the channel's share of key events in GA4's own channel report for the window (its default attribution), shown for comparison."}


def run(inp):
    """{"paths": [{"channels": [...], "converted": bool, "weight": n}]} → removal effects."""
    return markov_removal([(p.get("channels"), bool(p.get("converted")), p.get("weight", 1)) for p in inp.get("paths", [])])


COMMANDS = {"attribution_markov": run}
