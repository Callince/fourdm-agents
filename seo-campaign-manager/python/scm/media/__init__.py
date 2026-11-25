"""Image, video, Discover and news (Agent 17).

media_analyse   Search Console by search type (web / image / video / news / discover), image SEO from the crawl's
                image fields, and video results on the target keywords.
"""
import json, os, re

SURFACES = ["web", "image", "video", "news", "discover"]
MODERN = ("webp", "avif")


def _j(v):
    if isinstance(v, (list, dict)):
        return v
    if isinstance(v, str) and v.strip()[:1] in "[{":
        try:
            return json.loads(v)
        except Exception:
            return None
    return None


def _read(path, keep=False):
    from scm.algo.rows import read_rows
    return read_rows(path, keep)


def analyse(inp):
    """{gsc_path? csv(search_type, month, clicks, impressions), top_path? csv(search_type, kind, item, clicks, impressions),
        pages_path? (own crawl: url, page_type, images, images_missing_alt, image_samples, schema_types),
        video_rows[{keyword, domain, rank, url, title}], keywords_checked, volumes{keyword: volume}, brand_domain}"""
    from scm.util import safe_div
    keep = inp.get("keep") is True
    bd = (inp.get("brand_domain") or "").lower()
    out = {"has_gsc": False, "surfaces": [], "monthly": [], "top": {}}
    g = _read(inp.get("gsc_path"), keep)
    if g is not None and len(g):
        out["has_gsc"] = True
        g["search_type"] = g["search_type"].fillna("web").astype(str).str.lower().replace({"": "web"})
        tot = g.groupby("search_type")[["clicks", "impressions"]].sum()
        all_clicks = float(tot["clicks"].sum())
        for s in SURFACES + [x for x in tot.index if x not in SURFACES]:
            c = float(tot["clicks"].get(s, 0.0))
            i = float(tot["impressions"].get(s, 0.0))
            out["surfaces"].append({"surface": s, "clicks": round(c), "impressions": round(i), "share": safe_div(c, all_clicks), "ctr": safe_div(c, i), "present": bool(s in tot.index), "basis": "observed", "source": "gsc"})
        piv = g.pivot_table(index="month", columns="search_type", values="clicks", aggfunc="sum", fill_value=0).sort_index()
        out["monthly"] = [dict({"month": m}, **dict((k, round(float(v))) for k, v in row.items())) for m, row in piv.iterrows()]
        # trend: last 3 months against the 3 before, per surface
        for s in out["surfaces"]:
            col = piv[s["surface"]] if s["surface"] in piv else None
            if col is not None and len(col) >= 6:
                a, b = float(col.iloc[-3:].sum()), float(col.iloc[-6:-3].sum())
                s["trend_pct"] = safe_div(a - b, b)
            else:
                s["trend_pct"] = None
    t = _read(inp.get("top_path"), keep)
    if t is not None and len(t):
        for (st, kind), x in t.groupby(["search_type", "kind"]):
            x = x.sort_values("clicks", ascending=False).head(10)
            out["top"].setdefault(str(st), {})[str(kind)] = [{"item": str(r.item), "clicks": round(float(r.clicks)), "impressions": round(float(r.impressions)), "ctr": safe_div(float(r.clicks), float(r.impressions))} for r in x.itertuples()]
    # image SEO from the crawl
    img = {"measured": False, "note": "The site crawl has not run, so image fields are not available."}
    vid_schema_pages, article_pages, news_schema, large_img_meta = None, None, None, None
    p = _read(inp.get("pages_path"), keep)
    if p is not None and len(p):
        import pandas as pd
        for c in ("images", "images_missing_alt"):
            p[c] = pd.to_numeric(p[c], errors="coerce").fillna(0) if c in p else 0
        total, miss = int(p["images"].sum()), int(p["images_missing_alt"].sum())
        fmts, samples, generic, noalt = {}, 0, 0, []
        for v in (p["image_samples"] if "image_samples" in p else []):
            for s in (_j(v) or []):
                if not isinstance(s, dict):
                    continue
                samples += 1
                m = re.search(r"\.([a-z0-9]{3,4})(?:\?|#|$)", str(s.get("src") or "").lower())
                ext = m.group(1) if m else "unknown"
                ext = "jpg" if ext == "jpeg" else ext
                fmts[ext] = fmts.get(ext, 0) + 1
                alt = str(s.get("alt") or "").strip().lower()
                if alt and re.match(r"^(image|img|photo|picture|banner|logo|untitled|dsc[_-]?\d+|\d+)$", alt):
                    generic += 1
        worst = p[p["images"] > 0].assign(share=lambda d: d["images_missing_alt"] / d["images"]).sort_values(["images_missing_alt", "share"], ascending=False).head(12)
        modern = sum(v for k, v in fmts.items() if k in MODERN)
        img = {"measured": True, "images": total, "missing_alt": miss, "missing_alt_share": safe_div(miss, total), "pages_with_images": int((p["images"] > 0).sum()), "pages": int(len(p)),
               "formats": [{"format": k, "images": v, "share": safe_div(v, samples)} for k, v in sorted(fmts.items(), key=lambda kv: -kv[1])], "samples": samples, "modern_format_share": safe_div(modern, samples),
               "generic_alt": generic, "worst_pages": [{"url": r.url, "images": int(r.images), "missing_alt": int(r.images_missing_alt)} for r in worst.itertuples() if r.images_missing_alt > 0],
               "image_sitemap": None, "note": "Counts are from the stored crawl; formats are read from the sampled image URLs (%d samples). Whether an image sitemap exists was not checked." % samples, "basis": "observed", "source": "crawl"}
        types = [set(str(x) for x in (_j(v) or [])) for v in (p["schema_types"] if "schema_types" in p else [""] * len(p))]
        vid_schema_pages = sum(1 for x in types if "VideoObject" in x)
        news_schema = sum(1 for x in types if x & {"NewsArticle", "Article", "BlogPosting"})
        article_pages = int((p["page_type"].astype(str) == "article").sum()) if "page_type" in p else None
    out["image"] = img
    # video results on the target keywords
    vr = inp.get("video_rows") or []
    vol = inp.get("volumes") or {}
    by = {}
    for r in vr:
        by.setdefault(r.get("keyword"), []).append(r)
    lst = []
    for kw, rs in by.items():
        rs = sorted(rs, key=lambda r: r.get("rank") or 99)
        doms = [(r.get("domain") or "").lower() for r in rs]
        lst.append({"keyword": kw, "volume": vol.get(kw), "videos": len(rs), "top_video_domain": doms[0] if doms else None, "top_video_title": (rs[0].get("title") or "")[:120] if rs else None,
                    "brand_has_video": bool(bd and any(d == bd or d.endswith("." + bd) for d in doms)), "youtube": bool(any("youtube" in d for d in doms))})
    lst.sort(key=lambda r: -(r["volume"] or 0))
    checked = inp.get("keywords_checked")
    out["video"] = {"measured": checked is not None and checked > 0, "keywords_checked": checked, "keywords_with_video": len(lst), "share_with_video": safe_div(len(lst), checked) if checked else None, "brand_present": sum(1 for r in lst if r["brand_has_video"]),
                    "youtube_share": safe_div(sum(1 for r in lst if r["youtube"]), len(lst)), "list": lst[:40], "video_schema_pages": vid_schema_pages,
                    "volume_with_video": sum((r["volume"] or 0) for r in lst) if lst else None, "basis": "estimated" if lst else None,
                    "note": "Results pages were not read for the target keywords, so video presence is not measured." if not checked else "From the stored results pages for %d target keyword(s); volumes are third-party estimates." % checked}

    def surf(name):
        s = next((x for x in out["surfaces"] if x["surface"] == name), None)
        return {"measured": out["has_gsc"], "clicks": s["clicks"] if s else None, "impressions": s["impressions"] if s else None, "ctr": s["ctr"] if s else None, "trend_pct": s.get("trend_pct") if s else None,
                "present": bool(s and s["present"]), "top_pages": (out["top"].get(name) or {}).get("page", [])}
    d = surf("discover")
    d.update({"article_pages": article_pages, "article_schema_pages": news_schema,
              "eligibility": [x for x in [
                  "Discover has no query targeting: pages qualify on interest match, freshness and strong images (at least 1200 px wide, max-image-preview:large).",
                  None if article_pages is None else "%d article page(s) in the crawl; %d carry Article-type markup." % (article_pages, news_schema or 0),
                  "No Discover traffic is recorded in Search Console for the stored period." if out["has_gsc"] and not d["present"] else None] if x]})
    out["discover"] = d
    nw = surf("news")
    nw.update({"eligibility": [x for x in ["News surfaces draw on sites that publish dated, bylined, original reporting regularly and follow the news content policies; no application is needed.",
                                            "No News-tab traffic is recorded in Search Console for the stored period." if out["has_gsc"] and not nw["present"] else None] if x]})
    out["news"] = nw
    return out


COMMANDS = {"media_analyse": analyse}
