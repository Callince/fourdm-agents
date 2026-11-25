"""SERP features and search intent (Agent 15): what each target results page looks like, the page type it rewards,
the click opportunity left after features, and which features the brand can win. pandas only."""
import json
from scm.util import log, safe_div
from scm.kwselect.common import read_csv, make_ctr, intent_of, page_type_of, r

FEATURES = ["ai_overview", "featured_snippet", "people_also_ask", "local_pack", "shopping", "images", "video", "news", "knowledge_panel", "sitelinks", "reviews"]
# Share of organic clicks a feature takes when the brand does not hold it. ASSUMED planning weights (used only when
# the brand has no Search Console click-through for the keyword to measure it directly) - always labelled "assumed".
LOSS = {"ai_overview": 0.30, "featured_snippet": 0.20, "local_pack": 0.25, "shopping": 0.15, "knowledge_panel": 0.10, "video": 0.08, "images": 0.05, "news": 0.05, "people_also_ask": 0.05}
REWARD = {"article": "guide", "comparison": "guide", "product": "product", "category": "category", "location": "local", "service": "tool", "home": "home", "video": "video"}
MIN_IMPRESSIONS = 100
MIN_EXPECTED_CLICKS = 20
HOW = {
    "featured_snippet": "Answer the query in 40-60 words directly under an H2 worded as the question, then a list or table; keep the answer above the fold.",
    "people_also_ask": "Add the related questions as H3s with two-to-three-sentence answers on the target page (plain HTML; FAQPage markup where the page is a genuine FAQ).",
    "ai_overview": "Give a short, sourced, self-contained answer near the top, name the entity plainly, cite figures with their source and date, and keep the page crawlable without JavaScript.",
    "local_pack": "Complete the Google Business Profile for each location (category, hours, photos, reviews) and link it to a location page carrying LocalBusiness schema with the same name, address and phone.",
    "video": "Publish a short video answering the query, embed it on the target page with VideoObject schema (name, description, thumbnailUrl, uploadDate, duration) and a transcript.",
    "images": "Add original images with descriptive file names and alt text, at least 1200px wide, and ImageObject / Product image markup.",
    "shopping": "Add Product schema with price, availability and reviews; submit a Merchant Center feed if the product is sold online.",
    "knowledge_panel": "Add Organization schema with sameAs links to the official profiles and keep name, logo and descriptions consistent across them.",
}


def features(inp):
    import pandas as pd
    brand = (inp.get("brand_domain") or "").lower()
    brand_terms = inp.get("brand_terms") or []
    ctr, ctr_basis, ctr_note = make_ctr(inp.get("ctr_curve"))
    targets = inp.get("keywords") or []
    fallback = {str(k).lower(): v for k, v in (inp.get("metric_features") or {}).items()}
    gsc = {str(k).lower(): v for k, v in (inp.get("gsc") or {}).items()}      # keyword -> {clicks, impressions, position}
    df = read_csv(inp.get("path"))
    by = {}
    if not df.empty and "keyword" in df:
        df["keyword"] = df["keyword"].astype(str).str.strip().str.lower()
        df["domain"] = df["domain"].fillna("").astype(str).str.lower()
        df["url"] = df["url"].fillna("").astype(str)
        df["rank"] = pd.to_numeric(df["rank"], errors="coerce")
        by = dict(tuple(df.groupby("keyword")))
    out, counts, winnable, measured = [], {}, [], 0
    for t in targets:
        k = str(t.get("keyword") or "").strip().lower()
        if not k:
            continue
        g = by.get(k)
        src, feats, brand_in, top_types, organic_pos, ai_cited = "not measured", [], [], [], None, False
        if g is not None:
            src = "serp"
            measured += 1
            kinds = [x for x in g["kind"].unique().tolist() if x != "organic"]
            feats = [f for f in FEATURES if f in kinds] + [x for x in kinds if x not in FEATURES]
            for f in feats:
                if ((g["kind"] == f) & (g["domain"] == brand)).any():
                    brand_in.append(f)
            org = g[g["kind"] == "organic"].sort_values("rank")
            top_types = [x for x in (page_type_of(u) for u in org.head(5)["url"].tolist() if u) if x != "other"]
            n_top = int(len(org.head(5)))
            b = org[org["domain"] == brand]
            organic_pos = int(b["rank"].iloc[0]) if len(b) and pd.notna(b["rank"].iloc[0]) else None
            ai_cited = "ai_overview" in brand_in
        elif k in fallback:
            src, feats = "keyword tool", [f for f in (fallback[k] or []) if isinstance(f, str)]
        for f in feats:
            counts[f] = counts.get(f, 0) + 1
        rewarded, share = None, None
        if top_types:
            vc = pd.Series(top_types).value_counts()
            # share of ALL top-5 results; under half means the URLs do not say which page type is rewarded
            share = float(vc.iloc[0]) / max(1, n_top)
            rewarded = REWARD.get(vc.index[0], vc.index[0]) if share >= 0.4 else None
        # click opportunity after features: measured from the brand's own click-through where there is enough data
        gk = gsc.get(k) or {}
        pos = t.get("position") if t.get("position") is not None else organic_pos
        opp, basis, opp_note = None, "assumed", ""
        # only on the first page, and only when the curve predicts enough clicks for the ratio to mean something
        if (gk.get("impressions") and gk["impressions"] >= MIN_IMPRESSIONS and gk.get("position") and gk["position"] <= 10.5
                and ctr(gk["position"]) > 0 and gk["impressions"] * ctr(gk["position"]) >= MIN_EXPECTED_CLICKS):
            actual = safe_div(gk.get("clicks") or 0.0, gk["impressions"])
            opp = min(1.0, actual / ctr(gk["position"]))
            basis = "observed" if ctr_basis == "observed" else "estimated"
            opp_note = "the brand's click-through on this keyword (%.1f%% at position %.1f) against its %s curve" % (actual * 100, gk["position"], "own measured" if ctr_basis == "observed" else "assumed default")
        elif src != "not measured":
            m = 1.0
            for f in feats:
                if f in LOSS and f not in brand_in:
                    m *= (1 - LOSS[f])
            opp, opp_note = m, "assumed feature weights: " + ", ".join("%s -%d%%" % (f.replace("_", " "), LOSS[f] * 100) for f in feats if f in LOSS and f not in brand_in) if any(f in LOSS and f not in brand_in for f in feats) else "no click-taking feature on this results page"
        vol = t.get("volume")
        tp = t.get("target_position") or 3
        row = {"keyword": k, "cluster": t.get("cluster"), "kw_type": t.get("kw_type"), "features": feats, "brand_holds": brand_in, "intent": intent_of(k, brand_terms, t.get("intent")), "page_type": rewarded,
               "page_type_share": r(share, 2), "brand_page_type": (page_type_of(t.get("target_page")) if page_type_of(t.get("target_page")) not in ("other", "home") else None) if t.get("target_page") and t.get("page_action") == "improve" else None,
               "ai_overview": ("ai_overview" in feats) if src != "not measured" else None, "ai_overview_brand_cited": ai_cited if "ai_overview" in feats else None,
               "position": r(pos, 1), "volume": r(vol, 0), "click_opportunity": r(opp, 3), "click_opportunity_note": opp_note, "source": src,
               "est_clicks_at_target": r(vol * ctr(tp) * opp, 0) if vol and opp is not None else None, "est_clicks_plain": r(vol * ctr(tp), 0) if vol else None, "basis": basis if opp is not None else "assumed"}
        row["mismatch"] = bool(row["brand_page_type"] and rewarded and REWARD.get(row["brand_page_type"], row["brand_page_type"]) != rewarded and (share or 0) >= 0.6)
        out.append(row)
        for f in feats:
            if f in HOW and f not in brand_in:
                ok = True
                if f in ("featured_snippet", "ai_overview") and (pos is None or pos > 10):
                    ok = False          # these are drawn from pages already on the first page
                if f == "people_also_ask" and (pos is None or pos > 20):
                    ok = False          # answers are drawn from pages ranking on the first two pages
                if f == "shopping" and not inp.get("ecommerce"):
                    ok = False
                if f == "knowledge_panel" and row["intent"] != "navigational":
                    ok = False
                if ok:
                    winnable.append({"keyword": k, "cluster": t.get("cluster"), "feature": f, "how": HOW[f], "position": r(pos, 1), "volume": r(vol, 0), "target_page": t.get("target_page"),
                                     "why": ("the brand ranks at position %.0f, inside the range this feature draws from" % pos) if f in ("featured_snippet", "ai_overview", "people_also_ask") else "the feature is on the results page, does not depend on the organic position, and the brand does not hold it"})
    winnable.sort(key=lambda x: -(x["volume"] or 0))
    log("results pages read for %d of %d target keywords; %d winnable feature openings" % (measured, len(out), len(winnable)))
    with_opp = [x for x in out if x["click_opportunity"] is not None and x["est_clicks_plain"]]
    return {"keywords": out, "feature_counts": sorted([{"feature": f, "keywords": n, "share": r(safe_div(n, len(out)), 3)} for f, n in counts.items()], key=lambda x: -x["keywords"]),
            "winnable": winnable[:80], "winnable_total": len(winnable), "measured": measured, "targets": len(out), "ctr_basis": ctr_basis, "ctr_note": ctr_note, "assumed_feature_loss": LOSS,
            "totals": {"est_clicks_plain": r(sum(x["est_clicks_plain"] for x in with_opp), 0) if with_opp else None, "est_clicks_after_features": r(sum(x["est_clicks_at_target"] or 0 for x in with_opp), 0) if with_opp else None,
                       "ai_overview_keywords": sum(1 for x in out if x["ai_overview"]), "ai_overview_brand_cited": sum(1 for x in out if x["ai_overview_brand_cited"]), "mismatches": sum(1 for x in out if x["mismatch"])}}


COMMANDS = {"serp_features": features}
