"""tvgrab+ compositor. The model only DECIDES placement; every pixel is placed here,
deterministically, and every coordinate is clamped before use.

  compose.py inspect <creative> <thumb_out>       -> {w,h,alpha,window|null}
  compose.py lband   '<json>'                     -> {out}
  compose.py aston   '<json>'                     -> {out}
  compose.py thumb   <in> <out> [width]

L-band: the programme picture is squeezed into the creative's video window and
the creative frames it (TV squeeze-back). Aston: a strip laid over the picture.
"""
import json, os, sys
from PIL import Image, ImageFilter

TV = (1920, 1080)


def out(obj):
    sys.stdout.write(json.dumps(obj))
    sys.stdout.flush()


def clamp(v, lo, hi):
    try:
        v = float(v)
    except (TypeError, ValueError):
        v = lo
    return max(lo, min(hi, v))


def transparent_window(img):
    """Bounding box of the transparent hole in an RGBA creative (fractions)."""
    if img.mode not in ('RGBA', 'LA') and not (img.mode == 'P' and 'transparency' in img.info):
        return None
    a = img.convert('RGBA').getchannel('A')
    small = a.resize((192, 108))
    hole = small.point(lambda v: 255 if v < 40 else 0)
    box = hole.getbbox()
    if not box:
        return None
    x0, y0, x1, y1 = box
    area = (x1 - x0) * (y1 - y0) / (192 * 108)
    if area < 0.15:  # a few soft edges, not a video window
        return None
    return {'x': x0 / 192, 'y': y0 / 108, 'w': (x1 - x0) / 192, 'h': (y1 - y0) / 108}


def inspect(path, thumb_out):
    img = Image.open(path)
    alpha = img.mode in ('RGBA', 'LA') or (img.mode == 'P' and 'transparency' in img.info)
    win = transparent_window(img) if alpha else None
    th = img.convert('RGBA')
    th.thumbnail((640, 640), Image.LANCZOS)
    bg = Image.new('RGBA', th.size, (0, 0, 0, 0))
    bg.alpha_composite(th)
    bg.save(thumb_out, 'PNG')
    out({'w': img.width, 'h': img.height, 'alpha': bool(alpha), 'window': win})


def fit_cover(img, w, h, fx=0.5, fy=0.5):
    """Scale to cover w x h, cropping around the focus point (fx, fy)."""
    r = max(w / img.width, h / img.height)
    nw, nh = max(w, round(img.width * r)), max(h, round(img.height * r))
    img = img.resize((nw, nh), Image.LANCZOS)
    left = int(clamp(fx * nw - w / 2, 0, nw - w))
    top = int(clamp(fy * nh - h / 2, 0, nh - h))
    return img.crop((left, top, left + w, top + h))


def lband(spec):
    grab = Image.open(spec['grab']).convert('RGB').resize(TV, Image.LANCZOS)
    cr = Image.open(spec['creative']).convert('RGBA').resize(TV, Image.LANCZOS)
    win = spec.get('window') or {'x': 0, 'y': 0, 'w': 0.78, 'h': 0.78}
    x = int(clamp(win.get('x'), 0, 0.9) * TV[0])
    y = int(clamp(win.get('y'), 0, 0.9) * TV[1])
    w = int(clamp(win.get('w'), 0.1, 1) * TV[0])
    h = int(clamp(win.get('h'), 0.1, 1) * TV[1])
    w, h = min(w, TV[0] - x), min(h, TV[1] - y)
    focus = spec.get('focus') or {}
    fx, fy = clamp(focus.get('x', 0.5), 0, 1), clamp(focus.get('y', 0.5), 0, 1)
    # A squeeze-back keeps the WHOLE picture when the window is 16:9 (within 3%);
    # only a differently shaped window crops, and then around the subject.
    if abs((w / h) - (16 / 9)) / (16 / 9) < 0.03:
        prog = grab.resize((w, h), Image.LANCZOS)
    else:
        prog = fit_cover(grab, w, h, fx, fy)
    canvas = Image.new('RGBA', TV, (0, 0, 0, 255))
    if spec.get('alpha'):
        canvas.paste(prog, (x, y))
        canvas.alpha_composite(cr)  # creative frames the picture through its hole
    else:
        canvas.alpha_composite(cr)
        canvas.paste(prog, (x, y))  # opaque artwork: the picture sits on its window
    save(canvas, spec['out'], spec.get('thumb'))
    out({'out': spec['out'], 'window': {'x': x / TV[0], 'y': y / TV[1], 'w': w / TV[0], 'h': h / TV[1]}})


def aston(spec):
    grab = Image.open(spec['grab']).convert('RGBA').resize(TV, Image.LANCZOS)
    cr = Image.open(spec['creative']).convert('RGBA')
    box = spec.get('box') or {}
    wf = clamp(box.get('w', 0.9), 0.25, 0.98)
    w = int(wf * TV[0])
    h = max(8, round(w * cr.height / cr.width))
    if h > TV[1] * 0.4:  # a tall "strip" would bury the picture: cap its height
        h = int(TV[1] * 0.4)
        w = round(h * cr.width / cr.height)
    strip = cr.resize((w, h), Image.LANCZOS)
    margin = int(TV[0] * 0.03)
    align = box.get('align', 'center')
    if align == 'left':
        x = margin
    elif align == 'right':
        x = TV[0] - w - margin
    else:
        x = (TV[0] - w) // 2
    y = int(clamp(box.get('y', 0.78), 0.03, 0.97) * TV[1])
    y = int(clamp(y, TV[1] * 0.03, TV[1] * 0.97 - h))  # inside the title-safe area
    if box.get('shadow', True) and not spec.get('no_shadow'):
        sh = Image.new('RGBA', (w + 40, h + 40), (0, 0, 0, 0))
        sh.paste((0, 0, 0, 120), (20, 24, w + 20, h + 24), strip.getchannel('A'))
        sh = sh.filter(ImageFilter.GaussianBlur(10))
        grab.alpha_composite(sh, (max(0, x - 20), max(0, y - 20)))
    grab.alpha_composite(strip, (x, y))
    save(grab, spec['out'], spec.get('thumb'))
    out({'out': spec['out'], 'box': {'x': x / TV[0], 'y': y / TV[1], 'w': w / TV[0], 'h': h / TV[1]}})


def save(img, path, thumb):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    rgb = img.convert('RGB')
    tmp = path + '.part'
    rgb.save(tmp, 'JPEG', quality=90, optimize=True, progressive=True)
    os.replace(tmp, path)
    if thumb:
        os.makedirs(os.path.dirname(thumb), exist_ok=True)
        t = rgb.copy()
        t.thumbnail((480, 270), Image.LANCZOS)
        t.save(thumb, 'JPEG', quality=80)


def thumb(src, dst, width=480):
    img = Image.open(src).convert('RGB')
    img.thumbnail((int(width), int(width)), Image.LANCZOS)
    img.save(dst, 'JPEG', quality=82)
    out({'out': dst})


if __name__ == '__main__':
    cmd = sys.argv[1]
    try:
        if cmd == 'inspect':
            inspect(sys.argv[2], sys.argv[3])
        elif cmd == 'lband':
            lband(json.loads(sys.argv[2]))
        elif cmd == 'aston':
            aston(json.loads(sys.argv[2]))
        elif cmd == 'thumb':
            thumb(*sys.argv[2:5])
        else:
            raise SystemExit('unknown command')
    except Exception as e:
        out({'error': f'{type(e).__name__}: {e}'})
        sys.exit(1)
