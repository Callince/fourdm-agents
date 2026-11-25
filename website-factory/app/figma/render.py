"""Writes decoded pages as HTML and CSS. Desktop is exact geometry on a fluid unit; phones get the same parts re-flowed."""
from __future__ import annotations

import hashlib
import html
import re

from .decode import is_button, walk, words

DESK = "@media (min-width:1200px)"
HAND = "@media (max-width:1199.98px)"
esc = lambda v: html.escape(str(v), quote=True)


def n(v: float) -> str:
    out = f"{v:.3f}".rstrip("0").rstrip(".")
    return "0" if out in ("-0", "") else out


# Motion and response that never change how the design looks at rest.
POLISH = """
.fx-ask{border:0;border-radius:16px;padding:26px;max-width:min(92vw,460px);font:400 16px/1.5 system-ui,sans-serif;color:#222;box-shadow:0 30px 80px #0005}.fx-ask::backdrop{background:#0008;backdrop-filter:blur(3px)}.fx-ask form>div{display:flex;gap:12px;justify-content:flex-end;margin-top:18px}.fx-ask button{font:600 15px/1 system-ui;padding:13px 20px;border-radius:999px;border:1px solid #0003;background:#fff;color:#222;cursor:pointer}.fx-ask .yes{background:#111;color:#fff}.fx-note{position:absolute;left:0;bottom:-2.2em;font:500 15px/1.4 system-ui,sans-serif}
.fx-plain{max-width:78rem;margin:0 auto;padding-top:clamp(90px,13vw,230px)}
html{scroll-behavior:smooth}
.fx :is(p,h1,h2,h3,h4,h5,h6,li,span)>a{padding-block:max(0px,calc((24px - 1lh) / 2))}
@media (hover:hover){.fx a[data-event=cta_primary]{transition:transform .28s cubic-bezier(.2,.8,.2,1),filter .28s,box-shadow .28s}.fx a[data-event=cta_primary]:hover{transform:translateY(-2px);filter:brightness(1.06) saturate(1.06);box-shadow:0 10px 24px -10px #0006}.fx a[data-event=cta_primary]:active{transform:translateY(0) scale(.985)}
.fx nav a{background:linear-gradient(currentColor,currentColor) 50% 108%/0 2px no-repeat;transition:background-size .32s cubic-bezier(.2,.8,.2,1);padding-bottom:.18em}.fx nav a:hover,.fx nav a[aria-current]{background-size:100% 2px}
.fx footer a:hover,.fx p a:hover{text-decoration:underline;text-underline-offset:.22em}.fx .ph .pic>img{transition:scale .9s cubic-bezier(.2,.7,.2,1)}.fx :is(a,[data-host]):hover>.ph .pic>img{scale:1.04}}
.fx [data-on=hover]>.st.on,.fx [data-host]>.st{animation:fx-in .4s ease both}
@keyframes fx-in{from{opacity:.4}to{opacity:1}}
@media (prefers-reduced-motion:no-preference){@view-transition{navigation:auto}
@supports (animation-timeline:view()){.fx .lift{animation:fx-up 1s linear both;animation-timeline:view();animation-range:entry 4% entry 42%}.fx .drift{animation:fx-drift 1s linear both;animation-timeline:view()}}
@keyframes fx-up{from{opacity:.001;transform:translateY(34px)}to{opacity:1;transform:none}}@keyframes fx-drift{from{transform:translateY(-10px)}to{transform:translateY(10px)}}}
@media (prefers-reduced-motion:reduce){html{scroll-behavior:auto}.fx *{animation:none!important}}
"""


class Sheet:
    """Rules are shared: a look, a place or a phone layout is written once, however many parts use it."""

    def __init__(self):
        self.base: dict[str, str] = {}
        self.desk: dict[str, str] = {}
        self.hand: dict[str, str] = {}
        self.pages: list[set[str]] = []

    def page(self) -> set[str]:
        self.pages.append(set())
        return self.pages[-1]

    def add(self, base: str, desk: str, hand: str) -> str:
        names = []
        for kind, table, body in (("b", self.base, base), ("d", self.desk, desk), ("h", self.hand, hand)):
            body = body.strip(";")
            if body:
                name = kind + hashlib.sha1(body.encode()).hexdigest()[:6]
                table[name] = body
                names.append(name)
                if self.pages:
                    self.pages[-1].add(name)
        return " ".join(names) or "b0"

    def css(self, only: set[str] | None = None) -> str:
        rules = lambda t: "".join(f".{k}{{{v}}}" for k, v in t.items() if only is None or k in only)
        return f"{rules(self.base)}{DESK}{{{rules(self.desk)}}}{HAND}{{{rules(self.hand)}}}"

    def split(self) -> tuple[str, list[str]]:
        """What several pages share, and what each page needs on its own."""
        common = {c for p in self.pages for c in p if sum(c in q for q in self.pages) > 1}
        return self.css(common), [self.css(p - common) for p in self.pages]


SHELL = """
.fx{container-type:inline-size;position:relative;width:100%;max-width:2560px;margin-inline:auto;overflow-x:clip}
.fx *,.fx *::before,.fx *::after{box-sizing:border-box}
.fx{letter-spacing:normal;text-transform:none;font-style:normal;hyphens:manual}.fx :where(p,h1,h2,h3,h4,ul,figure,form,label){margin:0;padding:0;max-width:none;text-wrap:initial;letter-spacing:inherit}
.fx :where(a){color:inherit;text-decoration:none}.fx :where(button){all:unset;box-sizing:border-box;cursor:pointer;display:block}
.fx :is(a,button,input,textarea,select,summary):focus-visible{outline:3px solid currentColor;outline-offset:2px}
.fx .pic{all:unset;display:block;width:100%;height:100%}.fx .pic>:is(img,svg){all:unset;display:block;width:100%;height:100%;object-fit:fill}
.fx :where(.ph){position:absolute;inset:0;overflow:hidden;border-radius:inherit;z-index:0;display:block}
.fx .cover .pic>img{object-fit:cover}.fx .contain .pic>img{object-fit:contain}
.fx .sr{position:absolute!important;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.fx .st{display:none}.fx .st.on{display:contents}
.fx [data-on=hover]:is(:hover,:focus-within)>.st{display:none}.fx [data-on=hover]:is(:hover,:focus-within)>.st:nth-child(2){display:contents}
.fx .fxr{display:contents}
.fx :where(input,textarea,select){all:unset;display:block;box-sizing:border-box;width:100%;height:100%;font:inherit;color:inherit;cursor:text}.fx .tickbox:checked{background:currentColor;box-shadow:inset 0 0 0 3px #fff;border-radius:inherit;cursor:pointer}.fx ::placeholder{color:inherit;opacity:1}
.fx-head{position:sticky;top:0;z-index:60;height:0}.fx-head>.fx{overflow:visible}
.fx-legal{background:#fff;color:#444;font:400 14px/1.5 system-ui,sans-serif;padding:14px 20px}.fx-legal ul{display:flex;flex-wrap:wrap;gap:6px 22px;justify-content:center;list-style:none;margin:0;padding:0}.fx-legal a{color:inherit;display:inline-block;padding:4px 0}
.fx .menu-x{display:none}
@media (min-width:1200px){.fx .band{position:relative}.fx .hand{display:none!important}}
@media (max-width:1199.98px){.fx .desk{display:none!important}.fx .band{position:relative;isolation:isolate;overflow:clip}.fx .fxr{display:flex;flex-direction:column;gap:20px;width:100%;align-items:inherit}.fx .fxr.wrap{flex-flow:row wrap;gap:10px 14px;justify-content:inherit;align-items:center}.fx .fxr.two{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,150px),1fr));gap:20px 14px;align-items:start}.fx .fxr.slide{flex-flow:row nowrap;overflow-x:auto;scroll-snap-type:x mandatory;gap:14px;align-items:stretch;margin-inline:-20px;width:calc(100% + 40px);padding-inline:20px;scrollbar-width:none}.fx .fxr.pile{display:grid;place-items:center}.fx .fxr.pile>*{grid-area:1/1}.fx .fxr.slide>*{flex:0 0 min(74cqw,360px);max-width:none;scroll-snap-align:center}
.fx-head{height:auto;background:#fff;box-shadow:0 1px 8px #0002}.fx-head .menu-x{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:8px 18px;min-height:64px}.fx-head .menu-x .mark{display:block;height:52px;aspect-ratio:var(--r,1)}.fx-head .menu-x button{width:48px;height:48px;display:grid;place-items:center;font-size:0}.fx-head .menu-x button span,.fx-head .menu-x button span::before,.fx-head .menu-x button span::after{content:"";display:block;width:26px;height:2.5px;background:var(--ink,#222);border-radius:2px}.fx-head .menu-x button span{position:relative}.fx-head .menu-x button span::before{position:absolute;top:-8px}.fx-head .menu-x button span::after{position:absolute;top:8px}.fx-head .drop{display:none;padding:6px 18px 18px;max-height:80svh;overflow:auto}.fx-head .drop.open{display:block}.fx-head .drop a{display:block;padding:13px 2px;border-top:1px solid #0001;font:600 17px/1.3 var(--nav,inherit);color:var(--ink,#222)}}
"""


def css_clip(i: dict) -> bool:
    return bool((i.get("css") or {}).get("clip"))


def overlap(a: dict, b: dict) -> float:
    w = min(a["x"] + a["w"], b["x"] + b["w"]) - max(a["x"], b["x"])
    h = min(a["y"] + a["h"], b["y"] + b["h"]) - max(a["y"], b["y"])
    return max(0, w) * max(0, h) / max(1, min(a["w"] * a["h"], b["w"] * b["h"]))


class Page:
    def __init__(self, page: dict, sheet: Sheet, art: dict, photos: dict, families: dict, sem: dict, states: dict, mark: bool = False):
        """`art` (sig,crop)->asset id, `photos` ref->asset id, `families` family->css stack, `sem` meanings by node id, `states` host id -> variants."""
        self.p, self.s, self.art, self.photos, self.families, self.sem, self.states = page, sheet, art, photos, families, sem, states
        self.base, self.mark = page["w"], mark
        self.form = 0
        self.eager, self.lift = True, False

    # -- units
    def u(self, px: float) -> str:
        v = n(px / self.base * 100)
        return "0" if v == "0" else v + "cqw"

    def size(self, px: float) -> float:
        """Type on a phone: small text keeps its size, big text comes down towards a readable headline."""
        return round(max(min(px, 14.5), min(px, 14 + (px - 14) * 0.46)), 1)

    # -- looks
    def look(self, css: dict, hand: bool = False) -> str:
        k = 1 if not hand else 0.75
        px = (lambda v: f"{n(v * k)}px") if hand else self.u
        out = []
        if css.get("background"):
            out.append(f"background:{css['background']}")
        if css.get("radius"):
            r = css["radius"]
            show = [v if isinstance(v, str) else px(v) for v in r]
            out.append("border-radius:" + (show[0] if len(set(show)) == 1 else " ".join(show)))
        shadows = [f"{'inset ' if s['in'] else ''}{px(s['x'])} {px(s['y'])} {px(s['r'])} {px(s['s'])} {s['c']}" for s in css.get("shadow") or []]
        line = css.get("stroke")
        if line and not line["dash"]:
            w = line["w"]
            thin = lambda v: f"max({px(v)},{min(v, 1):g}px)" if v else "0"
            if len(set(w)) == 1:
                if line["align"] == "OUTSIDE":
                    shadows.append(f"0 0 0 {thin(w[0])} {line['c']}")
                elif line["align"] == "CENTER":
                    out.append(f"outline:{thin(w[0])} solid {line['c']};outline-offset:calc({thin(w[0])} / -2)")
                else:
                    out.append(f"outline:{thin(w[0])} solid {line['c']};outline-offset:calc({thin(w[0])} * -1)")
            else:
                for side, v in zip(("top", "right", "bottom", "left"), w):
                    if v:
                        out.append(f"border-{side}:{thin(v)} solid {line['c']}")
        elif line:
            out.append(f"border:max({px(line['w'][0])},1px) dashed {line['c']}")
        if shadows:
            out.append("box-shadow:" + ",".join(shadows))
        if css.get("filter"):
            out.append("filter:" + " ".join(f"blur({px(f['blur'])})" for f in css["filter"]))
        if css.get("backdrop"):
            out.append(f"backdrop-filter:blur({px(css['backdrop'])})")
        if css.get("opacity") is not None:
            out.append(f"opacity:{css['opacity']}")
        if css.get("blend"):
            out.append(f"mix-blend-mode:{css['blend']}")
        return ";".join(out)

    def spot(self, i: dict, parent: dict, extra: str = "") -> str:
        x, y = i["x"] - parent["x"], i["y"] - parent["y"]
        return f"position:absolute;left:{self.u(x)};top:{self.u(y)};width:{self.u(i['w'])};height:{self.u(i['h'])};z-index:{i['z']}" + (";" + extra if extra else "")

    def type(self, t: dict) -> tuple[str, str, str]:
        """(shared, desktop, phone) declarations for a text style."""
        fam = self.families.get(t["family"], f"'{t['family']}',sans-serif")
        base = [f"font-family:{fam}", f"font-weight:{t['weight']}"]
        if t.get("italic"):
            base.append("font-style:italic")
        if t.get("case"):
            base.append(f"text-transform:{t['case']}")
        if t.get("deco"):
            base.append(f"text-decoration:{t['deco']};text-underline-offset:.18em")
        if t.get("gradient"):
            base.append(f"background:{t['gradient']};-webkit-background-clip:text;background-clip:text;color:transparent")
        elif t.get("color"):
            base.append(f"color:{t['color']}")
        lh = t["lh"] or t["size"] * 1.2
        size = f"max({self.u(t['size'])},{min(11.5, t['size']):g}px)" if t["size"] < 18 else self.u(t["size"])
        desk = f"font-size:{size};line-height:{self.u(lh)}" + (f";letter-spacing:{self.u(t['ls'])}" if t.get("ls") else "")
        small = self.size(t["size"])
        ratio = max(1.05 if t["size"] > 30 else 1.35, min(1.6, lh / t["size"]))
        hand = f"font-size:{small}px;line-height:{n(ratio)}" + (f";letter-spacing:{n(t['ls'] / t['size'])}em" if t.get("ls") else "")
        return ";".join(base), desk, hand

    # -- text
    def text(self, i: dict, parent: dict) -> str:
        t = i["text"]
        sem = self.sem.get(i["id"], {})
        base, desk, hand = self.type(t)
        align = {"left": "left", "right": "right", "center": "center", "justified": "justify"}[t["align"]]
        base += f";text-align:{align};white-space:pre-line"
        look = self.look(i.get("css") or {})
        if t.get("line"):
            w = t["line"]
            base += f";-webkit-text-stroke:{self.u(w['w'])} {w['c']};paint-order:stroke fill" + (";color:transparent" if w["hollow"] else "")
            if w["hollow"]:  # the line sits outside the letter, so its inner half is cut away by the letter's own shape
                base += ""
        x, y = i["x"] - parent["x"], i["y"] - parent["y"]
        place = f"position:absolute;top:{self.u(y)};z-index:{i['z']}"
        if t["auto"] == "WIDTH_AND_HEIGHT":
            place += ";width:max-content;white-space:pre"
            place += {"center": f";left:{self.u(x + i['w'] / 2)};translate:-50% 0", "right": f";left:{self.u(x + i['w'])};translate:-100% 0"}.get(align, f";left:{self.u(x)}")
        else:
            slack = 1.2 + sem.get("slack", 0)
            shift = {"center": slack / 2, "right": slack}.get(align, 0)
            place += f";left:{self.u(x - shift)};width:{self.u(i['w'] + slack)}"
            if t["valign"] in ("center", "bottom"):
                place += f";height:{self.u(i['h'])};display:grid;align-content:{'center' if t['valign'] == 'center' else 'end'}"
            if t.get("truncate"):
                place += f";max-height:{self.u(i['h'] + 1)};overflow:hidden"
        if sem.get("em"):
            desk += f";letter-spacing:{n((t.get('ls') or 0) / t['size'] + sem['em'])}em"
        if sem.get("wrap") == "no":
            place += ";white-space:pre"
        name = self.s.add(base, f"{place};{desk}" + (f";{look}" if look else ""), f"{hand};position:relative;max-width:100%" + (";overflow-wrap:break-word" if t["size"] > 40 else ""))
        body, tag = self.runs(t, sem), sem.get("tag", "p")
        outline = self.art.get(("type", i["id"]))
        if outline:
            # The licensed typeface is not on the server, so Figma's own outlines carry the look and the words stay real text.
            words_ = esc(words(t))
            spot = self.spot(outline["box"], parent)
            shape = self.s.add("display:block", spot.replace(f"z-index:{outline['box'].get('z', 0)}", f"z-index:{i['z']}"), "")
            fallback = self.s.add(base, "display:none", f"{hand};position:relative;max-width:100%")
            inner = f'<span class="{shape} desk" aria-hidden="true"><wf-pic id="{outline["asset"]}" data-s="50"></wf-pic></span><span class="{fallback}">{body}</span><span class="sr desk">{words_}</span>'
            wrap = self.s.add("", "display:contents", "max-width:100%")
            return self.linked(f'<{tag} class="{wrap}">{inner}</{tag}>', sem, t, block=True)
        mark = f' data-n="{esc(i["id"])}"' if self.mark else ""
        return self.linked(f'<{tag} class="{name}"{mark}>{"<span>" + body + "</span>" if "display:grid" in place else body}</{tag}>', sem, t, tag)

    def linked(self, markup: str, sem: dict, t: dict | None = None, tag: str = "", block: bool = False) -> str:
        href = sem.get("href") or (t or {}).get("url")
        if not href:
            return markup
        if tag and not block:  # put the link inside the element, so the element keeps its place
            return re.sub(rf"^(<{tag}[^>]*>)(.*)(</{tag}>)$", lambda m: f'{m[1]}<a href="{esc(href)}">{m[2]}</a>{m[3]}', markup, flags=re.S)
        return f'<a href="{esc(href)}" style-none>{markup}</a>'.replace(" style-none", "")

    def runs(self, t: dict, sem: dict) -> str:
        out, lists = "", t.get("lists") or []
        for r in t["runs"]:
            body = esc(r["text"]).replace(" ", "\n")
            if r.get("style"):
                whole = {**{k: t.get(k) for k in ("family", "weight", "size", "lh", "ls", "italic", "case", "deco", "color", "gradient")}, **r["style"]}
                base, desk, hand = self.type(whole)
                body = f'<span class="{self.s.add(base, desk if "size" in r["style"] or "ls" in r["style"] else "", hand if "size" in r["style"] else "")}">{body}</span>'
            if r.get("url"):
                body = f'<a href="{esc(r["url"])}">{body}</a>'
            out += body
        if any(x != "NONE" for x in lists):
            mark = lambda n_, kind: "• " if kind == "UNORDERED" else f"{n_}. "
            lines, count = out.split("\n"), 0
            for k, line in enumerate(lines):
                kind = lists[k] if k < len(lists) else "NONE"
                count = count + 1 if kind == "ORDERED" else 0
                lines[k] = (mark(count, kind) if kind != "NONE" and line.strip() else "") + line
            out = "\n".join(lines)
        return out

    # -- pictures
    def picture(self, i: dict, parent: dict, role: str) -> str:
        found = self.art.get((i["sig"], tuple(round(c, 4) for c in i["crop"])))
        if not found:
            return ""
        sem = self.sem.get(i["id"], {})
        eager = ' data-e="1"' if self.eager and i["w"] * i["h"] > 60_000 else ""
        pic = f'<wf-pic id="{found["asset"]}" data-s="{max(5, min(100, round(i["w"] / self.base * 100)))}"{eager}></wf-pic>'
        hand = self.hand_picture(i, parent, role)
        look = self.look(i.get("css") or {})
        name = self.s.add("display:block" + (f";{look}" if look else ""), self.spot(i, parent, "pointer-events:none" if role in ("bg", "deco") and not i.get("acts") else ""), hand)
        href = sem.get("href") or next((a["to"] for a in i.get("acts") or [] if a["kind"] == "url"), "")
        change = next((a for a in i.get("acts") or [] if a["kind"] == "change"), None)
        if change:
            return f'<button type="button" class="{name}" data-go="{esc(change["host"])}|{esc(change["to"])}" aria-label="{esc(sem.get("label") or "Show the next view")}">{pic}</button>'
        if href:
            return f'<a class="{name}" href="{esc(href)}" aria-label="{esc(sem.get("label") or i.get("name") or "Open")}">{pic}</a>'
        return f'<span class="{name}"{"" if found.get("alt") else " aria-hidden=true"}>{pic}</span>'.replace("aria-hidden=true", 'aria-hidden="true"')

    def hand_picture(self, i: dict, parent: dict, role: str) -> str:
        ratio = f"aspect-ratio:{n(i['w'])}/{n(max(i['h'], 1))}"
        if role == "bg":
            return "position:absolute;inset:0;z-index:0;overflow:hidden"
        if role == "deco":
            left, width = (i["x"] - parent["x"]) / max(parent["w"], 1), i["w"] / max(parent["w"], 1)
            wide = min(1.3, width * 1.5)
            side = f"left:{n(min(left, 0.0) * 100)}cqw" if left + width / 2 < 0.5 else "right:0"
            top = (i["y"] - parent["y"]) / max(parent["h"], 1)
            return f"position:absolute;{side};{'top:0' if top < 0.5 else 'bottom:0'};width:{n(wide * 100)}cqw;{ratio};z-index:0;pointer-events:none"
        if i["w"] <= 3 or i["h"] <= 3:
            return "position:relative;flex:none;width:100%;height:1px" if i["w"] > i["h"] and i["w"] > 120 else "display:none"
        if i["w"] <= 90 and i["h"] <= 90:
            k = 0.95
            return f"position:relative;flex:none;width:{n(max(i['w'] * k, 1))}px;{ratio}" if i["w"] > 2 and i["h"] > 2 else f"position:relative;flex:none;{'width:100%;height:1px' if i['w'] > i['h'] else 'display:none'}"
        return f"position:relative;width:min(100%,{n(i['w'] * 0.66)}px);{ratio};flex:none;margin-inline:auto"

    def photo(self, box: dict) -> str:
        out = ""
        stack = self.stacked(box)
        for f in box.get("photos") or []:
            aid = self.photos.get(f["ref"])
            if not aid:
                continue
            kind, m = {"FIT": "contain", "TILE": "cover"}.get(f["mode"], "cover"), f.get("m")
            style = "opacity:" + n(f["opacity"]) if f.get("opacity", 1) < 1 else ""
            inner = "inset:0;width:100%;height:100%"
            if f["mode"] in ("STRETCH", "CROP") and m and m[0][0] and m[1][1]:
                kind = "exact"
                inner = f"left:{n(-m[0][2] / m[0][0] * 100)}%;top:{n(-m[1][2] / m[1][1] * 100)}%;width:{n(100 / m[0][0])}%;height:{n(100 / m[1][1])}%"
            wrap = self.s.add(style, "", "")
            hold = self.s.add(f"position:absolute;{inner}", "", "")
            eager = ' data-e="1"' if self.eager and box["w"] * box["h"] > 200_000 else ""
            hand = self.s.add("", "", f"position:relative;inset:auto;order:9;width:calc(100% + 40px);margin:6px -20px -52px;aspect-ratio:{stack[1]};overflow:hidden") if stack else ""
            face = self.s.add("", "", f"left:{stack[0]};width:{stack[2]};top:0;height:100%") if stack else ""
            wrap, hold = f"{wrap} {hand}", f"{hold} {face}"
            out += f'<span class="ph {kind} {wrap}" aria-hidden="true"><span class="{hold}"><wf-pic id="{aid}" data-s="{max(5, min(100, round(box["w"] / self.base * 100)))}"{eager}></wf-pic></span></span>'
        if box.get("veil"):
            out += f'<span class="ph {self.s.add("background:" + box["veil"], "", "")}" aria-hidden="true"></span>'
        return out

    def stacked(self, box: dict) -> tuple[str, str, str] | None:
        """A wide picture with words on one side: on a phone the words come first and the subject of the picture follows."""
        texts = [k for k in walk(box) if k["t"] == "text"]
        if box["w"] < self.base * 0.8 or not texts or not box.get("photos"):
            return None
        left, right = min(t["ink"][0] for t in texts if t.get("ink")), max(t["ink"][0] + t["ink"][2] for t in texts if t.get("ink"))
        mid = (left + right) / 2 - box["x"]
        if abs(mid - box["w"] / 2) < box["w"] * 0.12 or right - left > box["w"] * 0.62:
            return None
        ratio = box["w"] / max(box["h"], 1)
        wide = max(150, ratio / 1.12 * 100)
        return ("auto" if mid < box["w"] / 2 else "0", "1.12", f"{n(wide)}%;right:{'0' if mid < box['w'] / 2 else 'auto'}")

    # -- boxes
    def roles(self, parent: dict) -> dict[str, str]:
        """On a phone: what is content, what is a backdrop, what is decoration."""
        out, items = {}, parent.get("kids") or []
        area = max(parent["w"] * parent["h"], 1)
        wordy = [k for k in items if any(x["t"] == "text" for x in walk(k))]
        for k in items:
            if any(x["t"] in ("text", "curve") for x in walk(k)) or self.sem.get(k["id"], {}).get("field"):
                out[k["id"]] = "content"
                continue
            w = max(0, min(k["x"] + k["w"], parent["x"] + parent["w"]) - max(k["x"], parent["x"]))
            h = max(0, min(k["y"] + k["h"], parent["y"] + parent["h"]) - max(k["y"], parent["y"]))
            hit = sum(max(0, min(k["x"] + k["w"], o["x"] + o["w"]) - max(k["x"], o["x"])) * max(0, min(k["y"] + k["h"], o["y"] + o["h"]) - max(k["y"], o["y"])) for o in wordy)
            outside = k["x"] < parent["x"] - 2 or k["x"] + k["w"] > parent["x"] + parent["w"] + 2 or k["y"] < parent["y"] - 2
            if w * h >= 0.55 * area and (len(items) > 1):
                out[k["id"]] = "bg"
            elif wordy and (hit > 0.3 * k["w"] * k["h"] or (parent["w"] > self.base * 0.8 and k["w"] > 300 and (outside or k["x"] <= 2 or k["x"] + k["w"] >= self.base - 2))):
                out[k["id"]] = "deco"
            else:
                out[k["id"]] = "content"
        return out

    def rows(self, items: list[dict]) -> list[list[dict]]:
        rows: list[list[dict]] = []
        for k in sorted(items, key=lambda k: (k["y"], k["x"])):
            last = rows[-1] if rows else None
            if last:
                top, bottom = min(i["y"] for i in last), max(i["y"] + i["h"] for i in last)
                over = min(bottom, k["y"] + k["h"]) - max(top, k["y"])
                clash = any(min(i["x"] + i["w"], k["x"] + k["w"]) - max(i["x"], k["x"]) > 0.4 * min(i["w"], k["w"], 10_000) for i in last)
                if over > 0.5 * min(k["h"], bottom - top) and not clash:
                    last.append(k)
                    continue
            rows.append([k])
        return [sorted(r, key=lambda k: k["x"]) for r in rows]

    def row_kind(self, row: list[dict], parent: dict) -> str:
        if len(row) == 1:
            return ""
        if sum(k["w"] for k in row) <= 420 and all(k["h"] <= 90 for k in row) or all(k["w"] <= 230 and k["h"] <= 60 for k in row):
            return "wrap"
        w, h = [k["w"] for k in row], [k["h"] for k in row]
        alike = max(w) - min(w) < 0.2 * max(w) and max(h) - min(h) < 0.35 * max(h)
        spills = row[0]["x"] < -4 or row[-1]["x"] + row[-1]["w"] > self.base + 4
        if alike and len(row) >= 3 and (spills or (len(row) >= 3 and min(w) >= 300)):
            return "slide"
        if alike and len(row) >= 3 and max(w) <= 290:
            return "two"
        return "col"

    def inside(self, parent: dict) -> str:
        """Children in reading order. Paint order is kept by z-index on desktop."""
        items = parent.get("kids") or []
        roles = self.roles(parent)
        out = "".join(self.draw(k, parent, roles[k["id"]]) for k in items if roles[k["id"]] != "content")
        flow = [k for k in items if roles[k["id"]] == "content"]
        piles = [k for k in flow if k["t"] == "art" and k["w"] > 120 and any(o is not k and o["t"] == "art" and o["w"] > 120 and overlap(k, o) > 0.6 for o in flow)]
        if len(piles) > 1:  # pictures layered on each other stay layered on a phone
            out += f'<div class="fxr pile">{"".join(self.draw(k, parent, "content") for k in piles)}</div>'
            flow = [k for k in flow if k not in piles]
        for row in self.rows(flow):
            kind = self.row_kind(row, parent)
            body = "".join(self.draw(k, parent, "content") for k in row)
            if self.lift and parent["w"] >= self.base * 0.7:  # each block rises into place as it is reached; the resting place is untouched
                body = re.sub(r'^(<(?:div|a|p|h[1-6]|span)[^>]*class=")', r"\1lift ", body)
            out += f'<div class="fxr {kind}"{" tabindex=0 role=group aria-label=Scroll" if kind == "slide" else ""}>{body}</div>'.replace("tabindex=0 role=group aria-label=Scroll", 'data-slide="" tabindex="0" role="group" aria-label="Swipe to see more"') if kind else body
        return out

    def box(self, i: dict, parent: dict, role: str) -> str:
        sem, css = self.sem.get(i["id"], {}), i.get("css") or {}
        items = i.get("kids") or []
        look, light = self.look(css), self.look(css, True)
        clip = "overflow:clip" if css.get("clip") else ""
        desk = self.spot(i, parent, ";".join(x for x in (look, clip) if x))
        if sem.get("field"):
            return self.field(i, parent, desk, light, [k for k in walk(i) if k["t"] == "text"], sem["field"])
        if not items and not i.get("photos") and not i.get("states"):
            hand = {"bg": f"position:absolute;inset:0;z-index:0;{light}", "deco": "display:none"}.get(role, "display:none" if i["h"] > 14 and i["w"] > 14 else f"position:relative;width:{'100%' if i['w'] > i['h'] else '1px'};height:{n(max(1, i['h'])) if i['w'] > i['h'] else 1}px;{light}")
            return f'<span class="{self.s.add("display:block", desk, hand)}" aria-hidden="true"></span>'
        framed = bool(css.get("background") or css.get("stroke") or css.get("shadow") or i.get("photos"))
        texts = [k for k in walk(i) if k["t"] == "text"]
        pressed = is_button(i)
        pad, flow = self.hand_box(i, framed, pressed, role)
        name = self.s.add("", desk, f"{flow};{light}" + (f";{clip}" if clip and not pressed else "") + pad)
        body = self.photo(i)
        states = self.states.get(i["id"])
        if states:
            on = next((a["on"] for a in i.get("acts") or [] if a["kind"] == "change"), "ON_CLICK")
            kind = {"ON_HOVER": "hover", "MOUSE_ENTER": "hover", "AFTER_TIMEOUT": "timer"}.get(on, "click" if i.get("acts") else "host")
            names = [esc(s["to"]) for s in states]
            first = f'<div class="st on" data-st="{esc(i["id"])}">{self.inside(i)}</div>'
            rest = "".join(f'<div class="st" data-st="{esc(s["to"])}">{self.draw(s["ir"], i, "content")}</div>' for s in states)
            delay = next((a.get("delay") for a in i.get("acts") or [] if a.get("delay")), 0)
            return f'<div class="{name}" data-host="{esc(i["id"])}" data-on="{kind}" data-states="{",".join(names)}"{f" data-delay={int(delay * 1000)}" if delay else ""}>{body}{first}{rest}</div>'.replace(f" data-delay={int(delay * 1000)}", f' data-delay="{int(delay * 1000)}"')
        body += self.inside(i)
        change = next((a for a in i.get("acts") or [] if a["kind"] == "change"), None)
        href = sem.get("href") or next((a["to"] for a in i.get("acts") or [] if a["kind"] == "url"), "")
        nested = re.search(r"<(a|button|input|select|textarea)\b", body)
        if sem.get("toggle"):
            return f'<div class="{name}" data-acc="">{body}</div>'
        if href and not nested:
            label = "" if texts else f' aria-label="{esc(sem.get("label") or i.get("name") or "Open")}"'
            return f'<a class="{name}" href="{esc(href)}" data-event="{"cta_primary" if pressed else "link"}"{label}>{body}</a>'
        if sem.get("submit"):
            return f'<button type="submit" class="{name}">{body}</button>'
        if change and not nested:
            return f'<button type="button" class="{name}" data-go="{esc(change["host"])}|{esc(change["to"])}">{body}</button>'
        tag = sem.get("tag") if sem.get("tag") in ("nav", "form", "ul", "figure", "aside") else "div"
        more = {"nav": f' aria-label="{esc(sem.get("label") or "Main")}"', "form": ' class-form data-fxform="" novalidate'}.get(tag, "")
        return f'<{tag} class="{name}"{more.replace(" class-form", "")}>{body}</{tag}>'

    def hand_box(self, i: dict, framed: bool, pressed: bool, role: str) -> tuple[str, str]:
        items = [k for k in i.get("kids") or []]
        if pressed:
            return ";padding:12px 24px;min-height:46px", "position:relative;display:inline-flex;align-items:center;justify-content:center;width:auto;gap:10px;flex:none"
        centre = i["x"] + i["w"] / 2
        centred = bool(items) and sum(1 for k in items if abs(k["x"] + k["w"] / 2 - centre) < max(10, i["w"] * 0.02)) > len(items) / 2 and any(k["w"] < i["w"] * 0.95 for k in items)
        texts = [k for k in walk(i) if k["t"] == "text"]
        centred = centred or (bool(texts) and all(t["text"]["align"] == "center" for t in texts))
        across = i.get("layout", {}).get("mode") == "HORIZONTAL"
        gap = max(8, min(24, i.get("layout", {}).get("gap", 16) * 0.6 or 14))
        flow = f"position:relative;display:flex;flex-direction:column;gap:{n(gap)}px;align-items:{'center' if centred else 'stretch' if framed and not across else 'flex-start'};width:100%;max-width:100%;justify-content:{'center' if centred else 'flex-start'}"
        if i.get("photos"):
            tall = i["h"] / max(i["w"], 1)
            flow += f";min-height:{n(min(150, max(38, tall * 100)))}cqw" if i["w"] > self.base * 0.7 else f";min-height:{n(min(120, tall * 70))}cqw"
            if items:
                flow += ";justify-content:flex-end" if not centred else ""
        roles = self.roles(i)
        if i["w"] < self.base * 0.6 and any(r == "bg" for r in roles.values()) and not i.get("photos") and i["h"] > 200:
            low = bool(texts) and sum(t["y"] + t["h"] / 2 > i["y"] + i["h"] * 0.55 for t in texts) > len(texts) / 2
            flow += f";min-height:{n(min(i['h'] * 0.9, 440))}px" + (";justify-content:flex-end" if low else "") + (";padding:18px" if not framed else "")
        small = i["w"] <= 90 and i["h"] <= 90
        if small:
            return "", f"position:relative;display:grid;place-items:center;flex:none;width:{n(i['w'] * 0.95)}px;height:{n(i['h'] * 0.95)}px"
        return (";padding:14px" if i.get("photos") and i["w"] < self.base * 0.7 and role == "content" else ";padding:20px" if framed and i["w"] < self.base * 0.9 and items and role == "content" else ""), flow

    def field(self, i: dict, parent: dict, desk: str, light: str, texts: list[dict], f: dict) -> str:
        self.form += 1
        fid = f"fx-{f.get('name', 'field')}-{self.form}"
        t = texts[0]["text"] if texts else {"family": "", "weight": 400, "size": 16, "lh": 20, "color": "#333"}
        base, dsk, hand = self.type(t)
        left = (texts[0]["x"] - i["x"]) if texts else 16
        pad = f"padding:0 {self.u(max(8, min(40, left)))}"
        name = self.s.add(base, f"{desk};{dsk};{pad}", f"position:relative;width:100%;min-height:50px;{light};{hand};padding:12px 16px;display:block")
        label, need = esc(f.get("label") or (words(t) if texts else "Field")), " required" if f.get("required", True) else ""
        hint = esc(words(t)) if texts else ""
        if f.get("type") == "checkbox":
            name = self.s.add(base, desk, f"position:relative;flex:none;width:24px;height:24px;{light}")
            return f'<div class="{name}"><input id="{fid}" type="checkbox" class="tickbox" name="{esc(f.get("name", "consent"))}" value="yes" aria-label="{label}"{need}></div>'
        if f.get("type") == "textarea":
            control = f'<textarea id="{fid}" name="{esc(f.get("name", "message"))}" placeholder="{hint}" aria-label="{label}"{need}></textarea>'
        elif f.get("type") == "select" and f.get("options"):
            options = "".join(f"<option>{esc(o)}</option>" for o in f.get("options") or [])
            control = f'<select id="{fid}" name="{esc(f.get("name", "choice"))}" aria-label="{label}"{need}><option value="">{hint}</option>{options}</select>'
        else:
            kind = f.get("type") if f.get("type") in ("email", "tel", "number", "date", "file", "url") else "text"
            control = f'<input id="{fid}" type="{kind}" name="{esc(f.get("name", "field"))}" placeholder="{hint}" aria-label="{label}"{need}>'
        return f'<div class="{name}">{control}</div>'

    def curve(self, i: dict, parent: dict, role: str) -> str:
        """Text on a path, as SVG text so it stays readable and selectable."""
        t, net = i["text"], i.get("network") or {}
        w, h = i["size"]
        pts, parts = net.get("vertices") or [], []
        at = lambda k: (pts[k].get("position") or pts[k]) if k < len(pts) else {"x": 0, "y": 0}
        for s in net.get("segments") or []:
            p, q = at(s.get("start", 0)), at(s.get("end", 0))
            ts, te = s.get("startTangent") or {"x": 0, "y": 0}, s.get("endTangent") or {"x": 0, "y": 0}
            parts.append(("" if parts else f"M{n(p['x'])} {n(p['y'])}") + f"C{n(p['x'] + ts['x'])} {n(p['y'] + ts['y'])} {n(q['x'] + te['x'])} {n(q['y'] + te['y'])} {n(q['x'])} {n(q['y'])}")
        d = "".join(parts) or f"M{n(w / 2)} {n(h)}A{n(w / 2)} {n(h / 2)} 0 1 1 {n(w / 2)} 0A{n(w / 2)} {n(h / 2)} 0 1 1 {n(w / 2)} {n(h)}"
        pid = "c" + re.sub(r"\W", "", i["id"])[-10:]
        base, _, _ = self.type({**t, "ls": 0})
        fill = t.get("color", "#000")
        place = self.s.add("display:block;overflow:visible", self.spot(i, parent, "overflow:visible"), f"position:relative;width:min(100%,{n(i['w'] * 0.8)}px);aspect-ratio:{n(i['w'])}/{n(i['h'])}" if role == "content" else "display:none")
        style = self.s.add(base + f";font-size:{n(t['size'])}px;letter-spacing:{n(t.get('ls') or 0)}px", "", "")
        return (f'<span class="{place}" role="img" aria-label="{esc(words(t))}"><svg viewBox="0 0 {n(w)} {n(h)}" width="100%" height="100%" overflow="visible" aria-hidden="true"><defs><path id="{pid}" d="{d}"></path></defs>'
                f'<text class="{style}" fill="{fill}"><textPath href="#{pid}" startOffset="{n((i.get("start") or {}).get("position", 0) * 100 / max(1, len(net.get("segments") or [1])) + (i.get("start") or {}).get("segment", 0) * 100 / max(1, len(net.get("segments") or [1])))}%">{esc(words(t))}</textPath></text></svg></span>')

    def draw(self, i: dict, parent: dict, role: str) -> str:
        if i["t"] == "text":
            return self.text(i, parent)
        if i["t"] == "art":
            return self.picture(i, parent, role)
        if i["t"] == "curve":
            return self.curve(i, parent, role)
        return self.box(i, parent, role)

    # -- page parts
    def band(self, g: dict, number: int) -> str:
        frame = {"id": f"band-{number}", "x": 0, "y": g["y"], "w": self.base, "h": g["h"], "kids": g["items"]}
        self.eager, self.lift = number == 0, number > 0
        whole = len(g["items"]) == 1 and g["items"][0]["t"] == "box" and g["items"][0]["w"] >= self.base * 0.9
        pad = "" if whole else "padding:40px 20px;"
        name = self.s.add("", f"height:{self.u(g['h'])};z-index:{number + 1}", f"{pad}display:flex;flex-direction:column;gap:20px")
        if whole:  # the section box itself becomes the band on a phone
            item = g["items"][0]
            return f'<div class="band {name}">{self.full(item, frame)}</div>'
        return f'<div class="band {name}">{self.inside(frame)}</div>'

    def full(self, i: dict, parent: dict) -> str:
        css = i.get("css") or {}
        look, light = self.look(css), self.look(css, True)
        pad_hand = "padding:52px 20px;"
        texts = [k for k in walk(i) if k["t"] == "text"]
        centred = bool(texts) and sum(t["text"]["align"] == "center" for t in texts) >= len(texts) / 2
        tall = f"min-height:{n(min(130, max(40, i['h'] / i['w'] * 130)))}cqw;justify-content:flex-end;" if i.get("photos") else ""
        if self.stacked(i):
            tall = f"background:{i.get('under') or css.get('background') or '#222'};"
        name = self.s.add("", self.spot(i, parent, look + (";overflow:clip" if css.get("clip") else "")), f"position:relative;display:flex;flex-direction:column;gap:26px;align-items:{'center' if centred else 'stretch'};{pad_hand}{tall}{light};overflow:clip;width:100%")
        sem = self.sem.get(i["id"], {})
        states = self.states.get(i["id"])
        body = self.photo(i)
        if states:
            rest = "".join(f'<div class="st" data-st="{esc(s["to"])}">{self.draw(s["ir"], i, "content")}</div>' for s in states)
            return f'<div class="{name}" data-host="{esc(i["id"])}" data-on="host" data-states="{",".join(esc(s["to"]) for s in states)}">{body}<div class="st on" data-st="{esc(i["id"])}">{self.inside(i)}</div>{rest}</div>'
        tag = "form" if sem.get("tag") == "form" else "div"
        return f'<{tag} class="{name}"{" data-fxform=" + chr(34) + chr(34) + " novalidate" if tag == "form" else ""}>{body}{self.inside(i)}</{tag}>'

    def header(self, menu: list[dict], mark: dict | None, ink: str, nav_font: str) -> str:
        """The pinned part exactly as drawn on desktop; the same links behind a menu button on a phone."""
        frame = {"id": "head", "x": 0, "y": 0, "w": self.base, "h": 0, "kids": self.p["pinned"]}
        self.eager = True
        drawn = "".join(self.draw(k, frame, "content") for k in self.p["pinned"])
        ratio = self.s.add(f"--r:{n(mark['w'])}/{n(mark['h'])}", "", "") if mark else ""
        logo = f'<a class="mark {ratio}" href="/" aria-label="Home"><wf-pic id="{mark["asset"]}" data-s="20"></wf-pic></a>' if mark else "<span></span>"
        links = "".join(f'<a href="{esc(m["href"])}">{esc(m["label"])}</a>' for m in menu)
        skin = self.s.add(f"--ink:{ink};--nav:{nav_font}", "", "")
        return (f'<div class="fx-head {skin}"><div class="fx"><div class="desk">{drawn}</div>'
                f'<div class="menu-x hand">{logo}<button type="button" data-menu="" aria-expanded="false" aria-controls="fx-drop" aria-label="Menu"><span></span></button></div><nav class="drop hand" id="fx-drop" aria-label="Menu">{links}</nav></div></div>')
