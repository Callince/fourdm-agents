"""Audience flow report — the desired flow and the website audit as a document a client team can act on.

    flow_report  {format: "xlsx"|"pdf", out, campaign, design, audit?, narrative, generated_at}

Two readings of the same facts in each file: a visual one (how each audience enters the site and moves to the
conversion, drawn as an architecture map and a flow per segment) and a line-item one (every step, every finding,
every action). Nothing is computed here that is not already in the stored design and audit.
"""
import os
from urllib.parse import urlparse

STAGE = {"Awareness": "0891B2", "Consideration": "DB2777", "Conversion": "059669", "Retention": "D97706"}
SEV = {"blocker": "E11D48", "high": "EA580C", "medium": "D97706", "low": "64748B"}
SEV_LABEL = {"blocker": "Blocker", "high": "High", "medium": "Medium", "low": "Low"}
ACCENT, INK, MUTED, LINE, PAPER = "0D9488", "0F172A", "64748B", "E2E8F0", "F8FAFC"
ORDER = {"blocker": 0, "high": 1, "medium": 2, "low": 3}


def short(u):
    try:
        p = urlparse(u)
        if not p.netloc:
            return u
        return p.netloc.replace("www.", "") if p.path in ("", "/") else p.path
    except Exception:
        return u


def _ctx(inp):
    d, a, n = inp.get("design") or {}, inp.get("audit") or {}, inp.get("narrative") or {}
    segs = d.get("segments") or []
    findings = sorted(a.get("findings") or [], key=lambda f: ORDER.get(f.get("severity"), 9))
    for i, f in enumerate(findings):
        f["ref"] = "F%d" % (i + 1)
    journeys = a.get("journeys") or []
    by_entry = {j.get("entry"): j for j in journeys}
    fallback = (inp.get("campaign") or {}).get("landing_url") or (inp.get("campaign") or {}).get("brand_url")
    for s in segs:
        s["_entry"] = s.get("entry_url") or fallback
        s["_journey"] = by_entry.get(s["_entry"])
        s["_findings"] = [f for f in findings if s.get("name") in (f.get("segments") or [])]
        s["_summary"] = next((x for x in (n.get("segments") or []) if x.get("id") == s.get("id")), {})
    return d, a, n, segs, findings, journeys


def counts(fs):
    c = {k: 0 for k in SEV}
    for f in fs:
        c[f.get("severity", "low")] = c.get(f.get("severity", "low"), 0) + 1
    return c


def counts_text(fs):
    c = counts(fs)
    return " · ".join("%d %s" % (c[k], SEV_LABEL[k].lower()) for k in ("blocker", "high", "medium", "low") if c[k]) or "no issues found"


# ───────────────────────── xlsx ─────────────────────────

def xlsx(inp):
    import openpyxl
    from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
    from openpyxl.utils import get_column_letter
    d, a, n, segs, findings, journeys = _ctx(inp)
    c = inp.get("campaign") or {}
    wb = openpyxl.Workbook()
    fill = lambda h: PatternFill("solid", fgColor=h)
    white, bold = Font(color="FFFFFF", bold=True), Font(bold=True)
    thin = Side(style="thin", color=LINE)
    box = Border(left=thin, right=thin, top=thin, bottom=thin)
    wrap = Alignment(wrap_text=True, vertical="top")
    mid = Alignment(wrap_text=True, vertical="center", horizontal="center")

    def sheet(title, headers, rows, widths, color=ACCENT):
        ws = wb.create_sheet(title)
        for j, h in enumerate(headers, 1):
            x = ws.cell(row=1, column=j, value=h)
            x.font, x.fill, x.alignment, x.border = white, fill(color), Alignment(wrap_text=True, vertical="center"), box
            ws.column_dimensions[get_column_letter(j)].width = widths[j - 1]
        for i, r in enumerate(rows, 2):
            for j, v in enumerate(r, 1):
                x = ws.cell(row=i, column=j, value=v)
                x.alignment, x.border = wrap, box
        ws.freeze_panes = "A2"
        ws.auto_filter.ref = "A1:%s%d" % (get_column_letter(len(headers)), max(1, len(rows) + 1))
        ws.row_dimensions[1].height = 30
        return ws

    # Summary
    ws = wb.active
    ws.title = "Summary"
    ws.column_dimensions["A"].width, ws.column_dimensions["B"].width = 30, 110
    ws["A1"] = "%s — audience flow and website readiness" % c.get("brand", "")
    ws["A1"].font = Font(size=16, bold=True, color=ACCENT)
    ws["A2"] = c.get("name", "")
    ws["A2"].font = Font(color=MUTED)
    r = a.get("readiness") or {}
    facts = [("Website", c.get("brand_url")), ("Campaign period", "%s to %s" % (c.get("start_date") or "?", c.get("end_date") or "?")), ("Audience segments", len(segs)),
             ("Readiness score", ("%s / 100" % r.get("score")) if a else "Website audit not run yet"), ("Verdict", r.get("verdict") if a else ""),
             ("Findings", counts_text(findings) if a else ""), ("Journeys walked", ("%d on a %s, read %s" % (len(journeys), a.get("device"), a.get("read_at"))) if a else ""),
             ("In one line", n.get("headline")), ("Summary", n.get("executive_summary")),
             ("How this was written", "Segments, checks and scores are computed from the media plan and from what a phone browser measured on the site. %s" % ("Summary and action plan written by %s on those facts." % n.get("model") if n.get("mode") == "llm" else "No model was available: the summary and action plan are assembled from the findings by rule.")),
             ("Generated", inp.get("generated_at"))]
    for i, (k, v) in enumerate(facts, 4):
        ws.cell(row=i, column=1, value=k).font = bold
        x = ws.cell(row=i, column=2, value=v)
        x.alignment = wrap
        ws.cell(row=i, column=1).alignment = wrap
    row = 4 + len(facts) + 1
    if n.get("what_good_looks_like"):
        ws.cell(row=row, column=1, value="What good looks like").font = bold
        for k, t in enumerate(n["what_good_looks_like"]):
            ws.cell(row=row + k, column=2, value="• " + t).alignment = wrap

    # Architecture — the flow drawn in cells: one lane per segment
    ws = wb.create_sheet("Architecture")
    ws.sheet_view.showGridLines = False
    ws["A1"] = "How each audience enters the website and moves to the conversion"
    ws["A1"].font = Font(size=14, bold=True, color=ACCENT)
    ws["A2"] = "One lane per audience segment. Read left to right. The last column is what the audit found on that journey today."
    ws["A2"].font = Font(color=MUTED)
    max_steps = max([len(s.get("steps") or []) for s in segs] or [0])
    cols = ["Audience segment", "Enters on"] + ["Step %d" % (i + 1) for i in range(max_steps)] + ["Conversion", "Website today"]
    col = 1
    widths = [34, 30] + [34] * max_steps + [24, 44]
    positions = []
    for i, h in enumerate(cols):
        positions.append(col)
        ws.column_dimensions[get_column_letter(col)].width = widths[i]
        x = ws.cell(row=4, column=col, value=h)
        x.font, x.fill, x.alignment, x.border = white, fill(INK), mid, box
        if i < len(cols) - 1:
            ws.column_dimensions[get_column_letter(col + 1)].width = 3.5
        col += 2
    for k, s in enumerate(segs):
        rr = 6 + k * 2
        ws.row_dimensions[rr].height = 118
        ws.row_dimensions[rr + 1].height = 8
        colour = STAGE.get(s.get("stage"), ACCENT)
        cells = ["%s\n%s%s\n\n%s" % (s.get("name"), s.get("stage"), " · retargeting" if s.get("retargeting") else "", (s.get("audience") or "")[:170]),
                 ("NEW PAGE NEEDED\n%s" % s.get("entry_page")) if s.get("new_page_needed") else "%s\n\n%s" % (short(s.get("entry_url") or ""), (s.get("mindset") or "")[:120])]
        for st in s.get("steps") or []:
            cells.append("%s\n(%s)\n\nNeeds: %s" % (st.get("action"), st.get("page"), "; ".join(st.get("must_have") or [])[:200]))
        cells += [""] * (max_steps - len(s.get("steps") or []))
        cells.append(s.get("conversion_action") or "")
        fs = s["_findings"]
        j = s["_journey"]
        cells.append(("%s\n%s\n\nTop fix: %s" % (counts_text(fs), ("Lead form reached at step %s" % j.get("steps_to_form")) if j and j.get("reached_form") else ("No lead form reached" if j else "Not walked"), (fs[0].get("fix") if fs else "—"))) if a else "Website audit not run yet")
        for i, v in enumerate(cells):
            x = ws.cell(row=rr, column=positions[i], value=v)
            x.alignment, x.border = Alignment(wrap_text=True, vertical="center"), box
            first, last = i == 0, i == len(cells) - 1
            if first or i == len(cells) - 2:
                x.fill, x.font = fill(colour), Font(color="FFFFFF", bold=True)
            elif last:
                worst = fs[0].get("severity") if fs else None
                x.fill = fill({"blocker": "FFE4E6", "high": "FFEDD5", "medium": "FEF3C7", "low": "F1F5F9"}.get(worst, "DCFCE7") if a else "F1F5F9")
            elif i == 1 and s.get("new_page_needed"):
                x.fill, x.font = fill("FFE4E6"), Font(bold=True, color=SEV["blocker"])
            elif v:
                x.fill = fill(PAPER)
            if i < len(cells) - 1 and v and (cells[i + 1] or i >= len(cells) - 3):
                arrow = ws.cell(row=rr, column=positions[i] + 1, value="→")
                arrow.alignment, arrow.font = mid, Font(bold=True, color=colour, size=14)
    ws.freeze_panes = "C5"

    # Line items
    rows = []
    for s in segs:
        for i, st in enumerate(s.get("steps") or [{}]):
            rows.append([s.get("name"), s.get("stage"), "Yes" if s.get("retargeting") else "No", ", ".join(s.get("mediums") or []), s.get("audience"), s.get("mindset"),
                         "NEW PAGE NEEDED: %s" % s.get("entry_page") if s.get("new_page_needed") else s.get("entry_url"), s.get("entry_reason"), i + 1, st.get("action"), st.get("page"),
                         "\n".join("• " + m for m in st.get("must_have") or []), st.get("success_signal"), s.get("conversion_action"), s.get("fallback"), "\n".join(s.get("friction_to_remove") or []), "\n".join(s.get("measurement") or [])])
    sheet("Desired flow", ["Audience segment", "Funnel stage", "Retargeting", "Mediums", "Who", "Arriving mindset", "Enters on", "Why this page", "Step", "What the visitor does", "On which page", "The page must have", "Sign it happened", "Conversion", "If they do not convert", "Friction to remove", "What must be measured"],
          rows, [30, 14, 11, 26, 40, 36, 34, 36, 6, 34, 20, 44, 28, 24, 34, 34, 34])

    if a:
        ws = sheet("Website audit", ["Ref", "Priority", "Missing / to correct", "Page", "Issue", "Evidence", "Fix", "Segments affected", "How it was found"],
                   [[f["ref"], SEV_LABEL.get(f.get("severity")), "Missing" if f.get("kind") == "missing" else "To correct", f.get("page"), f.get("issue"), f.get("evidence"), f.get("fix"), "\n".join(f.get("segments") or []),
                     "Measured in the browser" if f.get("source") == "code" else "Model's reading of the page"] for f in findings], [7, 11, 14, 34, 44, 50, 60, 34, 22], INK)
        for i, f in enumerate(findings, 2):
            x = ws.cell(row=i, column=2)
            x.fill, x.font = fill(SEV.get(f.get("severity"), MUTED)), white
        ap = n.get("action_plan") or []
        sheet("Action plan", ["#", "When", "What to do", "Why (findings it closes)", "Page", "Owner", "Effort", "Result to expect"],
              [[i + 1, x.get("when"), x.get("action"), "\n".join("%s — %s" % (f["ref"], f.get("issue")) for f in findings if f["ref"] in (x.get("finding_ids") or [])), "\n".join(sorted({short(f.get("page") or "") for f in findings if f["ref"] in (x.get("finding_ids") or [])})),
                x.get("owner"), x.get("effort"), x.get("outcome")] for i, x in enumerate(ap)], [5, 16, 60, 60, 28, 20, 16, 44])
        rows = []
        for j in journeys:
            for s in j.get("steps") or []:
                lf = s.get("lead_form") or {}
                rows.append(["\n".join(j.get("segments") or []), j.get("entry"), s.get("url"), (s.get("h1") or [s.get("title")])[0] if (s.get("h1") or s.get("title")) else "", round((s.get("timing") or {}).get("load_ms", 0) / 1000.0, 1), s.get("screens_long"),
                             ", ".join(s.get("cta_above_fold") or []), (s.get("next_click") or {}).get("text"), len(lf.get("fields") or []) if lf else "", ", ".join(x.get("name") or "" for x in lf.get("fields") or []), lf.get("submit") if lf else "",
                             ", ".join(s.get("tracking_tags") or []), "Yes" if s.get("tel_links") else "No", "Yes" if s.get("whatsapp_links") else "No", "Yes" if s.get("has_proof") else "No", "Yes" if s.get("has_offer") else "No"])
        sheet("Journeys walked", ["Segments", "Entry page", "Page", "Headline", "Load (s)", "Screens long", "Buttons on first screen", "Button followed", "Lead form fields", "Field names", "Submit button", "Tags found", "Call link", "WhatsApp link", "Proof on page", "Offer on page"],
              rows, [30, 32, 32, 34, 9, 9, 34, 22, 9, 40, 20, 26, 8, 10, 9, 9])
        pl = (a.get("site") or {}).get("page_list") or []
        if pl:
            entries = {(s["_entry"] or "").rstrip("/") for s in segs}
            sheet("Site map", ["Page", "Type", "Title", "Forms", "Tags", "Entry page for"], [[p.get("url"), p.get("kind"), p.get("title"), p.get("forms"), ", ".join(p.get("tracking") or []), "\n".join(s.get("name") for s in segs if (s["_entry"] or "").rstrip("/") == (p.get("url") or "").rstrip("/")) if (p.get("url") or "").rstrip("/") in entries else ""] for p in pl], [44, 14, 44, 8, 30, 36])
    sheet("Campaign tagging", ["Audience segment", "Plan line", "utm_source", "utm_medium", "utm_campaign"], [[u.get("segment"), u.get("line"), u.get("utm_source"), u.get("utm_medium"), u.get("utm_campaign")] for u in d.get("utm_plan") or []], [32, 46, 16, 16, 44])
    wb.save(inp["out"])
    return {"out": inp["out"], "sheets": wb.sheetnames}


# ───────────────────────── pdf ─────────────────────────

def pdf(inp):
    from reportlab.lib.colors import HexColor, white
    from reportlab.lib.pagesizes import A4, landscape
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont
    from reportlab.pdfgen import canvas
    d, a, n, segs, findings, journeys = _ctx(inp)
    c = inp.get("campaign") or {}
    R, B = "Helvetica", "Helvetica-Bold"
    for name, path in (("PcmR", "/System/Library/Fonts/Supplemental/Arial.ttf"), ("PcmB", "/System/Library/Fonts/Supplemental/Arial Bold.ttf")):
        try:
            if os.path.exists(path):
                pdfmetrics.registerFont(TTFont(name, path))
        except Exception:
            pass
    uni = "PcmR" in pdfmetrics.getRegisteredFontNames() and "PcmB" in pdfmetrics.getRegisteredFontNames()
    if uni:
        R, B = "PcmR", "PcmB"
    ARROW = "→" if uni else "->"

    def clean(t):
        t = "" if t is None else str(t)
        t = t.replace("₹", "Rs ").replace("‑", "-")
        if not uni:
            for x, y in (("→", "->"), ("“", '"'), ("”", '"'), ("’", "'"), ("–", "-"), ("—", "-"), ("•", "-"), ("·", "|"), ("×", "x")):
                t = t.replace(x, y)
            t = t.encode("latin-1", "replace").decode("latin-1")
        return t

    W, H = landscape(A4)
    M = 28
    cv = canvas.Canvas(inp["out"], pagesize=(W, H))
    cv.setTitle(clean("%s — audience flow and website readiness" % c.get("brand", "")))
    col = lambda h: HexColor("#" + h)
    page_no = [0]

    def lines(text, font, size, width, max_lines=None):
        out = []
        for para in clean(text).split("\n"):
            cur = ""
            for w in para.split(" "):
                t = (cur + " " + w).strip()
                if pdfmetrics.stringWidth(t, font, size) <= width:
                    cur = t
                    continue
                if cur:
                    out.append(cur)
                while pdfmetrics.stringWidth(w, font, size) > width and len(w) > 4:  # a long URL: break it
                    k = len(w)
                    while k > 4 and pdfmetrics.stringWidth(w[:k], font, size) > width:
                        k -= 1
                    out.append(w[:k])
                    w = w[k:]
                cur = w
            out.append(cur)
        if max_lines and len(out) > max_lines:
            out = out[:max_lines]
            out[-1] = (out[-1][: max(0, len(out[-1]) - 2)] + "…") if uni else out[-1][: max(0, len(out[-1]) - 3)] + "..."
        return out

    def text(x, y, t, font=None, size=9, color=INK, width=None, leading=None, max_lines=None):
        """Draw wrapped text with its first baseline at y; return the y below it."""
        font = font or R
        cv.setFont(font, size)
        cv.setFillColor(col(color))
        ld = leading or size * 1.28
        for ln in (lines(t, font, size, width, max_lines) if width else [clean(t)]):
            cv.drawString(x, y, ln)
            y -= ld
        return y

    def box(x, y, w, h, fill_hex=None, stroke=LINE, radius=6, width=0.8):
        cv.setLineWidth(width)
        if stroke:
            cv.setStrokeColor(col(stroke))
        if fill_hex:
            cv.setFillColor(col(fill_hex))
        cv.roundRect(x, y, w, h, radius, stroke=1 if stroke else 0, fill=1 if fill_hex else 0)

    def chip(x, y, label, hex_, size=7):
        w = pdfmetrics.stringWidth(clean(label), B, size) + 10
        cv.setFillColor(col(hex_))
        cv.roundRect(x, y - 2.5, w, size + 5, 4, stroke=0, fill=1)
        cv.setFillColor(white)
        cv.setFont(B, size)
        cv.drawString(x + 5, y + 0.5, clean(label))
        return x + w + 4

    def arrow(x1, y1, x2, y2, hex_=MUTED, width=1.1):
        cv.setStrokeColor(col(hex_))
        cv.setFillColor(col(hex_))
        cv.setLineWidth(width)
        p = cv.beginPath()
        mx = (x1 + x2) / 2.0
        p.moveTo(x1, y1)
        p.curveTo(mx, y1, mx, y2, x2 - 5, y2)
        cv.drawPath(p, stroke=1, fill=0)
        p = cv.beginPath()
        p.moveTo(x2, y2); p.lineTo(x2 - 6, y2 + 3); p.lineTo(x2 - 6, y2 - 3); p.close()
        cv.drawPath(p, stroke=0, fill=1)

    def header(title, sub=None):
        page_no[0] += 1
        cv.setFillColor(col(ACCENT))
        cv.rect(0, H - 8, W, 8, stroke=0, fill=1)
        text(M, H - 34, title, B, 16, INK)
        if sub:
            text(M, H - 50, sub, R, 9, MUTED, width=W - 2 * M, max_lines=2)
        cv.setFont(R, 7.5)
        cv.setFillColor(col(MUTED))
        cv.drawString(M, 14, clean("%s · %s · audience flow and website readiness" % (c.get("brand", ""), c.get("name", ""))))
        cv.drawRightString(W - M, 14, clean("%s · page %d" % (inp.get("generated_at", ""), page_no[0])))
        return H - (70 if sub else 56)

    def table(title, sub, cols, rows, sev_col=None):
        """cols: [(heading, width)] — rows paginate, the heading repeats."""
        y = header(title, sub)
        total = float(sum(w for _, w in cols))
        ws = [w / total * (W - 2 * M) for _, w in cols]

        def head(y):
            cv.setFillColor(col(INK))
            cv.rect(M, y - 16, W - 2 * M, 18, stroke=0, fill=1)
            x = M
            for (h, _), w in zip(cols, ws):
                text(x + 4, y - 10, h, B, 7.5, "FFFFFF")
                x += w
            return y - 20
        y = head(y)
        for k, r in enumerate(rows):
            cells = [lines(v, R, 7.6, w - 8, 14) for v, w in zip(r, ws)]
            h = max(len(x) for x in cells) * 9.6 + 8
            if y - h < 30:
                cv.showPage()
                y = head(header(title + " (continued)", None))
            if k % 2 == 0:
                cv.setFillColor(col(PAPER))
                cv.rect(M, y - h + 4, W - 2 * M, h, stroke=0, fill=1)
            x = M
            for i, (cl, w) in enumerate(zip(cells, ws)):
                if sev_col == i and cl and cl[0].lower() in SEV:
                    chip(x + 4, y - 7, SEV_LABEL[cl[0].lower()], SEV[cl[0].lower()])
                else:
                    yy = y - 6
                    for ln in cl:
                        text(x + 4, yy, ln, B if i == 0 else R, 7.6, INK)
                        yy -= 9.6
                x += w
            y -= h
        cv.showPage()

    # ── 1. Cover ──
    page_no[0] += 1
    cv.setFillColor(col(INK))
    cv.rect(0, 0, W, H, stroke=0, fill=1)
    cv.setFillColor(col(ACCENT))
    cv.rect(0, H - 150, W, 150, stroke=0, fill=1)
    text(M + 10, H - 62, "AUDIENCE FLOW AND WEBSITE READINESS", B, 10, "CCFBF1")
    text(M + 10, H - 96, c.get("brand", ""), B, 30, "FFFFFF")
    text(M + 10, H - 122, "%s  ·  %s to %s" % (c.get("name", ""), c.get("start_date") or "?", c.get("end_date") or "?"), R, 11, "CCFBF1", width=W - 2 * M - 20, max_lines=1)
    r = a.get("readiness") or {}
    y0 = H - 190
    if a:
        worst = "blocker" if r.get("blockers") else "high" if r.get("high") else None
        ring = SEV[worst] if worst else "10B981"
        cv.setStrokeColor(col(ring))
        cv.setLineWidth(9)
        cv.circle(M + 70, y0 - 62, 52, stroke=1, fill=0)
        cv.setFillColor(white)
        cv.setFont(B, 38)
        cv.drawCentredString(M + 70, y0 - 74, str(r.get("score", "")))
        cv.setFont(R, 8)
        cv.setFillColor(col("94A3B8"))
        cv.drawCentredString(M + 70, y0 - 90, "out of 100")
        y = text(M + 150, y0 - 22, "Website readiness", R, 10, "94A3B8")
        y = text(M + 150, y - 8, r.get("verdict", ""), B, 17, "FFFFFF", width=W - M - 190, max_lines=2, leading=21)
        x = M + 150
        for k in ("blocker", "high", "medium", "low"):
            num = r.get("blockers" if k == "blocker" else k, 0)
            x = chip(x, y - 6, "%d %s" % (num, SEV_LABEL[k].lower()), SEV[k], 8.5) + 4
        text(M + 150, y - 30, "%d audience segments · %d journeys walked on a %s · read %s" % (len(segs), len(journeys), a.get("device", "phone"), a.get("read_at", "")), R, 8.5, "94A3B8", width=W - M - 190)
    else:
        text(M + 10, y0 - 30, "%d audience segments designed. The website audit has not been run yet — this report covers the desired flow only." % len(segs), B, 13, "FFFFFF", width=W - 2 * M - 20)
    y = y0 - 150
    if n.get("headline"):
        y = text(M + 10, y, n["headline"], B, 13, "FFFFFF", width=W - 2 * M - 20, max_lines=3, leading=17) - 6
    if n.get("executive_summary"):
        y = text(M + 10, y, n["executive_summary"], R, 10, "E2E8F0", width=W - 2 * M - 20, max_lines=11, leading=14.5)
    text(M + 10, 34, "Segments, checks and scores are computed from the media plan and from what a phone browser measured on the site. %s" % ("Summary and action plan written by %s on those facts." % n.get("model") if n.get("mode") == "llm" else "No model was available: the summary and action plan are assembled from the findings by rule."), R, 7.5, "94A3B8", width=W - 2 * M - 20, max_lines=2)
    cv.showPage()

    # ── 2. Architecture map ──
    y = header("The website, as each audience will use it", "Left: the audience segments in the plan. Middle: the page each lands on. Right: where the main button leads today. Colour shows the funnel stage; the chips show what the audit found on that page.")
    top, bottom = y - 6, 54
    entries = []
    for s in segs:
        key = s["_entry"] if not s.get("new_page_needed") else "NEW:" + (s.get("entry_page") or "")
        if key not in entries:
            entries.append(key)
    ax, aw, bx, bw, cx, cw = M, 232, M + 300, 210, M + 580, W - M - (M + 580)
    n_s, n_e = max(1, len(segs)), max(1, len(entries))
    sh = min(50, (top - bottom) / n_s - 6)
    eh = min(86, (top - bottom) / n_e - 10)
    e_y = {}
    for i, e in enumerate(entries):
        slot = (top - bottom) / n_e
        yy = top - slot * i - (slot - eh) / 2 - eh
        e_y[e] = yy
        new = e.startswith("NEW:")
        same = lambda u: (u or "").split("#")[0].rstrip("/") == (e or "").rstrip("/")
        landing = [q for q in segs if (q["_entry"] if not q.get("new_page_needed") else "NEW:" + (q.get("entry_page") or "")) == e]
        must_convert = any(q.get("stage") == "Conversion" or q.get("retargeting") for q in landing)
        fs = [f for f in findings if same(f.get("page")) or (new and "does not exist" in (f.get("issue") or "") and (f.get("page") or "") in e)]
        j = next((q for q in journeys if q.get("entry") == e), None)
        box(bx, yy, bw, eh, "FFF1F2" if new else "FFFFFF", SEV["blocker"] if new else ACCENT, 7, 1.4)
        t = text(bx + 8, yy + eh - 13, "NEW PAGE NEEDED" if new else "ENTRY PAGE", B, 6.5, SEV["blocker"] if new else ACCENT)
        t = text(bx + 8, t - 1, e[4:] if new else short(e), B, 9.5, INK, width=bw - 16, max_lines=2)
        if j and j.get("steps"):
            s0 = j["steps"][0]
            t = text(bx + 8, t, "%.1f s load · %s screens long · first-screen buttons: %s" % ((s0.get("timing") or {}).get("load_ms", 0) / 1000.0, s0.get("screens_long"), ", ".join(s0.get("cta_above_fold") or []) or "none"), R, 6.8, MUTED, width=bw - 16, max_lines=2)
        if a and eh > 52:
            x = bx + 8
            cc = counts(fs)
            for k in ("blocker", "high", "medium", "low"):
                if cc[k] and x < bx + bw - 50:
                    x = chip(x, yy + 7, "%d %s" % (cc[k], SEV_LABEL[k].lower()), SEV[k], 6.5)
            if not fs and not new:
                chip(bx + 8, yy + 7, "no issues on this page", "10B981", 6.5)
        # right column: where the journey goes
        if j and j.get("steps"):
            last = j["steps"][-1]
            lf = last.get("lead_form")
            bad = SEV["blocker"] if must_convert else MUTED  # a missing form only stops a journey that is meant to convert
            okc = "ECFDF5" if j.get("reached_form") else ("FFF1F2" if must_convert else "F1F5F9")
            box(cx, yy + (eh - min(eh, 62)) / 2, cw, min(eh, 62), okc, "10B981" if j.get("reached_form") else bad, 7, 1.2)
            ty = yy + (eh - min(eh, 62)) / 2 + min(eh, 62) - 13
            path = (" %s " % ARROW).join(short(s.get("url") or "") for s in j["steps"][1:]) if len(j["steps"]) > 1 else "same page"
            ty = text(cx + 8, ty, ("LEAD FORM · %d fields" % len(lf.get("fields") or [])) if lf else "NO LEAD FORM ON THIS JOURNEY", B, 7, "047857" if lf else bad)
            ty = text(cx + 8, ty - 1, ("Reached at step %s (%s)" % (j.get("steps_to_form"), path)) if lf else ("The main button does not lead to a form" if must_convert else "Leads to %s. An awareness journey — a form is not required here" % (path if path != "same page" else "no further page")), R, 7.5, INK, width=cw - 16, max_lines=3)
            if lf:
                text(cx + 8, ty, "Button: %s" % (lf.get("submit") or "—"), R, 7, MUTED, width=cw - 16, max_lines=1)
            arrow(bx + bw, yy + eh / 2, cx, yy + eh / 2, "10B981" if j.get("reached_form") else bad, 1.4)
        elif not new:
            text(cx + 8, yy + eh / 2, "Not walked yet — run the website audit", R, 7.5, MUTED, width=cw - 16)
    for i, s in enumerate(segs):
        slot = (top - bottom) / n_s
        yy = top - slot * i - (slot - sh) / 2 - sh
        hx = STAGE.get(s.get("stage"), ACCENT)
        box(ax, yy, aw, sh, hx, None, 6)
        t = text(ax + 8, yy + sh - 12, s.get("name", ""), B, 8.5, "FFFFFF", width=aw - 16, max_lines=1)
        if sh > 30:
            text(ax + 8, t, (s.get("audience") or "")[:150], R, 6.6, "FFFFFF", width=aw - 16, max_lines=max(1, int((sh - 18) / 8.2)), leading=8.2)
        key = s["_entry"] if not s.get("new_page_needed") else "NEW:" + (s.get("entry_page") or "")
        arrow(ax + aw, yy + sh / 2, bx, e_y[key] + eh / 2, hx, 1.2)
    x = M
    for k, v in STAGE.items():
        if any(s.get("stage") == k for s in segs):
            x = chip(x, 34, k, v, 7) + 2
    cv.showPage()

    # ── 3. Site map ──
    pl = (a.get("site") or {}).get("page_list") or []
    if pl:
        y = header("Site map", "Every page the crawler read, grouped by type. Teal border: a page audiences are sent to. F: the page has a form.")
        kinds = {}
        for p in pl:
            kinds.setdefault(p.get("kind") or "other", []).append(p)
        order = sorted(kinds.items(), key=lambda kv: (0 if kv[0] == "home" else 1, -len(kv[1])))[:8]
        cw_ = (W - 2 * M) / max(1, len(order))
        entry_urls = {(s["_entry"] or "").rstrip("/") for s in segs}
        for i, (kind, pages) in enumerate(order):
            x0 = M + i * cw_
            box(x0 + 3, y - 20, cw_ - 6, 20, INK, None, 5)
            text(x0 + 10, y - 13, "%s (%d)" % (kind.replace("_", " ").title(), len(pages)), B, 8, "FFFFFF")
            yy = y - 28
            for p in pages[: int((y - 70) / 34)]:
                is_e = (p.get("url") or "").rstrip("/") in entry_urls
                box(x0 + 3, yy - 28, cw_ - 6, 28, "F0FDFA" if is_e else "FFFFFF", ACCENT if is_e else LINE, 5, 1.6 if is_e else 0.8)
                t = text(x0 + 9, yy - 10, short(p.get("url") or ""), B, 7, INK, width=cw_ - (30 if p.get("forms") else 18), max_lines=1)
                text(x0 + 9, t, p.get("title") or "", R, 6.2, MUTED, width=cw_ - 18, max_lines=1)
                if p.get("forms"):
                    chip(x0 + cw_ - 22, yy - 11, "F", "6366F1", 6)
                yy -= 34
        cv.showPage()

    # ── 4. One page per segment ──
    for s in segs:
        hx = STAGE.get(s.get("stage"), ACCENT)
        y = header(s.get("name", ""), None)
        cv.setFillColor(col(hx))
        cv.rect(M, y - 4, W - 2 * M, 3, stroke=0, fill=1)
        y -= 18
        half = (W - 2 * M - 20) / 2
        ya = text(M, y, "WHO", B, 7, MUTED)
        ya = text(M, ya - 1, s.get("audience") or "—", R, 8.5, INK, width=half, max_lines=3)
        yb = text(M + half + 20, y, "ARRIVING MINDSET", B, 7, MUTED)
        yb = text(M + half + 20, yb - 1, s.get("mindset") or "—", R, 8.5, INK, width=half, max_lines=3)
        y = min(ya, yb) - 8
        steps = s.get("steps") or []
        k = len(steps) + 2
        gap = 16
        bw_ = (W - 2 * M - gap * (k - 1)) / k
        bh = 150
        for i in range(k):
            x = M + i * (bw_ + gap)
            if i == 0:
                new = s.get("new_page_needed")
                box(x, y - bh, bw_, bh, "FFF1F2" if new else "F0FDFA", SEV["blocker"] if new else ACCENT, 7, 1.3)
                t = text(x + 7, y - 13, "NEW PAGE NEEDED" if new else "ENTERS ON", B, 6.5, SEV["blocker"] if new else ACCENT)
                t = text(x + 7, t - 2, s.get("entry_page") if new else short(s.get("entry_url") or ""), B, 9, INK, width=bw_ - 14, max_lines=3)
                text(x + 7, t - 3, s.get("entry_reason") or "", R, 7, MUTED, width=bw_ - 14, max_lines=int((t - (y - bh) - 8) / 9))
            elif i == k - 1:
                box(x, y - bh, bw_, bh, hx, None, 7)
                t = text(x + 7, y - 13, "CONVERSION", B, 6.5, "FFFFFF")
                t = text(x + 7, t - 2, s.get("conversion_action") or "", B, 9.5, "FFFFFF", width=bw_ - 14, max_lines=4)
                t = text(x + 7, t - 6, "IF THEY DO NOT CONVERT", B, 6, "FFFFFF")
                text(x + 7, t - 1, s.get("fallback") or "", R, 7, "FFFFFF", width=bw_ - 14, max_lines=int((t - (y - bh) - 8) / 9))
            else:
                st = steps[i - 1]
                box(x, y - bh, bw_, bh, "FFFFFF", hx, 7, 1.1)
                t = text(x + 7, y - 13, "STEP %d · %s" % (i, (st.get("page") or "").upper()[:26]), B, 6.5, hx)
                t = text(x + 7, t - 2, st.get("action") or "", B, 8.6, INK, width=bw_ - 14, max_lines=3)
                t = text(x + 7, t - 3, "THE PAGE MUST HAVE", B, 6, MUTED)
                for m in st.get("must_have") or []:
                    if t < y - bh + 28:
                        break
                    t = text(x + 7, t, "• " + m, R, 7, INK, width=bw_ - 14, max_lines=2, leading=8.6)
                text(x + 7, y - bh + 16, "Sign: " + (st.get("success_signal") or ""), R, 6.6, MUTED, width=bw_ - 14, max_lines=2, leading=8)
            if i < k - 1:
                arrow(x + bw_ + 1, y - bh / 2, x + bw_ + gap - 1, y - bh / 2, hx, 1.6)
        y -= bh + 18
        # left: what the audit found for this segment; right: how it reads + friction + measurement
        lw = (W - 2 * M) * 0.6
        fs = s["_findings"]
        yl = text(M, y, "WHAT THE WEBSITE IS MISSING FOR THIS SEGMENT TODAY" if a else "WEBSITE AUDIT NOT RUN YET", B, 7.5, MUTED) - 3
        for f in fs[:6]:
            if yl < 62:
                break
            xx = chip(M, yl - 2, SEV_LABEL[f.get("severity", "low")], SEV[f.get("severity", "low")], 6.5)
            t = text(xx + 2, yl - 1, "%s  %s" % (f["ref"], f.get("issue") or ""), B, 7.8, INK, width=lw - (xx - M) - 6, max_lines=2)
            yl = text(M + 6, t, "Fix: " + (f.get("fix") or ""), R, 7.3, "334155", width=lw - 12, max_lines=2, leading=9) - 4
        if a and not fs:
            yl = text(M, yl - 2, "Nothing was found against this segment's journey.", R, 8.5, "047857")
        elif len(fs) > 6:
            text(M, yl - 2, "+ %d more — see the line-item list." % (len(fs) - 6), R, 7.3, MUTED)
        rx, rw = M + lw + 18, W - M - (M + lw + 18)
        sm = s["_summary"]
        yr = y
        if sm.get("plain"):
            yr = text(rx, yr, "IN PLAIN WORDS", B, 7.5, MUTED) - 2
            yr = text(rx, yr, sm["plain"], R, 8.3, INK, width=rw, max_lines=6) - 6
        j = s["_journey"]
        if j and j.get("steps"):
            yr = text(rx, yr, "AS WALKED ON A PHONE", B, 7.5, MUTED) - 2
            yr = text(rx, yr, (" %s " % ARROW).join(short(q.get("url") or "") for q in j["steps"]) + (" — lead form reached at step %s" % j.get("steps_to_form") if j.get("reached_form") else " — no lead form reached"), R, 7.8, INK, width=rw, max_lines=3) - 6
        for label, items in (("FRICTION TO REMOVE", s.get("friction_to_remove")), ("WHAT MUST BE MEASURED", s.get("measurement"))):
            if items and yr > 70:
                yr = text(rx, yr, label, B, 7.5, MUTED) - 2
                for it in items[:5]:
                    if yr < 50:
                        break
                    yr = text(rx, yr, "• " + it, R, 7.5, INK, width=rw, max_lines=2, leading=9.2)
                yr -= 5
        cv.showPage()

    # ── 5. Action plan, then the line items ──
    ap = n.get("action_plan") or []
    if ap:
        ref = {f["ref"]: f for f in findings}
        table("Action plan", "In the order to do it. Each action names the findings it closes (F numbers refer to the audit list that follows).",
              [("#", 3), ("When", 9), ("What to do", 34), ("Closes", 8), ("Page", 14), ("Owner", 10), ("Effort", 9), ("Result to expect", 22)],
              [[str(i + 1), x.get("when"), x.get("action"), ", ".join(x.get("finding_ids") or []), ", ".join(sorted({short(ref[q].get("page") or "") for q in x.get("finding_ids") or [] if q in ref})), x.get("owner"), x.get("effort"), x.get("outcome")] for i, x in enumerate(ap)])
    if a and findings:
        table("Website audit — every finding", "Most serious first. Measured = recorded by the browser; Reading = a model's judgement of the page content against what the segment needs.",
              [("Ref", 4), ("Priority", 7), ("Type", 7), ("Page", 13), ("Issue", 20), ("Evidence", 20), ("Fix", 25), ("Segments", 13), ("Found", 7)],
              [[f["ref"], f.get("severity"), "Missing" if f.get("kind") == "missing" else "To correct", short(f.get("page") or ""), f.get("issue"), f.get("evidence"), f.get("fix"), "; ".join(f.get("segments") or []), "Measured" if f.get("source") == "code" else "Reading"] for f in findings], sev_col=1)
    table("Desired flow — every step", "One row per step of each audience segment's journey.",
          [("Segment", 14), ("Enters on", 13), ("Step", 4), ("What the visitor does", 18), ("On which page", 10), ("The page must have", 26), ("Sign it happened", 15)],
          [[s.get("name"), "NEW: %s" % s.get("entry_page") if s.get("new_page_needed") else short(s.get("entry_url") or ""), str(i + 1), st.get("action"), st.get("page"), "; ".join(st.get("must_have") or []), st.get("success_signal")] for s in segs for i, st in enumerate(s.get("steps") or [])])
    if d.get("utm_plan"):
        table("Campaign tagging", "Put these on every ad's destination address, so analytics can tell one segment's visitors from another's.",
              [("Audience segment", 22), ("Plan line", 32), ("utm_source", 10), ("utm_medium", 10), ("utm_campaign", 26)],
              [[u.get("segment"), u.get("line"), u.get("utm_source"), u.get("utm_medium"), u.get("utm_campaign")] for u in d["utm_plan"]])
    cv.save()
    return {"out": inp["out"], "pages": page_no[0]}


def report(inp):
    return pdf(inp) if inp.get("format") == "pdf" else xlsx(inp)


COMMANDS = {"flow_report": report}
