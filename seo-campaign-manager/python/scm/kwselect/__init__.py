"""Keyword selection (Agent 6): candidate universe -> dedupe -> cluster -> score -> mix across the ten keyword types ->
one page per keyword -> tracked list. Every figure is computed here; the model only words the reasoning."""
import json, math, re
from scm.util import log, safe_div
from scm.kwselect.common import read_csv, make_ctr, is_brand, city_of, intent_of, assign_clusters, slugify, r, QUESTION, CITATION, LOCAL
from scm.kwselect import demo as _demo

TYPES = ["category", "secondary", "long_tail", "ai", "location", "citation", "meta", "programmatic", "brand", "striking"]
ROLE = {"category": "long-term authority and scale; slow to win", "secondary": "steady traffic and topical depth", "long_tail": "fast wins and high conversion",
        "ai": "citations and mentions in AI answers", "location": "local pack and location pages", "citation": "being named by directories, comparison and best-of pages",
        "meta": "terms carried in titles, descriptions, headings, URLs and alt text", "programmatic": "scale through templated pages", "brand": "protecting existing brand traffic",
        "striking": "the quickest gains inside the period"}
MIX = {  # starting shares by period length; adjusted for the objective below and then normalised
    "short": {"striking": .28, "long_tail": .20, "location": .14, "brand": .08, "programmatic": .06, "secondary": .08, "ai": .06, "citation": .04, "meta": .04, "category": .02},
    "medium": {"striking": .22, "long_tail": .16, "location": .12, "secondary": .12, "ai": .08, "brand": .07, "programmatic": .07, "citation": .05, "meta": .05, "category": .06},
    "long": {"striking": .15, "long_tail": .13, "secondary": .16, "category": .12, "location": .10, "ai": .09, "programmatic": .09, "citation": .06, "meta": .05, "brand": .05},
}
INTENT_W = {"transactional": 1.0, "commercial": 0.8, "navigational": 0.6, "informational": 0.45}
STOP = set("a an the of in on for to and or is are with my at by from".split())


def _nn(v):
    """None for None / NaN (pandas turns None into NaN inside a float column)."""
    try:
        return None if v is None or (isinstance(v, float) and math.isnan(v)) else v
    except TypeError:
        return v


def norm_key(k):
    """Near-duplicate key: lower-case, punctuation dropped, stop words dropped, simple plurals folded, word order ignored."""
    toks = [t for t in re.findall(r"[a-z0-9]+", (k or "").lower()) if t not in STOP]
    toks = [t[:-1] if len(t) > 3 and t.endswith("s") and not t.endswith("ss") else t for t in toks]
    return " ".join(sorted(toks))


def mix_shares(months, objective_text, scope):
    bucket = "short" if months <= 3 else ("medium" if months <= 6 else "long")
    sh = dict(MIX[bucket])
    notes = []
    t = (objective_text or "").lower()
    if re.search(r"lead|enquir|inquir|sale|revenue|conversion|booking|test ride|order", t):
        sh["long_tail"] += .04; sh["location"] += .03; sh["striking"] += .02; sh["category"] = max(.02, sh["category"] - .04); sh["secondary"] = max(.04, sh["secondary"] - .03)
        notes.append("the objective is about enquiries / sales, so high-intent long-tail, location and striking-distance terms are weighted up and head terms down")
    if re.search(r"share of voice|awareness|visibility|traffic|sessions|clicks|reach", t):
        sh["secondary"] += .03; sh["category"] += .02
        notes.append("the objective also asks for traffic / visibility, so secondary and category terms keep a place")
    if scope and "local" not in scope:
        sh["location"] = max(.04, sh["location"] - .06)
        notes.append("location SEO is outside the selected scope, so location terms are kept to a minimum")
    if scope and "ai" not in scope:
        sh["ai"] = max(.03, sh["ai"] - .03)
    if scope and "programmatic" in scope:
        sh["programmatic"] += .04
    tot = sum(sh.values())
    return {k: v / tot for k, v in sh.items()}, bucket, notes


def build(inp):
    import numpy as np, pandas as pd
    from scm import winprob
    brand_terms = inp.get("brand_terms") or []
    cities = inp.get("cities") or []
    months_list = inp.get("months") or []
    months = max(1, len(months_list) or int(inp.get("period_months") or 6))
    horizon = int(inp.get("horizon_days") or months * 30)
    brand_domain = (inp.get("brand_domain") or "").lower()
    base_url = (inp.get("brand_url") or ("https://" + brand_domain)).rstrip("/")
    gsc_days = max(1, int(inp.get("gsc_days") or 90))
    ctr, ctr_basis, ctr_note = make_ctr(inp.get("ctr_curve"))
    cvr = inp.get("cvr")
    cvr = float(cvr) if isinstance(cvr, (int, float)) and math.isfinite(cvr) and cvr > 0 else None
    negative = [n.lower() for n in inp.get("negative_terms") or [] if n]

    gsc = read_csv(inp.get("gsc_path"))
    dk = read_csv(inp.get("dk_path"))
    met = read_csv(inp.get("metrics_path"))
    hist = read_csv(inp.get("history_path"))
    sources = {}

    def add(k, src):
        k = re.sub(r"\s+", " ", str(k or "").strip().lower())
        if k and len(k) <= 120:
            sources.setdefault(k, set()).add(src)

    # ── 1. candidate universe ──
    own = {}
    if not gsc.empty:
        gsc["query"] = gsc["query"].astype(str).str.strip().str.lower()
        for c in ("clicks", "impressions", "position"):
            gsc[c] = pd.to_numeric(gsc[c], errors="coerce").fillna(0)
        gsc["w"] = gsc["position"] * gsc["impressions"]
        q = gsc.groupby("query").agg(clicks=("clicks", "sum"), impressions=("impressions", "sum"), w=("w", "sum"))
        q["position"] = q["w"] / q["impressions"].replace(0, np.nan)
        top_page = gsc.sort_values(["clicks", "impressions"], ascending=False).drop_duplicates("query").set_index("query")["page"]
        npages = gsc[gsc["impressions"] > 0].groupby("query")["page"].nunique()
        for k, x in q.iterrows():
            if k and k != "nan":
                own[k] = {"clicks": float(x["clicks"]), "impressions": float(x["impressions"]), "position": float(x["position"]) if np.isfinite(x["position"]) else None,
                          "page": str(top_page.get(k) or ""), "pages": int(npages.get(k) or 0)}
                add(k, "gsc")
    comp = {}
    brand_dk = {}
    if not dk.empty:
        dk["keyword"] = dk["keyword"].astype(str).str.strip().str.lower()
        dk["domain"] = dk["domain"].astype(str).str.lower()
        dk["position"] = pd.to_numeric(dk["position"], errors="coerce")
        for x in dk.itertuples():
            if x.domain == brand_domain or str(getattr(x, "is_brand", "")).lower() in ("true", "t", "1"):
                if pd.notna(x.position):
                    brand_dk[x.keyword] = {"position": float(x.position), "url": str(x.url) if isinstance(x.url, str) else ""}
            elif pd.notna(x.position):
                c = comp.setdefault(x.keyword, {"top10": 0, "best": None, "best_domain": None})
                if x.position <= 10:
                    c["top10"] += 1
                if c["best"] is None or x.position < c["best"]:
                    c["best"], c["best_domain"] = float(x.position), x.domain
        for k, c in comp.items():
            if c["best"] is not None and c["best"] <= 20 and k not in own and k not in brand_dk:
                add(k, "competitor gap")
        for k in brand_dk:
            add(k, "rankings")
    metrics = {}
    if not met.empty:
        met["keyword"] = met["keyword"].astype(str).str.strip().str.lower()
        pref = {"dataforseo": 0, "ahrefs": 1, "demo": 2, "gsc": 3}
        met["_p"] = met["source"].map(lambda s: pref.get(str(s), 9))
        for x in met.sort_values("_p").itertuples():
            m = metrics.setdefault(x.keyword, {"by_source": {}})
            vol = float(x.volume) if pd.notna(x.volume) else None
            if vol is not None:
                m["by_source"][str(x.source)] = vol
            for f in ("volume", "difficulty", "cpc"):
                v = getattr(x, f, None)
                if m.get(f) is None and pd.notna(v):
                    m[f] = float(v)
                    if f == "volume":
                        m["volume_source"] = str(x.source)
            if not m.get("intent") and isinstance(getattr(x, "intent", None), str):
                m["intent"] = x.intent
            if m.get("features") is None and isinstance(getattr(x, "serp_features", None), str):
                try:
                    m["features"] = json.loads(x.serp_features)
                except ValueError:
                    pass
            ao = getattr(x, "ai_overview", None)
            if m.get("ai_overview") is None and pd.notna(ao):
                m["ai_overview"] = str(ao).lower() in ("true", "t", "1")
            if str(x.source) != "gsc":
                add(x.keyword, "keyword tool")
    for k in inp.get("seed_keywords") or []:
        add(k, "seed")
    for k in inp.get("named_keywords") or []:
        add(k, "named in the brief")
    for k in inp.get("gap_keywords") or []:
        add(k, "competitor gap")

    # The relevance gate comes first: a keyword with no direct link to the brand, its category or its product lines
    # is left out whatever its search volume — it is never scored, clustered, mapped to a page or tracked.
    from scm import relevance
    gate = relevance.active()
    off_topic = 0
    for k in list(sources):
        v, why = gate.judge(k)
        if v not in relevance.VERDICTS_KEPT:
            off_topic += 1
            del sources[k]
            own.pop(k, None)
    if off_topic:
        log("relevance gate: %d candidate keywords have no direct link to the brand's category or product lines - left out (search volume is not a reason to keep one)" % off_topic)
    own = {k: o for k, o in own.items() if gate.keep(k)}

    def demand(k):
        m = metrics.get(k) or {}
        if m.get("volume") is not None:
            return m["volume"]
        o = own.get(k)
        return o["impressions"] / gsc_days * 30.0 if o and o["impressions"] else 0.0
    # heads for expansions: the largest non-brand, non-city, short buying terms
    heads = sorted([k for k in sources if not is_brand(k, brand_terms) and not city_of(k, cities) and not LOCAL.search(k) and not QUESTION.match(k) and len(k.split()) <= 3 and demand(k) > 0],
                   key=lambda k: -demand(k))[:4]
    generated = {}
    for hk in heads:
        for c in cities[:12]:
            for pat in ("%s in %s", "%s showroom in %s", "%s price in %s"):
                if pat != "%s in %s" and any(w in hk for w in pat.split(" ")[1:2]):
                    continue
                kk = pat % (hk, c.lower())
                generated[kk] = "pattern"
        for pat in ("which %s is best", "how much does %s cost", "is %s worth buying"):
            generated[pat % hk] = "question"
    for k, src in generated.items():
        add(k, "city pattern" if src == "pattern" else "AI-style question")
    for k in list(sources):
        if QUESTION.match(k):
            sources[k].add("AI-style question") if "AI-style question" not in sources[k] and "gsc" not in sources[k] else None
    log("candidate universe: %d keywords (%d from Search Console, %d competitor gaps, %d from keyword tools, %d city-pattern and question expansions)"
        % (len(sources), len(own), sum(1 for s in sources.values() if "competitor gap" in s), sum(1 for s in sources.values() if "keyword tool" in s), len(generated)))

    # ── 2. exclusions and near-duplicates ──
    excluded = []
    rows = []
    for k, src in sources.items():
        if any(re.search(r"(^|[^a-z0-9])%s([^a-z0-9]|$)" % re.escape(n), k) for n in negative):
            excluded.append({"keyword": k, "why": "contains a term the brief says the brand must not be associated with"})
            continue
        o, m, c, b = own.get(k) or {}, metrics.get(k) or {}, comp.get(k) or {}, brand_dk.get(k) or {}
        pos = o.get("position") if o.get("position") else b.get("position")
        rows.append({"keyword": k, "sources": sorted(src), "volume": m.get("volume"), "volume_source": m.get("volume_source"), "volume_by_source": m.get("by_source") or {},
                     "difficulty": m.get("difficulty"), "cpc": m.get("cpc"),
                     "intent": intent_of(k, brand_terms, m.get("intent")), "position": pos, "position_source": "gsc" if o.get("position") else ("rank tracker" if b else None),
                     "clicks": o.get("clicks"), "impressions": o.get("impressions"), "page": o.get("page") or b.get("url") or "", "pages": o.get("pages") or 0,
                     "comp_top10": c.get("top10") if comp else None, "best_comp": c.get("best"), "best_comp_domain": c.get("best_domain"),
                     "features": m.get("features") or [], "ai_overview": m.get("ai_overview"), "demand": demand(k), "is_brand": is_brand(k, brand_terms), "city": city_of(k, cities)})
    df = pd.DataFrame(rows)
    if df.empty:
        return {"has_data": False, "portfolio": [], "mix": [], "clusters": [], "excluded": excluded, "tracked_list": [], "tracked": 0, "universe": 0, "off_topic": off_topic,
                "model": {"status": "insufficient_data", "metrics": {}, "need": "no keywords to score"}, "note": "no candidate keywords: no Search Console queries, no keyword-tool data and no seed keywords"}
    df["nk"] = df["keyword"].map(norm_key)
    df = df.sort_values(["demand", "impressions"], ascending=False, na_position="last")
    keep = df.drop_duplicates("nk", keep="first")
    dup = df[~df.index.isin(keep.index)]
    rep = keep.set_index("nk")["keyword"]
    for x in dup.itertuples():
        excluded.append({"keyword": x.keyword, "why": "near-duplicate of \"%s\" (same words) - one page serves both" % rep.get(x.nk)})
    df = keep.reset_index(drop=True)
    universe = len(df)

    # ── 3. clusters (same names as the past-performance agent) ──
    stored = {}
    if not dk.empty and "cluster" in dk:
        stored = {x.keyword: x.cluster for x in dk.itertuples() if isinstance(x.cluster, str) and x.cluster}
    cl = assign_clusters(df["keyword"].tolist(), inp.get("seeds"), stored, brand_terms)
    df["cluster"] = df["keyword"].map(cl).fillna("other")

    # ── 4. win probability: trained on the brand's own ranking history, else the stated rule ──
    meta = {x.keyword: {"difficulty": x.difficulty, "volume": x.volume if x.volume is not None and not (isinstance(x.volume, float) and math.isnan(x.volume)) else None, "comp_top10": x.comp_top10} for x in df.itertuples()}
    for k, m in metrics.items():
        meta.setdefault(k, {"difficulty": m.get("difficulty"), "volume": m.get("volume"), "comp_top10": (comp.get(k) or {}).get("top10") if comp else None})
    recent = {}
    if not hist.empty:
        hist["position"] = pd.to_numeric(hist["position"], errors="coerce")
        hist["date"] = pd.to_datetime(hist["date"], errors="coerce")
        hist = hist.dropna(subset=["date", "position"])
        hist["keyword"] = hist["keyword"].astype(str).str.strip().str.lower()
        if not hist.empty:
            end = hist["date"].max()
            last = hist[hist["date"] > end - pd.Timedelta(days=28)]
            a = last[last["date"] > end - pd.Timedelta(days=7)].groupby("keyword")["position"].mean()
            b = last[last["date"] <= end - pd.Timedelta(days=21)].groupby("keyword")["position"].mean()
            sd = last.groupby("keyword")["position"].std()
            for k in a.index:
                recent[k] = {"slope_28": float(a[k] - b[k]) if k in b.index else 0.0, "vol_28": float(sd.get(k)) if pd.notna(sd.get(k)) else 0.0}
    model = winprob.train({"rows": hist[["keyword", "date", "position"]].values.tolist() if not hist.empty else [], "meta": meta, "horizon_days": horizon,
                           "model_path": inp.get("model_path"), "brand_terms": brand_terms})
    fitted = model.pop("_fitted", None)
    prow = []
    for x in df.itertuples():
        d = x.difficulty if x.difficulty is not None and not (isinstance(x.difficulty, float) and math.isnan(x.difficulty)) else None
        v = x.volume if x.volume is not None and not (isinstance(x.volume, float) and math.isnan(x.volume)) else None
        p = x.position if x.position is not None and not (isinstance(x.position, float) and math.isnan(x.position)) else None
        prow.append(dict({"keyword": x.keyword, "position": p, "difficulty": d, "volume": v, "comp_top10": x.comp_top10 if x.comp_top10 is not None and not (isinstance(x.comp_top10, float) and math.isnan(x.comp_top10)) else None, "is_brand": x.is_brand}, **(recent.get(x.keyword) or {})))
    probs = winprob.predict(fitted, prow, months)
    df["p3"] = [p["top3"] for p in probs]
    df["p10"] = [p["top10"] for p in probs]
    df["p_basis"] = [("assumed" if "assumed" in (p["basis_top3"], p["basis_top10"]) else "estimated") for p in probs]
    df["p3_basis"] = [p["basis_top3"] for p in probs]
    df["p10_basis"] = [p["basis_top10"] for p in probs]
    df["pos"] = [p["position"] for p in prow]
    df["diff"] = [p["difficulty"] for p in prow]
    df["vol"] = [p["volume"] for p in prow]

    # ── 5. type, target, expected clicks, score ──
    posv = df["demand"][df["demand"] > 0]
    q90, q50 = (float(posv.quantile(0.9)), float(posv.quantile(0.5))) if len(posv) else (0.0, 0.0)
    pat_count = {}
    for k in df["keyword"]:
        c = city_of(k, cities)
        if c:
            t = re.sub(r"\s+", " ", re.sub(re.escape(c.lower()), "{city}", k))
            pat_count[t] = pat_count.get(t, 0) + 1

    def kw_type(x):
        k = x["keyword"]
        if x["is_brand"]:
            return "brand"
        if x["city"]:
            t = re.sub(r"\s+", " ", re.sub(re.escape(x["city"].lower()), "{city}", k))
            return "programmatic" if pat_count.get(t, 0) >= 3 else "location"
        if LOCAL.search(k):
            return "location"
        if QUESTION.match(k) or "AI-style question" in x["sources"] or len(k.split()) >= 7:
            return "ai"
        if CITATION.search(k) and x["demand"] < q90:
            return "citation"
        if _nn(x["pos"]) is not None and 3.5 <= x["pos"] <= 20.5:
            return "striking"
        if x["demand"] >= q90 and len(k.split()) <= 5 and x["demand"] > 0:
            return "category"
        if x["demand"] >= q50 and len(k.split()) <= 4:
            return "secondary"
        return "long_tail"
    df["kw_type"] = df.apply(kw_type, axis=1)
    df["striking_distance"] = df["pos"].map(lambda p: bool(_nn(p) is not None and 3.5 <= p <= 20.5))

    def target(x):
        if _nn(x["pos"]) is not None and x["pos"] <= 3.5:
            return max(1, int(round(x["pos"])))        # already in the top 3: the target is to hold it
        if x["p3"] >= 0.35 or (_nn(x["pos"]) is not None and x["pos"] <= 10.5):
            return 3
        return 10
    df["target_position"] = df.apply(target, axis=1)
    df["p_target"] = df.apply(lambda x: x["p3"] if x["target_position"] <= 3 else x["p10"], axis=1)
    df["ctr_now"] = df["pos"].map(lambda p: ctr(p) if _nn(p) is not None else 0.0)
    df["ctr_target"] = df["target_position"].map(ctr)
    df["now_clicks"] = df["demand"] * df["ctr_now"]
    df["exp_clicks"] = df["demand"] * (df["ctr_target"] * df["p_target"] + df["ctr_now"] * (1 - df["p_target"]))
    df.loc[df["ctr_target"] < df["ctr_now"], "exp_clicks"] = df["now_clicks"]
    df["gain"] = (df["exp_clicks"] - df["now_clicks"]).clip(lower=0)
    seeds_tok = set(t for s in (inp.get("seed_keywords") or []) + [inp.get("category") or ""] for t in re.findall(r"[a-z0-9]+", s.lower()) if t not in STOP and len(t) > 2)
    df["relevance"] = df["keyword"].map(lambda k: 1.0 if (not seeds_tok or seeds_tok & set(re.findall(r"[a-z0-9]+", k))) else 0.6)
    df["score"] = (df["gain"] + 0.15 * df["now_clicks"]) * df["intent"].map(INTENT_W).fillna(0.45) * df["relevance"]

    def target_month(x):
        if not months_list:
            return None
        p, d = _nn(x["pos"]), _nn(x["diff"])
        if p is not None and p <= 3.5:
            return months_list[0]
        gap = max(0.0, (p if p is not None else 60.0) - x["target_position"])
        need = int(math.ceil(1 + gap / 8.0 + (d if d is not None else 50.0) / 40.0))
        return months_list[min(len(months_list), max(1, need)) - 1]
    df["target_month"] = df.apply(target_month, axis=1)

    # ── 6. select the mix ──
    shares, bucket, mix_notes = mix_shares(months, (inp.get("objective") or ""), inp.get("scope") or [])
    nodemand = df[(df["demand"] <= 0) & (~df["kw_type"].isin(["programmatic", "location", "ai", "brand"]))]
    for x in nodemand.head(30).itertuples():
        excluded.append({"keyword": x.keyword, "why": "no search volume and no Search Console impressions recorded - demand is unproven"})
    elig = df[~df.index.isin(nodemand.index)].copy()
    # a selection must choose: at most 60% of the eligible universe, and never more than the depth allows
    size = int(min(int(inp.get("size") or 120), max(min(20, len(elig)), int(round(0.6 * len(elig))))))
    ORDER = ["score", "p10", "demand"]
    chosen = []
    counts = {}
    avail = elig.groupby("kw_type").size().to_dict()
    for t in TYPES:
        if t == "meta":
            continue
        want = max(1, int(round(shares[t] * size)))
        got = elig[elig["kw_type"] == t].sort_values(ORDER, ascending=False).head(want)
        counts[t] = {"want": want, "got": len(got), "available": int(avail.get(t, 0))}
        chosen.extend(got.index.tolist())
    # meta-level: for the pages being targeted, the next close variants of the same cluster to carry in the title, H1, description and alt text
    meta_want = max(1, int(round(shares["meta"] * size)))
    sel = elig.loc[chosen]
    rest = elig[~elig.index.isin(chosen)]
    meta_idx = []
    for c in sel.groupby("cluster")["score"].sum().sort_values(ascending=False).index:
        if len(meta_idx) >= meta_want:
            break
        cand = rest[(rest["cluster"] == c) & (~rest["is_brand"])].sort_values("demand", ascending=False).head(1)
        meta_idx.extend(cand.index.tolist())
    elig.loc[meta_idx, "kw_type"] = "meta"
    counts["meta"] = {"want": meta_want, "got": len(meta_idx), "available": len(meta_idx)}
    chosen.extend(meta_idx)
    spare = size - len(chosen)
    if spare > 0:   # a type that ran short hands its places to the best remaining keywords
        extra = elig[~elig.index.isin(chosen)].sort_values(ORDER, ascending=False).head(spare)
        chosen.extend(extra.index.tolist())
    port = elig.loc[chosen].copy()
    left = elig[~elig.index.isin(chosen)].sort_values(ORDER, ascending=False)
    for x in left.head(60).itertuples():
        if x.p10 < 0.05:
            why = "probability of reaching the top 10 inside the %d-month period is %.0f%% and the %s places went to better bets - held for a later period" % (months, x.p10 * 100, x.kw_type.replace("_", " "))
        else:
            why = "scored below the selected %s keywords (expected gain %s clicks a month) - held for a later period" % (x.kw_type.replace("_", " "), format(int(round(x.gain)), ","))
        excluded.append({"keyword": x.keyword, "why": why})

    # ── 7. one page per keyword ──
    def path_of(u):
        return re.sub(r"^https?://[^/]+", "", u or "") or "/"
    cluster_page = {}
    if own:
        cp = pd.DataFrame([{"cluster": cl.get(k) or "other", "page": o["page"], "clicks": o["clicks"], "impressions": o["impressions"]} for k, o in own.items() if o["page"] and k in cl])
        if not cp.empty:
            cp = cp.groupby(["cluster", "page"]).agg(clicks=("clicks", "sum"), impressions=("impressions", "sum")).reset_index().sort_values(["clicks", "impressions"], ascending=False)
            cluster_page = cp.drop_duplicates("cluster").set_index("cluster")["page"].to_dict()
    for k, b in brand_dk.items():
        if b.get("url") and cl.get(k) and cl[k] not in cluster_page:
            cluster_page[cl[k]] = b["url"]
    new_cluster_page = {}
    pages, actions, notes = [], [], []
    for x in port.itertuples():
        note = ""
        if x.page:
            page, act = x.page, "improve"
            if x.pages and x.pages > 1:
                note = "%d of the brand's pages show for this keyword - this is the one to keep" % x.pages
        elif x.kw_type in ("programmatic", "location") and x.city:
            t = re.sub(r"\s+", " ", re.sub(re.escape(x.city.lower()), "", x.keyword)).replace(" in ", " ").strip()
            page, act = "%s/%s/%s" % (base_url, slugify(t) or "locations", slugify(x.city)), "create"
        elif x.cluster in cluster_page and x.kw_type not in ("ai",):
            page, act = cluster_page[x.cluster], "improve"
        else:
            if x.cluster not in new_cluster_page:
                new_cluster_page[x.cluster] = "%s/%s" % (base_url, slugify(x.keyword if x.kw_type == "ai" and x.cluster in cluster_page else x.cluster.split("(")[0]) or slugify(x.keyword))
            page, act = new_cluster_page[x.cluster], "create"
        if page and not page.startswith("http"):
            page = base_url + (page if page.startswith("/") else "/" + page)
        pages.append(page); actions.append(act); notes.append(note)
    port["target_page"], port["page_action"], port["page_note"] = pages, actions, notes

    port = port.sort_values("score", ascending=False)
    portfolio = []
    for x in port.itertuples():
        xvol, xpos = _nn(x.vol), _nn(x.pos)
        vol_basis = ("estimated" if xvol is not None else ("observed" if x.demand > 0 else "assumed"))
        portfolio.append({
            "keyword": x.keyword, "cluster": x.cluster, "kw_type": x.kw_type, "intent": x.intent, "volume": r(x.vol, 0), "volume_source": x.volume_source, "volume_by_source": x.volume_by_source,
            "demand": r(x.demand, 0), "demand_basis": "third-party search volume (estimate)" if xvol is not None else ("Search Console impressions per month (first-party; a floor, not a market volume)" if x.demand > 0 else "not measured"),
            "difficulty": r(x.diff, 0), "position": r(x.pos, 1), "position_source": x.position_source if xpos is not None else None, "win_prob_top3": r(x.p3, 3), "win_prob_top10": r(x.p10, 3), "win_prob_basis": x.p_basis, "win_prob_basis_top3": x.p3_basis, "win_prob_basis_top10": x.p10_basis,
            "striking_distance": bool(x.striking_distance), "long_shot": bool(x.p_target < 0.1 and not (xpos is not None and xpos <= 3.5)),
            "target_position": int(x.target_position), "target_month": x.target_month, "target_page": x.target_page, "page_action": x.page_action, "page_note": x.page_note,
            "exp_clicks": r(x.exp_clicks, 0), "exp_clicks_gain": r(x.gain, 0), "exp_conversions": r(x.exp_clicks * cvr, 1) if cvr else None,
            "clicks_now": r(x.clicks / gsc_days * 30.0, 0) if x.clicks is not None and not (isinstance(x.clicks, float) and math.isnan(x.clicks)) else None,
            "comp_top10": int(x.comp_top10) if x.comp_top10 is not None and not (isinstance(x.comp_top10, float) and math.isnan(x.comp_top10)) else None,
            "best_competitor": x.best_comp_domain if isinstance(x.best_comp_domain, str) else None, "features": x.features, "ai_overview": bool(x.ai_overview) if x.ai_overview is not None and not (isinstance(x.ai_overview, float) and math.isnan(x.ai_overview)) else None,
            "sources": x.sources, "score": r(x.score, 1),
            "basis": "assumed" if ((x.p3_basis if x.target_position <= 3 else x.p10_basis) == "assumed" or vol_basis == "assumed") else "estimated"})
    final_counts = port.groupby("kw_type").size().to_dict()
    mix = []
    for t in TYPES:
        n = int(final_counts.get(t, 0))
        c = counts.get(t, {"want": 0, "available": 0})
        why = "%s. Planned share %.1f%% for a %s period of %d months" % (ROLE[t][0].upper() + ROLE[t][1:], shares[t] * 100, bucket, months)
        if n < c["want"]:
            why += "; only %d suitable keyword%s of this type exist in the universe, so the spare places went to the next best keywords" % (n, "" if n == 1 else "s")
        elif n > c["want"]:
            why += "; %d extra taken because other types ran short and these scored highest" % (n - c["want"])
        if n == 0:
            why += ". None could be selected - see what is missing in coverage"
        mix.append({"kw_type": t, "count": n, "share": r(safe_div(n, len(port)), 3), "planned_share": r(shares[t], 3), "exp_clicks_gain": r(port.loc[port["kw_type"] == t, "gain"].sum(), 0), "why": why})
    clusters = []
    for c, g in port.groupby("cluster"):
        tp = g["target_page"].value_counts()
        clusters.append({"cluster": c, "keywords": int(len(g)), "volume": r(g["vol"].dropna().sum(), 0) if g["vol"].notna().any() else None, "demand": r(g["demand"].sum(), 0), "target_page": tp.index[0] if len(tp) else None,
                         "pages": int(g["target_page"].nunique()), "page_action": "create" if (g["page_action"] == "create").all() else ("improve" if (g["page_action"] == "improve").all() else "improve + create"),
                         "exp_clicks_gain": r(g["gain"].sum(), 0), "avg_win_prob_top10": r(g["p10"].mean(), 3)})
    clusters.sort(key=lambda x: -(x["exp_clicks_gain"] or 0))

    # ── 8. tracked list: the portfolio first, then the brand's top owned keywords by clicks, up to the cap ──
    cap = int(inp.get("cap") or 1000)
    tracked, seen = [], set()
    for i, p in enumerate(portfolio):
        if len(tracked) >= cap:
            break
        tracked.append({"keyword": p["keyword"], "cluster": p["cluster"], "kw_type": p["kw_type"], "target_url": p["target_page"] or "", "target_position": p["target_position"], "target_month": p["target_month"], "priority": 1 if i < max(10, len(portfolio) // 4) else 2})
        seen.add(p["keyword"])
    typ = df.set_index("keyword")["kw_type"].to_dict()
    owned_added = 0
    for k, o in sorted(own.items(), key=lambda kv: (-kv[1]["clicks"], -kv[1]["impressions"])):
        if len(tracked) >= cap:
            break
        if k in seen or (o["clicks"] <= 0 and o["impressions"] < 10):
            continue
        tracked.append({"keyword": k, "cluster": cl.get(k) or "", "kw_type": typ.get(k) or ("brand" if is_brand(k, brand_terms) else ""), "target_url": o["page"] or "", "target_position": None, "target_month": None, "priority": 3})
        seen.add(k); owned_added += 1
    log("portfolio: %d keywords across %d clusters; tracking %d (cap %d)" % (len(portfolio), len(clusters), len(tracked), cap))
    gsc_metrics = [{"keyword": x.keyword, "intent": x.intent} for x in df.itertuples() if x.keyword in own and x.keyword not in metrics][:3000]
    return {
        "has_data": True, "portfolio": portfolio, "mix": mix, "mix_notes": mix_notes, "period_bucket": bucket, "clusters": clusters, "excluded": excluded[:150], "excluded_total": len(excluded),
        "tracked_list": tracked, "tracked": len(tracked), "tracked_owned": owned_added, "cap": cap, "universe": universe, "candidates": len(sources), "off_topic": off_topic,
        "relevance": gate.describe(),
        "totals": {"exp_clicks_gain": r(port["gain"].sum(), 0), "exp_clicks": r(port["exp_clicks"].sum(), 0), "clicks_now": r(port["now_clicks"].sum(), 0),
                   "exp_conversions_gain": r(port["gain"].sum() * cvr, 1) if cvr else None, "pages_to_create": int(port.loc[port["page_action"] == "create", "target_page"].nunique()),
                   "pages_to_improve": int(port.loc[port["page_action"] == "improve", "target_page"].nunique()), "cvr": cvr},
        "model": {k: v for k, v in model.items() if k != "features"}, "ctr_basis": ctr_basis, "ctr_note": ctr_note, "gsc_metrics": gsc_metrics,
        "volume_coverage": {"with_volume": int(df["vol"].notna().sum()), "without": int(df["vol"].isna().sum())},
    }


COMMANDS = {"kwselect_build": build, "kwselect_demo": _demo.build, "kwselect_demo_ranks": _demo.ranks_today, "kwselect_demo_gsc": _demo.gsc_rows}
