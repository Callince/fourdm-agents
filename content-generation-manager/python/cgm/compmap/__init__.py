"""Competitor map: for each planned piece, who already covers it, how deeply, and what everybody says.

    comp_map {cache_dir, brand_key="brand", competitor_keys[], serp_key?, items:[{idx, topic, keywords[]}], kind}

Similarity is the TF-IDF cosine (word 1–2-grams, sublinear tf) between `topic + keywords` and each page's
`title + h1 + h2 + first 1,500 characters`. Everything comes from the site cache; nothing is fetched.
"""
import math
import re

from cgm.util import log

MIN_SIM = 0.05
_YEAR = re.compile(r"\b20[1-3]\d\b")


def _page_doc(p):
    parts = [p.get("title") or ""] + list(p.get("h1") or []) + list(p.get("h2") or []) + [(p.get("text") or "")[:1500]]
    return " . ".join(x for x in parts if isinstance(x, str) and x.strip())


def _headings(p, with_title=True):
    hs = ([p.get("title") or ""] if with_title else []) + list(p.get("h1") or []) + list(p.get("h2") or []) + list(p.get("h3") or [])
    return [h for h in hs if isinstance(h, str) and h.strip()]


def _query(item):
    kws = item.get("keywords") or []
    if isinstance(kws, str):
        kws = [kws]
    return " . ".join([str(item.get("topic") or "")] + [str(k) for k in kws if k]).strip(" .")


def _heading_pattern(h):
    """Every pattern a heading shows (a heading can show several)."""
    out = []
    s = h.strip()
    first = (re.findall(r"[A-Za-z']+", s) or [""])[0].lower()
    if s.endswith("?") or first in ("what", "why", "how", "which", "who", "when", "where", "is", "are", "can", "does", "do", "should"):
        out.append("question")
    if re.match(r"^how\s+to\b", s, re.I):
        out.append("how to")
    if re.match(r"^\s*(?:#?\d+[.):]?\s|step\s+\d)", s, re.I):
        out.append("numbered")
    if re.search(r"\w\s?[:–—]\s+\S", s):
        out.append("colon or dash split")
    if len(first) > 4 and first.endswith("ing"):
        out.append("starts with an -ing verb")
    ws = re.findall(r"[A-Za-z][A-Za-z'’-]*", s)
    small = set("a an and as at but by for from in into of on or the to vs via with".split())
    big = [w for w in ws if w.lower() not in small]
    if len(ws) >= 2 and len(big) >= 2:
        out.append("title case" if all(w[0].isupper() for w in big) else "sentence case")
    return out


def comp_map(inp):
    from cgm.site import load_cache
    from cgm.site.common import grams, content_terms, stem, median, mean, name_tokens, distinct_names, has_name, page_words, stop_words
    from cgm.crawl.parse import registered_domain
    cache_dir = inp.get("cache_dir")
    if not cache_dir:
        raise ValueError("comp_map needs `cache_dir`.")
    items = [i for i in (inp.get("items") or []) if isinstance(i, dict)]
    brand_key = inp.get("brand_key") or "brand"
    gaps = []

    bdoc, gap = load_cache(cache_dir, brand_key)
    if gap:
        gaps.append(gap)
    brand_pages = bdoc["pages"]
    brand_root = registered_domain(bdoc.get("url") or (brand_pages[0]["url"] if brand_pages else ""))

    # competing pages, each tagged with its site
    comp = []  # (site label, page)
    site_names = {}  # site label → name tokens
    for k in [k for k in (inp.get("competitor_keys") or []) if k]:
        cdoc, gap = load_cache(cache_dir, k)
        if gap:
            gaps.append(gap)
        site_names[cdoc["label"]] = name_tokens(cdoc["label"], cdoc.get("url"))
        comp.extend((cdoc["label"], p) for p in cdoc["pages"])
    if inp.get("serp_key"):
        sdoc, gap = load_cache(cache_dir, inp["serp_key"])
        if gap:
            gaps.append(gap)
        known = set(registered_domain(p["url"]) for _l, p in comp)
        own = 0
        for p in sdoc["pages"]:
            root = registered_domain(p["url"])
            if brand_root and root == brand_root:
                own += 1
                continue
            label = root
            for l, q in comp:  # a ranking page of a competitor already read belongs to that site
                if registered_domain(q["url"]) == root:
                    label = l
                    break
            if root in known and any(q["url"].rstrip("/") == p["url"].rstrip("/") for _l, q in comp):
                continue
            site_names.setdefault(label, name_tokens(root))
            comp.append((label, p))
        if own:
            gaps.append("%d ranking page(s) belong to the brand's own site and are not counted as competition." % own)
    if not comp:
        gaps.append("No competing pages are cached, so coverage, depth targets and saturation are empty.")
    sites = sorted(set(l for l, _p in comp))
    log("Competitor map: %d item(s) against %d competing page(s) on %d site(s), %d brand page(s)" % (len(items), len(comp), len(sites), len(brand_pages)))

    # one vector space for every page and every item
    pages = [("brand", p) for p in brand_pages] + comp
    docs = [_page_doc(p) for _l, p in pages]
    queries = [_query(i) for i in items]
    sims = None
    if pages and items and any(d.strip() for d in docs) and any(q for q in queries):
        import warnings
        from sklearn.feature_extraction.text import TfidfVectorizer
        from sklearn.metrics.pairwise import linear_kernel
        vec = TfidfVectorizer(ngram_range=(1, 2), sublinear_tf=True, stop_words=sorted(stop_words()), token_pattern=r"(?u)\b[A-Za-zÀ-ɏ0-9][A-Za-zÀ-ɏ0-9'’-]+\b")
        try:
            with warnings.catch_warnings():
                warnings.simplefilter("ignore")
                pm = vec.fit_transform(docs + queries)
            sims = linear_kernel(pm[len(docs):], pm[:len(docs)])
        except ValueError:
            gaps.append("The cached pages carry no words to compare with.")
    nb = len(brand_pages)

    coverage = []
    for qi, item in enumerate(items):
        row = {"idx": item.get("idx"), "topic": item.get("topic") or "", "brand_best": None, "competitors": [], "depth_target_words": None,
               "common_themes": [], "untouched_terms": []}
        q = queries[qi]
        if not q:
            gaps.append("Item %s has no topic or keywords." % item.get("idx"))
            coverage.append(row)
            continue
        found = []
        if sims is not None:
            s = sims[qi]
            if nb:
                bi = max(range(nb), key=lambda j: s[j])
                if s[bi] >= MIN_SIM:
                    p = brand_pages[bi]
                    row["brand_best"] = {"url": p["url"], "title": p.get("title") or "", "similarity": round(float(s[bi]), 3), "words": page_words(p)}
            best = {}
            for j in range(nb, len(pages)):
                label = pages[j][0]
                if s[j] >= MIN_SIM and (label not in best or s[j] > s[best[label]]):
                    best[label] = j
            for label, j in sorted(best.items(), key=lambda kv: -s[kv[1]])[:6]:
                p = pages[j][1]
                found.append(p)
                row["competitors"].append({"label": label, "url": p["url"], "title": p.get("title") or "", "similarity": round(float(s[j]), 3),
                                           "words": page_words(p), "h2": list(p.get("h2") or [])[:12]})
        if found:
            med = median([page_words(p) for p in found])
            row["depth_target_words"] = int(max(300, min(4000, round(1.2 * med))))
            # themes: terms the found pages' H2/H3 share
            counts = {}
            q_terms = set(stem(t) for t in content_terms(q))
            for p in found:
                seen = set()
                for h in list(p.get("h2") or []) + list(p.get("h3") or []):
                    seen |= grams(h)
                for t in seen:
                    counts[t] = counts.get(t, 0) + 1
            floor = 2 if len(found) >= 2 else 1
            names = set().union(*site_names.values()) if site_names else set()
            themes = [(t, c) for t, c in counts.items() if c >= floor and not has_name(t, names) and not all(stem(w) in q_terms for w in t.split())]
            # a bigram on as many pages as one of its words says more than the word
            bi = set(w for t, c in themes if " " in t for w in t.split() if counts.get(w) == c)
            themes = [(t, c) for t, c in themes if not (" " not in t and t in bi)]
            themes.sort(key=lambda tc: (-tc[1], -len(tc[0].split()), tc[0]))
            row["common_themes"] = [{"term": t, "pages": c} for t, c in themes[:12]]
        # untouched: the item's own terms no found page uses in a heading
        used = set()
        for p in found:
            for h in _headings(p):
                used |= set(stem(t) for t in content_terms(h))
        mine, seen = [], set()
        for t in content_terms(q):
            st = stem(t)
            if st not in seen:
                seen.add(st)
                mine.append((t, st))
        row["untouched_terms"] = [t for t, st in mine if st not in used]
        if not found and comp:
            gaps.append("Item %s (%s): no competing page is close to this topic — every term counts as untouched and there is no depth target." % (item.get("idx"), row["topic"] or q))
        coverage.append(row)

    # category patterns over every competing page
    comp_only = [p for _l, p in comp]
    titles = [(l, (p.get("title") or "").strip()) for l, p in comp if (p.get("title") or "").strip()]
    cw = [page_words(p) for p in comp_only]
    tp = {"avg_len": None, "with_number_share": None, "question_share": None, "with_year_share": None, "with_brand_share": None}
    if titles:
        n = float(len(titles))

        def has_brand(label, t):
            low = t.lower()
            return any(tok in low for tok in site_names.get(label) or ()) or label.lower() in low
        tp = {"avg_len": round(sum(len(t) for _l, t in titles) / n, 1),
              "with_number_share": round(sum(1 for _l, t in titles if re.search(r"\d", _YEAR.sub("", t))) / n, 3),
              "question_share": round(sum(1 for _l, t in titles if "?" in t or re.match(r"^(?:what|why|how|which|who|when|where|is|are|can|does|do|should)\b", t, re.I)) / n, 3),
              "with_year_share": round(sum(1 for _l, t in titles if _YEAR.search(t)) / n, 3),
              "with_brand_share": round(sum(1 for l, t in titles if has_brand(l, t)) / n, 3)}
    h2s = [h for p in comp_only for h in (p.get("h2") or []) if isinstance(h, str) and h.strip()]
    pat = {}
    for h in h2s:
        for name in _heading_pattern(h):
            pat[name] = pat.get(name, 0) + 1
    category = {"pages": len(comp_only), "avg_words": int(round(mean(cw))) if cw else None, "median_words": int(round(median(cw))) if cw else None,
                "title_patterns": tp,
                "heading_patterns": [{"pattern": k, "share": round(c / float(len(h2s)), 3)} for k, c in sorted(pat.items(), key=lambda kv: (-kv[1], kv[0]))]}

    # saturation: terms most sites' titles / H2s share
    saturation = []
    if len(sites) >= 2:
        per_site = {}
        for l, p in comp:
            g = per_site.setdefault(l, set())
            for h in [p.get("title") or ""] + list(p.get("h2") or []):
                g |= grams(h)
        names = distinct_names(set().union(*site_names.values()), list(per_site.values()))
        counts = {}
        for g in per_site.values():
            for t in g:
                counts[t] = counts.get(t, 0) + 1
        floor = max(2, int(math.ceil(len(sites) / 2.0)))
        sat = [(t, c) for t, c in counts.items() if c >= floor and not has_name(t, names)]
        bi = set(w for t, c in sat if " " in t for w in t.split() if counts.get(w) == c)
        sat = [(t, c) for t, c in sat if not (" " not in t and t in bi)]
        sat.sort(key=lambda tc: (-tc[1], -len(tc[0].split()), tc[0]))
        saturation = [{"term": t, "sites": c} for t, c in sat[:25]]
    elif comp:
        gaps.append("Saturation needs at least two competing sites; %d was read." % len(sites))

    return {"coverage": coverage, "category": category, "saturation": saturation, "gaps": gaps}


COMMANDS = {"comp_map": comp_map}
