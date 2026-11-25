"""Compiles section templates to Shopify Liquid, with a settings schema so every word and picture can be changed in the theme editor."""
from __future__ import annotations

import json
import re

from .. import library, vector
from ..template import VOID, collapse, load, parts

TONES = [{"value": t, "label": {"base": "Plain", "tint": "Tint", "accent": "Accent", "second": "Second colour", "deep": "Dark"}[t]} for t in library.TONES]


def flat(fields: dict) -> dict:
    return {k.rstrip("?"): v for k, v in fields.items()}


def the_list(section: str) -> tuple[str, dict] | None:
    return next(((k, v) for k, v in flat(library.SECTIONS[section]["fields"]).items() if isinstance(v, dict)), None)


def label(key: str) -> str:
    names = {"q": "Question", "a": "Answer", "colA": "First column", "colB": "Second column", "cta": "Button", "cta2": "Second button", "flip": "Picture on the right", "intro": "Intro", "art": "Artwork", "eyebrow": "Small label"}
    return names.get(key, re.sub(r"(\d)", r" \1", key).replace("_", " ").strip().capitalize())


def setting(key: str, spec: str, icons: list[str]) -> list[dict]:
    name = label(key)
    if spec == "link":
        return [{"type": "text", "id": f"{key}_label", "label": f"{name} label"}, {"type": "url", "id": f"{key}_link", "label": f"{name} link"}]
    if spec.startswith("image"):
        return [{"type": "image_picker", "id": key, "label": name}, {"type": "text", "id": f"{key}_bundled", "label": f"{name} that came with the theme", "info": "Used until you choose a picture"}]
    if spec == "bool":
        return [{"type": "checkbox", "id": key, "label": name, "default": False}]
    if spec == "icon":
        return [{"type": "select", "id": key, "label": name, "options": [{"value": "none", "label": "None"}, *({"value": i, "label": i.replace("-", " ").capitalize()} for i in icons)], "default": "none"}]
    if spec == "art":
        return [{"type": "select", "id": key, "label": name, "options": [{"value": s, "label": s.replace("-", " ").capitalize()} for s in vector.STYLES], "default": next(iter(vector.STYLES))}]
    if spec.startswith("rich"):
        return [{"type": "richtext", "id": key, "label": name}]
    if spec == "form":
        return []
    size = int(spec.split(":")[1]) if ":" in spec else 60
    return [{"type": "textarea" if size > 90 else "text", "id": key, "label": name}]


class Liquid:
    def __init__(self, section: str):
        self.fields = flat(library.SECTIONS[section]["fields"])
        found = the_list(section)
        self.list = found[0] if found else ""
        self.items = flat(found[1]["list"]) if found else {}
        self.first_loop = True

    def where(self, path: str) -> tuple[str, str]:
        """(Liquid path without suffix, kind of field)."""
        head, _, key = path.partition(".")
        if head == "it":
            return f"block.settings.{key}", str(self.items.get(key, "text"))
        if head == "site":
            return f"settings.{key}", "text"
        return f"section.settings.{key}", str(self.fields.get(key, "text"))

    def out(self, path: str, name: str) -> str:
        if name in ("pad2", "n"):
            return "{{ forloop.index | prepend: '0' | slice: -2, 2 }}" if name == "pad2" else "{{ forloop.index }}"
        if path == "s.id":
            return "{{ section.settings.anchor | default: section.id }}"
        if path == "s.tone":
            return "{{ section.settings.tone }}"
        if path == "site.phoneHref":
            return "tel:{{ settings.phone | remove: ' ' | remove: '-' | remove: '(' | remove: ')' }}"
        if path == "site.emailHref":
            return "mailto:{{ settings.email | escape }}"
        return f"{{{{ {self.where(path)[0]} | escape }}}}"

    def test(self, test: str) -> str:
        if "||" in test:
            return " or ".join(self.test(t) for t in test.split("||"))
        if " and " in test:
            return " and ".join(self.test(t) for t in test.split(" and "))
        test = test.strip()
        m = re.match(r"^([\w.]+)\s*(==|!=)\s*'([^']*)'$", test)
        if m:
            return f"{self.where(m.group(1))[0]} {m.group(2)} '{m.group(3)}'"
        no, test = test.startswith("!"), test.lstrip("!")
        path, kind = self.where(test)
        if kind == "bool":
            return f"{path} == {'false' if no else 'true'}"
        if test.split(".")[-1] == self.list and test.startswith("s."):
            return f"section.blocks.size {'==' if no else '>'} 0"
        if kind.startswith("image"):
            return f"{path} == blank and {path}_bundled == blank" if no else f"{path} != blank or {path}_bundled != blank"
        if kind == "link":
            return f"{path}_label {'==' if no else '!='} blank"
        if kind == "icon":
            return f"{path} {'==' if no else '!='} 'none'"
        return f"{path} {'==' if no else '!='} blank"

    def text(self, value: str) -> str:
        return "".join(safe(b[1].replace("&", "&amp;").replace("<", "&lt;")) if b[0] == "text" else self.out(b[1], b[2]) for b in parts(value))

    def kids(self, node, depth: int) -> list[str]:
        pad, out = "  " * depth, []
        head = self.text(collapse(node.text)).strip()
        if head:
            out.append(pad + head)
        for child in node:
            out += self.node(child, depth)
            tail = self.text(collapse(child.tail)).strip()
            if tail:
                out.append(pad + tail)
        return out

    def node(self, node, depth: int, extra: str = "") -> list[str]:
        pad, tag, get = "  " * depth, node.tag, node.get
        if tag == "If":
            return [f"{pad}{{%- if {self.test(get('test'))} -%}}", *self.kids(node, depth + 1), f"{pad}{{%- endif -%}}"]
        if tag == "For":
            elements = [c for c in node if isinstance(c.tag, str)]
            mark, self.first_loop = " {{ block.shopify_attributes }}" if self.first_loop else "", False
            body = self.node(elements[0], depth + 1, mark)
            return [f"{pad}{{%- for block in section.blocks -%}}", *body, f"{pad}{{%- endfor -%}}"]
        if tag == "Pic":
            path = self.where(get("of"))[0]
            eager = ", eager: true" if get("eager") == "true" else ""
            return [f"{pad}{{%- render 'picture', image: {path}, bundled: {path}_bundled, class: '{get('class', '')}', sizes: '{get('sizes', '100vw')}'{eager}, uid: {'block' if path.startswith('block') else 'section'}.id -%}}"]
        if tag == "Btn":
            path = self.where(get("of"))[0]
            return [f"{pad}{{%- render 'btn', label: {path}_label, link: {path}_link, kind: '{get('kind')}' -%}}"]
        if tag == "Icon":
            name = get("name")
            return [f"{pad}{{%- render 'icon', name: {self.where(name[1:-1])[0] if name.startswith('{') else repr(name)} -%}}"]
        if tag == "Title":
            path = self.where(get("of"))[0]
            attrs = "".join(f' {k}="{self.text(v)}"' for k, v in node.attrib.items() if k not in ("as", "of"))
            return [f"{pad}{{%- if {path} != blank -%}}<{get('as', 'h2')}{attrs}>{{%- render 'title', text: {path} -%}}</{get('as', 'h2')}>{{%- endif -%}}"]
        if tag == "Rich":
            path = self.where(get("of"))[0]
            return [f"{pad}{{%- if {path} != blank -%}}<div class=\"{get('class', 'rich')}\">{{{{ {path} }}}}</div>{{%- endif -%}}"]
        if tag == "Form":
            return [f"{pad}{{%- render 'enquiry', section: section -%}}"]
        if tag == "Art":
            return [f"{pad}{{%- render 'art', name: {self.where(get('of'))[0] if get('of') else repr(get('name'))}, class: '{get('class', '')}' -%}}"]
        if tag == "Text":
            return [pad + self.out(get("of"), "")]
        if tag == "Html":
            return []
        attrs = "".join(f' {k}="{self.text(v)}"' for k, v in node.attrib.items()) + extra
        body = self.kids(node, depth + 1)
        if not body:
            return [f"{pad}<{tag}{attrs}>" if tag in VOID else f"{pad}<{tag}{attrs}></{tag}>"]
        if len(body) == 1 and len(body[0].strip()) < 100:
            return [f"{pad}<{tag}{attrs}>{body[0].strip()}</{tag}>"]
        return [f"{pad}<{tag}{attrs}>", *body, f"{pad}</{tag}>"]


def safe(text: str) -> str:
    """Copy can never be read as code."""
    return text.replace("{", "&#123;").replace("}", "&#125;")


def name_of(section: str) -> str:
    return section.replace("-", " ").capitalize()[:25]


def schema(section: str, icons: list[str]) -> dict:
    spec = library.SECTIONS[section]["fields"]
    found, liquid_fields = the_list(section), flat(spec)
    settings = [s for k, v in flat(spec).items() if not isinstance(v, dict) for s in setting(k, v, icons)]
    settings += [{"type": "select", "id": "tone", "label": "Tone", "options": TONES, "default": "base"}, {"type": "text", "id": "anchor", "label": "Link name", "info": "Lets a link jump to this section"}]
    out = {"name": name_of(section), "settings": settings}
    if found:
        out["blocks"] = [{"type": "item", "name": label(found[0]).rstrip("s") or "Item", "settings": [s for k, v in flat(found[1]["list"]).items() for s in setting(k, v, icons)]}]
        out["max_blocks"] = max(12, found[1]["max"])
    if section == "contact":
        out["blocks"] = [{"type": "field", "name": "Form field", "settings": [
            {"type": "text", "id": "label", "label": "Label", "default": "Your name"},
            {"type": "select", "id": "kind", "label": "Type", "options": [{"value": k, "label": v} for k, v in (("text", "Short text"), ("email", "Email"), ("tel", "Phone"), ("textarea", "Long text"), ("select", "Choice"), ("number", "Number"), ("date", "Date"))], "default": "text"},
            {"type": "checkbox", "id": "required", "label": "Must be filled in", "default": False}, {"type": "checkbox", "id": "wide", "label": "Full width", "default": False},
            {"type": "textarea", "id": "options", "label": "Choices", "info": "One per line"}]}]
        out["settings"].append({"type": "text", "id": "submit", "label": "Button label", "default": "Send enquiry"})
        out["max_blocks"] = 12
    out["presets"] = [{"name": name_of(section), **({"settings": {"title": "Heading"}} if "title" in liquid_fields else {}), **({"blocks": [{"type": out["blocks"][0]["type"]}] * 3} if out.get("blocks") else {})}]
    return out


def section_file(section: str, icons: list[str]) -> str:
    body = "\n".join(Liquid(section).node(load(section), 0))
    return f"{body}\n\n{{% schema %}}\n{json.dumps(schema(section, icons), indent=2, ensure_ascii=False)}\n{{% endschema %}}\n"
