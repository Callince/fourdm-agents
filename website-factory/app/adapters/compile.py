"""Compiles section templates to component source: TSX (Next.js), Astro and PHP (WordPress)."""
from __future__ import annotations

import json
import re

from lxml import etree

from .. import library
from ..template import BUILTINS, VOID, collapse, load, parts

JSX_ATTR = {"class": "className", "tabindex": "tabIndex", "for": "htmlFor", "colspan": "colSpan", "viewBox": "viewBox", "viewbox": "viewBox", "stroke-width": "strokeWidth", "stroke-linecap": "strokeLinecap",
            "stroke-linejoin": "strokeLinejoin", "stroke-dasharray": "strokeDasharray", "stop-color": "stopColor", "clip-path": "clipPath", "text-anchor": "textAnchor", "preserveaspectratio": "preserveAspectRatio",
            "gradientunits": "gradientUnits", "gradienttransform": "gradientTransform", "patternunits": "patternUnits", "datetime": "dateTime", "startoffset": "startOffset", "maxlength": "maxLength", "autocomplete": "autoComplete", "spellcheck": "spellCheck"}
JSX_TAG = {"lineargradient": "linearGradient", "radialgradient": "radialGradient", "clippath": "clipPath", "textpath": "textPath"}


def pascal(name: str) -> str:
    return "".join(w.capitalize() for w in re.split(r"[-_]", name))


def js_test(test: str) -> str:
    if "||" in test:
        return " || ".join(js_test(t) for t in test.split("||"))
    if " and " in test:
        return " && ".join(js_test(t) for t in test.split(" and "))
    test = test.strip()
    return re.sub(r"\s(==|!=)\s", lambda m: f" {m.group(1)}= ", test)


class Jsx:
    """`dialect` is 'react' or 'astro'."""

    def __init__(self, dialect: str):
        self.react = dialect == "react"
        self.uses: set[str] = set()

    def expr(self, path: str, name: str) -> str:
        if name == "pad2":
            return f"String({path} + 1).padStart(2, '0')"
        if name == "n":
            return f"{path} + 1"
        return path

    def attr(self, key: str, value: str) -> str:
        key = (JSX_ATTR.get(key, key) if self.react else key)
        bits = list(parts(value))
        if not any(b[0] == "expr" for b in bits):
            if self.react and key == "tabIndex":
                return f" {key}={{{value}}}"
            return f' {key}="{value}"'
        if len(bits) == 1:
            return f" {key}={{{self.expr(bits[0][1], bits[0][2])}}}"
        return f" {key}={{`" + "".join(b[1] if b[0] == "text" else "${" + self.expr(b[1], b[2]) + "}" for b in bits) + "`}"

    def text(self, value: str) -> str:
        out = ""
        for b in parts(value):
            out += re.sub(r"[{}]", lambda m: "{'" + m.group() + "'}", b[1]) if b[0] == "text" else "{" + self.expr(b[1], b[2]) + "}"
        return out

    def kids(self, node, depth: int) -> list[str]:
        pad, out = "  " * depth, []
        head = self.text(collapse(node.text)).strip()
        if head:
            out.append(pad + head)
        for child in node:
            if not isinstance(child.tag, str):
                continue
            out += self.node(child, depth)
            tail = self.text(collapse(child.tail)).strip()
            if tail:
                out.append(pad + tail)
        return out

    def node(self, node, depth: int, key: str = "") -> list[str]:
        pad, tag = "  " * depth, node.tag
        if tag in BUILTINS:
            return [line for line in getattr(self, "b_" + tag.lower())(node, depth)]
        name = JSX_TAG.get(tag, tag) if self.react else tag
        attrs = key + "".join(self.attr(k, v) for k, v in node.attrib.items())
        body = self.kids(node, depth + 1)
        if not body:
            return [f"{pad}<{name}{attrs} />"] if tag in VOID else [f"{pad}<{name}{attrs}></{name}>"]
        if len(body) == 1 and len(body[0].strip()) + len(attrs) < 90:
            return [f"{pad}<{name}{attrs}>{body[0].strip()}</{name}>"]
        return [f"{pad}<{name}{attrs}>", *body, f"{pad}</{name}>"]

    def wrap(self, node, depth: int) -> list[str]:
        """A single element stays bare; several are wrapped in a fragment."""
        elements = [c for c in node if isinstance(c.tag, str)]
        if len(elements) == 1 and elements[0].tag not in ("If", "For") and not collapse(node.text).strip():
            return self.kids(node, depth)
        tags = ("<>", "</>") if self.react else ("<Fragment>", "</Fragment>")
        return ["  " * depth + tags[0], *self.kids(node, depth + 1), "  " * depth + tags[1]]

    def b_if(self, node, depth):
        pad = "  " * depth
        test = js_test(node.get("test"))
        test = f"({test})" if "||" in test else test
        return [f"{pad}{{{test} && (", *self.wrap(node, depth + 1), f"{pad})}}"]

    def b_for(self, node, depth):
        pad, name = "  " * depth, node.get("as")
        elements = [c for c in node if isinstance(c.tag, str)]
        index = node.get("i") or "index"
        body = self.node(elements[0], depth + 1, f" key={{{index}}}" if self.react else "")
        args = f"({name}, {index})" if self.react or node.get("i") else f"({name})"
        return [f"{pad}{{{node.get('each')}.map({args} => (", *body, f"{pad}))}}"]

    def component(self, component: str, depth: int, **props) -> list[str]:
        self.uses.add(component)
        rendered = ""
        for key, value in props.items():
            if value is None or value == "":
                continue
            rendered += f" {key}" if value is True else f" {key}={{{value[1:]}}}" if value.startswith("=") else self.attr(key if key != "className" else "class", value)
        return ["  " * depth + f"<{component}{rendered} />"]

    def b_pic(self, node, depth):
        return self.component("Picture", depth, id="=" + node.get("of"), **{"className": node.get("class", "")}, sizes=node.get("sizes"), eager=True if node.get("eager") == "true" else None)

    def b_btn(self, node, depth):
        return self.component("Button", depth, link="=" + node.get("of"), kind=node.get("kind"))

    def b_icon(self, node, depth):
        return self.component("Icon", depth, name=node.get("name"))

    def b_title(self, node, depth):
        reveal = node.get("data-reveal")
        return self.component("Title", depth, **{"as": node.get("as"), "text": "=" + node.get("of"), "className": node.get("class", "")}, reveal=reveal)

    def b_rich(self, node, depth):
        return self.component("Rich", depth, text="=" + node.get("of"), level=node.get("level"))

    def b_form(self, node, depth):
        return self.component("EnquiryForm", depth, form="=" + node.get("of"), id="=s.id", site="=site")

    def b_art(self, node, depth):
        return self.component("Art", depth, name=("=" + node.get("of")) if node.get("of") else node.get("name"), **{"className": node.get("class", "")})

    def b_text(self, node, depth):
        return ["  " * depth + "{" + node.get("of") + "}"]

    def b_html(self, node, depth):
        return []


def uses_site(node: etree._Element) -> bool:
    return "site." in etree.tostring(node, encoding="unicode") or any(c.tag == "Form" for c in node.iter() if isinstance(c.tag, str))


def tsx(section: str) -> str:
    jsx, tree = Jsx("react"), load(section)
    body = "\n".join(jsx.node(tree, 2))
    name = pascal(section)
    imports = [f"import {{ {u} }} from '@/components/ui/{u}';" for u in sorted(jsx.uses)]
    site = uses_site(tree)
    imports.append(f"import type {{ {name}Content, SectionProps }} from '@/types/sections';")
    args = "{ s, site }" if site else "{ s }"
    return "\n".join(imports) + f"\n\nexport function {name}({args}: SectionProps<{name}Content>) {{\n  return (\n{body}\n  );\n}}\n"


def astro(section: str) -> str:
    jsx, tree = Jsx("astro"), load(section)
    body = "\n".join(jsx.node(tree, 0))
    imports = [f"import {u} from '../ui/{u}.astro';" for u in sorted(jsx.uses)]
    site = uses_site(tree)
    imports.append(f"import type {{ {pascal(section)}Content, SectionProps }} from '../../types/sections';")
    return "---\n" + "\n".join(imports) + f"\n\ntype Props = SectionProps<{pascal(section)}Content>;\nconst {{ s{', site' if site else ''} }} = Astro.props;\n---\n\n{body}\n"


def types(names: list[str]) -> str:
    """TypeScript interfaces generated from the same field definitions the writers are held to."""
    out = ["// Generated from the section library. Each interface lists exactly what a section accepts.", "",
           "export interface Link {\n  label: string;\n  href: string;\n}", "",
           "export interface FormField {\n  name: string;\n  label: string;\n  type: string;\n  required?: boolean;\n  wide?: boolean;\n  options?: string[];\n}", "",
           "export interface FormSpec {\n  fields?: FormField[];\n  submit?: string;\n  consent?: string;\n}", "",
           "export interface SiteInfo {\n  brand: string;\n  phone: string;\n  phoneHref: string;\n  email: string;\n  emailHref: string;\n  address: string;\n  hours: string;\n  formEndpoint: string;\n}", "",
           "export interface SectionBase {\n  id: string;\n  tone: 'base' | 'tint' | 'accent' | 'second' | 'deep';\n}", "",
           "export interface SectionProps<T> {\n  s: T & SectionBase;\n  site: SiteInfo;\n}"]
    for name in names:
        fields = library.SECTIONS[name]["fields"]
        lists, body = [], []
        for raw, spec in fields.items():
            key, opt = raw.rstrip("?"), "?" if raw.endswith("?") else ""
            if isinstance(spec, dict):
                item = f"{pascal(name)}{pascal(key)[:-1] if key.endswith('s') else pascal(key)}"
                lists.append(f"export interface {item} {{\n" + "".join(f"  {k.rstrip('?')}{'?' if k.endswith('?') else ''}: {ts(v)};\n" for k, v in spec["list"].items()) + "}")
                body.append(f"  {key}{opt}: {item}[];\n")
            else:
                body.append(f"  {key}{opt}: {ts(spec)};\n")
        out += [""] + [line for item in lists for line in (item, "")] + [f"export interface {pascal(name)}Content {{\n" + "".join(body) + "}"]
    return "\n".join(out) + "\n"


def ts(spec: str) -> str:
    return {"link": "Link", "bool": "boolean", "form": "FormSpec"}.get(spec, "string")


# ---- PHP ---------------------------------------------------------------------------------
def php_path(path: str) -> str:
    head, *rest = path.split(".")
    return f"${head}" + "".join(f"['{r}']" for r in rest)


def php_test(test: str) -> str:
    if "||" in test:
        return " || ".join(php_test(t) for t in test.split("||"))
    if " and " in test:
        return " && ".join(php_test(t) for t in test.split(" and "))
    test = test.strip()
    m = re.match(r"^([\w.]+)\s*(==|!=)\s*'([^']*)'$", test)
    if m:
        return f"( {php_path(m.group(1))} ?? '' ) {m.group(2)}= '{m.group(3)}'"
    return f"empty( {php_path(test[1:])} )" if test.startswith("!") else f"! empty( {php_path(test)} )"


class Php:
    def out(self, path: str, name: str, attr: bool) -> str:
        if name == "pad2":
            return f"<?php echo esc_html( sprintf( '%02d', {php_path(path)} + 1 ) ); ?>"
        if name == "n":
            return f"<?php echo esc_html( {php_path(path)} + 1 ); ?>"
        fn = "esc_url" if attr and path.endswith("Href") else "esc_attr" if attr else "esc_html"
        return f"<?php echo {fn}( {php_path(path)} ?? '' ); ?>"

    def text(self, value: str, attr=False) -> str:
        return "".join(b[1].replace("&", "&amp;").replace("<", "&lt;") if b[0] == "text" else self.out(b[1], b[2], attr) for b in parts(value))

    def kids(self, node, depth) -> list[str]:
        pad, out = "\t" * depth, []
        head = self.text(collapse(node.text)).strip()
        if head:
            out.append(pad + head)
        for child in node:
            out += self.node(child, depth)
            tail = self.text(collapse(child.tail)).strip()
            if tail:
                out.append(pad + tail)
        return out

    def node(self, node, depth) -> list[str]:
        pad, tag = "\t" * depth, node.tag
        get = node.get
        call = lambda code: [f"{pad}<?php {code} ?>"]
        if tag == "If":
            return [f"{pad}<?php if ( {php_test(get('test'))} ) : ?>", *self.kids(node, depth + 1), f"{pad}<?php endif; ?>"]
        if tag == "For":
            index = f"${get('i')} => " if get("i") else ""
            return [f"{pad}<?php foreach ( {php_path(get('each'))} ?? array() as {index}${get('as')} ) : ?>", *self.kids(node, depth + 1), f"{pad}<?php endforeach; ?>"]
        if tag == "Pic":
            return call(f"site_picture( {php_path(get('of'))} ?? '', '{get('class', '')}', '{get('sizes', '100vw')}', {'true' if get('eager') else 'false'} );")
        if tag == "Btn":
            return call(f"site_button( {php_path(get('of'))} ?? array(), '{get('kind')}' );")
        if tag == "Icon":
            name = get("name")
            arg = f"{php_path(name[1:-1])} ?? ''" if name.startswith("{") else f"'{name}'"
            return call(f"site_icon( {arg} );")
        if tag == "Title":
            return call(f"site_title( {php_path(get('of'))} ?? '', '{get('as')}', '{get('class', '')}', '{get('data-reveal', '')}' );")
        if tag == "Rich":
            return call(f"site_rich( {php_path(get('of'))} ?? '', '{get('level', 'h3')}' );")
        if tag == "Form":
            return call(f"site_form( {php_path(get('of'))} ?? array(), $s['id'] );")
        if tag == "Art":
            return call(f"site_art( {php_path(get('of')) + chr(32) + '??' + chr(32) + chr(39) * 2 if get('of') else chr(39) + get('name') + chr(39)}, '{get('class', '')}' );")
        if tag == "Html":
            return call("site_bespoke( $s['html'] ?? '' );")
        attrs = "".join(f' {k}="{self.text(v, True)}"' for k, v in node.attrib.items())
        body = self.kids(node, depth + 1)
        if not body:
            return [f"{pad}<{tag}{attrs}></{tag}>" if tag not in VOID else f"{pad}<{tag}{attrs}>"]
        if len(body) == 1 and len(body[0].strip()) < 100:
            return [f"{pad}<{tag}{attrs}>{body[0].strip()}</{tag}>"]
        return [f"{pad}<{tag}{attrs}>", *body, f"{pad}</{tag}>"]


def php(section: str) -> str:
    return (f"<?php\n/**\n * Section: {section}.\n *\n * @var array $attributes Block attributes.\n * @package Site\n */\n\n$s    = site_section( $attributes );\n$site = site_info();\n?>\n"
            + "\n".join(Php().node(load(section), 0)) + "\n")


def jsx_static(markup: str, name: str) -> str:
    """A signature section as a plain component. Text and values are string literals, so nothing in the copy can be read as code."""
    root = etree.fromstring(re.sub(r"<wf-pic ([^>]*)></wf-pic>", r"<wf-pic \1/>", html_to_xml(markup)))
    pictures = False

    def attr(key: str, value: str) -> str:
        key = JSX_ATTR.get(key, key)
        if "-" in key and not key.startswith(("aria-", "data-")):
            key = re.sub(r"-(\w)", lambda m: m[1].upper(), key)
        if key in ("required", "novalidate", "checked", "disabled", "multiple", "noValidate"):
            return f" {'noValidate' if key == 'novalidate' else key}"
        return f" {key}={{{value if key in ('tabIndex', 'colSpan') and value.lstrip('-').isdigit() else json.dumps(value, ensure_ascii=False)}}}"

    def text(value: str | None) -> list[str]:
        value = re.sub(r"\s+", " ", value or "")
        return [f"{{{json.dumps(value, ensure_ascii=False)}}}"] if value else []

    def node(el, depth: int) -> list[str]:
        nonlocal pictures
        pad = "  " * depth
        if el.tag == "wf-pic":
            pictures = True
            share, eager = el.get("data-s"), " eager" if el.get("data-e") else ""
            sizes = f"(min-width: 1200px) {share}vw, 100vw" if share else "(min-width: 900px) 50vw, 100vw"
            return [f'{pad}<Picture id="{el.get("id", "")}" className="pic" sizes="{sizes}"{eager} />']
        tag = JSX_TAG.get(el.tag, el.tag)
        open_ = f"{pad}<{tag}" + "".join(attr(k, v) for k, v in el.attrib.items())
        inner = [f"{pad}  {t}" for t in text(el.text)]
        for child in el:
            if isinstance(child.tag, str):
                inner += node(child, depth + 1)
            inner += [f"{pad}  {t}" for t in text(child.tail)]
        return [f"{open_} />"] if not inner else [f"{open_}>", *inner, f"{pad}</{tag}>"]

    body = "\n".join(node(root, 2))
    imports = "import { Picture } from '@/components/ui/Picture';\n" if pictures else ""
    return f"{imports}\nexport function {name}() {{\n  return (\n{body}\n  );\n}}\n"


def html_to_xml(markup: str) -> str:
    from lxml import html as lhtml
    return etree.tostring(lhtml.fragment_fromstring(markup), encoding="unicode", method="xml")
