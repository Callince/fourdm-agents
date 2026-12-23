"""The SEO plan and the SEO check.

    seo_plan    what each output must carry (title/description lengths, headings, FAQ, links, schema …), internal links picked from the
                brand's own cached pages, FAQ candidates, E-E-A-T signals checked against the cached site, score targets
    seo_check   a finished text measured against those requirements, check by check

Reads the site cache (written by package `site`); never the network. Exported for other packages: plan(inp), check(inp), requirements_for(kind, word_count).
"""
import json
import os
import re

from cgm.kw import QUESTION_WORDS, STOP, find_keyword, kind_family, md_blocks, natural_forms, stem, tokens
from cgm.textstats import flesch, md_parts, words
from cgm.util import log

_SCHEMA = {"blog": ["Article", "BreadcrumbList"], "cluster": ["Article", "BreadcrumbList"], "authority": ["Article", "Person", "BreadcrumbList"],
           "website": ["WebPage", "Organization", "BreadcrumbList"], "landing": ["WebPage", "Organization", "Product"], "meta": ["WebPage"]}
_BAD_ANCHOR = re.compile(r"^(?:click here|here|read more|learn more|more|this page|link|home|homepage|view more|see more|know more)$", re.I)


def load_cache(cache_dir, key):
    """→ (site dict|None, gap|None). A missing or unreadable file is a gap, never an error."""
    if not cache_dir or not key:
        return None, "No cache directory or key was given for '%s'." % key
    path = os.path.join(str(cache_dir), "%s.json" % key)
    if not os.path.isfile(path):
        return None, "The site cache '%s' has not been read yet (no file %s.json)." % (key, key)
    try:
        with open(path, "r", encoding="utf-8") as f:
            d = json.load(f)
    except Exception as e:
        return None, "The site cache '%s' could not be read (%s)." % (key, type(e).__name__)
    if not isinstance(d, dict):
        return None, "The site cache '%s' is not in the expected format." % key
    d["pages"] = [p for p in (d.get("pages") or []) if isinstance(p, dict) and p.get("url")]
    return d, None


def requirements_for(kind, word_count):
    """The on-page requirements for one output. Keys are absent for elements the kind does not have; {} for kinds with no SEO elements."""
    fam = kind_family(kind)
    wc = int(word_count or 0)
    k = str(kind or "").lower()
    if fam == "meta":
        return {"meta_title": {"min": 45, "max": 60}, "meta_description": {"min": 130, "max": 158}, "slug": {"max_words": 6},
                "h1": {"count": 1, "has_primary": True}, "alt_texts": {"min": 1}, "schema": list(_SCHEMA["meta"])}
    if fam not in ("article", "page"):
        return {}
    h2_min = max(2, wc // 400) if wc else 2
    h2_max = max(h2_min + 2, wc // 180) if wc else 8
    long_enough = wc >= 600 or not wc
    req = {
        "meta_title": {"min": 45, "max": 60}, "meta_description": {"min": 130, "max": 158}, "slug": {"max_words": 6},
        "h1": {"count": 1, "has_primary": True}, "h2": {"min": h2_min, "max": h2_max}, "opening": {"primary_within_words": 100},
        "faq": {"min": 3 if long_enough else 0, "max": 6 if long_enough else 3},
        "internal_links": {"min": (max(1, min(3, wc // 500)) if wc else 1), "max": 5},
        "external_references": {"min": (1 if fam == "article" and long_enough else 0)},
        "alt_texts": {"min": 1}, "readability": {"flesch_min": 50}, "paragraphs": {"max_words": 120},
        "schema": list(_SCHEMA.get(k, _SCHEMA["blog"] if fam == "article" else _SCHEMA["website"])),
    }
    if req["faq"]["max"] > 0:
        req["schema"].append("FAQPage")
    return req


def _norm_url(u):
    u = re.sub(r"[#?].*$", "", str(u or "").strip().lower())
    u = re.sub(r"^https?://(?:www\.)?", "", u)
    u = re.sub(r"/(?:index\.(?:html?|php))?$", "", u)
    return u


def _is_home(page):
    if str(page.get("kind") or "").lower() == "home":
        return True
    return "/" not in _norm_url(page.get("url"))


def _item_query(it):
    parts = [str(it.get("topic") or ""), str(it.get("primary") or "")] + [str(x) for x in (it.get("secondary") or [])] + [str(x) for x in (it.get("long_tail") or [])]
    return " ".join(p for p in parts if p.strip())


def _content_stems(text):
    return set(stem(t) for t in tokens(text) if t not in STOP and len(t) > 2)


def _anchor(page, item_stems, inbound):
    """A natural 2–6 word phrase from the page's own h1/title (or the text other pages link to it with). → str|None"""
    cands = []
    for h in page.get("h1") or []:
        cands.append(str(h))
    title = str(page.get("title") or "")
    if title:
        cands.append(re.split(r"\s+[|–—·:]\s+|\s+-\s+", title)[0])
        cands.append(title)
    cands.extend(inbound)
    best = None
    for c in cands:
        c = re.sub(r"\s+", " ", re.sub(r"[\"“”]", "", c)).strip(" .:|-–—!?")
        ws = c.split()
        if not ws or _BAD_ANCHOR.match(c):
            continue
        if 2 <= len(ws) <= 6:
            return c
        if len(ws) > 6 and best is None:
            # the 2–6 word window that shares most with the item and neither starts nor ends on a small word
            top = (-1, None)
            for size in (6, 5, 4, 3):
                for i in range(len(ws) - size + 1):
                    win = ws[i:i + size]
                    if win[0].lower().strip(",:") in STOP or win[-1].lower().strip(",:") in STOP or re.search(r"[,:;?!]$", " ".join(win[:-1])):
                        continue
                    score = len(_content_stems(" ".join(win)) & item_stems) * 10 + size - i * 0.1
                    if score > top[0]:
                        top = (score, " ".join(win).strip(",:;"))
            best = top[1]
    return best


def _interlinks(items, brand, max_links, gaps):
    pages = [p for p in (brand or {}).get("pages") or [] if (p.get("title") or p.get("h1") or p.get("text"))]
    if not pages:
        if brand is not None:
            gaps.append("The brand's cached site has no readable pages, so no internal links could be suggested.")
        return [{"idx": it.get("idx"), "links": []} for it in items]
    if not items:
        return []
    from sklearn.feature_extraction.text import TfidfVectorizer
    from sklearn.metrics.pairwise import linear_kernel
    inbound = {}
    for p in pages:
        for l in p.get("internal_links") or []:
            if isinstance(l, dict) and l.get("url") and l.get("text"):
                t = re.sub(r"\s+", " ", str(l["text"])).strip()
                if 2 <= len(t.split()) <= 6 and not _BAD_ANCHOR.match(t):
                    inbound.setdefault(_norm_url(l["url"]), [])
                    if t not in inbound[_norm_url(l["url"])]:
                        inbound[_norm_url(l["url"])].append(t)
    docs = [" ".join([str(p.get("title") or "")] + [str(h) for h in (p.get("h1") or [])] + [str(h) for h in (p.get("h2") or [])] + [str(p.get("text") or "")[:1500]]) for p in pages]
    queries = [_item_query(it) for it in items]
    try:
        vec = TfidfVectorizer(ngram_range=(1, 2), sublinear_tf=True, stop_words="english")
        m = vec.fit_transform(docs + [q or "_" for q in queries])
        sims = linear_kernel(m[len(docs):], m[:len(docs)])
    except ValueError:
        gaps.append("The brand's pages have too little text to match internal links.")
        return [{"idx": it.get("idx"), "links": []} for it in items]
    out, home_used, no_anchor = [], False, 0
    skip_kinds = ("contact", "login", "cart", "checkout", "legal", "privacy", "terms", "search", "account")
    for n, it in enumerate(items):
        links, seen = [], set()
        item_stems = _content_stems(queries[n])
        for j in sorted(range(len(pages)), key=lambda j: -sims[n][j]):
            if len(links) >= max_links or sims[n][j] < 0.05:
                break
            p = pages[j]
            nu = _norm_url(p["url"])
            if nu in seen or str(p.get("kind") or "").lower() in skip_kinds or re.search(r"/(?:cart|checkout|login|account|privacy|terms|search)\b", nu):
                continue
            home = _is_home(p)
            if home and home_used:
                continue
            a = _anchor(p, item_stems, inbound.get(nu, []))
            if not a:
                no_anchor += 1
                continue
            seen.add(nu)
            home_used = home_used or home
            links.append({"url": p["url"], "title": (p.get("title") or (p.get("h1") or [""])[0] or ""), "anchor": a, "relevance": round(float(sims[n][j]), 3)})
        if not links and queries[n].strip():
            gaps.append("Output %s: no page on the brand's site is close enough to link to (best match under 0.05)." % it.get("idx"))
        out.append({"idx": it.get("idx"), "links": links})
    if no_anchor:
        gaps.append("%d matching page%s left out: no 2–6 word phrase in the title or H1 to use as an anchor." % (no_anchor, " was" if no_anchor == 1 else "s were"))
    return out


def _is_question(text):
    t = str(text or "").strip()
    first = (tokens(t) or [""])[0]
    return bool(t) and len(t.split()) >= 3 and (t.endswith("?") or first in QUESTION_WORDS)


def _as_question(text):
    t = re.sub(r"\s+", " ", str(text or "")).strip().rstrip("?.! ")
    t = re.sub(r"^\d+[.)]\s*", "", t)
    for p in sorted(natural_place_names(t), key=len, reverse=True):
        t = re.sub(r"\b%s\b" % re.escape(p), _cap_place(p), t)
    return (t[:1].upper() + t[1:] + "?") if t else ""


def natural_place_names(text):
    from cgm.kw import PLACES, PLACES_2
    low = text.lower()
    return [p for p in list(PLACES_2) + list(PLACES) if p != "us" and re.search(r"\b%s\b" % re.escape(p), low) and re.search(r"\b%s\b" % re.escape(p), text)]


def _cap_place(p):
    return p.upper() if p in ("usa", "uk", "uae") else " ".join(w.capitalize() for w in p.split())


def _pattern_questions(primary):
    """who/what/how/why/which questions built from the primary keyword — only forms that are grammatical for its shape."""
    forms, _r = natural_forms(primary)
    p = (forms[0] if forms else str(primary or "")).strip()
    for name in natural_place_names(p):
        p = re.sub(r"\b%s\b" % re.escape(name), _cap_place(name), p)
    # a short all-consonant word in a lower-cased keyword is an abbreviation ("ctc", "dslr"): give it its capitals back
    p = " ".join(w.upper() if re.match(r"^[b-df-hj-np-tv-xz]{2,4}$", w) else w for w in p.split())
    toks = p.lower().split()
    if not toks:
        return []
    if toks[0] in QUESTION_WORDS:
        if toks[:2] == ["how", "to"] and len(toks) > 2:
            return ["How do you %s?" % " ".join(p.split()[2:])]
        return [_as_question(p)]
    if toks[0] in ("buy", "order", "hire", "book", "rent", "download", "compare", "get", "find", "choose", "make", "learn"):
        return ["Where can you %s?" % p, "How do you %s?" % p, "What should you check before you %s?" % p]
    if toks[0] == "the" and len(toks) > 1 and toks[1] in ("best", "cheapest", "latest"):
        return ["Which is %s?" % p, "How do you choose %s?" % p, "Who is %s for?" % p]
    if toks[0] in ("best", "top", "cheapest", "latest"):
        return ["Which is the %s?" % p, "How do you choose the %s?" % p]
    # a noun phrase: agree with its head noun (the word before a trailing "in/for/near …" part)
    head_part = re.split(r"\s+(?:in|for|near|with|of|at|from|under|vs)\s+", p.lower())[0].split()
    head = head_part[-1] if head_part else toks[-1]
    plural = len(head) > 3 and head.endswith("s") and not head.endswith(("ss", "us", "is"))
    if plural:
        return ["What are %s?" % p, "How do you choose %s?" % p, "Why do %s matter?" % p, "Which %s are right for you?" % p, "Who are %s for?" % p]
    return ["What is %s?" % p, "How do you choose %s?" % p, "Why does %s matter?" % p, "Which %s is right for you?" % p, "Who is %s for?" % p]


def _faq_candidates(items, competitor_sites, limit=8):
    heads = []
    for site in competitor_sites:
        for pg in site.get("pages") or []:
            for h in (pg.get("h2") or []) + (pg.get("h3") or []):
                h = re.sub(r"\s+", " ", str(h)).strip()
                if _is_question(h) and 3 <= len(h.split()) <= 16:
                    heads.append(h)
    out = []
    for it in items:
        qs, seen = [], set()

        def add(q):
            q = re.sub(r"\s+", " ", q).strip()
            key = " ".join(sorted(_content_stems(q)))
            if q and key not in seen and len(qs) < limit:
                seen.add(key)
                qs.append(q)
        for k in list(it.get("long_tail") or []) + list(it.get("secondary") or []):
            if _is_question(k) and (tokens(k) or [""])[0] in QUESTION_WORDS:
                add(_as_question(k))
        # a competitor's question belongs here only when it is about this output's subject: it shares the primary keyword's words
        # (both of them when the keyword has two or more), or two words of the topic when no primary was planned
        want = _content_stems(str(it.get("primary") or "")) or _content_stems(str(it.get("topic") or ""))
        need = min(2, len(want))
        scored = sorted(((len(_content_stems(h) & want), h) for h in heads), key=lambda t: -t[0])
        for s, h in scored[:40]:
            if need and s >= need and len(qs) < limit - 2:
                add(_as_question(h))
        if it.get("primary"):
            for q in _pattern_questions(it["primary"]):
                add(q)
        out.append({"idx": it.get("idx"), "questions": qs})
    return out


def _eeat(kind, brand):
    fam = kind_family(kind)
    pages = (brand or {}).get("pages") or []
    known = brand is not None and bool(pages)

    def site_has(rx, kinds=(), schema=()):
        if not known:
            return None, None
        for p in pages:
            if re.search(rx, _norm_url(p.get("url"))) or str(p.get("kind") or "").lower() in kinds or any(s in (p.get("schema_types") or []) for s in schema):
                return True, p.get("url")
        return False, None
    longform = fam in ("article", "page")
    article = fam == "article"
    rows = [
        ("First-hand experience", "Say what was actually done, seen, measured or sold — a date, a place, a number from the brand's own work — in the first person where the brand voice allows.", fam in ("article", "page", "social"), (None, None)),
        ("Named author with credentials", "Give the piece a named author and one line on why they know the subject; link to an author page.", article, site_has(r"/(?:author|authors|team|our-team|people)(?:/|$)", (), ("Person",))),
        ("Cited sources and dates", "Every statistic or claim from outside the brand carries its source by name and its year; link to the original, not to a round-up.", longform, (None, None)),
        ("Original data or photos", "Use the brand's own numbers, photos, tests or customer examples instead of stock facts every competitor repeats.", fam in ("article", "page", "social"), (None, None)),
        ("About page", "The site explains who is behind it; the article can link to it for trust.", longform, site_has(r"/(?:about|about-us|our-story|who-we-are|company)(?:/|$)", ("about",))),
        ("Contact page", "A reachable business: address, phone or email on a contact page.", longform, site_has(r"/(?:contact|contact-us|support|store-locator|dealers)(?:/|$)", ("contact",))),
        ("Policy pages", "Privacy, terms, returns or shipping pages exist and are linked in the footer.", longform, site_has(r"/(?:privacy|terms|refund|returns|shipping|policy|policies|disclaimer)", ("legal", "policy"))),
        ("Published and updated dates", "Show the date written and the date last checked; update the piece when its facts move.", article, (None, None)),
        ("Article and author schema", "Mark the page up as Article with author and datePublished so the signals above are machine-readable.", article, site_has(r"^$", (), ("Article", "BlogPosting", "NewsArticle"))),
    ]
    out = []
    for signal, how, applies, (found, url) in rows:
        row = {"signal": signal, "how": how, "applies": bool(applies), "found_on_site": found, "evidence": url}
        if found is False and applies:
            row["how"] += " Not found among the %d cached pages of the site." % len(pages)
        out.append(row)
    return out


def seo_plan(inp):
    inp = inp or {}
    kind = inp.get("kind")
    items = [it for it in (inp.get("items") or []) if isinstance(it, dict)]
    try:
        wc = int(inp.get("word_count") or 0)
        max_links = max(0, int(inp.get("max_links") if inp.get("max_links") is not None else 5))
    except (TypeError, ValueError):
        raise ValueError("seo_plan: word_count and max_links must be numbers")
    gaps = []
    req = requirements_for(kind, wc)
    if "internal_links" in req:
        req["internal_links"]["max"] = max_links
        req["internal_links"]["min"] = min(req["internal_links"]["min"], max_links)
    if not req:
        gaps.append("Content of kind '%s' has no on-page SEO elements (no title tag, headings or links to plan)." % kind)
    if not wc and req:
        gaps.append("No word count was given; heading and FAQ ranges are general defaults.")
    brand, gap = load_cache(inp.get("cache_dir"), inp.get("brand_key") or "brand")
    if gap:
        gaps.append(gap + " Internal links and site trust signals could not be checked.")
    comps = []
    for key in list(inp.get("competitor_keys") or []) + ["serp"]:
        site, g = load_cache(inp.get("cache_dir"), key)
        if site:
            comps.append(site)
        elif key != "serp":
            gaps.append(g)
    interlinks = _interlinks(items, brand, max_links, gaps) if ("internal_links" in req and brand is not None) else [{"idx": it.get("idx"), "links": []} for it in items]
    if "internal_links" in req and brand is not None:
        fewest = min([len(x["links"]) for x in interlinks] or [0])
        if items and fewest < req["internal_links"]["min"]:
            gaps.append("Some outputs have fewer matching internal pages (%d) than the minimum of %d links." % (fewest, req["internal_links"]["min"]))
    faqs = _faq_candidates(items, comps) if (req.get("faq", {}).get("max") or kind_family(kind) == "utility") else [{"idx": it.get("idx"), "questions": []} for it in items]
    has_kw = any(it.get("primary") or it.get("secondary") or it.get("long_tail") for it in items)
    targets = {"overall": 80, "human": 95, "seo": (85 if req else None), "keywords": (85 if has_kw else None)}
    log("seo_plan: %s, %d outputs, %d interlinks, %d FAQ candidates" % (kind, len(items), sum(len(x["links"]) for x in interlinks), sum(len(x["questions"]) for x in faqs)))
    return {"requirements": req, "interlinks": interlinks, "faq_candidates": faqs, "eeat": _eeat(kind, brand), "score_targets": targets, "gaps": gaps}


# ----------------------------------------------------------------------------------------------------------------------
# seo_check
# ----------------------------------------------------------------------------------------------------------------------
def _host(url):
    m = re.match(r"^(?:https?:)?//([^/?#:]+)", str(url or "").strip().lower())
    return re.sub(r"^www\.", "", m.group(1)) if m else None


def _len_check(name, value, lo, hi, what):
    if not value:
        return {"check": name, "status": "fail", "value": None, "target": "%d–%d characters" % (lo, hi), "note": "No %s was written." % what}
    n = len(value)
    if lo <= n <= hi:
        st, note = "pass", "%d characters." % n
    elif lo - 10 <= n <= hi + 5:
        st, note = "warn", "%d characters: %s." % (n, "a little short" if n < lo else "may be cut off in results")
    else:
        st, note = "fail", "%d characters: %s." % (n, "too short to use the space" if n < lo else "will be cut off in results")
    return {"check": name, "status": st, "value": n, "target": "%d–%d characters" % (lo, hi), "note": note}


def seo_check(inp):
    inp = inp or {}
    text = inp.get("text") or ""
    if not isinstance(text, str):
        raise ValueError("seo_check: text must be a string")
    kind = inp.get("kind")
    meta = inp.get("meta") or {}
    item = inp.get("item") or {}
    title = str(inp.get("title") or "").strip()
    req = inp.get("requirements")
    parts = md_parts(text)
    blocks = md_blocks(text)
    body = "\n\n".join(b["text"] for b in blocks if b["type"] in ("paragraph", "list"))
    n_words = len(words(body))
    if req is None:
        req = requirements_for(kind, n_words)
    if not req:
        return {"score": None, "checks": [], "note": "Content of kind '%s' has no on-page SEO elements to check." % kind}
    primary = str(item.get("primary") or "").strip().lower() or None
    checks = []

    def add(check, status, value, target, note):
        checks.append({"check": check, "status": status, "value": value, "target": target, "note": note})
    na = lambda name, why: add(name, "n/a", None, None, why)
    has_kw = lambda t: bool(primary) and bool(find_keyword(t or "", primary))

    if "meta_title" in req:
        r = req["meta_title"]
        mt = str(meta.get("meta_title") or "").strip()
        c = _len_check("meta_title_length", mt, int(r.get("min", 45)), int(r.get("max", 60)), "meta title")
        if mt and primary and not has_kw(mt) and c["status"] == "pass":
            c["status"], c["note"] = "warn", c["note"] + " The primary keyword is not in it."
        checks.append(c)
    if "meta_description" in req:
        r = req["meta_description"]
        checks.append(_len_check("meta_description_length", str(meta.get("meta_description") or "").strip(), int(r.get("min", 130)), int(r.get("max", 158)), "meta description"))
    if "slug" in req:
        mx = int(req["slug"].get("max_words", 6))
        slug = str(meta.get("slug") or "").strip().strip("/")
        if not slug:
            add("slug", "fail", None, "≤ %d words, lower-case, hyphenated" % mx, "No URL slug was written.")
        else:
            sw = [w for w in re.split(r"[-_/]+", slug) if w]
            clean = bool(re.match(r"^[a-z0-9]+(?:-[a-z0-9]+)*$", slug))
            need = [stem(t) for t in tokens(primary or "") if t not in STOP]
            carries = (not need) or all(s in [stem(w) for w in sw] for s in need)
            if len(sw) <= mx and clean and carries:
                add("slug", "pass", slug, "≤ %d words, lower-case, hyphenated" % mx, "%d words." % len(sw))
            elif len(sw) > mx + 2 or not clean:
                add("slug", "fail", slug, "≤ %d words, lower-case, hyphenated" % mx, "%d words%s." % (len(sw), "" if clean else "; not lower-case words joined by hyphens"))
            else:
                add("slug", "warn", slug, "≤ %d words, lower-case, hyphenated" % mx, "%d words%s." % (len(sw), "" if carries else "; the primary keyword's words are not all in it"))
    heads = parts["headings"]
    h1_text = [h["text"] for h in heads if h["level"] == 1]
    if "h1" in req:
        declared = str(meta.get("h1") or "").strip()
        n1 = len(h1_text)
        if n1 == 1 or (n1 == 0 and (declared or title)):
            add("single_h1", "pass", max(n1, 1), "exactly 1", "One H1." if n1 == 1 else "No # heading in the body; the %s serves as the H1." % ("H1 in the metadata" if declared else "title"))
        elif n1 == 0:
            add("single_h1", "fail", 0, "exactly 1", "There is no H1.")
        else:
            add("single_h1", "fail", n1, "exactly 1", "%d H1 headings; a page has one." % n1)
        h1 = declared or (h1_text[0] if h1_text else title)
        if not primary:
            na("h1_has_primary", "No primary keyword was planned for this output.")
        elif not h1:
            add("h1_has_primary", "fail", None, primary, "There is no H1 to carry the primary keyword.")
        elif has_kw(h1):
            add("h1_has_primary", "pass", h1, primary, "The H1 carries the primary keyword.")
        else:
            add("h1_has_primary", "fail", h1, primary, "The H1 does not carry the primary keyword or a natural form of it.")
    if "h2" in req:
        lo, hi = int(req["h2"].get("min", 2)), int(req["h2"].get("max", 8))
        n2 = sum(1 for h in heads if h["level"] == 2)
        st = "pass" if lo <= n2 <= hi else "warn" if (lo - 1 <= n2 <= hi + 2 and n2 > 0) else "fail"
        add("h2_count", st, n2, "%d–%d" % (lo, hi), "%d H2 headings for %d words." % (n2, n_words))
    if "opening" in req:
        within = int(req["opening"].get("primary_within_words", 100))
        if not primary:
            na("primary_in_opening", "No primary keyword was planned for this output.")
        elif not body.strip():
            add("primary_in_opening", "fail", None, "within the first %d words" % within, "There is no body text.")
        else:
            opening = " ".join(body.split()[:within])
            occ = find_keyword(opening, primary)
            if occ:
                at = len(opening[:occ[0]["span"][0]].split()) + 1
                add("primary_in_opening", "pass", at, "within the first %d words" % within, "First used at word %d." % at)
            else:
                add("primary_in_opening", "fail", None, "within the first %d words" % within, "The primary keyword does not appear in the first %d words." % within)
    if "faq" in req:
        lo, hi = int(req["faq"].get("min", 0)), int(req["faq"].get("max", 6))
        faqs = [f for f in (meta.get("faqs") or []) if isinstance(f, dict) and (f.get("q") or f.get("question"))]
        n_faq = len(faqs) if faqs else sum(1 for h in heads if h["level"] >= 2 and h["text"].strip().endswith("?"))
        src = "in the metadata" if faqs else "question headings in the body"
        if hi == 0 and lo == 0:
            na("faq_count", "No FAQ is asked for at this length.")
        elif lo <= n_faq <= hi:
            add("faq_count", "pass", n_faq, "%d–%d" % (lo, hi), "%d questions (%s)." % (n_faq, src))
        elif n_faq > hi:
            add("faq_count", "warn", n_faq, "%d–%d" % (lo, hi), "%d questions (%s): more than the page needs." % (n_faq, src))
        else:
            add("faq_count", "warn" if n_faq >= max(1, lo - 1) else "fail", n_faq, "%d–%d" % (lo, hi), "%d questions (%s)." % (n_faq, src))
    brand_domain = re.sub(r"^www\.", "", re.sub(r"^https?://", "", str(inp.get("brand_domain") or "").strip().lower()).split("/")[0]) or None
    internal, external = [], []
    for l in parts["links"]:
        u = l["url"]
        if re.match(r"^(?:mailto:|tel:|javascript:)", u, re.I):
            continue
        h = _host(u)
        if h is None:
            if not u.startswith("#"):
                internal.append(u)
        elif brand_domain and (h == brand_domain or h.endswith("." + brand_domain)):
            internal.append(u)
        else:
            external.append(u)
    if "internal_links" in req:
        lo, hi = int(req["internal_links"].get("min", 1)), int(req["internal_links"].get("max", 5))
        n = len(internal)
        note = "%d internal link%s." % (n, "" if n == 1 else "s")
        if not brand_domain and external:
            note += " No brand domain was given, so only relative links count as internal."
        st = "pass" if lo <= n <= max(hi, lo) else "warn" if (n > hi or (n >= 1 and n == lo - 1)) else "fail"
        add("internal_links", st, n, "%d–%d" % (lo, max(hi, lo)), note)
    if "external_references" in req:
        lo = int(req["external_references"].get("min", 0))
        n = len(external)
        if lo == 0 and n == 0:
            na("external_references", "No outside reference is required for this kind and length.")
        else:
            add("external_references", "pass" if n >= lo else "fail", n, "≥ %d" % lo, "%d link%s to outside sources." % (n, "" if n == 1 else "s"))
    if "alt_texts" in req:
        lo = int(req["alt_texts"].get("min", 1))
        m_alts = [a for a in (meta.get("alt_texts") or []) if (isinstance(a, dict) and str(a.get("alt") or "").strip()) or (isinstance(a, str) and a.strip())]
        imgs = parts["images"]
        bare = sum(1 for i in imgs if not i["alt"].strip())
        n = len(m_alts) + sum(1 for i in imgs if i["alt"].strip())
        if bare:
            add("alt_texts", "fail", n, "≥ %d, every image described" % lo, "%d image%s in the body with no alt text." % (bare, "" if bare == 1 else "s"))
        elif n >= lo:
            add("alt_texts", "pass", n, "≥ %d, every image described" % lo, "%d alt text%s." % (n, "" if n == 1 else "s"))
        else:
            add("alt_texts", "warn" if not imgs else "fail", n, "≥ %d, every image described" % lo, "No alt text was written%s." % ("" if imgs else " (the output names no image)"))
    if "readability" in req:
        lo = float(req["readability"].get("flesch_min", 50))
        f = flesch(body)
        if f is None:
            na("flesch", "The text is too short to measure reading ease.")
        else:
            add("flesch", "pass" if f >= lo else "warn" if f >= lo - 10 else "fail", f, "≥ %g" % lo, "Flesch reading ease %.1f." % f)
    if "paragraphs" in req:
        mx = int(req["paragraphs"].get("max_words", 120))
        lens = [len(words(p)) for p in parts["paragraphs"]]
        if not lens:
            na("longest_paragraph", "There are no paragraphs.")
        else:
            longest = max(lens)
            add("longest_paragraph", "pass" if longest <= mx else "warn" if longest <= mx * 1.25 else "fail", longest, "≤ %d words" % mx,
                "The longest paragraph is %d words; %d paragraph%s over the limit." % (longest, sum(1 for x in lens if x > mx), "" if sum(1 for x in lens if x > mx) == 1 else "s"))
    if "h2" in req or "h1" in req:
        if not heads:
            na("heading_order", "There are no headings in the body.")
        else:
            skips, prev = [], None
            for h in heads:
                if prev is not None and h["level"] > prev + 1:
                    skips.append("H%d → H%d at \"%s\"" % (prev, h["level"], h["text"][:60]))
                prev = h["level"]
            if skips:
                add("heading_order", "fail", len(skips), "no level skipped", "Heading levels are skipped: %s." % "; ".join(skips[:3]))
            else:
                add("heading_order", "pass", 0, "no level skipped", "Heading levels step down one at a time.")
    weight = {"meta_title_length": 1.5, "meta_description_length": 1.0, "slug": 0.75, "single_h1": 1.0, "h1_has_primary": 1.5, "h2_count": 1.0, "primary_in_opening": 1.5,
              "faq_count": 0.75, "internal_links": 1.0, "external_references": 0.75, "alt_texts": 0.5, "flesch": 1.0, "longest_paragraph": 0.75, "heading_order": 0.75}
    got = tot = 0.0
    for c in checks:
        if c["status"] == "n/a":
            continue
        w = weight.get(c["check"], 1.0)
        tot += w
        got += w * {"pass": 1.0, "warn": 0.5, "fail": 0.0}[c["status"]]
    score = int(round(100.0 * got / tot)) if tot else None
    return {"score": score, "checks": checks}


def plan(inp):
    return seo_plan(inp)


def check(inp):
    return seo_check(inp)


COMMANDS = {"seo_plan": seo_plan, "seo_check": seo_check}
