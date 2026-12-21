"""Charts of the report (matplotlib, PNG). One restrained palette; every label on a bar is the figure's own display string."""
import math
import os
import textwrap

INK, MUTED, GRID = "#0F172A", "#64748B", "#E2E8F0"
NOW, BEFORE, EST = "#0F766E", "#94A3B8", "#B45309"
SYMBOL = {"INR": u"₹", "USD": "$", "EUR": u"€", "GBP": u"£", "AED": "AED "}


def indian(n):
    """12345678 → 1,23,45,678"""
    n = int(round(n))
    sign, s = ("-" if n < 0 else ""), str(abs(n))
    if len(s) <= 3:
        return sign + s
    head, tail = s[:-3], s[-3:]
    parts = []
    while len(head) > 2:
        parts.insert(0, head[-2:])
        head = head[:-2]
    if head:
        parts.insert(0, head)
    return sign + ",".join(parts + [tail])


def axis_label(v, cls, currency):
    """A tick of the value axis. Rupees and counts of an Indian brand use Indian grouping (lakh, crore)."""
    if cls not in ("currency", "count"):
        return ""
    sym = SYMBOL.get(currency, currency + " ") if cls == "currency" else ""
    a = abs(v)
    if currency == "INR":
        if a >= 1e7:
            return "%s%s Cr" % (sym, ("%.1f" % (v / 1e7)).rstrip("0").rstrip("."))
        if a >= 1e5:
            return "%s%s L" % (sym, ("%.1f" % (v / 1e5)).rstrip("0").rstrip("."))
        return sym + indian(v)
    if a >= 1e9:
        return "%s%.1fB" % (sym, v / 1e9)
    if a >= 1e6:
        return "%s%.1fM" % (sym, v / 1e6)
    return sym + "{:,.0f}".format(v)


def _plt():
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    return plt


RC = {"font.size": 9, "font.family": "DejaVu Sans", "axes.spines.top": False, "axes.spines.right": False, "axes.edgecolor": "#CBD5E1", "axes.labelcolor": MUTED,
      "xtick.color": MUTED, "ytick.color": INK, "axes.titleweight": "bold", "axes.titlesize": 10, "axes.titlecolor": INK, "figure.dpi": 160, "savefig.dpi": 160,
      "legend.frameon": False, "axes.axisbelow": True, "figure.facecolor": "white", "savefig.facecolor": "white"}


def _save(plt, fig, path):
    fig.savefig(path, format="png", metadata={"Software": None})
    plt.close(fig)
    return os.path.getsize(path) > 0


def _wrap(s, width):
    return "\n".join(textwrap.wrap(str(s), width)[:3]) or str(s)


def compare_chart(rows, path, title):
    """Small panels, one per figure: the comparison period beside this period. Each panel has its own scale, so figures
    in different units sit side by side without sharing an axis."""
    rows = [r for r in rows if r.get("now") is not None and r.get("before") is not None][:6]
    if len(rows) < 1:
        return False
    plt = _plt()
    with plt.rc_context(RC):
        cols = min(3, len(rows))
        nrows = int(math.ceil(len(rows) / float(cols)))
        fig, axes = plt.subplots(nrows, cols, figsize=(2.6 * cols, 2.45 * nrows + 0.45), squeeze=False)
        for i, ax in enumerate(axes.flat):
            if i >= len(rows):
                ax.axis("off")
                continue
            r = rows[i]
            top = max(r["now"], r["before"], 1e-12)
            bars = ax.bar([0, 1], [r["before"], r["now"]], color=[BEFORE, EST if r.get("basis") != "observed" else NOW], width=0.62)
            for b, d in zip(bars, (r["before_display"], r["now_display"])):
                ax.text(b.get_x() + b.get_width() / 2.0, b.get_height() + top * 0.03, d, ha="center", va="bottom", fontsize=8.5, color=INK, fontweight="bold")
            ax.set_ylim(0, top * 1.28)
            ax.set_xlim(-0.6, 1.6)
            ax.set_xticks([0, 1])
            ax.set_xticklabels(["Comparison", "This period"], fontsize=8)
            ax.set_yticks([])
            ax.spines["left"].set_visible(False)
            name = r["label"] + (" (%s)" % r["basis"] if r.get("basis") != "observed" else "")
            sub = r.get("change_display")
            ax.set_title(_wrap(name, 30) + ("\n" + sub if sub else ""), fontsize=8.5, loc="left", color=INK)
        fig.suptitle(title, x=0.01, ha="left", fontsize=11, fontweight="bold", color=INK)
        fig.tight_layout(rect=(0, 0, 1, 0.94))
        return _save(plt, fig, path)


def family_chart(fam, path, currency):
    """Horizontal bars for one measure across the things it was measured for, largest first."""
    rows = [r for r in fam.get("rows") or [] if r.get("value") is not None]
    if len(rows) < 2 or not any(r["value"] for r in rows):
        return False
    plt = _plt()
    from matplotlib.ticker import FuncFormatter, MaxNLocator
    with plt.rc_context(RC):
        fig, ax = plt.subplots(figsize=(7.8, 0.44 * len(rows) + 1.3))
        ys = list(range(len(rows)))[::-1]
        vals = [r["value"] for r in rows]
        bars = ax.barh(ys, vals, color=[EST if r.get("basis") != "observed" else NOW for r in rows], height=0.62)
        span = max(abs(v) for v in vals) or 1.0
        for b, r in zip(bars, rows):
            v = r["value"]
            ax.text(v + span * 0.012 * (1 if v >= 0 else -1), b.get_y() + b.get_height() / 2.0, r["display"] + (" (%s)" % r["basis"] if r.get("basis") != "observed" else ""),
                    va="center", ha="left" if v >= 0 else "right", fontsize=8.5, color=INK, fontweight="bold")
        ax.set_yticks(ys)
        ax.set_yticklabels([_wrap(r["label"], 34) for r in rows], fontsize=8.5)
        lo, hi = min(0.0, min(vals)), max(0.0, max(vals))
        ax.set_xlim(lo - (span * 0.2 if lo < 0 else 0), hi + span * 0.24)
        cls = fam.get("cls")
        if cls in ("currency", "count"):
            ax.xaxis.set_major_locator(MaxNLocator(5))
            ax.xaxis.set_major_formatter(FuncFormatter(lambda v, _p: axis_label(v, cls, currency)))
            ax.grid(axis="x", color=GRID, alpha=0.8)
        else:
            ax.set_xticks([])
            ax.spines["bottom"].set_visible(False)
        ax.tick_params(axis="y", length=0)
        title = fam.get("title") or fam.get("group") or ""
        if fam.get("group") and fam["group"].lower() not in title.lower():
            title = u"%s · %s" % (fam["group"], title)
        if fam.get("of", 0) > len(rows):
            title += " (largest %d of %d)" % (len(rows), fam["of"])
        fig.suptitle(_wrap(title, 100), x=0.01, ha="left", fontsize=10.5, fontweight="bold", color=INK)
        fig.tight_layout(rect=(0, 0, 1, 0.97 - 0.035 * title.count("\n")))
        return _save(plt, fig, path)


def section_charts(section, out_dir, currency, log=None):
    """The charts a section supports: [{path, title, kind}]. A section with nothing to chart returns []."""
    from bmm.report import model
    facts = model.facts_of(section)
    key = section.get("key") or "section"
    out = []
    rows = model.compare_rows(facts)
    if len(rows) >= 2:
        p = os.path.join(out_dir, "%s-compare.png" % key)
        title = u"%s: this period against the comparison period" % model.clean(section.get("title"))
        try:
            if compare_chart(rows, p, title):
                out.append({"path": p, "title": title, "kind": "compare"})
        except Exception as e:  # a chart that cannot be drawn is left out, never faked
            if log:
                log("chart %s-compare could not be drawn: %s" % (key, e))
    for i, fam in enumerate(model.families(facts, limit=2)):
        p = os.path.join(out_dir, "%s-bars-%d.png" % (key, i + 1))
        try:
            if family_chart(fam, p, currency):
                t = fam["title"] if not fam.get("group") or fam["group"].lower() in fam["title"].lower() else u"%s · %s" % (fam["group"], fam["title"])
                out.append({"path": p, "title": t, "kind": "bars"})
        except Exception as e:
            if log:
                log("chart %s-bars-%d could not be drawn: %s" % (key, i + 1, e))
    return out
