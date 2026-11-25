"""Backlinks and authority (Agent 8).

backlinks_demo      rows for the `backlinks` table for the demo brand, derived from scm.demoworld (synthetic).
backlinks_analyse   pandas over the stored rows: brand profile, competitor gaps, category patterns, link intersect,
                    a target list and the monthly velocity needed.

Every figure comes from a third-party link index (Ahrefs / DataForSEO) — an estimate of the web's links, not a
first-party measurement — and is labelled so by the agent.
"""
import datetime, math, os, re

# Kinds of linking site, recognised from the domain name. Order matters (first match wins).
TYPE_RULES = [
    ("university", r"\.edu(\.|$)|\.ac\.[a-z]{2}$|university|college|institute|iit[a-z]*\."),
    ("government", r"\.gov(\.|$)|\.nic\.in$|\.gov\.[a-z]{2}$"),
    ("forum", r"forum|reddit|quora|team-?bhp|community|stackexchange|board"),
    ("review site", r"review|trustpilot|mouthshut|rating|g2\.|capterra|consumer"),
    ("directory", r"director|listing|yellow|justdial|sulekha|indiamart|yelp|finder|locat"),
    ("marketplace / aggregator", r"dekho|wheels|bikewale|carwale|91wheels|compare|market|shop|cart|amazon|flipkart"),
    ("media", r"news|times|express|herald|post|wire|daily|journal|tribune|gazette|today|mint|standard|hindu|ndtv|magazine|press|autocar|overdrive|media|tv\."),
    ("association", r"association|society|council|federation|chamber|siam|smev|\.org(\.|$)"),
    ("blog", r"blog|wordpress|blogspot|medium\.com|substack|diary|geek|guru|rider"),
    ("supplier / partner", r"battery|charg|energy|power|motor|tech|components|finance|bank|insur|lease"),
]
# How a link from each kind of site is earned — never bought.
METHODS = {
    "media": "Digital PR: pitch an original data story or expert comment to the desk that already covers the category",
    "association": "Membership or member-directory listing; contribute to the body's reports and events",
    "directory": "Claim or submit the brand's listing with consistent name, address and phone",
    "blog": "Offer a test product or expert interview; no payment for the link",
    "university": "Research or data partnership, campus programme or guest lecture with a write-up",
    "government": "Get listed on the relevant scheme / approved-vendor page where the brand qualifies",
    "review site": "Create the brand's profile and invite verified customers to review",
    "forum": "Have a named brand expert answer questions (links are usually nofollow; the value is visibility and AI citations)",
    "marketplace / aggregator": "Get the brand's products and dealers listed and keep the specification data complete",
    "supplier / partner": "Ask existing suppliers, financiers and partners for a 'partners / customers' mention",
    "other": "Check the site by hand, then approach with content it would link to on merit",
}
TYPE_WEIGHT = {"media": 1.0, "association": 0.9, "university": 0.8, "government": 0.8, "review site": 0.8, "marketplace / aggregator": 0.75, "supplier / partner": 0.7, "blog": 0.6, "directory": 0.5, "forum": 0.45, "other": 0.4}
GENERIC = set("click here|here|website|visit|visit website|read more|more|link|this|source|learn more|view|official website|site|homepage|details|check it out".split("|"))


def site_type(domain):
    d = (domain or "").lower()
    for name, pat in TYPE_RULES:
        if re.search(pat, d):
            return name
    return "other"


def anchor_kind(anchor, brand_terms, brand_domain):
    a = (anchor or "").strip().lower()
    if not a:
        return "empty / image"
    if brand_domain and (brand_domain in a or a.startswith("http") or a.startswith("www.")):
        return "url"
    if any(re.search(r"(^|[^a-z0-9])%s([^a-z0-9]|$)" % re.escape(b.lower()), a) for b in brand_terms if b):
        return "brand"
    if a in GENERIC:
        return "generic"
    return "keyword"


def is_deep(url):
    u = re.sub(r"^https?://[^/]+", "", (url or "").strip())
    return u.strip("/") != "" and not u.startswith("?")


# ───────────────────────── demo rows ─────────────────────────
_POOL_WORDS = {
    "media": ["evnews", "autotimes", "motorherald", "mobilitypost", "greenwire", "dailyauto", "cleantechjournal", "citytribune", "techgazette", "wheelstoday", "evmagazine", "businessstandardauto", "driveexpress", "futurepress"],
    "association": ["evassociation", "cleanmobilitycouncil", "autofederation", "greensociety", "emobilitychamber"],
    "directory": ["evdirectory", "dealerlisting", "cityyellow", "showroomfinder", "chargelocator"],
    "blog": ["scooterblog", "evgeek", "ridersdiary", "commuteguru", "electricrider", "twowheelerblog", "greenlifeblog", "urbanriderblog"],
    "university": ["techinstitute.ac.in", "mobilityuniversity.edu", "engineeringcollege.ac.in"],
    "review site": ["scooterreview", "ownerrating", "consumervoice", "bikereviewhub"],
    "forum": ["evforum", "riderscommunity", "scooterboard"],
    "marketplace / aggregator": ["bikecompare", "evmarket", "scootershop"],
    "supplier / partner": ["cellbattery", "fastcharge", "gridenergy", "evfinance", "motorcomponents", "rideinsure"],
    "other": ["cityguide", "startupstory", "weekendplans", "gadgetdeals", "couponhub", "freelinkzone", "seo-links-4u", "bestcasinotips"],
}


def demo_pool():
    """A fixed pool of synthetic referring domains: [(domain, type, dr, spam)]. `.example` — none of these exist."""
    from scm import demoworld as W
    out = []
    for typ, words in _POOL_WORDS.items():
        for wd in words:
            for i in range(1, 6 if typ in ("media", "blog") else 4):
                dom = wd if "." in wd else "%s%s.example" % (wd, "" if i == 1 else "-%d" % i)
                if "." in wd and i > 1:
                    dom = "dept%d.%s" % (i, wd)
                base = {"media": 58, "association": 52, "university": 66, "review site": 44, "marketplace / aggregator": 60, "supplier / partner": 40, "blog": 26, "directory": 22, "forum": 38, "other": 14}[typ]
                dr = int(max(1, min(92, base + (W.h("dr", dom) - 0.5) * 34)))
                spam = int(70 + W.h("sp", dom) * 28) if wd in ("freelinkzone", "seo-links-4u", "bestcasinotips", "couponhub") else int(W.h("sp", dom) * 22)
                if spam >= 60:
                    dr = int(2 + W.h("dr2", dom) * 9)
                out.append((dom, typ, dr, spam))
    return out


def demo(inp=None):
    """→ {rows: [backlinks row], authority: {domain: dr}}. Deterministic; every row has source 'demo'."""
    from scm import demoworld as W
    inp = inp or {}
    today = datetime.date.fromisoformat(inp["today"]) if inp.get("today") else datetime.date.today()
    pool = demo_pool()
    pages = [p["path"] for p in W.pages()]
    kws = [k["keyword"] for k in W.keywords() if k["kw_type"] in ("category", "secondary")]
    rows = []
    for dom, auth, _s in W.domains():
        is_brand = dom == W.DOMAIN
        name = W.BRAND if is_brand else [n for n, d, _a, _x in W.COMPETITORS if d == dom][0]
        for ref, typ, dr, spam in pool:
            p = 0.10 + (auth / 100.0) * 0.62
            if typ in ("media", "association", "university"):
                p *= 0.55 + auth / 160.0          # stronger brands earn more editorial links
            if spam >= 60:
                p = 0.5 if is_brand else 0.06     # the brand carries a legacy of poor links
            if W.h("bl", dom, ref) > p:
                continue
            age = int(30 + W.h("age", dom, ref) * 880)
            first = today - datetime.timedelta(days=age)
            lost = W.h("lost", dom, ref) < (0.13 if is_brand else 0.07)
            last = first + datetime.timedelta(days=int(20 + W.h("ls", dom, ref) * max(1, age - 25))) if lost else today - datetime.timedelta(days=int(W.h("seen", dom, ref) * 6))
            r = W.h("anc", dom, ref)
            if spam >= 60:
                anchor = kws[int(W.h("ak", dom, ref) * len(kws))]
            elif r < 0.46:
                anchor = name if r < 0.3 else name.split()[0]
            elif r < 0.60:
                anchor = "https://%s" % dom
            elif r < 0.72:
                anchor = ["click here", "website", "read more", "official website"][int(W.h("g", dom, ref) * 4)]
            elif r < 0.92:
                anchor = kws[int(W.h("ak", dom, ref) * len(kws))]
            else:
                anchor = ""
            deep = W.h("deep", dom, ref) < (0.34 if is_brand else 0.52)
            path = pages[int(W.h("pg", dom, ref) * len(pages))] if (deep and is_brand) else ("/models" if deep else "/")
            rows.append({"domain": dom, "is_brand": is_brand, "ref_domain": ref, "dr": dr, "links": 1 + int(W.h("n", dom, ref) ** 3 * (400 if spam >= 60 else 14)),
                         "dofollow": W.h("df", dom, ref) < (0.25 if typ == "forum" else 0.78), "first_seen": first.isoformat(), "last_seen": last.isoformat(), "lost": lost,
                         "anchor": anchor, "target_url": "https://%s%s" % (dom, path), "spam_score": spam, "source": "demo"})
    # Links that still point at brand URLs which no longer exist — reclaimable.
    for i, (path, ref) in enumerate([("/s1-launch-offer", "evnews.example"), ("/blog/fame-ii-subsidy", "autotimes.example"), ("/press/series-a", "businessstandardauto.example"),
                                      ("/dealers/bangalore", "showroomfinder.example"), ("/s2-specs.pdf", "scooterreview.example")]):
        dr = [d for r, _t, d, _s in pool if r == ref][0]
        rows.append({"domain": W.DOMAIN, "is_brand": True, "ref_domain": ref, "dr": dr, "links": 1 + i % 3, "dofollow": True, "first_seen": (today - datetime.timedelta(days=400 + 40 * i)).isoformat(),
                     "last_seen": (today - datetime.timedelta(days=2)).isoformat(), "lost": False, "anchor": W.BRAND, "target_url": "https://%s%s" % (W.DOMAIN, path), "spam_score": 3, "source": "demo:broken"})
    return {"rows": rows, "authority": dict((d, a) for d, a, _s in W.domains())}


# ───────────────────────── analysis ─────────────────────────
def _months_back(today, n):
    out, y, m = [], today.year, today.month
    for _ in range(n):
        out.append("%04d-%02d" % (y, m))
        m -= 1
        if m == 0:
            y, m = y - 1, 12
    return out[::-1]


def analyse(inp):
    """{path, brand_domain, brand_terms[], competitors[{name, domain}], authority{domain: dr}, months, own_ok_paths?[], today?}"""
    import pandas as pd
    from scm.util import safe_div, log
    path = inp.get("path")
    brand = (inp.get("brand_domain") or "").lower()
    terms = inp.get("brand_terms") or []
    comps = [c for c in (inp.get("competitors") or []) if c.get("domain")]
    authority = inp.get("authority") or {}
    period_months = max(1, int(inp.get("months") or 6))
    today = datetime.date.fromisoformat(inp["today"]) if inp.get("today") else datetime.date.today()
    empty = {"has_data": False, "brand": {"ref_domains": None, "dr": authority.get(brand), "dofollow_share": None, "new_lost_monthly": [], "anchors": [], "link_types": [], "deep_link_share": None, "toxic": [], "reclaim": [],
                                           "trend": [], "anchor_mix": [], "sources": []},
             "competitors": [{"name": c.get("name"), "domain": c["domain"], "ref_domains": None, "dr": authority.get(c["domain"]), "gap": None} for c in comps],
             "category_patterns": [], "intersect": [], "targets": [], "velocity": {"needed_per_month": None, "basis": "No backlink data is stored for this brand, so no gap or velocity can be computed."}, "risks": []}
    from scm.algo.rows import read_rows
    df = read_rows(path, inp.get("keep") is True, dtype={"anchor": str, "target_url": str})
    if df is None:
        return empty
    for c in ("anchor", "target_url", "source"):
        df[c] = df[c].fillna("").astype(str)
    df["domain"] = df["domain"].str.lower()
    df["ref_domain"] = df["ref_domain"].str.lower()
    tf = lambda s: s.astype(str).str.lower().isin(["true", "t", "1"])
    df["lost"], df["is_brand"] = tf(df["lost"]), tf(df["is_brand"])
    df["dofollow_known"] = df["dofollow"].notna()
    df["dofollow"] = tf(df["dofollow"])
    for c in ("dr", "links", "spam_score"):
        df[c] = pd.to_numeric(df[c], errors="coerce")
    df["first_seen"] = pd.to_datetime(df["first_seen"], errors="coerce")
    df["last_seen"] = pd.to_datetime(df["last_seen"], errors="coerce")
    df["type"] = df["ref_domain"].map(site_type)
    df["broken"] = df["source"].str.endswith(":broken")
    log("backlinks: %d rows, %d linked-to domains, %d distinct referring domains" % (len(df), df["domain"].nunique(), df["ref_domain"].nunique()))

    def profile(d):
        x = df[(df["domain"] == d) & ~df["broken"]]
        live = x[~x["lost"]]
        # one row per referring domain (the strongest record) for domain-level measures
        rd = live.sort_values(["dr", "ref_domain"], ascending=[False, True]).drop_duplicates("ref_domain")
        return x, live, rd

    bx, blive, brd = profile(brand)
    out = dict(empty)
    out["has_data"] = True
    b = {"dr": authority.get(brand), "sources": sorted(set(s.split(":")[0] for s in bx["source"].unique()))}
    b["ref_domains"] = int(brd["ref_domain"].nunique()) if len(bx) else None
    known = brd[brd["dofollow_known"]]
    b["dofollow_share"] = safe_div(int(known["dofollow"].sum()), len(known))
    _t = brd[brd["target_url"] != ""]      # only rows whose linked URL is known
    b["deep_link_share"] = safe_div(int(_t["target_url"].map(is_deep).sum()), len(_t))
    b["dr_bands"] = [{"band": lab, "ref_domains": int(((brd["dr"] >= lo) & (brd["dr"] < hi)).sum())} for lab, lo, hi in (("DR 70+", 70, 101), ("DR 50–69", 50, 70), ("DR 30–49", 30, 50), ("DR 10–29", 10, 30), ("DR 0–9", 0, 10))] if len(brd) else []
    b["median_dr"] = None if brd["dr"].dropna().empty else float(brd["dr"].median())
    # new vs lost by month (last 12 months), and the running count of live referring domains
    months = _months_back(today, 12)
    first = bx.sort_values("first_seen").drop_duplicates("ref_domain")
    first_m = first["first_seen"].dt.strftime("%Y-%m")
    lost_rows = bx[bx["lost"]].drop_duplicates("ref_domain")
    lost_m = lost_rows["last_seen"].dt.strftime("%Y-%m")
    b["new_lost_monthly"] = [{"month": m, "new": int((first_m == m).sum()), "lost": int((lost_m == m).sum())} for m in months] if len(bx) else []
    trend = []
    for m in months:
        end = pd.Timestamp(m + "-01") + pd.offsets.MonthEnd(0)
        alive = first[(first["first_seen"] <= end) & ~(first["ref_domain"].isin(lost_rows[lost_rows["last_seen"] <= end]["ref_domain"]))]
        trend.append({"month": m, "ref_domains": int(len(alive))})
    b["trend"] = trend if len(bx) else []
    # anchors
    brd = brd.assign(anchor_kind=brd["anchor"].map(lambda a: anchor_kind(a, terms, brand)))
    mix = brd.groupby("anchor_kind")["ref_domain"].nunique().sort_values(ascending=False)
    b["anchor_mix"] = [{"kind": k, "ref_domains": int(v), "share": safe_div(int(v), len(brd))} for k, v in mix.items()]
    top = brd.assign(a=brd["anchor"].str.strip().str.lower()).groupby(["a", "anchor_kind"])["ref_domain"].nunique().sort_values(ascending=False).head(15)
    b["anchors"] = [{"anchor": a or "(empty / image)", "kind": k, "ref_domains": int(v), "share": safe_div(int(v), len(brd))} for (a, k), v in top.items()]
    types = brd.groupby("type").agg(ref_domains=("ref_domain", "nunique"), median_dr=("dr", "median")).sort_values("ref_domains", ascending=False)
    b["link_types"] = [{"type": t, "ref_domains": int(r.ref_domains), "share": safe_div(int(r.ref_domains), len(brd)), "median_dr": None if pd.isna(r.median_dr) else float(r.median_dr)} for t, r in types.iterrows()]
    tox = brd[(brd["spam_score"] >= 60) | ((brd["dr"] < 5) & (brd["anchor_kind"] == "keyword") & (brd["links"] >= 50))].sort_values("spam_score", ascending=False)
    b["toxic"] = [{"ref_domain": r.ref_domain, "dr": None if pd.isna(r.dr) else float(r.dr), "spam_score": None if pd.isna(r.spam_score) else float(r.spam_score), "links": None if pd.isna(r.links) else int(r.links), "anchor": r.anchor,
                   "why": "spam score %d" % r.spam_score if not pd.isna(r.spam_score) and r.spam_score >= 60 else "very low authority, keyword anchor, many links"} for r in tox.head(25).itertuples()]
    b["toxic_count"] = int(len(tox))
    # reclaimable: links to URLs that no longer resolve, and lost links from worthwhile domains
    ok_paths = set(p.rstrip("/") or "/" for p in (inp.get("own_ok_paths") or []))
    rec = []
    for r in df[(df["domain"] == brand) & df["broken"]].sort_values("dr", ascending=False).itertuples():
        rec.append({"ref_domain": r.ref_domain, "dr": None if pd.isna(r.dr) else float(r.dr), "target_url": r.target_url, "kind": "broken target", "why": "The linking page points at a URL the link index reports as broken", "fix": "301-redirect it to the closest live page"})
    if ok_paths:
        for r in brd.sort_values("dr", ascending=False).itertuples():
            pth = re.sub(r"^https?://[^/]+", "", r.target_url).split("?")[0].rstrip("/") or "/"
            if pth not in ok_paths and len(rec) < 40:
                rec.append({"ref_domain": r.ref_domain, "dr": None if pd.isna(r.dr) else float(r.dr), "target_url": r.target_url, "kind": "target not in crawl", "why": "The linked URL was not found as a live page in the site crawl", "fix": "Check the URL; if it is gone, 301-redirect it to the closest live page"})
    for r in lost_rows[lost_rows["dr"] >= 30].sort_values("dr", ascending=False).head(20).itertuples():
        rec.append({"ref_domain": r.ref_domain, "dr": float(r.dr), "target_url": r.target_url, "kind": "lost link", "why": "Link last seen %s" % (r.last_seen.date().isoformat() if not pd.isna(r.last_seen) else "—"), "fix": "Find why it was removed (page deleted, rewritten or moved) and ask for it back with a current URL"})
    b["reclaim"] = rec[:40]
    b["lost_total"] = int(len(lost_rows))
    out["brand"] = b

    # competitors
    cs, sets = [], {}
    for c in comps:
        d = c["domain"].lower()
        _x, _live, rd = profile(d)
        sets[d] = set(rd["ref_domain"])
        n = int(rd["ref_domain"].nunique()) if len(rd) else None
        known = rd[rd["dofollow_known"]]
        cs.append({"name": c.get("name") or d, "domain": d, "kind": c.get("kind") or "listed", "ref_domains": n, "dr": authority.get(d), "gap": None if n is None or b["ref_domains"] is None else n - b["ref_domains"],
                   "dr_gap": None if authority.get(d) is None or b["dr"] is None else authority[d] - b["dr"], "dofollow_share": safe_div(int(known["dofollow"].sum()), len(known)),
                   "deep_link_share": safe_div(int(rd[rd["target_url"] != ""]["target_url"].map(is_deep).sum()), int((rd["target_url"] != "").sum())), "median_dr": None if rd["dr"].dropna().empty else float(rd["dr"].median()),
                   "dr50_plus": int((rd["dr"] >= 50).sum()) if len(rd) else None})
    out["competitors"] = cs
    # a domain that links to a broken brand URL does link to the brand: it is a reclaim, not a new target
    brand_set = set(brd["ref_domain"]) | set(df[(df["domain"] == brand) & df["broken"]]["ref_domain"])
    b["dr50_plus"] = int((brd["dr"] >= 50).sum()) if len(brd) else None

    # category patterns: what kinds of sites link to the competitors, and where the brand is under-represented
    allc = df[df["domain"].isin(sets.keys()) & ~df["lost"] & ~df["broken"]].drop_duplicates(["domain", "ref_domain"])
    pats = []
    if len(allc):
        g = allc.groupby("type").agg(ref_domains=("ref_domain", "nunique"), median_dr=("dr", "median"))
        per_comp = allc.groupby(["type", "domain"])["ref_domain"].nunique().groupby("type").mean()
        btypes = dict((t["type"], t["ref_domains"]) for t in b["link_types"])
        for t, r in g.sort_values("ref_domains", ascending=False).iterrows():
            avg = float(per_comp.get(t, 0))
            pats.append({"type": t, "category_ref_domains": int(r.ref_domains), "avg_per_competitor": round(avg, 1), "brand_ref_domains": int(btypes.get(t, 0)), "median_dr": None if pd.isna(r.median_dr) else float(r.median_dr),
                         "under_represented": bool(btypes.get(t, 0) < avg * 0.6), "method": METHODS.get(t, METHODS["other"])})
    out["category_patterns"] = pats

    # link intersect and targets
    count = {}
    for d, s in sets.items():
        for r in sorted(s):                 # sorted: set order differs between runs, and the output must not
            count.setdefault(r, []).append(d)
    comp_domains = set(sets.keys()) | {brand}
    info = allc.sort_values(["dr", "domain"], ascending=[False, True]).drop_duplicates("ref_domain").set_index("ref_domain")
    inter = [{"ref_domain": r, "dr": None if pd.isna(info.loc[r, "dr"]) else float(info.loc[r, "dr"]), "type": info.loc[r, "type"], "links_to": sorted(ds)} for r, ds in count.items() if len(ds) >= 2 and r not in brand_set and r not in comp_domains]
    inter.sort(key=lambda x: (-len(x["links_to"]), -(x["dr"] or 0), x["ref_domain"]))
    out["intersect_total"] = len(inter)
    out["intersect"] = inter[:60]
    name_of = dict((c["domain"].lower(), c.get("name") or c["domain"]) for c in comps)
    targets = []
    ncomp = max(1, len(sets))
    for r, ds in count.items():
        if r in brand_set or r in comp_domains:
            continue
        row = info.loc[r]
        spam = None if pd.isna(row["spam_score"]) else float(row["spam_score"])
        dr = None if pd.isna(row["dr"]) else float(row["dr"])
        if (spam is not None and spam >= 40) or dr is None or dr < 15:
            continue
        if len(ds) < 2 and dr < 50:
            continue
        typ = row["type"]
        rel = 0.6 * (len(ds) / float(ncomp)) + 0.4 * TYPE_WEIGHT.get(typ, 0.4)
        score = rel * 0.6 + (dr / 100.0) * 0.4
        targets.append({"domain": r, "dr": dr, "type": typ, "relevance": "high" if rel >= 0.6 else "medium" if rel >= 0.4 else "low", "relevance_score": round(rel, 3), "links_to": [name_of.get(d, d) for d in sorted(ds)],
                        "why": "Links to %s (%d of %d competitors analysed) and not to the brand; %s site" % (", ".join(name_of.get(d, d) for d in sorted(ds)[:4]), len(ds), ncomp, typ),
                        "method": METHODS.get(typ, METHODS["other"]), "_s": score})
    targets.sort(key=lambda t: (-t["_s"], t["domain"]))
    n = len(targets)
    for i, t in enumerate(targets):
        t["priority"] = 1 if i < max(5, n // 5) else 2 if i < max(15, n // 2) else 3
        del t["_s"]
    out["targets_total"] = n
    out["targets"] = targets[:60]

    # velocity
    listed = [c for c in cs if c["ref_domains"] is not None]
    recent = b["new_lost_monthly"][-6:]
    avg_new = safe_div(sum(m["new"] for m in recent), len(recent))
    avg_lost = safe_div(sum(m["lost"] for m in recent), len(recent))
    vel = {"needed_per_month": None, "basis": "", "current_new_per_month": avg_new, "current_lost_per_month": avg_lost, "period_months": period_months, "to_median": None, "to_leader": None, "median_competitor_ref_domains": None}
    if listed and b["ref_domains"] is not None:
        vals = sorted(c["ref_domains"] for c in listed)
        med = vals[len(vals) // 2] if len(vals) % 2 else (vals[len(vals) // 2 - 1] + vals[len(vals) // 2]) / 2.0
        gap_med, gap_lead = max(0.0, med - b["ref_domains"]), max(0.0, vals[-1] - b["ref_domains"])
        need = int(math.ceil(gap_med / period_months + (avg_lost or 0)))
        vel.update({"needed_per_month": need, "to_median": int(math.ceil(gap_med)), "to_leader": int(math.ceil(gap_lead)), "median_competitor_ref_domains": med,
                    "leader_per_month": int(math.ceil(gap_lead / period_months + (avg_lost or 0))),
                    "basis": "New referring domains per month to reach the median of the %d competitors analysed (%s referring domains) in %d months, plus replacing the %.1f the brand has lost per month over the last six months. "
                             "Counts are from a third-party link index — an estimate." % (len(listed), ("%g" % med), period_months, avg_lost or 0)})
    else:
        vel["basis"] = "No competitor backlink data is stored, so the gap and the velocity cannot be computed."
    out["velocity"] = vel

    # risks — flagged, never recommended
    risks = []
    kw_share = next((m["share"] for m in b["anchor_mix"] if m["kind"] == "keyword"), None)
    if kw_share is not None and kw_share > 0.30:
        risks.append({"risk": "Keyword-rich anchors", "detail": "%.0f%% of referring domains use keyword anchors — a pattern associated with built links." % (kw_share * 100), "severity": "high" if kw_share > 0.45 else "medium"})
    if b["toxic_count"]:
        risks.append({"risk": "Low-quality referring domains", "detail": "%d referring domain(s) with a spam score of 60+ or a link-farm pattern." % b["toxic_count"], "severity": "medium"})
    site_wide = brd[(brd["links"] >= 100) & (brd["anchor_kind"] == "keyword")]
    if len(site_wide):
        risks.append({"risk": "Possible paid or site-wide links", "detail": "%d domain(s) carry 100+ links each with a keyword anchor (%s) — typical of footer / sidebar or sold placements. Confirm how each was obtained." % (len(site_wide), ", ".join(site_wide["ref_domain"].head(4))), "severity": "high"})
    if b["dofollow_share"] is not None and b["dofollow_share"] > 0.95 and len(brd) >= 30:
        risks.append({"risk": "Unnaturally high followed share", "detail": "%.0f%% of referring domains are followed; earned profiles carry more nofollow." % (b["dofollow_share"] * 100), "severity": "low"})
    out["risks"] = risks
    out["never"] = ["Buying links or paying for 'guest posts' that pass ranking credit", "Link exchanges arranged at scale ('link to me and I link to you')", "Private blog networks and expired-domain networks", "Automated link-building tools and comment / forum spam"]
    return out


COMMANDS = {"backlinks_demo": demo, "backlinks_analyse": analyse}
