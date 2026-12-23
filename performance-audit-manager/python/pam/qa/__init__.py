"""The QA gate before anything is exported (slice E, S10).

    qa_check   {payload_path, tone_path?}                        → the QA result only
    report_run {payload_path, out_dir, kinds[], tone_path?, names{}}   → QA, then the files (only when no number mismatch)

Checks (SPEC "The QA gate before anything is exported"):
  (a) every number in every narrative matches a registered cell — a mismatch BLOCKS the export; the sentences are listed
  (b) every external claim carries a source and the date it was pulled
  (c) modelled figures carry the word "modelled" and their band
  (d) a tone lint against tone.md (banned words, no exclamation marks, short sentences, house spellings)
  (e) charts are rendered to images and checked for empty series and clipped labels
After the files are built their own text is read back and put through check (a) again, so a file cannot disagree with
the register. The number rules mirror src/server/qa/guard.ts — change both together.
"""
import json, os, re

from pam.util import log

MASK = "\x01"
MONTH = r"(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)"
DATE_RES = [
    re.compile(r"\b\d{4}-\d{2}-\d{2}\b"),
    re.compile(r"\b\d{4}-\d{2}\b(?!-)"),
    re.compile(r"\b\d{1,2}/\d{1,2}/\d{2,4}\b"),
    re.compile(r"\b\d{1,2}(?:st|nd|rd|th)?(?:\s*[–-]\s*\d{1,2}(?:st|nd|rd|th)?)?\s+%s\b\.?(?:,?\s+\d{4})?" % MONTH, re.I),
    re.compile(r"\b%s\b\.?\s+\d{1,2}(?:st|nd|rd|th)?(?:,\s*\d{4}|\s+\d{4})?(?![\d,.%%])" % MONTH, re.I),
    re.compile(r"\b%s\b\.?,?\s+\d{4}\b" % MONTH, re.I),
    re.compile(r"\bFY\s?\d{2,4}(?:[-–]\d{2,4})?\b", re.I),
]
CUR = r"(?:₹|\$|€|£|Rs\.?|INR|USD|EUR|GBP|AED)"
UNIT = r"(?:%|x|k|K|L|Cr|M|bn|lakhs?|crores?|pts?|points?|pp|days?)"
FIG = re.compile(r"(?<![\w." + MASK + r"])(" + CUR + r"\s?)?([+\-−])?(\d+(?:,\d+)*(?:\.\d+)?)(\s?" + UNIT + r"(?![A-Za-z]))?")
SIMPLE = re.compile(r"^" + CUR + r"?\s?[+\-−]?\d+(?:,\d+)*(?:\.\d+)?\s?" + UNIT + r"?$")
LIST_NUM = re.compile(r"^(\s*(?:[-*>•]\s+)?)(\(?\d{1,3}[.)])(?=\s)", re.M)
URL = re.compile(r"https?://\S+")


def _norm(s):
    s = re.sub(r"\s+", "", s).replace("−", "-")
    s = re.sub(r"^(Rs\.?|INR)", "₹", s, flags=re.I)
    s = re.sub(r"^USD", "$", s, flags=re.I)
    s = re.sub(r"^EUR", "€", s, flags=re.I)
    s = re.sub(r"^GBP", "£", s, flags=re.I)
    return s.lower()


class Displays(object):
    """The register's display strings, split into simple figures (looked up) and composite ones (masked literally)."""

    def __init__(self, displays, allow=None):
        self.simple, comp = set(), set()
        for d in displays:
            d = (d or "").strip()
            if not d or not re.search(r"\d", d):
                continue
            if SIMPLE.match(d):
                self.simple.add(_norm(d))
            else:
                comp.add(d)
        self.composite = sorted(comp, key=lambda x: -len(x))
        self.allow = sorted([a for a in (allow or []) if a and re.search(r"\d", a)], key=lambda x: -len(x))


def _mask_literal(s, lit):
    if len(lit) < 2:
        return s
    start = 0
    while True:
        i = s.find(lit, start)
        if i < 0:
            return s
        before = s[i - 1] if i > 0 else " "
        j = i + len(lit)
        after = s[j] if j < len(s) else " "
        after2 = s[j + 1] if j + 1 < len(s) else ""
        if not before.isdigit() and not after.isdigit() and not (after in ".," and after2.isdigit()):
            s = s[:i] + MASK * len(lit) + s[j:]
        start = j


def _sentence(text, at):
    a = b = at
    while a > 0 and text[a - 1] != "\n" and not (text[a - 1] in ".!?" and a < len(text) and text[a].isspace()):
        a -= 1
    while b < len(text) and text[b] != "\n" and not (text[b] in ".!?" and (b + 1 >= len(text) or text[b + 1].isspace())):
        b += 1
    return text[a:min(len(text), b + 1)].strip()[:400]


def number_check(text, disp, skip_tables=False):
    """Figures in `text` (tokens already filled) that are not the display string of a registered cell → [{figure, sentence}]."""
    text = text or ""
    s = URL.sub(lambda m: MASK * len(m.group(0)), text)
    for a in disp.allow:
        if a in s:
            s = s.replace(a, MASK * len(a))
    if skip_tables:
        s = re.sub(r"^\s*\|.*$", lambda m: MASK * len(m.group(0)), s, flags=re.M)
    for lit in disp.composite:
        if lit in s:
            s = _mask_literal(s, lit)
    for rx in DATE_RES:
        s = rx.sub(lambda m: MASK * len(m.group(0)), s)
    s = LIST_NUM.sub(lambda m: m.group(1) + MASK * len(m.group(2)), s)
    out = []
    for m in FIG.finditer(s):
        whole, cur, sign, num, unit = m.group(0), m.group(1), m.group(2), m.group(3), m.group(4)
        end = m.end()
        nxt = s[end] if end < len(s) else ""
        nxt2 = s[end + 1] if end + 1 < len(s) else ""
        if not unit and (nxt.isalpha() and nxt.isascii() or nxt == "_"):
            continue
        if not unit and nxt == "-" and nxt2.isalpha() and nxt2.isascii() and not cur and not sign:
            continue
        day_count = bool(unit) and re.match(r"^days?$", unit.strip(), re.I) is not None
        plain = not cur and not sign and (not unit or day_count) and num.isdigit()
        if plain and int(num) <= 12:
            continue
        if plain and not unit and len(num) == 4 and 1990 <= int(num) <= 2099:
            continue
        full = _norm(whole)
        cands = [full, re.sub(r"^\+", "", full)]
        if unit and re.match(r"^(pts?|points?|pp|days?)$", unit.strip(), re.I):
            cands += [_norm("%s%s%s" % (cur or "", sign or "", num)), _norm("%s%s" % (cur or "", num))]
        if any(c in disp.simple for c in cands):
            continue
        out.append({"figure": text[m.start():end].strip(), "sentence": _sentence(text, m.start())})
    return out


# ───────────────────────── tone ─────────────────────────

def load_tone(path):
    rules = {"banned": [], "spell": {}, "names": [], "max_sentence_words": 34, "exclamation_marks": 0}
    if not path or not os.path.exists(path):
        return rules
    section = ""
    with open(path, "r", encoding="utf-8") as fh:
        for line in fh:
            line = line.rstrip("\n")
            if line.startswith("## "):
                section = line[3:].strip().lower()
                continue
            if not line.startswith("- "):
                continue
            item = line[2:].strip()
            if section == "banned words":
                rules["banned"].append(item.lower())
            elif section == "american spellings" and "->" in item:
                a, b = [x.strip().lower() for x in item.split("->", 1)]
                rules["spell"][a] = b
            elif section == "allowed names":
                rules["names"].append(item)
            elif section == "limits" and ":" in item:
                k, v = [x.strip() for x in item.split(":", 1)]
                try:
                    rules[k] = int(v)
                except ValueError:
                    pass
    return rules


def tone_lint(text, rules):
    issues = []
    t = text or ""
    for nm in sorted(rules.get("names") or [], key=lambda x: -len(x)):
        t = re.sub(re.escape(nm), "a proper name", t, flags=re.I)
    low = t.lower()
    if rules.get("exclamation_marks", 0) == 0 and "!" in t:
        issues.append("exclamation mark")
    for w in rules["banned"]:
        if re.search(r"(?<![\w-])" + re.escape(w) + r"(?![\w-])", low):
            issues.append('banned word "%s"' % w)
    for a, b in rules["spell"].items():
        if re.search(r"(?<![\w-])" + re.escape(a) + r"(?![\w-])", low):
            issues.append('spelling "%s" — house style is "%s"' % (a, b))
    mx = int(rules.get("max_sentence_words") or 34)
    for sent in re.split(r"(?<=[.?])\s+|\n+", t):
        n = len(re.findall(r"[A-Za-z₹\d][\w'’%.,₹–-]*", sent))
        if n > mx and not sent.lstrip().startswith("|"):
            issues.append("sentence of %d words (limit %d): “%s…”" % (n, mx, sent.strip()[:70]))
    return issues


# ───────────────────────── the gate ─────────────────────────

RANGE = re.compile(r"(\brange\b|\bbetween\b|\binterval\b|\bband\b|\d\s?%?\s?(?:–|—|-|\bto\b)\s?[₹$€£]?\s?\d)", re.I)


def run_checks(p, tone_path=None, charts=None):
    cells = p.get("cells") or []
    by_id = {c.get("cell_id"): c for c in cells}
    disp = Displays([c.get("display") for c in cells], p.get("allow"))
    rules = load_tone(tone_path)
    narr = p.get("narratives") or []
    mism, tone, unlabelled = [], [], []
    n_checked = 0
    for nv in narr:
        text, where = nv.get("text") or "", nv.get("where") or ""
        n_checked += len(FIG.findall(text))
        for pr in number_check(text, disp):
            mism.append({"where": where, "figure": pr["figure"], "sentence": pr["sentence"]})
        for iss in tone_lint(text, rules):
            tone.append({"where": where, "issue": iss})
        low = text.lower()
        for cid in nv.get("cells_used") or []:
            c = by_id.get(cid)
            if not c or c.get("basis") != "modelled":
                continue
            if "modelled" not in low and "estimate" not in low and "expected" not in low:
                unlabelled.append({"where": where, "cell": cid, "issue": "modelled figure %s is not called modelled" % c.get("display")})
            elif c.get("low") is not None and c.get("high") is not None and not RANGE.search(text) and not nv.get("band_elsewhere"):
                unlabelled.append({"where": where, "cell": cid, "issue": "modelled figure %s is shown without its range" % c.get("display")})
    unsourced = []
    for cl in p.get("external_claims") or []:
        if not (cl.get("url") or cl.get("source")) or not cl.get("pulled"):
            unsourced.append({"where": cl.get("where") or "", "claim": (cl.get("claim") or "")[:200], "missing": "source" if not (cl.get("url") or cl.get("source")) else "date pulled"})
    chart_res = charts if charts is not None else []
    return {"passed": len(mism) == 0, "numbers_checked": n_checked, "narratives_checked": len(narr), "cells": len(cells),
            "mismatches": mism[:200], "unsourced": unsourced[:200], "tone": tone[:200], "charts": chart_res, "modelled_unlabelled": unlabelled[:200],
            "checked": ["Every figure in every narrative against the numbers register", "Every external claim for a source and the date pulled", "Modelled figures for the modelled label and their range",
                        "Tone against tone.md (%d banned words, %d spellings, sentences up to %d words, no exclamation marks)" % (len(rules["banned"]), len(rules["spell"]), rules["max_sentence_words"]),
                        "Charts rendered and checked for empty series and clipped labels"]}


def _load(inp):
    if inp.get("payload") is not None:
        return inp["payload"]
    with open(inp["payload_path"], "r", encoding="utf-8") as fh:
        return json.load(fh)


def docx_text(path):
    from docx import Document
    d = Document(path)
    # Only narrative paragraphs: source lists, captions and the cover block carry their own styles and are not prose.
    return [par.text for par in d.paragraphs if par.text.strip() and not (par.style.name or "").startswith("PAM ")]


def pptx_text(path):
    from pptx import Presentation
    out = []
    for i, sl in enumerate(Presentation(path).slides):
        for sh in sl.shapes:
            if sh.has_text_frame and not getattr(sh, "name", "").startswith(("tbl", "meta")):
                t = "\n".join(par.text for par in sh.text_frame.paragraphs if par.text.strip())
                if t.strip():
                    out.append((i + 1, sh.name, t))
    return out


def cmd_check(inp):
    p = _load(inp)
    charts = None
    if p.get("charts"):
        import tempfile, shutil
        from pam import charts as ch
        d = tempfile.mkdtemp(prefix="pam-charts-")
        try:
            charts = [{"name": r["name"], "ok": r["ok"], "issue": r.get("issue")} for r in ch.render_all(p["charts"], d)]
        finally:
            shutil.rmtree(d, ignore_errors=True)
    return run_checks(p, inp.get("tone_path"), charts)


def cmd_run(inp):
    import tempfile, shutil
    p = _load(inp)
    out_dir = inp["out_dir"]
    kinds = inp.get("kinds") or ["docx", "pptx", "xlsx"]
    names = inp.get("names") or {}
    cdir = tempfile.mkdtemp(prefix="pam-charts-")
    try:
        from pam import charts as ch
        rendered = ch.render_all(p.get("charts") or [], cdir)
        log("charts: %d rendered, %d not drawn" % (sum(1 for r in rendered if r.get("path")), sum(1 for r in rendered if not r.get("path"))))
        qa = run_checks(p, inp.get("tone_path"), [{"name": r["name"], "ok": r["ok"], "issue": r.get("issue")} for r in rendered])
        files = []
        override = bool(inp.get("override"))
        if not qa["passed"] and not override:
            log("QA gate: %d figure(s) in the narrative match no registered cell — export blocked" % len(qa["mismatches"]))
            return {"qa": qa, "files": files, "blocked": True}
        if not qa["passed"]:
            log("QA gate: %d figure(s) match no registered cell — the gate was overridden by a person, so the files are built and say so" % len(qa["mismatches"]))
        os.makedirs(out_dir, exist_ok=True)
        paths = {r["name"]: r["path"] for r in rendered if r.get("path")}
        p["qa"] = qa
        disp = Displays([c.get("display") for c in p.get("cells") or []], p.get("allow"))
        layout = []
        for kind in kinds:
            target = os.path.join(out_dir, names.get(kind) or ("audit.%s" % kind))
            tmp = target + ".part"
            if kind == "docx":
                from pam import reportdocx
                reportdocx.build(p, paths, tmp)
            elif kind == "pptx":
                from pam import reportpptx
                layout = reportpptx.build(p, paths, tmp)
            elif kind == "xlsx":
                from pam import reportxlsx
                reportxlsx.build(p, tmp)
            else:
                continue
            os.replace(tmp, target)
            files.append({"kind": kind, "path": target, "filename": os.path.basename(target), "size": os.path.getsize(target)})
            log("built %s (%d KB)" % (os.path.basename(target), os.path.getsize(target) // 1024))
        # Read the files back: their narrative text goes through the number check again.
        post = []
        for f in files:
            try:
                if f["kind"] == "docx":
                    for t in docx_text(f["path"]):
                        for pr in number_check(t, disp):
                            post.append({"where": "report.docx", "figure": pr["figure"], "sentence": pr["sentence"]})
                elif f["kind"] == "pptx":
                    for (n, name, t) in pptx_text(f["path"]):
                        for pr in number_check(t, disp):
                            post.append({"where": "deck slide %d" % n, "figure": pr["figure"], "sentence": pr["sentence"]})
            except Exception as e:  # a file that cannot be read back is itself a failure
                post.append({"where": f["filename"], "figure": "", "sentence": "could not be read back: %s" % e})
        qa["files_read_back"] = len(files)
        qa["layout"] = layout
        if post and override:
            qa["passed"] = False
            qa["mismatches"] = (qa["mismatches"] + post)[:200]
        elif post:
            qa["passed"] = False
            qa["mismatches"] = (qa["mismatches"] + post)[:200]
            for f in files:
                try:
                    os.remove(f["path"])
                except OSError:
                    pass
            log("QA gate: %d figure(s) in the built files match no registered cell — files removed" % len(post))
            return {"qa": qa, "files": [], "blocked": True}
        return {"qa": qa, "files": files, "blocked": False}
    finally:
        shutil.rmtree(cdir, ignore_errors=True)


def cmd_inspect(inp):
    """Open built files with the libraries a reader's software uses, and say what is in them (for the tests and the page)."""
    out = {}
    f = inp.get("files") or {}
    if f.get("docx"):
        from docx import Document
        d = Document(f["docx"])
        out["docx"] = {"headings": [p.text for p in d.paragraphs if p.style.name == "Heading 1"], "tables": len(d.tables), "images": len(d.inline_shapes), "text": "\n".join(p.text for p in d.paragraphs)[:200000]}
    if f.get("pptx"):
        from pptx import Presentation
        prs = Presentation(f["pptx"])
        titles = []
        for sl in prs.slides:
            t = [sh.text_frame.text for sh in sl.shapes if sh.has_text_frame and sh.name == "title"]
            titles.append(t[0] if t else "")
        out["pptx"] = {"slides": len(prs.slides), "titles": titles}
    if f.get("xlsx"):
        from openpyxl import load_workbook
        wb = load_workbook(f["xlsx"], read_only=True)
        reg = wb["Numbers register"].max_row - 4 if "Numbers register" in wb.sheetnames else 0
        out["xlsx"] = {"sheets": wb.sheetnames, "register_rows": reg}
    return out


COMMANDS = {"qa_check": cmd_check, "report_run": cmd_run, "qa_inspect": cmd_inspect}
