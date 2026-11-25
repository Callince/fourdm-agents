"""Brief-document reading: .docx / .pptx / .pdf / .xlsx / .csv / .txt → text + tables.

The text is extracted in code; a model only ever sees the result. Nothing is guessed: a file
that yields no text (a scanned PDF) is reported as such.
"""
import os
from scm.util import log

MAX_CHARS = 120000


def _docx(path):
    import docx
    d = docx.Document(path)
    parts, tables = [], []
    for p in d.paragraphs:
        t = p.text.strip()
        if t:
            parts.append(("# " + t) if (p.style is not None and p.style.name.lower().startswith("heading")) else t)
    for tb in d.tables:
        rows = [[c.text.strip() for c in r.cells] for r in tb.rows]
        if rows:
            tables.append(rows)
            parts.append("\n".join(" | ".join(r) for r in rows))
    return "\n".join(parts), tables, {"paragraphs": len(d.paragraphs), "tables": len(tables)}


def _pptx(path):
    from pptx import Presentation
    prs = Presentation(path)
    parts, tables = [], []
    for i, slide in enumerate(prs.slides, 1):
        parts.append("# Slide %d" % i)
        for sh in slide.shapes:
            if sh.has_text_frame:
                t = "\n".join(p.text for p in sh.text_frame.paragraphs).strip()
                if t:
                    parts.append(t)
            if getattr(sh, "has_table", False) and sh.has_table:
                rows = [[c.text.strip() for c in r.cells] for r in sh.table.rows]
                tables.append(rows)
                parts.append("\n".join(" | ".join(r) for r in rows))
        if slide.has_notes_slide and slide.notes_slide.notes_text_frame is not None:
            n = slide.notes_slide.notes_text_frame.text.strip()
            if n:
                parts.append("Notes: " + n)
    return "\n".join(parts), tables, {"slides": len(prs.slides), "tables": len(tables)}


def _pdf(path):
    from pypdf import PdfReader
    r = PdfReader(path)
    parts = []
    for i, page in enumerate(r.pages, 1):
        try:
            t = (page.extract_text() or "").strip()
        except Exception:
            t = ""
        if t:
            parts.append("# Page %d\n%s" % (i, t))
        if sum(len(p) for p in parts) > MAX_CHARS * 2:
            break
    return "\n".join(parts), [], {"pages": len(r.pages), "pages_with_text": len(parts)}


def _xlsx(path):
    import openpyxl
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    parts, tables, meta = [], [], {"sheets": []}
    for ws in wb.worksheets:
        rows = []
        for row in ws.iter_rows(values_only=True):
            cells = ["" if v is None else str(v).strip() for v in row]
            if any(cells):
                while cells and not cells[-1]:
                    cells.pop()
                rows.append(cells)
            if len(rows) >= 400:
                break
        meta["sheets"].append({"name": ws.title, "rows_read": len(rows), "max_row": ws.max_row})
        if rows:
            tables.append(rows)
            parts.append("# Sheet: %s\n%s" % (ws.title, "\n".join(" | ".join(r) for r in rows)))
    return "\n".join(parts), tables, meta


def _text(path):
    with open(path, "rb") as f:
        raw = f.read(MAX_CHARS * 4)
    for enc in ("utf-8-sig", "utf-16", "latin-1"):
        try:
            return raw.decode(enc), [], {}
        except Exception:
            continue
    return "", [], {}


def _legacy_word(path):
    """.doc / .rtf: python-docx cannot read these. macOS ships `textutil`, which converts them to
    plain text exactly; elsewhere the user is told to save as .docx."""
    import shutil, subprocess
    tool = shutil.which("textutil") or ("/usr/bin/textutil" if os.path.exists("/usr/bin/textutil") else None)
    if not tool:
        raise ValueError("This is an older Word format (.doc). Open it in Word and save it as .docx, then upload that.")
    r = subprocess.run([tool, "-convert", "txt", "-stdout", path], capture_output=True, timeout=60)
    if r.returncode != 0:
        raise ValueError("This .doc file could not be read (%s). Open it in Word and save it as .docx." % (r.stderr.decode("utf-8", "ignore").strip()[:120] or "conversion failed"))
    return r.stdout.decode("utf-8", "ignore"), [], {"converted_with": "textutil"}


READERS = {".doc": _legacy_word, ".rtf": _legacy_word, ".docx": _docx, ".pptx": _pptx, ".pdf": _pdf, ".xlsx": _xlsx, ".xlsm": _xlsx, ".csv": _text, ".txt": _text, ".md": _text}


def doc_parse(inp):
    path = inp["path"]
    ext = os.path.splitext(inp.get("filename") or path)[1].lower()
    if ext not in READERS:
        raise ValueError("Unsupported file type %s — upload .docx, .pptx, .pdf or .xlsx" % (ext or "(none)"))
    log("Reading %s" % os.path.basename(inp.get("filename") or path))
    try:
        text, tables, meta = READERS[ext](path)
    except ValueError:
        raise
    except Exception as e:
        # A file whose contents do not match its extension (a .doc renamed .docx, a password-protected
        # or damaged file) fails deep inside the reader — say what it means instead.
        kind = {".docx": "Word", ".pptx": "PowerPoint", ".xlsx": "Excel", ".xlsm": "Excel", ".pdf": "PDF"}.get(ext, "this")
        if ext == ".docx":
            try:
                text, tables, meta = _legacy_word(path)
            except Exception:
                raise ValueError("This file is not a readable %s document (%s). If it is password-protected, remove the password; if it is an older .doc, save it as .docx." % (kind, type(e).__name__))
        else:
            raise ValueError("This file is not a readable %s document (%s). If it is password-protected, remove the password and upload it again." % (kind, type(e).__name__))
    text = "\n".join(l.rstrip() for l in text.splitlines() if l.strip())
    note = None
    if not text.strip():
        note = "No text could be extracted. If this is a scanned PDF or an image-only deck, export it with selectable text."
    truncated = len(text) > MAX_CHARS
    return {
        "type": ext[1:], "chars": len(text), "truncated": truncated, "text": text[:MAX_CHARS], "note": note, "meta": meta,
        "tables": [t[:60] for t in tables[:12]],
    }


COMMANDS = {"doc_parse": doc_parse}
