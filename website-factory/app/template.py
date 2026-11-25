"""One section template language, many outputs.

Sections are small XML files. `{path}` interpolates, `<If test>`, `<For each as i>` branch and loop, and a few
capitalised builtins (Pic, Btn, Icon, Title, Rich, Form, Art, Html) cover the parts each platform does differently.
Every adapter walks the same tree, so a section is written once and compiled to HTML, TSX, Astro, PHP or Django.
"""
from __future__ import annotations

import html
import re
from functools import lru_cache
from pathlib import Path

from lxml import etree

SECTIONS = Path(__file__).parent / "sections"
VOID = {"img", "input", "br", "hr", "source", "meta", "link", "path", "circle", "rect", "line", "polyline", "polygon", "ellipse"}
EXPR = re.compile(r"\{([a-zA-Z_][\w.]*)(?:\|(\w+))?\}")
PIC = re.compile(r'<wf-pic id="(a\d+)"(?: data-s="(\d+)")?(?: data-e="(1)")?></wf-pic>')


def pic_sizes(m) -> str:
    """How wide the picture is drawn, as a share of the screen. Without a measure, half of a desktop screen is assumed."""
    return f"(min-width: 1200px) {m.group(2)}vw, 100vw" if m.group(2) else "(min-width: 900px) 50vw, 100vw"


BUILTINS = {"If", "For", "Pic", "Btn", "Icon", "Title", "Rich", "Form", "Art", "Html", "Text"}


@lru_cache(maxsize=None)
def load(name: str) -> etree._Element:
    parser = etree.XMLParser(remove_comments=True)
    return etree.fromstring((SECTIONS / f"{name}.xml").read_bytes(), parser)


def collapse(text: str | None) -> str:
    """Whitespace between tags is layout noise in templates; keep single separating spaces inside text."""
    if not text:
        return ""
    if not text.strip():
        return ""
    return re.sub(r"\s+", " ", text)


def parts(text: str):
    """Split into ('text', value) and ('expr', path, filter)."""
    pos = 0
    for m in EXPR.finditer(text):
        if m.start() > pos:
            yield ("text", text[pos:m.start()])
        yield ("expr", m.group(1), m.group(2) or "")
        pos = m.end()
    if pos < len(text):
        yield ("text", text[pos:])


def resolve(path: str, scope: dict):
    value = scope
    for step in path.split("."):
        if isinstance(value, dict):
            value = value.get(step)
        else:
            return None
        if value is None:
            return None
    return value


def apply_filter(value, name: str):
    if name == "pad2":
        return f"{int(value) + 1:02d}"
    if name == "n":
        return str(int(value) + 1)
    return "" if value is None else value


def truthy(test: str, scope: dict) -> bool:
    """`a`, `!a`, `a == 'x'`, `a != 'x'`, joined with and / ||."""
    if "||" in test:
        return any(truthy(t, scope) for t in test.split("||"))
    if " and " in test:
        return all(truthy(t, scope) for t in test.split(" and "))
    test = test.strip()
    m = re.match(r"^([\w.]+)\s*(==|!=)\s*'([^']*)'$", test)
    if m:
        same = str(resolve(m.group(1), scope) or "") == m.group(3)
        return same if m.group(2) == "==" else not same
    return not resolve(test[1:], scope) if test.startswith("!") else bool(resolve(test, scope))


def emphasise(text: str) -> str:
    """Escape, then allow *accent* emphasis and manual | line breaks in headings."""
    safe = html.escape(str(text or ""), quote=False)
    safe = re.sub(r"\*([^*]+)\*", r"<em>\1</em>", safe)
    return safe.replace("|", "<br>")


def rich(text: str, level: str = "h3") -> str:
    """Paragraphs, '- ' lists and '## ' subheads. Nothing else, so copy can never inject markup."""
    out, bullets = [], []

    def flush():
        if bullets:
            out.append("<ul>" + "".join(f"<li>{b}</li>" for b in bullets) + "</ul>")
            bullets.clear()

    for block in re.split(r"\n+", str(text or "").strip()):
        line = block.strip()
        if not line:
            continue
        safe = html.escape(line, quote=False)
        safe = re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", safe)
        safe = re.sub(r"\*([^*]+)\*", r"<em>\1</em>", safe)
        if line.startswith("- "):
            bullets.append(safe[2:])
            continue
        flush()
        out.append(f"<{level}>{safe[3:]}</{level}>" if line.startswith("## ") else f"<p>{safe}</p>")
    flush()
    return "".join(out)


class HtmlEmitter:
    """Evaluates a template to static HTML. `kit` supplies pic/btn/icon/form/art rendering."""

    def __init__(self, kit):
        self.kit = kit

    def render(self, name: str, scope: dict) -> str:
        return self.node(load(name), scope)

    def text(self, value: str, scope: dict) -> str:
        out = []
        for part in parts(value):
            if part[0] == "text":
                out.append(html.escape(part[1], quote=False))
            else:
                out.append(html.escape(str(apply_filter(resolve(part[1], scope), part[2])), quote=False))
        return "".join(out)

    def attr(self, value: str, scope: dict) -> str:
        out = []
        for part in parts(value):
            raw = part[1] if part[0] == "text" else str(apply_filter(resolve(part[1], scope), part[2]))
            out.append(html.escape(raw, quote=True))
        return "".join(out)

    def children(self, node, scope: dict) -> str:
        out = [self.text(collapse(node.text), scope)]
        for child in node:
            out.append(self.node(child, scope))
            out.append(self.text(collapse(child.tail), scope))
        return "".join(out)

    def node(self, node, scope: dict) -> str:
        tag = node.tag
        if tag in BUILTINS:
            return getattr(self, "b_" + tag.lower())(node, scope)
        attrs = "".join(f' {k}="{self.attr(v, scope)}"' for k, v in node.attrib.items())
        if tag in VOID and len(node) == 0 and not node.text:
            return f"<{tag}{attrs}>" if tag in {"img", "input", "br", "hr", "source"} else f"<{tag}{attrs}/>"
        return f"<{tag}{attrs}>{self.children(node, scope)}</{tag}>"

    def b_if(self, node, scope):
        return self.children(node, scope) if truthy(node.get("test"), scope) else ""

    def b_for(self, node, scope):
        items = resolve(node.get("each"), scope) or []
        return "".join(self.children(node, {**scope, node.get("as"): item, "i": i}) for i, item in enumerate(items))

    def b_text(self, node, scope):
        return html.escape(str(resolve(node.get("of"), scope) or ""), quote=False)

    def b_title(self, node, scope):
        tag = node.get("as", "h2")
        if "{" in tag:
            tag = self.attr(tag, scope) or "h2"
        value = resolve(node.get("of"), scope)
        if not value:
            return ""
        extra = "".join(f' {k}="{self.attr(v, scope)}"' for k, v in node.attrib.items() if k not in ("as", "of"))
        return f"<{tag}{extra}>{emphasise(value)}</{tag}>"

    def b_rich(self, node, scope):
        value = resolve(node.get("of"), scope)
        if not value:
            return ""
        return f'<div class="{html.escape(node.get("class", "rich"))}">{rich(value, node.get("level", "h3"))}</div>'

    def b_pic(self, node, scope):
        return self.kit.pic(resolve(node.get("of"), scope), cls=self.attr(node.get("class", ""), scope),
                            sizes=node.get("sizes", "100vw"), eager=node.get("eager") == "true")

    def b_btn(self, node, scope):
        link = resolve(node.get("of"), scope)
        return self.kit.btn(link, node.get("kind", "primary")) if link and link.get("label") else ""

    def b_icon(self, node, scope):
        return self.kit.icon(self.attr(node.get("name", ""), scope))

    def b_form(self, node, scope):
        return self.kit.form(resolve(node.get("of"), scope), scope)

    def b_art(self, node, scope):
        return self.kit.art(resolve(node.get("of"), scope) if node.get("of") else node.get("name"), node.get("class", ""))

    def b_html(self, node, scope):
        markup = str(resolve(node.get("of"), scope) or "")
        return PIC.sub(lambda m: self.kit.pic(m.group(1), cls="pic", sizes=pic_sizes(m), eager=bool(m.group(3))), re.sub(r'href="(/[^"]*)"', lambda m: f'href="{html.escape(self.kit.href(m[1]), quote=True)}"', markup))
