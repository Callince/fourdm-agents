"""Stage S2 helpers that need pandas: reading the uploaded lead sheet / CRM export.

    ingest_leads {path, out}  →  {rows, out, columns_mapped{field: header}, unmapped[headers], dropped_personal[headers],
                                  qualified_from, won_from, dated, from, to, sheet, notes[]}

The sheet is whatever the client's CRM exports, so columns are matched by NAME (not position) against the synonyms
below; what could not be matched is returned so the page can say so. Personal identifiers (name, phone, e-mail,
address) are never copied into the database — the audit needs the campaign, the stage and the outcome, not the person.
A flag that the sheet does not carry stays unknown (empty), never "no".
"""
import json, os, re

from pam.util import log

FIELDS = {
    "lead_date": ["leaddate", "date", "createdat", "created", "createddate", "createdon", "createdtime", "enquirydate", "inquirydate", "submittedat", "submitted", "timestamp", "leadcreated", "leadcreateddate", "dateadded"],
    "utm_campaign": ["utmcampaign", "campaign", "campaignname", "adcampaign", "campaignutm", "sourcecampaign", "lastcampaign"],
    "utm_source": ["utmsource", "source", "leadsource", "trafficsource", "originalsource"],
    "utm_medium": ["utmmedium", "medium", "leadmedium"],
    "platform": ["platform", "channel", "adplatform", "network"],
    "city": ["city", "location", "town", "branch", "dealercity", "region"],
    "stage": ["stage", "status", "leadstatus", "leadstage", "disposition", "dealstage", "pipelinestage", "outcome", "substatus"],
    "qualified": ["qualified", "isqualified", "qualifiedlead", "sql", "mql", "quality", "leadquality", "valid", "isvalid"],
    "won": ["won", "iswon", "converted", "isconverted", "sale", "sold", "purchased", "booked", "closedwon", "customer"],
    "value": ["value", "amount", "revenue", "dealvalue", "dealamount", "ordervalue", "salevalue", "bookingamount"],
}
PERSONAL = re.compile(r"name|phone|mobile|contact|email|e-mail|mail|address|pincode|pin code|zip|whatsapp|dob|birth|aadhaar|pan\b|gst", re.I)
NOT_A_PERSON = re.compile(r"(campaign|ad ?set|ad ?group|\bad|form|source|utm|product|model|page|dealer|branch|city|stage|status|channel|platform|medium)[ _-]*name", re.I)


def _personal(header):
    """Is this column about a person (name, phone, e-mail, address)? "Campaign Name" and the like are not."""
    return bool(PERSONAL.search(header)) and not NOT_A_PERSON.search(header)


YES = {"yes", "y", "true", "t", "1", "1.0", "qualified", "valid", "won", "converted", "hot", "sql", "sale", "sold", "booked", "purchased", "closed won", "customer"}
NO = {"no", "n", "false", "f", "0", "0.0", "unqualified", "not qualified", "invalid", "junk", "spam", "lost", "cold", "closed lost", "duplicate", "disqualified"}
WON_RE = re.compile(r"\bwon\b|sale|sold|purchas|booked|booking done|deliver|convert|customer|closed.?won|paid", re.I)
BAD_RE = re.compile(r"junk|invalid|spam|duplicate|not.?interested|wrong|fake|\bcold\b|\blost\b|unreachable|not.?contact|no.?response|disqualif|unqualif|dnd|ringing|switched.?off|test lead", re.I)
GOOD_RE = re.compile(r"qualif|\bhot\b|\bwarm\b|interested|test.?ride|site.?visit|visit|demo|follow.?up|negotiat|opportunit|\bsql\b|quotation|quote|proposal|callback|appointment|prospect", re.I)


def _norm(h):
    return re.sub(r"[^a-z0-9]", "", str(h).lower())


def _read(path):
    import pandas as pd
    ext = os.path.splitext(path)[1].lower()
    if ext in (".xlsx", ".xlsm", ".xls"):
        sheets = pd.read_excel(path, sheet_name=None, dtype=str)
        # the sheet with the most rows that has at least two columns
        name, df = max(((n, d) for n, d in sheets.items() if d.shape[1] >= 2), key=lambda x: len(x[1]), default=(None, None))
        if df is None:
            raise ValueError("the workbook has no sheet with at least two columns")
        return df, name
    last = None
    for enc in ("utf-8-sig", "utf-16", "latin-1"):
        try:
            return pd.read_csv(path, dtype=str, sep=None, engine="python", encoding=enc, on_bad_lines="skip"), None
        except Exception as e:  # try the next encoding
            last = e
    raise ValueError("the file could not be read as CSV (%s)" % last)


def _flag(series):
    """Text → True / False / None, element-wise."""
    def one(v):
        if v is None:
            return None
        t = str(v).strip().lower()
        if t in YES:
            return True
        if t in NO:
            return False
        return None
    return series.map(one)


def _dates(series):
    import pandas as pd
    s = series.astype(str).str.strip()
    iso = s.str.match(r"^\d{4}-\d{2}-\d{2}")
    out = pd.to_datetime(s.where(iso), errors="coerce", format="mixed")
    rest = pd.to_datetime(s.where(~iso), errors="coerce", dayfirst=True, format="mixed")     # 31/10/2026 — the usual export in India
    out = out.fillna(rest)
    # Excel serial numbers (a date column exported as a number)
    serial = pd.to_numeric(s, errors="coerce")
    ok = serial.between(20000, 80000) & out.isna()
    if ok.any():
        out = out.where(~ok, pd.to_datetime("1899-12-30") + pd.to_timedelta(serial.where(ok), unit="D"))
    return out


def _platform(src, explicit):
    def one(a, b):
        t = ("%s %s" % (b or "", a or "")).lower()
        if re.search(r"facebook|instagram|\bmeta\b|\bfb\b|\big\b", t):
            return "meta"
        if re.search(r"google|adwords|youtube|gads|pmax|\bcpc\b", t) and "organic" not in t:
            return "google_ads"
        if "linkedin" in t:
            return "linkedin"
        return ""
    return [one(a, b) for a, b in zip(src, explicit)]


def leads(inp):
    import pandas as pd
    path, out = inp.get("path"), inp.get("out")
    if not path or not os.path.exists(path):
        raise ValueError("the lead sheet file is missing from storage")
    df, sheet = _read(path)
    df = df.dropna(how="all")
    df.columns = [str(c).strip() for c in df.columns]
    notes = []
    mapped, used = {}, set()
    norm = {c: _norm(c) for c in df.columns}
    for field, names in FIELDS.items():                      # exact names first, in the order listed
        for want in names:
            hit = next((c for c in df.columns if c not in used and norm[c] == want and not (field in ("qualified", "won") and _personal(c))), None)
            if hit:
                mapped[field] = hit
                used.add(hit)
                break
    for field, names in FIELDS.items():                      # then a header that contains the name ("Lead Created Date (IST)")
        # never for the two outcome flags (a "Customer Name" is not a "customer" flag), and never a personal column
        if field in mapped or field in ("qualified", "won"):
            continue
        hit = next((c for c in df.columns if c not in used and not _personal(c) and any(len(w) >= 5 and w in norm[c] for w in names)), None)
        if hit:
            mapped[field] = hit
            used.add(hit)
    n = len(df)
    col = lambda f: df[mapped[f]] if f in mapped else pd.Series([None] * n, index=df.index)
    text = lambda f: col(f).fillna("").astype(str).str.replace(r"[\r\n\t]+", " ", regex=True).str.strip().str.slice(0, 300)
    res = pd.DataFrame(index=df.index)
    d = _dates(col("lead_date")) if "lead_date" in mapped else pd.Series([pd.NaT] * n, index=df.index)
    res["lead_date"] = d.dt.strftime("%Y-%m-%d")
    res["utm_source"], res["utm_medium"], res["utm_campaign"], res["city"], res["stage"] = text("utm_source"), text("utm_medium"), text("utm_campaign"), text("city"), text("stage")
    res["platform"] = _platform(res["utm_source"], text("platform"))
    stage = res["stage"]
    won = _flag(col("won")) if "won" in mapped else pd.Series([None] * n, index=df.index, dtype=object)
    won_from = "the '%s' column" % mapped["won"] if "won" in mapped else None
    if "stage" in mapped:
        by_stage = stage.map(lambda t: True if WON_RE.search(t) and not BAD_RE.search(t) else (False if t else None))
        won = won.where(won.notna(), by_stage)
        won_from = won_from or "the '%s' column (a stage that reads as a sale)" % mapped["stage"]
    qual = _flag(col("qualified")) if "qualified" in mapped else pd.Series([None] * n, index=df.index, dtype=object)
    qual_from = "the '%s' column" % mapped["qualified"] if "qualified" in mapped else None
    if "stage" in mapped:
        by_stage = stage.map(lambda t: False if BAD_RE.search(t) else (True if (GOOD_RE.search(t) or WON_RE.search(t)) else None))
        qual = qual.where(qual.notna(), by_stage)
        qual_from = qual_from or "the '%s' column (stages that read as qualified or as junk; anything else is left unknown)" % mapped["stage"]
    qual = qual.where(~(won == True), True)                   # a won lead was a qualified one  # noqa: E712
    res["qualified"], res["won"] = qual, won
    res["value"] = pd.to_numeric(col("value").astype(str).str.replace(r"[^0-9.\-]", "", regex=True), errors="coerce") if "value" in mapped else None
    unmapped = [c for c in df.columns if c not in used]
    personal = [c for c in unmapped if _personal(c)]
    keep = [c for c in unmapped if c not in personal][:10]
    res["raw"] = [json.dumps({k: (None if v is None or (isinstance(v, float) and v != v) else str(v)[:120]) for k, v in row.items()}, ensure_ascii=False) for row in df[keep].to_dict(orient="records")] if keep else "{}"
    if "lead_date" not in mapped:
        notes.append("No date column was recognised, so leads cannot be placed inside or outside the audit window.")
    elif res["lead_date"].isna().any():
        notes.append("%d row(s) have a date that could not be read; they are kept without a date." % int(res["lead_date"].isna().sum()))
    if "utm_campaign" not in mapped:
        notes.append("No campaign column was recognised, so leads cannot be tied to an ad campaign — lead quality is then reported for the account as a whole.")
    if not qual_from:
        notes.append("Neither a qualified flag nor a stage column was recognised, so lead quality cannot be computed from this sheet.")
    if personal:
        notes.append("Personal columns were not stored: %s." % ", ".join(personal[:8]))
    cols = ["lead_date", "platform", "utm_source", "utm_medium", "utm_campaign", "city", "stage", "qualified", "won", "value", "raw"]
    if out:
        res[cols].to_csv(out, index=False)
    dated = res["lead_date"].dropna()
    log("lead sheet: %d rows, %d of 10 fields matched" % (n, len(mapped)))
    return {"rows": int(n), "out": out, "columns_mapped": mapped, "unmapped": [c for c in unmapped if c not in personal], "dropped_personal": personal, "qualified_from": qual_from, "won_from": won_from,
            "dated": int(len(dated)), "from": dated.min() if len(dated) else None, "to": dated.max() if len(dated) else None, "sheet": sheet, "notes": notes,
            "qualified_known": int(res["qualified"].notna().sum()), "qualified_yes": int((res["qualified"] == True).sum()), "won_yes": int((res["won"] == True).sum())}  # noqa: E712


COMMANDS = {"ingest_leads": leads}
