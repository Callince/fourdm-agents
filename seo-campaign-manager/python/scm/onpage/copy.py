"""Metadata and alt-text copy: rule-built drafts, and the code checks that every draft (rule- or model-written) must
pass — length, keyword presence, uniqueness. A model writes words; it never gets to decide whether they fit."""
import re

from scm.sitecrawl.firstparty import toks

TITLE_MIN, TITLE_MAX = 30, 60
DESC_MIN, DESC_MAX = 70, 160
ALT_MAX = 125
JUNK = re.compile(r"^(img|image|dsc|photo|pic|picture|banner|final|copy|new|edit|edited|untitled|screenshot|scaled|min|large|small|thumb|thumbnail|v\d+|\d+x\d+|\d+|jpe?g|png|webp|avif|gif|svg)$", re.I)
SMALL = set("a an the and or of in on for to vs with at by from".split())
ACRONYMS = set("ev emi suv usa uk uae ai seo faq gst hd tv pc it hr crm erp api ui ux b2b b2c diy led atm pm".split())


def title_case(s):
    out = []
    for i, w in enumerate((s or "").split()):
        out.append(w if (w.isupper() and len(w) <= 4) or any(c.isdigit() for c in w) else w.upper() if w.lower() in ACRONYMS else w.lower() if (i and w.lower() in SMALL) else w[:1].upper() + w[1:])
    return " ".join(out)


def kw_in(keyword, text):
    """Every significant word of the keyword appears in the text (any order; singular/plural tolerated)."""
    k = toks(keyword)
    if not k:
        return None
    t = toks(text)
    t |= set(x[:-1] for x in t if x.endswith("s")) | set(x + "s" for x in t)
    return all(w in t for w in k)


def clip_words(s, n):
    s = re.sub(r"\s+", " ", s or "").strip()
    if len(s) <= n:
        return s
    cut = s[:n + 1]
    cut = cut[:cut.rfind(" ")] if " " in cut else cut[:n]
    return cut.rstrip(" ,;:–-|")


def draft_title(keyword, h1, brand, page_type="", taken=None):
    """Keyword first, then what distinguishes the page, then the brand — within 60 characters and unique."""
    taken = taken or set()
    kw = title_case(keyword or "")
    h = re.sub(r"\s+", " ", h1 or "").strip()
    core = h if (h and (not kw or kw_in(keyword, h))) else ("%s – %s" % (kw, h) if kw and h and len(kw) + len(h) + 3 <= 48 else kw or h)
    core = clip_words(core, TITLE_MAX)
    cands = []
    if brand and brand.lower() not in core.lower():
        cands.append("%s | %s" % (core, brand))
    cands.append(core)
    if kw and h and h.lower() != kw.lower():
        cands.append(clip_words("%s: %s" % (kw, h), TITLE_MAX))
    for c in cands:
        if len(c) <= TITLE_MAX and c.lower() not in taken:
            return c
    return clip_words(cands[0], TITLE_MAX)


def draft_description(keyword, h1, excerpt):
    """Built only from the page's own opening copy (nothing is promised that the page does not say)."""
    text = re.sub(r"\s+", " ", excerpt or "").strip()
    if h1 and text.lower().startswith(h1.lower()):
        text = text[len(h1):].lstrip(" .:–-")
    sents = re.split(r"(?<=[.!?])\s+", text)
    d = ""
    for s in sents:
        if len(d) + len(s) + 1 > DESC_MAX - 5:
            break
        d = (d + " " + s).strip()
    if len(d) < DESC_MIN:
        d = clip_words(text, DESC_MAX - 5)
    if keyword and d and kw_in(keyword, d) is False:
        lead = (keyword[:1].upper() + keyword[1:]) + ": "
        d = lead + clip_words(d, DESC_MAX - len(lead))
    return clip_words(d, DESC_MAX)


def draft_alt(src, h1, brand=""):
    """Alt text from the file name and the page heading. The crawler cannot see the picture, so every draft is
    marked for a person to confirm against the image."""
    name = re.sub(r"\.[a-z0-9]{2,5}$", "", (src or "").split("?")[0].rstrip("/").split("/")[-1], flags=re.I)
    words = [w for w in re.split(r"[-_\s.%+]+", name) if w and not JUNK.match(w) and not re.match(r"^[0-9a-f]{8,}$", w, re.I)]
    subject = re.sub(r"\s+", " ", h1 or "").strip()
    if len(words) >= 2 or (words and len(words[0]) > 3):
        desc = " ".join(words)
        base = "%s – %s" % (subject, desc) if subject and not (toks(desc) and toks(desc) <= toks(subject)) else (subject or desc)
        conf = "from the file name"
    else:
        base, conf = subject or brand, "file name says nothing about the picture — describe what the image shows"
    return clip_words(base, ALT_MAX), conf


def check(item, taken_titles=None):
    """Length, keyword and uniqueness checks for one rewrite. → {ok, problems[], title_len, desc_len, keyword_in_title, keyword_in_desc}"""
    taken = taken_titles or set()
    t, d, k = (item.get("title") or "").strip(), (item.get("description") or "").strip(), item.get("keyword") or ""
    probs = []
    if t:
        if len(t) > TITLE_MAX:
            probs.append("title is %d characters (max %d)" % (len(t), TITLE_MAX))
        if len(t) < TITLE_MIN - 10:
            probs.append("title is only %d characters" % len(t))
        if k and kw_in(k, t) is False:
            probs.append("title does not contain the target keyword “%s”" % k)
        if t.lower() in taken:
            probs.append("title is already used by another page")
    if d:
        if len(d) > DESC_MAX:
            probs.append("description is %d characters (max %d)" % (len(d), DESC_MAX))
        if len(d) < DESC_MIN:
            probs.append("description is only %d characters (min %d)" % (len(d), DESC_MIN))
    h = (item.get("h1") or "").strip()
    if h and len(h) > 90:
        probs.append("H1 is %d characters" % len(h))
    return {"ok": not probs, "problems": probs, "title_len": len(t) if t else None, "desc_len": len(d) if d else None,
            "keyword_in_title": kw_in(k, t) if (k and t) else None, "keyword_in_desc": kw_in(k, d) if (k and d) else None}


def check_items(inp):
    taken = set(x.lower() for x in inp.get("taken_titles") or [])
    out = []
    for it in inp.get("items") or []:
        r = check(it, taken)
        if it.get("title") and r["ok"]:
            taken.add(it["title"].strip().lower())
        if it.get("alt") is not None:
            a = (it.get("alt") or "").strip()
            r["alt_len"] = len(a)
            if not a or len(a) > ALT_MAX or re.match(r"^(image|picture|photo) of\b", a, re.I):
                r["ok"] = False
                r["problems"].append("alt text is empty, over %d characters, or starts with “image of”" % ALT_MAX)
        out.append(dict(url=it.get("url"), **r))
    return {"results": out}
