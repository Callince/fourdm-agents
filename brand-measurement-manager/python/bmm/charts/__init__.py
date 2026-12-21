"""Charts for the report and the deck (slice E, S10) — matplotlib, drawn from the tables the stages computed.

    charts_render {charts: [spec], out_dir}  → [{name, path|None, ok, issue}]

A chart is never drawn from nothing: a spec with an empty series returns ok=False ("empty series") and no image. After
drawing, every text on the figure (title, tick labels, legend, annotations) is measured against the canvas; a label
that falls outside it is a clipped label — the chart is redrawn once with shorter labels and a wider margin, and if a
label is still outside the canvas the chart is reported as failed rather than shipped.

Spec types: hbar {labels, values, colors?, unit?} · group {labels, series:[{name, values}]} · stacked_h {labels, series}
            funnel {labels, values} · lines {x, series:[{name, values, dashed?}], vline?} · curves {panels:[{title, x, y, marks:[{x,y,label}]}]}
"""
import os

C = ["#7c3aed", "#ec4899", "#06b6d4", "#f59e0b", "#10b981", "#3b82f6", "#f43f5e", "#84cc16"]
INK, MUTED, GRID = "#0f172a", "#64748b", "#e2e8f0"
NAMED = {"continue": "#10b981", "fix": "#f59e0b", "drop": "#f43f5e", "scale": "#10b981", "stop": "#f43f5e",  # scale/stop: the names older stored charts used
          "insufficient": "#94a3b8", "brand": "#7c3aed", "other": "#94a3b8", "good": "#10b981", "watch": "#f59e0b", "poor": "#f43f5e", "na": "#cbd5e1"}


def _plt():
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    plt.rcParams.update({"font.size": 9, "font.family": "DejaVu Sans", "axes.spines.top": False, "axes.spines.right": False, "axes.grid": True, "grid.alpha": 0.6, "grid.color": GRID,
                         "axes.edgecolor": "#cbd5e1", "axes.labelcolor": MUTED, "xtick.color": MUTED, "ytick.color": INK, "axes.titleweight": "bold", "axes.titlesize": 11, "axes.titlecolor": INK,
                         "axes.titlelocation": "left", "figure.dpi": 150, "legend.frameon": False, "axes.axisbelow": True})
    return plt


def _num(v):
    try:
        if v is None or isinstance(v, bool):
            return None
        f = float(v)
        return f if f == f and abs(f) != float("inf") else None
    except (TypeError, ValueError):
        return None


def _short(s, n):
    s = str(s if s is not None else "")
    return s if len(s) <= n else s[: max(1, n - 1)].rstrip() + "…"


def _fmt(v, unit):
    if v is None:
        return ""
    if unit == "%":
        return ("%.1f%%" if abs(v) < 10 else "%.0f%%") % v
    a = abs(v)
    if unit == "pts":
        return "%+.0f" % v
    s = "%.1f" % v if a < 10 and v != int(v) else "{:,.0f}".format(v)
    if a >= 1e7:
        s = "%.1f Cr" % (v / 1e7)
    elif a >= 1e5:
        s = "%.1f L" % (v / 1e5)
    elif a >= 1e4:
        s = "%.0fK" % (v / 1e3)
    return (unit + s) if unit in ("₹", "$", "€", "£") else s


def empty(spec):
    """True when there is nothing to draw."""
    t = spec.get("type")
    if t in ("hbar", "funnel"):
        vals = [_num(v) for v in spec.get("values") or []]
        return not any(v is not None and v != 0 for v in vals)
    if t in ("group", "stacked_h", "lines"):
        ser = spec.get("series") or []
        return not any(any(_num(v) not in (None, 0) for v in (s.get("values") or [])) for s in ser)
    if t == "curves":
        return not any(len(pn.get("x") or []) >= 2 and any(_num(v) not in (None, 0) for v in (pn.get("y") or [])) for pn in spec.get("panels") or [])
    return True


def _draw(plt, spec, maxlab, width):
    t = spec.get("type")
    unit = spec.get("unit") or ""
    title = _short(spec.get("title") or "", 90)
    if t == "hbar":
        rows = [(l, _num(v), c) for l, v, c in zip(spec.get("labels") or [], spec.get("values") or [], (spec.get("colors") or []) + [None] * 999) if _num(v) is not None][:18]
        fig, ax = plt.subplots(figsize=(width, max(2.2, 0.36 * len(rows) + 1.0)), constrained_layout=True)
        ys = list(range(len(rows)))[::-1]
        bars = ax.barh(ys, [r[1] for r in rows], color=[NAMED.get(r[2], r[2]) if r[2] else C[0] for r in rows], height=0.62)
        ax.set_yticks(ys)
        ax.set_yticklabels([_short(r[0], maxlab) for r in rows])
        ax.grid(axis="y", visible=False)
        ax.bar_label(bars, labels=[_fmt(r[1], unit) for r in rows], padding=3, fontsize=8, color=INK)
        ax.margins(x=0.14)
        ax.xaxis.set_major_formatter(plt.FuncFormatter(lambda v, _: _fmt(v, unit)))
        legend = spec.get("legend")
        if legend:
            import matplotlib.patches as mp
            ax.legend(handles=[mp.Patch(color=NAMED.get(k, k), label=v) for k, v in legend.items()], loc="lower right", fontsize=8, ncol=min(4, len(legend)))
    elif t in ("group", "stacked_h"):
        labels = [_short(l, maxlab) for l in spec.get("labels") or []][:14]
        ser = [s for s in spec.get("series") or [] if any(_num(v) is not None for v in s.get("values") or [])][:6]
        n = len(labels)
        if t == "group":
            fig, ax = plt.subplots(figsize=(width, max(2.4, 0.5 * n + 1.2)), constrained_layout=True)
            h = 0.8 / max(1, len(ser))
            for i, s in enumerate(ser):
                vals = [(_num(v) or 0.0) for v in (s.get("values") or [])[:n]]
                ys = [n - 1 - j + 0.4 - h * (i + 0.5) for j in range(len(vals))]
                b = ax.barh(ys, vals, height=h * 0.92, color=s.get("color") or C[i % len(C)], label=_short(s.get("name"), 34))
                ax.bar_label(b, labels=[_fmt(v, unit) for v in vals], padding=2, fontsize=7.5, color=INK)
            ax.set_yticks(range(n))
            ax.set_yticklabels(labels[::-1])
            ax.margins(x=0.14)
        else:
            fig, ax = plt.subplots(figsize=(width, max(2.4, 0.42 * n + 1.3)), constrained_layout=True)
            pos, neg = [0.0] * n, [0.0] * n
            for i, s in enumerate(ser):
                vals = [(_num(v) or 0.0) for v in (s.get("values") or [])[:n]] + [0.0] * n
                vals = vals[:n]
                left = [pos[j] if vals[j] >= 0 else neg[j] for j in range(n)]
                ax.barh([n - 1 - j for j in range(n)], vals, left=left, height=0.62, color=s.get("color") or NAMED.get(s.get("key"), C[i % len(C)]), label=_short(s.get("name"), 34))
                for j in range(n):
                    if vals[j] >= 0:
                        pos[j] += vals[j]
                    else:
                        neg[j] += vals[j]
            ax.set_yticks(range(n))
            ax.set_yticklabels(labels[::-1])
            ax.axvline(0, color="#94a3b8", lw=0.8)
        ax.grid(axis="y", visible=False)
        ax.xaxis.set_major_formatter(plt.FuncFormatter(lambda v, _: _fmt(v, unit)))
        ax.legend(loc="upper center", bbox_to_anchor=(0.5, -0.12), ncol=min(4, max(1, len(ser))), fontsize=8)
    elif t == "funnel":
        rows = [(l, _num(v)) for l, v in zip(spec.get("labels") or [], spec.get("values") or []) if _num(v) is not None][:8]
        fig, ax = plt.subplots(figsize=(width, max(2.2, 0.5 * len(rows) + 0.9)), constrained_layout=True)
        top = max(r[1] for r in rows) or 1.0
        for i, (l, v) in enumerate(rows):
            y = len(rows) - 1 - i
            w = v / top
            ax.barh(y, w, left=(1 - w) / 2, height=0.7, color=C[i % len(C)], alpha=0.92)
            prev = rows[i - 1][1] if i else None
            txt = "{:,.0f}".format(v) + ("  ·  %.1f%% of the step before" % (100.0 * v / prev) if prev else "")
            ax.text(0.5, y, txt, ha="center", va="center", fontsize=8.5, color="white" if w > 0.45 else INK, fontweight="bold")
        ax.set_yticks(range(len(rows)))
        ax.set_yticklabels([_short(r[0], maxlab) for r in rows][::-1])
        ax.set_xlim(0, 1)
        ax.set_xticks([])
        ax.grid(visible=False)
        ax.spines["bottom"].set_visible(False)
    elif t == "lines":
        fig, ax = plt.subplots(figsize=(width, 3.0), constrained_layout=True)
        x = [str(v) for v in spec.get("x") or []]
        for i, s in enumerate(spec.get("series") or []):
            vals = [_num(v) for v in s.get("values") or []][:len(x)]
            ax.plot(range(len(vals)), vals, color=s.get("color") or C[i % len(C)], lw=2, ls="--" if s.get("dashed") else "-", label=_short(s.get("name"), 40))
        step = max(1, len(x) // 8)
        ax.set_xticks(range(0, len(x), step))
        ax.set_xticklabels([_short(v, 10) for v in x[::step]], rotation=0)
        if spec.get("vline") is not None:
            ax.axvline(spec["vline"], color=MUTED, lw=1, ls=":")
        ax.yaxis.set_major_formatter(plt.FuncFormatter(lambda v, _: _fmt(v, unit)))
        ax.legend(loc="upper left", fontsize=8)
    elif t == "curves":
        panels = [pn for pn in spec.get("panels") or [] if len(pn.get("x") or []) >= 2][:6]
        cols = min(3, len(panels))
        rows_n = (len(panels) + cols - 1) // cols
        fig, axes = plt.subplots(rows_n, cols, figsize=(width, 2.5 * rows_n + 0.3), constrained_layout=True, squeeze=False)
        for i, pn in enumerate(panels):
            ax = axes[i // cols][i % cols]
            ax.plot(pn["x"], pn["y"], color=C[i % len(C)], lw=2)
            for j, mk in enumerate(pn.get("marks") or []):
                if _num(mk.get("x")) is None or _num(mk.get("y")) is None:
                    continue
                ax.scatter([mk["x"]], [mk["y"]], s=34, color=INK if j == 0 else C[4], zorder=3, label=_short(mk.get("label"), 22) if i == 0 else None)
            ax.set_title(_short(pn.get("title"), 30), fontsize=9)
            ax.xaxis.set_major_formatter(plt.FuncFormatter(lambda v, _: _fmt(v, unit)))
            ax.tick_params(labelsize=7.5)
            ax.set_xlabel(_short(spec.get("xlabel") or "", 40), fontsize=7.5)
        for k in range(len(panels), rows_n * cols):
            axes[k // cols][k % cols].axis("off")
        if panels and (panels[0].get("marks")):
            fig.legend(loc="outside lower center", ncol=3, fontsize=8)
        if title:
            fig.suptitle(title, x=0.01, ha="left", fontsize=11, fontweight="bold", color=INK)
        return fig
    else:
        return None
    if title:
        ax.set_title(title)
    if spec.get("xlabel"):
        ax.set_xlabel(_short(spec["xlabel"], 70))
    return fig


def clipped(fig):
    """What was drawn outside the canvas, if anything: the tight bounding box of every artist against the figure."""
    fig.canvas.draw()
    r = fig.canvas.get_renderer()
    bb = fig.get_tightbbox(r)
    w, h = fig.get_size_inches()
    tol = 0.03
    out = []
    if bb.x0 < -tol:
        out.append("left edge by %.2f in" % -bb.x0)
    if bb.x1 > w + tol:
        out.append("right edge by %.2f in" % (bb.x1 - w))
    if bb.y0 < -tol:
        out.append("bottom edge by %.2f in" % -bb.y0)
    if bb.y1 > h + tol:
        out.append("top edge by %.2f in" % (bb.y1 - h))
    return out


def render(spec, out_dir):
    name = spec.get("name") or "chart"
    if empty(spec):
        return {"name": name, "path": None, "ok": False, "issue": "empty series — the chart was left out"}
    plt = _plt()
    issue = None
    for maxlab, width in ((38, 7.4), (26, 8.2)):
        fig = _draw(plt, spec, maxlab, width)
        if fig is None:
            return {"name": name, "path": None, "ok": False, "issue": "unknown chart type %r" % spec.get("type")}
        bad = clipped(fig)
        if not bad:
            path = os.path.join(out_dir, name + ".png")
            fig.savefig(path, dpi=170, facecolor="white")
            plt.close(fig)
            return {"name": name, "path": path, "ok": True, "issue": None}
        issue = "clipped labels — drawn past the %s" % "; ".join(bad[:3])
        plt.close(fig)
    return {"name": name, "path": None, "ok": False, "issue": issue}


def render_all(specs, out_dir):
    os.makedirs(out_dir, exist_ok=True)
    out = []
    for s in specs or []:
        try:
            out.append(render(s, out_dir))
        except Exception as e:
            out.append({"name": s.get("name") or "chart", "path": None, "ok": False, "issue": "could not be drawn: %s" % e})
    return out


def cmd_render(inp):
    return render_all(inp.get("charts") or [], inp["out_dir"])


COMMANDS = {"charts_render": cmd_render}
