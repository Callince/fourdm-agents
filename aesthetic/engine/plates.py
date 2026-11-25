"""Art-direction plates drawn with Skia.

Where a section has no photograph yet, the page shows a plate: an abstract
composition in the brand's own colours that holds the space the photograph
will take, at the photograph's ratio. Drawn with Skia (the engine Chrome and
Figma render with) rather than a CSS gradient, so the plate has real depth —
soft colour fields blended in a perceptual space, a single drawn mark, and a
fine film grain — and the same composition is written twice:

    .jpg   for the page (raster, with grain; ~60–120 KB)
    .svg   for Figma and print (pure vector, no grain)

Every plate is deterministic from its seed: rebuilding draws the same plate.
"""
from __future__ import annotations

import hashlib
import os
import random

import skia
from coloraide import Color

STYLES = ('fields', 'arc', 'editorial', 'duotone')


def _rgba(hexv, alpha=1.0):
    c = Color(hexv).convert('srgb').fit('srgb')
    r, g, b = (int(round(max(0, min(1, v)) * 255)) for v in c.coords())
    return skia.Color(r, g, b, int(alpha * 255))


def _mix(a, b, t):
    return Color(a).mix(b, t, space='oklab').convert('srgb').fit('srgb').to_string(hex=True, alpha=False)


def _tone(hexv, dl):
    c = Color(hexv).convert('oklch')
    c['lightness'] = max(0.04, min(0.98, c['lightness'] + dl))
    return c.convert('srgb').fit('srgb', method='oklch-chroma').to_string(hex=True, alpha=False)


def draw(canvas, w, h, palette, rnd, style, raster=True):
    pal = [p for p in palette if p] or ['#d9d4cc', '#8a8f98', '#2c2f36']
    base, a, b = pal[0], pal[1 % len(pal)], pal[2 % len(pal)]
    paint = skia.Paint(AntiAlias=True)

    # The ground: a two-stop gradient between the base and a quiet mix toward the
    # accent, at an angle taken from the seed.
    ground_end = _mix(base, a, 0.18 + rnd.random() * 0.14)
    angle = rnd.choice([(0, 0, w, h), (w, 0, 0, h), (0, 0, 0, h), (0, h, w, 0)])
    paint.setShader(skia.GradientShader.MakeLinear(
        [skia.Point(angle[0], angle[1]), skia.Point(angle[2], angle[3])],
        [_rgba(base), _rgba(ground_end)]))
    canvas.drawRect(skia.Rect.MakeWH(w, h), paint)
    paint = skia.Paint(AntiAlias=True)

    if style == 'duotone':
        paint.setColor(_rgba(_tone(b, -0.05), 0.92))
        split = w * (0.38 + rnd.random() * 0.2)
        canvas.drawRect(skia.Rect.MakeXYWH(split, 0, w - split, h), paint)

    # Colour fields: large, soft, overlapping — blurred in the raster, radial
    # gradients in the vector so they read the same in Figma.
    fields = 3 if style != 'editorial' else 2
    for i in range(fields):
        col = [a, b, _mix(a, b, 0.5)][i % 3]
        cx, cy = w * (0.15 + rnd.random() * 0.7), h * (0.15 + rnd.random() * 0.7)
        r = min(w, h) * (0.28 + rnd.random() * 0.34)
        alpha = 0.55 if style != 'editorial' else 0.28
        p = skia.Paint(AntiAlias=True)
        p.setShader(skia.GradientShader.MakeRadial(skia.Point(cx, cy), r,
                                                   [_rgba(col, alpha), _rgba(col, 0)]))
        if raster:
            p.setMaskFilter(skia.MaskFilter.MakeBlur(skia.kNormal_BlurStyle, r * 0.18))
        canvas.drawCircle(cx, cy, r, p)

    # One drawn mark — the thing that makes it read as art direction, not a gradient.
    ink = _tone(b, -0.25)
    stroke = skia.Paint(AntiAlias=True, Style=skia.Paint.kStroke_Style, StrokeWidth=max(1.5, w / 420))
    stroke.setColor(_rgba(ink, 0.55))
    if style in ('fields', 'arc'):
        r = min(w, h) * (0.32 + rnd.random() * 0.18)
        cx, cy = w * (0.3 + rnd.random() * 0.4), h * (0.45 + rnd.random() * 0.4)
        start = rnd.choice([180, 200, 160, 220])
        path = skia.Path()
        path.addArc(skia.Rect.MakeXYWH(cx - r, cy - r, 2 * r, 2 * r), start, 150 + rnd.random() * 60)
        canvas.drawPath(path, stroke)
        dot = skia.Paint(AntiAlias=True)
        dot.setColor(_rgba(ink, 0.8))
        canvas.drawCircle(cx + r * 0.0, cy - r, max(3, w / 160), dot)
    elif style == 'editorial':
        # A hairline grid: three verticals and a horizon, like a layout sketch.
        stroke.setStrokeWidth(max(1, w / 900))
        stroke.setColor(_rgba(ink, 0.28))
        for i in range(1, 4):
            x = w * i / 4
            canvas.drawLine(x, 0, x, h, stroke)
        y = h * (0.58 + rnd.random() * 0.2)
        stroke.setColor(_rgba(ink, 0.5))
        canvas.drawLine(0, y, w, y, stroke)
    else:
        stroke.setStrokeWidth(max(2, w / 300))
        canvas.drawLine(w * 0.1, h * 0.82, w * (0.4 + rnd.random() * 0.3), h * 0.82, stroke)

    if raster:
        # Film grain: fractal noise, desaturated, laid very lightly over everything.
        grain = skia.Paint()
        grain.setShader(skia.PerlinNoiseShader.MakeFractalNoise(0.9, 0.9, 3, rnd.randint(0, 9999)))
        grain.setColorFilter(skia.ColorFilters.Matrix([
            0.33, 0.33, 0.33, 0, 0,
            0.33, 0.33, 0.33, 0, 0,
            0.33, 0.33, 0.33, 0, 0,
            0, 0, 0, 0.07, 0]))
        canvas.drawRect(skia.Rect.MakeWH(w, h), grain)


def render(args) -> dict:
    """args: seed, palette [hex], ratio ('4:5', '16:9', …), width, out_dir, style."""
    seed = str(args.get('seed') or 'plate')
    pal = [p for p in (args.get('palette') or []) if isinstance(p, str)]
    ratio = str(args.get('ratio') or '4:3')
    try:
        rw, rh = (float(x) for x in ratio.split(':'))
    except Exception:
        rw, rh = 4.0, 3.0
    w = int(args.get('width') or 1200)
    h = int(round(w * rh / rw))
    key = hashlib.sha1(f'{seed}|{"|".join(pal)}|{ratio}|{w}'.encode()).hexdigest()
    style = args.get('style') if args.get('style') in STYLES else STYLES[int(key, 16) % len(STYLES)]
    digest = hashlib.sha1(f'{key}|{style}|v1'.encode()).hexdigest()[:10]
    out_dir = args.get('out_dir')
    os.makedirs(out_dir, exist_ok=True)
    stem = f'plate-{digest}'
    jpg, svg = os.path.join(out_dir, stem + '.jpg'), os.path.join(out_dir, stem + '.svg')
    if not (os.path.exists(jpg) and os.path.exists(svg)):
        surface = skia.Surface(w, h)
        with surface as canvas:
            draw(canvas, w, h, pal, random.Random(digest), style, raster=True)
        surface.makeImageSnapshot().save(jpg, skia.kJPEG, 84)
        stream = skia.FILEWStream(svg)
        canvas = skia.SVGCanvas.Make(skia.Rect.MakeWH(w, h), stream)
        draw(canvas, w, h, pal, random.Random(digest), style, raster=False)
        del canvas
        stream.flush()
        del stream
    return {'seed': seed, 'style': style, 'ratio': ratio, 'w': w, 'h': h,
            'jpg': jpg, 'svg': svg, 'bytes': os.path.getsize(jpg)}


def render_many(args) -> list:
    out = []
    items = args.get('items') or []
    for i, it in enumerate(items):
        it = {**it, 'out_dir': it.get('out_dir') or args.get('out_dir'), 'palette': it.get('palette') or args.get('palette')}
        try:
            out.append(render(it))
        except Exception as e:
            out.append({'seed': it.get('seed'), 'error': str(e)[:200]})
        if args.get('_progress') and (i + 1) % 5 == 0:
            args['_progress'](f'{i + 1} of {len(items)} plates drawn')
    return out


OPS = {
    'plate.render': render,
    'plate.many': render_many,
}
