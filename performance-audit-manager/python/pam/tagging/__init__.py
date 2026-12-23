"""The tagging ladder for public ad copy, posts and comments (slice D).

Rung 1  rules      regex lexicons: theme, offer, hook and tone for ads; a lexicon sentiment for comments.
Rung 2  local      TF-IDF (character n-grams, so romanised Hindi and spelling variants still match) + nearest
                   theme centroid built from the items rung 1 was sure about; what is still unplaced is clustered
                   (k-means) so recurring unknown themes are visible.
Rung 3  model      only the items rungs 1-2 are unsure about are RETURNED as `unsure_ids` (capped, target about
                   10% of the items). The caller (TypeScript) sends those to a model; Python never calls one.

Every item carries `method` (rules | local) and `confidence` (0-1). No network, no paid call.
"""
import math
import re

from pam.util import log

# ───────────── lexicons ─────────────

THEME_LABEL = {
    "price_offer": "Price & offers", "finance_emi": "Finance & EMI", "exchange_upgrade": "Exchange & upgrade",
    "performance": "Performance & range", "features_tech": "Features & technology", "trial_demo": "Trial / test ride / demo",
    "availability_network": "Availability, stores & service network", "savings": "Savings & running cost",
    "sustainability": "Sustainability", "quality_trust": "Quality, safety & warranty", "launch_new": "Launch / new",
    "festive_seasonal": "Festive & seasonal", "social_proof": "Social proof", "brand_story": "Brand story & lifestyle", "other": "Other",
}

_T = {
    "price_offer": [r"₹\s?[\d,.]+\s*(?:off|discount|ki bachat)", r"\b\d{1,2}\s?%\s*off\b", r"\boffers?\b", r"\bdiscount", r"\bcashback\b", r"\bprice (?:drop|cut|starts?|starting)", r"\bstarting (?:at|from)\b", r"\bjust ₹", r"\bsirf ₹", r"\bdeal\b", r"\bsave ₹", r"\bbenefits? (?:up ?to|worth)", r"\bkam daam", r"\bsasta\b"],
    "finance_emi": [r"\bemi\b", r"\bno[- ]cost\b", r"\bzero down ?payment", r"\b0\s?% (?:interest|finance)", r"\bdown ?payment\b", r"\bfinanc", r"\bloan\b", r"\bper month\b", r"/month\b", r"\bkist\b", r"\binstal?lments?\b"],
    "exchange_upgrade": [r"\bexchange\b", r"\bupgrade\b", r"\btrade[- ]in\b", r"\bold (?:scooter|bike|phone|car|vehicle)", r"\bpurani?\b", r"\bbadlo\b", r"\bswap your\b"],
    "performance": [r"\b\d{2,3}\s?km(?:ph|/h)?\b", r"\brange\b", r"\btop speed\b", r"\bpick ?up\b", r"\bacceleration\b", r"\bpower(?:ful)?\b", r"\bmileage\b", r"\b0[- ]?(?:to|-)[- ]?\d{2}\b", r"\btorque\b", r"\bfast(?:er|est)?\b", r"\bperformance\b", r"\bcharge(?:s|d)? in \d"],
    "features_tech": [r"\bsmart\b", r"\btouch ?screen\b", r"\bdashboard\b", r"\bnavigation\b", r"\bapp\b", r"\bconnected\b", r"\bfeatures?\b", r"\btech(?:nology)?\b", r"\bbluetooth\b", r"\bota\b", r"\bsoftware\b", r"\bsensor", r"\bcruise control\b", r"\bai[- ]powered\b", r"\bdisplay\b"],
    "trial_demo": [r"\btest[- ]?ride", r"\btest[- ]?drive", r"\bbook (?:a |your )?(?:ride|demo|trial|slot)", r"\bfree trial\b", r"\bdemo\b", r"\btry (?:it|now|today)\b", r"\bride (?:it )?today\b", r"\bhome (?:test|demo)", r"\bchala ?ke dekho", r"\bsample\b"],
    "availability_network": [r"\bshowroom", r"\bdealer", r"\bstores?\b", r"\bnear you\b", r"\bnow in\b", r"\bservice (?:cent|network)", r"\bcharging (?:network|station|point|grid)", r"\bexperience cent", r"\bbattery swap", r"\bdelivery in\b", r"\bavailable (?:at|in|across)\b", r"\b\d+\+? (?:cities|outlets|stations)"],
    "savings": [r"\brunning cost", r"\bsave (?:up ?to|on|more|every)", r"\bpetrol\b", r"\bfuel\b", r"\bpaise? per km", r"\bper km\b", r"\bbachat\b", r"\bpaisa vasool\b", r"\bvalue for money\b", r"\bcost of ownership", r"\bsavings?\b"],
    "sustainability": [r"\bgreen\b", r"\beco[- ]?friendly\b", r"\bzero emission", r"\bsustainab", r"\bclean(?:er)? (?:air|energy|ride|mobility)", r"\bplanet\b", r"\bpollution", r"\bcarbon\b", r"\bparyavaran\b"],
    "quality_trust": [r"\bwarranty\b", r"\bsafe(?:ty|r|st)?\b", r"\btrusted?\b", r"\bbharosa\b", r"\breliab", r"\bdurab", r"\bbuilt to last", r"\bquality\b", r"\bcertified\b", r"\bguarantee", r"\bip6\d\b", r"\bmetal body\b", r"\byears? of\b", r"\bmazboot\b"],
    "launch_new": [r"\bintroducing\b", r"\ball[- ]new\b", r"\bnew launch", r"\blaunch(?:ed|ing)?\b", r"\bnow (?:here|available|live)\b", r"\bjust (?:arrived|dropped|landed)", r"\bmeet the\b", r"\bunveil", r"\bnaya\b", r"\bpre[- ]?book", r"\bbookings? open"],
    "festive_seasonal": [r"\bdiwali\b", r"\bfestiv", r"\bdussehra\b", r"\bnavratri\b", r"\bonam\b", r"\bpongal\b", r"\beid\b", r"\bchristmas\b", r"\bnew year\b", r"\bmonsoon\b", r"\bsummer\b", r"\bindependence day\b", r"\byear[- ]end\b", r"\btyohaa?r\b", r"\bdhanteras\b"],
    "social_proof": [r"\b\d[\d,.]*\s?(?:lakh|lac|crore|million|k)\+? (?:riders|customers|users|families|owners|indians)", r"\brated\b", r"\breviews?\b", r"\baward", r"\bno\.? ?1\b", r"\b#1\b", r"\bbest[- ]selling\b", r"\bcustomers? (?:say|love)", r"\btestimonial", r"\bindia'?s (?:favou?rite|most)"],
    "brand_story": [r"\bstory\b", r"\bjourney\b", r"\bsince \d{4}\b", r"\blegacy\b", r"\bheritage\b", r"\bmade in india\b", r"\bdesigned in\b", r"\bfreedom\b", r"\bstyle\b", r"\blifestyle\b", r"\biconic\b", r"\bfeel(?:ing)?\b", r"\bdream", r"\bproud\b", r"\bapna\b"],
}
_THEME_RX = dict((k, [re.compile(p, re.I) for p in v]) for k, v in _T.items())

_OFFER_RX = [
    (re.compile(r"((?:flat |up ?to |upto )?₹\s?[\d,.]+\s?(?:k|lakh)?\s*(?:off|discount|cashback|benefits?|exchange bonus|bonus))", re.I), None),
    (re.compile(r"((?:benefits?|savings?|offers?|bonus) (?:of |worth )?(?:up ?to |upto )?₹\s?[\d,.]+\s?(?:k|lakh)?)", re.I), None),
    (re.compile(r"((?:flat |up ?to |upto )?\d{1,2}\s?% (?:off|cashback|discount))", re.I), None),
    (re.compile(r"(emi (?:from|starting|starts)(?: at| from)? ₹\s?[\d,.]+)", re.I), None),
    (re.compile(r"(no[- ]cost emi|zero down ?payment|0\s?% (?:interest|finance)|₹\s?0 down ?payment)", re.I), None),
    (re.compile(r"(exchange (?:bonus|offer|benefit)s?)", re.I), None),
    (re.compile(r"(free (?:[a-z-]+ ){0,2}(?:helmet|charger|accessor(?:y|ies)|service|insurance|delivery|installation|warranty|test ride|trial|sample|registration))", re.I), None),
    (re.compile(r"(extended warranty|\d[- ]year warranty)", re.I), None),
]
_HOOK_RX = [
    ("question", re.compile(r"\?\s*(?:$|[A-Z\n])|^(?:why|what|how|kya|kyun|ready|tired|still|looking|thinking)\b", re.I | re.M)),
    ("urgency", re.compile(r"\b(?:hurry|limited|last (?:few|chance|day)|ends? (?:soon|today|tonight|on)|only till|today only|offer valid|jaldi|abhi|don'?t miss|while stocks)\b", re.I)),
    ("number_led", re.compile(r"^\W*(?:₹\s?)?\d", re.I)),
    ("social_proof", re.compile(r"\b(?:lakh|crore|million)\+? (?:riders|customers|users|owners|families)|rated \d|\bno\.? ?1\b|#1\b|award", re.I)),
    ("new", re.compile(r"\b(?:introducing|all[- ]new|new|launch(?:ed|ing)?|meet the|naya|now here)\b", re.I)),
    ("comparison", re.compile(r"\b(?:vs\.?|versus|better than|unlike|why pay|compare|switch (?:to|from)|petrol se)\b", re.I)),
    ("how_to", re.compile(r"\bhow to\b|\b\d (?:steps|ways|reasons|tips)\b|\bkaise\b", re.I)),
    ("benefit", re.compile(r"\b(?:save|get|enjoy|win|unlock|ride|own|bachao|pao)\b", re.I)),
]
_TONE = {
    "urgent": re.compile(r"\b(?:hurry|limited|last|ends?|today only|now|don'?t miss|jaldi|abhi|book now)\b|!{1,}", re.I),
    "promotional": re.compile(r"₹|%\s?off|\boffers?\b|\bemi\b|cashback|discount|\bfree\b|\bbonus\b|\bdeal\b", re.I),
    "aspirational": re.compile(r"\b(?:dream|future|freedom|bold|iconic|own the|beyond|imagine|style|statement|proud|rule the)\b", re.I),
    "informative": re.compile(r"\b(?:km|kmph|range|warranty|features?|specs?|charging|battery|litre|mah|kw|inch|years?|how|learn|know more|details)\b", re.I),
    "playful": re.compile(r"\b(?:fun|yaar|mast|scene|vibe|chill|zip|zoom|lol|oye|boss|bindaas|swag)\b|😎|😂|🔥|😜", re.I),
    "emotional": re.compile(r"\b(?:family|love|care|together|safe|home|memories|parents|maa|papa|dil|trust|bharosa|apna)\b|❤️|🙏", re.I),
}

# English + romanised Hindi (Hinglish) + a few Devanagari forms.
_POS = set("""good great awesome amazing excellent love loved loving nice best superb fantastic perfect happy satisfied smooth comfortable worth recommend recommended
 impressive beautiful stylish reliable fast solid wow brilliant thanks thank helpful premium value super cool favourite favorite pleased
 accha acha achha achhi acchi badhiya badiya mast zabardast jabardast shandar shaandar sahi khush pasand kamaal dhansu bindaas paisavasool vasool lajawab behtareen sundar tagda ekdum
 अच्छा बढ़िया शानदार मस्त जबरदस्त बेहतरीन""".split())
_NEG = set("""bad worst poor terrible horrible awful hate hated useless waste pathetic disappointed disappointing slow broken faulty defective issue issues problem problems
 fraud scam cheat cheated fake overpriced costly expensive delay delayed refund complaint complaints fail failed failing never worse rude unhappy regret breakdown fire stuck dead ridiculous
 bekar bekaar ghatiya bakwas bakwaas kharab kharaab dhokha dhoka faltu fazool mehnga mehenga mahanga ganda bura pareshan pareshaan ghatia loot thagi tatti wahiyat nakli bekaar
 बेकार घटिया खराब बकवास धोखा""".split())
_NEGATORS = set("not no never nahi nahin nai mat na nope cannot cant can't don't dont doesn't doesnt didn't didnt isn't isnt wasn't won't wont without नहीं मत".split())
_INTENS = set("very really so too bahut bohot bahot ekdum extremely totally highly kaafi kafi bilkul बहुत".split())
_POS_EMOJI = re.compile("[\U0001F60D\U0001F44D\U0001F525❤\U0001F60A\U0001F970\U0001F44F\U0001F64C\U0001F929\U0001F4AF⭐\U0001F31F]")
_NEG_EMOJI = re.compile("[\U0001F621\U0001F620\U0001F44E\U0001F92E\U0001F624\U0001F61E\U0001F62D\U0001F92C\U0001F4A9\U0001F612]")
_ENQUIRY = re.compile(r"\b(?:price|cost|kitna|kitne|kitni|kab|kaha|kahan|available|availability|showroom|dealer|emi|on[- ]road|details?|contact|number|pp|dm)\b", re.I)
_TOKEN = re.compile(r"[a-zA-Z']+|[ऀ-ॿ]+")


def _text(it):
    return ((it.get("headline") or "") + " . " + (it.get("text") or it.get("body") or "")).strip(" .")


def theme_scores(text):
    """Number of distinct lexicon patterns that hit, per theme."""
    out = {}
    for k, rxs in _THEME_RX.items():
        n = sum(1 for rx in rxs if rx.search(text))
        if n:
            out[k] = n
    return out


def rule_theme(text):
    """→ (theme | None, confidence, tied[]). Sure when one theme leads by at least one pattern."""
    sc = theme_scores(text)
    if not sc:
        return None, 0.0, []
    ranked = sorted(sc.items(), key=lambda kv: (-kv[1], kv[0]))
    top, s1 = ranked[0]
    s2 = ranked[1][1] if len(ranked) > 1 else 0
    if s1 - s2 >= 1:
        return top, min(0.97, 0.72 + 0.08 * s1 + 0.05 * (s1 - s2)), []
    return top, 0.5, [k for k, v in ranked if v == s1]


def offer_of(text):
    for rx, _ in _OFFER_RX:
        m = rx.search(text)
        if m:
            return re.sub(r"\s+", " ", m.group(1)).strip().lower()
    return None


def hook_of(text):
    head = text.split(" . ")[0] if " . " in text else text
    for name, rx in _HOOK_RX:
        if rx.search(head):
            return name
    for name, rx in _HOOK_RX:
        if rx.search(text):
            return name
    return "statement"


def tone_of(text):
    sc = dict((k, len(rx.findall(text))) for k, rx in _TONE.items())
    best = max(sc.items(), key=lambda kv: (kv[1], kv[0] == "informative"))
    return best[0] if best[1] > 0 else "informative"


def sentiment_of(text):
    """Lexicon sentiment for English and Hinglish → (score −1…1, confidence, unsure)."""
    toks = [t.lower() for t in _TOKEN.findall(text or "")]
    pos = neg = 0.0
    hits = 0
    for i, t in enumerate(toks):
        val = 1.0 if t in _POS else -1.0 if t in _NEG else 0.0
        if not val:
            continue
        hits += 1
        window = toks[max(0, i - 3):i]
        # "accha nahi hai": Hindi negation follows the word; English negation precedes it.
        after = toks[i + 1:i + 3]
        if any(w in _NEGATORS for w in window) or any(w in ("nahi", "nahin", "nai", "नहीं") for w in after):
            val = -val
        if any(w in _INTENS for w in window):
            val *= 1.5
        if val > 0:
            pos += val
        else:
            neg += -val
    pe, ne = len(_POS_EMOJI.findall(text or "")), len(_NEG_EMOJI.findall(text or ""))
    pos += 0.8 * pe
    neg += 0.8 * ne
    hits += pe + ne
    if hits == 0:
        if _ENQUIRY.search(text or "") or (text or "").strip().endswith("?"):
            return 0.0, 0.7, False          # an enquiry: neutral, and we are fairly sure
        return 0.0, 0.3, True
    score = (pos - neg) / (pos + neg) if (pos + neg) else 0.0
    if pos > 0 and neg > 0 and abs(score) < 0.34:
        return round(score, 3), 0.45, True  # mixed
    return round(max(-1.0, min(1.0, score)), 3), min(0.9, 0.6 + 0.1 * min(hits, 3)), False


# ───────────── the ladder ─────────────

def _local_step(texts, sure_idx, sure_labels, open_idx):
    """TF-IDF + nearest theme centroid. → {idx: (label, top_sim, margin)} for open_idx, and clusters of what stays open."""
    import numpy as np
    from sklearn.feature_extraction.text import TfidfVectorizer
    from sklearn.preprocessing import normalize

    out, clusters = {}, []
    if not open_idx or len(texts) < 6:
        return out, clusters
    try:
        vec = TfidfVectorizer(analyzer="char_wb", ngram_range=(2, 5), min_df=1, sublinear_tf=True, lowercase=True, max_features=40000)
        X = vec.fit_transform(texts)
    except ValueError:
        return out, clusters
    labels = sorted(set(sure_labels))
    cents, names = [], []
    for lab in labels:
        rows = [i for i, l in zip(sure_idx, sure_labels) if l == lab]
        if len(rows) >= 3:
            cents.append(np.asarray(X[rows].mean(axis=0)))
            names.append(lab)
    if cents:
        C = normalize(np.vstack(cents))
        S = (X[open_idx] @ C.T)
        S = np.asarray(S.todense()) if hasattr(S, "todense") else np.asarray(S)
        for row, i in enumerate(open_idx):
            order = np.argsort(-S[row])
            t1 = float(S[row, order[0]])
            t2 = float(S[row, order[1]]) if len(order) > 1 else 0.0
            out[i] = (names[int(order[0])], t1, t1 - t2)
    # What the centroids could not place is clustered, so a recurring unknown theme is visible to a person.
    left = [i for i in open_idx if i not in out or out[i][1] < 0.16]
    if len(left) >= 8:
        from sklearn.cluster import KMeans
        k = max(2, min(4, len(left) // 4))
        wv = TfidfVectorizer(analyzer="word", ngram_range=(1, 2), min_df=1, stop_words="english", max_features=4000)
        try:
            W = wv.fit_transform([texts[i] for i in left])
            km = KMeans(n_clusters=k, n_init=5, random_state=7).fit(W)
            terms = wv.get_feature_names_out()
            for c in range(k):
                members = [left[j] for j in range(len(left)) if km.labels_[j] == c]
                top = [terms[t] for t in km.cluster_centers_[c].argsort()[::-1][:5]]
                clusters.append({"id": c, "size": len(members), "terms": top, "members": members})
        except ValueError:
            pass
    return out, clusters


def run(inp):
    """{items:[{id, kind:'ad'|'post'|'comment', headline?, text}] | path (CSV with those columns), max_model_share?: 0.1, max_model?: int}
    → {items:[{id, kind, theme, offer, hook, tone, sentiment, method, confidence, unsure}], unsure_ids[], stats, clusters[], theme_labels}"""
    items = inp.get("items")
    if items is None and inp.get("path"):
        import os
        import pandas as pd
        df = pd.read_csv(inp["path"], dtype=str, keep_default_na=False)
        try:
            os.remove(inp["path"])
        except OSError:
            pass
        items = df.to_dict(orient="records")
    items = items or []
    share = float(inp.get("max_model_share", 0.10))
    n = len(items)
    if not n:
        return {"items": [], "unsure_ids": [], "stats": {"n": 0, "by_method": {"rules": 0, "local": 0}, "unsure": 0, "unsure_share": None, "sent_to_model_cap": 0}, "clusters": [], "theme_labels": THEME_LABEL}

    texts = [_text(it) for it in items]
    out = [None] * n
    sure_idx, sure_labels, open_idx, tied = [], [], [], {}
    for i, it in enumerate(items):
        kind = (it.get("kind") or "ad").lower()
        t = texts[i]
        if kind == "comment":
            s, conf, unsure = sentiment_of(t)
            out[i] = {"id": it.get("id"), "kind": kind, "theme": None, "offer": None, "hook": None, "tone": None, "sentiment": s, "method": "rules", "confidence": conf, "unsure": unsure}
            continue
        theme, conf, ties = rule_theme(t)
        rec = {"id": it.get("id"), "kind": kind, "theme": theme, "offer": offer_of(t), "hook": hook_of(t), "tone": tone_of(t), "sentiment": None, "method": "rules", "confidence": round(conf, 3), "unsure": False}
        if kind == "post":
            rec["sentiment"] = sentiment_of(t)[0]
        out[i] = rec
        if theme and not ties:
            sure_idx.append(i)
            sure_labels.append(theme)
        else:
            open_idx.append(i)
            tied[i] = ties

    local, clusters = _local_step(texts, sure_idx, sure_labels, open_idx)
    for i in open_idx:
        rec = out[i]
        ties = tied.get(i) or []
        got = local.get(i)
        if got:
            lab, t1, margin = got
            if ties and lab in ties and t1 >= 0.08:
                rec.update(theme=lab, method="local", confidence=round(min(0.88, 0.7 + t1), 3))
                continue
            if not ties and t1 >= 0.2 and margin >= 0.03:
                rec.update(theme=lab, method="local", confidence=round(min(0.85, 0.5 + t1 + 2 * margin), 3))
                continue
            if ties and t1 >= 0.2 and margin >= 0.05:
                rec.update(theme=lab, method="local", confidence=round(min(0.8, 0.45 + t1 + 2 * margin), 3))
                continue
        # Neither the rules nor the local model can place it.
        rec.update(theme=(ties[0] if ties else "other"), method=("rules" if ties else "local"), confidence=(0.45 if ties else 0.3), unsure=True)

    for c in clusters:
        c["member_ids"] = [items[i].get("id") for i in c.pop("members")]

    unsure = sorted([r for r in out if r["unsure"]], key=lambda r: r["confidence"])
    cap = int(inp["max_model"]) if inp.get("max_model") is not None else int(math.ceil(share * n))
    unsure_ids = [r["id"] for r in unsure[:max(0, cap)]]
    by = {"rules": sum(1 for r in out if r["method"] == "rules" and not r["unsure"]), "local": sum(1 for r in out if r["method"] == "local" and not r["unsure"])}
    log("tagging ladder: %d item(s) — %d by rules, %d by the local model, %d unsure (%.0f%%); %d go to a model at most" % (n, by["rules"], by["local"], len(unsure), 100.0 * len(unsure) / n, len(unsure_ids)))
    return {"items": out, "unsure_ids": unsure_ids, "stats": {"n": n, "by_method": by, "unsure": len(unsure), "unsure_share": round(len(unsure) / float(n), 4), "sent_to_model_cap": cap},
            "clusters": clusters, "theme_labels": THEME_LABEL}


COMMANDS = {"tagging_run": run}
