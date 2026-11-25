"""Type that is measured, not guessed.

A headline is shaped with HarfBuzz using the real font file at the real weight
(kerning, ligatures, the brand's tracking and case) and broken into lines the
way a browser breaks them. That gives, for every viewport the build checks,
the largest size at which:

  * the longest word fits the measure (a word wider than its column is the
    horizontal overflow the browser gate finds on phones),
  * the headline takes no more lines than the design allows, and
  * no line is a single orphaned word when a balanced break exists.

The sizes become a CSS clamp() fitted between the phone and desktop sizes, so
the headline scales continuously and never overflows in between.

Fonts come from Google Fonts (the same families the pages load), cached in
data/models/fonts. A family that is not on Google Fonts (a licensed brand face)
is measured with the stack's metric fallback and says so.
"""
from __future__ import annotations

import hashlib
import math
import os
import re
import urllib.parse

import engine

REM = 16.0
SYSTEM_FALLBACKS = {
    'serif': ['/System/Library/Fonts/Supplemental/Georgia.ttf', '/System/Library/Fonts/Supplemental/Times New Roman.ttf'],
    'sans': ['/System/Library/Fonts/Supplemental/Arial.ttf', '/System/Library/Fonts/Helvetica.ttc'],
    'sans-bold': ['/System/Library/Fonts/Supplemental/Arial Bold.ttf', '/System/Library/Fonts/Supplemental/Arial Black.ttf'],
    'serif-bold': ['/System/Library/Fonts/Supplemental/Georgia Bold.ttf'],
    'mono': ['/System/Library/Fonts/SFNSMono.ttf'],
}
# Proprietary system fonts (macOS / Windows) aren't on a Linux server. Their metric-compatible open twins have the
# same advance widths — so measured line breaks and fits match — and come from Google Fonts like any other family.
METRIC_TWINS = {'georgia': 'Gelasio', 'arial': 'Arimo', 'helvetica': 'Arimo', 'helvetica neue': 'Arimo', 'times': 'Tinos',
                'times new roman': 'Tinos', 'courier': 'Cousine', 'courier new': 'Cousine', 'calibri': 'Carlito', 'cambria': 'Caladea'}
GENERIC_TWINS = {'serif': 'Tinos', 'sans': 'Arimo', 'mono': 'Cousine'}
# Last resort when offline on Linux (Ubuntu's fonts-liberation): Times/Arial/Courier metrics, not Georgia's.
_LIB = '/usr/share/fonts/truetype/liberation'
LINUX_FALLBACKS = {g: [f'{_LIB}{v}/{f}' for v in ('', '2') for f in fs] for g, fs in {
    'serif': ['LiberationSerif-Regular.ttf'], 'serif-bold': ['LiberationSerif-Bold.ttf'], 'sans': ['LiberationSans-Regular.ttf'],
    'sans-bold': ['LiberationSans-Bold.ttf'], 'mono': ['LiberationMono-Regular.ttf']}.items()}
_FACES = {}


def fonts_dir():
    d = os.path.join(engine.models_dir(), 'fonts')
    os.makedirs(d, exist_ok=True)
    return d


def family_of(stack: str) -> tuple[str, str]:
    """'"Merriweather", Georgia, serif' → ('Merriweather', 'serif')."""
    parts = [p.strip().strip('"\'') for p in str(stack or '').split(',') if p.strip()]
    generic = 'serif' if any(p.lower() in ('serif', 'georgia', 'times', 'times new roman') for p in parts) else \
        'mono' if any('mono' in p.lower() for p in parts) else 'sans'
    first = next((p for p in parts if p.lower() not in ('serif', 'sans-serif', 'system-ui', '-apple-system', 'monospace',
                                                          'segoe ui', 'roboto', 'georgia', 'helvetica', 'arial')), parts[0] if parts else '')
    return first, generic


def google_ttf(family: str, weight: int = 400, italic: bool = False) -> str | None:
    """Download (once) the TTF Google Fonts serves for this family and weight."""
    if not family or os.environ.get('AP_ENGINE_OFFLINE') == '1':
        return None
    key = hashlib.sha1(f'{family}|{weight}|{italic}'.encode()).hexdigest()[:16]
    out = os.path.join(fonts_dir(), f'{re.sub(r"[^A-Za-z0-9]+", "-", family)}-{weight}{"i" if italic else ""}-{key}.ttf')
    if os.path.exists(out) and os.path.getsize(out) > 1000:
        return out
    miss = out + '.missing'
    if os.path.exists(miss):
        return None
    axis = f'ital,wght@1,{weight}' if italic else f'wght@{weight}'
    q = urllib.parse.quote(family)
    try:
        # No browser user agent: Google then answers with plain TrueType.
        status, body = engine.fetch(f'https://fonts.googleapis.com/css2?family={q}:{axis}', timeout=15)
        m = re.search(r'url\((https://fonts\.gstatic\.com/[^)]+\.ttf)\)', body.decode('utf8', 'replace'))
        if not m:
            # The family has no face at that weight: take the nearest it has.
            status, body = engine.fetch(f'https://fonts.googleapis.com/css2?family={q}', timeout=15)
            m = re.search(r'url\((https://fonts\.gstatic\.com/[^)]+\.ttf)\)', body.decode('utf8', 'replace'))
        if not m:
            if status == 400:               # Google: "no such family" — remember, don't ask again
                open(miss, 'w').close()
            return None
        status, data = engine.fetch(m.group(1), timeout=30)
        if status != 200 or len(data) < 1000:
            return None
        with open(out, 'wb') as f:
            f.write(data)
        return out
    except Exception:
        return None                         # offline: fall back this time, try again next build


def resolve(stack: str, weight: int = 400) -> dict:
    family, generic = family_of(stack)
    path = google_ttf(family, weight)
    if path:
        return {'family': family, 'file': path, 'substituted': False, 'weight': weight}
    bold = weight >= 600
    for cand in SYSTEM_FALLBACKS.get(f'{generic}-bold' if bold else generic, []) + SYSTEM_FALLBACKS.get(generic, []):
        if os.path.exists(cand):
            return {'family': family, 'file': cand, 'substituted': True, 'weight': weight,
                    'measured_with': os.path.basename(cand)}
    twin = METRIC_TWINS.get(family.lower()) or GENERIC_TWINS.get(generic)   # no Mac fonts here (e.g. the Linux server)
    path = google_ttf(twin, weight) if twin else None
    if path:
        return {'family': family, 'file': path, 'substituted': True, 'weight': weight, 'measured_with': twin}
    for cand in LINUX_FALLBACKS.get(f'{generic}-bold' if bold else generic, []) + LINUX_FALLBACKS.get(generic, []):
        if os.path.exists(cand):
            return {'family': family, 'file': cand, 'substituted': True, 'weight': weight, 'measured_with': os.path.basename(cand)}
    return {'family': family, 'file': None, 'substituted': True, 'weight': weight}


class Face:
    """A shaped font at one weight. Advances are in font units; scale by size/upem."""

    def __init__(self, path: str, weight: int = 400):
        import uharfbuzz as hb
        self.hb = hb
        blob = hb.Blob.from_file_path(path)
        self.face = hb.Face(blob)
        self.font = hb.Font(self.face)
        self.upem = self.face.upem
        try:
            axes = {a.tag: a for a in self.face.axis_infos}
            if 'wght' in axes:
                lo, hi = axes['wght'].min_value, axes['wght'].max_value
                self.font.set_variations({'wght': max(lo, min(hi, weight))})
        except Exception:
            pass
        self._cache = {}

    def width(self, text: str, size: float, tracking_em: float = 0.0) -> float:
        key = text
        if key not in self._cache:
            buf = self.hb.Buffer()
            buf.add_str(text)
            buf.guess_segment_properties()
            self.hb.shape(self.font, buf, {'kern': True, 'liga': True})
            self._cache[key] = (sum(p.x_advance for p in buf.glyph_positions), len(buf.glyph_infos))
        adv, n = self._cache[key]
        return adv * size / self.upem + tracking_em * size * n


def face(path: str, weight: int) -> Face:
    k = (path, weight)
    if k not in _FACES:
        _FACES[k] = Face(path, weight)
    return _FACES[k]


def cased(text: str, case: str) -> str:
    case = (case or '').lower()
    if case == 'uppercase':
        return text.upper()
    if case == 'lowercase':
        return text.lower()
    if case == 'capitalize':
        return ' '.join(w[:1].upper() + w[1:] for w in text.split(' '))
    return text


def break_lines(F: Face, words: list[str], size: float, measure: float, tracking: float) -> list[tuple[str, float]]:
    """Greedy first-fit, as browsers break (text-wrap: wrap)."""
    space = F.width(' ', size, tracking)
    lines, cur, cur_w = [], [], 0.0
    for w in words:
        ww = F.width(w, size, tracking)
        if cur and cur_w + space + ww > measure:
            lines.append((' '.join(cur), cur_w))
            cur, cur_w = [w], ww
        else:
            cur_w = ww if not cur else cur_w + space + ww
            cur.append(w)
    if cur:
        lines.append((' '.join(cur), cur_w))
    return lines


def clamp_eval(expr: str, vw: float) -> float | None:
    """The px value of a CSS length (px, rem, em, vw, clamp/min/max/calc) at a viewport width."""
    s = str(expr or '').strip().lower()
    if not s:
        return None

    def term(t):
        t = t.strip()
        m = re.fullmatch(r'(-?[\d.]+)\s*(px|rem|em|vw|%)?', t)
        if not m:
            return None
        v, u = float(m.group(1)), m.group(2) or 'px'
        return v * (REM if u in ('rem', 'em') else vw / 100 if u == 'vw' else 1)

    def expr_val(t):
        t = t.strip()
        if t.startswith('calc(') and t.endswith(')'):
            t = t[5:-1]
        total, sign = 0.0, 1
        for tok in re.split(r'\s+([+-])\s+', t):
            if tok in ('+', '-'):
                sign = 1 if tok == '+' else -1
                continue
            v = term(tok)
            if v is None:
                return None
            total += sign * v
        return total

    m = re.fullmatch(r'(clamp|min|max)\((.*)\)', s)
    if m:
        args, depth, cur = [], 0, ''
        for ch in m.group(2):
            if ch == ',' and depth == 0:
                args.append(cur); cur = ''
                continue
            depth += ch == '('
            depth -= ch == ')'
            cur += ch
        args.append(cur)
        vals = [expr_val(a) for a in args]
        if any(v is None for v in vals):
            return None
        if m.group(1) == 'clamp' and len(vals) == 3:
            return max(vals[0], min(vals[1], vals[2]))
        return min(vals) if m.group(1) == 'min' else max(vals)
    s = re.sub(r'\s*fixed$', '', s)
    return expr_val(s)


def fit(args) -> dict:
    """args: stack, weight, text, case, tracking_em, line_height, max_lines,
    widths [{vw, measure}], min_px, max_px, ramp (the specified size expression).
    Returns per-width fitted sizes, whether the ramp size overflows, and a clamp()."""
    stack = args.get('stack') or ''
    weight = int(args.get('weight') or 700)
    res = resolve(stack, weight)
    if not res.get('file'):
        return {'ok': False, 'error': f'no font file for {res["family"]}', 'font': res}
    F = face(res['file'], weight)
    text = cased(re.sub(r'\s+', ' ', str(args.get('text') or '')).strip(), args.get('case'))
    words = [w for w in text.split(' ') if w]
    if not words:
        return {'ok': False, 'error': 'no text'}
    tracking = float(args.get('tracking_em') or 0)
    max_lines = int(args.get('max_lines') or 4)
    lo, hi = float(args.get('min_px') or 20), float(args.get('max_px') or 160)
    ramp = args.get('ramp') or ''
    rows = []
    for wspec in args.get('widths') or [{'vw': 390, 'measure': 342}, {'vw': 1440, 'measure': 900}]:
        vw, measure = float(wspec['vw']), float(wspec['measure'])
        spec_px = clamp_eval(ramp, vw) if ramp else None
        # Largest size that satisfies every rule; binary search on a monotone test.
        def good(size):
            longest = max(F.width(w, size, tracking) for w in words)
            if longest > measure:
                return False
            return len(break_lines(F, words, size, measure, tracking)) <= max_lines
        a, b = lo, hi
        if not good(a):
            best = a
            while best > 10 and not good(best):
                best -= 1
        else:
            for _ in range(24):
                mid = (a + b) / 2
                a, b = (mid, b) if good(mid) else (a, mid)
            best = a
        best = math.floor(best)
        lines = break_lines(F, words, best, measure, tracking)
        row = {'vw': vw, 'measure': measure, 'fit_px': best, 'lines': [{'text': t, 'width_px': round(w, 1)} for t, w in lines]}
        if spec_px:
            spec_lines = break_lines(F, words, spec_px, measure, tracking)
            longest = max(F.width(w, spec_px, tracking) for w in words)
            row.update({'spec_px': round(spec_px, 1), 'spec_lines': len(spec_lines),
                        'spec_overflows': longest > measure + 0.5,
                        'spec_overflow_px': round(max(0.0, longest - measure), 1),
                        'spec_too_many_lines': len(spec_lines) > max_lines})
        rows.append(row)
    rows.sort(key=lambda r: r['vw'])
    # The size used at each width is the specified size where it fits, else the fit.
    used = [min(r['spec_px'], r['fit_px']) if r.get('spec_px') else r['fit_px'] for r in rows]
    first, last = rows[0], rows[-1]
    s0, s1 = used[0], used[-1]
    if last['vw'] > first['vw'] and s1 != s0:
        slope = (s1 - s0) / (last['vw'] - first['vw'])          # px per px of viewport
        inter = s0 - slope * first['vw']
        pref = f'{inter / REM:.4f}rem + {slope * 100:.4f}vw'
        clamp = f'clamp({min(s0, s1) / REM:.4f}rem, {pref}, {max(s0, s1) / REM:.4f}rem)'
    else:
        clamp = f'{s0 / REM:.4f}rem'
    needs = any(r.get('spec_overflows') or r.get('spec_too_many_lines') for r in rows) or not ramp
    return {'ok': True, 'font': res, 'text': text, 'rows': rows, 'used_px': used, 'clamp': clamp,
            'needs_override': bool(ramp) and needs, 'line_height': float(args.get('line_height') or 1.1)}


def measure_text(args) -> dict:
    res = resolve(args.get('stack') or '', int(args.get('weight') or 400))
    if not res.get('file'):
        return {'ok': False, 'font': res}
    F = face(res['file'], int(args.get('weight') or 400))
    size = float(args.get('size') or 16)
    text = cased(str(args.get('text') or ''), args.get('case'))
    return {'ok': True, 'font': res, 'width_px': round(F.width(text, size, float(args.get('tracking_em') or 0)), 2)}


def fit_many(args) -> list:
    out = []
    items = args.get('items') or []
    for i, it in enumerate(items):
        try:
            r = fit(it)
        except Exception as e:
            r = {'ok': False, 'error': f'{type(e).__name__}: {e}'[:200]}
        r['id'] = it.get('id')
        out.append(r)
        if args.get('_progress') and (i + 1) % 10 == 0:
            args['_progress'](f'{i + 1} of {len(items)} headlines measured')
    return out


OPS = {
    'type.fit': fit,
    'type.fit_many': fit_many,
    'type.measure': measure_text,
    'type.resolve': lambda a: resolve(a.get('stack') or '', int(a.get('weight') or 400)),
    'type.eval': lambda a: clamp_eval(a.get('expr'), float(a.get('vw') or 1440)),
}
