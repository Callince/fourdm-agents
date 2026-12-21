"""Read an uploaded .xlsx / .csv of keywords or of shipped work.

seowins_parse_import {path, filename?} → {kind: keywords | work | mixed | unknown, keywords[], ranks[], work[], sheets[], notes[]}

Tolerated shapes (header names are matched loosely, case and punctuation ignored):
  - a plain list: Keyword [, Cluster, Type, URL, Volume, CPC, Difficulty, Target position, Position, Date]
  - the SEO Campaign Manager's keyword board export (Keyword, Status, AI citation, AI source, Cluster, Type, Sub-tags,
    Position before, Position now, Places gained, Ranking URL, Clicks before, Clicks now, …): the board's date is in the
    file name (…-keyword-board-30-days-YYYY-MM-DD.xlsx), so "Position now" becomes a reading on that date and
    "Position before" one on that date minus the window. Without a date in the name only the keywords are taken.
  - its keyword portfolio (Keyword, Cluster, Type, Intent, Volume (est.), Difficulty (est.), Position now, Target position, Target page …)
  - its work plan (#, Workstream, Task, Page / template, Cluster, Keywords, …, End month, …, Status, Why (finding), How to do it …):
    only rows whose Status is done are shipped work. The plan carries no completion date, so the last day of the item's
    End month is used and said so in the item's detail.
  - a plain work list: Title / Task, Workstream, Page, Keywords, Date / Done on, Status, Detail
"""
import calendar, csv, datetime, io, os, re

KW = {"keyword": ["keyword", "query", "search term", "term"], "cluster": ["cluster", "group", "topic"], "kw_type": ["type", "keyword type", "kw type"],
      "target_url": ["ranking url", "target page", "target url", "url", "page", "landing page"], "volume": ["volume est", "volume", "search volume", "monthly searches"],
      "cpc": ["cpc", "cpc est", "cost per click"], "difficulty": ["difficulty est", "difficulty", "kd"], "target_position": ["target position", "target"],
      "position": ["position now", "position", "rank", "current position"], "position_before": ["position before", "previous position"], "date": ["date", "as of", "checked on"]}
WORK = {"title": ["task", "title", "item", "what"], "workstream": ["workstream", "stream", "area"], "page": ["page template", "page", "url"], "keywords": ["keywords", "keyword"],
        "status": ["status"], "done_on": ["done on", "done at", "completed", "completed on", "date", "shipped on", "shipped"], "end_month": ["end month"], "detail": ["why finding", "detail", "notes", "description"]}


def _norm(h):
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9]+", " ", str(h or "").lower())).strip()


def _map(header, spec):
    idx = {}
    names = [_norm(h) for h in header]
    for field, alts in spec.items():
        for a in alts:
            if a in names:
                idx[field] = names.index(a)
                break
    return idx


def _num(v):
    if v is None or v == "":
        return None
    try:
        f = float(str(v).replace(",", "").strip())
    except ValueError:
        return None
    return f if f == f and abs(f) != float("inf") else None


def _date(v):
    if v is None or v == "":
        return None
    if isinstance(v, datetime.datetime):
        return v.date()
    if isinstance(v, datetime.date):
        return v
    s = str(v).strip()
    m = re.match(r"(\d{4})-(\d{2})-(\d{2})", s)
    if m:
        try:
            return datetime.date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
        except ValueError:
            return None
    m = re.match(r"(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$", s)       # day first, as written in India and the UK
    if m:
        try:
            return datetime.date(int(m.group(3)), int(m.group(2)), int(m.group(1)))
        except ValueError:
            return None
    return None


def _month_end(v):
    m = re.match(r"(\d{4})-(\d{2})", str(v or "").strip())
    if not m:
        return None
    y, mo = int(m.group(1)), int(m.group(2))
    if not 1 <= mo <= 12:
        return None
    return datetime.date(y, mo, calendar.monthrange(y, mo)[1])


def _sheets(path):
    ext = os.path.splitext(path)[1].lower()
    if ext in (".xlsx", ".xlsm"):
        import openpyxl
        wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
        out = []
        for ws in wb.worksheets:
            rows = []
            for i, r in enumerate(ws.iter_rows(values_only=True)):
                if i > 20000:
                    break
                rows.append(list(r))
            out.append((ws.title, rows))
        return out
    with open(path, "rb") as f:
        raw = f.read()
    text = raw.decode("utf-8-sig", errors="replace")
    try:
        dialect = csv.Sniffer().sniff(text[:4000], delimiters=",;\t")
    except csv.Error:
        dialect = csv.excel
    return [("csv", [row for row in csv.reader(io.StringIO(text), dialect)])]


def _clean(v):
    s = "" if v is None else str(v).strip()
    return s[1:] if s[:1] == "'" and s[1:2] in "=+-@" else s       # the board's CSV guards formula-like text with a quote


def parse(inp):
    path = inp.get("path")
    name = inp.get("filename") or os.path.basename(path or "")
    if not path or not os.path.exists(path):
        raise ValueError("the uploaded file could not be read")
    m = re.search(r"(\d+)-days-(\d{4}-\d{2}-\d{2})", name)
    board_day = _date(m.group(2)) if m else (_date(re.search(r"\d{4}-\d{2}-\d{2}", name).group(0)) if re.search(r"\d{4}-\d{2}-\d{2}", name) else None)
    board_win = int(m.group(1)) if m else 30
    kws, ranks, work, notes, sheets = {}, {}, [], [], []
    skipped_work = 0
    for title, rows in _sheets(path):
        head_i, kmap, wmap = None, {}, {}
        for i, r in enumerate(rows[:8]):
            k, w = _map(r, KW), _map(r, WORK)
            if "keyword" in k and not ("title" in w and "workstream" in w):
                head_i, kmap = i, k
                break
            if "title" in w and ("workstream" in w or "done_on" in w or "status" in w):
                head_i, wmap = i, w
                break
        if head_i is None:
            sheets.append({"sheet": title, "kind": "skipped", "rows": 0})
            continue
        body = [r for r in rows[head_i + 1:] if r and any(c not in (None, "") for c in r)]
        get = lambda r, mp, f: r[mp[f]] if f in mp and mp[f] < len(r) else None
        n = 0
        if kmap:
            for r in body:
                kw = re.sub(r"\s+", " ", _clean(get(r, kmap, "keyword"))).lower()
                if not kw or len(kw) > 200 or kw.startswith("no keyword"):
                    continue
                n += 1
                typ = _norm(_clean(get(r, kmap, "kw_type"))).replace(" ", "_")
                row = kws.setdefault(kw, {"keyword": kw, "cluster": "", "kw_type": "", "target_url": "", "volume": None, "cpc": None, "difficulty": None, "target_position": None})
                row["cluster"] = row["cluster"] or _clean(get(r, kmap, "cluster"))[:120]
                row["kw_type"] = row["kw_type"] or typ[:40]
                url = _clean(get(r, kmap, "target_url"))
                row["target_url"] = row["target_url"] or (url if re.match(r"(https?://|/)", url) else "")
                for f in ("volume", "cpc", "difficulty"):
                    row[f] = row[f] if row[f] is not None else _num(get(r, kmap, f))
                tp = _num(get(r, kmap, "target_position"))
                row["target_position"] = row["target_position"] if row["target_position"] is not None else (int(tp) if tp and 1 <= tp <= 100 else None)
                day = _date(get(r, kmap, "date")) or board_day
                if day:
                    for field, when in (("position", day), ("position_before", day - datetime.timedelta(days=board_win))):
                        p = _num(get(r, kmap, field))
                        if field in kmap and p is not None and 1 <= p <= 100:
                            ranks[(kw, when.isoformat())] = {"keyword": kw, "date": when.isoformat(), "position": p, "url": row["target_url"], "source": "import"}
            sheets.append({"sheet": title, "kind": "keywords", "rows": n})
        else:
            for r in body:
                t = _clean(get(r, wmap, "title"))
                if not t:
                    continue
                status = _norm(_clean(get(r, wmap, "status"))) or "done"
                if status not in ("done", "shipped", "complete", "completed", "live"):
                    skipped_work += 1
                    continue
                day = _date(get(r, wmap, "done_on"))
                detail = _clean(get(r, wmap, "detail"))[:1000]
                if day is None and "end_month" in wmap:
                    day = _month_end(get(r, wmap, "end_month"))
                    if day:
                        detail = ("Date taken from the plan's end month; the plan holds no completion date. " + detail).strip()
                page = _clean(get(r, wmap, "page"))
                page = page if re.match(r"(https?://|/)", page) else ""
                kl = [x.strip().lower() for x in re.split(r"[,;|]", _clean(get(r, wmap, "keywords"))) if x.strip()][:30]
                n += 1
                work.append({"done_on": day.isoformat() if day else None, "workstream": _clean(get(r, wmap, "workstream"))[:80].lower(), "title": t[:300], "detail": detail, "page": page[:600], "keywords": kl, "status": "done"})
            sheets.append({"sheet": title, "kind": "work", "rows": n})
    if skipped_work:
        notes.append("%d plan item(s) are not marked done and were left out — the work log holds shipped work only." % skipped_work)
    if kws and not ranks and any("position" in _norm(str(h)) for _t, rs in _sheets(path) for h in (rs[0] if rs else [])):
        notes.append("Positions in the file were not stored as readings: the file carries no date for them (a board export has it in its file name).")
    if ranks:
        notes.append("%d position readings were taken from the file%s." % (len(ranks), " (board dated %s, %d-day window)" % (board_day.isoformat(), board_win) if board_day else ""))
    if not kws and not work:
        notes.append("No sheet has a Keyword column or a Task / Title column, so nothing was imported.")
    kind = "mixed" if kws and work else "keywords" if kws else "work" if work else "unknown"
    return {"kind": kind, "keywords": list(kws.values())[:5000], "ranks": list(ranks.values())[:10000], "work": work[:2000], "sheets": sheets, "notes": notes}
