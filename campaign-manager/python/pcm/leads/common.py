"""Shared, label-free helpers: column-name normalisation, type inference, PII masking, value parsing."""
import re

VERSION = "1.0"

NA_STRINGS = {"", "na", "n/a", "nan", "null", "none", "-", "--", "nil", "#n/a", "nat"}

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[A-Za-z]{2,}$")
PHONE_RE = re.compile(r"^\+?\d[\d\s\-().]{6,16}\d$")
FREE_DOMAINS = {
    "gmail.com", "googlemail.com", "yahoo.com", "yahoo.in", "yahoo.co.in", "yahoo.co.uk", "ymail.com", "rocketmail.com",
    "hotmail.com", "hotmail.co.uk", "outlook.com", "outlook.in", "live.com", "live.in", "msn.com", "icloud.com", "me.com",
    "mac.com", "aol.com", "rediffmail.com", "rediff.com", "protonmail.com", "proton.me", "zoho.com", "zohomail.in",
    "mail.com", "gmx.com", "gmx.net", "yandex.com", "yandex.ru", "qq.com", "163.com", "126.com", "naver.com",
}
DISPOSABLE_DOMAINS = {
    "mailinator.com", "guerrillamail.com", "10minutemail.com", "tempmail.com", "temp-mail.org", "yopmail.com",
    "trashmail.com", "sharklasers.com", "getnada.com", "dispostable.com", "maildrop.cc", "fakeinbox.com", "test.com",
    "example.com",
}

ID_NAME_RE = re.compile(r"(^|_)(id|uuid|guid|sr|sno|s_no|sl_no|serial|row|index|lead_no|lead_number|lead_id|ref|ref_no|reference|ticket|enquiry_no|enquiry_id|record)(_|$)")
NAME_COLS = {"name", "full_name", "fullname", "first_name", "last_name", "firstname", "lastname", "customer_name", "lead_name",
             "contact_name", "customer", "contact_person", "fname", "lname", "prospect_name", "client_name"}
EMAIL_NAME_RE = re.compile(r"(^|_)(e_?mail|email_id|mail_id)(_|$)")
PHONE_NAME_RE = re.compile(r"(^|_)(phone|mobile|contact_no|contact_number|whatsapp|tel|telephone|cell|msisdn|phone_no|mobile_no|phone_number|mobile_number)(_|$)")
DATE_NAME_RE = re.compile(r"(date|time|_at$|_on$|created|timestamp|received|enquir|submitted)")
CREATED_NAME_RE = re.compile(r"(creat|enquir|inquir|received|submitted|lead_date|generated|captured|timestamp|^date$|entry|registered|added)")
POSTCODE_RE = re.compile(r"(pin|zip|postal|postcode)")


def norm_col(name, i=0):
    s = "" if name is None else str(name)
    s = s.strip().lower()
    s = re.sub(r"[%]", " pct ", s)
    s = re.sub(r"[#]", " no ", s)
    s = re.sub(r"[^a-z0-9]+", "_", s).strip("_")
    if not s or s in NA_STRINGS or s.startswith("unnamed"):
        s = "col_%d" % (i + 1)
    if s[0].isdigit():
        s = "c_" + s
    return s[:60]


def norm_columns(names):
    out, seen = [], {}
    for i, n in enumerate(names):
        c = norm_col(n, i)
        if c in seen:
            seen[c] += 1
            c = "%s_%d" % (c, seen[c])
        else:
            seen[c] = 1
        out.append(c)
    return out


def is_na(v):
    if v is None:
        return True
    if isinstance(v, float) and v != v:
        return True
    return str(v).strip().lower() in NA_STRINGS


def clean_series(s):
    """Object series → stripped strings with every NA spelling turned into None."""
    import pandas as pd
    s = s.astype(object).where(s.notna(), None)
    s = s.map(lambda v: None if is_na(v) else str(v).strip())
    return pd.Series(s, index=s.index, dtype=object)


def to_number(s):
    """Strings like '₹1,20,000', '45%', ' 12.5 ' → float series (NaN when not a number)."""
    import pandas as pd
    t = s.astype(str).str.replace(r"[₹$€£,%\s]|rs\.?|inr", "", regex=True, case=False)
    t = t.where(s.notna(), None)
    return pd.to_numeric(t, errors="coerce")


def parse_dates(s, dayfirst=None):
    """→ (datetime series, dayfirst used). ISO strings parse unambiguously; otherwise the reading that parses
    more values wins, and a tie goes to day-first (dd/mm/yyyy — the Indian/British convention)."""
    import pandas as pd
    import warnings
    v = s.dropna().astype(str)
    if len(v) == 0:
        return pd.to_datetime(s, errors="coerce"), False
    iso = v.str.match(r"^\d{4}-\d{1,2}-\d{1,2}").mean() >= 0.9
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        if iso:
            return pd.to_datetime(s, errors="coerce", format="mixed"), False
        if dayfirst is not None:
            return pd.to_datetime(s, errors="coerce", format="mixed", dayfirst=dayfirst), dayfirst
        a = pd.to_datetime(s, errors="coerce", format="mixed", dayfirst=True)
        b = pd.to_datetime(s, errors="coerce", format="mixed", dayfirst=False)
    if b.notna().sum() > a.notna().sum():
        return b, False
    return a, True


def phone_digits(v):
    d = re.sub(r"\D", "", str(v))
    if len(d) == 12 and d.startswith("91"):
        d = d[2:]
    elif len(d) == 11 and d.startswith("0"):
        d = d[1:]
    return d


def phone_valid(v):
    if is_na(v):
        return False
    d = phone_digits(v)
    if not (8 <= len(d) <= 15):
        return False
    if len(set(d)) <= 2:            # 9999999999, 1212121212
        return False
    if d in ("1234567890", "9876543210", "0123456789"):
        return False
    if len(d) == 10 and d[0] in "012345" and str(v).strip().startswith(("+91", "91", "0")):
        return False                # Indian mobiles start 6–9
    return True


def email_domain_type(v):
    if is_na(v):
        return "missing"
    s = str(v).strip().lower()
    if not EMAIL_RE.match(s):
        return "invalid"
    dom = s.rsplit("@", 1)[1]
    if dom in DISPOSABLE_DOMAINS:
        return "disposable"
    if dom in FREE_DOMAINS:
        return "free"
    if re.search(r"\.(edu|ac\.[a-z]{2}|gov|gov\.[a-z]{2}|nic\.in)$", dom):
        return "edu_gov"
    return "corporate"


def mask(v, pii):
    """Mask a personal value for display: a***@domain.com, 98******21, R*** S***."""
    if is_na(v):
        return None
    s = str(v).strip()
    if pii == "email":
        if "@" in s:
            a, b = s.split("@", 1)
            return (a[:1] + "***@" + b)[:60]
        return s[:1] + "***"
    if pii == "phone":
        d = re.sub(r"\D", "", s)
        return (d[:2] + "*" * max(2, len(d) - 4) + d[-2:]) if len(d) >= 6 else "*" * len(d)
    if pii == "name":
        return " ".join(p[:1] + "***" for p in s.split()[:3])
    return s[:80]


def infer_kind(s, name):
    """Label-free column typing. s: cleaned object series. → {"type": numeric|categorical|datetime|text|id|pii|empty|constant, "pii": email|phone|name|None}"""
    v = s.dropna()
    n = len(v)
    if n == 0:
        return {"type": "empty", "pii": None}
    vs = v.astype(str)
    nun = vs.nunique()
    uniq = nun / float(n)

    if EMAIL_NAME_RE.search(name) or vs.map(lambda x: bool(EMAIL_RE.match(x))).mean() >= 0.8:
        return {"type": "pii", "pii": "email"}
    if PHONE_NAME_RE.search(name):
        return {"type": "pii", "pii": "phone"}
    if name in NAME_COLS:
        return {"type": "pii", "pii": "name"}
    if nun == 1:
        return {"type": "constant", "pii": None}

    num = to_number(v)
    num_share = num.notna().mean()
    date_hint = bool(DATE_NAME_RE.search(name))
    if num_share >= 0.95:
        looks_phone = vs.map(lambda x: bool(PHONE_RE.match(x)) and len(re.sub(r"\D", "", x)) >= 10).mean() >= 0.9
        if looks_phone and uniq > 0.5:
            return {"type": "pii", "pii": "phone"}
        whole = ((num.dropna() % 1) == 0).all()
        if ID_NAME_RE.search(name) and uniq > 0.9:
            return {"type": "id", "pii": None}
        if whole and uniq >= 0.98 and n >= 30:
            d = num.dropna().diff().dropna()
            if len(d) and (d > 0).mean() > 0.95:      # a running counter
                return {"type": "id", "pii": None}
        if POSTCODE_RE.search(name):
            return {"type": "categorical", "pii": None}
        if not (date_hint and num.dropna().between(19000101, 21001231).mean() > 0.9):
            return {"type": "numeric", "pii": None}

    if date_hint or vs.str.contains(r"\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{2,4}|[A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4}", regex=True).mean() >= 0.8:
        dt, _ = parse_dates(v)
        if dt.notna().mean() >= 0.9:
            return {"type": "datetime", "pii": None}

    avg_len = vs.str.len().mean()
    avg_words = vs.str.split().map(len).mean()
    if (ID_NAME_RE.search(name) and uniq > 0.5) or (uniq >= 0.95 and n >= 30 and avg_words < 2.5 and avg_len <= 40):
        return {"type": "id", "pii": None}
    if avg_len > 40 or (uniq > 0.5 and avg_words >= 3):
        return {"type": "text", "pii": None}
    return {"type": "categorical", "pii": None}


def infer_kinds(df):
    return {c: infer_kind(df[c], c) for c in df.columns}


def best_created_col(df, kinds):
    """The lead-creation date column, if there is one: datetime type, mostly filled, name preferred."""
    best, best_score = None, 0.0
    for c, k in kinds.items():
        if k["type"] != "datetime":
            continue
        fill = df[c].notna().mean()
        if fill < 0.9:
            continue
        score = fill + (2.0 if CREATED_NAME_RE.search(c) else 0.0)
        if score > best_score:
            best, best_score = c, score
    return best
