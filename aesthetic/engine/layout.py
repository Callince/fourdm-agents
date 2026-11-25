"""Composition by constraint (kiwisolver, the Cassowary solver Apple's Auto
Layout is built on).

A section is a frame on a column grid with a baseline. Its parts (copy block,
headline, call to action, media, logo) are boxes, and the composition is a set
of rules with strengths:

    required   inside the frame, on the grid, nothing overlaps, clear-space
    strong     media at its aspect ratio, copy at the reading measure,
               the copy's optical centre on the media's
    medium     generous rather than tight: space toward the section spacing
    weak       symmetry and balance

The solver returns exact positions; every vertical value is snapped to the
baseline so the rhythm holds. Rules it could only meet weakly are listed, so
the specification says which compromise the layout made and why.
"""
from __future__ import annotations

import kiwisolver as kiwi

RATIO = {'1:1': 1, '4:5': 1.25, '3:4': 4 / 3, '2:3': 1.5, '9:16': 16 / 9, '16:9': 9 / 16,
         '21:9': 9 / 21, '4:3': 0.75, '3:2': 2 / 3}


def snap(v, base):
    return round(v / base) * base if base else v


class Box:
    def __init__(self, name):
        self.name = name
        self.x, self.y, self.w, self.h = (kiwi.Variable(f'{name}.{k}') for k in 'xywh')

    @property
    def right(self):
        return self.x + self.w

    @property
    def bottom(self):
        return self.y + self.h

    def value(self, base):
        return {'name': self.name, 'x': round(self.x.value(), 1), 'y': snap(self.y.value(), base),
                'w': round(self.w.value(), 1), 'h': round(self.h.value(), 1)}


def grid(frame_w, columns=12, gutter=24, margin=None):
    margin = gutter if margin is None else margin
    inner = frame_w - 2 * margin
    col = (inner - gutter * (columns - 1)) / columns
    return {'margin': margin, 'gutter': gutter, 'col': col, 'columns': columns,
            'x': lambda c: margin + c * (col + gutter),             # left edge of column c (0-based)
            'span': lambda n: n * col + (n - 1) * gutter}


def solve_section(args) -> dict:
    """args: pattern, frame_w, columns, gutter, baseline, space (section padding),
    copy_h (measured height of the copy block), cta_h, media_ratio, measure_px,
    logo_h, side ('left'|'right' for the copy in a split)."""
    W = float(args.get('frame_w') or 1440)
    base = float(args.get('baseline') or 8)
    G = grid(W, int(args.get('columns') or 12), float(args.get('gutter') or 24), args.get('margin'))
    pattern = args.get('pattern') or 'split'
    space = snap(float(args.get('space') or 96), base)
    copy_h = float(args.get('copy_h') or 240)
    cta_h = float(args.get('cta_h') or 52)
    measure = float(args.get('measure_px') or 640)
    ratio = RATIO.get(args.get('media_ratio') or '4:5', 1.25)
    phone = W < 760

    s = kiwi.Solver()
    frame_h = kiwi.Variable('frame.h')
    copy, cta, media = Box('copy'), Box('cta'), Box('media')
    req = lambda c: s.addConstraint(c | 'required')
    strong = lambda c: s.addConstraint(c | 'strong')
    medium = lambda c: s.addConstraint(c | 'medium')
    weak = lambda c: s.addConstraint(c | 'weak')
    notes = []

    for b in (copy, cta, media):
        req(b.x >= G['margin']); req(b.right <= W - G['margin']); req(b.w >= 0); req(b.h >= 0); req(b.y >= space)
    req(copy.h == copy_h); req(cta.h == cta_h)
    req(cta.x == copy.x)
    req(cta.y >= copy.bottom + 3 * base)                     # the CTA sits a clear step below its copy
    strong(cta.y == copy.bottom + 4 * base)
    strong(cta.w == min(320.0, measure))

    if phone or pattern in ('hero-stack', 'editorial', 'quote', 'band'):
        # Stacked: copy over media, full-bleed within the margins.
        req(copy.x == G['margin']); strong(copy.w == min(measure, G['span'](G['columns'])))
        req(media.x == G['margin']); req(media.w == G['span'](G['columns']))
        req(media.y >= cta.bottom + 6 * base)
        strong(media.y == cta.bottom + 8 * base)
        strong(media.h == media.w * min(ratio, 1.0 if phone else 0.6))
        req(frame_h >= media.bottom + space)
        weak(frame_h == media.bottom + space)
    else:
        # Split on the grid: copy across 5 columns, media across 6, one column of air.
        left_copy = (args.get('side') or 'left') == 'left'
        cs, ms = (0, 6) if left_copy else (7, 0)
        req(copy.x == G['x'](cs)); strong(copy.w == min(measure, G['span'](5)))
        req(copy.w <= G['span'](6))
        req(media.x == G['x'](ms)); req(media.w == G['span'](6 if left_copy else 6))
        req(media.y == space)
        strong(media.h == media.w * ratio)
        req(media.h <= 0.9 * 900)                                # a split's media never outgrows a laptop screen
        # Optical centre: the copy block sits slightly above the media's true centre.
        group_top, group_bottom = copy.y, cta.bottom
        strong((group_top + group_bottom) / 2 == media.y + media.h * 0.46)
        req(frame_h >= media.bottom + space)
        req(frame_h >= cta.bottom + space)
        weak(frame_h == media.bottom + space)
        # Copy and media must not collide.
        req(copy.right + G['gutter'] <= media.x) if left_copy else req(media.right + G['gutter'] <= copy.x)

    s.updateVariables()
    boxes = [b.value(base) for b in (copy, cta, media)]
    fh = snap(frame_h.value(), base)
    by = {b['name']: b for b in boxes}
    # What had to give.
    if by['media']['h'] + 0.5 < round(by['media']['w'] * (min(ratio, 1.0) if phone else ratio), 1) and not phone:
        notes.append(f'media held below its {args.get("media_ratio") or "4:5"} ratio to fit a laptop screen')
    if by['copy']['w'] + 0.5 < min(measure, G['span'](5)):
        notes.append('copy narrower than the reading measure')
    return {'frame': {'w': W, 'h': fh}, 'boxes': boxes, 'baseline': base,
            'grid': {k: (round(v, 2) if isinstance(v, float) else v) for k, v in G.items() if not callable(v)},
            'satisfied': ['inside frame', 'on grid', 'no overlap', 'cta clear-space', 'baseline snapped'],
            'relaxed': notes,
            'tokens': {'space': space, 'copy_offset': by['copy']['y'] - space, 'media_h': by['media']['h'],
                       'min_h': fh}}


def rhythm(args) -> dict:
    """Snap a set of spacing values to the baseline and check they form a
    usable scale (each step distinguishable from the next: ≥ 1.25×)."""
    base = float(args.get('baseline') or 8)
    vals = {k: float(v) for k, v in (args.get('values') or {}).items() if v is not None}
    snapped = {k: max(base / 2, snap(v, base / 2 if v < 2 * base else base)) for k, v in vals.items()}
    ordered = sorted(snapped.items(), key=lambda kv: kv[1])
    close = [f'{a[0]} {a[1]:.0f}px ≈ {b[0]} {b[1]:.0f}px' for a, b in zip(ordered, ordered[1:]) if a[1] and b[1] / a[1] < 1.25]
    return {'baseline': base, 'snapped': snapped, 'too_close': close}


OPS = {
    'layout.section': solve_section,
    'layout.rhythm': rhythm,
}
