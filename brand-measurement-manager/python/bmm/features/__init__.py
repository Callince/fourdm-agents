"""bmm.features — S4: the campaign-name parser, the GA4 → platform-campaign join and currency alignment (slice B).

The parser works in three steps and records which one decided (parse_method) and how sure it is (parse_confidence):
  1. convention — the brief's naming hint, e.g. "VM_<Funnel>_<Objective>_<Theme>_<Audience>_<Geo>": a name with the
     same number of delimited parts is read slot by slot.
  2. rules — token lexicons (TOFU/MOFU/BOFU, prospecting / retargeting / RTG / LAL, objective words, Google campaign
     types, country and city names) over the name, then the platform's own settings (objective, campaign type).
  3. model — only names still without a funnel stage are returned in `unsure`; the stage (TypeScript) may send a
     capped number of them to a model and validates every field it gets back against the same vocabularies.
Nothing here loops over daily facts: the inputs are the distinct entities and the distinct GA4 campaign strings.
"""
import difflib, os, re

FUNNEL_STAGES = ("awareness", "consideration", "conversion", "retargeting")
OBJECTIVES = ("awareness", "reach", "video_views", "traffic", "engagement", "leads", "sales", "app_installs", "messages")
AUDIENCE_TYPES = ("broad", "interest", "lookalike", "retargeting", "custom", "keyword")
CAMPAIGN_TYPES = ("search", "pmax", "display", "video", "shopping", "demand_gen", "app", "social", "lead_form")

# Explicit funnel words (high confidence) — the name says where in the funnel the campaign sits.
FUNNEL_WORDS = {
    "tofu": "awareness", "upperfunnel": "awareness", "uf": "awareness", "top": "awareness",
    "mofu": "consideration", "midfunnel": "consideration", "mf": "consideration", "consideration": "consideration",
    "bofu": "conversion", "lowerfunnel": "conversion", "lf": "conversion", "conversion": "conversion", "conversions": "conversion", "performance": "conversion",
    "rtg": "retargeting", "retargeting": "retargeting", "remarketing": "retargeting", "rmkt": "retargeting", "retarget": "retargeting", "rem": "retargeting", "dpa": "retargeting",
}
OBJECTIVE_WORDS = {
    "awareness": "awareness", "brandawareness": "awareness", "branding": "awareness", "reach": "reach",
    "videoviews": "video_views", "vv": "video_views", "thruplay": "video_views", "views": "video_views",
    "traffic": "traffic", "clicks": "traffic", "lpv": "traffic", "linkclicks": "traffic",
    "engagement": "engagement", "eng": "engagement", "ppe": "engagement",
    "leads": "leads", "lead": "leads", "leadgen": "leads", "lg": "leads", "enquiry": "leads", "enquiries": "leads",
    "sales": "sales", "purchase": "sales", "purchases": "sales", "catalog": "sales", "catalogue": "sales", "roas": "sales",
    "appinstalls": "app_installs", "installs": "app_installs", "uac": "app_installs", "appinstall": "app_installs",
    "messages": "messages", "whatsapp": "messages", "ctwa": "messages",
}
# Two-letter objective codes agencies put at the very start of a name ("BA-Video-…", "WT-Search-…"). Read only there.
PREFIX_OBJECTIVES = {"ba": "awareness", "wt": "traffic", "vv": "video_views", "lg": "leads"}
OBJECTIVE_TO_FUNNEL = {"awareness": "awareness", "reach": "awareness", "video_views": "awareness", "traffic": "consideration", "engagement": "consideration",
                       "leads": "conversion", "sales": "conversion", "app_installs": "conversion", "messages": "conversion"}
TYPE_WORDS = {
    "search": "search", "sem": "search", "rsa": "search", "dsa": "search",
    "pmax": "pmax", "performancemax": "pmax",
    "display": "display", "gdn": "display", "banner": "display",
    "youtube": "video", "yt": "video", "video": "video", "instream": "video", "bumper": "video", "trueview": "video", "shorts": "video",
    "shopping": "shopping", "pla": "shopping",
    "demandgen": "demand_gen", "discovery": "demand_gen", "dgen": "demand_gen",
    "app": "app",
}
# What a campaign type implies about the funnel when the name says nothing else (lower confidence).
TYPE_TO_FUNNEL = {"search": ("conversion", 0.7), "pmax": ("conversion", 0.7), "shopping": ("conversion", 0.7), "app": ("conversion", 0.7),
                  "video": ("awareness", 0.7), "display": ("awareness", 0.6), "demand_gen": ("consideration", 0.6), "lead_form": ("conversion", 0.75)}
AUDIENCE_WORDS = {
    "broad": "broad", "open": "broad", "prospecting": "broad", "pros": "broad", "advantage": "broad", "asc": "broad", "adv": "broad",
    "lal": "lookalike", "lookalike": "lookalike", "lla": "lookalike", "similar": "lookalike", "1pc": "lookalike", "2pc": "lookalike", "5pc": "lookalike",
    "interest": "interest", "interests": "interest", "int": "interest", "affinity": "interest", "inmarket": "interest", "behaviour": "interest", "behavior": "interest",
    "rtg": "retargeting", "retargeting": "retargeting", "remarketing": "retargeting", "rmkt": "retargeting", "visitors": "retargeting", "wv": "retargeting", "atc": "retargeting",
    "cart": "retargeting", "engagers": "retargeting", "retarget": "retargeting",
    "automated": "automated", "remarketing": "retargeting", "keyword": "keyword",
    "custom": "custom", "crm": "custom", "customerlist": "custom", "firstparty": "custom", "1p": "custom",
    "brand": "keyword", "nonbrand": "keyword", "generic": "keyword", "competitor": "keyword", "conquest": "keyword", "exact": "keyword", "phrase": "keyword", "bmm": "keyword",
}
COUNTRY_CODES = {"IN", "US", "UK", "GB", "AE", "UAE", "SG", "AU", "CA", "DE", "FR", "SA", "KSA", "JP", "ID", "MY", "PH", "TH", "VN", "BD", "LK", "NP", "ZA", "NG", "KE", "BR", "MX"}
GEO_WORDS = {
    "india", "pan", "panindia", "national", "nationwide", "usa", "uae", "singapore", "australia", "canada", "germany", "france", "dubai", "london",
    "blr", "bengaluru", "bangalore", "chn", "maa", "chennai", "hyd", "hyderabad", "pun", "pnq", "pune", "koc", "cok", "kochi", "cochin", "mum", "bom", "mumbai",
    "del", "ncr", "delhi", "gurgaon", "gurugram", "noida", "kol", "ccu", "kolkata", "amd", "ahmedabad", "jai", "jaipur", "lko", "lucknow", "cbe", "coimbatore",
    "ixc", "chandigarh", "ind", "indore", "nag", "nagpur", "sur", "surat", "vizag", "tvm", "trivandrum", "mys", "mysuru", "goa", "patna", "bhopal",
    "north", "south", "east", "west", "metro", "metros", "tier1", "tier2", "tier3", "t1", "t2", "t3", "roi", "rok", "rotn", "rom",
}
GEO_PATTERNS = [re.compile(r"^\d+cities$"), re.compile(r"^tier-?\d$"), re.compile(r"^top\d+$")]
FORMAT_WORDS = {"video": "video", "vid": "video", "reel": "video", "reels": "video", "image": "image", "static": "image", "img": "image", "carousel": "carousel", "crsl": "carousel",
                "collection": "collection", "story": "story", "stories": "story", "rsa": "text", "text": "text", "responsive": "responsive"}
PHRASES = [(r"performance[\s_-]*max", "PMax"), (r"lead[\s_-]*gen(eration)?", "LeadGen"), (r"non[\s_-]*brand(ed)?", "NonBrand"), (r"look[\s_-]*alike", "Lookalike"),
           (r"video[\s_-]*views", "VideoViews"), (r"brand[\s_-]*awareness", "Awareness"), (r"app[\s_-]*installs?", "AppInstalls"), (r"demand[\s_-]*gen", "DemandGen"),
           (r"in[\s_-]*market", "InMarket"), (r"upper[\s_-]*funnel", "UpperFunnel"), (r"mid(dle)?[\s_-]*funnel", "MidFunnel"), (r"lower[\s_-]*funnel", "LowerFunnel"),
           (r"pan[\s_-]*india", "PanIndia"), (r"link[\s_-]*clicks", "LinkClicks"), (r"customer[\s_-]*list", "CustomerList"), (r"first[\s_-]*party", "FirstParty")]
SLOT_ALIASES = {
    "funnel_stage": ("funnel", "stage", "funnelstage"), "objective": ("objective", "goal", "obj", "kpi"), "theme": ("theme", "creative", "concept", "product", "message", "offer", "campaign"),
    "audience": ("audience", "targeting", "segment", "aud", "target"), "geo": ("geo", "geography", "city", "region", "market", "location", "country"),
    "campaign_type": ("type", "channel", "format", "campaigntype", "network", "platform"),
}

FX_BASIS = "fixed reference rate held by the factory (not the day's market rate)"  # used only when the stage passes no basis


def norm(s):
    """Lower-case, letters and digits only — the 'normalised' form used to tie names together."""
    return re.sub(r"[^a-z0-9]+", "", str(s or "").lower())


def entity_key(platform, campaign, adset="", ad=""):
    parts = [platform, campaign] + ([adset] if (adset or ad) else []) + ([ad] if ad else [])
    return "|".join(str(p or "").strip().lower() for p in parts)


def _phrases(name):
    out = str(name or "")
    for pat, rep in PHRASES:
        out = re.sub(pat, rep, out, flags=re.I)
    return out


def split_tokens(name):
    """Top-level parts of a name: split on _ | / and on spaced dashes or whitespace. Hyphenated parts stay whole."""
    return [t for t in re.split(r"[_|/]+|\s+[-–—]\s+|\s+", _phrases(name).strip()) if t]


def _subs(token):
    return [s for s in re.split(r"[-+.:]+", token) if s]


def _is_geo(token):
    subs = _subs(token)
    if not subs:
        return False
    hits = 0
    for s in subs:
        low = s.lower()
        if s in COUNTRY_CODES or low in GEO_WORDS or any(p.match(low) for p in GEO_PATTERNS):
            hits += 1
    return hits > 0 and hits >= len(subs) / 2.0


def _lookup(token, table):
    """First sub-token of `token` found in `table` → its value, else None. The whole token (normalised) is tried first."""
    whole = norm(token)
    if whole in table:
        return table[whole]
    for s in _subs(token):
        v = table.get(s.lower())
        if v:
            return v
    return None


def parse_hint(hint):
    """The brief's naming hint → {"delim", "slots"} or None. Slots are field names, or ("literal", text)."""
    if not hint:
        return None
    m = re.search(r"\S*[<{\[][^<>{}\[\]]+[>}\]]\S*", hint)
    if not m:
        return None
    template = m.group(0).rstrip(",.;")
    template = re.sub(r"[{\[]", "<", re.sub(r"[}\]]", ">", template))
    between = re.findall(r">([^<>]+)<", template)
    delim = between[0] if between and all(b == between[0] for b in between) else None
    if not delim:
        return None
    slots = []
    for part in template.split(delim):
        ph = re.match(r"^<([^<>]+)>$", part.strip())
        if not ph:
            slots.append(("literal", part.strip()))
            continue
        key = norm(ph.group(1))
        field = next((f for f, al in SLOT_ALIASES.items() if any(key == a or key.startswith(a) for a in al)), None)
        slots.append(field or ("skip", key))
    if sum(1 for s in slots if isinstance(s, str)) < 2:
        return None
    return {"delim": delim, "slots": slots}


def _audience_type(text):
    for tok in split_tokens(text):
        v = _lookup(tok, AUDIENCE_WORDS)
        if v:
            return v
        if re.match(r"^(lal|lookalike)", tok, flags=re.I):
            return "lookalike"
    return ""


def _settings_objective(setting):
    s = norm(setting)
    if not s:
        return ""
    # Google Ads has no campaign objective field; its bidding strategy says what the campaign is paid to get.
    # Click-based bidding (TARGET_SPEND, MANUAL_CPC) says nothing about the stage, so the campaign type decides.
    for key, val in (("targetcpv", "video_views"), ("manualcpv", "video_views"), ("targetcpm", "awareness"), ("manualcpm", "awareness"), ("impressionshare", "awareness"),
                     ("targetcpa", "leads"), ("targetroas", "sales"), ("maximizeconversion", "sales")):
        if key in s:
            return val
    for key, val in (("awareness", "awareness"), ("reach", "reach"), ("videoview", "video_views"), ("thruplay", "video_views"), ("traffic", "traffic"), ("linkclick", "traffic"),
                     ("engagement", "engagement"), ("lead", "leads"), ("sales", "sales"), ("purchase", "sales"), ("conversion", "sales"), ("catalog", "sales"),
                     ("app", "app_installs"), ("message", "messages")):
        if key in s:
            return val
    return ""


def _settings_type(setting):
    s = norm(setting)
    if not s:
        return ""
    for key, val in (("performancemax", "pmax"), ("pmax", "pmax"), ("search", "search"), ("shopping", "shopping"), ("display", "display"), ("video", "video"), ("youtube", "video"),
                     ("demandgen", "demand_gen"), ("discovery", "demand_gen"), ("app", "app"), ("leadform", "lead_form"), ("social", "social")):
        if key in s:
            return val
    return s if s in CAMPAIGN_TYPES else ""


def parse_convention(name, conv):
    """Read a name slot by slot against the hint. None when the name does not have the convention's shape."""
    if not conv:
        return None
    parts = [p.strip() for p in str(name or "").split(conv["delim"])]
    if len(parts) != len(conv["slots"]) or any(not p for p in parts):
        return None
    out = {"funnel_stage": "", "objective": "", "theme": "", "audience": "", "audience_type": "", "geo": "", "campaign_type": ""}
    for part, slot in zip(parts, conv["slots"]):
        if isinstance(slot, tuple):
            if slot[0] == "literal" and norm(slot[1]) != norm(part):
                return None
            continue
        if slot == "funnel_stage":
            stage = _lookup(_phrases(part), FUNNEL_WORDS) or (norm(part) if norm(part) in FUNNEL_STAGES else None)
            if not stage:
                return None          # the funnel slot holds something else: this name does not follow the convention
            out["funnel_stage"] = stage
        elif slot == "objective":
            out["objective"] = _lookup(_phrases(part), OBJECTIVE_WORDS) or ""
        elif slot == "audience":
            out["audience"] = part
            out["audience_type"] = _audience_type(part)
        elif slot == "campaign_type":
            out["campaign_type"] = _lookup(_phrases(part), TYPE_WORDS) or ""
        else:
            out[slot] = part
    return out


def parse_rules(name, campaign_type="", objective_setting="", audience_setting="", extra_geo=()):
    """Token lexicons over the name, then the platform's settings. → fields + confidence + which evidence decided."""
    extra = set(norm(g) for g in extra_geo if g)
    toks = split_tokens(name)
    out = {"funnel_stage": "", "objective": "", "theme": "", "audience": "", "audience_type": "", "geo": "", "campaign_type": ""}
    explicit, retarget, leftovers, aud_parts, geo_parts = None, False, [], [], []
    for i, tok in enumerate(toks):
        low = norm(tok)
        used = False
        f = _lookup(tok, FUNNEL_WORDS)
        if f and not (f == "awareness" and low == "top"):
            if f == "retargeting":
                retarget = True
            elif not explicit:
                explicit = f
            used = True
        o = _lookup(tok, OBJECTIVE_WORDS)
        if o and not out["objective"]:
            out["objective"] = o
            used = True
        t = _lookup(tok, TYPE_WORDS)
        if t and not out["campaign_type"] and not (t == "app" and o):
            out["campaign_type"] = t
            used = True
        a = _lookup(tok, AUDIENCE_WORDS) or ("lookalike" if re.match(r"^(lal|lookalike)", tok, flags=re.I) else None)
        if a:
            aud_parts.append(tok)
            if not out["audience_type"] or (out["audience_type"] in ("keyword", "broad") and a not in ("keyword", "broad")):
                out["audience_type"] = a
            used = True
        elif re.match(r"^\d+d$", low) and (retarget or out["audience_type"] == "retargeting"):
            aud_parts.append(tok)
            used = True
        if not used and (_is_geo(tok) or low in extra):
            geo_parts.append(tok)
            used = True
        if not used:
            leftovers.append((i, tok))
    if not out["objective"]:                 # "BA-Video-…", "WT_Search_…": the code that opens the name, when no objective word follows
        lead = [x for x in re.split(r"[-_|/\s.:+]+", str(name or "").strip()) if x]
        if len(lead) > 1 and lead[0].lower() in PREFIX_OBJECTIVES:
            out["objective"] = PREFIX_OBJECTIVES[lead[0].lower()]
    # A short all-caps first part that matched nothing is the account's prefix, not a theme.
    if leftovers and leftovers[0][0] == 0 and re.match(r"^[A-Z0-9]{1,5}$", leftovers[0][1]) and len(toks) > 1:
        leftovers = leftovers[1:]
    out["theme"] = " ".join(t for _, t in leftovers)
    out["audience"] = " ".join(aud_parts) or str(audience_setting or "")[:120]
    out["geo"] = " ".join(geo_parts)
    if not out["audience_type"] and audience_setting:
        out["audience_type"] = _audience_type(audience_setting)
    set_type = _settings_type(campaign_type)
    if set_type and not out["campaign_type"]:
        out["campaign_type"] = set_type
    if out["campaign_type"] == "search" and not out["audience_type"]:
        out["audience_type"] = "keyword"
    set_obj = _settings_objective(objective_setting)
    method, conf = "rules", 0.0
    if explicit:
        out["funnel_stage"], conf = explicit, 0.9
    elif retarget:
        out["funnel_stage"], conf = "retargeting", 0.85
    elif out["objective"]:
        out["funnel_stage"], conf = OBJECTIVE_TO_FUNNEL[out["objective"]], 0.8
    elif set_obj:
        out["objective"], out["funnel_stage"], method, conf = set_obj, OBJECTIVE_TO_FUNNEL[set_obj], "settings", 0.75
    elif out["campaign_type"] in TYPE_TO_FUNNEL:
        out["funnel_stage"], conf = TYPE_TO_FUNNEL[out["campaign_type"]]
        if set_type and not _lookup(" ".join(toks), TYPE_WORDS):
            method = "settings"
    else:
        conf = 0.2
    if not out["objective"] and set_obj:
        out["objective"] = set_obj
    return dict(out, parse_method=method, parse_confidence=conf)


def parse_campaign(name, conv=None, campaign_type="", objective_setting="", audience_setting="", extra_geo=()):
    """Convention first, then rules/settings. Fields the convention leaves empty are filled from the rules."""
    rules = parse_rules(name, campaign_type, objective_setting, audience_setting, extra_geo)
    c = parse_convention(name, conv)
    if c:
        merged = dict(rules)
        for k, v in c.items():
            if v:
                merged[k] = v
        merged["parse_method"], merged["parse_confidence"] = "convention", 0.95
        return merged
    return rules


def ga4_platform(source_medium, channel=""):
    """Which ad platform a GA4 source / medium belongs to ('other' when it cannot be told)."""
    s = str(source_medium or "").lower()
    src = s.split("/")[0].strip()
    toks = set(re.split(r"[^a-z0-9]+", src))
    if "facebook" in src or "instagram" in src or toks & {"fb", "ig", "meta", "an", "messenger", "audiencenetwork"}:
        return "meta"
    if "google" in src or "youtube" in src or toks & {"adwords", "gads", "yt", "dv360", "googleads"}:
        return "google_ads"
    if "linkedin" in src:
        return "linkedin"
    if "bing" in src or "microsoft" in src:
        return "bing"
    if "tiktok" in src:
        return "tiktok"
    if toks & {"twitter", "x"}:
        return "twitter"
    if "snapchat" in src:
        return "snapchat"
    return "other"


NOT_SET = {"", "(not set)", "(organic)", "(direct)", "(referral)", "(none)", "not set"}


def match_ga4(ga4_campaign, platform, campaigns, fuzzy=0.86, margin=0.04):
    """Tie one GA4 campaign string to a platform campaign: exact → normalised → id → fuzzy. → (campaign, how).
    `campaigns` = [{platform, campaign, campaign_ext_id}]. An unknown platform ('other') may match any platform's
    campaign, but only exactly or normalised. Unmatched → ("", "unmatched")."""
    g = str(ga4_campaign or "").strip()
    if g.lower() in NOT_SET:
        return (None, "", "unmatched")
    pool = [c for c in campaigns if platform == "other" or c["platform"] == platform]
    for c in pool:
        if c["campaign"].strip() == g:
            return (c["platform"], c["campaign"], "exact")
    ng = norm(g)
    hits = [c for c in pool if norm(c["campaign"]) == ng and ng]
    if len(hits) == 1 or (hits and platform != "other"):
        return (hits[0]["platform"], hits[0]["campaign"], "normalised")
    if platform == "other":
        return (None, "", "unmatched")
    for c in pool:
        ext = str(c.get("campaign_ext_id") or "").strip()
        if len(ext) >= 6 and (g == ext or re.search(r"(^|[^0-9])%s([^0-9]|$)" % re.escape(ext), g)):
            return (c["platform"], c["campaign"], "id")
    scored = sorted(((difflib.SequenceMatcher(None, ng, norm(c["campaign"])).ratio(), c) for c in pool), key=lambda x: -x[0])
    if scored and scored[0][0] >= fuzzy and (len(scored) == 1 or scored[0][0] - scored[1][0] >= margin):
        return (scored[0][1]["platform"], scored[0][1]["campaign"], "fuzzy")
    return (None, "", "unmatched")


def fx_rate(frm, to, usd_per=None):
    """Units of `to` per one unit of `frm` from a table of USD-per-unit rates (the app's reference table is passed in
    by the stage), or None when either currency is not in it. The same currency is always 1."""
    frm, to = str(frm or "").upper(), str(to or "").upper()
    if frm == to:
        return 1.0
    t = usd_per or {}
    if t.get(frm) and t.get(to):
        return float(t[frm]) / float(t[to])
    return None


def _s(v):
    import pandas as pd
    return "" if v is None or (isinstance(v, float) and pd.isna(v)) else str(v)


def cmd_parse(inp):
    """features_parse — entities CSV + GA4 distinct-campaign CSV → dim_entity rows, the GA4 map, FX rates, unsure names."""
    import pandas as pd
    from bmm.util import log
    audit_cur = str(inp.get("currency") or "INR").upper()
    conv = parse_hint(inp.get("naming_hint") or "")
    extra_geo = inp.get("geo_words") or []
    ent = pd.read_csv(inp["entities_csv"], dtype=str, keep_default_na=False)
    os.remove(inp["entities_csv"])
    for col in ("spend",):
        ent[col] = pd.to_numeric(ent[col], errors="coerce").fillna(0.0)
    ent["currency"] = ent["currency"].str.upper().replace("", audit_cur)

    # currency: one rate per account currency
    rates = []
    for cur, spend in ent.groupby("currency")["spend"].sum().items():
        r = fx_rate(cur, audit_cur, inp.get("fx"))
        rates.append({"currency": cur, "rate": r, "basis": "same currency" if cur == audit_cur else ((inp.get("fx_basis") or FX_BASIS) if r is not None else "no rate available"), "spend_native": float(spend)})
    rate_of = {r["currency"]: r["rate"] for r in rates}
    ent["spend_audit"] = ent["spend"] * ent["currency"].map(lambda c: rate_of.get(c) or 0.0)

    # campaigns: parse each distinct (platform, campaign) once
    camp = ent.groupby(["platform", "campaign"], sort=False).agg(
        account_id=("account_id", "first"), campaign_ext_id=("campaign_ext_id", "max"), campaign_type=("campaign_type", "max"), objective=("campaign_objective", "max"),
        audience=("audience", "max"), spend=("spend_audit", "sum"), first_date=("first_date", "min"), last_date=("last_date", "max")).reset_index()
    parsed = {}
    rows, unsure = [], []
    by_method = {"convention": 0, "rules": 0, "model": 0, "settings": 0}
    for r in camp.itertuples(index=False):
        p = parse_campaign(r.campaign, conv, r.campaign_type, r.objective, "", extra_geo)
        if not p["campaign_type"]:
            p["campaign_type"] = "social" if r.platform in ("meta", "linkedin", "tiktok") else ""
        if not p["audience_type"] and r.platform == "google_ads":
            # Google names say little about who is targeted: read the audience view's summary, else what the type implies
            p["audience_type"] = _audience_type(r.audience) or {"pmax": "automated", "search": "keyword", "shopping": "automated", "app": "automated"}.get(p["campaign_type"], "")
            if not p["audience"]:
                p["audience"] = str(r.audience or "")[:200]
        key = entity_key(r.platform, r.campaign)
        parsed[(r.platform, r.campaign)] = p
        by_method[p["parse_method"]] = by_method.get(p["parse_method"], 0) + 1
        rows.append({"platform": r.platform, "account_id": r.account_id, "campaign": r.campaign, "adset": "", "ad": "", "level": "campaign", "entity_key": key,
                     "campaign_type": p["campaign_type"], "objective": p["objective"], "funnel_stage": p["funnel_stage"], "audience": p["audience"][:200], "audience_type": p["audience_type"],
                     "geo": p["geo"][:120], "format": "", "creative_id": "", "theme": p["theme"][:200], "parse_method": p["parse_method"], "parse_confidence": p["parse_confidence"],
                     "first_date": r.first_date or None, "last_date": r.last_date or None, "spend": float(r.spend), "campaign_ext_id": r.campaign_ext_id})
        if not p["funnel_stage"]:
            unsure.append({"entity_key": key, "platform": r.platform, "campaign": r.campaign, "spend": float(r.spend),
                           "why": "no funnel word, objective word or campaign type in the name, and the platform reports no objective"})

    # ad sets and ads inherit the campaign's reading; their own names add audience, format and creative
    sets = ent[ent["adset"] != ""].groupby(["platform", "campaign", "adset"], sort=False).agg(
        account_id=("account_id", "first"), audience=("audience", "max"), spend=("spend_audit", "sum"), first_date=("first_date", "min"), last_date=("last_date", "max")).reset_index()
    for r in sets.itertuples(index=False):
        p = parsed[(r.platform, r.campaign)]
        a_type = _audience_type(r.adset) or _audience_type(r.audience) or p["audience_type"]
        geo = " ".join(t for t in split_tokens(r.adset) if _is_geo(t)) or p["geo"]
        rows.append({"platform": r.platform, "account_id": r.account_id, "campaign": r.campaign, "adset": r.adset, "ad": "", "level": "adset", "entity_key": entity_key(r.platform, r.campaign, r.adset),
                     "campaign_type": p["campaign_type"], "objective": p["objective"], "funnel_stage": p["funnel_stage"], "audience": (r.audience or r.adset)[:200], "audience_type": a_type,
                     "geo": geo[:120], "format": "", "creative_id": "", "theme": p["theme"][:200], "parse_method": p["parse_method"], "parse_confidence": p["parse_confidence"],
                     "first_date": r.first_date or None, "last_date": r.last_date or None, "spend": float(r.spend)})
    ads = ent[ent["ad"] != ""].groupby(["platform", "campaign", "adset", "ad"], sort=False).agg(
        account_id=("account_id", "first"), ad_ext_id=("ad_ext_id", "max"), format=("format", "max"), narrative=("narrative", "max"), audience=("audience", "max"),
        spend=("spend_audit", "sum"), first_date=("first_date", "min"), last_date=("last_date", "max")).reset_index()
    for r in ads.itertuples(index=False):
        p = parsed[(r.platform, r.campaign)]
        fmt = str(r.format or "").lower() or (_lookup(" ".join(split_tokens(r.ad)), FORMAT_WORDS) or "")
        rows.append({"platform": r.platform, "account_id": r.account_id, "campaign": r.campaign, "adset": r.adset, "ad": r.ad, "level": "ad", "entity_key": entity_key(r.platform, r.campaign, r.adset, r.ad),
                     "campaign_type": p["campaign_type"], "objective": p["objective"], "funnel_stage": p["funnel_stage"], "audience": (r.audience or p["audience"])[:200],
                     "audience_type": _audience_type(r.adset) or p["audience_type"], "geo": p["geo"][:120], "format": fmt, "creative_id": (r.ad_ext_id or r.ad)[:200],
                     "theme": (r.narrative or p["theme"])[:200], "parse_method": p["parse_method"], "parse_confidence": p["parse_confidence"],
                     "first_date": r.first_date or None, "last_date": r.last_date or None, "spend": float(r.spend)})
    seen, entities = set(), []
    for r in rows:                      # entity_key is unique per audit: two accounts with the same names fold into one
        if r["entity_key"] not in seen:
            seen.add(r["entity_key"])
            entities.append(r)
    log("Read %d campaign name(s): %d by the naming convention, %d by rules, %d from platform settings, %d left unsure" % (
        len(camp), by_method.get("convention", 0), by_method.get("rules", 0), by_method.get("settings", 0), len(unsure)))

    # GA4 → platform campaign, once
    ga4_map = []
    if inp.get("ga4_csv"):
        g = pd.read_csv(inp["ga4_csv"], dtype=str, keep_default_na=False)
        os.remove(inp["ga4_csv"])
        clist = [{"platform": r["platform"], "campaign": r["campaign"], "campaign_ext_id": r.get("campaign_ext_id", "")} for r in rows if r["level"] == "campaign"]
        g["sessions"] = pd.to_numeric(g["sessions"], errors="coerce").fillna(0.0)
        for r in g.itertuples(index=False):
            plat = ga4_platform(r.source_medium, r.channel)
            mp, mc, how = match_ga4(r.ga4_campaign, plat, clist)
            ga4_map.append({"source_medium": r.source_medium, "ga4_campaign": r.ga4_campaign, "platform": mp or plat, "campaign": mc, "match": how, "sessions": float(r.sessions)})
        n_m = sum(1 for m in ga4_map if m["match"] != "unmatched")
        log("Tied %d of %d GA4 paid campaign string(s) to a platform campaign" % (n_m, len(ga4_map)))
    return {"entities": entities, "unsure": sorted(unsure, key=lambda u: -u["spend"]), "by_method": by_method, "rates": rates, "ga4_map": ga4_map,
            "convention": {"delim": conv["delim"], "slots": [s if isinstance(s, str) else s[0] for s in conv["slots"]]} if conv else None}


COMMANDS = {"features_parse": cmd_parse}
