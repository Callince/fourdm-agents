"""A small GitHub-flavoured-markdown reader (shared by the report writers) for the agents' documents → blocks the .docx / .pdf / .pptx writers lay out.
Blocks: ("h", level, text) · ("p", text) · ("ul", [text]) · ("ol", [text]) · ("table", headers, rows) · ("quote", text) · ("code", text)."""
import re


def blocks(md):
    out, lines, i = [], (md or "").replace("\r", "").split("\n"), 0
    while i < len(lines):
        s = lines[i].rstrip()
        t = s.strip()
        if not t:
            i += 1
            continue
        if t.startswith("```"):
            buf = []
            i += 1
            while i < len(lines) and not lines[i].strip().startswith("```"):
                buf.append(lines[i])
                i += 1
            i += 1
            out.append(("code", "\n".join(buf)))
            continue
        m = re.match(r"^(#{1,6})\s+(.*)$", t)
        if m:
            out.append(("h", len(m.group(1)), m.group(2).strip()))
            i += 1
            continue
        if t.startswith("|") and i + 1 < len(lines) and re.match(r"^\s*\|?\s*:?-{2,}", lines[i + 1]):
            cells = lambda row: [c.strip() for c in row.strip().strip("|").split("|")]
            headers = cells(t)
            i += 2
            rows = []
            while i < len(lines) and lines[i].strip().startswith("|"):
                r = cells(lines[i])
                rows.append((r + [""] * len(headers))[:len(headers)])
                i += 1
            out.append(("table", headers, rows))
            continue
        if re.match(r"^[-*•]\s+", t):
            items = []
            while i < len(lines) and re.match(r"^\s*[-*•]\s+", lines[i]):
                items.append(re.sub(r"^\s*[-*•]\s+", "", lines[i]).strip())
                i += 1
            out.append(("ul", items))
            continue
        if re.match(r"^\d+[.)]\s+", t):
            items = []
            while i < len(lines) and re.match(r"^\s*\d+[.)]\s+", lines[i]):
                items.append(re.sub(r"^\s*\d+[.)]\s+", "", lines[i]).strip())
                i += 1
            out.append(("ol", items))
            continue
        if t.startswith(">"):
            buf = []
            while i < len(lines) and lines[i].strip().startswith(">"):
                buf.append(lines[i].strip().lstrip(">").strip())
                i += 1
            out.append(("quote", " ".join(buf)))
            continue
        buf = [t]
        i += 1
        while i < len(lines) and lines[i].strip() and not re.match(r"^(#{1,6}\s|[-*•]\s|\d+[.)]\s|>|\||```)", lines[i].strip()):
            buf.append(lines[i].strip())
            i += 1
        out.append(("p", " ".join(buf)))
    return out


def runs(text):
    """Inline markdown → [(text, bold, italic, code)]. Links keep their label."""
    text = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", text or "")
    out, pos = [], 0
    for m in re.finditer(r"\*\*(.+?)\*\*|(?<![\w*])\*(?!\s)(.+?)(?<!\s)\*(?![\w*])|(?<!\w)_(?!\s)(.+?)(?<!\s)_(?!\w)|`([^`]+)`", text):
        if m.start() > pos:
            out.append((text[pos:m.start()], False, False, False))
        if m.group(1) is not None:
            out.append((m.group(1), True, False, False))
        elif m.group(2) is not None:
            out.append((m.group(2), False, True, False))
        elif m.group(3) is not None:
            out.append((m.group(3), False, True, False))
        else:
            out.append((m.group(4), False, False, True))
        pos = m.end()
    if pos < len(text):
        out.append((text[pos:], False, False, False))
    return out or [("", False, False, False)]


def plain(text):
    return "".join(r[0] for r in runs(text))
