"""Intent tiers: bounced / browsing / evaluating / high intent.

Two depths.
  aggregate   GA4 aggregates only. A session cannot be scored one by one, so the tier MIX of each campaign-day is
              derived from the aggregates (see derive_tiers) and summed. Always labelled "derived from aggregates".
  user_level  ga4_users rows (GA4 BigQuery export). Each user gets an Intent Depth Score and a tier (score_users).
Cut-offs always come from the brand's own distribution (quantiles); no fixed industry number is used anywhere.
"""
from pam.audience._stats import quantile_cuts

TIER_KEYS = ["bounced", "browsing", "evaluating", "high_intent"]
SIGNALS = ["eval_rate", "engaged_seconds", "return_rate"]
SIGNAL_LABEL = {
    "eval_rate": "evaluation-page views or evaluation events per session",
    "engaged_seconds": "engagement seconds per engaged session",
    "return_rate": "share of users who are returning (1 − new users ÷ users)",
}
METHOD_AGGREGATE = (
    "Derived from aggregates — GA4 without the BigQuery export does not expose single sessions. For every campaign-day: "
    "sessions that were not engaged are Bounced; engaged sessions with a key event are High intent (key events are capped at the "
    "engaged sessions, i.e. at most one counted per session — an upper bound when a session fires several); the engaged remainder "
    "is split between Browsing and Evaluating by where that campaign-day sits in the brand's OWN distribution on up to three signals "
    "(evaluation-page views or evaluation events per session, engagement seconds per engaged session, share of returning users): "
    "at or below the brand's lower quartile on a signal counts as all Browsing, at or above its upper quartile as all Evaluating, "
    "linear in between; the signals available are averaged. Campaign and platform mixes are the sums of their campaign-days."
)
METHOD_USER = (
    "User level (GA4 BigQuery export). Each user's Intent Depth Score is the mean of the user's percentile ranks, inside this brand's "
    "own users, on engagement seconds per session, pages per session and days active. A user with no engaged session is Bounced; a user "
    "with a key event is High intent; the rest are Evaluating when their score is at or above the brand's own median score for such "
    "users, otherwise Browsing. Tiers here count users, not sessions."
)


def ids_from_shares(sh):
    """Tier-weighted Intent Depth Score, 0–100: Browsing counts a third, Evaluating two thirds, High intent in full."""
    if not sh or sh.get("bounced") is None:
        return None
    return 100.0 * (sh["browsing"] / 3.0 + 2.0 * sh["evaluating"] / 3.0 + sh["high_intent"])


def mix(counts, total_key="sessions"):
    """{sessions, counts{…}, bounced…high_intent as shares 0–1 (None when there are no sessions), ids}."""
    total = float(sum(counts.get(k, 0.0) or 0.0 for k in TIER_KEYS))
    out = {total_key: total, "counts": dict((k, float(counts.get(k, 0.0) or 0.0)) for k in TIER_KEYS)}
    for k in TIER_KEYS:
        out[k] = (out["counts"][k] / total) if total > 0 else None
    out["ids"] = ids_from_shares(out) if total > 0 else None
    return out


def derive_tiers(df, min_sessions=30):
    """df: one row per campaign-day with sessions, engaged_sessions, key_events, users, new_users, engagement_seconds and
    eval_signal (NaN where no evaluation data exists). Returns (df with the four tier columns added, info).

    info = {cutoffs:{signal:{q25,q75,n}}, signals_used[], signals_missing[], split_available, units}
    """
    import numpy as np
    d = df.copy()
    for c in ("sessions", "engaged_sessions", "key_events", "users", "new_users", "engagement_seconds"):
        d[c] = d[c].astype(float).fillna(0.0) if c in d else 0.0
    if "eval_signal" not in d:
        d["eval_signal"] = np.nan
    s = d["sessions"].clip(lower=0)
    e = np.minimum(d["engaged_sessions"].clip(lower=0), s)
    d["bounced"] = s - e
    d["high_intent"] = np.minimum(e, d["key_events"].clip(lower=0))
    rest = e - d["high_intent"]

    with np.errstate(divide="ignore", invalid="ignore"):
        sig = {
            "eval_rate": np.where(s > 0, d["eval_signal"].astype(float) / s, np.nan),
            "engaged_seconds": np.where((e > 0) & (d["engagement_seconds"] > 0), d["engagement_seconds"] / e, np.nan),
            "return_rate": np.where(d["users"] > 0, np.clip(1.0 - d["new_users"] / d["users"], 0.0, 1.0), np.nan),
        }
    # A signal that is absent for the whole brand (never collected) is not a signal.
    if not (d["engagement_seconds"] > 0).any():
        sig["engaged_seconds"] = np.full(len(d), np.nan)
    if not (d["users"] > 0).any() or not (d["new_users"] > 0).any():
        sig["return_rate"] = np.full(len(d), np.nan)

    base = (s >= min_sessions).to_numpy()
    if base.sum() < 8:
        base = (s > 0).to_numpy()
    cutoffs, positions, used, missing = {}, [], [], []
    for name in SIGNALS:
        x = np.asarray(sig[name], dtype=float)
        vals = x[base & np.isfinite(x)]
        if vals.size == 0:
            missing.append(name)
            continue
        q25, q75 = quantile_cuts(vals, [0.25, 0.75])
        cutoffs[name] = {"q25": q25, "q75": q75, "n": int(vals.size), "label": SIGNAL_LABEL[name]}
        if q75 > q25:
            pos = np.clip((x - q25) / (q75 - q25), 0.0, 1.0)
        else:  # the brand has no spread on this signal: it cannot tell campaign-days apart
            pos = np.where(np.isfinite(x), 0.5, np.nan)
        positions.append(pos)
        used.append(name)
    if positions:
        stack = np.vstack(positions)
        n_ok = np.isfinite(stack).sum(axis=0)
        share = np.where(n_ok > 0, np.nansum(stack, axis=0) / np.maximum(n_ok, 1), np.nan)
        # a campaign-day with no usable signal takes the session-weighted share of the days that have one
        w = rest.to_numpy()
        okw = np.isfinite(share) & (w > 0)
        fallback = float((share[okw] * w[okw]).sum() / w[okw].sum()) if okw.any() else 0.5
        share = np.where(np.isfinite(share), share, fallback)
        d["evaluating"] = rest * share
        d["browsing"] = rest - d["evaluating"]
    else:  # nothing to split on: the remainder stays Browsing and the caller says so
        d["evaluating"] = 0.0
        d["browsing"] = rest
    info = {"cutoffs": cutoffs, "signals_used": used, "signals_missing": missing, "split_available": bool(positions),
            "units": int(base.sum()), "min_sessions": min_sessions}
    return d, info


def score_users(users):
    """users: DataFrame of ga4_users rows. Adds `ids` (0–100) and `tier`. Returns (df, info)."""
    import numpy as np
    u = users.copy()
    for c in ("sessions", "engaged_sessions", "engagement_seconds", "pages", "days_active", "key_events"):
        u[c] = u[c].astype(float).fillna(0.0) if c in u else 0.0
    conv = u["converted"].astype(str).str.lower().isin(["true", "t", "1"]) if "converted" in u else (u["key_events"] > 0)
    sess = u["sessions"].where(u["sessions"] > 0, 1.0)
    parts = {"seconds_per_session": u["engagement_seconds"] / sess, "pages_per_session": u["pages"] / sess, "days_active": u["days_active"]}
    ranks = [v.rank(pct=True, method="average") for v in parts.values()]
    u["ids"] = 100.0 * sum(ranks) / float(len(ranks))
    bounced = u["engaged_sessions"] <= 0
    high = (u["key_events"] > 0) | conv
    rest = ~bounced & ~high
    cut = quantile_cuts(u.loc[rest, "ids"], [0.5])[0]
    tier = np.where(high, "high_intent", np.where(bounced, "bounced", np.where(u["ids"] >= (cut if cut is not None else 0), "evaluating", "browsing")))
    u["tier"] = tier
    u["converted_flag"] = conv
    info = {"cutoffs": {"ids_median_engaged_no_key_event": {"q50": cut, "n": int(rest.sum()), "label": "Intent Depth Score, engaged users without a key event"}},
            "signals_used": list(parts.keys()), "signals_missing": [], "split_available": cut is not None, "units": int(len(u))}
    return u, info
