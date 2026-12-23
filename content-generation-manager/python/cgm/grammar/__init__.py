"""Grammar, spelling and typography check for a markdown draft. Four tools, each optional and each reported in `tools`:

  languagetool  the public LanguageTool HTTP API (online only): grammar, punctuation, spelling, typography
  spellchecker  pyspellchecker, offline: words LanguageTool did not cover, or everything when offline
  dictionary    api.dictionaryapi.dev (online only): confirms a word pyspellchecker does not know before it is called a misspelling
  rules         checks written here: doubled words, double spaces, space before / missing after punctuation, a/an,
                lower-case sentence starts, unbalanced brackets and quotes, mixed British/American spelling, tense mixing

The markdown is reduced to plain text for checking with a character map back to the original, so every issue's
`offset` / `length` addresses the markdown the caller sent and a fix can be applied to it directly (grammar_apply).

  grammar_check  → issues, counts, tools, auto_fixable
  grammar_apply  → applies [{offset, length, replacement}] right to left
  grammar_auto   → check, apply every high-confidence single-replacement fix, re-check the offline rules
"""
import re

from cgm.util import log

LT_URL = "https://api.languagetool.org/v2/check"
DICT_URL = "https://api.dictionaryapi.dev/api/v2/entries/en/%s"
LT_CHUNK = 18000
LT_MAX_REQUESTS = 20
DICT_MAX = 25
CATEGORIES = ["spelling", "grammar", "punctuation", "style", "typography", "consistency"]
ALL_TOOLS = ["languagetool", "spellchecker", "dictionary", "rules"]

_DICT_CACHE = {}
_SPELL = {}

_PROTECT = re.compile(r"https?://\S+|www\.\S+|\S+@\S+\.\S+|(?<!\w)[#@]\w+|\b[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.(?:com|in|org|net|io|co|uk|ai|app|dev|edu|gov|info|biz|me|us|au|shop|store)\b(?:/\S*)?", re.I)

INDIAN = set("""lakh lakhs crore crores crorepati prepone preponed chai chaiwala masala dal daal roti rotis paneer ghee kurta kurtas saree sarees sari saris
dhoti lehenga lehengas salwar kameez dupatta rupee rupees paisa paise diwali deepavali holi pongal onam eid navratri dussehra pooja puja namaste desi
jugaad biryani dosa dosas idli idlis sambar chutney tiffin godown pandal mehndi rangoli kirana bazaar rickshaw autorickshaw dabba thali tadka atta
maida besan jaggery kadai tandoor tandoori naan paratha parathas chapati chapatis samosa samosas pakora pakoras lassi kulfi sabzi khichdi ayurveda
ayurvedic panchayat taluk tehsil swadeshi mandi mela yatra ashram guru bhai didi aunty ji shaadi sangeet haldi mithai ladoo laddu barfi halwa
kheer payasam rasam poha upma vada pav bhaji chaat pani puri bhel dhaba sarpanch zamindar crores agarbatti diya diyas kolam bindi mangalsutra
filter kaapi elaichi adrak tulsi neem amla haldi jeera methi hing ajwain basmati sona masoori toor urad moong chana rajma""".split())

GB_OK = set("""whilst amongst learnt spelt burnt dreamt leant tyre tyres kerb cheque cheques cosy programme programmes storey storeys aluminium moustache
pyjamas plough draught mum mums practise practised practising licence defence offence pretence sceptical sceptic jewellery aeroplane maths ageing
judgement fulfil enrol skilful wilful instalment manoeuvre centre centres centred metre metres litre litres fibre fibres theatre theatres calibre sombre
spectre lustre kilometre kilometres millimetre centimetre centimetres grey mould smoulder tonne tonnes queue queued catalogue dialogue analogue
favourite favourites colour colours coloured flavour flavours flavoured neighbour neighbours neighbourhood honour labour behaviour humour rumour
harbour vapour savoury odour tumour rigour vigour endeavour organisation organisations realise realised specialise specialised travelling travelled
traveller cancelled cancelling modelling labelled labelling fuelled counsellor marvellous woollen grey cosier yoghurt doughnut chilli kerbside
towards afterwards forwards backwards upwards arse nappy lorry petrol pavement crisps biscuit biscuits trousers""".split())

MODERN_OK = set("""wifi smartphone smartphones website websites blog blogs blogger bloggers online offline email emails app apps login signup checkout ecommerce
seo url urls hashtag hashtags influencer influencers podcast podcasts vlog vlogs emoji emojis selfie selfies startup startups webinar webinars internet
google googled youtube instagram linkedin facebook whatsapp tiktok pinterest username homepage dropdown screenshot screenshots backlink backlinks
wellness skincare haircare takeaway takeaways lifestyle workflow workflows onboarding dataset datasets metadata analytics chatbot chatbots ai api ui ux
faq faqs diy ok okay etc vs pdf html css javascript python microsoft iphone android ios bluetooth usb gps cctv atm upi gst kyc otp emi sms qr
crowdfunding fintech edtech healthtech saas b2b b2c roi kpi kpis crm cms ctr cpc serp serps longform shortlist sitemap unsubscribe upsell
decaf matcha oolong chai kombucha latte espresso barista vegan gluten probiotic probiotics superfood superfoods airfryer meal-prep""".split())

# British stem → American stem, used for the mixed-spelling check (suffix lists keep it to real words)
_VARIANT_STEMS = [
    ("colour", "color"), ("flavour", "flavor"), ("favour", "favor"), ("honour", "honor"), ("labour", "labor"), ("neighbour", "neighbor"),
    ("behaviour", "behavior"), ("humour", "humor"), ("rumour", "rumor"), ("harbour", "harbor"), ("odour", "odor"), ("vapour", "vapor"),
    ("savour", "savor"), ("endeavour", "endeavor"),
]
_ISE_STEMS = ["organ", "real", "recogn", "optim", "custom", "personal", "special", "priorit", "minim", "maxim", "emphas", "summar", "apolog", "categor",
              "character", "util", "final", "standard", "modern", "normal", "visual", "memor", "author", "critic", "symbol", "capital", "local",
              "global", "central", "digit", "monet", "harmon", "familiar", "general", "legal", "mobil", "stabil", "steril", "subsid", "sympath", "civil",
              "commercial", "crystall", "energ", "fertil", "hospital", "immun", "material", "neutral", "popular", "public", "rational", "revolution",
              "social", "theor", "vapor", "moistur", "tender", "pressur", "caramel", "pasteur"]
_VARIANT_WORDS = [
    ("centre", "center"), ("centres", "centers"), ("centred", "centered"), ("litre", "liter"), ("litres", "liters"), ("theatre", "theater"),
    ("theatres", "theaters"), ("fibre", "fiber"), ("fibres", "fibers"), ("kilometre", "kilometer"), ("kilometres", "kilometers"),
    ("centimetre", "centimeter"), ("centimetres", "centimeters"), ("travelling", "traveling"), ("travelled", "traveled"), ("traveller", "traveler"),
    ("travellers", "travelers"), ("cancelled", "canceled"), ("cancelling", "canceling"), ("modelling", "modeling"), ("labelled", "labeled"),
    ("labelling", "labeling"), ("jewellery", "jewelry"), ("grey", "gray"), ("catalogue", "catalog"), ("catalogues", "catalogs"),
    ("defence", "defense"), ("offence", "offense"), ("aluminium", "aluminum"), ("cosy", "cozy"), ("plough", "plow"), ("mould", "mold"),
    ("ageing", "aging"), ("fulfil", "fulfill"), ("enrol", "enroll"), ("skilful", "skillful"), ("analyse", "analyze"), ("analysed", "analyzed"),
    ("analysing", "analyzing"), ("yoghurt", "yogurt"), ("doughnut", "donut"), ("pyjamas", "pajamas"), ("tyres", "tires"), ("programme", "program"),
    ("programmes", "programs"), ("favourite", "favorite"), ("favourites", "favorites"), ("neighbourhood", "neighborhood"),
]
_AN_CONSONANT_SOUND = re.compile(r"^(?:uni(?!n|m)|use|usa|usu|uti|ute|ubi|ura|uro|eu|ewe|one\b|once\b|one-|u-|uk\b|us\b|utopia|unanim)", re.I)
_A_VOWEL_SOUND = re.compile(r"^(?:hour|honest|honou?r|heir)", re.I)
_ABBR = set("e.g i.e etc vs mr mrs ms dr prof sr jr st no approx ca cf incl min max inc ltd co rs fig est dept ext vol pp ed eds".split())


# ── markdown → plain text with a map back ────────────────────────────────────────
def to_plain(md):
    """→ (plain, omap, list_starts) where omap[i] is the index in `md` of plain[i]."""
    md = md or ""
    keep = bytearray(b"\x01") * len(md)
    extra_nl, list_lines = set(), set()

    def mask(a, b):
        for i in range(max(0, a), min(len(md), b)):
            keep[i] = 0
    pos, in_code = 0, False
    for line in md.splitlines(True):
        body = line.rstrip("\r\n")
        end = pos + len(body)
        s = body.strip()
        if s.startswith("```") or s.startswith("~~~"):
            in_code = not in_code
            mask(pos, end)
        elif in_code or s.startswith("|") or re.match(r"^(?:-{3,}|\*{3,}|_{3,}|={3,})$", s):
            mask(pos, end)
        elif s:
            lead = len(body) - len(body.lstrip())
            mask(pos, pos + lead)
            rest = body[lead:]
            m = re.match(r"(?:>\s?)+", rest)
            if m:
                mask(pos + lead, pos + lead + m.end())
                lead += m.end()
                rest = body[lead:]
            m = re.match(r"#{1,6}[ \t]+", rest)
            if m:
                mask(pos + lead, pos + lead + m.end())
                t = re.search(r"[ \t]+#+[ \t]*$", rest)
                if t:
                    mask(pos + lead + t.start(), end)
                extra_nl.add(end)
            else:
                m = re.match(r"(?:[-*+•]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?", rest)
                if m:
                    mask(pos + lead, pos + lead + m.end())
                    extra_nl.add(end)
                    list_lines.add(pos + lead + m.end())
        pos += len(line)
    for m in re.finditer(r"!\[[^\]\n]*\]\([^)\n]*\)", md):
        mask(m.start(), m.end())
    for m in re.finditer(r"\[([^\]\n]+)\]\(([^)\n]*)\)", md):
        if m.start() > 0 and md[m.start() - 1] == "!":
            continue
        mask(m.start(), m.start() + 1)
        mask(m.start(1) + len(m.group(1)), m.end())
    for m in re.finditer(r"`[^`\n]*`|<[A-Za-z/][^>\n]*>", md):
        mask(m.start(), m.end())
    for m in re.finditer(r"\*\*|(?<!\w)__(?=\S)|(?<=\S)__(?!\w)|~~", md):
        mask(m.start(), m.end())
    for m in re.finditer(r"(?<![\w*\\])\*(?=[^\s*])|(?<=[^\s*\\])\*(?![\w*])|(?<![\w\\])_(?=[^\s_])|(?<=[^\s_\\])_(?!\w)", md):
        if keep[m.start()]:
            mask(m.start(), m.end())
    plain, omap, list_starts = [], [], set()
    for i, ch in enumerate(md):
        if i in list_lines:
            list_starts.add(len(plain))
        if keep[i]:
            plain.append(ch)
            omap.append(i)
        if ch == "\n" and (i in extra_nl or (i > 0 and md[i - 1] == "\r" and (i - 1) in extra_nl)):
            plain.append("\n")
            omap.append(i)
    return "".join(plain), omap, list_starts


class _Doc(object):
    def __init__(self, md):
        self.md = md or ""
        self.plain, self.omap, self.list_starts = to_plain(self.md)
        self.protected = [(m.start(), m.end()) for m in _PROTECT.finditer(self.plain)]

    def is_protected(self, a, b):
        for x, y in self.protected:
            if a < y and x < b:
                return True
        return False

    def issue(self, off, length, message, rule, category, replacements, source, confidence, need_contiguous=False):
        if length <= 0 or off < 0 or off + length > len(self.plain):
            return None
        o_start = self.omap[off]
        o_end = self.omap[off + length - 1] + 1
        flagged = self.plain[off:off + length]
        contiguous = self.md[o_start:o_end] == flagged
        if not contiguous:
            if need_contiguous:
                return None
            confidence = "low"   # the span crosses markdown markers: never auto-applied
        a, b = max(0, o_start - 40), min(len(self.md), o_end + 40)
        reps = []
        for r in replacements or []:
            if r is not None and r not in reps and r != self.md[o_start:o_end]:
                reps.append(r)
        return {"offset": o_start, "length": o_end - o_start, "context": re.sub(r"\s+", " ", self.md[a:b]).strip(), "text": self.md[o_start:o_end],
                "message": message, "rule": rule, "category": category if category in CATEGORIES else "grammar", "replacements": reps[:5],
                "source": source, "confidence": confidence, "_p": (off, off + length)}


# ── LanguageTool ───────────────────────────────────────────────────────────────
def _chunks(text, size):
    out, start = [], 0
    while start < len(text):
        end = min(len(text), start + size)
        if end < len(text):
            cut = text.rfind("\n\n", start + size // 2, end)
            if cut < 0:
                cut = text.rfind("\n", start + size // 2, end)
            if cut < 0:
                cut = text.rfind(". ", start + size // 2, end)
                cut = cut + 1 if cut >= 0 else -1
            if cut > start:
                end = cut
        out.append((start, text[start:end]))
        start = end
    return out


def _u16_index(chunk):
    """LanguageTool counts UTF-16 code units; → function mapping such an offset to a Python string index."""
    if not any(ord(c) > 0xFFFF for c in chunk):
        return lambda i: i
    table, u = {}, 0
    for i, c in enumerate(chunk):
        table[u] = i
        u += 2 if ord(c) > 0xFFFF else 1
    table[u] = len(chunk)
    return lambda i: table.get(i, table.get(i - 1, len(chunk)))


def _lt_category(match):
    rule = match.get("rule") or {}
    cat = ((rule.get("category") or {}).get("id") or "").upper()
    issue_type = (rule.get("issueType") or "").lower()
    if cat == "TYPOS" or issue_type == "misspelling":
        return "spelling"
    if cat in ("PUNCTUATION",):
        return "punctuation"
    if cat in ("TYPOGRAPHY",) or issue_type in ("typographical", "whitespace"):
        return "typography"
    if cat in ("STYLE", "REDUNDANCY", "PLAIN_ENGLISH", "WIKIPEDIA", "CREATIVE_WRITING", "REPETITIONS_STYLE", "TEXT_ANALYSIS") or issue_type == "style":
        return "style"
    if cat in ("BRITISH_ENGLISH", "AMERICAN_ENGLISH", "AMERICAN_ENGLISH_STYLE", "BRITISH_ENGLISH_STYLE"):
        return "consistency"
    return "grammar"


def _languagetool(doc, language, known, indian):
    import time
    import requests
    lt_lang = {"en-in": "en-GB", "en-gb": "en-GB", "en-us": "en-US", "en-au": "en-AU"}.get(language.lower(), language)
    issues, covered, notes, checked = [], [], [], 0
    chunks = [(s, c) for s, c in _chunks(doc.plain, LT_CHUNK) if c.strip()]
    if len(chunks) > LT_MAX_REQUESTS:
        notes.append("text needs %d requests; only the first %d were sent (public API limit of 20 per minute)" % (len(chunks), LT_MAX_REQUESTS))
    for start, chunk in chunks[:LT_MAX_REQUESTS]:
        resp, err = None, None
        for attempt in range(3):
            try:
                resp = requests.post(LT_URL, data={"text": chunk, "language": lt_lang}, timeout=10)
            except Exception as e:
                err = "%s: %s" % (type(e).__name__, str(e)[:120])
                resp = None
                break
            if resp.status_code == 429 and attempt < 2:
                log("LanguageTool is rate-limiting (429); waiting %d s" % (3 * (attempt + 1)))
                time.sleep(3 * (attempt + 1))
                continue
            break
        if resp is None or resp.status_code != 200:
            notes.append("chunk at %d not checked (%s)" % (start, err or "HTTP %s" % resp.status_code))
            continue
        try:
            data = resp.json()
        except Exception as e:
            notes.append("chunk at %d: reply was not JSON (%s)" % (start, e))
            continue
        covered.append((start, start + len(chunk)))
        checked += len(chunk)
        idx = _u16_index(chunk)
        for m in data.get("matches") or []:
            try:
                a = idx(int(m["offset"]))
                b = idx(int(m["offset"]) + int(m["length"]))
            except Exception:
                continue
            off, length = start + a, b - a
            flagged = doc.plain[off:off + length]
            cat = _lt_category(m)
            if doc.is_protected(off, off + length):
                continue
            if cat == "spelling":
                w = flagged.lower().strip("'’")
                if w in known or (indian and w in INDIAN) or re.sub(r"['’]s$", "", w) in known:
                    continue
            rule = m.get("rule") or {}
            reps = [r.get("value") for r in (m.get("replacements") or []) if isinstance(r, dict) and r.get("value") is not None][:5]
            if cat == "spelling":
                conf = "high" if (len(reps) == 1 and flagged[:1].islower()) else "medium"
            elif cat == "style":
                conf = "low"
            elif cat == "consistency":
                conf = "medium"
            else:
                conf = "high"
            it = doc.issue(off, length, m.get("message") or m.get("shortMessage") or rule.get("description") or "", rule.get("id") or "LANGUAGETOOL", cat, reps, "languagetool", conf)
            if it:
                issues.append(it)
    ok = bool(covered)
    note = "; ".join(notes) if notes else ("checked as %s" % lt_lang)
    if not chunks:
        ok, note = True, "nothing to check"
    return issues, covered, {"tool": "languagetool", "ok": ok, "checked_chars": checked, "note": note}


# ── spelling ───────────────────────────────────────────────────────────────────
def _spell():
    if "en" not in _SPELL:
        from spellchecker import SpellChecker
        _SPELL["en"] = SpellChecker(language="en")
    return _SPELL["en"]


def _us_forms(w):
    out = []
    for a, b in (("our", "or"), ("isation", "ization"), ("ise", "ize"), ("isi", "izi"), ("yse", "yze"), ("ysi", "yzi"), ("tre", "ter"), ("bre", "ber"),
                 ("lled", "led"), ("lling", "ling"), ("ller", "ler"), ("ogue", "og"), ("ence", "ense"), ("ae", "e"), ("oe", "e"), ("mme", "m")):
        i = w.rfind(a)
        if i >= 0:
            out.append(w[:i] + b + w[i + len(a):])
    return out


def _word_known(sp, w, british):
    if w in MODERN_OK or (british and w in GB_OK) or sp.known([w]):
        return True
    if british and sp.known(_us_forms(w)):
        return True
    for suf in ("'s", "s", "es", "ed", "ing", "ly", "er", "ers", "ness", "less", "ful", "able"):
        if w.endswith(suf) and len(w) - len(suf) >= 3:
            base = w[:-len(suf)]
            if base in MODERN_OK or (british and base in GB_OK) or sp.known([base, base + "e"]) or (british and sp.known(_us_forms(base) + [f + "e" for f in _us_forms(base)])):
                return True
    return False


def _unknown_words(doc, known, british, indian, skip_ranges):
    """→ [(offset, word)] the offline dictionary does not know, with the contract's skips applied."""
    sp = _spell()
    plain = doc.plain
    sent_start = set([0])
    for m in re.finditer(r"(?:[.!?…:]['\"”’)\]]*\s+|\n\s*)['\"“‘(\[]*", plain):
        sent_start.add(m.end())
    out, seen_ok = [], set()
    for m in re.finditer(r"[A-Za-z][A-Za-z'’]*", plain):
        a, b = m.start(), m.end()
        raw = m.group(0).rstrip("'’")
        b = a + len(raw)
        if len(raw) < 3:
            continue
        if (a > 0 and (plain[a - 1].isdigit() or plain[a - 1] in "#@_/\\")) or (b < len(plain) and (plain[b].isdigit() or plain[b] in "_@")):
            continue
        if doc.is_protected(a, b) or any(a < y and x < b for x, y in skip_ranges):
            continue
        if raw.isupper() or re.search(r"[a-z][A-Z]", raw):
            continue           # acronyms, CamelCase
        w = raw.lower().replace("’", "'")
        base = re.sub(r"'(?:s|t|re|ve|ll|d|m)$", "", w)
        if w in seen_ok or w in known or base in known or (indian and (w in INDIAN or base in INDIAN)):
            continue
        capital = raw[0].isupper()
        if capital and a not in sent_start:
            continue           # a capitalised word inside a sentence is treated as a proper noun
        if "'" in w and (sp.known([w]) or base.endswith("n") and _word_known(sp, base[:-1], british)):
            seen_ok.add(w)
            continue
        if _word_known(sp, base, british):
            seen_ok.add(w)
            continue
        out.append((a, raw))
    return out


def _candidates(word, british):
    sp = _spell()
    w = word.lower()
    cands = sp.known(sp.edit_distance_1(w))
    near = bool(cands)
    if not cands and len(w) <= 10:
        cands = sp.known(sp.edit_distance_2(w))
    ranked = sorted(cands, key=lambda c: -sp.word_usage_frequency(c))[:5]
    if word[0].isupper():
        ranked = [c[0].upper() + c[1:] for c in ranked]
    return ranked, near


def _dictionary_knows(word):
    """True / False from the online dictionary, None when it could not be asked."""
    import requests
    w = word.lower()
    if w in _DICT_CACHE:
        return _DICT_CACHE[w]
    try:
        r = requests.get(DICT_URL % requests.utils.quote(w), timeout=4)
    except Exception:
        return None
    if r.status_code == 200:
        _DICT_CACHE[w] = True
    elif r.status_code == 404:
        _DICT_CACHE[w] = False
    else:
        return None
    return _DICT_CACHE[w]


def _spelling(doc, known, language, online, use_dict, lt_covered, lt_issue_ranges):
    british = language.lower() != "en-us"
    indian = language.lower() == "en-in"
    tools = []
    try:
        unknown = _unknown_words(doc, known, british, indian, lt_issue_ranges)
    except Exception as e:
        return [], [{"tool": "spellchecker", "ok": False, "checked_chars": 0, "note": "pyspellchecker could not run: %s" % e},
                    {"tool": "dictionary", "ok": False, "checked_chars": 0, "note": "not used: the spell checker did not run"}]
    in_lt = lambda a: any(x <= a < y for x, y in lt_covered)
    accepted_by_lt = [w for a, w in unknown if in_lt(a)]
    todo = [(a, w) for a, w in unknown if not in_lt(a)]
    note = "%d unknown word(s) outside LanguageTool's coverage" % len(todo)
    if accepted_by_lt:
        note += "; %d word(s) it does not know were accepted by LanguageTool and left alone" % len(set(w.lower() for w in accepted_by_lt))
    uncovered_chars = len(doc.plain) - sum(y - x for x, y in lt_covered)
    tools.append({"tool": "spellchecker", "ok": True, "checked_chars": max(0, uncovered_chars), "note": note})
    verdicts, looked, failed = {}, 0, 0
    distinct = []
    for a, w in todo:
        if w.lower() not in distinct:
            distinct.append(w.lower())
    if online and use_dict:
        for w in distinct:
            if w in _DICT_CACHE:
                verdicts[w] = _DICT_CACHE[w]
                continue
            if looked >= DICT_MAX:
                continue
            looked += 1
            v = _dictionary_knows(w)
            if v is None:
                failed += 1
                if failed >= 3 and failed == looked:
                    break       # the service is not answering: stop asking
            else:
                verdicts[w] = v
        dropped = sum(1 for w in distinct if verdicts.get(w) is True)
        dn = "%d look-up(s); %d word(s) confirmed as real and dropped" % (looked, dropped)
        if failed:
            dn += "; %d look-up(s) failed" % failed
        if len(distinct) > looked and looked >= DICT_MAX:
            dn += "; limit of %d look-ups reached, %d word(s) not confirmed" % (DICT_MAX, len([w for w in distinct if w not in verdicts]))
        tools.append({"tool": "dictionary", "ok": looked == 0 or failed < looked, "checked_chars": sum(len(w) for w in verdicts), "note": dn})
    else:
        tools.append({"tool": "dictionary", "ok": False, "checked_chars": 0,
                      "note": "not used: %s" % ("offline check requested" if not online else "tool not selected")})
    issues, cand_cache = [], {}
    for a, w in todo:
        lw = w.lower()
        v = verdicts.get(lw)
        if v is True:
            continue
        if lw not in cand_cache:
            cand_cache[lw] = _candidates(w, british) if len(cand_cache) < 40 else ([], False)
        reps, near = cand_cache[lw]
        reps = [(r[0].upper() + r[1:]) if w[0].isupper() else r for r in reps]
        if v is False:
            source, conf = "dictionary", ("high" if (len(reps) == 1 and near and w[0].islower()) else "medium")
            msg = "\"%s\" is in neither the offline word list nor the online dictionary." % w
        else:
            source, conf = "spellchecker", ("medium" if reps else "low")
            msg = "\"%s\" is not in the offline word list%s." % (w, "" if online and use_dict else " (not confirmed online)")
        it = doc.issue(a, len(w), msg, "SPELLING", "spelling", reps, source, conf)
        if it:
            issues.append(it)
    return issues, tools


# ── rules in code ──────────────────────────────────────────────────────────────
def _rules(doc, language):
    plain, out = doc.plain, []

    def add(off, length, message, rule, category, reps, conf, need_contiguous=True):
        if doc.is_protected(off, off + length):
            return
        it = doc.issue(off, length, message, rule, category, reps, "rules", conf, need_contiguous=need_contiguous)
        if it:
            out.append(it)
    for m in re.finditer(r"\b([A-Za-z]+)(?:[ \t]+|[ \t]*\n[ \t]*)\1\b", plain, re.I):
        w = m.group(1).lower()
        if w in ("had", "that", "bye", "no", "so", "ha", "blah", "knock", "tsk", "now", "there", "very", "really", "yum", "oh", "go", "hip", "tut") or len(w) == 1:
            continue
        add(m.start(), m.end() - m.start(), "The word \"%s\" is repeated." % m.group(1), "DOUBLED_WORD", "grammar", [m.group(1)], "high")
    for m in re.finditer(r"(?<=\S) {2,}(?=\S)", plain):
        add(m.start(), m.end() - m.start(), "More than one space.", "DOUBLE_SPACE", "typography", [" "], "high")
    for m in re.finditer(r"(?<=[A-Za-z0-9\"'”’)]) +([,.;:!?])(?=\s|$)", plain):
        add(m.start(), m.end() - m.start(), "Space before \"%s\"." % m.group(1), "SPACE_BEFORE_PUNCTUATION", "punctuation", [m.group(1)], "high")
    for m in re.finditer(r"(?<=[a-z]{2})([,;:!?])(?=[A-Za-z]{2})", plain):
        add(m.start(), 1, "Missing space after \"%s\"." % m.group(1), "MISSING_SPACE_AFTER_PUNCTUATION", "punctuation", [m.group(1) + " "],
            "high" if m.group(1) in ",;" else "medium")
    for m in re.finditer(r"(?<=[a-z]{2})\.(?=[A-Z][a-z]{2})", plain):
        add(m.start(), 1, "Missing space after the full stop.", "MISSING_SPACE_AFTER_PUNCTUATION", "punctuation", [". "], "medium")
    # a / an
    for m in re.finditer(r"\b(a|an)([ \t]+)([A-Za-z][A-Za-z'’-]*)", plain, re.I):
        art, nxt = m.group(1), m.group(3)
        if art == "A" and m.start() > 0 and not re.search(r"(?:^|[.!?]\s+|\n\s*)$", plain[max(0, m.start() - 3):m.start()]):
            continue            # "vitamin A", "plan A"
        if nxt.isupper() or re.search(r"[a-z][A-Z]", nxt) or len(nxt) == 1:
            continue            # acronyms are read letter by letter or as words: left to LanguageTool
        low = nxt.lower()
        vowel_letter = low[0] in "aeiou"
        vowel_sound = (vowel_letter and not _AN_CONSONANT_SOUND.match(low)) or bool(_A_VOWEL_SOUND.match(low))
        if art.lower() == "a" and vowel_sound:
            if low in ("and", "or", "is", "in", "on", "of", "as", "at", "it", "if", "are", "la"):
                continue
            add(m.start(1), 1, "Use \"an\" before a vowel sound (\"%s\")." % nxt, "A_AN", "grammar", ["an" if art == "a" else "An"], "high")
        elif art.lower() == "an" and not vowel_sound:
            if low.startswith("h") and language.lower() == "en-us" and low.startswith("herb"):
                continue
            add(m.start(1), 2, "Use \"a\" before a consonant sound (\"%s\")." % nxt, "A_AN", "grammar", ["a" if art == "an" else "A"], "high")
    # sentence starting in lower case
    for m in re.finditer(r"([A-Za-z0-9)\"”’]+)([.!?])([\"”’)]?\s+)([a-z][a-z'’]*)", plain):
        prev, word = m.group(1), m.group(4)
        if "\n\n" in m.group(3):
            continue
        before = plain[max(0, m.start(1) - 2):m.start(1)]
        if m.group(2) == "." and (prev.lower() in _ABBR or len(prev) == 1 or before.endswith(".") or prev.isdigit()):
            continue
        end = m.end(4)
        if end < len(plain) and (plain[end].isupper() or plain[end].isdigit()):
            continue            # iPhone, eBay, k8s
        add(m.start(4), len(word), "A sentence should start with a capital letter.", "SENTENCE_CAPITAL", "grammar", [word[0].upper() + word[1:]], "medium")
    for m in re.finditer(r"(?:\A|\n\n)([a-z][a-z'’]*)(?=[ ,])", plain):
        a = m.start(1)
        if a in doc.list_starts or (m.end(1) < len(plain) and plain[m.end(1)].isupper()):
            continue
        add(a, len(m.group(1)), "A paragraph should start with a capital letter.", "SENTENCE_CAPITAL", "grammar", [m.group(1)[0].upper() + m.group(1)[1:]], "medium")
    # unbalanced brackets and quotes, per paragraph
    pairs = {")": "(", "]": "[", "}": "{", u"”": u"“"}
    for pm in re.finditer(r"[^\n](?:[^\n]|\n(?!\n))*", plain):
        para, base = pm.group(0), pm.start()
        stack, bad = [], None
        for i, ch in enumerate(para):
            if ch in "([{" or ch == u"“":
                stack.append((ch, i))
            elif ch in pairs:
                if ch == ")" and i > 0 and (para[i - 1] in ":;=-" or re.search(r"(?:^|\s)(?:\d{1,2}|[a-zA-Z])$", para[max(0, i - 3):i])):
                    continue    # an emoticon or "1)" / "a)" list marker
                if stack and stack[-1][0] == pairs[ch]:
                    stack.pop()
                elif bad is None:
                    bad = (ch, i)
        if bad is None and stack:
            bad = stack[-1]
        if bad is not None:
            add(base + bad[1], 1, "Unbalanced \"%s\": its partner is missing in this paragraph." % bad[0], "UNBALANCED_PAIR", "punctuation", [], "medium", need_contiguous=False)
        quotes = [q.start() for q in re.finditer(r'(?<!\d)"', para)]
        if len(quotes) % 2 == 1:
            add(base + quotes[-1], 1, "Odd number of double quotes in this paragraph.", "UNBALANCED_QUOTES", "punctuation", [], "low", need_contiguous=False)
    out.extend(_consistency(doc, language))
    out.extend(_tense(doc))
    return out


def _variant_table():
    if "variants" not in _SPELL:
        pairs = list(_VARIANT_WORDS)
        for gb, us in _VARIANT_STEMS:
            for suf in ("", "s", "ed", "ing", "ful", "less", "able", "ite", "ites", "ly", "er", "ers", "hood"):
                pairs.append((gb + suf, us + suf))
        for stem in _ISE_STEMS:
            for a, b in (("ise", "ize"), ("ises", "izes"), ("ised", "ized"), ("ising", "izing"), ("isation", "ization"), ("isations", "izations"), ("iser", "izer"), ("isers", "izers")):
                pairs.append((stem + a, stem + b))
        gb2us = dict(pairs)
        us2gb = dict((u, g) for g, u in pairs)
        _SPELL["variants"] = (gb2us, us2gb)
    return _SPELL["variants"]


def spelling_profile(text):
    """Counts of British and American variant spellings in a plain text → {gb, us, gb_words, us_words}."""
    gb2us, us2gb = _variant_table()
    gb, us = [], []
    for m in re.finditer(r"[A-Za-z]+", text or ""):
        w = m.group(0).lower()
        if w in gb2us and w not in ("program",):
            gb.append((m.start(), m.group(0)))
        elif w in us2gb and w not in ("program", "programs", "meter", "meters", "check", "tire", "tires"):
            us.append((m.start(), m.group(0)))
    return gb, us


def _consistency(doc, language):
    gb2us, us2gb = _variant_table()
    gb, us = spelling_profile(doc.plain)
    if not gb or not us:
        return []
    want_us = language.lower() == "en-us"
    out = []
    for off, w in (gb if want_us else us):
        target = (gb2us if want_us else us2gb)[w.lower()]
        if w[0].isupper():
            target = target[0].upper() + target[1:]
        if w.isupper():
            target = target.upper()
        if doc.is_protected(off, off + len(w)):
            continue
        it = doc.issue(off, len(w), "Mixed spelling: this text uses both British and American forms (%d British, %d American). %s spelling is \"%s\"."
                       % (len(gb), len(us), "American" if want_us else "British", target), "MIXED_SPELLING", "consistency", [target], "rules", "high", need_contiguous=True)
        if it:
            out.append(it)
    return out


_PAST = set("was were had did went said came took made got saw knew thought found gave told became left felt kept began brought held stood heard ran paid met sat".split())
_PRESENT = set("is are has does goes says comes takes makes gets sees knows thinks finds gives tells becomes leaves feels keeps begins brings holds stands hears runs pays meets sits".split())


def _tense(doc):
    out = []
    for pm in re.finditer(r"[^\n](?:[^\n]|\n(?!\n))*", doc.plain):
        para = pm.group(0)
        ws = re.findall(r"[A-Za-z']+", para.lower())
        if len(ws) < 50:
            continue
        past = sum(1 for w in ws if w in _PAST) + len(re.findall(r"\b(?:i|we|he|she|they|it)\s+[a-z]{3,}ed\b", para, re.I))
        pres = sum(1 for w in ws if w in _PRESENT) + len([v for v in re.findall(r"\b(?:he|she|it)\s+([a-z]{3,}[^s\W]s)\b", para, re.I) if v.lower() not in _PRESENT])
        if past >= 4 and pres >= 4 and min(past, pres) / float(max(past, pres)) >= 0.6:
            first = re.match(r"[^.!?]*[.!?]?", para).group(0)
            it = doc.issue(pm.start(), max(1, len(first)), "This paragraph mixes past-tense and present-tense narration (%d past, %d present verb forms). Check that the switch is intended."
                           % (past, pres), "TENSE_MIX", "style", [], "rules", "low")
            if it:
                out.append(it)
    return out


# ── commands ───────────────────────────────────────────────────────────────────
def _known_set(known_words):
    known = set()
    for k in known_words or []:
        k = str(k or "").strip().lower()
        if not k:
            continue
        known.add(k)
        for w in re.findall(r"[a-z][a-z'’-]*", k):
            known.add(w)
            known.update(x for x in w.split("-") if x)
    return known


def _run(inp, only_rules=False):
    inp = inp or {}
    md = inp.get("text")
    if not isinstance(md, str):
        raise ValueError("grammar_check needs `text` (markdown string)")
    language = str(inp.get("language") or "en-GB")
    online = inp.get("online", True) is not False
    selected = [t for t in (inp.get("tools") or ALL_TOOLS) if t in ALL_TOOLS]
    if only_rules:
        selected, online = ["rules"], False
    known = _known_set(inp.get("known_words"))
    doc = _Doc(md)
    issues, tools, covered = [], [], []
    if "languagetool" in selected and online:
        log("grammar: LanguageTool, %d characters" % len(doc.plain))
        try:
            lt_issues, covered, tool = _languagetool(doc, language, known, language.lower() == "en-in")
        except Exception as e:
            lt_issues, covered, tool = [], [], {"tool": "languagetool", "ok": False, "checked_chars": 0, "note": "could not run: %s: %s" % (type(e).__name__, e)}
        issues.extend(lt_issues)
        tools.append(tool)
    elif not only_rules:
        tools.append({"tool": "languagetool", "ok": False, "checked_chars": 0, "note": "not used: %s" % ("offline check requested" if not online else "tool not selected")})
    lt_ranges = [i["_p"] for i in issues]
    if "spellchecker" in selected:
        sp_issues, sp_tools = _spelling(doc, known, language, online, "dictionary" in selected, covered, lt_ranges)
        issues.extend(sp_issues)
        tools.extend(sp_tools)
    elif not only_rules:
        tools.append({"tool": "spellchecker", "ok": False, "checked_chars": 0, "note": "not used: tool not selected"})
        tools.append({"tool": "dictionary", "ok": False, "checked_chars": 0, "note": "not used: it only confirms the spell checker's unknown words"})
    if "rules" in selected:
        try:
            rule_issues = _rules(doc, language)
            taken = [i["_p"] for i in issues]
            kept = [r for r in rule_issues if not any(r["_p"][0] < y and x < r["_p"][1] for x, y in taken)]
            issues.extend(kept)
            tools.append({"tool": "rules", "ok": True, "checked_chars": len(doc.plain), "note": "%d issue(s) from the built-in rules" % len(kept)})
        except Exception as e:
            tools.append({"tool": "rules", "ok": False, "checked_chars": 0, "note": "could not run: %s: %s" % (type(e).__name__, e)})
    issues.sort(key=lambda i: (i["offset"], -i["length"]))
    for i in issues:
        i.pop("_p", None)
    counts = dict((c, 0) for c in CATEGORIES)
    for i in issues:
        counts[i["category"]] += 1
    counts["total"] = len(issues)
    return {"language": language, "issues": issues, "counts": counts, "tools": tools,
            "auto_fixable": sum(1 for i in issues if i["confidence"] == "high" and len(i["replacements"]) == 1)}


def check(inp):
    return _run(inp)


def apply_fixes(inp):
    inp = inp or {}
    text = inp.get("text")
    if not isinstance(text, str):
        raise ValueError("grammar_apply needs `text`")
    fixes = []
    skipped = []
    for f in inp.get("fixes") or []:
        try:
            off, length, rep = int(f["offset"]), int(f["length"]), f["replacement"]
        except Exception:
            skipped.append({"fix": f, "why": "needs offset, length and replacement"})
            continue
        if not isinstance(rep, str) or off < 0 or length < 0 or off + length > len(text):
            skipped.append({"fix": f, "why": "span is outside the text"})
            continue
        expected = f.get("text", f.get("from"))
        if expected is not None and text[off:off + length] != expected:
            skipped.append({"fix": f, "why": "the text at this span no longer matches"})
            continue
        fixes.append((off, length, rep, f))
    fixes.sort(key=lambda x: (-x[0], -x[1]))
    applied, floor = 0, len(text) + 1
    for off, length, rep, f in fixes:
        if off + length > floor:
            skipped.append({"fix": f, "why": "overlaps another fix"})
            continue
        text = text[:off] + rep + text[off + length:]
        floor = off
        applied += 1
    return {"text": text, "applied": applied, "skipped": len(skipped), "skipped_detail": skipped}


def auto(inp):
    inp = inp or {}
    first = _run(inp)
    text = inp.get("text")
    chosen, floor = [], -1
    for i in first["issues"]:
        if i["confidence"] == "high" and len(i["replacements"]) == 1 and i["offset"] >= floor:
            chosen.append(i)
            floor = i["offset"] + i["length"]
    res = apply_fixes({"text": text, "fixes": [{"offset": i["offset"], "length": i["length"], "replacement": i["replacements"][0], "text": i["text"]} for i in chosen]})
    new_text = res["text"]
    applied = [{"from": i["text"], "to": i["replacements"][0], "rule": i["rule"], "offset": i["offset"]} for i in chosen]
    # issues that were not applied keep their place: shift them past the edits; the offline rules are run again on the new text
    remaining = []
    for i in first["issues"]:
        if i in chosen or i["source"] == "rules":
            continue
        if any(i["offset"] < c["offset"] + c["length"] and c["offset"] < i["offset"] + i["length"] for c in chosen):
            continue
        shift = sum(len(c["replacements"][0]) - c["length"] for c in chosen if c["offset"] < i["offset"])
        j = dict(i)
        j["offset"] = i["offset"] + shift
        if new_text[j["offset"]:j["offset"] + j["length"]] == j["text"]:
            remaining.append(j)
    again = _run({"text": new_text, "language": inp.get("language"), "known_words": inp.get("known_words")}, only_rules=True)
    for r in again["issues"]:
        if not any(r["offset"] < x["offset"] + x["length"] and x["offset"] < r["offset"] + r["length"] for x in remaining):
            remaining.append(r)
    remaining.sort(key=lambda i: i["offset"])
    log("grammar: %d fix(es) applied, %d issue(s) remain" % (len(applied), len(remaining)))
    return {"text": new_text, "applied": applied, "remaining": remaining, "tools": first["tools"], "language": first["language"]}


grammar_check, grammar_apply, grammar_auto = check, apply_fixes, auto
COMMANDS = {"grammar_check": check, "grammar_apply": apply_fixes, "grammar_auto": auto}
