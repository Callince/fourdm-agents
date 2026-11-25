"""Colour science for the build: OKLCH, WCAG 2 and APCA contrast, harmony,
tonal scales, and palettes measured from the photography.

Contrast is judged twice. WCAG 2.x (the legal floor, and what the browser gate
checks) and APCA-W3 0.0.98G (the perceptual model WCAG 3 is built on, which is
stricter on mid-tones and on light text on dark, and knows that a 14px body
line needs more than a 48px headline). A pair that passes WCAG and fails APCA
is reported as advisory, with the nearest fix that passes both.

Fixes move only OKLCH lightness — hue and chroma are the brand's — and are
gamut-mapped back to sRGB, so a corrected colour is still recognisably the
brand colour, not a grey.
"""
from __future__ import annotations

import math
import os

import numpy as np
from coloraide import Color

# ----------------------------------------------------------------- helpers --

def _hex(c: Color) -> str:
    return c.convert('srgb').fit('srgb', method='oklch-chroma').to_string(hex=True, alpha=False)


def parse(value: str) -> Color | None:
    try:
        return Color(str(value).strip())
    except Exception:
        return None


def oklch(value) -> list[float]:
    c = parse(value)
    if c is None:
        return []
    l, ch, h = c.convert('oklch').coords()
    return [round(l, 4), round(ch, 4), round(0.0 if math.isnan(h) else h, 2)]


# --------------------------------------------------------------- contrast --

def wcag(fg, bg) -> float:
    a, b = parse(fg), parse(bg)
    if a is None or b is None:
        return 0.0
    return round(a.contrast(b, method='wcag21'), 2)


# APCA-W3 0.0.98G-4g constants (Myndex, the reference implementation).
_A = dict(main_trc=2.4, sr=0.2126729, sg=0.7151522, sb=0.0721750,
          norm_bg=0.56, norm_txt=0.57, rev_txt=0.62, rev_bg=0.65,
          blk_thrs=0.022, blk_clmp=1.414, scale=1.14, lo_off=0.027, lo_clip=0.1, delta_min=0.0005)


def _apca_y(c: Color) -> float:
    r, g, b = c.convert('srgb').fit('srgb').coords()
    y = (_A['sr'] * max(r, 0) ** _A['main_trc'] + _A['sg'] * max(g, 0) ** _A['main_trc']
         + _A['sb'] * max(b, 0) ** _A['main_trc'])
    if y < _A['blk_thrs']:
        y += (_A['blk_thrs'] - y) ** _A['blk_clmp']
    return y


def apca(fg, bg) -> float:
    """Lc. Positive: dark text on a light ground. Negative: light on dark."""
    a, b = parse(fg), parse(bg)
    if a is None or b is None:
        return 0.0
    yt, yb = _apca_y(a), _apca_y(b)
    if abs(yb - yt) < _A['delta_min']:
        return 0.0
    if yb > yt:
        s = (yb ** _A['norm_bg'] - yt ** _A['norm_txt']) * _A['scale']
        out = 0.0 if s < _A['lo_clip'] else s - _A['lo_off']
    else:
        s = (yb ** _A['rev_bg'] - yt ** _A['rev_txt']) * _A['scale']
        out = 0.0 if s > -_A['lo_clip'] else s + _A['lo_off']
    return round(out * 100, 1)


# What each use needs. Body: WCAG 4.5 and APCA Lc 75 (Lc 90 preferred for
# long-form). Large/headline and UI marks: WCAG 3.0 and Lc 60. Non-text
# (borders, icons): WCAG 3.0 and Lc 45.
NEEDS = {
    'body': (4.5, 75.0),
    'large': (3.0, 60.0),
    'ui': (3.0, 60.0),
    'nontext': (3.0, 45.0),
}


def judge(fg, bg, use='body') -> dict:
    need_w, need_a = NEEDS.get(use, NEEDS['body'])
    w, lc = wcag(fg, bg), apca(fg, bg)
    return {'fg': _norm(fg), 'bg': _norm(bg), 'wcag': w, 'apca': lc, 'use': use,
            'need_wcag': need_w, 'need_apca': need_a,
            'passes_wcag_aa': w >= need_w, 'passes_apca_body': abs(lc) >= need_a}


def _norm(v):
    c = parse(v)
    return _hex(c) if c is not None else str(v)


def fix(fg, bg, use='body', keep='fg') -> dict | None:
    """The nearest colour to `fg` (or `bg` with keep='fg'→'bg') that passes both
    WCAG and APCA for this use, changing only OKLCH lightness. None if nothing
    in range passes (the pair needs a different colour, not a nudge)."""
    need_w, need_a = NEEDS.get(use, NEEDS['body'])
    move = parse(fg if keep == 'fg' else bg)
    other = bg if keep == 'fg' else fg
    if move is None or parse(other) is None:
        return None
    l0, c0, h0 = move.convert('oklch').coords()
    h0 = 0.0 if math.isnan(h0) else h0

    def ok(l):
        cand = _hex(Color('oklch', [l, c0, h0]))
        pair = (cand, other) if keep == 'fg' else (other, cand)
        return wcag(*pair) >= need_w and abs(apca(*pair)) >= need_a, cand

    best = None
    for direction in (-1, 1):            # darker first, then lighter
        for step in range(1, 101):
            l = l0 + direction * step * 0.01
            if l < 0 or l > 1:
                break
            good, cand = ok(l)
            if good:
                if best is None or abs(l - l0) < best[0]:
                    best = (abs(l - l0), cand, l)
                break
    if best is None:
        return None
    pair = (best[1], other) if keep == 'fg' else (other, best[1])
    return {'from': _norm(fg if keep == 'fg' else bg), 'to': best[1], 'delta_l': round(best[0], 3),
            'wcag': wcag(*pair), 'apca': apca(*pair), 'use': use}


# ---------------------------------------------------------------- harmony --

def harmony(hexes) -> str:
    """How the chromatic colours relate, by OKLCH hue."""
    hues = []
    for h in hexes:
        l, c, hue = oklch(h) or [0, 0, 0]
        if c >= 0.04:                    # greys have no hue worth naming
            hues.append(hue)
    if len(hues) < 2:
        return 'monochrome' if hues else 'neutral'
    def gap(a, b):
        d = abs(a - b) % 360
        return min(d, 360 - d)
    spread = max(gap(a, b) for a in hues for b in hues)
    if spread <= 40:
        return 'analogous'
    if any(150 <= gap(a, b) <= 210 for a in hues for b in hues):
        return 'complementary' if len(hues) == 2 else 'split-complementary'
    if any(100 <= gap(a, b) <= 140 for a in hues for b in hues):
        return 'triadic'
    return 'contrasting'


def scale(value, steps=(50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950)) -> dict:
    """A tonal scale in OKLCH: same hue, lightness stepped perceptually evenly,
    chroma eased off at the extremes so the light tints don't go neon and the
    darks don't go muddy. The brand colour lands on its nearest step."""
    c = parse(value)
    if c is None:
        return {}
    l0, c0, h0 = c.convert('oklch').coords()
    h0 = 0.0 if math.isnan(h0) else h0
    out = {}
    for s in steps:
        l = 0.98 - (s / 1000) * 0.84            # 50 → 0.938 … 950 → 0.182
        bell = 1 - abs(l - 0.6) * 1.1            # most chroma mid-scale
        ch = max(0.0, c0 * max(0.25, min(1.0, bell)))
        out[str(s)] = _hex(Color('oklch', [l, ch, h0]))
    nearest = min(steps, key=lambda s: abs((0.98 - (s / 1000) * 0.84) - l0))
    out[str(nearest)] = _norm(value)
    return out


# ------------------------------------------------------- palettes from images --

def _srgb_to_oklab(rgb: np.ndarray) -> np.ndarray:
    """rgb in 0..1, shape (n, 3) → OKLab (n, 3). Björn Ottosson's matrices."""
    lin = np.where(rgb <= 0.04045, rgb / 12.92, ((rgb + 0.055) / 1.055) ** 2.4)
    m1 = np.array([[0.4122214708, 0.5363325363, 0.0514459929],
                   [0.2119034982, 0.6806995451, 0.1073969566],
                   [0.0883024619, 0.2817188376, 0.6299787005]])
    lms = np.cbrt(lin @ m1.T)
    m2 = np.array([[0.2104542553, 0.7936177850, -0.0040720468],
                   [1.9779984951, -2.4285922050, 0.4505937099],
                   [0.0259040371, 0.7827717662, -0.8086757660]])
    return lms @ m2.T


def image_palette(path: str, k: int = 6) -> list[dict]:
    """Dominant colours of a picture, clustered in OKLab (perceptually even, so
    a cluster is a colour a person would name), with each colour's share."""
    from PIL import Image
    from sklearn.cluster import KMeans
    im = Image.open(path).convert('RGB')
    im.thumbnail((160, 160))
    px = np.asarray(im, dtype=np.float64).reshape(-1, 3) / 255.0
    if len(px) < k:
        return []
    lab = _srgb_to_oklab(px)
    km = KMeans(n_clusters=k, n_init=4, random_state=7).fit(lab)
    counts = np.bincount(km.labels_, minlength=k)
    out = []
    for i in np.argsort(-counts):
        mean_rgb = px[km.labels_ == i].mean(axis=0)
        hx = '#%02x%02x%02x' % tuple(int(round(v * 255)) for v in mean_rgb)
        out.append({'hex': hx, 'share': round(float(counts[i]) / len(px), 3), 'oklch': oklch(hx)})
    return out


def brand_distance(a, b) -> float:
    """ΔE OK (×100) — how far a picture's colour is from a brand colour."""
    ca, cb = parse(a), parse(b)
    if ca is None or cb is None:
        return 999.0
    return round(ca.delta_e(cb, method='ok') * 100, 1)


# --------------------------------------------------------------------- ops --

def analyse(args):
    """args: roles {name: colour}, pairs [[fg_role, bg_role, use]], images [paths]."""
    roles = {k: _norm(v) for k, v in (args.get('roles') or {}).items() if parse(v) is not None}
    pairs, fixes = [], []
    for fg_r, bg_r, use in args.get('pairs') or []:
        if fg_r not in roles or bg_r not in roles:
            continue
        j = judge(roles[fg_r], roles[bg_r], use)
        j['role'] = f'{fg_r} on {bg_r}'
        pairs.append(j)
        if not (j['passes_wcag_aa'] and j['passes_apca_body']):
            f = fix(roles[fg_r], roles[bg_r], use)
            if f:
                f['role'] = j['role']
                f['fg_role'], f['bg_role'] = fg_r, bg_r
                f['severity'] = 'error' if not j['passes_wcag_aa'] else 'advisory'
                fixes.append(f)
    photos = []
    for p in (args.get('images') or [])[:40]:
        if not os.path.exists(p):
            continue
        try:
            pal = image_palette(p, k=int(args.get('k') or 5))
        except Exception as e:                  # a corrupt download is not a build failure
            photos.append({'file': p, 'error': str(e)[:120]})
            continue
        brand = [v for k, v in roles.items() if k in ('accent', 'ink', 'surface', 'accent-ink')]
        fit = min((brand_distance(c['hex'], b) for c in pal[:3] for b in brand), default=None)
        photos.append({'file': p, 'palette': pal, 'brand_fit': fit})
    chroma = [v for v in roles.values()]
    return {
        'roles': roles,
        'oklch': {k: oklch(v) for k, v in roles.items()},
        'harmony': harmony(chroma),
        'pairs': pairs,
        'fixes': fixes,
        'scales': {k: scale(v) for k, v in roles.items() if k in ('accent', 'ink', 'accent-ink', 'surface')},
        'photos': photos,
    }


OPS = {
    'colour.analyse': analyse,
    'colour.judge': lambda a: judge(a['fg'], a['bg'], a.get('use', 'body')),
    'colour.fix': lambda a: fix(a['fg'], a['bg'], a.get('use', 'body'), a.get('keep', 'fg')),
    'colour.scale': lambda a: scale(a['colour']),
    'colour.image_palette': lambda a: image_palette(a['file'], int(a.get('k') or 6)),
}
