"""The six segments to build next (SPEC "Segments to build next"), their GA4 definitions, sizes and the overlap check.

The app recommends only: nothing here is pushed to GA4 or to an ad platform. A definition is structured so a person can
recreate it in GA4 Admin → Audiences (or, for the video segment, in the ad platform's own engagement audiences).
"""
import math

THRESHOLD_PCT = 10.0
# Zero spillover: when two segments overlap, the one earlier in this list keeps the person and is excluded from the other.
PRIORITY = ["converters", "hot_abandoners", "evaluators", "engaged_video_viewers", "cold_bouncers"]
NAMES = {"hot_abandoners": "Hot abandoners", "evaluators": "Evaluators", "engaged_video_viewers": "Engaged video viewers", "converters": "Converters",
         "high_value_seed": "High-value lookalike seed", "cold_bouncers": "Cold-traffic bouncers"}
START_EVENTS = ["form_start", "begin_checkout", "add_to_cart", "lead_form_open", "start_test_ride_booking"]
EVAL_PAGE_REGEX = "(price|pricing|spec|feature|compare|comparison|-vs-|product|model|range|battery|test-?ride|book|emi|finance|variant|review|dealer|locator|plans?|demo)"


def definitions(objective_type, key_event, eval_regex=EVAL_PAGE_REGEX, cold_campaigns=None, value_field=None):
    """The structured GA4 definition of each segment (before the overlap exclusions are added)."""
    done = "purchase" if objective_type == "sales" else (key_event or "generate_lead")
    cold = sorted(cold_campaigns or [])
    return {
        "hot_abandoners": {"tool": "GA4 Audiences", "scope": "user", "membership_duration_days": 7,
                           "include": [{"type": "event", "any_of": START_EVENTS, "within_days": 7}],
                           "exclude": [{"type": "event", "name": done, "within_days": 7, "exclude": "permanently"}]},
        "evaluators": {"tool": "GA4 Audiences", "scope": "user", "membership_duration_days": 30,
                       "include": [{"any": [{"type": "event", "name": "page_view", "parameter": "page_location", "op": "matches regex", "value": eval_regex, "within_days": 30},
                                            {"type": "metric", "name": "session count (sessions)", "op": ">=", "value": 2, "within_days": 30}]}],
                       "exclude": [{"type": "event", "any_of": START_EVENTS + [done], "within_days": 30, "exclude": "temporarily"}]},
        "engaged_video_viewers": {"tool": "Meta Ads Manager → Audiences → Video engagement; Google Ads → Audience manager → YouTube users", "scope": "platform engagement",
                                  "membership_duration_days": 30,
                                  "include": [{"type": "video", "platform": "meta", "op": "watched at least", "value": "50%", "within_days": 30},
                                              {"type": "video", "platform": "youtube", "op": "viewed a video as an ad", "within_days": 30}],
                                  "exclude": [], "note": "Not a GA4 audience: video views happen on the platform, before any site session."},
        "converters": {"tool": "GA4 Audiences", "scope": "user", "membership_duration_days": 180,
                       "include": [{"type": "event", "name": done, "within_days": 180}], "exclude": []},
        "high_value_seed": {"tool": "CRM list upload (Customer Match / Custom Audience) — or a GA4 predictive / value audience where eligible", "scope": "user",
                            "membership_duration_days": 180,
                            "include": [{"type": "event", "name": done, "within_days": 180},
                                        {"type": "rank", "by": value_field or ("order value" if objective_type == "sales" else "lead quality (qualified, then value)"), "op": "top", "value": "10%"}],
                            "exclude": []},
        "cold_bouncers": {"tool": "GA4 Audiences", "scope": "user", "membership_duration_days": 30,
                          "include": [{"type": "dimension", "name": "session campaign", "op": "in list", "value": cold, "within_days": 30},
                                      {"type": "metric", "name": "engaged sessions", "op": "=", "value": 0, "within_days": 30}],
                          "exclude": []},
    }


USE_NEXT = {
    "hot_abandoners": "BOFU retargeting with an offer or reassurance",
    "evaluators": "MOFU proof: reviews, comparisons, demos",
    "engaged_video_viewers": "MOFU sequencing into product content",
    "converters": "Exclusion list for acquisition; seed for lookalikes",
    "high_value_seed": "Lookalike and value-based bidding seed",
    "cold_bouncers": "Exclusion, so retargeting money is not wasted",
}
DESTINATION = {"hot_abandoners": "meta + google_ads", "evaluators": "meta + google_ads", "engaged_video_viewers": "meta + youtube",
               "converters": "meta + google_ads", "high_value_seed": "meta + google_ads", "cold_bouncers": "meta + google_ads"}
PLAIN = {
    "hot_abandoners": "Key event started, not completed, last 7 days",
    "evaluators": "Evaluation pages or a return visit, no key event, last 30 days",
    "engaged_video_viewers": "50% or more of a video watched on Meta or YouTube, last 30 days",
    "converters": "Completed key event, last 180 days",
    "high_value_seed": "Top-decile converters by order value or lead quality",
    "cold_bouncers": "Bounced tier from cold campaigns, last 30 days",
}
RECENCY = {"hot_abandoners": 7, "evaluators": 30, "engaged_video_viewers": 30, "converters": 180, "high_value_seed": 180, "cold_bouncers": 30}
ORDER = ["hot_abandoners", "evaluators", "engaged_video_viewers", "converters", "high_value_seed", "cold_bouncers"]


def build_segments(sizes, defs):
    """sizes: {key: {"size": number|None, "basis": text}}. Returns the segment list in SPEC order."""
    out = []
    for k in ORDER:
        s = sizes.get(k) or {}
        size = s.get("size")
        out.append({"key": k, "name": NAMES[k], "definition": PLAIN[k], "ga4_definition": defs[k],
                    "size": None if size is None else float(max(0.0, size)), "size_basis": s.get("basis") or "not available",
                    "recency_days": RECENCY[k], "destination": DESTINATION[k], "use_next": USE_NEXT[k], "exclusions": [], "overlap": []})
    return out


def _winner(a, b):
    ia = PRIORITY.index(a) if a in PRIORITY else 99
    ib = PRIORITY.index(b) if b in PRIORITY else 99
    return (a, b) if ia <= ib else (b, a)


def apply_overlap(segments, pairs, threshold=THRESHOLD_PCT):
    """pairs: [{a, b, pct (0–100 of the SMALLER segment, or None when it cannot be estimated), basis}].
    Adds `rule` to every pair above the threshold, writes the exclusion into the losing segment's definition, and returns
    (segments, overlap[]). A pair that cannot be estimated gets no rule and says so."""
    by = dict((s["key"], s) for s in segments)
    out = []
    for p in pairs:
        a, b, pct = p["a"], p["b"], p.get("pct")
        if a not in by or b not in by:
            continue
        row = {"a": a, "b": b, "pct": None if pct is None else float(pct), "basis": p.get("basis", "estimate"), "rule": None, "exclude_from": None, "excluded": None}
        if pct is not None and pct > threshold:
            if "high_value_seed" in (a, b) and "converters" in (a, b):
                # the seed is a deliberate subset: it is a source list, never targeted beside the full converter list
                row["rule"] = ("Use 'High-value lookalike seed' only as the source of a lookalike or value-based bidding list; do not target it as an "
                               "audience. 'Converters' stays the acquisition exclusion list, so no one is addressed through both.")
                row["exclude_from"], row["excluded"] = "high_value_seed", "targeting"
                if "targeting" not in by["high_value_seed"]["exclusions"]:
                    by["high_value_seed"]["exclusions"].append("targeting")
            else:
                win, lose = _winner(a, b)
                row["rule"] = "Exclude '%s' from '%s' so nobody sits in both (zero spillover)." % (NAMES.get(win, win), NAMES.get(lose, lose))
                row["exclude_from"], row["excluded"] = lose, win
                if win not in by[lose]["exclusions"]:
                    by[lose]["exclusions"].append(win)
                    by[lose]["ga4_definition"].setdefault("exclude", []).append({"type": "audience", "name": NAMES.get(win, win), "exclude": "temporarily", "why": "overlap rule"})
        out.append(row)
    for row in out:
        for k in (row["a"], row["b"]):
            other = row["b"] if k == row["a"] else row["a"]
            by[k]["overlap"].append({"with": other, "pct": row["pct"], "rule": row["rule"]})
    return segments, out


def nesting_pairs(f):
    """Overlap ESTIMATED from how the definitions nest (aggregate depth: no user can be looked up).
    Each figure is the share of the SMALLER segment that also meets the other segment's inclusion test before any exclusion
    is applied. f: {completion_rate, start_rate_of_evaluators, video_click_rate, return_rate, evaluating_share, key_event_rate}
    — every value a fraction or None."""
    def pct(x):
        return None if x is None or not math.isfinite(x) else max(0.0, min(100.0, 100.0 * x))
    est = "estimate from how the definitions nest"
    ret, ev, ke = f.get("return_rate"), f.get("evaluating_share"), f.get("key_event_rate")
    return [
        {"a": "high_value_seed", "b": "converters", "pct": 100.0, "basis": "by definition — the seed is the top decile of converters"},
        {"a": "hot_abandoners", "b": "converters", "pct": pct(f.get("completion_rate")), "basis": est + ": key-event starts that were completed in the window"},
        {"a": "hot_abandoners", "b": "evaluators", "pct": 100.0, "basis": est + ": a person who starts a key event has, almost always, viewed evaluation pages first"},
        {"a": "converters", "b": "evaluators", "pct": 100.0, "basis": est + ": a converter has viewed evaluation pages or returned before converting"},
        {"a": "engaged_video_viewers", "b": "evaluators", "pct": pct(f.get("video_click_rate")), "basis": est + ": sessions of video campaigns ÷ video views kept to the end"},
        {"a": "cold_bouncers", "b": "evaluators", "pct": pct(None if ret is None or ev is None else ret * ev), "basis": est + ": returning share × evaluating share"},
        {"a": "cold_bouncers", "b": "converters", "pct": pct(None if ret is None or ke is None else ret * ke), "basis": est + ": returning share × key-event rate"},
        {"a": "cold_bouncers", "b": "hot_abandoners", "pct": pct(None if ret is None or ke is None else ret * ke), "basis": est + ": returning share × key-event rate"},
    ]


def observed_pairs(members):
    """members: {key: set(user_key)}. Exact overlap as a share of the smaller segment."""
    keys = [k for k in ORDER if k in members]
    out = []
    for i, a in enumerate(keys):
        for b in keys[i + 1:]:
            small = min(len(members[a]), len(members[b]))
            out.append({"a": a, "b": b, "pct": (100.0 * len(members[a] & members[b]) / small) if small else None, "basis": "observed — user-level membership"})
    return out
