import math, sys
# DigiMarks mark. A trail of footprints spirals out from the hub (the reading) across the digital ecosystem; each
# print sends out a ripple as it lands (the marks spreading), and as the trail passes a channel on the outer ring the
# channel lights and a data pulse runs back down its spoke to the hub (the data pulled in). SMIL, one loop, no script.
static = len(sys.argv) > 1 and sys.argv[1] == 'static'
C = 24; DUR = 7.2
GRAD = ['#2340C9', '#3F47D8', '#5B4FE0', '#7556EC', '#8A5CF6', '#A45FD8', '#C063B4', '#E46A8E']
f = lambda x: (f"{x:.2f}").rstrip('0').rstrip('.')
P = 8                                        # prints in the trail
a0, sweep, r0, r1 = -150, 330, 6.5, 17.5     # spiral: start angle, degrees swept, inner and outer radius
prints = []
for i in range(P):
    t = i / (P - 1); a = a0 + sweep * t; r = r0 + (r1 - r0) * t
    side = -1.5 if i % 2 else 1.5            # left and right feet either side of the path
    ar = math.radians(a)
    x = C + r * math.cos(ar) + side * math.cos(ar) * 0.35; y = C + r * math.sin(ar) + side * math.sin(ar) * 0.35
    # tangent of the spiral (direction of walking); the glyph points up (-y), so rotate by heading + 90
    dx = -r * math.sin(ar) * math.radians(sweep) + (r1 - r0) * math.cos(ar); dy = r * math.cos(ar) * math.radians(sweep) + (r1 - r0) * math.sin(ar)
    head = math.degrees(math.atan2(dy, dx))
    px, py = -math.sin(math.radians(head)), math.cos(math.radians(head))
    x += px * side * 0.9; y += py * side * 0.9
    prints.append((x, y, head + 90, 0.62 + 0.38 * t, side))
NODES = [-100, -28, 44, 116, 188]            # channels on the outer ring
RN = 21.2
step = 0.075                                 # loop fraction between prints
land = [0.04 + i * step for i in range(P)]   # when each print lands
gone = [0.86 + i * 0.012 for i in range(P)]  # the trail fades from its oldest print
o = [f'<svg class="dm-mark" viewBox="0 0 48 48" role="img" aria-hidden="true" xmlns="http://www.w3.org/2000/svg">' if not static else
     '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">']
o.append('<defs><g id="dmFoot"><path d="M0-1.2c1.25 0 1.75 1.25 1.6 2.6-.15 1.6-.85 3.1-1.6 3.1S-1.5 3 -1.6 1.4c-.1-1.4.35-2.6 1.6-2.6z"/>'
         '<ellipse cx="0" cy="-2.55" rx="1.15" ry=".95"/><circle cx="-1.45" cy="-4.2" r=".42"/><circle cx="-.55" cy="-4.55" r=".46"/><circle cx=".4" cy="-4.5" r=".42"/><circle cx="1.2" cy="-4.1" r=".36"/></g>'
         '<linearGradient id="dmG" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2340C9"/><stop offset=".55" stop-color="#8A5CF6"/><stop offset="1" stop-color="#E46A8E"/></linearGradient></defs>')
if static: o.append('<rect width="48" height="48" rx="11" fill="#FAFAF8"/>')
o.append(f'<circle cx="{C}" cy="{C}" r="{RN}" fill="none" stroke="url(#dmG)" stroke-width=".55" stroke-dasharray=".9 2.1" opacity=".5"/>')
an = lambda attr, vals, kt, extra='': f'<animate attributeName="{attr}" values="{vals}" keyTimes="{kt}" dur="{DUR}s" repeatCount="indefinite"{extra}/>'
for k, na in enumerate(NODES):
    nx, ny = C + RN * math.cos(math.radians(na)), C + RN * math.sin(math.radians(na))
    # the print nearest this channel along the trail lights it
    near = min(range(P), key=lambda i: (prints[i][0] - nx) ** 2 + (prints[i][1] - ny) ** 2); t0 = land[near]; col = GRAD[min(7, near)]
    o.append(f'<line x1="{C}" y1="{C}" x2="{f(nx)}" y2="{f(ny)}" stroke="currentColor" stroke-width=".4" opacity=".16"/>')
    if static: o.append(f'<circle cx="{f(nx)}" cy="{f(ny)}" r="1.9" fill="{col}"/>'); continue
    o.append(f'<circle cx="{f(nx)}" cy="{f(ny)}" r="1.5" fill="{col}" opacity=".3">' + an('r', '1.5;1.5;2.5;1.9;1.9;1.5', f'0;{f(t0+.02)};{f(t0+.06)};{f(t0+.12)};.9;1') + an('opacity', '.3;.3;1;.95;.95;.3', f'0;{f(t0+.02)};{f(t0+.06)};{f(t0+.12)};.9;1') + '</circle>')
    p0, p1 = t0 + .07, min(t0 + .2, .84)
    o.append(f'<circle r=".85" fill="{col}" opacity="0"><animateMotion path="M{f(nx)} {f(ny)} L{C} {C}" keyPoints="0;0;1;1" keyTimes="0;{f(p0)};{f(p1)};1" calcMode="linear" dur="{DUR}s" repeatCount="indefinite"/>' + an('opacity', '0;0;1;1;0;0', f'0;{f(p0)};{f(p0+.01)};{f(p1-.01)};{f(p1)};1') + '</circle>')
for i, (x, y, rot, s, side) in enumerate(prints):
    col = GRAD[i]; tf = f'translate({f(x)} {f(y)}) rotate({f(rot)}) scale({f(s if side > 0 else -s)} {f(s)})'   # left feet mirrored
    if static: o.append(f'<use href="#dmFoot" transform="{tf}" fill="{col}"/>'); continue
    t0 = land[i]
    # ripple: the mark spreading as the print lands
    o.append(f'<circle cx="{f(x)}" cy="{f(y)}" r="0" fill="none" stroke="{col}" stroke-width=".45">' + an('r', '0;0;4.2;4.2', f'0;{f(t0)};{f(t0+.1)};1') + an('opacity', '0;0;.7;0;0', f'0;{f(t0)};{f(t0+.005)};{f(t0+.1)};1') + '</circle>')
    o.append(f'<use href="#dmFoot" transform="{tf}" fill="{col}" opacity="0">' + an('opacity', '0;0;1;1;0;0', f'0;{f(t0-.005)};{f(t0+.015)};{f(gone[i])};{f(gone[i]+.05)};1') + '</use>')
# hub: the reading, swelling as pulses arrive
if static: o.append(f'<circle cx="{C}" cy="{C}" r="3.4" fill="url(#dmG)"/><circle cx="{C}" cy="{C}" r="1.3" fill="#FAFAF8"/>')
else:
    o.append(f'<circle cx="{C}" cy="{C}" r="3.2" fill="url(#dmG)">' + an('r', '3.2;3.2;3.9;3.6;3.6;3.2', '0;.3;.55;.7;.88;1') + '</circle>')
    o.append(f'<circle cx="{C}" cy="{C}" r="1.25" fill="var(--paper, #FAFAF8)"/>')
o.append('</svg>')
print(''.join(o))
