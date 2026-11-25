"""Charts for the reports, drawn with matplotlib from the agents' COMPUTED tables (nothing is recomputed here).
Each function returns the PNG path, or None when the table it needs is empty — a chart is never drawn from nothing."""
import os

C = ["#7c3aed", "#ec4899", "#06b6d4", "#f59e0b", "#10b981", "#3b82f6", "#f43f5e", "#84cc16"]


def _plt():
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    plt.rcParams.update({"font.size": 9, "axes.spines.top": False, "axes.spines.right": False, "axes.grid": True, "grid.alpha": 0.25, "axes.titleweight": "bold", "axes.titlesize": 11, "figure.dpi": 150})
    return plt


def _save(plt, fig, d, name):
    p = os.path.join(d, name + ".png")
    fig.tight_layout()
    fig.savefig(p, dpi=150)
    plt.close(fig)
    return p


def _rows(v):
    return [x for x in (v or []) if isinstance(x, dict)] if isinstance(v, list) else []


def _num(v):
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def _g(d, *ks):
    for k in ks:
        if not isinstance(d, dict):
            return None
        d = d.get(k)
    return d


def past(o, d):
    rows = [r for r in _rows(o.get("monthly")) if _num(r.get("clicks")) is not None]
    if len(rows) < 2:
        return None
    plt = _plt()
    fig, ax = plt.subplots(figsize=(7.2, 3))
    x = [str(r.get("month")) for r in rows]
    ax.plot(x, [r["clicks"] for r in rows], color=C[0], lw=2, label="Clicks (Search Console)")
    if any(_num(r.get("sessions")) for r in rows):
        ax.plot(x, [_num(r.get("sessions")) or 0 for r in rows], color=C[2], lw=2, label="Organic sessions (GA4)")
    ax.set_title("Organic clicks and sessions by month")
    ax.tick_params(axis="x", rotation=45)
    ax.legend(frameon=False)
    return _save(plt, fig, d, "past")


def forecast(o, d):
    rows = [r for r in _rows(o.get("monthly")) if _num(r.get("expected")) is not None]
    if not rows:
        return None
    key = o.get("primary_series") or "clicks"
    hist = [h for h in _rows(o.get("history")) if _num(h.get(key)) is not None and h.get("complete")][-14:]
    plt = _plt()
    fig, ax = plt.subplots(figsize=(7.2, 3.2))
    hx = [str(h["month"]) for h in hist]
    fx = [str(r["month"]) for r in rows]
    if hist:
        ax.plot(hx, [h[key] for h in hist], color="#64748b", lw=2, label="Actual")
    ax.fill_between(fx, [r["low"] for r in rows], [r["high"] for r in rows], color=C[0], alpha=0.18, label="Campaign case: low–high")
    ax.plot(fx, [r["baseline"] for r in rows], color=C[3], lw=2, ls="--", label="Baseline (no campaign)")
    ax.plot(fx, [r["expected"] for r in rows], color=C[0], lw=2.2, label="Campaign case: expected")
    ax.set_title("Forecast — organic %s by month" % str(key).replace("_", " "))
    ax.tick_params(axis="x", rotation=45)
    ax.legend(frameon=False, fontsize=8)
    return _save(plt, fig, d, "forecast")


def _hbar(d, name, title, labels, values, color=C[0], pct=False, xlabel=""):
    if not labels:
        return None
    plt = _plt()
    fig, ax = plt.subplots(figsize=(7.2, max(2.2, 0.34 * len(labels) + 1)))
    ax.barh(labels[::-1], values[::-1], color=color)
    ax.set_title(title)
    if pct:
        ax.xaxis.set_major_formatter(plt.FuncFormatter(lambda v, _: "%.0f%%" % (v * 100)))
    if xlabel:
        ax.set_xlabel(xlabel)
    return _save(plt, fig, d, name)


def competitors(o, d):
    rows = [r for r in _rows(_g(o, "sov", "overall")) if _num(r.get("sov")) is not None][:10]
    if not rows:
        return None
    plt = _plt()
    fig, ax = plt.subplots(figsize=(7.2, max(2.2, 0.34 * len(rows) + 1)))
    rows = rows[::-1]
    ax.barh([str(r.get("domain")) for r in rows], [r["sov"] for r in rows], color=[C[0] if r.get("is_brand") else "#94a3b8" for r in rows])
    ax.xaxis.set_major_formatter(plt.FuncFormatter(lambda v, _: "%.0f%%" % (v * 100)))
    ax.set_title("Share of voice (estimate) — brand highlighted")
    return _save(plt, fig, d, "competitors")


def keywords(o, d):
    rows = [r for r in _rows(o.get("mix")) if _num(r.get("count"))]
    return _hbar(d, "keywords", "Keyword portfolio by type", [str(r.get("kw_type")) for r in rows], [r["count"] for r in rows], C[4], xlabel="keywords")


def analyser(o, d):
    w = o.get("windows") if isinstance(o.get("windows"), dict) else {}
    c30, c60 = _g(w, "30", "counts"), _g(w, "60", "counts")
    if not isinstance(c30, dict) and not isinstance(c60, dict):
        return None
    plt = _plt()
    fig, ax = plt.subplots(figsize=(7.2, 2.8))
    cats = ["winning", "lost", "retention", "ai"]
    for i, (c, lab) in enumerate(((c30, "30 days"), (c60, "60 days"))):
        if isinstance(c, dict):
            ax.bar([j + (i - 0.5) * 0.38 for j in range(len(cats))], [_num(c.get(k)) or 0 for k in cats], width=0.36, color=C[i * 2], label=lab)
    ax.set_xticks(range(len(cats)))
    ax.set_xticklabels(["Winning", "Lost", "Retention", "AI"])
    ax.set_title("Keyword status board — 30-day and 60-day windows")
    ax.legend(frameon=False)
    return _save(plt, fig, d, "analyser")


def technical(o, d):
    rows = [r for r in _rows(o.get("areas")) if _num(r.get("score")) is not None]
    return _hbar(d, "technical", "Technical health by area (score out of 100)", [str(r.get("area")) for r in rows], [r["score"] for r in rows], C[5])


def backlinks(o, d):
    rows = [r for r in _rows(_g(o, "brand", "new_lost_monthly")) if r.get("month")][-12:]
    if not rows:
        return None
    plt = _plt()
    fig, ax = plt.subplots(figsize=(7.2, 2.8))
    x = [str(r["month"]) for r in rows]
    ax.bar(x, [_num(r.get("new")) or 0 for r in rows], color=C[4], label="New referring domains")
    ax.bar(x, [-(_num(r.get("lost")) or 0) for r in rows], color=C[6], label="Lost")
    ax.set_title("Referring domains gained and lost by month (estimate)")
    ax.tick_params(axis="x", rotation=45)
    ax.legend(frameon=False)
    return _save(plt, fig, d, "backlinks")


def ai(o, d):
    rows = [r for r in _rows(o.get("engines")) if _num(r.get("mention_rate")) is not None or _num(r.get("citation_rate")) is not None]
    if not rows:
        return None
    plt = _plt()
    fig, ax = plt.subplots(figsize=(7.2, 2.8))
    x = range(len(rows))
    ax.bar([i - 0.19 for i in x], [_num(r.get("mention_rate")) or 0 for r in rows], width=0.36, color=C[0], label="Mention rate")
    ax.bar([i + 0.19 for i in x], [_num(r.get("citation_rate")) or 0 for r in rows], width=0.36, color=C[2], label="Citation rate")
    ax.set_xticks(list(x))
    ax.set_xticklabels(["%s\n(n=%s)" % (r.get("engine"), r.get("runs")) for r in rows], fontsize=7)
    ax.yaxis.set_major_formatter(plt.FuncFormatter(lambda v, _: "%.0f%%" % (v * 100)))
    ax.set_title("AI visibility by engine — rates over n runs")
    ax.legend(frameon=False)
    return _save(plt, fig, d, "ai")


def local(o, d):
    rows = [r for r in _rows(o.get("locations")) if _num(r.get("score")) is not None][:12]
    return _hbar(d, "local", "Location scorecard (score out of 100)", [str(r.get("location")) for r in rows], [r["score"] for r in rows], C[3])


def sales(o, d):
    agg = {}
    for r in _rows(o.get("table")):
        k = _num(r.get("key_events"))
        if k:
            agg[str(r.get("cluster"))] = agg.get(str(r.get("cluster")), 0) + k
    top = sorted(agg.items(), key=lambda kv: -kv[1])[:10]
    return _hbar(d, "sales", "Organic key events by cluster", [k for k, _ in top], [v for _, v in top], C[1])


def architect(o, d):
    rows = [r for r in _rows(o.get("months")) if r.get("month")]
    if not rows:
        return None
    plt = _plt()
    fig, ax = plt.subplots(figsize=(7.2, 3))
    x = [str(r["month"]) for r in rows]
    bottom = [0.0] * len(rows)
    for i, owner in enumerate(["developer", "writer", "seo", "pr", "designer"]):
        vals = [_num(_g(r, "by_owner", owner)) or 0 for r in rows]
        if any(vals):
            ax.bar(x, vals, bottom=bottom, color=C[i], label=owner)
            bottom = [b + v for b, v in zip(bottom, vals)]
    cap = _num(rows[0].get("capacity_hours"))
    if cap is not None:
        ax.axhline(cap, color="#0f172a", ls="--", lw=1, label="Developer hours in the brief")
    ax.set_title("Work plan — hours by month and owner")
    ax.set_ylabel("hours")
    ax.legend(frameon=False, fontsize=8, ncol=3)
    return _save(plt, fig, d, "architect")


CHARTS = {"past": past, "forecast": forecast, "competitors": competitors, "keywords": keywords, "analyser": analyser, "technical": technical, "backlinks": backlinks, "ai": ai, "local": local, "sales": sales, "architect": architect}


def draw(agent, output, d):
    fn = CHARTS.get(agent)
    if not fn or not isinstance(output, dict):
        return None
    try:
        return fn(output, d)
    except Exception:
        return None
