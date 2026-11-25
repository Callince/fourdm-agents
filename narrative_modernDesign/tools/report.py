"""Scorecard report: a designed .docx (python-docx) or a print HTML page that Chrome turns into a .pdf.

Reads one JSON document on stdin: the scorecard's metadata, the analysis for the chosen slice (filters),
the written reading for that slice if there is one, the sections to include and the top mentions.
Charts are drawn once with matplotlib, in the app's palette, and used by both formats. Writes the file
named in "out" and prints {"ok": true}.
"""
import base64
import io
import json
import math
import sys
import warnings
from datetime import datetime

warnings.filterwarnings("ignore")
import matplotlib  # noqa: E402

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
from matplotlib.colors import LinearSegmentedColormap  # noqa: E402

INK, INK2, HAIR, ACCENT, PAPER = "#1B1B2F", "#57556B", "#E4E1DA", "#2340C9", "#FBF7F1"
POS, NEG, MID = "#2a78d6", "#e34948", "#c9c6d3"
CAT = ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#008300", "#6250d6", "#e34948"]
CH = {"news": "News", "pr": "PR & press releases", "official": "Official", "blogs": "Blogs", "websites": "Websites", "forums": "Forums & reviews", "owned site": "Own website",
      "owned social": "Own social accounts", "reviews": "Reviews & ratings", "messages": "Messages to the brand", "social": "Social posts", "comments": "Comments", "video": "Video", "reddit": "Reddit", "quora": "Quora", "search": "Search", "paid": "Paid ads",
      "ai": "AI answers", "podcast": "Podcasts & audio"}
PL = {"youtube": "YouTube", "reddit": "Reddit", "instagram": "Instagram", "facebook": "Facebook", "google": "Google web results", "quora": "Quora", "bluesky": "Bluesky", "mastodon": "Mastodon",
      "web news": "News sites", "pr": "Press releases", "websites": "Websites"}
LANGS = {"en": "English", "hi": "Hindi", "ta": "Tamil", "te": "Telugu", "kn": "Kannada", "ml": "Malayalam", "mr": "Marathi", "bn": "Bengali", "gu": "Gujarati", "pa": "Punjabi", "ur": "Urdu"}
TITLES = {"score": "The score", "findings": "What the numbers say", "share_of_voice": "Share of voice", "channels": "Every channel", "time": "Over time", "narratives": "Narratives",
          "audience": "Audience, places and language", "drivers": "What drives negativity", "correlations": "Correlations", "crosstabs": "Crosstabs", "ai": "AI answer engines",
          "search": "Google's results page", "words": "Words and hashtags", "outlets": "Outlets and voices"}

plt.rcParams.update({"font.family": ["Inter", "Helvetica Neue", "Arial", "DejaVu Sans"], "font.size": 9, "axes.edgecolor": HAIR, "axes.labelcolor": INK2, "xtick.color": INK2, "ytick.color": INK2,
                     "axes.spines.top": False, "axes.spines.right": False, "axes.grid": True, "grid.color": "#EEEBE4", "grid.linewidth": 0.6, "axes.axisbelow": True, "text.color": INK,
                     "figure.dpi": 100, "savefig.dpi": 200, "savefig.bbox": "tight", "savefig.pad_inches": 0.08})


def pct(x):
    return "–" if x is None else f"{round(100 * x)}%"


def sgn(x, d=2):
    return "–" if x is None else ("+" if x > 0 else "") + f"{x:.{d}f}"


def cap(s):
    s = str(s or "")
    return s[:1].upper() + s[1:]


def lab(dim, v):
    if dim == "channel":
        return CH.get(v, cap(v))
    if dim == "platform":
        return PL.get(v, v)
    if dim == "lang":
        return LANGS.get(v, v)
    return cap(v)


def png(fig):
    b = io.BytesIO()
    fig.savefig(b, format="png", facecolor="white")
    plt.close(fig)
    return b.getvalue()


def tone_color(v):
    if v is None:
        return MID
    return POS if v > 0.15 else NEG if v < -0.15 else MID


# ---------- charts
def ch_score(S, prob):
    comps = S["components"]
    col = NEG if prob else POS
    fig, b = plt.subplots(figsize=(7.2, 0.36 * len(comps) + 0.7))
    names = [f"{c['name']} ({round(100 * c['weight'])}%)" for c in comps][::-1]
    vals = [c["value"] if c["value"] is not None else 0 for c in comps][::-1]
    bars = b.barh(names, vals, color=[col if c["value"] is not None else MID for c in comps][::-1], height=0.55)
    for r, c in zip(bars, comps[::-1]):
        b.text(r.get_width() + 1.5, r.get_y() + r.get_height() / 2, "n/a" if c["value"] is None else f"{round(c['value'])}", va="center", fontsize=8, color=INK)
    b.set_xlim(0, 108)
    b.grid(axis="y", visible=False)
    b.set_xlabel("Component score, 0 to 100 (weight in brackets)")
    return png(fig)


def ch_tone(T):
    fig, ax = plt.subplots(figsize=(7.2, 0.7))
    left = 0
    for k, c in [("positive", POS), ("neutral", MID), ("negative", NEG)]:
        v = float(str(T[k]).rstrip("%")) / 100 if isinstance(T[k], str) else T[k]
        ax.barh([0], [v], left=left, color=c, height=0.6, edgecolor="white", linewidth=2)
        if v > 0.11:
            ax.text(left + v / 2, 0, f"{cap(k)} {round(100 * v)}%", ha="center", va="center", fontsize=8, color="white" if k != "neutral" else INK)
        left += v
    ax.set_xlim(0, 1)
    ax.axis("off")
    return png(fig)


def ch_hbars(rows, label, value="share", color_by_tone=True, title=None, fmt=pct, max_rows=10):
    rows = rows[:max_rows]
    if not rows:
        return None
    fig, ax = plt.subplots(figsize=(7.2, 0.32 * len(rows) + 0.6))
    names = [label(r["key"]) for r in rows][::-1]
    vals = [r[value] or 0 for r in rows][::-1]
    cols = [tone_color(r.get("net")) if color_by_tone else ACCENT for r in rows][::-1]
    bars = ax.barh(names, vals, color=cols, height=0.6)
    mx = max(vals) if vals else 1
    for r, v, row in zip(bars, vals, rows[::-1]):
        ax.text(r.get_width() + mx * 0.01, r.get_y() + r.get_height() / 2, f"{fmt(v)}" + (f"  · net {sgn(row.get('net'))}" if color_by_tone else ""), va="center", fontsize=7.5, color=INK)
    ax.set_xlim(0, mx * 1.32)
    ax.grid(axis="y", visible=False)
    ax.xaxis.set_major_formatter(matplotlib.ticker.FuncFormatter(lambda x, _: fmt(x)))
    if title:
        ax.set_title(title, loc="left", fontsize=9, color=INK2)
    if color_by_tone:
        from matplotlib.patches import Patch
        ax.legend(handles=[Patch(color=POS, label="Net positive"), Patch(color=MID, label="Mixed"), Patch(color=NEG, label="Net negative")], loc="lower right", fontsize=7, frameon=False)
    return png(fig)


def ch_time(ser, attention=None):
    if not ser or len(ser["days"]) < 2:
        return None
    days = [datetime.strptime(d, "%Y-%m-%d") for d in ser["days"]]
    chans = [c for c in ser["cols"] if c.endswith(" volume")]
    has_wiki = "Wikipedia views" in ser["cols"]
    n = 3 if has_wiki else 2
    fig, axes = plt.subplots(n, 1, figsize=(7.2, 1.7 * n + 0.4), sharex=True, gridspec_kw={"height_ratios": [2.2, 1] + ([1] if has_wiki else [])})
    ax = axes[0]
    bottom = [0] * len(days)
    for i, c in enumerate(chans):
        v = [x or 0 for x in ser["cols"][c]]
        ax.bar(days, v, bottom=bottom, color=CAT[i % 8], width=0.85, label=CH.get(c.replace(" volume", ""), cap(c.replace(" volume", ""))))
        bottom = [a + b for a, b in zip(bottom, v)]
    ax.set_ylabel("Mentions a day")
    ax.legend(fontsize=7, ncol=4, frameon=False, loc="upper left")
    ax.grid(axis="x", visible=False)
    t = ser["cols"].get("Net sentiment (3-day)") or []
    axes[1].bar(days, [x or 0 for x in t], color=[tone_color(x) for x in t], width=0.85)
    axes[1].axhline(0, color=INK2, linewidth=0.6)
    axes[1].set_ylabel("Net tone\n(3-day)")
    axes[1].set_ylim(-1, 1)
    if has_wiki:
        axes[2].fill_between(days, [x or 0 for x in ser["cols"]["Wikipedia views"]], color="#6250d6", alpha=0.35, linewidth=0)
        axes[2].plot(days, [x or 0 for x in ser["cols"]["Wikipedia views"]], color="#6250d6", linewidth=1.2)
        axes[2].set_ylabel("Wikipedia\nviews")
    fig.autofmt_xdate()
    return png(fig)


def dlabel(d, nl):
    dim = d["dim"]
    v = d["value"]
    if dim == "Narrative":
        v = nl.get(v, v)
    elif dim == "Language":
        v = LANGS.get(v, v)
    elif dim in ("Channel", "Platform"):
        v = lab(dim.lower(), v)
    return f"{dim}: {v}"


def ch_drivers(drv, base, nl):
    # Only groups that survive the false-discovery correction (Benjamini-Hochberg) are drawn.
    drv = [d for d in drv if d.get("p") is not None and d.get("survives", True)][:12]
    if not drv:
        return None
    fig, ax = plt.subplots(figsize=(7.2, 0.34 * len(drv) + 0.7))
    ys = list(range(len(drv)))[::-1]
    for y, d in zip(ys, drv):
        sig = d.get("q", d["p"]) < 0.05
        c = NEG if sig and (d["lift"] or 0) >= 1 else POS if sig else MID
        ax.plot([d["lo"], d["hi"]], [y, y], color=c, linewidth=3, alpha=0.35, solid_capstyle="round")
        ax.plot([d["neg"]], [y], "o", color=c, markersize=6)
    ax.axvline(base, color=INK2, linestyle="--", linewidth=0.8)
    # Placed in axis coordinates, so a single row does not stretch the chart.
    ax.text(base, 1.01, f" overall {round(100 * base)}%", fontsize=7, color=INK2, transform=ax.get_xaxis_transform())
    ax.set_ylim(-0.6, len(drv) - 0.4)
    ax.set_yticks(ys)
    ax.set_yticklabels([f"{dlabel(d, nl)[:52]}  (n {d['n']})" for d in drv], fontsize=7.5)
    ax.xaxis.set_major_formatter(matplotlib.ticker.FuncFormatter(lambda x, _: f"{round(100 * x)}%"))
    ax.set_xlabel("Negative share, with 95% interval (red: significantly more negative; blue: significantly less)")
    ax.grid(axis="y", visible=False)
    return png(fig)


DIV = LinearSegmentedColormap.from_list("div", [NEG, "#F6F3EE", POS])


def ch_corr(M, title):
    if not M or not M.get("vars"):
        return None
    v = M["vars"]
    n = len(v)
    short = [CH.get(x.replace(" volume", "").replace("Channel: ", ""), x.replace(" volume", "").replace("Channel: ", "")) for x in v]
    fig, ax = plt.subplots(figsize=(min(7.2, 0.5 * n + 2.4), min(7.0, 0.45 * n + 1.6)))
    data = [[(M["r"][i][j] if M["r"][i][j] is not None and i != j else float("nan")) for j in range(n)] for i in range(n)]
    ax.imshow(data, cmap=DIV, vmin=-1, vmax=1)
    for i in range(n):
        for j in range(n):
            r, p = M["r"][i][j], M["p"][i][j]
            if i != j and r is not None:
                ax.text(j, i, f"{r:.1f}".replace("0.", ".").replace("-.", "−.") + ("•" if p is not None and p < 0.05 else ""), ha="center", va="center", fontsize=6.5, color=INK)
    ax.set_xticks(range(n))
    ax.set_yticks(range(n))
    ax.set_xticklabels(short, rotation=60, ha="right", fontsize=7)
    ax.set_yticklabels(short, fontsize=7)
    ax.grid(False)
    ax.set_title(title, fontsize=9, color=INK2, loc="left")
    for s in ax.spines.values():
        s.set_visible(False)
    return png(fig)


def ch_cross(C):
    if not C:
        return None
    rows, cols = C["rows"], C["cols"]
    fig, ax = plt.subplots(figsize=(min(7.2, 1.1 * len(cols) + 2.6), 0.36 * len(rows) + 1.0))
    z = [[max(-4, min(4, x)) for x in r] for r in C["resid"]]
    ax.imshow(z, cmap=DIV, vmin=-4, vmax=4, aspect="auto")
    for i in range(len(rows)):
        for j in range(len(cols)):
            ax.text(j, i, f"{round(100 * C['rowpct'][i][j])}%", ha="center", va="center", fontsize=7.5, color=INK)
    ax.set_xticks(range(len(cols)))
    ax.set_xticklabels([lab(C["col"], c) for c in cols], fontsize=7.5)
    ax.set_yticks(range(len(rows)))
    ax.set_yticklabels([lab(C["row"], r) for r in rows], fontsize=7.5)
    ax.xaxis.tick_top()
    ax.grid(False)
    for s in ax.spines.values():
        s.set_visible(False)
    return png(fig)


def ch_ai(ai):
    if not ai or not ai.get("engines"):
        return None
    e = ai["engines"]
    fig, ax = plt.subplots(figsize=(7.2, 0.32 * len(e) + 0.7))
    names = [x["engine"] for x in e][::-1]
    vals = [x["mention_rate"] for x in e][::-1]
    bars = ax.barh(names, vals, color=ACCENT, height=0.55)
    for r, x in zip(bars, e[::-1]):
        ax.text(r.get_width() + 0.01, r.get_y() + r.get_height() / 2, f"{round(100 * x['mention_rate'])}%" + (f" · tone {sgn(x['sentiment'])}" if x.get("sentiment") is not None else ""), va="center", fontsize=7.5)
    ax.set_xlim(0, 1.3)
    ax.xaxis.set_major_formatter(matplotlib.ticker.FuncFormatter(lambda x, _: f"{round(100 * x)}%"))
    ax.set_xlabel("Share of answers that know or name the subject")
    ax.grid(axis="y", visible=False)
    return png(fig)


# ---------- content model: one list of blocks per section, rendered by both writers
def by_table(rows, dim, title):
    return {"t": "table", "title": title, "head": [title, "Mentions", "Share", "Net tone", "Negative"],
            "rows": [[lab(dim, r["key"]), str(r["n"]), pct(r["share"]), sgn(r["net"]), pct(r["negative"])] for r in rows], "align": "lrrrr"}


def build(inp):
    A, X, meta = inp["A"], inp.get("X"), inp["meta"]
    nl = {n["id"]: n["label"] for n in A.get("narratives") or []}
    prob = A["type"] == "problem"
    S = A["score"]
    out = {}
    for key in inp["sections"]:
        b = []
        if key == "score":
            b.append({"t": "kpi", "v": f"{round(S['lo'])}–{round(S['hi'])}" if S.get("lo") is not None else f"~{round(S['value'] or 0)}", "band": f"{S.get('band') or ''} · best estimate {round(S['value'] or 0)}", "name": S["name"]})
            b.append({"t": "img", "png": ch_score(S, prob), "w": 6.6})
            b.append({"t": "img", "png": ch_tone(A["tone"]), "w": 6.6})
            # Decision readiness and the score as a range come first: what a reader may decide on this.
            R = A.get("readiness")
            if R:
                b.insert(0, {"t": "p", "s": f"Decision readiness: {R['name']}. {R['use']}"})
                b.insert(1, {"t": "table", "title": "Readiness checks", "head": ["Check", "State", "Detail"], "rows": [[c["name"], {"ok": "passes", "warn": "caution", "fail": "fails", "missing": "not done"}[c["state"]], c["detail"] + (" " + c["fix"] if c.get("fix") else "")] for c in R["checks"]], "align": "lll"})
            rngs = f"between {round(S['lo'])} and {round(S['hi'])} out of 100 (90% range; best estimate {round(S['value'] or 0)})" if S.get("lo") is not None else f"about {round(S['value'] or 0)} out of 100 (too few mentions for a range)"
            b.append({"t": "p", "s": f"{S['name']}: {rngs}, {str(S.get('band') or '').lower()}; {S['n']} mentions. {'Higher means more severe.' if prob else 'Higher means a stronger reputation.'}"})
            if A.get("movement"):
                b.append({"t": "p", "s": A["movement"]["statement"]})
            b.append({"t": "table", "title": "Components", "head": ["Component", "Weight", "Score", "How it is computed"], "rows": [[c["name"], f"{round(100 * c['weight'])}%", "n/a" if c["value"] is None else str(round(c["value"])), c["how"]] for c in S["components"]], "align": "lrrl"})
        elif key == "findings":
            b.append({"t": "ul", "items": A.get("statements") or []})
        elif key == "share_of_voice":
            for k, t in [("channel", "By channel"), ("media", "By media type (earned, owned, paid, shared, AI)"), ("segment", "By audience")]:
                sv = A.get("share_of_voice", {}).get(k) or {}
                rows = [{"key": a, "share": v} for a, v in sv.items()]
                img = ch_hbars(rows, lambda x, k=k: lab(k, x), "share", color_by_tone=False, title=t)
                if img:
                    b.append({"t": "img", "png": img, "w": 6.6})
            b.append({"t": "note", "s": "Shares are weighted by reach and source tier."})
        elif key == "channels":
            img = ch_hbars(A["by"].get("channel") or [], lambda x: lab("channel", x), "share", title="Share of mentions by channel, coloured by net tone")
            if img:
                b.append({"t": "img", "png": img, "w": 6.6})
            b.append(by_table(A["by"].get("channel") or [], "channel", "Channel"))
            b.append(by_table(A["by"].get("platform") or [], "platform", "Platform"))
        elif key == "time":
            img = ch_time(A.get("series"))
            b.append({"t": "img", "png": img, "w": 6.6} if img else {"t": "note", "s": "Mentions fall on too few days to draw."})
            an = A.get("anomalies") or []
            b.append({"t": "ul", "title": "Days that stand out", "items": [f"{a['day']}: {a['n']} mentions, {a['z']:.1f} robust deviations above a normal day; net tone {sgn(a['net'])}. {(a['top'] or [''])[0][:160]}" for a in an] or ["No day stands out from the rest."]})
        elif key == "narratives":
            ns = [n for n in A.get("narratives") or [] if n["id"] != "Unassigned"][:10]
            if ns:
                b.append({"t": "img", "png": ch_hbars([{"key": n["label"], "share": n["share"], "net": n["net"]} for n in ns], lambda x: x[:48], "share", title="Narratives by share of mentions"), "w": 6.6})
                b.append({"t": "table", "title": "Narratives", "head": ["Narrative", "Mentions", "Share", "Net tone", "Negative", "Main channels"],
                          "rows": [[n["label"] + (" (from the conversation)" if n.get("source") == "conversation" else ""), str(n["n"]), pct(n["share"]), sgn(n["net"]), pct(n["negative"]), ", ".join(f"{CH.get(c, c)} {x}" for c, x in list(n["channels"].items())[:3])] for n in ns], "align": "lrrrrl"})
                for n in ns[:6]:
                    if n.get("thesis"):
                        b.append({"t": "p", "s": f"{n['label']}: {n['thesis']}"})
                nc = A.get("narrative_coverage")
                if nc:
                    b.append({"t": "note", "s": f"{pct(nc['unassigned'])} of mentions ({nc['unassigned_n']}) belong to no named narrative. Narratives marked 'from the conversation' were found in what people say, not in the reporting."})
            else:
                b.append({"t": "note", "s": "No narratives were mapped for these mentions."})
        elif key == "audience":
            for dim, t in [("segment", "Audience"), ("geo", "Place"), ("lang", "Language"), ("emotion", "Emotion")]:
                rows = A["by"].get(dim) or []
                if rows:
                    b.append({"t": "img", "png": ch_hbars(rows, lambda x, d=dim: lab(d, x), "share", title=f"{t}: share of mentions, coloured by net tone", max_rows=8), "w": 6.6})
                    b.append(by_table(rows, dim, t))
            b.append({"t": "note", "s": "Audience is the kind of speaker; age and gender are not published for public posts and are not guessed. Place is what a mention names, or where its author or outlet is from."})
        elif key == "drivers":
            base = A["tone"]["negative"]
            img = ch_drivers(A.get("drivers") or [], base, nl)
            b.append({"t": "img", "png": img, "w": 6.6} if img else {"t": "note", "s": "Not enough mentions in any group."})
            b.append({"t": "table", "title": "Drivers", "head": ["Group", "Mentions", "Negative", "95% interval", "Lift", "q"],
                      "rows": [[dlabel(d, nl), str(d["n"]), pct(d["neg"]), f"{pct(d['lo'])}–{pct(d['hi'])}", "–" if d["lift"] is None else f"{d['lift']:.2f}×", "<0.001" if d.get("q", d["p"]) < 0.001 else f"{d.get('q', d['p']):.3f}"]
                               for d in (A.get("drivers") or []) if d.get("p") is not None and d.get("survives", True)][:14], "align": "lrrrrr"})
            b.append({"t": "note", "s": "q is each group's p-value after the Benjamini-Hochberg correction for testing every group at once; groups with q of 0.05 or more are left out."})
            b.append({"t": "note", "s": "Lift is a group's negative share against the overall share; p is from a chi-square or Fisher exact test of the group against the rest."})
        elif key == "correlations":
            # Print carries two matrices; the Spearman version stays in the dashboard.
            for k, t in [("daily_pearson", "Daily series, Pearson r"), ("features", "Mention features, Pearson r")]:
                img = ch_corr(A["corr"].get(k), t)
                if img:
                    b.append({"t": "img", "png": img, "w": 5.8})
            lg = [l for l in (A.get("lagged") or []) if l.get("survives", True)]
            b.append({"t": "ul", "title": "Which channel moves first (lagged correlation of day-to-day changes)",
                      "items": [(f"{CH.get(l['a'], l['a'])} and {CH.get(l['b'], l['b'])} move on the same days" if l["lag"] == 0 else f"{CH.get(l['a'] if l['lag'] > 0 else l['b'], '')} moves first; {CH.get(l['b'] if l['lag'] > 0 else l['a'], '')} follows {abs(l['lag'])} day(s) later") + f" (r {l['r']:.2f}, q {'<0.001' if l.get('q', l['p']) < 0.001 else format(l.get('q', l['p']), '.3f')}, {l['n']} days{', inverse: one rises as the other falls' if l['r'] < 0 else ''})" for l in lg] or ["Needs at least eight days with mentions on two or more channels."]})
            b.append({"t": "note", "s": "Blue cells move together, red cells move apart; • marks p < 0.05. Correlation is not causation."})
        elif key == "crosstabs":
            for C in (A.get("crosstabs") or [])[:4]:
                b.append({"t": "h3", "s": f"{cap(C['row'])} × {C['col']}"})
                b.append({"t": "img", "png": ch_cross(C), "w": 5.8})
                b.append({"t": "note", "s": f"Cells: share of each row. Colour: standardised residual (blue more than chance, red fewer). Chi-square {C['chi2']:.1f}, {C['dof']} degrees of freedom, p {'<0.001' if C['p'] < 0.001 else format(C['p'], '.3f')}, q {format(C['q'], '.3f') if C.get('q') is not None else '–'} after correcting for the crosstabs{' (does not survive the correction: not a finding)' if C.get('survives') is False else ''}; Cramér's V {C['cramers_v']:.2f}; {C['n']} mentions."})
        elif key == "ai":
            ai = A.get("ai")
            if ai:
                b.append({"t": "img", "png": ch_ai(ai), "w": 6.6})
                b.append({"t": "table", "title": "Engines", "head": ["Engine", "Answers", "Knows or names it", "Place in top-10", "Tone", "Framing"],
                          "rows": [[e["engine"], str(e["answers"]), pct(e["mention_rate"]), "–" if not e.get("position") else f"#{e['position']:g}", sgn(e.get("sentiment")), "; ".join(e.get("framing") or [])] for e in ai["engines"]], "align": "lrrrrl"})
                b.append({"t": "table", "title": "By question", "head": ["Question", "Recognition", "Tone"], "rows": [[cap(q["prompt"]), pct(q["mention_rate"]), sgn(q.get("sentiment"))] for q in ai.get("by_prompt") or []], "align": "lrr"})
                if ai.get("stability"):
                    st = ai["stability"]
                    b.append({"t": "p", "s": f"Asked each question {st['runs']} times, an engine gave the same verdict in {pct(st['same_verdict'])} of {st['pairs']} cases."})
                if ai.get("citations"):
                    b.append({"t": "p", "s": "Sources the engines cite: " + ", ".join(f"{c['host']} ({c['n']})" for c in ai["citations"][:12]) + "."})
            else:
                b.append({"t": "note", "s": "No AI answers were collected."})
        elif key == "search":
            sp = inp.get("serp")
            if sp:
                b.append({"t": "table", "title": "Results page", "head": ["Measure", "Value"], "rows": [["Results read", str(sp.get("results"))], ["Own results", f"{sp.get('owned')}" + (f" (best at #{sp['topOwned']})" if sp.get("topOwned") else "")],
                          ["Search ads shown", str(sp.get("ads"))], ["Google AI overview", "shown" if sp.get("overview") else "not shown"]], "align": "ll"})
                if sp.get("paa"):
                    b.append({"t": "ul", "title": "What people also ask", "items": sp["paa"]})
                if sp.get("related"):
                    b.append({"t": "p", "s": "Related searches: " + "; ".join(sp["related"]) + "."})
            else:
                b.append({"t": "note", "s": "The search page was not read for this scorecard."})
        elif key == "words":
            w = A.get("words")
            if w:
                b.append({"t": "table", "title": "Marker words", "head": ["Marks negative mentions", "Marks positive mentions"],
                          "rows": [[w["negative"][i]["word"] if i < len(w["negative"]) else "", w["positive"][i]["word"] if i < len(w["positive"]) else ""] for i in range(max(len(w["negative"]), len(w["positive"])))], "align": "ll"})
            tags = A.get("hashtags") or []
            if tags:
                b.append({"t": "table", "title": "Hashtags", "head": ["Hashtag", "Uses", "Tone"], "rows": [[t["tag"], str(t["n"]), sgn(t["sentiment"])] for t in tags], "align": "lrr"})
            if not w and not tags:
                b.append({"t": "note", "s": "Needs more positive and negative mentions."})
        elif key == "outlets":
            b.append(by_table(A["by"].get("outlet") or [], "outlet", "Outlet or account"))
        # The written reading for this section.
        R = (X or {}).get("sections", {}).get(key)
        if R and (R.get("read") or R.get("means")):
            b.append({"t": "reading", "r": R})
        out[key] = b
    return out


# ---------- DOCX
def write_docx(inp, blocks, path):
    from docx import Document
    from docx.enum.section import WD_ORIENT  # noqa: F401
    from docx.enum.table import WD_TABLE_ALIGNMENT
    from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn
    from docx.shared import Cm, Inches, Pt, RGBColor

    meta, A, X = inp["meta"], inp["A"], inp.get("X")
    rgb = lambda h: RGBColor.from_string(h.lstrip("#").upper())  # noqa: E731
    d = Document()
    sec = d.sections[0]
    sec.page_height, sec.page_width = Cm(29.7), Cm(21.0)
    sec.left_margin = sec.right_margin = Cm(2.0)
    sec.top_margin, sec.bottom_margin = Cm(2.0), Cm(1.8)
    st = d.styles
    st["Normal"].font.name = "Calibri"
    st["Normal"].font.size = Pt(10)
    st["Normal"].font.color.rgb = rgb(INK)
    st["Normal"].paragraph_format.space_after = Pt(5)
    st["Normal"].paragraph_format.line_spacing = 1.15
    for name, size, col in [("Title", 30, INK), ("Heading 1", 18, INK), ("Heading 2", 13, ACCENT), ("Heading 3", 11, INK)]:
        s = st[name]
        s.font.name = "Georgia"
        s.font.size = Pt(size)
        s.font.bold = name != "Title"
        s.font.color.rgb = rgb(col)
        rpr = s.element.get_or_add_rPr()
        f = rpr.find(qn("w:rFonts"))
        if f is None:
            f = OxmlElement("w:rFonts")
            rpr.append(f)
        for a in ("w:ascii", "w:hAnsi", "w:eastAsia", "w:cs"):
            f.set(qn(a), "Georgia")
        s.paragraph_format.space_before = Pt(14 if name == "Heading 1" else 10)
        s.paragraph_format.space_after = Pt(6)
        s.paragraph_format.keep_with_next = True

    def shade(cell, color):
        tcPr = cell._tc.get_or_add_tcPr()
        sh = OxmlElement("w:shd")
        sh.set(qn("w:val"), "clear")
        sh.set(qn("w:color"), "auto")
        sh.set(qn("w:fill"), color.lstrip("#"))
        tcPr.append(sh)

    def borders(table, color="E4E1DA", inside=True):
        tbl = table._tbl
        tblPr = tbl.tblPr
        b = OxmlElement("w:tblBorders")
        for edge in ("top", "left", "bottom", "right") + (("insideH", "insideV") if inside else ()):
            e = OxmlElement(f"w:{edge}")
            e.set(qn("w:val"), "single" if edge in ("top", "bottom", "insideH") else "nil")
            e.set(qn("w:sz"), "4")
            e.set(qn("w:color"), color)
            b.append(e)
        tblPr.append(b)

    def field(par, code):
        r = par.add_run()
        for t, v in (("begin", None), ("instr", code), ("end", None)):
            if t == "instr":
                el = OxmlElement("w:instrText")
                el.set(qn("xml:space"), "preserve")
                el.text = v
            else:
                el = OxmlElement("w:fldChar")
                el.set(qn("w:fldCharType"), t)
            r._r.append(el)
        return r

    # Footer with page numbers.
    fp = sec.footer.paragraphs[0]
    fp.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    r = fp.add_run(f"{meta['entity']} · {meta['typeName']} scorecard · {meta['window']}   ·   page ")
    r.font.size = Pt(8)
    r.font.color.rgb = rgb(INK2)
    pr = field(fp, "PAGE")
    pr.font.size = Pt(8)

    # Cover.
    p = d.add_paragraph()
    r = p.add_run(f"{meta['typeName'].upper()} SCORECARD")
    r.font.size, r.font.bold, r.font.color.rgb = Pt(9), True, rgb(ACCENT)
    d.add_paragraph(meta["entity"], style="Title")
    if meta.get("context"):
        p = d.add_paragraph()
        r = p.add_run(meta["context"])
        r.italic, r.font.size = True, Pt(13)
    S = A["score"]
    t = d.add_table(rows=1, cols=3)
    t.alignment = WD_TABLE_ALIGNMENT.LEFT
    cells = t.rows[0].cells
    for c, (big, small) in zip(cells, [(f"{round(S['value'] or 0)}", f"{S['name']} · {S.get('band') or ''}"), (f"{A['n']}", "mentions in this report"), (pct(A["tone"]["negative"]), "negative")]):
        shade(c, "F1F3FC")
        c.paragraphs[0].text = ""
        rr = c.paragraphs[0].add_run(big)
        rr.font.size, rr.font.bold, rr.font.color.rgb = Pt(24), True, rgb(ACCENT)
        q = c.add_paragraph(small)
        q.runs[0].font.size, q.runs[0].font.color.rgb = Pt(8.5), rgb(INK2)
    t.autofit = False
    for c in cells:
        c.width = Cm(5.6)
    d.add_paragraph()
    info = [("Window", meta["window"]), ("Depth", meta["depth"]), ("Slice", meta["slice"]), ("Sections", meta["sectionsLabel"]), ("Generated", meta["generated"]), ("Run cost", meta["cost"])]
    t = d.add_table(rows=0, cols=2)
    borders(t)
    for k, v in info:
        row = t.add_row().cells
        row[0].text, row[1].text = k, v
        row[0].paragraphs[0].runs[0].font.color.rgb = rgb(INK2)
        row[0].width, row[1].width = Cm(3.5), Cm(13)
    # Executive summary and plan.
    if X and X.get("plan") and "plan" in inp["extras"]:
        P = X["plan"]
        d.add_paragraph().add_run().add_break(WD_BREAK.PAGE)
        d.add_heading("What it means and what to do", 1)
        p = d.add_paragraph()
        r = p.add_run(P["headline"])
        r.bold, r.font.size = True, Pt(12)
        d.add_paragraph(P["summary"])
        for title, items in [("Strengths", P["strengths"]), ("Shortcomings", P["shortcomings"])]:
            d.add_heading(title, 3)
            for it in items:
                d.add_paragraph(it, style="List Bullet")
        d.add_heading("Action plan, most important first", 3)
        t = d.add_table(rows=1, cols=5)
        borders(t)
        for c, h in zip(t.rows[0].cells, ["Priority", "Action", "Owner", "When", "Measure"]):
            c.text = h
            c.paragraphs[0].runs[0].bold = True
            c.paragraphs[0].runs[0].font.size = Pt(8.5)
            shade(c, "F4F2EC")
        for a in P["priorities"]:
            row = t.add_row().cells
            row[0].text = a["priority"].capitalize()
            row[0].paragraphs[0].runs[0].font.color.rgb = rgb(NEG if a["priority"] == "high" else INK2)
            row[0].paragraphs[0].runs[0].bold = True
            row[1].text = ""
            rr = row[1].paragraphs[0].add_run(a["do"])
            rr.bold = True
            row[1].add_paragraph(a["why"]).runs[0].font.size = Pt(8.5)
            row[2].text, row[3].text, row[4].text = a["owner"], a["horizon"], a["measure"]
            for c in row:
                for pp in c.paragraphs:
                    for rn in pp.runs:
                        rn.font.size = rn.font.size or Pt(8.5)
        for row in t.rows:
            for c, w in zip(row.cells, [1.6, 7.0, 2.6, 1.8, 4.0]):
                c.width = Cm(w)
        p = d.add_paragraph("Written from the numbers in this report; every figure it used was checked against the analysis.")
        p.runs[0].font.size, p.runs[0].font.color.rgb, p.runs[0].italic = Pt(8), rgb(INK2), True

    # Sections.
    for i, key in enumerate(inp["sections"]):
        # A new page for the first section and for chart-heavy ones; the rest follow on.
        if i == 0 or key in ("time", "correlations", "crosstabs", "drivers"):
            d.add_paragraph().add_run().add_break(WD_BREAK.PAGE)
        d.add_heading(f"{i + 1}. {TITLES[key]}", 1)
        for blk in blocks[key]:
            k = blk["t"]
            if k == "img" and blk.get("png"):
                d.add_picture(io.BytesIO(blk["png"]), width=Inches(blk.get("w", 6.4)))
                d.paragraphs[-1].alignment = WD_ALIGN_PARAGRAPH.CENTER
            elif k == "kpi":
                p = d.add_paragraph()
                rr = p.add_run(f"{blk['v']}")
                rr.bold, rr.font.size, rr.font.color.rgb = True, Pt(36), rgb(ACCENT)
                r2 = p.add_run(f"  out of 100 · {blk['band']}")
                r2.font.size, r2.font.color.rgb = Pt(11), rgb(INK2)
            elif k == "p":
                d.add_paragraph(blk["s"])
            elif k == "note":
                p = d.add_paragraph(blk["s"])
                p.runs[0].font.size, p.runs[0].font.color.rgb, p.runs[0].italic = Pt(8.5), rgb(INK2), True
            elif k == "h3":
                d.add_heading(blk["s"], 3)
            elif k == "ul":
                if blk.get("title"):
                    d.add_heading(blk["title"], 3)
                for it in blk["items"]:
                    d.add_paragraph(it, style="List Bullet")
            elif k == "table" and blk["rows"]:
                d.add_heading(blk["title"], 3)
                t = d.add_table(rows=1, cols=len(blk["head"]))
                borders(t)
                for j, (c, h) in enumerate(zip(t.rows[0].cells, blk["head"])):
                    c.text = h
                    rn = c.paragraphs[0].runs[0]
                    rn.bold, rn.font.size, rn.font.color.rgb = True, Pt(8), rgb(INK2)
                    shade(c, "F4F2EC")
                    if blk["align"][j] == "r":
                        c.paragraphs[0].alignment = WD_ALIGN_PARAGRAPH.RIGHT
                for r_ in blk["rows"]:
                    cells = t.add_row().cells
                    for j, (c, v) in enumerate(zip(cells, r_)):
                        c.text = str(v)
                        c.paragraphs[0].runs[0].font.size = Pt(8.5) if c.paragraphs[0].runs else Pt(8.5)
                        if blk["align"][j] == "r":
                            c.paragraphs[0].alignment = WD_ALIGN_PARAGRAPH.RIGHT
            elif k == "reading":
                R = blk["r"]
                t = d.add_table(rows=1, cols=1)
                c = t.rows[0].cells[0]
                shade(c, "F1F3FC")
                tcPr = c._tc.get_or_add_tcPr()
                bd = OxmlElement("w:tcBorders")
                lft = OxmlElement("w:left")
                lft.set(qn("w:val"), "single")
                lft.set(qn("w:sz"), "24")
                lft.set(qn("w:color"), ACCENT.lstrip("#"))
                bd.append(lft)
                tcPr.append(bd)
                c.paragraphs[0].text = ""
                h = c.paragraphs[0].add_run(f"READING THIS SECTION  ·  {R.get('confidence', '').upper()} CONFIDENCE")
                h.bold, h.font.size, h.font.color.rgb = True, Pt(8), rgb(ACCENT)
                for title, text in [("How to read it", R.get("read")), ("What it means", R.get("means"))]:
                    if text:
                        p = c.add_paragraph()
                        rr = p.add_run(title + ". ")
                        rr.bold = True
                        p.add_run(text)
                if R.get("actions"):
                    p = c.add_paragraph()
                    p.add_run("What to do").bold = True
                    for a in R["actions"]:
                        p = c.add_paragraph(style="List Bullet")
                        rr = p.add_run(f"[{a['priority'].capitalize()}] {a['do']} ")
                        rr.bold = True
                        p.add_run(f"{a['why']} Owner: {a['owner']}. Measure: {a['measure']}.").font.size = Pt(9)
                if R.get("caveat"):
                    p = c.add_paragraph()
                    rr = p.add_run("Caveat: " + R["caveat"])
                    rr.italic, rr.font.size, rr.font.color.rgb = True, Pt(8.5), rgb(INK2)
                d.add_paragraph()
    # Appendix: mentions and method.
    if "mentions" in inp["extras"] and inp.get("mentions"):
        d.add_paragraph().add_run().add_break(WD_BREAK.PAGE)
        d.add_heading("Appendix: the mentions with most reach", 1)
        t = d.add_table(rows=1, cols=4)
        borders(t)
        for c, h in zip(t.rows[0].cells, ["Channel", "Source", "Tone", "Mention"]):
            c.text = h
            c.paragraphs[0].runs[0].bold = True
            shade(c, "F4F2EC")
        for m in inp["mentions"]:
            row = t.add_row().cells
            row[0].text = CH.get(m["channel"], m["channel"])
            row[1].text = (m.get("outlet") or PL.get(m.get("platform"), m.get("platform") or ""))[:40]
            row[2].text = sgn(m.get("sentiment"))
            row[3].text = (m.get("text") or "")[:300]
            for c in row:
                c.paragraphs[0].runs[0].font.size = Pt(7.5)
        for row in t.rows:
            for c, w in zip(row.cells, [2.4, 3.2, 1.3, 10.1]):
                c.width = Cm(w)
    d.add_heading("Method and limits", 2)
    for s in inp["method"]:
        d.add_paragraph(s, style="List Bullet")
    # The file's properties carry the report's own name, not the library that wrote it.
    cp = d.core_properties
    cp.author, cp.last_modified_by, cp.comments, cp.keywords = "DigiMarks", "DigiMarks", "", "scorecard"
    cp.title = f"{meta['entity']} · {meta['typeName']} scorecard"
    cp.subject = meta.get("slice") or ""
    cp.created = cp.modified = datetime.now()
    d.save(path)


# ---------- HTML for the PDF
def esc(s):
    return str(s if s is not None else "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;")


def write_html(inp, blocks, path):
    meta, A, X = inp["meta"], inp["A"], inp.get("X")
    S = A["score"]
    fonts = inp["fontsDir"]
    ff = lambda fam, f, w, sty="normal": f"@font-face{{font-family:'{fam}';src:url('file://{fonts}/{f}') format('woff2');font-weight:{w};font-style:{sty}}}"  # noqa: E731
    css = "".join([ff("Cormorant Garamond", "CormorantGaramond-normal-600-latin.woff2", 600), ff("Cormorant Garamond", "CormorantGaramond-normal-500-latin.woff2", 500),
                   ff("EB Garamond", "EBGaramond-normal-400-latin.woff2", 400), ff("EB Garamond", "EBGaramond-italic-400-latin.woff2", 400, "italic"),
                   ff("Inter", "Inter-normal-400-latin.woff2", 400), ff("Inter", "Inter-normal-500-latin.woff2", 500), ff("Inter", "Inter-normal-600-latin.woff2", 600)])
    css += f"""
@page {{ size: A4; margin: 18mm 16mm 18mm 16mm;
  @bottom-left {{ content: "{esc(meta['entity'])} · {esc(meta['typeName'])} scorecard · {esc(meta['window'])}"; font: 400 7pt Inter, Arial; color: {INK2}; }}
  @bottom-right {{ content: "Page " counter(page) " of " counter(pages); font: 400 7pt Inter, Arial; color: {INK2}; }} }}
@page :first {{ @bottom-left {{ content: none; }} @bottom-right {{ content: none; }} }}
* {{ box-sizing: border-box; }}
body {{ font: 400 10pt/1.5 'EB Garamond', Georgia, serif; color: {INK}; margin: 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }}
.ui, .lbl, table, .meta, .foot {{ font-family: Inter, Arial, sans-serif; }}
h1, h2, h3 {{ font-family: 'Cormorant Garamond', Georgia, serif; color: {INK}; margin: 0; }}
h1 {{ font-size: 40pt; font-weight: 600; line-height: 1.02; letter-spacing: -0.01em; }}
h2 {{ font-size: 22pt; font-weight: 600; margin: 0 0 10pt; break-before: auto; padding-bottom: 6pt; border-bottom: 1.2pt solid {INK}; }}
h3 {{ font-size: 13pt; font-weight: 600; margin: 12pt 0 4pt; }}
.lbl {{ font-size: 7.5pt; font-weight: 600; letter-spacing: .09em; text-transform: uppercase; color: {ACCENT}; }}
.cover {{ height: 255mm; display: flex; flex-direction: column; justify-content: space-between; page-break-after: always;
  background: linear-gradient(160deg, #EEF1FD 0%, {PAPER} 55%, #FFF3EC 100%); margin: -18mm -16mm 0; padding: 30mm 22mm 20mm; }}
.cover .ctx {{ font-style: italic; font-size: 15pt; color: {INK2}; margin-top: 8pt; }}
.kpis {{ display: grid; grid-template-columns: repeat(3, 1fr); gap: 10pt; margin-top: 26pt; }}
.kpi {{ background: white; border: 0.6pt solid {HAIR}; border-radius: 6pt; padding: 12pt 14pt; }}
.kpi b {{ display: block; font: 600 30pt/1 'Cormorant Garamond', Georgia, serif; color: {ACCENT}; }}
.kpi span {{ font: 400 8pt/1.3 Inter, Arial; color: {INK2}; }}
table.info {{ border-collapse: collapse; font-size: 8.5pt; width: 100%; }}
table.info td {{ padding: 4pt 0; border-bottom: 0.5pt solid {HAIR}; vertical-align: top; }} table.info td:first-child {{ color: {INK2}; width: 32mm; }}
section {{ margin-top: 22pt; }}
section.plan {{ page-break-before: always; }}
h2, h3 {{ break-after: avoid; page-break-after: avoid; }}
.bigscore {{ display: flex; align-items: center; gap: 10pt; margin: 4pt 0 2pt; }}
.bigscore b {{ font: 600 44pt/1 'Cormorant Garamond', Georgia; color: {ACCENT}; }}
.bigscore span {{ font: 400 9pt/1.3 Inter, Arial; color: {INK2}; }} .bigscore em {{ font-style: normal; font-weight: 600; color: {INK}; font-size: 11pt; }}
table.t thead {{ display: table-header-group; }}
img {{ display: block; max-width: 100%; margin: 6pt auto 8pt; page-break-inside: avoid; }}
table.t {{ width: 100%; border-collapse: collapse; font-size: 8pt; margin: 4pt 0 10pt; page-break-inside: auto; }}
table.t th {{ text-align: left; font-weight: 600; font-size: 7pt; letter-spacing: .05em; text-transform: uppercase; color: {INK2}; background: #F4F2EC; padding: 5pt 6pt; border-bottom: 0.6pt solid {HAIR}; }}
table.t td {{ padding: 4pt 6pt; border-bottom: 0.5pt solid {HAIR}; vertical-align: top; }}
table.t tr {{ page-break-inside: avoid; }}
td.r, th.r {{ text-align: right; font-variant-numeric: tabular-nums; }}
.note {{ font: italic 8.5pt/1.45 Inter, Arial; color: {INK2}; margin: 2pt 0 8pt; }}
ul {{ margin: 4pt 0 8pt; padding-left: 14pt; }} li {{ margin: 2pt 0; }}
.reading {{ background: #F1F3FC; border-left: 3pt solid {ACCENT}; border-radius: 4pt; padding: 10pt 12pt; margin: 10pt 0; page-break-inside: avoid; }}
.reading .g {{ display: grid; grid-template-columns: 1fr 1fr; gap: 12pt; margin-top: 6pt; }}
.reading p {{ margin: 2pt 0 6pt; font-size: 9.5pt; }}
.reading .act {{ display: grid; grid-template-columns: 14mm 1fr; gap: 6pt; font: 400 8.5pt/1.4 Inter, Arial; margin: 4pt 0; }}
.pri {{ font: 600 7pt/1 Inter, Arial; padding: 3pt 5pt; border-radius: 8pt; text-align: center; align-self: start; }}
.pri.high {{ background: #FBE3E3; color: {NEG}; }} .pri.medium {{ background: #FBF0D6; color: #8a5a00; }} .pri.low {{ background: #EEEBE4; color: {INK2}; }}
.plan .head {{ font: 600 14pt/1.3 'Cormorant Garamond', Georgia; margin: 4pt 0 6pt; }}
.two {{ display: grid; grid-template-columns: 1fr 1fr; gap: 14pt; }}
.foot {{ position: fixed; bottom: -11mm; left: 0; right: 0; font-size: 7pt; color: {INK2}; display: flex; justify-content: space-between; }}
"""
    def img(p):
        return f'<img src="data:image/png;base64,{base64.b64encode(p).decode()}" style="width:{100 if p else 0}%">' if p else ""

    def render(b):
        k = b["t"]
        if k == "img":
            return f'<img src="data:image/png;base64,{base64.b64encode(b["png"]).decode()}" style="width:{min(100, round(b.get("w", 6.4) / 6.8 * 100))}%">' if b.get("png") else ""
        if k == "kpi":
            return f"<div class='bigscore'><b>{b['v']}</b><span>out of 100<br><em>{esc(b['band'])}</em></span></div>"
        if k == "p":
            return f"<p>{esc(b['s'])}</p>"
        if k == "note":
            return f'<p class="note">{esc(b["s"])}</p>'
        if k == "h3":
            return f"<h3>{esc(b['s'])}</h3>"
        if k == "ul":
            return (f"<h3>{esc(b['title'])}</h3>" if b.get("title") else "") + "<ul>" + "".join(f"<li>{esc(i)}</li>" for i in b["items"]) + "</ul>"
        if k == "table":
            if not b["rows"]:
                return ""
            al = b["align"]
            return (f"<h3>{esc(b['title'])}</h3><table class='t'><thead><tr>" + "".join(f"<th class='{'r' if al[j] == 'r' else ''}'>{esc(h)}</th>" for j, h in enumerate(b["head"])) + "</tr></thead><tbody>"
                    + "".join("<tr>" + "".join(f"<td class='{'r' if al[j] == 'r' else ''}'>{esc(v)}</td>" for j, v in enumerate(r)) + "</tr>" for r in b["rows"]) + "</tbody></table>")
        if k == "reading":
            R = b["r"]
            acts = "".join(f"<div class='act'><span class='pri {a['priority']}'>{esc(a['priority'].capitalize())}</span><div><b>{esc(a['do'])}</b><br>{esc(a['why'])}<br><span style='color:{INK2}'>Owner: {esc(a['owner'])} · Measure: {esc(a['measure'])}</span></div></div>" for a in R.get("actions") or [])
            return (f"<div class='reading'><div class='lbl'>Reading this section · {esc(R.get('confidence'))} confidence</div><div class='g'><div><div class='lbl' style='color:{INK2}'>How to read it</div><p>{esc(R.get('read'))}</p></div>"
                    f"<div><div class='lbl' style='color:{INK2}'>What it means</div><p>{esc(R.get('means'))}</p></div></div>" + (f"<div class='lbl' style='color:{INK2};margin-top:4pt'>What to do</div>{acts}" if acts else "")
                    + (f"<p class='note'>Caveat: {esc(R['caveat'])}</p>" if R.get("caveat") else "") + "</div>")
        return ""

    h = [f"<!doctype html><html><head><meta charset='utf-8'><title>{esc(meta['entity'])} scorecard</title><style>{css}</style></head><body>"]
    h.append(f"<div class='cover'><div><div class='lbl'>{esc(meta['typeName'])} scorecard</div><h1 style='margin-top:10pt'>{esc(meta['entity'])}</h1>" + (f"<div class='ctx'>{esc(meta['context'])}</div>" if meta.get("context") else "")
             + f"<div class='kpis'><div class='kpi'><b>{round(S['value'] or 0)}</b><span>{esc(S['name'])} · {esc(S.get('band'))}</span></div><div class='kpi'><b>{A['n']}</b><span>mentions in this report</span></div><div class='kpi'><b>{pct(A['tone']['negative'])}</b><span>negative · {pct(A['tone']['positive'])} positive</span></div></div></div>"
             + "<table class='info'>" + "".join(f"<tr><td>{k}</td><td>{esc(v)}</td></tr>" for k, v in [("Window", meta["window"]), ("Depth", meta["depth"]), ("Slice", meta["slice"]), ("Sections", meta["sectionsLabel"]), ("Generated", meta["generated"]), ("Run cost", meta["cost"])]) + "</table></div>")
    first = True
    if X and X.get("plan") and "plan" in inp["extras"]:
        P = X["plan"]
        rows = "".join(f"<tr><td><span class='pri {a['priority']}'>{esc(a['priority'].capitalize())}</span></td><td><b>{esc(a['do'])}</b><br><span style='color:{INK2}'>{esc(a['why'])}</span></td><td>{esc(a['owner'])}</td><td>{esc(a['horizon'])}</td><td>{esc(a['measure'])}</td></tr>" for a in P["priorities"])
        h.append(f"<section class='first plan'><h2>What it means and what to do</h2><div class='head'>{esc(P['headline'])}</div><p>{esc(P['summary'])}</p><div class='two'><div><h3>Strengths</h3><ul>{''.join(f'<li>{esc(x)}</li>' for x in P['strengths'])}</ul></div><div><h3>Shortcomings</h3><ul>{''.join(f'<li>{esc(x)}</li>' for x in P['shortcomings'])}</ul></div></div>"
                 f"<h3>Action plan, most important first</h3><table class='t'><thead><tr><th>Priority</th><th>Action</th><th>Owner</th><th>When</th><th>Measure</th></tr></thead><tbody>{rows}</tbody></table><p class='note'>Written from the numbers in this report; every figure it used was checked against the analysis.</p></section>")
        first = False
    for i, key in enumerate(inp["sections"]):
        h.append(f"<section class='{'plan' if first and i == 0 else ''}'><h2>{i + 1}. {esc(TITLES[key])}</h2>" + "".join(render(b) for b in blocks[key]) + "</section>")
    if "mentions" in inp["extras"] and inp.get("mentions"):
        h.append("<section><h2>Appendix: the mentions with most reach</h2><table class='t'><thead><tr><th>Channel</th><th>Source</th><th class='r'>Tone</th><th>Mention</th></tr></thead><tbody>"
                 + "".join(f"<tr><td>{esc(CH.get(m['channel'], m['channel']))}</td><td>{esc((m.get('outlet') or PL.get(m.get('platform'), m.get('platform') or ''))[:40])}</td><td class='r'>{sgn(m.get('sentiment'))}</td><td>{esc((m.get('text') or '')[:300])}</td></tr>" for m in inp["mentions"]) + "</tbody></table></section>")
    h.append("<section><h2>Method and limits</h2><ul>" + "".join(f"<li>{esc(s)}</li>" for s in inp["method"]) + "</ul></section></body></html>")
    with open(path, "w", encoding="utf-8") as f:
        f.write("".join(h))


def pdf_meta(inp):
    from pypdf import PdfReader, PdfWriter
    w = PdfWriter(clone_from=PdfReader(inp["in"]))
    w.add_metadata({"/Title": inp["title"], "/Author": "DigiMarks", "/Creator": "DigiMarks", "/Producer": "DigiMarks"})
    with open(inp["out"], "wb") as f:
        w.write(f)


def main():
    inp = json.load(sys.stdin)
    if inp.get("format") == "pdfmeta":
        pdf_meta(inp)
        print(json.dumps({"ok": True}))
        return
    blocks = build(inp)
    if inp["format"] == "docx":
        write_docx(inp, blocks, inp["out"])
    else:
        write_html(inp, blocks, inp["out"])
    print(json.dumps({"ok": True}))


if __name__ == "__main__":
    main()
