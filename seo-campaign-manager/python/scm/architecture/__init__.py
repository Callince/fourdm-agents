"""Site architecture and internal linking (Agent 14), computed from the stored crawl graph.

    architecture_audit  {pages_csv, gsc_csv, portfolio[], clusters[], seeds{}, brand_terms[], priority_pages[], start_url, depth}

Internal authority is PageRank by numpy power iteration over the internal link graph (networkx is not installed).
"""
import re
from collections import Counter, defaultdict
from urllib.parse import urlparse


def pagerank(n, edges, damping=0.85, iters=200, tol=1e-10):
    """Power iteration. `edges` = iterable of (src, dst) index pairs (duplicates ignored). Dangling pages spread
    their rank evenly. → numpy array summing to 1."""
    import numpy as np
    if n == 0:
        return np.zeros(0)
    e = sorted(set((int(a), int(b)) for a, b in edges if a != b))
    r = np.full(n, 1.0 / n)
    if not e:
        return r
    src = np.array([a for a, _ in e])
    dst = np.array([b for _, b in e])
    out = np.bincount(src, minlength=n).astype(float)
    dangling = out == 0
    for _ in range(iters):
        new = np.zeros(n)
        np.add.at(new, dst, r[src] / out[src])
        new = (1 - damping) / n + damping * (new + r[dangling].sum() / n)
        if np.abs(new - r).sum() < tol:
            r = new
            break
        r = new
    return r / r.sum()


def _audit(inp):
    from scm.util import log, safe_div
    from scm.sitecrawl.load import load_pages, norm_path
    from scm.sitecrawl.firstparty import load_gsc, page_stats, cannibalisation, toks

    pages = load_pages(inp.get("pages_csv"), keep=bool(inp.get("keep_csv")))
    brand_terms = inp.get("brand_terms") or []
    gsc = load_gsc(inp.get("gsc_csv"), brand_terms)
    has_gsc = not gsc.empty
    portfolio = [k for k in (inp.get("portfolio") or []) if isinstance(k, dict) and k.get("keyword")]
    deep_mode = (inp.get("depth") or "standard") == "deep"
    own = [p for p in pages if p["is_own"]]
    ok = [p for p in own if p["status"] == 200 and not p["facts"].get("non_html")]
    idx = [p for p in ok if p["indexable"]]
    by_path = {norm_path(p["url"]): p for p in ok}
    redirects = {norm_path(p["url"]): norm_path(p["redirect_to"]) for p in own if p["redirect_to"]}
    stats = page_stats(gsc)
    log("architecture: %d pages in the link graph, %d redirects, Search Console %s, portfolio %d keywords" % (len(ok), len(redirects), "joined" if has_gsc else "not available", len(portfolio)))

    def final(path):
        seen = set()
        while path in redirects and path not in seen:
            seen.add(path)
            path = redirects[path]
        return path

    # ── graph + PageRank
    nodes = sorted(by_path)
    ix = {p: i for i, p in enumerate(nodes)}
    edges, linked_from, anchors_in = [], defaultdict(set), defaultdict(Counter)
    for p in ok:
        s = norm_path(p["url"])
        for l in p["links"]:
            t = final(norm_path(l["to"]))
            if t in ix and t != s:
                linked_from[t].add(s)
                if l.get("anchor"):
                    anchors_in[t][l["anchor"].strip().lower()] += 1
                if not l.get("nofollow"):
                    edges.append((ix[s], ix[t]))
    pr = pagerank(len(nodes), edges)
    mx = float(pr.max()) if len(nodes) else 0.0
    rank = {p: (round(100 * float(pr[i]) / mx, 1) if mx else None) for p, i in ix.items()}

    # ── targets, clusters, anchors
    target = defaultdict(list)
    for k in portfolio:
        if k.get("target_page"):
            target[final(norm_path(k["target_page"]))].append(k)
    kw_cluster = {k["keyword"].lower(): k.get("cluster") or "" for k in portfolio}
    seeds = {n: list(v)[:12] for n, v in (inp.get("seeds") or {}).items() if v}
    for k in portfolio:
        if k.get("cluster"):
            seeds.setdefault(k["cluster"], [])
            if len(seeds[k["cluster"]]) < 12:
                seeds[k["cluster"]].append(k["keyword"])
    need = sorted(set(q["query"] for st in stats.values() for q in st["queries"][:5] if q["query"] and not q["brand"] and q["query"] not in kw_cluster))
    if need:
        try:
            from scm.cluster import cluster_keywords
            kw_cluster.update(cluster_keywords(need[:4000], seeds=seeds or None, brand_terms=brand_terms))
        except Exception as e:
            log("architecture: keyword clustering skipped (%s)" % type(e).__name__)

    def cluster_of(path):
        if target.get(path):
            return Counter(k.get("cluster") or "" for k in target[path]).most_common(1)[0][0]
        st = stats.get(path)
        w = Counter()
        for q in (st["queries"] if st else []):
            c = kw_cluster.get(q["query"])
            if c and not q["brand"]:
                w[c] += q["impressions"]
        return w.most_common(1)[0][0] if w else ""

    def anchor_for(path):
        ks = sorted(target.get(path) or [], key=lambda k: -(k.get("volume") or 0))
        ks = [k for k in ks if "near me" not in k["keyword"]] or ks
        if ks:
            return ks[0]["keyword"]
        st = stats.get(path)
        nb = [q for q in (st["queries"] if st else []) if not q["brand"] and "near me" not in q["query"]]
        if nb:
            return nb[0]["query"]
        p = by_path.get(path)
        return (p["h1"] or p["title"].split("|")[0].strip()).lower() if p else ""

    page_cluster = {p: cluster_of(p) for p in nodes}
    _by_content(page_cluster, by_path, seeds, brand_terms, log)
    start = final(norm_path(inp.get("start_url") or "/"))
    prio = set(final(norm_path(u)) for u in inp.get("priority_pages") or [])
    target_paths = [p for p in nodes if p in target or p in prio]

    def url(path):
        return by_path[path]["url"] if path in by_path else path

    # ── depth
    dcount = Counter("unreachable by links" if p["depth"] is None else str(p["depth"]) for p in idx)
    depth = [{"depth": d, "pages": n} for d, n in sorted(dcount.items(), key=lambda kv: (kv[0] == "unreachable by links", int(kv[0]) if kv[0].isdigit() else 99))]
    deep_targets = []
    for p in target_paths:
        pg = by_path[p]
        if pg["depth"] is None or pg["depth"] >= 3:
            deep_targets.append({"url": pg["url"], "depth": pg["depth"], "inlinks": pg["inlinks"], "internal_rank": rank.get(p), "cluster": page_cluster.get(p) or "", "keyword": anchor_for(p),
                                 "why": ("No internal link reaches it" if pg["depth"] is None else "%d clicks from the home page" % pg["depth"]) + (" — it is a priority page in the brief" if p in prio else " — it is the target page for %d portfolio keyword(s)" % len(target.get(p) or []))})
    deep_targets.sort(key=lambda x: (-(x["depth"] if x["depth"] is not None else 99), x["url"]))
    targets = [{"url": by_path[p]["url"], "depth": by_path[p]["depth"], "inlinks": by_path[p]["inlinks"], "internal_rank": rank.get(p), "cluster": page_cluster.get(p) or "", "keywords": len(target.get(p) or []), "priority_page": p in prio}
               for p in sorted(target_paths, key=lambda p: -(rank.get(p) or 0))]

    # ── authority
    order = sorted(nodes, key=lambda p: -(rank.get(p) or 0))
    keep = order[:30] + [p for p in target_paths if p not in order[:30]]
    authority = [{"url": by_path[p]["url"], "internal_rank": rank.get(p), "pagerank": float(pr[ix[p]]), "inlinks": by_path[p]["inlinks"], "depth": by_path[p]["depth"], "page_type": by_path[p]["page_type"],
                  "is_target": p in target or p in prio, "cluster": page_cluster.get(p) or ""} for p in keep]

    links, seen_links, src_load = [], set(), Counter()

    def add_link(src, dst, why, prio_n):
        if src == dst or src not in by_path or dst not in by_path or (src, dst) in seen_links:
            return False
        if src in linked_from.get(dst, ()):
            return False
        if not by_path[src]["indexable"]:
            return False
        seen_links.add((src, dst))
        links.append({"from": by_path[src]["url"], "to": by_path[dst]["url"], "anchor": anchor_for(dst), "why": why, "priority": prio_n, "to_cluster": page_cluster.get(dst) or ""})
        return True

    def parent_of(path):
        segs = [s for s in path.split("/") if s]
        while segs:
            segs = segs[:-1]
            cand = "/" + "/".join(segs) if segs else "/"
            if cand in by_path and by_path[cand]["indexable"]:
                return cand
        return None

    def sources_for(dst, n=3):
        """Best pages to link from: the parent section, then same-cluster pages, then pages whose copy already
        mentions the topic — strongest internal authority first."""
        out = []
        par = parent_of(dst)
        if par and par != start:
            out.append((par, "its parent section"))
        leaf = dst.rstrip("/").split("/")[-1]
        if leaf and dst.count("/") >= 2:
            for s in order:
                if s != dst and s.rstrip("/").split("/")[-1] == leaf and by_path[s]["indexable"]:
                    out.append((s, "the sibling page for the same place or variant (%s)" % leaf))
        cl = page_cluster.get(dst)
        if cl:
            for s in order:
                if s != dst and page_cluster.get(s) == cl and by_path[s]["indexable"]:
                    out.append((s, "same topic cluster (%s)" % cl))
        a = toks(anchor_for(dst))
        if a:
            for s in order[:200]:
                pg = by_path[s]
                if s != dst and pg["indexable"] and len(a & toks(pg["text_excerpt"] + " " + " ".join(h["text"] for h in pg["headings"]))) >= max(2, int(0.7 * len(a))):
                    out.append((s, "its copy already covers this topic"))
        if par == start or not out:
            out.append((start, "the home page"))
        res, used = [], set()
        for s, why in out:
            if s not in used and s not in linked_from.get(dst, ()) and s != dst and (src_load[s] < 8 or why.startswith(("its parent", "the home"))):
                used.add(s)
                src_load[s] += 1
                res.append((s, why))
            if len(res) >= n:
                break
        return res

    # ── orphans
    orphans = []
    for p in ok:
        if p["facts"].get("orphan"):
            path = norm_path(p["url"])
            src = sources_for(path, 2)
            orphans.append({"url": p["url"], "page_type": p["page_type"], "cluster": page_cluster.get(path) or "", "indexable": p["indexable"], "in_sitemap": bool(p["facts"].get("in_sitemap")), "words": p["word_count"],
                            "clicks": (stats.get(path) or {}).get("clicks") if has_gsc else None, "link_from": [by_path[s]["url"] for s, _w in src]})
            for s, why in src:
                add_link(s, path, "Orphan page: no internal link points to it. Link from %s." % why, 1)

    # ── cannibalisation
    cann_out = []
    for c in (cannibalisation(gsc, known_paths=set(nodes)) if has_gsc else [])[: (60 if deep_mode else 25)]:
        us = c["urls"]
        chosen = next((u for u in us if any(k["keyword"].lower() == c["keyword"] for k in target.get(u["path"], []))), None) or next((u for u in us if target.get(u["path"])), None)
        keeper = chosen or us[0]
        others = [u for u in us if u is not keeper]
        kp = by_path[keeper["path"]]
        decisions = []
        for u in others:
            op = by_path[u["path"]]
            yrs = op["facts"].get("years_mentioned") or []
            import datetime
            stale = bool(yrs) and max(yrs) < datetime.date.today().year - 1
            if target.get(u["path"]) or op["page_type"] != kp["page_type"] and op["page_type"] in ("product", "category", "service", "location", "home"):
                dec, why = "differentiate", "%s is a %s page with its own job. Remove “%s” from its title and H1, point it at its own keyword, and link it to %s with the anchor “%s”." % (u["path"], op["page_type"] or "different", c["keyword"], keeper["path"], c["keyword"])
            elif stale or (op["word_count"] or 0) < 300:
                dec, why = "redirect", "%s is %s; move anything still correct into %s and 301 it there." % (u["path"], "out of date (latest year on the page: %s)" % max(yrs) if stale else "thin (%d words)" % (op["word_count"] or 0), keeper["path"])
            else:
                dec, why = "merge", "Both pages answer the same search. Fold the unique sections of %s into %s, then 301 it." % (u["path"], keeper["path"])
            decisions.append({"url": op["url"], "decision": dec, "why": why, "clicks": u["clicks"], "impressions": u["impressions"], "position": u["position"]})
        main = Counter(d["decision"] for d in decisions).most_common(1)[0][0]
        cann_out.append({"keyword": c["keyword"], "impressions": c["impressions"], "clicks": c["clicks"], "urls": [by_path[u["path"]]["url"] for u in us], "decision": main, "keep": kp["url"],
                         "keep_why": "the keyword agent's target page for this keyword" if chosen else "the page with the most clicks for it (%d in 90 days)" % keeper["clicks"],
                         "others": decisions, "detail": [{"url": by_path[u["path"]]["url"], "clicks": u["clicks"], "impressions": u["impressions"], "position": u["position"], "share": u["share"]} for u in us], "basis": "observed"})

    # ── hubs
    cl_vol = Counter()
    for k in portfolio:
        if k.get("cluster"):
            cl_vol[k["cluster"]] += k.get("exp_clicks") or k.get("volume") or 1
    if not cl_vol:
        for p, st in stats.items():
            if page_cluster.get(p):
                cl_vol[page_cluster[p]] += st["nb_impressions"]
    given = {c.get("cluster"): c for c in (inp.get("clusters") or []) if isinstance(c, dict) and c.get("cluster")}
    hubs = []
    for cl, _v in cl_vol.most_common(20 if deep_mode else 10):
        if not cl or cl == "brand":
            continue
        members = [p for p in nodes if page_cluster.get(p) == cl and by_path[p]["indexable"]]
        tp = given.get(cl, {}).get("target_page")
        tp = final(norm_path(tp)) if tp else None
        ks = [k for k in portfolio if (k.get("cluster") or "") == cl]
        if tp not in by_path:
            cnt = Counter(final(norm_path(k["target_page"])) for k in ks if k.get("target_page") and final(norm_path(k["target_page"])) in by_path)
            tp = cnt.most_common(1)[0][0] if cnt else (sorted(members, key=lambda p: -(rank.get(p) or 0))[0] if members else None)
        create = sorted(set((k.get("target_page") or "") for k in ks if k.get("page_action") == "create" or (k.get("target_page") and final(norm_path(k["target_page"])) not in by_path)))
        sup = [p for p in members if p != tp]
        missing, lm = [], []
        if tp:
            for s in sup:
                if tp in by_path and s in by_path:
                    if tp not in linked_from.get(s, ()):
                        missing.append("pillar does not link to %s" % s)
                        lm.append((tp, s))
                    if s not in linked_from.get(tp, ()):
                        missing.append("%s does not link back to the pillar" % s)
                        lm.append((s, tp))
        for u in create[:8]:
            n_k = len([k for k in ks if (k.get("target_page") or "") == u])
            missing.append("no page yet for %d keyword(s)%s" % (n_k, " — to be created at %s" % u if u else ""))
        for a, b in lm:
            add_link(a, b, "Topic hub “%s”: %s." % (cl, "the pillar should link down to each supporting page" if a == tp else "each supporting page should link up to the pillar with the cluster's head term"), 2)
        hubs.append({"cluster": cl, "pillar": url(tp) if tp else None, "pillar_exists": bool(tp), "pillar_rank": rank.get(tp) if tp else None, "pillar_depth": by_path[tp]["depth"] if tp else None,
                     "supporting": [url(s) for s in sup], "missing": missing, "pages_to_create": [u for u in create if u][:8], "keywords": len(ks) or None,
                     "links_missing": len(lm), "note": None if tp else "No crawled page covers this cluster — the pillar itself has to be created."})

    # ── deep targets and weak targets get links from stronger pages
    for t in deep_targets:
        path = norm_path(t["url"])
        for s, why in sources_for(path, 3):
            if by_path[s]["depth"] is not None and (t["depth"] is None or by_path[s]["depth"] < t["depth"] - 1):
                add_link(s, path, "Target page sits %s. Link from %s (%d click(s) from home) to bring it closer." % ("outside the link graph" if t["depth"] is None else "%d clicks deep" % t["depth"], why, by_path[s]["depth"]), 1)
    med = sorted(rank.get(p) or 0 for p in nodes)[len(nodes) // 2] if nodes else 0
    for p in target_paths:
        if (rank.get(p) or 0) < med and p != start:
            for s, why in sources_for(p, 2):
                add_link(s, p, "Target page has less internal authority than the median page (internal rank %s against %s). Link from %s." % (rank.get(p), med, why), 3)
    # links that point at redirects → repoint
    fix_links = []
    seen_fix = Counter()
    for p in ok:
        for r in p["facts"].get("redirect_out") or []:
            seen_fix[(r["to"], r["final"], r.get("anchor") or "")] += 1
    for (to, fin, anc), n in seen_fix.most_common(40):
        fix_links.append({"link_to_now": to, "change_to": fin, "anchor": anc, "pages": n, "where": "shared navigation / footer — one template edit" if n >= 0.6 * max(1, len(ok)) else "%d page(s)" % n})
    links.sort(key=lambda l: (l["priority"], l["to"], l["from"]))
    cap = 400 if deep_mode else 150

    # ── redirect map
    redirs = []
    for p in own:
        ch = p["facts"].get("chain") or []
        if len(ch) >= 3 and norm_path(p["url"]) not in set(redirects.values()):
            redirs.append({"from": p["url"], "to": ch[-1], "why": "Redirect chain of %d hops (%s) — point the first URL straight at the final one with a single 301." % (len(ch) - 1, " → ".join(urlparse(u).path or "/" for u in ch)), "status_now": p["status"], "kind": "chain"})
    live = [(p, toks(urlparse(by_path[p]["url"]).path.replace("/", " ").replace("-", " ")) | toks(by_path[p]["h1"])) for p in nodes if by_path[p]["indexable"]]
    for p in own:
        if 400 <= (p["status"] or 0) < 500 and (p["inlinks"] or 0) > 0:
            t = toks(urlparse(p["url"]).path.replace("/", " ").replace("-", " "))
            best, score = None, 0.0
            for lp, lt in live:
                j = safe_div(len(t & lt), len(t | lt)) or 0
                par = parent_of(norm_path(p["url"]))
                j += 0.15 if lp == par else 0
                if j > score:
                    best, score = lp, j
            if best and score >= 0.3:
                redirs.append({"from": p["url"], "to": by_path[best]["url"], "why": "Returns HTTP %s and %d internal link(s) point to it. Closest live page by URL and heading; confirm it is the right destination, or restore the page." % (p["status"], p["inlinks"]), "status_now": p["status"], "kind": "broken"})
            else:
                redirs.append({"from": p["url"], "to": None, "why": "Returns HTTP %s with %d internal link(s) and no close live page — restore the page or remove the links." % (p["status"], p["inlinks"]), "status_now": p["status"], "kind": "broken"})
    for c in cann_out:
        for o in c["others"]:
            if o["decision"] in ("merge", "redirect"):
                redirs.append({"from": o["url"], "to": c["keep"], "why": "Cannibalisation on “%s”: %s after the content is consolidated." % (c["keyword"], o["decision"]), "status_now": 200, "kind": "cannibalisation"})
    merged = {}
    for r in redirs:
        k = (r["from"], r["to"])
        if k in merged:
            if r["why"] not in merged[k]["why"]:
                merged[k]["why"] += " Also: " + r["why"]
        else:
            merged[k] = r
    redirs = list(merged.values())
    url_issues = []
    upper = [p["url"] for p in idx if re.search(r"[A-Z]", urlparse(p["url"]).path)]
    under = [p["url"] for p in idx if "_" in urlparse(p["url"]).path]
    longu = [p["url"] for p in idx if len(urlparse(p["url"]).path) > 100]
    deepu = [p["url"] for p in idx if len([s for s in urlparse(p["url"]).path.split("/") if s]) > 4]
    for lst, issue, fix in ((upper, "Upper-case letters in the path", "Use lower-case paths and 301 the upper-case form."), (under, "Underscores in the path", "Use hyphens between words and 301 the old URL."),
                            (longu, "Paths over 100 characters", "Shorten to the keyword-bearing words; 301 the old URL."), (deepu, "More than four folder levels", "Flatten the folder structure where the folders carry no meaning.")):
        if lst:
            url_issues.append({"issue": issue, "pages": len(lst), "sample_urls": lst[:6], "fix": fix})
    for u in (upper + under)[:40]:
        pu = urlparse(u)
        new = "%s://%s%s" % (pu.scheme, pu.netloc, pu.path.lower().replace("_", "-"))
        if new != u:
            redirs.append({"from": u, "to": new, "why": "URL clean-up (lower-case, hyphens). Change the URL, add this 301, and update internal links and the sitemap in the same release.", "status_now": 200, "kind": "url change"})
    nav = Counter()
    for p in ok:
        for l in p["links"]:
            if l.get("nav"):
                nav[final(norm_path(l["to"]))] += 1
    navset = [(p, n) for p, n in nav.most_common(40) if n >= 0.6 * max(1, len(ok))]
    nav_paths = set(p for p, _n in navset)
    navigation = {"links": [{"url": url(p), "pages": n, "is_target": p in target or p in prio, "internal_rank": rank.get(p)} for p, n in navset],
                  "targets_not_in_nav": [by_path[p]["url"] for p in target_paths if p not in nav_paths and p != start][:20],
                  "redirects_in_nav": [f for f in fix_links if f["where"].startswith("shared")],
                  "breadcrumbs": {"pages_with": len([p for p in idx if p["facts"].get("breadcrumb")]), "pages": len(idx)}}
    return {
        "depth": depth, "deep_targets": deep_targets[:60], "targets": targets[:120], "orphans": orphans[:150], "authority": authority, "cannibalisation": cann_out, "hubs": hubs,
        "internal_links": links[:cap], "internal_links_total": len(links), "fix_links": fix_links, "redirects": redirs[:200], "navigation": navigation, "url_structure": url_issues,
        "graph": {"pages": len(nodes), "links": len(set(edges)), "avg_inlinks": safe_div(len(set(edges)), len(nodes)), "max_depth": max([p["depth"] for p in ok if p["depth"] is not None] or [0]),
                  "indexable": len(idx), "method": "PageRank, damping 0.85, numpy power iteration over followed internal links; redirects resolved to their final URL"},
        "has_gsc": has_gsc, "has_portfolio": bool(portfolio),
    }


def _by_content(page_cluster, by_path, seeds, brand_terms, log):
    """Pages with no Search Console or portfolio cluster join a cluster by their heading, when it is close enough to
    that cluster's keywords (same clustering function as every other agent)."""
    todo = {}
    for p, c in page_cluster.items():
        pg = by_path[p]
        if not c and pg["page_type"] in ("article", "product", "category", "service", "faq", "location") and (pg["h1"] or pg["title"]):
            todo[(pg["h1"] or pg["title"].split("|")[0]).strip().lower()] = p
    if not todo or not seeds:
        return
    try:
        from scm.cluster import cluster_keywords
        got = cluster_keywords(list(todo), seeds=seeds, brand_terms=brand_terms)
    except Exception as e:
        log("architecture: content clustering skipped (%s)" % type(e).__name__)
        return
    for text, p in todo.items():
        c = got.get(text)
        if c in seeds:
            page_cluster[p] = c


COMMANDS = {"architecture_audit": _audit}
