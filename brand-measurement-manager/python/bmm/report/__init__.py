"""The brand measurement report: one JSON document in, a document (.docx), a deck (.pptx) and a workbook (.xlsx) out.

Commands
  report_build   {out_dir, basename, formats?: ["docx","pptx","xlsx"], brand, brief_name?, currency?, is_demo?, generated, period{from,to}, compare{from,to}|null,
                  period_label?, compare_label?, generated_label?,
                  overview{source: "council"|"rules", headline, summary_md?, decisions?, watchouts?, read_at?, analysts?, analysts_of?, verification?{checked, rejected}},
                  scorecard[{key, part, title, tiles[{label, now, before, change, basis?, tone?, note?, now_value?, before_value?, change_value?}], note?, band?{label, read}, error?}],
                  sections[{key, group?, part, title, source, read_at?, analysts?, analysts_of?, headline, findings[], facts[Fact], gaps[], error?}],
                  gaps[], score_bands?[{min, label, read}], method?[]}
                 → {files: [{format, path, size}], charts, slides, sheets}

No figure is invented or recomputed: every printed number is a `display` string from the input; a fact's `value` only sizes
and orders the bars of a chart. The same input gives the same files, byte for byte. No network.
"""
import os
import shutil
import tempfile

from bmm.util import log

FORMATS = ("docx", "pptx", "xlsx")


def _fix_zip(path, stamp):
    """Office files are zip archives stamped with the time of writing; restamp them so the same input gives the same bytes."""
    import zipfile
    tmp = path + ".tmp"
    with zipfile.ZipFile(path) as src, zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as dst:
        for info in src.infolist():
            zi = zipfile.ZipInfo(info.filename, date_time=stamp)
            zi.compress_type = zipfile.ZIP_DEFLATED
            zi.external_attr = 0o600 << 16
            dst.writestr(zi, src.read(info.filename))
    os.replace(tmp, path)


def build(inp):
    from bmm.report import charts as charts_mod
    out_dir = inp.get("out_dir")
    if not out_dir:
        raise ValueError("report_build needs out_dir")
    os.makedirs(out_dir, exist_ok=True)
    formats = [f for f in (inp.get("formats") or FORMATS) if f in FORMATS]
    if not formats:
        raise ValueError("report_build needs at least one of docx, pptx, xlsx")
    if not inp.get("generated"):
        import datetime
        inp = dict(inp, generated=datetime.date.today().isoformat())
    base = "".join(ch if ch.isalnum() or ch in "._-" else "-" for ch in str(inp.get("basename") or "brand-measurement-report")).strip("-") or "brand-measurement-report"
    try:
        y, m, d = [int(x) for x in str(inp["generated"])[:10].split("-")]
        stamp = (max(1980, y), m, d, 0, 0, 0)
    except Exception:
        stamp = (2000, 1, 1, 0, 0, 0)
    work = tempfile.mkdtemp(prefix="bmm-report-charts-")
    files, res, n_charts = [], {}, 0
    try:
        charts = {}
        if "docx" in formats or "pptx" in formats:
            for s in inp.get("sections") or []:
                cs = charts_mod.section_charts(s, work, str(inp.get("currency") or "INR").upper(), log)
                charts[s.get("key")] = cs
                n_charts += len(cs)
            log("%d charts drawn from the measured figures" % n_charts)
        for fmt in formats:
            path = os.path.join(out_dir, "%s.%s" % (base, fmt))
            if fmt == "docx":
                from bmm.report import docx_out
                r = docx_out.build(inp, path, charts)
                log("document written: %d charts embedded" % r["pictures"])
            elif fmt == "pptx":
                from bmm.report import pptx_out
                r = pptx_out.build(inp, path, charts)
                res["slides"] = r["slides"]
                res["slide_titles"] = r["titles"]
                log("deck written: %d slides" % r["slides"])
            else:
                from bmm.report import xlsx_out
                r = xlsx_out.build(inp, path)
                res["sheets"] = r["sheets"]
                log("workbook written: %d sheets" % len(r["sheets"]))
            _fix_zip(path, stamp)
            files.append({"format": fmt, "path": path, "size": os.path.getsize(path)})
    finally:
        shutil.rmtree(work, ignore_errors=True)
    res.update({"files": files, "charts": n_charts})
    return res


COMMANDS = {"report_build": build}
