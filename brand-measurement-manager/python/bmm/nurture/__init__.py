"""bmm.nurture — what the segments teach, and a continuous nurture programme built from them.

Both commands are rule-built and deterministic: they read the profiles and cuts that bmm.segmodel computed and write
sentences from thresholds. No model writes a number here, and no statement is made unless it passes its sample and
significance gate (stated in `gates`).

  nurture_learnings {segments, overall, cuts, trend, propensity, new_returning, level} -> {learnings[], gates, skipped[]}
  nurture_plan      {segments, overall, cuts, level, days}                             -> {cards[], stages[], calendar[], triggers[]}
"""
from bmm.util import safe_div
from bmm.segmodel.fmt import fmt_int, fmt_pct, fmt_pts, fmt_x, ratio_prop, diff_prop

MIN_N = 500          # sessions (or users) on each side of a comparison
MIN_K = 20           # key events across the two sides
MIN_RATIO = 1.25     # a difference smaller than 1.25x (or larger than 0.8x) is not reported
GATES = {"min_n_each_side": MIN_N, "min_key_events": MIN_K, "min_ratio": MIN_RATIO,
         "rule": "A learning is stated only when each side has at least %d sessions, there are at least %d key events, the 95%% interval excludes no difference and the rates differ by at least %.2fx." % (MIN_N, MIN_K, MIN_RATIO)}


def _ev(fid, label, display, value=None):
    return {"id": fid, "label": label, "display": display, "value": value}


def _conf(r, n1, n2):
    if r["low"] is None:
        return "low"
    strong = (r["low"] >= MIN_RATIO) or (r["high"] <= 1 / MIN_RATIO)
    return "high" if strong and min(n1, n2) >= 5000 else "medium"


def _versus(fid, a_label, a, b_label, b, unit, what_a, what_b, action_up, action_down, skipped):
    """One side against the other: {k, n} each. Returns a learning or None (with the reason in `skipped`)."""
    if not a or not b:
        return None
    if a["n"] < MIN_N or b["n"] < MIN_N or a["k"] + b["k"] < MIN_K:
        skipped.append("%s against %s: too little data (%s and %s %s)." % (a_label, b_label, fmt_int(a["n"]), fmt_int(b["n"]), unit))
        return None
    r = ratio_prop(a["k"], a["n"], b["k"], b["n"])
    if r["ratio"] is None or not r["significant"] or (1 / MIN_RATIO < r["ratio"] < MIN_RATIO):
        skipped.append("%s against %s: the difference is not significant or is under %.2fx." % (a_label, b_label, MIN_RATIO))
        return None
    pa, pb = a["k"] / a["n"], b["k"] / b["n"]
    up = r["ratio"] > 1
    ratio_disp = fmt_x(r["ratio"] if up else 1 / r["ratio"])
    ci = "%s to %s" % (fmt_x(r["low"] if up else 1 / r["high"]), fmt_x(r["high"] if up else 1 / r["low"]))
    ev = [_ev(fid + ".rate", "Key-event rate, %s" % what_a, fmt_pct(pa, 2), pa), _ev(fid + ".base", "Key-event rate, %s" % what_b, fmt_pct(pb, 2), pb),
          _ev(fid + ".ratio", "%s against %s, ratio of key-event rates" % (a_label, b_label), ratio_disp, r["ratio"] if up else 1 / r["ratio"]),
          _ev(fid + ".ci", "Interval of that ratio", ci), _ev(fid + ".n", "%s, %s" % (unit.capitalize(), what_a), fmt_int(a["n"]), a["n"])]
    if up:
        title = "%s are %s more likely to reach a key event" % (a_label, ratio_disp)
        body = "%s reach a key event at %s against %s for %s, a ratio of %s (interval %s)." % (a_label, fmt_pct(pa, 2), fmt_pct(pb, 2), b_label.lower() if b_label[:1].isupper() and b_label != "Everyone else" else b_label.lower(), ratio_disp, ci)
    else:
        title = "%s are %s less likely to reach a key event" % (a_label, ratio_disp)
        body = "%s reach a key event at %s against %s for %s, lower by a factor of %s (interval %s)." % (a_label, fmt_pct(pa, 2), fmt_pct(pb, 2), b_label.lower(), ratio_disp, ci)
    return {"id": fid, "title": title, "body": body, "evidence": ev, "confidence": _conf(r, a["n"], b["n"]),
            "sample": "%s and %s %s" % (fmt_int(a["n"]), fmt_int(b["n"]), unit), "kind": "opportunity" if up else "risk", "action": action_up if up else action_down}


def _rest(rows, key):
    """(the row with this key, everything else summed)."""
    hit = next((r for r in rows if r["key"] == key), None)
    if not hit:
        return None, None
    n = sum(r["n"] for r in rows if r["key"] != key)
    k = sum(r["k"] for r in rows if r["key"] != key)
    return {"n": hit["n"], "k": hit["k"]}, {"n": n, "k": k}


def learnings(inp):
    segs = inp.get("segments") or []
    cuts = inp.get("cuts") or {}
    level = inp.get("level") or "cell"
    unit = "users" if level == "user" else "sessions"
    who = "Users" if level == "user" else "Visits"
    out, skipped = [], []

    # 1. returning against new visitors (from the GA4 new/returning breakdown)
    nr = {str(r.get("val", "")).lower(): r for r in (inp.get("new_returning") or [])}
    ret, new = nr.get("returning"), nr.get("new")
    if ret and new:
        l = _versus("nur.returning", "Returning visitors", {"n": float(ret["sessions"]), "k": min(float(ret["key_events"]), float(ret["sessions"]))},
                    "New visitors", {"n": float(new["sessions"]), "k": min(float(new["key_events"]), float(new["sessions"]))}, "sessions",
                    "returning visitors", "new visitors",
                    "Build the programme around a second visit: retarget engaged first-time visitors within a week.",
                    "New visitors convert better than returning ones: check what returning visitors are missing on their second visit.", skipped)
        if l:
            out.append(l)
    else:
        skipped.append("New against returning visitors: the GA4 new/returning breakdown has not been pulled for this period.")

    # 2. landing page types
    pt = cuts.get("page_type") or []
    found = []
    for r in pt:
        if r["key"] == "other":
            continue
        a, b = _rest(pt, r["key"])
        l = _versus("nur.page.%s" % r["key"], "%s %s" % (who, _landing(r["key"])), a, "Everyone else", b, unit,
                    "%s %s" % (who.lower(), _landing(r["key"])), "all other %s" % who.lower(),
                    "Send more qualified traffic to these pages and link to them earlier in the journey.",
                    "Give these pages a clear next step towards pricing, comparison or booking.", skipped)
        if l:
            found.append((abs(_log(l)), l))
    found.sort(key=lambda x: -x[0])
    out += [l for _, l in found[:3]]

    # 3. channels: the strongest and the weakest against the rest
    ch = cuts.get("channel_group") or []
    found = []
    for r in ch:
        if r["key"] == "other":
            continue
        a, b = _rest(ch, r["key"])
        l = _versus("nur.channel.%s" % r["key"], "%s from %s" % (who, r["label"].lower()), a, "Everyone else", b, unit,
                    "%s from %s" % (who.lower(), r["label"].lower()), "all other %s" % who.lower(),
                    "Protect this channel's budget and use its audience as the seed for retargeting.",
                    "Treat this channel as reach, not response: judge it on engaged visits and nurture them before asking for an enquiry.", skipped)
        if l:
            found.append((_log(l), l))
    if found:
        found.sort(key=lambda x: -x[0])
        out.append(found[0][1])
        if len(found) > 1 and found[-1][0] < 0:
            out.append(found[-1][1])

    # 4. device, 5. weekend, 6. city
    dv = {r["key"].lower(): r for r in (cuts.get("device") or [])}
    if "mobile" in dv and "desktop" in dv:
        l = _versus("nur.device", "%s on desktop" % who, dv["desktop"], "%s on mobile" % who, dv["mobile"], unit, "%s on desktop" % who.lower(), "%s on mobile" % who.lower(),
                    "The mobile journey loses enquiries the desktop one keeps: shorten the mobile form and test click-to-call.",
                    "Mobile converts better than desktop: keep mobile-first creative and check the desktop form.", skipped)
        if l:
            out.append(l)
    dp = {r["key"]: r for r in (cuts.get("daypart") or [])}
    if "weekend" in dp and "weekday" in dp:
        l = _versus("nur.daypart", "Weekend visits", dp["weekend"], "Weekday visits", dp["weekday"], unit, "weekend visits", "weekday visits",
                    "Weight retargeting and messages towards the weekend.", "Weight retargeting and messages towards weekdays.", skipped)
        if l:
            out.append(l)
    ct = [r for r in (cuts.get("city") or []) if r["label"] not in ("(not set)", "")]
    found = []
    for r in ct:
        a, b = _rest(cuts.get("city") or [], r["key"])
        l = _versus("nur.city.%s" % _slug(r["key"]), "%s from %s" % (who, r["label"]), a, "Everyone else", b, unit, "%s from %s" % (who.lower(), r["label"]), "all other %s" % who.lower(),
                    "Use this city as the model: copy its media mix and dealer follow-up to the next city.",
                    "Check dealer coverage and the offer shown in this city before adding spend there.", skipped)
        if l:
            found.append((_log(l), l))
    if found:
        found.sort(key=lambda x: -x[0])
        out.append(found[0][1])
        if len(found) > 1 and found[-1][0] < 0:
            out.append(found[-1][1])

    # 7. segments that moved
    for s in segs:
        t = s.get("trend")
        if not t or t.get("share_change_pts") is None:
            continue
        name = s.get("name") or s.get("draft_name")
        fid = "nur.move.%d" % s["idx"]
        ev = [_ev(fid + ".share_now", "Share of %s, %s, this period" % (unit, name), fmt_pct(t["share_now"]), t["share_now"]),
              _ev(fid + ".share_before", "Share of %s, %s, comparison period" % (unit, name), fmt_pct(t["share_before"]), t["share_before"]),
              _ev(fid + ".share_change", "Change in share, %s" % name, fmt_pts(t["share_change_pts"]), t["share_change_pts"])]
        grew, fell = t["share_change_pts"] >= 0.02, t["share_change_pts"] <= -0.02
        sig = t.get("rate_significant") and t.get("rate_before") is not None
        if sig:
            ev += [_ev(fid + ".rate_now", "Key-event rate, %s, this period" % name, fmt_pct(t["rate_now"], 2), t["rate_now"]),
                   _ev(fid + ".rate_before", "Key-event rate, %s, comparison period" % name, fmt_pct(t["rate_before"], 2), t["rate_before"])]
        rate_txt = "its key-event rate moved from %s to %s" % (fmt_pct(t["rate_before"], 2), fmt_pct(t["rate_now"], 2)) if sig else ""
        share_txt = "from %s to %s of %s (%s)" % (fmt_pct(t["share_before"]), fmt_pct(t["share_now"]), unit, fmt_pts(t["share_change_pts"]))
        l = None
        if grew and sig and t["rate_change"] < 0:
            l = ("%s grew while its conversion fell" % name, "This group grew %s, while %s. The extra visits are lower quality than the ones it replaced." % (share_txt, rate_txt), "risk",
                 "Find which campaigns added the new visits to this group and tighten their targeting or landing page.")
        elif grew and sig and t["rate_change"] > 0:
            l = ("%s grew and converts better" % name, "This group grew %s, and %s. It is the healthiest movement in the audience." % (share_txt, rate_txt), "win",
                 "Find what fed this group and do more of it.")
        elif fell and sig and t["rate_change"] > 0:
            l = ("%s shrank but converts better" % name, "This group fell %s, while %s. Fewer, better visits." % (share_txt, rate_txt), "learning",
                 "Check whether the lost volume was low quality before trying to win it back.")
        elif fell and s.get("tier") in ("high_intent", "at_risk"):
            l = ("%s is shrinking" % name, "This high-value group fell %s." % share_txt, "risk", "Rebuild the sources that feed this group before the enquiry volume follows it down.")
        elif grew and s.get("tier") == "cold" and t["share_change_pts"] >= 0.03:
            l = ("%s is growing" % name, "This low-engagement group grew %s." % share_txt, "risk", "Check the paid campaigns feeding this group: more visits that do not engage dilute every site rate.")
        elif sig and abs(t.get("rate_change_rel") or 0) >= 0.15:
            down = t["rate_change"] < 0
            l = ("%s converts %s than before" % (name, "worse" if down else "better"), "In this group %s; the interval of the change excludes zero." % rate_txt, "risk" if down else "win",
                 "Look at what changed on its landing pages and in its sources." if down else "Keep what changed for this group and test it on its neighbours.")
        if l:
            out.append({"id": fid, "title": l[0], "body": l[1], "evidence": ev, "confidence": "high" if sig else "medium",
                        "sample": "%s %s now, %s before" % (fmt_int(t["size_now"]), unit, fmt_int(t["size_before"])), "kind": l[2], "action": l[3]})

    # 8. concentration of key events
    tot_k = sum(s.get("converting") or 0 for s in segs)
    tot_w = sum(s.get("size") or 0 for s in segs)
    if segs and tot_k >= MIN_K and tot_w > 0:
        top = max(segs, key=lambda s: s.get("converting") or 0)
        ks, ws = top["converting"] / tot_k, top["size"] / tot_w
        if ks >= 1.5 * ws and top["size"] >= MIN_N:
            name = top.get("name") or top.get("draft_name")
            out.append({"id": "nur.concentration", "title": "A small group produces a large share of the key events",
                        "body": "%s is %s of %s and produces %s of the key events." % (name, fmt_pct(ws), unit, fmt_pct(ks)),
                        "evidence": [_ev("nur.concentration.share", "Share of %s, %s" % (unit, name), fmt_pct(ws), ws), _ev("nur.concentration.key_events", "Share of key events, %s" % name, fmt_pct(ks), ks)],
                        "confidence": "high", "sample": "%s %s, %s key events" % (fmt_int(top["size"]), unit, fmt_int(top["converting"])), "kind": "learning",
                        "action": "Find more people like this group, and move the warming groups towards the pages this group lands on."})

    # 9. cold groups fed by paid media
    for s in segs:
        if s.get("tier") == "cold" and (s.get("paid_share") or 0) >= 0.5 and s.get("size", 0) >= MIN_N and s.get("engaged_rate") is not None:
            name = s.get("name") or s.get("draft_name")
            fid = "nur.coldpaid.%d" % s["idx"]
            out.append({"id": fid, "title": "Paid media is buying visits that do not engage",
                        "body": "%s of the visits in %s come from paid media, and its engaged-session rate is %s." % (fmt_pct(s["paid_share"]), name, fmt_pct(s["engaged_rate"])),
                        "evidence": [_ev(fid + ".paid", "Paid share of %s, %s" % (unit, name), fmt_pct(s["paid_share"]), s["paid_share"]), _ev(fid + ".engaged", "Engaged-session rate, %s" % name, fmt_pct(s["engaged_rate"]), s["engaged_rate"])],
                        "confidence": "high", "sample": "%s %s" % (fmt_int(s["size"]), unit), "kind": "risk",
                        "action": "Judge these campaigns on engaged visits, match the landing page to the ad, and exclude this group from retargeting."})

    # 10. the propensity model's strongest driver
    pr = inp.get("propensity") or {}
    if pr.get("shown") and pr.get("drivers"):
        d = pr["drivers"][0]
        td = pr.get("top_decile") or {}
        ev = []
        body = "%s is the strongest predictor of a key event in the propensity model." % d["label"]
        if td.get("rate") is not None and pr.get("holdout_rate") is not None:
            ev = [_ev("nur.propensity.top", "Key-event rate, top tenth by propensity score (holdout)", fmt_pct(td["rate"], 2), td["rate"]),
                  _ev("nur.propensity.avg", "Key-event rate, holdout average", fmt_pct(pr["holdout_rate"], 2), pr["holdout_rate"])]
            body += " The top tenth of visit groups by score reach a key event at %s against %s on average." % (fmt_pct(td["rate"], 2), fmt_pct(pr["holdout_rate"], 2))
        out.append({"id": "nur.propensity", "title": "What best predicts a key event", "body": body, "evidence": ev, "confidence": "medium",
                    "sample": "holdout of %s %s" % (fmt_int((pr.get("holdout") or {}).get("holdout_n")), unit), "kind": "learning",
                    "action": "Use the top-scoring visit groups as the first retargeting audience."})
    return {"learnings": out, "gates": GATES, "skipped": skipped}


def _log(l):
    import math
    r = next((e["value"] for e in l["evidence"] if e["id"].endswith(".ratio")), 1.0) or 1.0
    return math.log(r) if l["kind"] == "opportunity" else -math.log(r)


def _slug(s):
    import re
    return re.sub(r"[^a-z0-9]+", "_", str(s).lower()).strip("_") or "x"


def _landing(key):
    from bmm.segmodel.features import PAGE_TYPES
    return next((ph for k, _, ph in PAGE_TYPES if k == key), "landing on %s pages" % key)


# ───────────── the nurture programme ─────────────
ANGLE = {
    "form": "Remove the last doubt: availability, a clear next step, reassurance on price and after-sales service.",
    "pricing": "Total cost of ownership, finance options and the current offer, stated plainly.",
    "locator": "The nearest outlet, opening hours and what happens in a visit.",
    "compare": "Side-by-side proof against the alternatives they are weighing.",
    "article": "Answer the question they came with, then show how the product solves it.",
    "product": "The two or three features that matter most, with proof from owners.",
    "home": "What the brand stands for and the one product to look at first.",
    "other": "A simple reason to look further, matched to the page they landed on.",
}
STAGE_OF = {"high_intent": "conversion", "warming": "consideration", "cold": "awareness", "at_risk": "retargeting"}
STAGE_LABEL = {"conversion": "Conversion", "consideration": "Consideration", "awareness": "Awareness", "retargeting": "Win-back"}
WINDOW = {"high_intent": 14, "warming": 30, "cold": 30, "at_risk": 90}


def _channel(seg):
    """Which lever reaches this group, from where it comes from and how warm it is."""
    tier, dom = seg.get("tier"), (seg.get("dominant") or {}).get("channel")
    if tier == "high_intent":
        return "retargeting", "Retargeting audience, with email or WhatsApp to consented leads"
    if tier == "at_risk":
        return "email_whatsapp", "Email or WhatsApp to consented leads, backed by a retargeting audience"
    if tier == "cold":
        return ("social", "Paid social creative and its landing page") if (seg.get("paid_share") or 0) >= 0.5 else ("onsite", "On-site content and the first screen of the landing page")
    if dom in ("organic_search", "paid_search"):
        return "search", "Search: content for the next question, and branded search ads"
    if dom in ("organic_social", "paid_social"):
        return "social", "Social: proof-led content and a retargeting audience"
    if dom in ("direct", "email"):
        return "email_whatsapp", "Email or WhatsApp to consented leads, and on-site prompts"
    return "onsite", "On-site content and a retargeting audience"


def _definition(seg, level):
    tier = seg.get("tier")
    dom = seg.get("dominant") or {}
    days = WINDOW.get(tier, 30)
    bits = []
    pts = [p for p in (seg.get("page_types") or []) if p["share"] >= 0.25][:2]
    lps = [p["label"] for p in (seg.get("landing_pages") or []) if p["share"] >= 0.15][:3]
    if level == "user":
        bits.append("Users")
    elif pts:
        bits.append("Visitors who landed on %s%s" % (" or ".join(p["label"].lower() for p in pts), " (%s)" % ", ".join(lps) if lps else ""))
    else:
        bits.append("Visitors")
    chs = [c for c in (seg.get("channels") or []) if c["share"] >= 0.3][:2]
    if chs:
        bits.append("arriving from %s" % " or ".join(c["label"].lower() for c in chs))
    if dom.get("device"):
        bits.append("on %s" % str(dom["device"]).lower())
    base = " ".join(bits)
    if tier == "high_intent":
        return "%s in the last %d days, who started a form or viewed a booking page but recorded no key event. Exclude converters." % (base, days)
    if tier == "at_risk":
        return "%s who visited in the last %d days but not in the last 30. Exclude converters." % (base, days)
    if tier == "cold":
        return "%s in the last %d days with a single page view and no engaged session. Use it as an exclusion from retargeting, and as the test audience for new creative." % (base, days)
    return "%s in the last %d days, with two or more page views and no key event. Exclude converters and the high-intent audiences." % (base, days)


def plan(inp):
    segs = inp.get("segments") or []
    level = inp.get("level") or "cell"
    days = float(inp.get("days") or 0)
    overall = inp.get("overall") or {}
    unit = "users" if level == "user" else "sessions"
    cards = []
    for s in segs:
        tier = s.get("tier") or "warming"
        dom = s.get("dominant") or {}
        pt = dom.get("page_type") or ((s.get("page_types") or [{}])[0].get("key") if s.get("page_types") else None) or "other"
        ch_key, ch_label = _channel(s)
        content = [p["label"] for p in (s.get("page_types") or [])[:2]]
        pages = [p["label"] for p in (s.get("landing_pages") or [])[:3]]
        if tier == "high_intent":
            action = "Close the enquiry: follow up within a day of the visit with one clear next step."
            cadence = "Within a day of the visit, then twice a week for two weeks. Stop on a key event."
            goal = "Raise this group's key-event rate above %s." % fmt_pct(s.get("key_event_rate"), 2)
            indicator = "Form starts per session, and call or WhatsApp clicks"
            angle = ANGLE.get(pt, ANGLE["form"])
        elif tier == "at_risk":
            action = "Win them back: remind them what they looked at and give a reason to return this month."
            cadence = "One reminder in the first week, then once a fortnight for six weeks."
            goal = "Bring the key-event rate back to its earlier %s." % fmt_pct((s.get("trend") or {}).get("rate_before"), 2)
            indicator = "Returning-visit share and the key-event rate, week on week"
            angle = "What is new since their last visit, and a time-bound reason to come back."
        elif tier == "cold":
            action = "Fix the first impression before buying more of these visits: match the landing page to the promise that brought them."
            cadence = "Rotate creative fortnightly; cap frequency at three a week. No retargeting until they engage."
            goal = "Lift the engaged-session rate from %s towards the site's %s." % (fmt_pct(s.get("engaged_rate")), fmt_pct(overall.get("engaged_rate")))
            indicator = "Engaged-session rate and engagement time per session"
            angle = ANGLE.get(pt, ANGLE["other"])
        else:
            action = "Move them from reading to comparing: show proof and point to pricing, comparison or booking."
            cadence = "Once a week, for four weeks after the visit. Move to the conversion audience when they reach a high-intent page."
            goal = "Raise the share of this group that reaches a key event above %s." % fmt_pct(s.get("key_event_rate"), 2)
            indicator = "Pages per session and views of pricing, comparison and booking pages"
            angle = ANGLE.get(pt, ANGLE["other"])
        monthly = safe_div(s.get("size", 0) * 30.0, days) if days > 0 else None
        cards.append({
            "idx": s["idx"], "key": s.get("key"), "name": s.get("name") or s.get("draft_name"), "tier": tier, "stage": STAGE_OF.get(tier, "consideration"),
            "stage_label": STAGE_LABEL[STAGE_OF.get(tier, "consideration")], "next_best_action": action, "channel": ch_key, "channel_label": ch_label, "message_angle": angle,
            "content": {"types": content, "pages": pages, "text": "This group engages with %s%s." % (" and ".join(c.lower() for c in content) or "a mix of pages", " — for example %s" % ", ".join(pages) if pages else "")},
            "cadence": cadence, "goal": goal, "leading_indicator": indicator, "audience_definition": _definition(s, level),
            "monthly_volume": {"value": monthly, "basis": "estimated", "unit": unit,
                               "note": "%s in the period scaled to 30 days. These are %s, not people." % (unit.capitalize(), unit)} if monthly is not None else None,
        })
    stages = []
    for st in ("awareness", "consideration", "conversion", "retargeting"):
        members = [c for c in cards if c["stage"] == st]
        if members:
            stages.append({"stage": st, "label": STAGE_LABEL[st], "segments": [c["name"] for c in members],
                           "focus": {"awareness": "Earn an engaged first visit.", "consideration": "Earn the second visit and a high-intent page view.",
                                     "conversion": "Turn intent into an enquiry.", "retargeting": "Bring lapsed interest back."}[st]})
    names = lambda tiers: [c["name"] for c in cards if c["tier"] in tiers]
    weekend = [c["name"] for c, s in zip(cards, segs) if any(d["key"] == "weekend" and (d.get("index") or 0) >= 1.3 for d in (s.get("dayparts") or []))]
    calendar = [
        {"day": "Monday", "activity": "Refresh the retargeting audiences and exclusions from the latest week of visits.", "segments": names(("high_intent", "warming", "cold"))},
        {"day": "Tuesday", "activity": "Send the email or WhatsApp follow-up to consented leads.", "segments": names(("high_intent", "at_risk"))},
        {"day": "Wednesday", "activity": "Publish or update one piece of content for the groups still reading and comparing.", "segments": names(("warming",))},
        {"day": "Thursday", "activity": "Rotate retargeting creative and check frequency; pause anything above the cap.", "segments": names(("high_intent", "warming"))},
        {"day": "Friday", "activity": "Read the leading indicators for each group and note what moved.", "segments": [c["name"] for c in cards]},
        {"day": "Weekend", "activity": "Weekend push to the groups that visit most at the weekend." if weekend else "Always-on retargeting runs; no sends.", "segments": weekend},
        {"day": "First Monday of the month", "activity": "Refit the segments on the latest data and compare each group's size and key-event rate with last month.", "segments": []},
    ]
    triggers = [
        {"when": "A group's share of %s moves by more than five points between refits" % unit, "then": "Refit, and review the campaigns that feed that group."},
        {"when": "A group's key-event rate falls and the interval of the fall excludes zero", "then": "Mark it at risk and switch it to the win-back cadence."},
        {"when": "A new campaign or landing page goes live", "then": "Refit after two full weeks of data; before that the new visits are too few to place."},
        {"when": "Segment stability falls below 0.60 on a refit", "then": "Do not act on that group: it is not a stable pattern. Merge it with its nearest neighbour."},
        {"when": "The propensity model's holdout AUC reaches 0.70", "then": "Use its top-scoring visit groups as the first retargeting audience."},
    ]
    return {"cards": cards, "stages": stages, "calendar": calendar, "triggers": triggers,
            "method": "Rule-built from each segment's tier, landing pages, sources and movement. No model writes this programme. Cadences and windows are starting points to test, not measured optima.",
            "assumed": ["Audience windows (%s days) and cadences are planning defaults, not measured values." % ", ".join(str(v) for v in sorted(set(WINDOW.values())))]}


COMMANDS = {"nurture_learnings": learnings, "nurture_plan": plan}
