"""Brand relevance gate — the ONE place that decides whether a keyword, a topic or a cluster belongs in this brand's
strategy. Pure code: no network, no model. Search volume is never a reason to keep a keyword.

A keyword is kept only when it connects directly to the brand, its category or its product lines:

    brand      names the brand
    core       contains an anchor term of the category / product lines, or a whole seed keyword or product name
    adjacent   two or more qualifier terms the brand's own site and seed keywords use with the category
    review     a single weak signal (one qualifier, first-party clicks, a keyword tool calling it related) — kept ONLY
               when the model judge admits it; with no model it is left out
    off        everything else, anything the brief says the brand must not be associated with, and anything
               inappropriate for a brand (adult, drugs, gambling, piracy) unless that is the brand's own category

The gate is built from the brief (category, seed keywords, named keywords, brand terms, negative terms), the brand's
own pages (product names, titles, headings) and its own clicked Search Console queries. The bridge passes those to
every command as `_relevance`; `python -m scm` activates the gate before the command runs, so every agent's code
reaches the same gate through `active()`.
"""
import json, os, re

_HERE = os.path.dirname(os.path.abspath(__file__))
with open(os.path.join(_HERE, "relevance_block.json")) as _f:
    _BLOCK = json.load(_f)
BLOCK_RX = re.compile(_BLOCK["pattern"], re.I)

# Words that say nothing about the topic: buying words, question words, qualifiers of quality, place and time.
GENERIC = set("""
a an the of in on for to and or is are was were be with my your our at by from as it its this that these those vs versus
how what which why when where who whom can could does do did should will would may might has have had get make made use used using
best top good better great cheap cheapest cheaper affordable budget premium luxury quality original genuine authentic pure natural organic fresh new latest old
buy buying purchase order shop shopping store stores online offline price prices pricing cost costs rate rates offer offers deal deals discount sale coupon free delivery shipping
near me nearby nearme open now today tonight year years month months week day days time times
review reviews rating ratings compare comparison alternative alternatives list guide tips ideas meaning definition full form details information info about
india indian usa uk us world global local city cities state country
brand brands company companies manufacturer manufacturers supplier suppliers dealer dealers distributor wholesale retail
pack packs packet combo set kit box bottle jar pouch size small large big mini gm g kg ml l ltr litre liter pcs piece pieces
benefits benefit uses side effects advantages disadvantages types type kinds kind difference between and without with
recipe recipes homemade home made easy simple quick step steps
image images photo photos pic pics video videos pdf download app login contact number address email customer care service services
one two three four five six seven eight nine ten first second
""".split())

VERDICTS_KEPT = ("brand", "core", "adjacent")


def tokens(s):
    """Lower-case word tokens (any script), simple plurals folded."""
    out = []
    for t in re.findall(r"[^\W_]+", (s or "").lower(), re.UNICODE):
        if len(t) > 3 and t.endswith("ies"):
            t = t[:-3] + "y"
        elif len(t) > 3 and t.endswith("es") and t[-3] in "sxz":
            t = t[:-2]
        elif len(t) > 3 and t.endswith("s") and not t.endswith("ss"):
            t = t[:-1]
        out.append(t)
    return out


def topical(s):
    """The tokens of `s` that can carry a topic (generic words, numbers and single letters dropped)."""
    return [t for t in tokens(s) if t not in GENERIC and not t.isdigit() and len(t) > 1]


def _word_rx(terms):
    terms = sorted(set((t or "").strip().lower() for t in terms or [] if t and str(t).strip()), key=len, reverse=True)
    return re.compile(r"(^|[^a-z0-9])(%s)([^a-z0-9]|$)" % "|".join(re.escape(t) for t in terms)) if terms else None


class Gate:
    def __init__(self, p=None):
        p = p or {}
        self.brand = p.get("brand") or ""
        self.category = p.get("category") or ""
        self.is_demo = bool(p.get("is_demo"))
        self.brand_rx = _word_rx(list(p.get("brand_terms") or []) + ([self.brand] if self.brand else []))
        self.negative_rx = _word_rx(p.get("negative_terms"))
        self.competitor_tok = set(t for n in p.get("competitor_names") or [] for t in topical(n))
        # Place names say nothing about the topic. Brand-name words are NOT dropped: a brand called "Northwind Cycles"
        # or "Levista Coffee" carries its category in its name, and a keyword naming the brand is judged "brand" first.
        drop = set(t for c in p.get("cities") or [] for t in tokens(c))

        def toks(s):
            return [t for t in topical(s) if t not in drop]

        seeds = [str(s) for s in list(p.get("seed_keywords") or []) + list(p.get("named_keywords") or []) if s and str(s).strip()]
        cats = [c for c in re.split(r"[,;/|&()\[\]]|\band\b", self.category.lower()) if c.strip()]
        pages = [x for x in p.get("pages") or [] if isinstance(x, (list, tuple)) and len(x) >= 2]
        products = [("%s %s" % (x[0] or "", x[1] or "")) for x in pages if len(x) >= 3 and str(x[2] or "") in ("product", "category")]
        queries = [(str(q[0]), float(q[1] or 0)) for q in p.get("queries") or [] if isinstance(q, (list, tuple)) and len(q) >= 2 and q[0]]
        queries = [(q, c) for q, c in queries if not (self.brand_rx is not None and self.brand_rx.search(q.lower()))]

        # ── anchors: the terms that name the category or a product line ──
        # A term is an anchor when the seeds / product names / clicked queries keep repeating it. A term that merely
        # travels with it ("filter" and "powder" beside "coffee", "electric" beside "scooter") is a qualifier, not an
        # anchor: on its own it also names things the brand does not sell (a water filter, an electric kettle).
        def pick(ordered, min_docs=3, share=0.4):
            ordered = [d for d in ordered if d]
            if not ordered:
                return set()
            cnt = {}
            for d in ordered:
                for t in set(d):
                    cnt[t] = cnt.get(t, 0) + 1
            top = max(cnt.values())
            if len(ordered) >= min_docs:
                cand = set(t for t, n in cnt.items() if n >= 0.6 * top and n >= max(2, share * len(ordered)))
            else:
                cand = set.intersection(*[set(d) for d in ordered]) or set(d[-1] for d in ordered)
            return compound(cand, ordered)

        def compound(cand, ordered):
            """Two candidates that almost always appear together form one compound: its head (the later word) is the anchor."""
            dropped = set()
            for x in sorted(cand):
                for y in sorted(cand):
                    if x >= y or x in dropped or y in dropped:
                        continue
                    either = [d for d in ordered if x in d or y in d]
                    both = [d for d in either if x in d and y in d]
                    if either and len(both) >= 0.8 * len(either):
                        y_later = sum(1 for d in both if d.index(y) > d.index(x))
                        dropped.add(x if 2 * y_later >= len(both) else y)
            return cand - dropped

        seed_docs, product_docs = [toks(s) for s in seeds], [toks(s) for s in products]
        docs = [set(d) for d in seed_docs + product_docs]
        evidence = [d for d in seed_docs + product_docs if d]
        df = {}
        for d in evidence:
            for t in set(d):
                df[t] = df.get(t, 0) + 1
        anchors, cat_phrases = set(), []
        for c in cats:
            ct = toks(c)
            if not ct:
                continue
            if len(ct) == 1:
                anchors.add(ct[0])
                continue
            # a category phrase ("electric two-wheelers", "filter coffee"): its head noun is the anchor and the whole
            # phrase is matched as one; a modifier ("electric", "filter") is never an anchor on the strength of the phrase
            anchors.add(ct[-1])
            cat_phrases.append(frozenset(ct))
        anchors.update(pick(seed_docs) if (len([d for d in seed_docs if d]) >= 3 or not anchors) else set())
        # The seed keywords are the brief's own statement of what the brand is about: a seed that names none of the
        # anchors found so far ("city bike" beside the category "Bicycles") contributes its head term.
        for d in seed_docs:
            if d and not (set(d) & anchors):
                anchors.add(d[-1])
        anchors.update(pick(product_docs, 3) if len([d for d in product_docs if d]) >= 3 else set())
        clicked_docs = [toks(q) for q, c in queries if c >= 1]
        if len([d for d in clicked_docs if d]) >= 8:
            # the words searchers already use to reach the brand's pages: a term in a fifth of the clicked queries, and
            # about as common as the commonest one, is how the market names the category ("cycle" beside "bicycle")
            anchors.update(t for t in pick(clicked_docs, 8, 0.2) if sum(1 for d in clicked_docs if t in d) >= 3)
        self.anchors = anchors

        # ── phrases: a whole seed keyword or product name inside the keyword ──
        self.phrases = [frozenset(d) for d in docs if len(d) >= 2] + cat_phrases
        self.exact = set(re.sub(r"\s+", " ", s.strip().lower()) for s in seeds)
        self.allow = set(re.sub(r"\s+", " ", str(s).strip().lower()) for s in p.get("allow") or [])

        # ── qualifiers: terms the seeds, product names, the brand's own pages and clicked queries use WITH an anchor ──
        qual = {}
        support_docs = docs + [set(toks("%s %s" % (x[0] or "", x[1] or ""))) for x in pages] + [set(toks(q)) for q, c in queries if c >= 1]
        seen = {}
        for d in support_docs:
            hit = bool(d & anchors)
            for t in d - anchors:
                a = seen.setdefault(t, [0, 0])
                a[0] += 1
                a[1] += 1 if hit else 0
        for t, (n, withc) in seen.items():
            if withc >= 1 and withc / float(n) >= 0.5 and t not in self.competitor_tok:
                qual[t] = withc
        self.qualifiers = set(qual)
        # first-party signal: the brand's own pages already earn clicks on these words (in any order, with any generic word around them)
        self._toks = toks
        self.clicked = set(frozenset(toks(q)) for q, c in queries if c >= 1) - {frozenset()}
        self.earned = set(frozenset(toks(q)) for q, c in queries if c >= 5) - {frozenset()}
        self.overrides = {str(k).strip().lower(): str(v) for k, v in (p.get("overrides") or {}).items()}
        # inappropriate terms are blocked unless they are the brand's own category
        self.own_block = set(t for t in anchors if BLOCK_RX.search(t))
        self.empty = not (anchors or self.phrases or self.exact)

    # ── the verdict ──
    def judge(self, keyword, hint=False):
        """→ (verdict, reason). `hint` = a keyword tool or a first-party signal calls it related (lets it reach review)."""
        k = re.sub(r"\s+", " ", (keyword or "").strip().lower())
        if not k:
            return "off", "empty"
        if self.negative_rx is not None and self.negative_rx.search(k):
            return "off", "contains a term the brief says the brand must not be associated with"
        rest = " ".join(t for t in re.findall(r"[^\W_]+", k, re.UNICODE) if not (self.own_block and (t in self.own_block or tokens(t)[0] in self.own_block)))
        if BLOCK_RX.search(rest):
            return "off", "not appropriate for the brand"
        ov = self.overrides.get(k)
        if ov == "off":
            return "off", "judged unrelated to the brand's category and product lines"
        if self.brand_rx is not None and self.brand_rx.search(k):
            return "brand", "names the brand"
        if k in self.exact or k in self.allow:
            return "core", "a seed or named keyword of the brief"
        tk = set(topical(k))
        if self.empty:
            # nothing to judge against (no category, no seeds, site not read): only the model can decide
            return ("adjacent", "admitted by the model judge") if ov == "on" else ("review", "the brief gives no category or seed keywords to check against")
        if tk & self.anchors:
            return "core", "names the category or a product line (%s)" % ", ".join(sorted(tk & self.anchors)[:3])
        for ph in self.phrases:
            if ph <= tk:
                return "core", "contains a seed keyword or product name"
        q = tk & self.qualifiers
        if len(q) >= 2:
            return "adjacent", "uses terms the brand's own pages use with its category (%s)" % ", ".join(sorted(q)[:3])
        if ov == "on":
            return "adjacent", "admitted by the model judge"
        if frozenset(self._toks(k)) in self.earned:
            # first-party proof: searchers of exactly these words already click through to the brand's own pages
            return "adjacent", "the brand's own pages already earn clicks on it (Search Console)"
        if q or hint or frozenset(self._toks(k)) in self.clicked:
            return "review", "only a weak link to the brand's category"
        if tk and tk <= self.competitor_tok:
            return "off", "names a competitor only"
        return "off", "no direct link to the brand's category or product lines"

    def keep(self, keyword):
        return self.judge(keyword)[0] in VERDICTS_KEPT

    def split(self, keywords):
        """→ (kept list, dropped {keyword: reason})."""
        kept, dropped = [], {}
        for k in keywords:
            v, why = self.judge(k)
            if v in VERDICTS_KEPT:
                kept.append(k)
            else:
                dropped[k] = why if v == "off" else "only a weak link to the brand's category, and no model judge confirmed it"
        return kept, dropped

    def describe(self):
        return {"anchors": sorted(self.anchors), "qualifiers": sorted(self.qualifiers)[:80], "phrases": len(self.phrases), "empty": self.empty}


class _Open:
    """No profile was passed (a unit test, a command outside a campaign): nothing is dropped except what is inappropriate."""
    empty, is_demo, anchors, qualifiers = True, False, set(), set()

    def judge(self, keyword, hint=False):
        return ("off", "not appropriate for the brand") if BLOCK_RX.search((keyword or "").lower()) else ("core", "no brand profile in this call")

    def keep(self, keyword):
        return self.judge(keyword)[0] != "off"

    def split(self, keywords):
        kept = [k for k in keywords if self.keep(k)]
        return kept, {k: "not appropriate for the brand" for k in keywords if k not in set(kept)}

    def describe(self):
        return {"anchors": [], "qualifiers": [], "phrases": 0, "empty": True}


_ACTIVE = _Open()


def activate(profile):
    """Called by `python -m scm` with the `_relevance` block of the command's input."""
    global _ACTIVE
    _ACTIVE = Gate(profile) if isinstance(profile, dict) and profile else _Open()
    return _ACTIVE


def active():
    return _ACTIVE


def on_topic(keyword):
    return _ACTIVE.keep(keyword)


def filter_frame(df, col, log=None, what="queries"):
    """Drop the rows of a pandas frame whose `col` is not on-topic. Empty strings are left alone."""
    if df is None or not len(df) or col not in df.columns:
        return df
    uniq = df[col].dropna().astype(str).unique().tolist()
    bad = set(k for k in uniq if k and not _ACTIVE.keep(k))
    if not bad:
        return df
    if log:
        log("relevance gate: %d of %d %s have no direct link to the brand's category or product lines - left out" % (len(bad), len(uniq), what))
    return df[~df[col].astype(str).isin(bad)]


def judge_cmd(inp):
    """{keywords: [...], hints: [...]} → {verdicts: [[keyword, verdict, reason]], profile: {...}}"""
    g = _ACTIVE
    hints = set(str(h).strip().lower() for h in inp.get("hints") or [])
    out = []
    for k in inp.get("keywords") or []:
        k2 = re.sub(r"\s+", " ", str(k or "").strip().lower())
        v, why = g.judge(k2, hint=k2 in hints)
        out.append([k, v, why])
    return {"verdicts": out, "profile": g.describe()}


COMMANDS = {"relevance_judge": judge_cmd}
