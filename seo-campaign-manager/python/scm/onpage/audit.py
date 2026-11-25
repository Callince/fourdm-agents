"""On-page audit computed from the stored crawl joined to Search Console and GA4."""
import datetime
import re
from collections import Counter, defaultdict

from scm.util import log, safe_div
from scm.sitecrawl.load import load_pages, norm_path
from scm.sitecrawl.firstparty import load_gsc, load_ga4, ctr_curve, expected_ctr, page_stats, cannibalisation, toks
from scm.sitecrawl.schema import expected_types, has_type
from scm.onpage import copy as C

CONTENT_TYPES = ("product", "category", "article", "service", "location", "faq", "home")
THIN = {"article": 400, "product": 250, "category": 200, "service": 250, "location": 150, "faq": 200, "home": 150, "other": 0}
QUESTION = re.compile(r"^(how|what|which|why|when|where|who|is|are|can|does|do|should|will)\b", re.I)
BLOCKS = {
    "product": ["What it is and who it is for", "Price and variants", "Specifications", "How it compares", "Owner reviews", "Questions buyers ask"],
    "category": ["How to choose", "Compare the range", "Prices", "Questions buyers ask"],
    "article": ["The short answer", "Sources and date last updated"],
    "location": ["Address, map and opening hours", "What is available at this location", "How to book or visit", "Local questions"],
    "service": ["What the service covers", "Price and time taken", "How to book", "Questions customers ask"],
    "faq": [], "home": ["What the brand offers", "Proof and reviews", "Where to buy"], "other": [],
}
PROOF = {
    "product": ["The price shown on the page, with the date it was last checked", "Specification figures from the product sheet, with test conditions", "Real customer ratings or reviews, with their source", "Original photos of the product"],
    "category": ["A comparison table built from the product pages' own figures", "Prices with the date last checked"],
    "article": ["A named author with a short bio", "The date published and the date last updated", "A source link for every figure, rule or policy quoted", "Original data, photos or first-hand experience that competing pages do not have"],
    "location": ["The exact address, phone number and opening hours as on the Business Profile", "Photos of this location", "Reviews from customers of this location"],
    "service": ["What is included and what it costs, with the date last checked", "How long it takes", "Customer reviews of the service"],
    "faq": ["Each answer checked by the team that owns the subject", "The date last reviewed"], "home": ["Awards, press and review scores with their source"], "other": [],
}


def audit(inp):
    pages = load_pages(inp.get("pages_csv"), keep=bool(inp.get("keep_csv")))
    brand, brand_terms = inp.get("brand") or "", inp.get("brand_terms") or []
    gsc = load_gsc(inp.get("gsc_csv"), brand_terms)
    ga4 = load_ga4(inp.get("ga4_csv"))
    has_gsc, has_ga4 = (not gsc.empty), bool(ga4)
    depth_setting = inp.get("depth") or "standard"
    portfolio = [k for k in (inp.get("portfolio") or []) if isinstance(k, dict) and k.get("keyword")]
    year = datetime.date.today().year
    own = [p for p in pages if p["is_own"] and p["status"] == 200 and not p["facts"].get("non_html")]
    comp = [p for p in pages if not p["is_own"] and p["status"] == 200]
    log("on-page: %d pages, %d competitor pages, Search Console %s, GA4 %s, portfolio %d keywords" % (len(own), len(comp), "joined" if has_gsc else "not available", "joined" if has_ga4 else "not available", len(portfolio)))
    stats = page_stats(gsc)
    curve = ctr_curve(gsc)
    by_path = {norm_path(p["url"]): p for p in own}

    # ── keyword → cluster, page → target keywords (from the portfolio), page → cluster
    kw_cluster = {k["keyword"].lower(): k.get("cluster") or "" for k in portfolio}
    target = defaultdict(list)
    for k in portfolio:
        if k.get("target_page"):
            target[norm_path(k["target_page"])].append(k)
    seeds = {n: v for n, v in (inp.get("seeds") or {}).items() if v}
    for k in portfolio:
        if k.get("cluster"):
            seeds.setdefault(k["cluster"], []).append(k["keyword"])
    need = set()
    for path, st in stats.items():
        for q in st["queries"][:5]:
            if q["query"] and q["query"] not in kw_cluster and not q["brand"]:
                need.add(q["query"])
    for p in comp:
        for r in p["facts"].get("ranks_for") or []:
            kw = (r.get("keyword") if isinstance(r, dict) else r) or ""
            if kw and kw.lower() not in kw_cluster:
                need.add(kw.lower())
    if need:
        try:
            from scm.cluster import cluster_keywords
            kw_cluster.update(cluster_keywords(sorted(need)[:4000], seeds={n: v[:12] for n, v in seeds.items()} or None, brand_terms=brand_terms))
        except Exception as e:  # clustering is a convenience here; the audit must not fail on it
            log("on-page: keyword clustering skipped (%s)" % type(e).__name__)

    def cluster_of(path):
        if target.get(path):
            return Counter(k.get("cluster") or "" for k in target[path]).most_common(1)[0][0]
        st = stats.get(path)
        if st:
            w = Counter()
            for q in st["queries"]:
                c = kw_cluster.get(q["query"])
                if c and not q["brand"]:
                    w[c] += q["impressions"]
            if w:
                return w.most_common(1)[0][0]
        return ""

    def target_kw(path, p):
        # "near me" phrasings are served by location signals, not by writing them into a title
        if target.get(path):
            ks = sorted(target[path], key=lambda k: -(k.get("volume") or 0))
            return ([k for k in ks if "near me" not in k["keyword"]] or ks)[0]["keyword"]
        st = stats.get(path)
        if st:
            nb = [q for q in st["queries"] if not q["brand"]]
            nb = [q for q in nb if "near me" not in q["query"]] or nb
            if nb:
                return nb[0]["query"]
        return ""

    # ── competitor pages by cluster
    comp_by_cluster = defaultdict(list)
    for p in comp:
        best = {}
        for r in p["facts"].get("ranks_for") or []:
            kw, rank = (r.get("keyword"), r.get("rank")) if isinstance(r, dict) else (r, None)
            c = kw_cluster.get((kw or "").lower())
            if c and (c not in best or (rank or 99) < (best[c][1] or 99)):
                best[c] = (kw, rank)
        for c, (kw, rank) in best.items():
            comp_by_cluster[c].append({"page": p, "keyword": kw, "rank": rank})

    cann = cannibalisation(gsc, known_paths=by_path.keys()) if has_gsc else []
    loser_of = {}
    for c in cann:
        # the page the keyword agent chose for this keyword keeps it; otherwise the page with the most clicks does
        chosen = next((u for u in c["urls"] if any(k["keyword"].lower() == c["keyword"] for k in target.get(u["path"], []))), None) or next((u for u in c["urls"] if target.get(u["path"])), None)
        win = chosen or c["urls"][0]
        c["keep"] = win["path"]
        for u in c["urls"]:
            if u is win or target.get(u["path"]):
                continue
            cur = loser_of.get(u["path"])
            if not cur or c["impressions"] > cur["impressions"]:
                loser_of[u["path"]] = {"winner": win["path"], "keyword": c["keyword"], "impressions": c["impressions"], "own_clicks": u["clicks"], "win_clicks": win["clicks"], "chosen": chosen is not None}
    titles = Counter(p["title"].strip().lower() for p in own if p["indexable"] and p["title"])
    descs = Counter(p["meta_description"].strip().lower() for p in own if p["indexable"] and p["meta_description"])
    js_templates = {}
    for p in own:
        d = p["render_diff"]
        if d and (d.get("words_rendered") or 0) - (d.get("words_raw") or 0) >= 80 and (d.get("words_raw") or 0) < 0.8 * (d.get("words_rendered") or 0):
            js_templates[p["template"]] = d

    from scm.architecture import _by_content
    pc = {norm_path(p["url"]): cluster_of(norm_path(p["url"])) for p in own}
    _by_content(pc, by_path, {n: v[:12] for n, v in seeds.items()}, brand_terms, log)
    rows = []
    for p in own:
        path = norm_path(p["url"])
        st, ga = stats.get(path), ga4.get(path)
        f = p["facts"]
        cl = pc.get(path) or ""
        kw = target_kw(path, p)
        d = p["render_diff"] or js_templates.get(p["template"])
        words = max(p["word_count"] or 0, (p["render_diff"] or {}).get("words_rendered") or 0)
        issues, flags = [], set()
        ptype = p["page_type"] or "other"
        if not p["indexable"]:
            why = "noindex" if f.get("noindex") else "canonical points to %s" % p["canonical"] if f.get("canonical_self") is False else "blocked by robots.txt" if f.get("robots_blocked") else "not indexable"
            issues.append("not indexable (%s)" % why)
            flags.add("noindex")
        js_unknown = p["template"] in js_templates and not p["render_diff"]  # same JS template as a rendered sample; its own rendered copy was not measured
        if ptype in CONTENT_TYPES and words < THIN.get(ptype, 0) and not js_unknown:
            issues.append("thin: %d words (under %d for a %s page)" % (words, THIN[ptype], ptype))
            flags.add("thin")
        if p["template"] in js_templates:
            issues.append("copy appears only after JavaScript (%d words in the raw HTML)" % (p["word_count"] or 0))
            flags.add("js")
        yrs = f.get("years_mentioned") or []
        mod = (f.get("date_modified") or f.get("date_published") or "")[:4]
        if ptype in ("article", "faq", "service", "product", "category") and ((yrs and max(yrs) < year - 1) or (mod.isdigit() and int(mod) < year - 1 and not (yrs and max(yrs) >= year - 1))):
            issues.append("outdated: latest year on the page is %s" % (max(yrs) if yrs else mod))
            flags.add("outdated")
        if st and st["clicks_prev"] >= 20 and st["clicks"] < 0.75 * st["clicks_prev"]:
            issues.append("decayed: clicks %d → %d (%+.0f%%) against the previous 90 days" % (st["clicks_prev"], st["clicks"], 100 * st["change"]))
            flags.add("decayed")
        if st and st["nb_impressions"] >= 200 and st.get("nb_position"):
            exp = expected_ctr(curve, st["nb_position"])
            ctr = safe_div(st["nb_clicks"], st["nb_impressions"])
            if exp and ctr is not None and ctr < 0.6 * exp:
                issues.append("low CTR for its position: %.1f%% at position %.1f (the site's own curve gives %.1f%%)" % (100 * ctr, st["nb_position"], 100 * exp))
                flags.add("low_ctr")
        if path in loser_of:
            issues.append("cannibalises with %s for “%s”" % (loser_of[path]["winner"], loser_of[path]["keyword"]))
            flags.add("cannibal")
        if p["indexable"]:
            if not p["title"]:
                issues.append("no title"); flags.add("meta")
            elif titles[p["title"].strip().lower()] > 1:
                issues.append("duplicate title (%d pages)" % titles[p["title"].strip().lower()]); flags.add("meta")
            elif len(p["title"]) > C.TITLE_MAX:
                issues.append("title is %d characters" % len(p["title"])); flags.add("meta")
            if not p["meta_description"]:
                issues.append("no meta description"); flags.add("meta")
            elif descs[p["meta_description"].strip().lower()] > 1:
                issues.append("duplicate meta description (%d pages)" % descs[p["meta_description"].strip().lower()]); flags.add("meta")
            h1c = f.get("h1_count") if f.get("h1_count") is not None else (1 if p["h1"] else 0)
            if h1c == 0:
                issues.append("no H1"); flags.add("meta")
            elif h1c > 1:
                issues.append("%d H1 headings" % h1c); flags.add("meta")
            if kw and p["title"] and C.kw_in(kw, p["title"] + " " + p["h1"]) is False:
                issues.append("target keyword “%s” is in neither the title nor the H1" % kw); flags.add("meta")
        if (p["images_missing_alt"] or 0) > 0:
            issues.append("%d of %d images have no alt text" % (p["images_missing_alt"], p["images"] or 0))
        if f.get("orphan"):
            issues.append("orphan: no internal link points here")
        # against the best competitor page for the same cluster
        vs = None
        if cl and comp_by_cluster.get(cl):
            best = sorted(comp_by_cluster[cl], key=lambda x: (x["rank"] or 99))[0]
            cp = best["page"]
            own_h = [toks(h["text"]) for h in p["headings"]]
            miss = []
            for h in cp["headings"]:
                if h["level"] in (2, 3):
                    t = toks(h["text"])
                    if t and not any(len(t & o) >= max(1, 0.5 * len(t)) for o in own_h) and h["text"] not in miss:
                        miss.append(h["text"])
            own_pos = next((q["position"] for q in (st["queries"] if st else []) if q["query"] == (best["keyword"] or "").lower()), None)
            gap = (cp["word_count"] or 0) - words
            core = {"ListItem", "Question", "Answer", "Person", "ImageObject", "Offer", "Organization", "Brand", "PostalAddress"}
            vs = {"competitor_url": cp["url"], "domain": cp["site"], "keyword": best["keyword"], "competitor_rank": best["rank"], "brand_position": own_pos,
                  "outranks_brand": (best["rank"] < own_pos) if (best["rank"] and own_pos) else None, "competitor_words": cp["word_count"], "words": words, "words_gap": gap,
                  "headings_missing": miss[:8], "schema_gap": sorted(set(cp["schema_types"]) - set(p["schema_types"]) - core)[:6], "competitor_images": cp["images"], "images": p["images"],
                  "verdict": "thinner" if gap > 0.4 * max(1, cp["word_count"] or 1) else "deeper" if gap < -0.2 * max(1, cp["word_count"] or 1) else "comparable", "basis": "crawl"}
            if vs["verdict"] == "thinner" and ptype in CONTENT_TYPES:
                issues.append("thinner than the page that ranks for “%s”: %d words against %d on %s" % (best["keyword"], words, cp["word_count"] or 0, cp["site"]))
                flags.add("vs_top")
        pk = target.get(path) or []
        has_traffic_data = has_gsc or has_ga4
        clicks = st["clicks"] if st else (0.0 if has_gsc else None)
        sessions = ga["sessions"] if ga else (0.0 if has_ga4 else None)
        decision, reason, to = "keep", "", None
        lo = loser_of.get(path)
        utility = ptype == "other" and not cl
        if lo and (lo["chosen"] or lo["own_clicks"] < 0.5 * max(1.0, lo["win_clicks"])) and not pk:
            to = lo["winner"]
            if flags & {"outdated", "thin"}:
                decision, reason = "redirect", "It competes with %s for “%s” (%d impressions in 90 days), earns %d clicks against %d, and is %s — 301 it to the stronger page after moving anything still useful across." % (
                    to, lo["keyword"], lo["impressions"], lo["own_clicks"], lo["win_clicks"], " and ".join(sorted(flags & {"outdated", "thin"})))
            else:
                decision, reason = "merge", "It splits “%s” with %s (%d impressions in 90 days; %d clicks here, %d there). Fold its unique sections into the stronger page and 301 this URL." % (lo["keyword"], to, lo["impressions"], lo["own_clicks"], lo["win_clicks"])
        elif has_gsc and not pk and "thin" in flags and ptype in ("article", "other", "faq") and (clicks or 0) == 0 and (st["impressions"] if st else 0) < 10 and (sessions or 0) < 5 and (p["inlinks"] or 0) <= 2 and p["indexable"]:
            decision, reason = "remove", "No clicks and under 10 impressions in 90 days, %d words, %d internal link(s) and no target keyword. Remove it (410) or noindex it; if it has backlinks, 301 it to the closest page instead." % (words, p["inlinks"] or 0)
        elif not utility and (flags & {"thin", "outdated", "decayed", "low_ctr", "js", "vs_top"} or any(k.get("page_action") == "improve" for k in pk)) and "noindex" not in flags:
            decision = "improve"
            reason = "; ".join(i for i in issues if not i.startswith(("orphan", "not indexable")))[:400] or "It is the target page for %d portfolio keyword(s) and needs to move up." % len(pk)
        elif "noindex" in flags and (cl or pk) and ptype in CONTENT_TYPES:
            decision, reason = "improve", "It holds content for “%s” but cannot be indexed (%s). Make it indexable (see the technical register) and then treat it as a content page." % (kw or cl, issues[0])
        else:
            reason = "Performing and complete on the checks run." if not issues else "The copy stays; fix only: %s." % "; ".join(issues)[:240]
        # headroom: clicks available if the page reached three positions higher on the site's own CTR curve
        impact = None
        exp_clicks = sum(k.get("exp_clicks") or 0 for k in pk) or None
        if exp_clicks:
            impact = {"metric": "clicks / month", "value": round(exp_clicks), "basis": "estimated", "method": "keyword agent's expected clicks for this page's portfolio keywords"}
        elif st and st["nb_impressions"] >= 100 and st.get("nb_position"):
            cur, tgt = safe_div(st["nb_clicks"], st["nb_impressions"]), expected_ctr(curve, max(1.0, st["nb_position"] - 3))
            if cur is not None and tgt and tgt > cur:
                impact = {"metric": "clicks / month", "value": round(st["nb_impressions"] * (tgt - cur) / 3), "basis": "estimated", "method": "90-day non-brand impressions × (site CTR three positions higher − current CTR) ÷ 3"}
        rows.append({
            "url": p["url"], "path": path, "page_type": ptype, "template": p["template"], "cluster": cl, "target_keyword": kw, "words": words, "words_raw": p["word_count"], "title": p["title"], "h1": p["h1"],
            "indexable": p["indexable"], "inlinks": p["inlinks"], "depth": p["depth"], "headings": len(p["headings"]), "images": p["images"], "images_missing_alt": p["images_missing_alt"],
            "updated": (f.get("date_modified") or f.get("date_published") or "")[:10] or None, "latest_year": max(yrs) if yrs else None,
            "traffic": ({"clicks": st["clicks"] if st else 0.0, "impressions": st["impressions"] if st else 0.0, "position": round(st["position"], 1) if st and st["position"] else None, "ctr": st["ctr"] if st else None,
                         "clicks_prev": st["clicks_prev"] if st else 0.0, "change": st["change"] if st else None, "sessions": ga["sessions"] if ga else (0.0 if has_ga4 else None),
                         "avg_engagement_s": ga["avg_engagement_s"] if ga else None, "key_events": ga["key_events"] if ga else (0.0 if has_ga4 else None), "window_days": 90, "basis": "observed",
                         "top_queries": [q["query"] for q in (st["queries"][:4] if st else [])]} if has_traffic_data else None),
            "issues": issues, "flags": sorted(flags), "decision": decision, "reason": reason, "merge_into": to, "vs_top": vs, "impact": impact,
            "portfolio_keywords": [k["keyword"] for k in sorted(pk, key=lambda k: -(k.get("volume") or 0))[:8]],
        })
    order = {"redirect": 0, "merge": 1, "remove": 2, "improve": 3, "keep": 4}
    rows.sort(key=lambda r: (order[r["decision"]], -((r["impact"] or {}).get("value") or 0), -((r["traffic"] or {}).get("impressions") or 0), r["url"]))

    # ── inventory
    idx = [p for p in own if p["indexable"]]
    inv = {"pages": len(own), "indexable": len(idx), "by_type": [{"page_type": t, "pages": n, "median_words": int(sorted([max(p["word_count"] or 0, (p["render_diff"] or {}).get("words_rendered") or 0) for p in own if p["page_type"] == t])[n // 2])}
                                                                 for t, n in Counter(p["page_type"] or "other" for p in own).most_common()],
           "words_total": sum(r["words"] for r in rows), "with_traffic": len([r for r in rows if r["traffic"] and (r["traffic"]["clicks"] or 0) > 0]) if has_gsc else None,
           "decisions": dict(Counter(r["decision"] for r in rows)), "clusters_covered": len(set(r["cluster"] for r in rows if r["cluster"]))}

    # ── gaps against the portfolio
    gaps = []
    by_target = defaultdict(list)
    for k in portfolio:
        tp = norm_path(k["target_page"]) if k.get("target_page") else None
        if k.get("page_action") == "create" or (tp and tp not in by_path) or not tp:
            by_target[(k.get("cluster") or "", k.get("target_page") or "")].append(k)
    for (cl, tp), ks in by_target.items():
        ks = sorted(ks, key=lambda k: -(k.get("volume") or 0))
        vol = sum(k.get("volume") or 0 for k in ks)
        gaps.append({"cluster": cl, "keywords": [k["keyword"] for k in ks[:12]], "keyword_count": len(ks), "page_to_create": tp or None, "page_type": _guess_type(ks, tp), "volume": vol or None, "volume_basis": "estimated" if vol else None,
                     "exp_clicks": round(sum(k.get("exp_clicks") or 0 for k in ks)) or None, "intent": Counter(k.get("intent") or "" for k in ks).most_common(1)[0][0] or None,
                     "why": "No crawled page targets %s in the portfolio%s." % ("these %d keywords" % len(ks) if len(ks) > 1 else "“%s”" % ks[0]["keyword"], " — the keyword agent asks for a new page at %s" % tp if tp else "")})
    gaps.sort(key=lambda g: -(g["exp_clicks"] or g["volume"] or 0))

    # ── metadata audit + rule-built rewrites
    counts = {"missing_title": len([p for p in idx if not p["title"]]), "dup_title": len([p for p in idx if p["title"] and titles[p["title"].strip().lower()] > 1]),
              "long_title": len([p for p in idx if len(p["title"]) > C.TITLE_MAX]), "short_title": len([p for p in idx if p["title"] and len(p["title"]) < C.TITLE_MIN]),
              "missing_desc": len([p for p in idx if not p["meta_description"]]), "dup_desc": len([p for p in idx if p["meta_description"] and descs[p["meta_description"].strip().lower()] > 1]),
              "long_desc": len([p for p in idx if len(p["meta_description"]) > C.DESC_MAX]), "short_desc": len([p for p in idx if p["meta_description"] and len(p["meta_description"]) < C.DESC_MIN]),
              "missing_h1": len([p for p in idx if (p["facts"].get("h1_count") if p["facts"].get("h1_count") is not None else (1 if p["h1"] else 0)) == 0]),
              "multi_h1": len([p for p in idx if (p["facts"].get("h1_count") or 0) > 1]), "missing_og": len([p for p in idx if not (p["facts"].get("og") or {}).get("title")]),
              "keyword_not_in_title": len([r for r in rows if any("in neither the title nor the H1" in i for i in r["issues"])]), "low_ctr": len([r for r in rows if "low_ctr" in r["flags"]]), "pages_checked": len(idx)}
    cap = 120 if depth_setting == "deep" else 40
    row_of = {r["path"]: r for r in rows}
    cand = []
    for p in idx:
        r = row_of[norm_path(p["url"])]
        if "meta" in r["flags"] or "low_ctr" in r["flags"] or (p["meta_description"] and (len(p["meta_description"]) > C.DESC_MAX or len(p["meta_description"]) < C.DESC_MIN)) or (p["title"] and len(p["title"]) < C.TITLE_MIN):
            cand.append((p, r))
    cand.sort(key=lambda x: (-((x[1]["traffic"] or {}).get("impressions") or 0), -(x[0]["inlinks"] or 0)))
    taken = set(t for t, n in titles.items() if n == 1)
    rewrites = []
    for p, r in cand[:cap]:
        kw = r["target_keyword"]
        h1c = p["facts"].get("h1_count") if p["facts"].get("h1_count") is not None else (1 if p["h1"] else 0)
        t_bad = (not p["title"]) or titles[p["title"].strip().lower()] > 1 or len(p["title"]) > C.TITLE_MAX or len(p["title"]) < C.TITLE_MIN or (kw and C.kw_in(kw, p["title"]) is False) or "low_ctr" in r["flags"]
        d_bad = (not p["meta_description"]) or descs[p["meta_description"].strip().lower()] > 1 or len(p["meta_description"]) > C.DESC_MAX or len(p["meta_description"]) < C.DESC_MIN or "low_ctr" in r["flags"]
        h_bad = h1c != 1 or (kw and p["h1"] and C.kw_in(kw, p["h1"]) is False and C.kw_in(kw, p["title"]) is False)
        heading = p["h1"] or next((h["text"] for h in p["headings"] if h["level"] == 2), "") or p["title"].split("|")[0].strip()
        t_new = C.draft_title(kw, heading, brand, p["page_type"], taken) if t_bad else None
        if t_new:
            taken.add(t_new.lower())
        d_new = C.draft_description(kw, heading, p["text_excerpt"]) if d_bad else None
        h_new = (C.title_case(kw)[:1].upper() + C.title_case(kw)[1:] if (kw and not p["h1"]) else heading if h1c != 1 else ("%s: %s" % (C.title_case(kw), p["h1"]))[:90]) if h_bad else None
        chk = C.check({"keyword": kw, "title": t_new or p["title"], "description": d_new or p["meta_description"], "h1": h_new or p["h1"]})
        rewrites.append({"url": p["url"], "page_type": p["page_type"], "template": p["template"], "keyword": kw or None, "title_now": p["title"], "title_new": t_new, "desc_now": p["meta_description"], "desc_new": d_new or None,
                         "h1_now": p["h1"], "h1_new": h_new, "why": [i for i in r["issues"] if any(w in i for w in ("title", "description", "H1", "CTR"))], "impressions": (r["traffic"] or {}).get("impressions"),
                         "position": (r["traffic"] or {}).get("position"), "source": "rules", "checks": chk, "excerpt": p["text_excerpt"][:300]})

    # ── alt text
    total_img = sum(p["images"] or 0 for p in own)
    miss_img = sum(p["images_missing_alt"] or 0 for p in own)
    generic = sum(p["facts"].get("images_generic_alt") or 0 for p in own)
    alt_rw = []
    alt_cap = 200 if depth_setting == "deep" else 60
    for p in sorted(own, key=lambda p: -(p["images_missing_alt"] or 0)):
        for s in p["image_samples"]:
            if not s.get("alt") and len(alt_rw) < alt_cap:
                a, conf = C.draft_alt(s["src"], p["h1"] or p["title"].split("|")[0].strip(), brand)
                alt_rw.append({"url": p["url"], "src": s["src"], "alt_new": a, "basis": conf, "needs_review": True, "source": "rules", "template": p["template"]})
    by_tpl = Counter()
    for p in own:
        by_tpl[p["template"] or norm_path(p["url"])] += p["images_missing_alt"] or 0
    alt = {"images": total_img, "missing": miss_img, "missing_share": safe_div(miss_img, total_img), "generic": generic, "rewrites": alt_rw, "listed": len(alt_rw),
           "by_template": [{"template": t, "missing": n} for t, n in by_tpl.most_common(8) if n], "note": "Alt drafts are built from the file name and the page heading — the crawler cannot see the picture. Each one is marked for a person to confirm against the image."}

    # ── other content
    faq_cand = [{"url": p["url"], "questions": [q["q"] for q in (p["facts"].get("faq_pairs") or [])][:8]} for p in idx if len(p["facts"].get("faq_pairs") or []) >= 3 and not has_type(p["schema_types"], "FAQPage")]
    all_h = [toks(h["text"]) for p in own for h in p["headings"]]
    unanswered = []
    for k in portfolio:
        if QUESTION.match(k["keyword"]):
            t = toks(k["keyword"])
            if t and not any(len(t & h) >= max(2, 0.7 * len(t)) for h in all_h):
                unanswered.append({"keyword": k["keyword"], "cluster": k.get("cluster") or "", "volume": k.get("volume"), "suggested_page": k.get("target_page") or None})
    pdfs = Counter(u for p in own for u in (p["facts"].get("pdf_links") or []))
    vids = [{"url": p["url"], "videos": p["facts"].get("videos"), "has_videoobject": has_type(p["schema_types"], "VideoObject")} for p in own if (p["facts"].get("videos") or 0) > 0]
    weak_copy = [{"url": r["url"], "page_type": r["page_type"], "words": r["words"]} for r in rows if r["page_type"] in ("product", "category") and r["words"] < 300]
    ganch = sorted([{"url": p["url"], "generic_anchors": p["facts"].get("generic_anchors")} for p in own if (p["facts"].get("generic_anchors") or 0) > 0], key=lambda x: -x["generic_anchors"])
    other = {"faq_candidates": faq_cand[:20], "questions_unanswered": sorted(unanswered, key=lambda x: -(x["volume"] or 0))[:25], "pdfs": [{"url": u, "linked_from": n} for u, n in pdfs.most_common(20)],
             "videos": vids[:20], "video_note": "Video titles, descriptions and transcripts sit on the video host and are not readable from the page crawl." if vids else None,
             "thin_product_category_copy": weak_copy[:20], "generic_anchor_pages": ganch[:15]}

    # ── briefs
    n_briefs = 30 if depth_setting == "deep" else 12
    cands = []
    for g in gaps:
        cands.append(("create", g["exp_clicks"] or 0, g["volume"] or 0, g))
    for r in rows:
        if r["decision"] == "improve" and r["page_type"] in CONTENT_TYPES and (r["flags"] and set(r["flags"]) - {"meta"} or r["portfolio_keywords"]):
            cands.append(("improve", (r["impact"] or {}).get("value") or 0, (r["traffic"] or {}).get("impressions") or 0, r))
    cands.sort(key=lambda c: (-c[1], -c[2]))
    hub_links = defaultdict(list)
    for r in rows:
        if r["cluster"] and r["indexable"]:
            hub_links[r["cluster"]].append(r)
    linked_from = {norm_path(p["url"]): set(norm_path(l["to"]) for l in p["links"]) for p in own}
    briefs = []
    for i, (action, imp, _v, x) in enumerate(cands[:n_briefs]):
        if action == "create":
            cl, kws, page, ptype, intent = x["cluster"], x["keywords"], x["page_to_create"], x["page_type"], x["intent"]
            kw = kws[0]
            issues_ = []
            vs = None
        else:
            cl, page, ptype = x["cluster"], x["url"], x["page_type"]
            kws = x["portfolio_keywords"] or ([x["target_keyword"]] if x["target_keyword"] else []) + [q for q in ((x["traffic"] or {}).get("top_queries") or []) if q != x["target_keyword"]]
            kw = kws[0] if kws else (x["h1"] or x["title"])
            intent = next((k.get("intent") for k in portfolio if k["keyword"] == kw), None)
            issues_, vs = x["issues"], x["vs_top"]
        comps = sorted(comp_by_cluster.get(cl) or [], key=lambda c: c["rank"] or 99)
        comp_words = sorted([c["page"]["word_count"] or 0 for c in comps])
        cluster_kws = [k["keyword"] for k in portfolio if (k.get("cluster") or "") == cl and k["keyword"] != kw][:10] or [k for k in kws[1:8]]
        questions = [k for k in ([kw] + cluster_kws) if QUESTION.match(k)]
        for c in comps[:3]:
            for h in c["page"]["headings"]:
                if h["text"].endswith("?") and h["text"] not in questions and len(questions) < 8:
                    questions.append(h["text"])
        outline = ["H1: %s" % C.title_case(kw)]
        blocks = list(BLOCKS.get(ptype, BLOCKS["article"]))
        if ptype == "article" and blocks:
            outline.append("H2: %s" % blocks[0])
        head = toks(kw)
        for k in cluster_kws[:10]:
            extra = [w for w in k.split() if w.lower() not in head and len(w) > 1]
            if not QUESTION.match(k) and len(k.split()) >= 3 and extra and len(outline) < 8:
                outline.append("H2: %s" % C.title_case(k))
        for h in ((vs or {}).get("headings_missing") or [])[:4]:
            outline.append("H2: %s (covered by %s, missing here)" % (h, vs["domain"]))
        for b in blocks[1:] if ptype == "article" else blocks:
            outline.append("H2: %s" % b)
        if questions:
            outline.append("H2: Questions — %d answered in two or three sentences each" % len(questions))
        ppath = norm_path(page) if page else None
        srcs = [r for r in hub_links.get(cl, []) if r["url"] != page] + sorted([r for r in rows if r["indexable"] and r["cluster"] and r["cluster"] != cl and r["page_type"] in CONTENT_TYPES], key=lambda r: -((r["traffic"] or {}).get("clicks") or 0))
        links = [{"url": r["url"], "anchor": kw, "direction": "add a link to this page from"} for r in srcs if ppath not in linked_from.get(r["path"], ())][:4]
        fx = {"page_type": ptype, "url": page or "", "faq_pairs": [{}] * (3 if len(questions) >= 3 else 0), "videos": 0}
        schema = [t for t, _w in expected_types(fx)]
        title = C.draft_title(kw, "", brand, ptype, taken)
        briefs.append({"id": "B-%03d" % (i + 1), "page": page, "page_action": action, "page_type": ptype, "keyword": kw, "secondary_keywords": cluster_kws[:8], "cluster": cl, "intent": intent,
                       "outline": outline, "questions": questions[:8], "proof": PROOF.get(ptype, PROOF["article"]), "internal_links": links, "schema": schema, "title": title,
                       "description": None, "word_target": comp_words[len(comp_words) // 2] if comp_words else None, "word_target_basis": "median of %d crawled competitor page(s) ranking for this cluster" % len(comp_words) if comp_words else None,
                       "words_now": x.get("words") if action == "improve" else None, "issues": issues_[:6], "competitors": [{"url": c["page"]["url"], "rank": c["rank"], "words": c["page"]["word_count"]} for c in comps[:3]],
                       "impact": {"metric": "clicks / month", "value": imp or None, "basis": "estimated"} if imp else None, "alt_guidance": "Every image: what it shows in under 125 characters, the product or place named, no “image of”.", "source": "rules"})

    # ── calendar
    months = inp.get("months") or []
    capacity = inp.get("capacity")
    cap_basis = "brief"
    if not capacity or capacity <= 0:
        capacity, cap_basis = 8, "assumed"
    capacity = int(capacity)
    queue = [{"type": "new page" if b["page_action"] == "create" else "rewrite", "page": b["page"], "keyword": b["keyword"], "cluster": b["cluster"], "brief_id": b["id"], "impact": b["impact"], "effort_hours": 8 if b["page_action"] == "create" else 5,
              "counts_to_capacity": True} for b in briefs]
    briefed = set(b["page"] for b in briefs)
    for action, imp, _v, x in cands[n_briefs:]:
        queue.append({"type": "new page" if action == "create" else "rewrite", "page": x["page_to_create"] if action == "create" else x["url"], "keyword": (x["keywords"][0] if action == "create" else x["target_keyword"]) or None,
                      "cluster": x["cluster"], "brief_id": None, "impact": {"metric": "clicks / month", "value": imp, "basis": "estimated"} if imp else None, "effort_hours": 8 if action == "create" else 5, "counts_to_capacity": True})
    house = [{"type": r["decision"], "page": r["url"], "keyword": r["target_keyword"] or None, "cluster": r["cluster"], "brief_id": None, "impact": None, "effort_hours": 1.5 if r["decision"] != "merge" else 4, "into": r["merge_into"],
              "counts_to_capacity": r["decision"] == "merge"} for r in rows if r["decision"] in ("merge", "redirect", "remove")]
    cal, backlog = [], []
    qi = 0
    for mi, m in enumerate(months):
        items = []
        used = 0
        if mi == 0:
            if rewrites:
                items.append({"type": "metadata batch", "page": "%d pages" % len(rewrites), "keyword": None, "cluster": None, "brief_id": None, "impact": None, "effort_hours": round(len(rewrites) * 0.25, 1), "counts_to_capacity": False})
            if alt_rw:
                items.append({"type": "alt text batch", "page": "%d images" % len(alt_rw), "keyword": None, "cluster": None, "brief_id": None, "impact": None, "effort_hours": round(len(alt_rw) * 0.08, 1), "counts_to_capacity": False})
            for h in house:
                items.append(h)
                used += 1 if h["counts_to_capacity"] else 0
        while qi < len(queue) and used < capacity:
            items.append(queue[qi])
            qi += 1
            used += 1
        cal.append({"month": m, "items": items, "pieces": used, "capacity": capacity})
    backlog = queue[qi:]
    _ = briefed
    return {
        "inventory": inv, "pages": rows[:400], "pages_total": len(rows), "gaps": gaps[:60], "metadata": {"counts": counts, "rewrites": rewrites, "limits": {"title": [C.TITLE_MIN, C.TITLE_MAX], "description": [C.DESC_MIN, C.DESC_MAX]}, "listed": len(rewrites), "candidates": len(cand)},
        "alt": alt, "other": other, "briefs": briefs, "calendar": cal, "backlog": backlog[:60], "backlog_total": len(backlog),
        "capacity": {"content_per_month": capacity, "basis": cap_basis, "months": len(months), "slots": capacity * len(months), "queued": len(queue) + len([h for h in house if h["counts_to_capacity"]])},
        "cannibalisation": [{"keyword": c["keyword"], "impressions": c["impressions"], "urls": [u["path"] for u in c["urls"]], "keep": c.get("keep")} for c in cann[:25]],
        "ctr_curve": [{"position": k, "ctr": v} for k, v in sorted(curve.items())], "has_gsc": has_gsc, "has_ga4": has_ga4, "competitor_pages": len(comp), "taken_titles": sorted(taken)[:600],
    }


def _guess_type(ks, tp):
    t = (tp or "").lower()
    if re.search(r"/(blog|guides?|news|learn|technology)/", t):
        return "article"
    if re.search(r"/(dealers?|stores?|locations?|showrooms?|cities)/", t):
        return "location"
    intents = Counter((k.get("intent") or "") for k in ks)
    types = Counter((k.get("kw_type") or "") for k in ks)
    if types.get("location") or types.get("programmatic"):
        return "location"
    top = intents.most_common(1)[0][0] if intents else ""
    return {"informational": "article", "transactional": "service", "commercial": "category", "navigational": "other"}.get(top, "article")
