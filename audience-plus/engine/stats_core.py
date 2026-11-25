"""
Statistics used by the Audience+ insight engine. Kept separate so each function can be tested on its
own, and so the scenarios read as business logic rather than arithmetic.

Everything here is deliberately conservative: an agency puts these numbers in front of a client, so a
wide interval or a "cannot tell yet" is always preferable to a confident wrong number.
"""
from __future__ import annotations

import math
from typing import Iterable, Sequence

import numpy as np

Z95 = 1.959963984540054


def wilson(k: float, n: float, z: float = Z95) -> tuple[float | None, float | None]:
    """
    Wilson score interval for a proportion. Used instead of the normal approximation because dealer
    and campaign cells are often small, and the normal interval can run below 0 or above 1 there.
    """
    if n <= 0:
        return (None, None)
    p = k / n
    d = 1 + z * z / n
    centre = (p + z * z / (2 * n)) / d
    half = (z / d) * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))
    return (max(0.0, centre - half), min(1.0, centre + half))


def two_proportion_z(k1: float, n1: float, k2: float, n2: float) -> tuple[float | None, float | None]:
    """
    Two-sided two-proportion z-test. Returns (z, p). `None` when either arm is empty — "cannot
    evaluate", which the caller must not read as "no difference".
    """
    if n1 <= 0 or n2 <= 0:
        return (None, None)
    p1, p2 = k1 / n1, k2 / n2
    pool = (k1 + k2) / (n1 + n2)
    se = math.sqrt(pool * (1 - pool) * (1 / n1 + 1 / n2))
    if se == 0:
        return (None, None)
    z = (p1 - p2) / se
    return (z, 2 * (1 - _norm_cdf(abs(z))))


def _norm_cdf(x: float) -> float:
    return 0.5 * (1 + math.erf(x / math.sqrt(2)))


def benjamini_hochberg(pvals: Sequence[float | None], q: float = 0.10) -> list[bool]:
    """
    Benjamini-Hochberg step-up. The engine tests a dozen things at once, so without this roughly one
    in twenty "findings" would be noise promoted to a recommendation. Entries that are None (not
    evaluable) are never marked significant and do not count toward the family size.
    """
    idx = [i for i, p in enumerate(pvals) if p is not None]
    out = [False] * len(pvals)
    if not idx:
        return out
    ordered = sorted(idx, key=lambda i: pvals[i])  # type: ignore[index]
    m = len(ordered)
    cutoff = -1
    for rank, i in enumerate(ordered, start=1):
        if pvals[i] <= q * rank / m:  # type: ignore[operator]
            cutoff = rank
    for rank, i in enumerate(ordered, start=1):
        if rank <= cutoff:
            out[i] = True
    return out


def shrink(k: float, n: float, prior_rate: float, prior_strength: float = 20.0) -> float:
    """
    Empirical-Bayes (beta-binomial) shrinkage toward the brand's own overall rate.

    This is what stops a dealer who closed 2 of 2 leads topping the league table above a dealer who
    closed 40 of 100. `prior_strength` is "how many leads of evidence the prior is worth" — 20 is
    about one good week for a single dealer.
    """
    a = prior_rate * prior_strength
    b = (1 - prior_rate) * prior_strength
    return (k + a) / (n + a + b)


def bootstrap_ci(values: Sequence[float], stat=np.mean, n_boot: int = 2000, seed: int = 7) -> tuple[float | None, float | None]:
    """Percentile bootstrap, for statistics with no closed-form interval (medians, ratios of sums)."""
    v = np.asarray([x for x in values if x is not None and np.isfinite(x)], dtype=float)
    if v.size < 8:
        return (None, None)
    rng = np.random.default_rng(seed)
    draws = [float(stat(rng.choice(v, size=v.size, replace=True))) for _ in range(n_boot)]
    return (float(np.percentile(draws, 2.5)), float(np.percentile(draws, 97.5)))


def auc(scores: Sequence[float], y: Sequence[int]) -> float | None:
    """
    Rank-based AUC with exact tie handling. Returns None when one class is absent, never 0.5 — an
    unevaluable model must not look like a coin flip, because 0.5 reads as "measured and useless"
    while None reads as "not measured".
    """
    s = np.asarray(scores, dtype=float)
    t = np.asarray(y, dtype=int)
    pos, neg = int((t == 1).sum()), int((t == 0).sum())
    if pos == 0 or neg == 0:
        return None
    order = np.argsort(s, kind="mergesort")
    ranks = np.empty_like(s, dtype=float)
    sorted_s = s[order]
    i = 0
    while i < len(sorted_s):
        j = i
        while j + 1 < len(sorted_s) and sorted_s[j + 1] == sorted_s[i]:
            j += 1
        ranks[order[i : j + 1]] = (i + j) / 2.0 + 1.0
        i = j + 1
    return float((ranks[t == 1].sum() - pos * (pos + 1) / 2.0) / (pos * neg))


def brier(p: Sequence[float], y: Sequence[int]) -> float | None:
    """Mean squared error of probabilities. Lower is better; compare against the base-rate Brier."""
    a = np.asarray(p, dtype=float)
    t = np.asarray(y, dtype=float)
    if a.size == 0:
        return None
    return float(np.mean((a - t) ** 2))


def lag_correlation(a: Sequence[float], b: Sequence[float], max_lag: int = 21) -> tuple[int | None, float | None]:
    """
    Best lag of series `a` against `b` by Pearson correlation, searching 0..max_lag days.

    Interpretation matters: this says demand moved and leads followed N days later, which is a timing
    hint for planning, NOT evidence that one caused the other.
    """
    x = np.asarray(a, dtype=float)
    y = np.asarray(b, dtype=float)
    best: tuple[int | None, float | None] = (None, None)
    for lag in range(0, max_lag + 1):
        if len(x) - lag < 14:
            break
        xs, ys = x[: len(x) - lag], y[lag:]
        if np.std(xs) == 0 or np.std(ys) == 0:
            continue
        r = float(np.corrcoef(xs, ys)[0, 1])
        if best[1] is None or abs(r) > abs(best[1]):
            best = (lag, r)
    return best
