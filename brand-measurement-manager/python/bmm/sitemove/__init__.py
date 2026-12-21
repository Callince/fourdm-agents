"""Website movement: how visitors move through the brand's site in a period, against a comparison period.

  sitemove_flow             page-to-page flow ready for a Sankey (by page and by page type), drop-off per step, entry and
                            exit pages, loops, the paths that precede a key event. Labelled exact or reconstructed.
  sitemove_behaviour        the engagement profile by channel / device / landing-page type / new vs returning, the
                            hour × weekday heatmap, and entrance → key-event conversion by landing page.
  sitemove_funnel           sessions → engaged → reached a product or pricing page → started a key action → key event.
  sitemove_paid_vs_organic  how paid visitors behave against organic and direct ones, per platform campaign.

Every input is a CSV the server aggregated in SQL for the period (side = now) and the comparison (side = before).
Rates follow bmm.sitemove._stats: Wilson intervals, nothing quoted under 385 sessions, differences by a two-proportion
z-test against the rest of the site.
"""
from bmm.sitemove._stats import MIN_SESSIONS, delta, index, num, numeric, rate, read_csv, text, two_prop, vs_rest
from bmm.util import log, safe_div

EXIT = "(exit)"
OTHER = "other pages"
START_PATTERN = r"(?:form_start|begin_checkout|add_to_cart|lead_form_open|start_|_start$|begin_|checkout_start|add_payment|add_shipping)"
REACH_TYPES = ("product", "pricing")


def _types(pages_csv):
    """page_path → page_type from site_pages; a page that was never read is typed from its URL."""
    from bmm.sitecrawl.parse import type_by_path
    df = read_csv(pages_csv)
    known = {}
    if len(df) and "page_path" in df:
        df = text(df, ["page_path", "page_type"])
        known = dict((p, t) for p, t in zip(df["page_path"], df["page_type"]) if t)
    cache = {}

    def of(path):
        if path == EXIT:
            return EXIT
        if path in known:
            return known[path]
        if path not in cache:
            cache[path] = type_by_path(path)
        return cache[path]
    return of, len(known)


# ───────────── flow ─────────────
def _depth_links(df, exact):
    """Rows (landing, step, frm, to, sessions, conversions) → {(landing, depth, frm, to): [sessions, conversions]}.

    In exact paths `step` IS the depth of the page a link leaves from. A reconstruction can number its steps loosely
    (a link may leave a page at a step where no link arrived at it); such a link is attached to the depth(s) at which
    the page was actually reached, in proportion to the sessions that arrived there, so no node is left without its
    onward flow and no session is counted twice."""
    out = {}
    for landing, g in df.groupby("landing", sort=True):
        have = {(landing, 1): float("inf")}
        for step, gs in g.groupby("step", sort=True):
            step = int(step)
            snap = dict(have)
            arrive = {}
            for frm, to, s, c in zip(gs["frm"], gs["to"], gs["sessions"], gs["conversions"]):
                if exact or (frm, step) in snap:
                    alloc = [(step, 1.0)]
                else:
                    cands = [(d, rem) for (p, d), rem in snap.items() if p == frm and d <= step and rem > 0]
                    if not cands:
                        alloc = [(step, 1.0)]
                    elif any(rem == float("inf") for _d, rem in cands):
                        alloc = [(max(d for d, rem in cands if rem == float("inf")), 1.0)]
                    else:
                        tot = sum(rem for _d, rem in cands)
                        alloc = [(d, rem / tot) for d, rem in cands]
                for d, w in alloc:
                    key = (landing, d, frm, to)
                    cur = out.setdefault(key, [0.0, 0.0])
                    cur[0] += s * w
                    cur[1] += c * w
                    if (frm, d) in have and have[(frm, d)] != float("inf"):
                        have[(frm, d)] = max(0.0, have[(frm, d)] - s * w)
                    if to != EXIT:
                        arrive[(to, d + 1)] = arrive.get((to, d + 1), 0.0) + s * w
            for k, v in arrive.items():
                have[k] = (have.get(k, 0.0) if have.get(k, 0.0) != float("inf") else 0.0) + v
    return out


def _converting_paths(dl, limit=10):
    """The routes that end in a key event: walk the links that carry conversions from each entry page; a route's
    conversions are the smallest count along it."""
    by_src = {}
    for (landing, d, frm, to), (s, c) in dl.items():
        if c > 0 and to != EXIT:
            by_src.setdefault((landing, d, frm), []).append((to, s, c))
    found = []

    def walk(landing, d, page, trail, conv):
        nxt = by_src.get((landing, d, page)) or []
        if not nxt or d > 7:
            if len(trail) > 1 and conv > 0:
                found.append((trail, conv))
            return
        for to, _s, c in nxt:
            walk(landing, d + 1, to, trail + [to], min(conv, c))
    for landing in sorted(set(k[0] for k in by_src)):
        if (landing, 1, landing) in by_src:
            walk(landing, 1, landing, [landing], float("inf"))
    agg = {}
    for trail, conv in found:
        agg[tuple(trail)] = agg.get(tuple(trail), 0.0) + conv
    total = sum(agg.values())
    rows = [{"path": list(k), "conversions": round(v, 1), "share": safe_div(v, total)} for k, v in agg.items() if round(v) > 0]
    rows.sort(key=lambda r: (-r["conversions"], r["path"]))
    return rows[:limit]


def _view(df, exact, top_n, max_depth):
    """One side, one naming (pages or page types) → the flow."""
    if not len(df):
        return None
    dl = _depth_links(df, exact)
    # totals that must reconcile with the stored rows
    total_links = sum(v[0] for v in dl.values())
    # entries
    entries = {}
    for (landing, d, frm, to), (s, c) in dl.items():
        e = entries.setdefault(landing, {"sessions": 0.0, "exits": 0.0, "next": {}, "conv_by_step": {}})
        if d == 1:
            e["sessions"] += s
            if to == EXIT:
                e["exits"] += s
            else:
                e["next"][to] = e["next"].get(to, 0.0) + s
    for landing, g in df.groupby("landing", sort=True):
        e = entries.setdefault(landing, {"sessions": 0.0, "exits": 0.0, "next": {}, "conv_by_step": {}})
        e["conversions"] = float(g.groupby("step")["conversions"].sum().max()) if len(g) else 0.0
    site_s = sum(e["sessions"] for e in entries.values())
    site_c = sum(e.get("conversions", 0.0) for e in entries.values())
    site_x = sum(e["exits"] for e in entries.values())
    entry_rows = []
    for landing, e in entries.items():
        if e["sessions"] <= 0:
            continue
        nxt = sorted(e["next"].items(), key=lambda kv: (-kv[1], kv[0]))
        entry_rows.append({
            "page": landing, "sessions": round(e["sessions"], 1), "share": safe_div(e["sessions"], site_s),
            "exit_rate": rate(e["exits"], e["sessions"]), "exit_vs_site": vs_rest(e["exits"], e["sessions"], site_x, site_s),
            "conversions": round(e.get("conversions", 0.0), 1), "key_rate": rate(e.get("conversions", 0.0), e["sessions"]),
            "key_vs_site": vs_rest(e.get("conversions", 0.0), e["sessions"], site_c, site_s),
            "top_next": nxt[0][0] if nxt else None, "top_next_share": safe_div(nxt[0][1], e["sessions"]) if nxt else None,
        })
    entry_rows.sort(key=lambda r: (-r["sessions"], r["page"]))

    # global links by depth
    gl = {}
    for (landing, d, frm, to), (s, c) in dl.items():
        cur = gl.setdefault((d, frm, to), [0.0, 0.0])
        cur[0] += s
        cur[1] += c
    depths = sorted(set(k[0] for k in gl))
    steps = []
    for d in depths:
        at = sum(v[0] for k, v in gl.items() if k[0] == d)
        ex = sum(v[0] for k, v in gl.items() if k[0] == d and k[2] == EXIT)
        steps.append({"depth": d, "sessions": round(at, 1), "exits": round(ex, 1), "onward": round(at - ex, 1), "exit_rate": rate(ex, at), "of_entries": safe_div(at, site_s)})

    # exits and loops
    exits, out_of = {}, {}
    for (d, frm, to), (s, c) in gl.items():
        out_of[frm] = out_of.get(frm, 0.0) + s
        if to == EXIT:
            exits[frm] = exits.get(frm, 0.0) + s
    total_exits = sum(exits.values())
    exit_rows = [{"page": p, "exits": round(v, 1), "share": safe_div(v, total_exits), "exit_rate": rate(v, out_of.get(p, 0.0)), "through": round(out_of.get(p, 0.0), 1)} for p, v in exits.items() if round(v) > 0]
    exit_rows.sort(key=lambda r: (-r["exits"], r["page"]))
    seen_at, loops = {}, 0.0
    for (landing, d, frm, to) in sorted(dl, key=lambda k: (k[0], k[1])):
        seen_at.setdefault((landing, frm), d)
    for (landing, d, frm, to), (s, c) in dl.items():
        if to == EXIT:
            continue
        if to == frm or seen_at.get((landing, to), 10 ** 6) <= d:
            loops += s

    # Sankey: top N pages per depth, the rest grouped; links leaving pages deeper than max_depth are counted, not drawn
    through = {}
    for (d, frm, to), (s, c) in gl.items():
        through[(d, frm)] = through.get((d, frm), 0.0) + s
    arrive = {}
    for (d, frm, to), (s, c) in gl.items():
        if to != EXIT:
            arrive[(d + 1, to)] = arrive.get((d + 1, to), 0.0) + s
    size = {}
    for k in set(list(through) + list(arrive)):
        size[k] = max(through.get(k, 0.0), arrive.get(k, 0.0))
    keep = set()
    for d in range(1, max_depth + 2):
        ranked = sorted([(v, k[1]) for k, v in size.items() if k[0] == d], key=lambda t: (-t[0], t[1]))
        keep.update((d, p) for _v, p in ranked[:top_n])
    name = lambda d, p: p if (d, p) in keep else OTHER
    sl, beyond = {}, 0.0
    for (d, frm, to), (s, c) in gl.items():
        if d > max_depth:
            beyond += s
            continue
        src = (d, name(d, frm))
        dst = (0, EXIT) if to == EXIT else (d + 1, name(d + 1, to))
        cur = sl.setdefault((src, dst), [0.0, 0.0])
        cur[0] += s
        cur[1] += c
    node_keys = sorted(set([k[0] for k in sl] + [k[1] for k in sl]), key=lambda k: (k[0] if k[0] else 99, k[1] == OTHER, k[1]))
    idx = dict((k, i) for i, k in enumerate(node_keys))
    node_in, node_out, node_conv = {}, {}, {}
    for (src, dst), (s, c) in sl.items():
        node_out[src] = node_out.get(src, 0.0) + s
        node_in[dst] = node_in.get(dst, 0.0) + s
        node_conv[dst] = node_conv.get(dst, 0.0) + c
    nodes = [{"id": "%d|%s" % k, "name": k[1], "depth": k[0], "sessions": round(max(node_in.get(k, 0.0), node_out.get(k, 0.0)), 1),
              "conversions": round(node_conv.get(k, 0.0), 1), "kind": "exit" if k[1] == EXIT else "other" if k[1] == OTHER else "page"} for k in node_keys]
    links = [{"source": idx[src], "target": idx[dst], "value": round(s, 2), "conversions": round(c, 2)} for (src, dst), (s, c) in sorted(sl.items(), key=lambda kv: (idx[kv[0][0]], idx[kv[0][1]])) if s > 0]
    return {
        "nodes": nodes, "links": links, "steps": steps, "entries": entry_rows[:40], "exits": exit_rows[:25], "before_key_event": _converting_paths(dl),
        "loops": {"sessions": round(loops, 1), "share": safe_div(loops, total_links)},
        "totals": {"entries": round(site_s, 1), "exits": round(total_exits, 1), "conversions": round(site_c, 1), "links": round(total_links, 2), "beyond": round(beyond, 2),
                   "entry_exit_rate": rate(site_x, site_s), "key_rate": rate(site_c, site_s)},
    }


def flow(inp):
    df = read_csv(inp.get("paths"))
    type_of, n_typed = _types(inp.get("pages"))
    top_n = max(3, min(12, int(inp.get("top_n") or 6)))
    max_depth = max(2, min(6, int(inp.get("max_depth") or 3)))
    gaps = []
    if not len(df):
        return {"source": None, "exact": False, "page": None, "type": None, "compare": None, "typed_pages": n_typed, "top_n": top_n, "max_depth": max_depth, "method": "", "gaps": []}
    df = numeric(text(df, ["side", "source", "landing_page", "from_page", "to_page"]), ["step", "sessions", "conversions"])
    df = df[(df["sessions"] > 0) & (df["from_page"] != "")]
    df["to_page"] = df["to_page"].where(df["to_page"] != "", EXIT)
    df["landing_page"] = df["landing_page"].where(df["landing_page"] != "", df["from_page"])
    now = df[df["side"] == "now"]
    sources = sorted(set(now["source"])) if len(now) else sorted(set(df["source"]))
    exact = bool(sources) and all(s == "bigquery" for s in sources)
    source = "bigquery" if exact else "reconstructed" if all(s != "bigquery" for s in sources) else "mixed"

    def shape(frame, by_type):
        if not len(frame):
            return frame
        f = frame.copy()
        if by_type:
            f["landing"] = f["landing_page"].map(type_of)
            f["frm"] = f["from_page"].map(type_of)
            f["to"] = f["to_page"].map(type_of)
        else:
            f["landing"], f["frm"], f["to"] = f["landing_page"], f["from_page"], f["to_page"]
        return f.groupby(["landing", "step", "frm", "to"], as_index=False, sort=True)[["sessions", "conversions"]].sum()

    out = {"source": source, "exact": exact, "typed_pages": n_typed, "top_n": top_n, "max_depth": max_depth}
    before = df[df["side"] == "before"]
    for key, by_type in (("page", False), ("type", True)):
        out[key] = _view(shape(now, by_type), exact, top_n, max_depth)
    cmp_view = _view(shape(before, False), exact, top_n, max_depth) if len(before) else None
    cur = out["page"]
    out["compare"] = None
    if cur:
        b = cmp_view["totals"] if cmp_view else None
        out["compare"] = {
            "entries": delta(cur["totals"]["entries"], b["entries"] if b else None),
            "conversions": delta(cur["totals"]["conversions"], b["conversions"] if b else None),
            "entry_exit_rate": delta(cur["totals"]["entry_exit_rate"]["value"], b["entry_exit_rate"]["value"] if b else None),
            "key_rate": delta(cur["totals"]["key_rate"]["value"], b["key_rate"]["value"] if b else None),
        }
    if not n_typed:
        gaps.append("The site's pages have not been read yet, so page types in the flow come from URL patterns alone. Use “Read the site” for types from the pages themselves.")
    out["method"] = (
        ("Exact session paths from the GA4 BigQuery export. " if exact else
         "Page-to-page steps RECONSTRUCTED from GA4 aggregates (landing pages, page views and referrer counts) — an approximation of how sessions moved, not observed paths. ")
        + "A node is a page at its depth in the visit (entry = depth 1); the %d busiest pages of each depth are drawn and the rest are grouped as “%s”. " % (top_n, OTHER)
        + "Links leaving pages deeper than depth %d are counted but not drawn. " % max_depth
        + ("" if exact else "Where the reconstruction numbers a step loosely, the link is attached to the depth at which its page was reached, in proportion to the sessions that arrived there. ")
        + "Key-event sessions of an entry page are the largest per-step total of converting sessions on its paths. A route to a key event carries the smallest converting count along it. "
        + "Rates are quoted from %d sessions upwards, with Wilson 95%% intervals; a page differs from the site when a two-proportion z-test against the rest of the site gives p < 0.05." % MIN_SESSIONS
    )
    out["gaps"] = gaps
    return out


# ───────────── behaviour ─────────────
_METRICS = ["sessions", "engaged_sessions", "users", "new_users", "views", "key_events", "engagement_seconds"]


def _profile(g, site, before=None):
    """One group's engagement profile against the site totals."""
    s, e, k = num(g.get("sessions")), num(g.get("engaged_sessions")), num(g.get("key_events"))
    row = {
        "sessions": s, "share": safe_div(s, site["sessions"]),
        "engaged_rate": rate(e, s), "key_event_rate": rate(k, s),
        "engagement_time": safe_div(g.get("engagement_seconds"), s) if s >= MIN_SESSIONS else None,
        "pages_per_session": safe_div(g.get("views"), s) if s >= MIN_SESSIONS else None,
        "key_events": k,
        "engaged_vs_site": vs_rest(e, s, site["engaged_sessions"], site["sessions"]),
        "key_vs_site": vs_rest(k, s, site["key_events"], site["sessions"]),
        "engaged_index": index(e, s, site["engaged_sessions"], site["sessions"]),
        "key_index": index(k, s, site["key_events"], site["sessions"]),
    }
    if before is not None:
        bs = num(before.get("sessions"))
        row["sessions_change"] = delta(s, bs if bs > 0 else None)["change"]
        row["engaged_rate_before"] = rate(before.get("engaged_sessions"), bs)["value"]
        row["key_event_rate_before"] = rate(before.get("key_events"), bs)["value"]
    return row


def _groups(now, before, col, site, limit=None):
    rows = []
    if not len(now):
        return rows
    a = now.groupby(col, sort=True)[_METRICS].sum()
    b = before.groupby(col, sort=True)[_METRICS].sum() if len(before) else None
    for key, g in a.iterrows():
        prev = b.loc[key].to_dict() if b is not None and key in b.index else {}
        r = _profile(g.to_dict(), site, prev)
        r["key"] = str(key)
        r["label"] = str(key) if str(key) else "(not set)"
        rows.append(r)
    rows.sort(key=lambda r: (-r["sessions"], r["key"]))
    return rows[:limit] if limit else rows


def _totals(frame):
    t = dict((m, float(frame[m].sum()) if len(frame) else 0.0) for m in _METRICS)
    return t


def _headline(t):
    s = t["sessions"]
    return {"sessions": s if s > 0 else None, "users": t["users"] if t["users"] > 0 else None, "engaged_rate": safe_div(t["engaged_sessions"], s),
            "engagement_time": safe_div(t["engagement_seconds"], s), "pages_per_session": safe_div(t["views"], s), "key_event_rate": safe_div(min(t["key_events"], s), s),
            "key_events": t["key_events"] if s > 0 else None}


def behaviour(inp):
    df = read_csv(inp.get("rows"))
    type_of, n_typed = _types(inp.get("pages"))
    gaps = []
    df = numeric(text(df, ["side", "channel", "device", "landing_page"]), _METRICS)
    now, before = df[df["side"] == "now"], df[df["side"] == "before"]
    site, site_b = _totals(now), _totals(before)
    hn, hb = _headline(site), _headline(site_b)
    has_before = site_b["sessions"] > 0
    totals = dict((k, delta(hn[k], hb[k] if has_before else None)) for k in hn)
    out = {"site": {"now": site, "before": site_b if has_before else None}, "totals": totals, "min_sessions": MIN_SESSIONS,
           "users_note": "Users are GA4's daily users added up over the period: a person who visits on two days is counted twice, so this is an upper bound."}
    if site["sessions"] <= 0:
        out.update({"by_channel": [], "by_device": [], "by_landing_type": [], "by_new_returning": [], "landings": [], "heatmap": {"available": False, "cells": [], "note": "", "days": 0},
                    "returning_share": delta(None, None), "method": "", "gaps": gaps})
        return out
    out["by_channel"] = _groups(now, before, "channel", site)
    out["by_device"] = _groups(now, before, "device", site)
    now = now.assign(landing_type=now["landing_page"].map(type_of))
    before = before.assign(landing_type=before["landing_page"].map(type_of)) if len(before) else before.assign(landing_type="")
    out["by_landing_type"] = _groups(now, before, "landing_type", site)
    lands = _groups(now, before, "landing_page", site, limit=40)
    for r in lands:
        r["page_type"] = type_of(r["key"])
    out["landings"] = lands

    # new vs returning (ga4_demo, month grain)
    nr = read_csv(inp.get("new_returning"))
    out["by_new_returning"] = []
    out["returning_share"] = delta(None, None)
    if len(nr):
        nr = numeric(text(nr, ["side", "val"]), _METRICS)
        nn, nb = nr[nr["side"] == "now"], nr[nr["side"] == "before"]
        tot = _totals(nn)
        if tot["sessions"] > 0:
            rows = _groups(nn, nb, "val", tot)
            out["by_new_returning"] = rows

            def ret(frame):
                t = float(frame["sessions"].sum()) if len(frame) else 0.0
                r_ = float(frame.loc[frame["val"].str.lower().str.contains("return"), "sessions"].sum()) if len(frame) else 0.0
                return safe_div(r_, t)
            out["returning_share"] = delta(ret(nn), ret(nb) if len(nb) else None)
    if not out["by_new_returning"]:
        gaps.append("New against returning visitors is not available: no GA4 breakdown by “new / established” is stored for these months. It arrives with the audience breakdowns in Refresh data.")

    # hour × weekday
    hr = read_csv(inp.get("hourly"))
    heat = {"available": False, "cells": [], "note": "", "days": 0}
    if len(hr):
        hr = numeric(hr, ["dow", "hour", "sessions", "engaged_sessions", "key_events", "days"])
        hr = hr[hr["sessions"] > 0]
        if len(hr):
            names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
            heat["cells"] = [{"row": names[int(d) % 7], "col": "%02d" % int(h), "value": float(s), "engaged_rate": safe_div(e, s)} for d, h, s, e in zip(hr["dow"], hr["hour"], hr["sessions"], hr["engaged_sessions"])]
            heat["available"] = True
            heat["days"] = int(hr["days"].max()) if "days" in hr else 0
            heat["note"] = "Hourly rows exist for %d day(s) of the period; the heatmap shows those days only." % heat["days"]
    if not heat["available"]:
        gaps.append("No hour-by-hour GA4 rows fall in this period, so the hour × weekday heatmap cannot be drawn. GA4 is stored by the hour for the most recent seven days only; pick a period that includes them.")
    out["heatmap"] = heat
    if not n_typed:
        gaps.append("Landing-page types come from URL patterns alone until the site has been read (“Read the site”).")
    out["method"] = (
        "Sessions, engaged sessions, views, engagement time and key events are summed from the stored GA4 day rows for the period. "
        "Engaged-session rate = engaged sessions ÷ sessions; key-event rate = key events ÷ sessions, with key events capped at one per session for the interval. "
        "A rate, engagement time or pages per session is quoted only from %d sessions (the sample that gives ±5 points at 95%%); below that the row says “too little data”. "
        "Intervals are Wilson 95%%. A group is above or below the site when a two-proportion z-test against the rest of the site gives p < 0.05; otherwise the difference is not significant. "
        "The index is the group's rate ÷ the site's rate × 100." % MIN_SESSIONS
    )
    out["gaps"] = gaps
    return out


# ───────────── the site funnel ─────────────
_PURCHASE_KEY = r"(?:purchase|order|transaction|checkout_complete)"
_LEAD_KEY = r"(?:lead|form|submit|sign_?up|register|enquir|inquir|contact|book|quote)"


def _start_event(ev, start_re):
    """The ONE start event the funnel counts. Start events are steps of the same journey (add to cart, begin checkout,
    add shipping, add payment), so adding them up counts one visitor several times. The start that belongs to the key
    event is used: begin_checkout (else add_to_cart) before a purchase, form_start before a lead; otherwise the most
    frequent start event. Returns (name or None, all start event names)."""
    import re
    if not len(ev):
        return None, []
    now = ev[ev["side"] == "now"]
    counts = now[now["event_name"].str.contains(start_re, flags=re.I, regex=True)].groupby("event_name")["count"].sum()
    counts = counts[counts > 0]
    names = sorted(counts.index)
    if not names:
        return None, []
    keys = []
    if "is_key" in now.columns:
        keys = sorted(set(now.loc[now["is_key"].astype(str).str.lower().isin(["true", "t", "1"]), "event_name"]))
    prefer = []
    if any(re.search(_PURCHASE_KEY, k, re.I) for k in keys):
        prefer += ["begin_checkout", "checkout_start", "add_to_cart"]
    if any(re.search(_LEAD_KEY, k, re.I) for k in keys):
        prefer += ["form_start", "lead_form_open"]
    for p in prefer:
        if p in counts.index:
            return p, names
    return str(counts.sort_values(ascending=False).index[0]), names


def _funnel_side(rows, pv, ev, type_of, start_event):
    s = float(rows["sessions"].sum()) if len(rows) else 0.0
    e = float(rows["engaged_sessions"].sum()) if len(rows) else 0.0
    k = float(rows["key_events"].sum()) if len(rows) else 0.0
    reach_low = reach_high = None
    if len(pv):
        m = pv[pv["page_path"].map(type_of).isin(REACH_TYPES)]
        if len(m):
            per_page = m.groupby("page_path")["sessions"].sum()
            reach_low = float(min(per_page.max(), s))
            reach_high = float(min(per_page.sum(), s))
    started = None
    if len(ev) and start_event:
        st = ev[ev["event_name"] == start_event]
        if len(st):
            started = float(st["count"].sum())
    return {"sessions": s, "engaged": e, "reached_low": reach_low, "reached_high": reach_high, "started": started, "key_events": k}


def _funnel_steps(now, before, start_event=None, others=()):
    def step(key, label, n, b, basis="observed", note="", low=None, high=None):
        return {"key": key, "label": label, "now": n, "before": b, "change": delta(n, b)["change"], "basis": basis, "note": note, "low": low, "high": high}
    b = before or {}
    steps = [
        step("sessions", "Sessions", now["sessions"] or None, b.get("sessions") or None),
        step("engaged", "Engaged sessions", now["engaged"] if now["sessions"] else None, b.get("engaged") if b.get("sessions") else None),
        step("reached", "Reached a product or pricing page", now["reached_low"], b.get("reached_low"), "estimated",
             "GA4 counts sessions per page, and one session can view several of these pages. The figure is the busiest single product or pricing page (a floor); the range runs up to the sum over all of them.",
             now["reached_low"], now["reached_high"]),
        step("started", "Started a key action", now["started"], b.get("started"), "estimated",
             ("Counted from one start event, %s, as events: a session can fire it more than once.%s" % (start_event, (" Other start events recorded (%s) are steps of the same journey or belong to a different action, so they are not added in." % ", ".join(others)) if others else ""))
             if start_event else "No start event is recorded."),
        step("key_event", "Key events", now["key_events"] if now["sessions"] else None, b.get("key_events") if b.get("sessions") else None, "observed",
             "Key events are events, not sessions, and include actions that need no start event (a call or a WhatsApp click)."),
    ]
    prev = None
    for st in steps:
        st["of_sessions"] = safe_div(st["now"], now["sessions"])
        st["of_previous"] = safe_div(st["now"], prev) if prev is not None else None
        st["drop"] = (prev - st["now"]) if prev is not None and st["now"] is not None else None
        if st["now"] is not None:
            prev = st["now"]
    return steps


def funnel(inp):
    rows = read_csv(inp.get("rows"))
    pv = read_csv(inp.get("page_views"))
    ev = read_csv(inp.get("events"))
    type_of, n_typed = _types(inp.get("pages"))
    start_re = inp.get("start_pattern") or START_PATTERN
    rows = numeric(text(rows, ["side", "channel"]), ["sessions", "engaged_sessions", "key_events"])
    pv = numeric(text(pv, ["side", "channel", "page_path"]), ["sessions", "views"])
    ev = numeric(text(ev, ["side", "channel", "event_name"]), ["count"])
    gaps = []
    start_event, names = _start_event(ev, start_re)
    others = [x for x in names if x != start_event]

    def side(name, channel=None):
        f = lambda d: d[(d["side"] == name) & ((d["channel"] == channel) if channel is not None else True)]
        return _funnel_side(f(rows), f(pv), f(ev), type_of, start_event)
    now, before = side("now"), side("before")
    has_before = before["sessions"] > 0
    if now["sessions"] <= 0:
        return {"steps": [], "by_channel": [], "method": "", "gaps": gaps, "start_events": []}
    steps = _funnel_steps(now, before if has_before else None, start_event, others)
    by_channel = []
    for ch in sorted(set(rows.loc[rows["side"] == "now", "channel"])):
        n = side("now", ch)
        if n["sessions"] <= 0:
            continue
        by_channel.append({
            "channel": ch or "(not set)", "sessions": n["sessions"], "engaged": n["engaged"], "reached": n["reached_low"], "started": n["started"], "key_events": n["key_events"],
            "engaged_rate": rate(n["engaged"], n["sessions"]), "reached_rate": rate(n["reached_low"], n["sessions"]) if n["reached_low"] is not None else None,
            "started_rate": rate(n["started"], n["sessions"]) if n["started"] is not None else None, "key_event_rate": rate(n["key_events"], n["sessions"]),
        })
    by_channel.sort(key=lambda r: -r["sessions"])
    if now["reached_low"] is None:
        gaps.append("No page of the site is typed as a product or pricing page%s, so the “reached a product or pricing page” step is empty." % ("" if n_typed else " (the site has not been read yet — use “Read the site”)"))
    if now["started"] is None:
        gaps.append("No start event (form_start, add_to_cart, begin_checkout or similar) is recorded in GA4 for this period, so the “started a key action” step is empty. Track a start event to see where forms are abandoned.")
    return {"steps": steps, "by_channel": by_channel, "start_events": [start_event] if start_event else [], "other_start_events": others, "gaps": gaps,
            "method": ("Five steps from stored GA4 rows. Sessions, engaged sessions and key events are observed sums. “Reached a product or pricing page” uses the page types of the site's pages: "
                       "it is the busiest single page of those types (a floor) with the sum over all of them as the upper end, because GA4 page rows cannot be de-duplicated across pages. "
                       "“Started a key action” counts one start event%s — the one that leads to the key event — not the sum of every start event, which would count one visitor at each checkout step. A step can exceed the one before it where the two are counted in different units; the note on the step says so. "
                       "Channel rates are quoted from %d sessions, with Wilson 95%% intervals." % ((" (" + start_event + ")") if start_event else "", MIN_SESSIONS))}


# ───────────── paid against organic ─────────────
_GROUP_LABEL = {"paid": "Paid campaigns", "organic_search": "Organic search", "direct": "Direct", "other": "Other channels"}


def paid_vs_organic(inp):
    df = read_csv(inp.get("rows"))
    camp = read_csv(inp.get("campaigns"))
    df = numeric(text(df, ["side", "grp"]), _METRICS)
    camp = numeric(text(camp, ["side", "platform", "campaign", "match"]), _METRICS)
    gaps = []
    now, before = df[df["side"] == "now"], df[df["side"] == "before"]
    site = _totals(now)
    if site["sessions"] <= 0:
        return {"groups": [], "contrasts": [], "campaigns": [], "method": "", "gaps": gaps}
    groups = _groups(now, before, "grp", site)
    for g in groups:
        g["label"] = _GROUP_LABEL.get(g["key"], g["key"])
    order = ["paid", "organic_search", "direct", "other"]
    groups.sort(key=lambda g: order.index(g["key"]) if g["key"] in order else 9)
    tot = dict((g["key"], now[now["grp"] == g["key"]][_METRICS].sum().to_dict()) for g in groups)
    contrasts = []
    if "paid" in tot:
        for other in ("organic_search", "direct"):
            if other not in tot:
                continue
            a, b = tot["paid"], tot[other]
            contrasts.append({
                "against": other, "label": "Paid against %s" % _GROUP_LABEL[other].lower(),
                "engaged_rate": two_prop(a["engaged_sessions"], a["sessions"], b["engaged_sessions"], b["sessions"]),
                "key_event_rate": two_prop(a["key_events"], a["sessions"], b["key_events"], b["sessions"]),
                "engagement_time": delta(safe_div(a["engagement_seconds"], a["sessions"]), safe_div(b["engagement_seconds"], b["sessions"])),
                "pages_per_session": delta(safe_div(a["views"], a["sessions"]), safe_div(b["views"], b["sessions"])),
            })
    else:
        gaps.append("No paid sessions are stored in GA4 for this period, so paid visitors cannot be compared with organic ones.")
    base = tot.get("organic_search") or tot.get("direct")
    base_name = "organic search" if "organic_search" in tot else "direct" if "direct" in tot else None
    rows = []
    cn, cb = camp[camp["side"] == "now"], camp[camp["side"] == "before"]
    if len(cn):
        a = cn.groupby(["platform", "campaign"], sort=True)[_METRICS].sum()
        bprev = cb.groupby(["platform", "campaign"], sort=True)[_METRICS].sum() if len(cb) else None
        match = cn.groupby(["platform", "campaign"])["match"].first()
        for key, g in a.iterrows():
            g = g.to_dict()
            if g["sessions"] <= 0:
                continue
            prev = bprev.loc[key].to_dict() if bprev is not None and key in bprev.index else {}
            r = _profile(g, site, prev)
            r.update({"platform": key[0], "campaign": key[1] or "(paid traffic not tied to a campaign)", "match": match.get(key, ""), "key": "%s|%s" % key})
            if base:
                r["engaged_vs_base"] = two_prop(g["engaged_sessions"], g["sessions"], base["engaged_sessions"], base["sessions"])
                r["key_vs_base"] = two_prop(g["key_events"], g["sessions"], base["key_events"], base["sessions"])
            rows.append(r)
        rows.sort(key=lambda r: -r["sessions"])
    elif "paid" in tot:
        gaps.append("GA4 sessions are not matched to platform campaigns for this period (the features stage builds that match), so paid behaviour is shown in total only.")
    log("paid vs organic: %d groups, %d campaigns" % (len(groups), len(rows)))
    return {"groups": groups, "contrasts": contrasts, "campaigns": rows[:60], "baseline": base_name, "gaps": gaps,
            "method": ("GA4 sessions are grouped by channel: paid (paid search, paid social, display, video, cross-network, shopping or a paid medium), organic search, direct and everything else. "
                       "Per-campaign rows come from GA4 sessions already matched to platform campaigns by the features stage. A paid group or campaign is compared with %s by a two-proportion z-test "
                       "(95%% interval of the difference; “not significant” when it crosses zero); nothing is compared under %d sessions on either side." % (base_name or "organic search", MIN_SESSIONS))}


COMMANDS = {"sitemove_flow": flow, "sitemove_behaviour": behaviour, "sitemove_funnel": funnel, "sitemove_paid_vs_organic": paid_vs_organic}
