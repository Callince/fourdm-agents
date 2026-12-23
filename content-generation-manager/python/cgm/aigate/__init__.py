"""The AI check gate: detect, in code, everything that makes a text read as machine-written, say why a language model
produces it and what a person writes instead. No model is called anywhere in this package.

  gate_scan       one text → score 0-100, pass/fail, penalty per signal family, hits (term, why, fix, example), the exact
                  sentences to rewrite, rhythm / paragraph / heading measurements, notes and a one-sentence verdict.
  gate_scan_many  several texts in one call.
  gate_rules      the standing brief handed to the writing models and shown to the user as "how the AI check gate works".

Signal families: lexical (lexicon.py, 300+ entries), construction (constructions.py), rhythm, structure, punctuation,
emoji_cta (emoji bullets, engagement boilerplate, hashtag walls, broetry) and voice (distance from the brand's voice vector).

Scoring: start at 100. Phrase penalties are severity-weighted counts scaled per 1,000 words (with a floor so a 60-word caption is not
multiplied out of proportion); measured penalties (rhythm, structure, punctuation) are rates, so length does not count against a text.
Each family is capped. Severity-3 hits and the brief's banned terms block the gate whatever the score.
"""
import math
import re

from cgm.textstats import EMOJI, md_parts, sentences, voice_distance, voice_vector, words
from cgm.util import log, safe_div

CAPS = {"lexical": 45.0, "construction": 30.0, "rhythm": 24.0, "structure": 25.0, "punctuation": 20.0, "emoji_cta": 30.0, "voice": 8.0}
WEIGHT = {1: 0.7, 2: 2.2, 3: 5.0}
SOCIAL_PLATFORMS = {"instagram": 8, "linkedin": 5, "facebook": 3, "x": 3, "twitter": 3, "tiktok": 6, "threads": 3, "pinterest": 6, "youtube": 5,
                    "whatsapp": 0, "google business profile": 2, "gbp": 2}
_SOCIAL_KIND = re.compile(r"social|caption|calendar|instagram|linkedin|facebook|twitter|tiktok|tweet|thread|reel|carousel|story|stories|short|ad_copy|\bpost\b")
GENERIC_TAGS = set("""success motivation growth inspiration mindset goals love instagood entrepreneur hustle blessed follow viral trending fyp explore
business marketing life happy lifestyle motivationmonday grind successmindset entrepreneurship inspo instadaily photooftheday followme like4like
goalsetting positivevibes nevergiveup dreambig believe selfimprovement personaldevelopment leadership innovation digitalmarketing smallbusiness
foryou foryoupage reels explorepage beautiful picoftheday tbt instagram quotes""".split())
_POINT = re.compile(u"[\U0001F449\U0001F447\U0001F446\U0001F448☝⬇➡⤵]")
_HASHTAG = re.compile(r"(?<![\w&(/\[])#([A-Za-z_]\w*)")
_STRIP = re.compile(r"(?<![\w&(/\[])#[A-Za-z_]\w*|https?://\S+|(?<!\w)@\w+")
_STOP = set("""a an the and or but if in on at to for of by with from as it its is are was were be been this that these those you your we our they their
i my me he she his her not no do does did how what why when where which who can will would should could may might have has had than then so
there here about into over out up down more most very just also any some all each every best top new good great""".split())
_CLOSING = re.compile(r"^(?:in )?(?:conclusion|final (?:thoughts?|words?|verdict|takeaways?)|wrapping (?:it )?up|wrap[- ]up|(?:in )?summary|key takeaways?|"
                      r"the bottom line|closing thoughts|to sum up|parting (?:thoughts|words)|the takeaway|conclusion:.*)\W*$", re.I)
_TRIAD = re.compile(r"\b([A-Za-z'’-]+(?: [A-Za-z'’-]+)?), ([A-Za-z'’-]+(?: [A-Za-z'’-]+)?),? (?:and|or) ([A-Za-z'’-]+(?: [A-Za-z'’-]+)?)\b")
_TRIAD_STOP = _STOP | set("then when while after before because since although though which who where also still yet now".split())

_CACHE = {}


def _lexicon():
    if "lex" not in _CACHE:
        from cgm.aigate.lexicon import W_SOCIAL, build
        entries = build()
        cta = set(["don't miss out", "what are you waiting for", "act now", "limited time only"])
        for e in entries:
            e["kind"] = "emoji_cta" if (e["why"] == W_SOCIAL or e["term"].lower() in cta) else "lexical"
        entries += _cta_entries(W_SOCIAL)
        order = sorted(range(len(entries)), key=lambda i: -len(entries[i]["term"]))
        rx = re.compile(r"(?<![A-Za-z0-9])(?:%s)(?![A-Za-z0-9])" % "|".join("(?P<g%d>%s)" % (i, entries[i]["rx"]) for i in order), re.I)
        plain = dict((e["term"].rstrip(",").lower(), e) for e in entries if not e["opener"])
        _CACHE["lex"] = (entries, rx, plain)
    return _CACHE["lex"]


def _cta_entries(why):
    rows = [
        ("Ready to …?", 2, "End on the offer itself: the price, the date, the link.", r"ready to [^.?!\n]{2,80}\?"),
        ("link in bio", 1, "Say what is behind the link.", r"(?:click (?:the |on the )?|tap the |check (?:out )?the |hit the )?link in (?:our |my |the )?bio"),
        ("Let me know in the comments", 2, "Ask one specific question a customer could answer in a few words.",
         r"(?:let (?:me|us) know|tell (?:me|us)|share your (?:thoughts|experience|story)|drop (?:a|an|your) [^.!?\n]{1,30}?|sound off|comment) (?:in the comments|below|down below)"),
        ("Thoughts? / Agree?", 2, "Ask a real question about the reader's own experience.", r"(?:thoughts|agree|what do you think|who else|can you relate)\?"),
        ("tag a friend", 2, "Drop it unless there is a real reason to tag someone.", r"tag (?:a|your|someone|that) (?:friend|bestie|person|colleague|who)[^.!?\n]{0,30}"),
        ("double tap", 2, "Drop it.", r"double[- ]tap(?: if)?"),
        ("follow for more", 2, "Say what the next post is about, and when.", r"follow (?:us |me |along )?for more|(?:like|share),? (?:and|&) (?:follow|share|subscribe|save)|save this (?:post|for later)|share this with|repost (?:if|this)"),
        ("Here's what I learned", 2, "Start with the first thing you learned.", r"here(?:['’]s| is) what (?:i|we)(?:['’]ve| have)? (?:learned|learnt|found|discovered|realised|realized)"),
        ("I'm excited to share", 2, "Start with the news.", r"(?:i['’]m|i am|we['’]re|we are) (?:so |super |beyond |incredibly )?(?:excited|thrilled|happy|delighted) (?:to|that)"),
        ("turn on notifications", 2, "Drop it.", r"turn on (?:post )?notifications|hit the (?:bell|follow|like) (?:icon|button)?"),
    ]
    return [{"term": t, "severity": s, "why": why, "fix": f, "rx": r.replace(" ", "\\s+"), "opener": False, "kind": "emoji_cta"} for t, s, f, r in rows]


def _constructions():
    from cgm.aigate.constructions import CONSTRUCTIONS
    return CONSTRUCTIONS


def _construction(term):
    for c in _constructions():
        if c[0] == term:
            return c
    raise KeyError(term)


def is_social(kind, platform):
    k, p = str(kind or "").lower(), str(platform or "").lower().strip()
    if re.search(r"blog|article|guide|page|landing|email|newsletter|press|product_description|meta|report", k):
        return False
    return bool(_SOCIAL_KIND.search(k)) or p in SOCIAL_PLATFORMS


def _norm(s):
    return re.sub(r"\s+", " ", s or "").strip()


def _sent_spans(unit):
    out, pos = [], 0
    for s in sentences(unit):
        i = unit.find(s, pos)
        if i < 0:
            i = pos
        out.append((i, i + len(s), s))
        pos = i + len(s)
    return out


def _sent_at(spans, offset):
    for a, b, s in spans:
        if a <= offset < b:
            return s, a
    return (spans[-1][2], spans[-1][0]) if spans else ("", 0)


def _content_words(text):
    return [w for w in words(text) if len(w) > 2 and w not in _STOP]


class _Hits(object):
    """Collects hits merged by (kind, term), the penalty each family has earned, and the sentences to rewrite."""

    def __init__(self, scale):
        self.scale = scale
        self.by, self.order = {}, []
        self.pen = dict((k, 0.0) for k in CAPS)
        self.flag, self.flag_order = {}, []

    def add(self, kind, term, severity, why, fix, example="", count=1, penalty=None, sentence=None):
        key = (kind, term.lower())
        h = self.by.get(key)
        if h is None:
            h = {"kind": kind, "term": term, "count": 0, "severity": severity, "why": why, "fix": fix, "example": _norm(example)[:220]}
            self.by[key] = h
            self.order.append(key)
        h["count"] += count
        if not h["example"] and example:
            h["example"] = _norm(example)[:220]
        self.pen[kind] += (WEIGHT[severity] * count * self.scale) if penalty is None else penalty
        sent = _norm(sentence if sentence is not None else example)
        if sent:
            if sent not in self.flag:
                self.flag[sent] = {"sentence": sent[:400], "reasons": [], "_w": 0}
                self.flag_order.append(sent)
            reason = "%s: %s" % (term, fix)
            f = self.flag[sent]
            if reason not in f["reasons"]:
                f["reasons"].append(reason)
            f["_w"] += severity

    def hits(self):
        out = [self.by[k] for k in self.order]
        out.sort(key=lambda h: -(h["severity"] * h["count"]))
        return out

    def flagged(self):
        rows = sorted((self.flag[s] for s in self.flag_order), key=lambda f: -f["_w"])[:40]
        return [{"sentence": r["sentence"], "reasons": r["reasons"]} for r in rows]


def _allow_spans(unit_l, allow):
    spans = []
    for a in allow:
        i = unit_l.find(a)
        while i >= 0:
            spans.append((i, i + len(a)))
            i = unit_l.find(a, i + 1)
    return spans


def _allowed(m_start, m_end, matched_l, spans, allow):
    for a, b in spans:
        if m_start < b and a < m_end:
            return True
    for a in allow:
        if len(a) >= 4 and (a in matched_l or matched_l in a):
            return True
    return False


def _first_alpha(s):
    m = re.search(r"[A-Za-z]", s)
    return m.start() if m else 0


def _scan_phrases(units, H, allow, banned):
    entries, rx, plain = _lexicon()
    cons = _constructions()
    banned_rx = None
    if banned:
        banned_rx = re.compile(r"(?<![A-Za-z0-9])(?:%s)(?![A-Za-z0-9])" % "|".join(re.escape(b).replace("\\ ", "\\s+") for b in sorted(banned, key=len, reverse=True)), re.I)
    openers = []
    for typ, unit in units:
        unit_l = unit.lower()
        spans = _sent_spans(unit)
        aspans = _allow_spans(unit_l, allow)
        starts = set(a + _first_alpha(s) for a, b, s in spans)
        if banned_rx is not None:
            for m in banned_rx.finditer(unit):
                sent, _ = _sent_at(spans, m.start())
                H.add("lexical", m.group(0).lower(), 3, "On the brief's banned-terms list: this brand never uses it.",
                      "Remove it, or use the brand's approved wording.", sent, penalty=WEIGHT[3] * H.scale)
                H.by[("lexical", m.group(0).lower())]["banned"] = True
        for m in rx.finditer(unit):
            e = entries[int(m.lastgroup[1:])]
            if e["opener"] and m.start() not in starts:
                e = plain.get(e["term"].rstrip(",").lower())
                if e is None:
                    continue
            if _allowed(m.start(), m.end(), m.group(0).lower(), aspans, allow) or e["term"].lower() in allow:
                continue
            sent, _ = _sent_at(spans, m.start())
            H.add(e["kind"], e["term"], e["severity"], e["why"], e["fix"], sent)
        if typ == "heading":
            continue
        for term, crx, sev, why, fix, opener in cons:
            if crx is None:
                continue
            if opener:
                for a, b, s in spans:
                    fa = _first_alpha(s)
                    m = crx.match(s, fa)
                    if m and not _allowed(a + m.start(), a + m.end(), m.group(0).lower(), aspans, allow):
                        H.add("construction", term, sev, why, fix, s)
            else:
                for m in crx.finditer(unit):
                    if _allowed(m.start(), m.end(), m.group(0).lower(), aspans, allow):
                        continue
                    sent, _ = _sent_at(spans, m.start())
                    H.add("construction", term, sev, why, fix, sent)
        _special_constructions(spans, H)
        for a, b, s in spans:
            ws = words(s)
            if ws:
                openers.append((ws[0], s))
    # over-signposting: the ordinals are spread across sentences, so this is judged over the whole text
    first = [s for w, s in openers if w in ("first", "firstly")]
    second = [s for w, s in openers if w in ("second", "secondly", "next")]
    last = [s for w, s in openers if w in ("third", "thirdly", "finally", "lastly")]
    if first and second and last:
        c = _construction("First, … Second, … Finally, …")
        H.add("construction", c[0], c[2], c[3], c[4], first[0])
        for s in (second[0], last[0]):
            H.add("construction", c[0], c[2], c[3], c[4], s, count=0, penalty=0.0)


def _special_constructions(spans, H):
    from cgm.aigate.constructions import HEDGES
    sents = [s for a, b, s in spans]
    lens = [words(s) for s in sents]
    q = _construction("rhetorical question, answered at once")
    hd = _construction("hedging stack")
    mi = _construction("mirrored sentence pair")
    for i, s in enumerate(sents):
        ws = lens[i]
        if s.rstrip("\"'”’) ").endswith("?") and i + 1 < len(sents) and not sents[i + 1].rstrip("\"'”’) ").endswith("?"):
            nxt = lens[i + 1][0] if lens[i + 1] else ""
            if len(ws) <= 7 or nxt in ("because", "simple", "absolutely", "yes", "no", "easy", "exactly", "not"):
                H.add("construction", q[0], q[2], q[3], q[4], s + " " + sents[i + 1], sentence=s)
        # the question may sit inside one "sentence" when it is very short: "The result? Fewer returns."
        idx = [k for k, w in enumerate(ws) if w in HEDGES]
        for k in range(len(idx) - 2):
            if idx[k + 2] - idx[k] <= 5:
                H.add("construction", hd[0], hd[2], hd[3], hd[4], s)
                break
        if i + 1 < len(sents):
            a, b = ws, lens[i + 1]
            if len(a) >= 4 and len(b) >= 4 and a[0] == b[0] and ((a[1] == b[1] and abs(len(a) - len(b)) <= 2) or (len(a) == len(b) and len(a) <= 9)):
                H.add("construction", mi[0], mi[2], mi[3], mi[4], s + " " + sents[i + 1], sentence=s)


def _triads(units, H, n_words):
    c = _construction("rule of three")
    found = []
    for typ, unit in units:
        if typ == "heading":
            continue
        spans = _sent_spans(unit)
        for m in _TRIAD.finditer(unit):
            items = [m.group(1), m.group(2), m.group(3)]
            if any(it.split()[0].lower() in _TRIAD_STOP for it in items[1:]) or items[0].split()[-1].lower() in _TRIAD_STOP:
                continue
            if any(it[:1].isupper() for it in items[1:]) and all(it[:1].isupper() for it in items[1:]):
                continue  # a list of names
            found.append((m.group(0), _sent_at(spans, m.start())[0]))
    allowed = max(1, int(n_words / 250.0))
    per1k = safe_div(len(found) * 1000.0, n_words)
    if len(found) > allowed:
        excess = len(found) - allowed
        H.add("construction", c[0], c[2], c[3], c[4], found[0][1], count=len(found), penalty=min(8.0, 2.0 * excess * max(1.0, H.scale)))
        for _, s in found[1:]:
            H.add("construction", c[0], c[2], c[3], c[4], s, count=0, penalty=0.0)
    return {"count": len(found), "per_1k": round(per1k, 1) if per1k is not None else None}


def _rhythm(paras, H, notes, enough_words):
    lens, firsts, sents = [], [], []
    for p in paras:
        for s in sentences(p):
            ws = words(s)
            if ws:
                lens.append(len(ws))
                firsts.append(ws[0])
                sents.append(s)
    n = len(lens)
    out = {"n": n, "mean": None, "cv": None, "short": sum(1 for x in lens if x <= 5), "long": sum(1 for x in lens if x >= 30),
           "uniform_share": None, "same_start_runs": 0, "equal_runs": 0, "measured": False}
    if n:
        out["mean"] = round(sum(lens) / float(n), 1)
    if n < 8 or not enough_words:
        return out
    mean = sum(lens) / float(n)
    cv = math.sqrt(sum((x - mean) ** 2 for x in lens) / n) / mean
    uniform = sum(1 for x in lens if abs(x - mean) <= 3) / float(n)
    out.update({"cv": round(cv, 3), "uniform_share": round(uniform, 3), "measured": True})
    why = ("Flat rhythm. A model generates every sentence toward the same average length; people write a four-word sentence next to a "
           "thirty-word one. Human prose varies with a coefficient of variation of about 0.55 to 0.9.")
    fix = "Cut some sentences to a few words and let one or two run long; this text's variation is %.2f." % cv
    if cv < 0.30:
        H.add("rhythm", "sentence lengths nearly identical", 2, why, fix, penalty=14.0)
        notes.append("Sentence rhythm is mechanical: variation %.2f (human writing sits between 0.55 and 0.9); most sentences are about %d words." % (cv, round(mean)))
    elif cv < 0.40:
        H.add("rhythm", "flat sentence rhythm", 2, why, fix, penalty=9.0)
        notes.append("Sentence rhythm is flat: variation %.2f against a human range of 0.55 to 0.9." % cv)
    elif cv < 0.50:
        H.add("rhythm", "slightly even sentence rhythm", 1, why, fix, penalty=4.0)
        notes.append("Sentence rhythm is slightly even: variation %.2f (aim above 0.55)." % cv)
    if uniform > 0.7:
        H.add("rhythm", "most sentences the same length", 2, why, "Only %d%% of sentences should sit within three words of the average; here it is %d%%." % (60, round(uniform * 100)), penalty=4.0)
        notes.append("%d%% of sentences are within three words of the average length (%.0f words)." % (round(uniform * 100), mean))
    elif uniform > 0.6:
        H.add("rhythm", "most sentences the same length", 1, why, "Vary the lengths: %d%% of sentences sit within three words of the average." % round(uniform * 100), penalty=2.0)
    if out["short"] == 0 and n >= 10:
        H.add("rhythm", "no short sentences", 1, "Not one sentence of five words or fewer. People write short sentences for emphasis; a model rarely does, "
              "because a fragment is a low-probability continuation.", "Add a short sentence where a point needs weight.", penalty=3.0)
        notes.append("There is no sentence of five words or fewer in %d sentences." % n)
    if out["long"] == 0 and n >= 20:
        H.add("rhythm", "no long sentences", 1, "Not one sentence of thirty words or more. Human writers occasionally let a thought run; models keep "
              "every sentence inside a safe middle length.", "Let one sentence carry a full chain of reasoning.", penalty=2.0)
    # runs of near-equal length
    i, runs, ex = 0, 0, ""
    while i < n:
        j = i
        while j + 1 < n and max(lens[i:j + 2]) - min(lens[i:j + 2]) <= 2 and min(lens[i:j + 2]) >= 6:
            j += 1
        if j - i + 1 >= 3:
            runs += 1
            ex = ex or " ".join(sents[i:j + 1])
            i = j + 1
        else:
            i += 1
    out["equal_runs"] = runs
    if runs:
        H.add("rhythm", "runs of equal-length sentences", 1, why, "Break the run: shorten one sentence or join two.", ex, count=runs, penalty=min(4.5, 1.5 * runs), sentence=sentences(ex)[0] if ex else None)
    i, runs, ex = 0, 0, ""
    while i < n:
        j = i
        while j + 1 < n and firsts[j + 1] == firsts[i]:
            j += 1
        if j - i + 1 >= 3:
            runs += 1
            ex = ex or " ".join(sents[i:j + 1])
        i = j + 1
    out["same_start_runs"] = runs
    if runs:
        H.add("rhythm", "consecutive sentences starting with the same word", 2,
              "Repeated sentence openings. The likeliest way to continue a sentence shape is to repeat it, so models start sentence after sentence "
              "with the same word.", "Change the subject or the order of at least one of them.", ex, count=runs, penalty=min(5.0, 2.5 * runs),
              sentence=sentences(ex)[0] if ex else None)
        notes.append("%d run(s) of three or more sentences in a row start with the same word." % runs)
    return out


def _sections(md):
    """→ (title, [{heading, level, lines[]}]) from the raw markdown; text before the first heading is section 0 with heading ''. """
    secs, cur, title, in_code = [], {"heading": "", "level": 0, "lines": []}, None, False
    for raw in (md or "").splitlines():
        s = raw.strip()
        if s.startswith("```"):
            in_code = not in_code
            continue
        if in_code:
            continue
        h = re.match(r"^(#{1,6})\s+(.*?)\s*#*$", s)
        b = re.match(r"^\*\*([^*]{3,120}\?)\*\*$", s) if not h else None
        if h or b:
            text = re.sub(r"[*_`]", "", h.group(2) if h else b.group(1)).strip()
            level = len(h.group(1)) if h else 7
            if level == 1 and title is None:
                title = text
            secs.append(cur)
            cur = {"heading": text, "level": level, "lines": []}
        elif s:
            cur["lines"].append(s)
    secs.append(cur)
    return title, [s for s in secs if s["heading"] or s["lines"]]


def _title_case(h):
    ws = [w for w in re.findall(r"[A-Za-z][A-Za-z'’-]*", h) if len(w) > 3]
    return len(ws) >= 2 and sum(1 for w in ws if w[0].isupper()) / float(len(ws)) >= 0.7


def _structure(md, parts, paras, H, notes, title, broetry, enough_words):
    title_h1, secs = _sections(md)
    title = title or title_h1
    # paragraphs
    counts = [len(sentences(p)) for p in paras if len(p) > 40]
    pinfo = {"n": len(counts), "mode": None, "mode_share": None, "uniform": False}
    if counts:
        freq = {}
        for c in counts:
            freq[c] = freq.get(c, 0) + 1
        mode, hits = sorted(freq.items(), key=lambda kv: (-kv[1], kv[0]))[0]
        pinfo.update({"mode": mode, "mode_share": round(hits / float(len(counts)), 3)})
        if len(counts) >= 5 and enough_words and hits / float(len(counts)) >= 0.7 and not broetry:
            pinfo["uniform"] = True
            H.add("structure", "uniform paragraphs", 2,
                  "Every paragraph is the same size. A model gives each point equal space because it has no view on which point matters more, and it "
                  "never revises; a human draft becomes uneven as the writer cuts and expands.",
                  "Merge two paragraphs, cut one to a single sentence, and let the hardest point run longer.", penalty=6.0)
            notes.append("%d%% of paragraphs are exactly %d sentence%s long." % (round(100.0 * hits / len(counts)), mode, "" if mode == 1 else "s"))
    # sections
    body = [s for s in secs if s["level"] >= 2 and s["level"] <= 6]
    sizes = [len(words(" ".join(s["lines"]))) for s in body]
    sizes = [x for x in sizes if x > 0]
    if len(sizes) >= 3:
        mean = sum(sizes) / float(len(sizes))
        cv = math.sqrt(sum((x - mean) ** 2 for x in sizes) / len(sizes)) / mean
        if cv <= 0.12 and mean >= 40:
            H.add("structure", "every section the same size", 2,
                  "Sections of identical length. The model fills an outline slot by slot with the same amount of text; a writer spends words where "
                  "the difficulty is.", "Expand the section readers will struggle with and shrink the obvious one.", penalty=4.0)
            notes.append("All %d sections are about %d words long." % (len(sizes), round(mean)))
    # headings
    hs = [s["heading"] for s in body if len(s["heading"]) > 3]
    hinfo = {"n": len(hs), "parallel": False, "pattern": None}
    if len(hs) >= 3:
        n = float(len(hs))
        tests = [
            ("gerund-initial (\"Understanding …\", \"Choosing …\")", sum(1 for h in hs if re.match(r"^[\d.\s]*[A-Za-z]{3,}ing\b", h)) / n, 0.6),
            ("\"How to …\" repeated", sum(1 for h in hs if re.match(r"^[\d.\s]*how to\b", h, re.I)) / n, 0.6),
            ("every heading a question", sum(1 for h in hs if h.rstrip().endswith("?")) / n, 0.8 if len(hs) >= 4 else 1.1),
            ("Title Case with a colon (\"Topic: Subtitle\")", sum(1 for h in hs if re.search(r"\S: \S", h) and _title_case(h)) / n, 0.5),
        ]
        best = sorted(tests, key=lambda t: -(t[1] - t[2]))[0]
        if best[1] >= best[2]:
            hinfo.update({"parallel": True, "pattern": best[0]})
            H.add("structure", "parallel headings", 2,
                  "Headings all cut from one template. They are generated as a list, and the most probable next list item copies the grammar of the "
                  "one before.", "Rewrite each heading for its own section: mix a plain label, a statement and at most one question.",
                  hs[0], penalty=5.0, sentence="")
            notes.append("%d%% of headings follow one pattern: %s." % (round(best[1] * 100), best[0]))
    # closing section
    for s in secs:
        if s["heading"] and _CLOSING.match(s["heading"]):
            H.add("structure", "closing section titled \"%s\"" % s["heading"][:40], 2,
                  "A recap section. School essays and SEO templates end with one, so it is the most probable ending; the model cannot judge that the "
                  "reader already has the point.", "Delete the heading. End on the last useful fact or the next step.", s["heading"], penalty=5.0, sentence="")
            notes.append("The piece ends with a section called \"%s\"." % s["heading"][:60])
            break
    # bold-lead bullets
    bullets = re.findall(r"(?m)^\s*(?:[-*+•]|\d+[.)])\s+(.+)$", md or "")
    lead = [b for b in bullets if re.match(r"^\*\*[^*]{2,70}?[:.]?\*\*\s*[:–—-]?\s*\S", b) and re.match(r"^\*\*[^*]*[:.]\*\*|^\*\*[^*]+\*\*\s*[:–—-]", b)]
    if len(bullets) >= 3 and len(lead) / float(len(bullets)) >= 0.7:
        H.add("structure", "every bullet is \"**Bold lead:** explanation\"", 2,
              "The chat-assistant list format. Models are trained to answer in bolded-label bullets because they scan well in a chat window; in an "
              "article it is one of the clearest signatures of generated text.",
              "Turn the list into prose, or use plain bullets of unequal length without the bold labels.", lead[0], count=len(lead), penalty=6.0)
        notes.append("%d of %d bullets use the \"**Bold lead:** explanation\" format." % (len(lead), len(bullets)))
    # intro restates the title
    if title and paras:
        tw = set(_content_words(title))
        first = sentences(paras[0])[:1]
        if len(tw) >= 3 and first:
            fw = set(_content_words(first[0]))
            share = len(tw & fw) / float(len(tw))
            if share >= 0.8:
                H.add("structure", "intro restates the title", 2,
                      "The first sentence repeats the title. The title is the strongest context the model has, so the likeliest first sentence is a "
                      "paraphrase of it.", "Open with something the title does not already say.", first[0], penalty=3.0)
                notes.append("The opening sentence repeats %d%% of the title's words." % round(share * 100))
    # FAQ answers that repeat the question
    rep = []
    for s in secs:
        if s["heading"].endswith("?") and s["lines"]:
            qw = set(_content_words(s["heading"]))
            ans = sentences(re.sub(r"[*_`]", "", " ".join(s["lines"])))[:1]
            if len(qw) >= 3 and ans and len(qw & set(_content_words(ans[0]))) / float(len(qw)) >= 0.7:
                rep.append(ans[0])
    if rep:
        H.add("structure", "FAQ answer repeats the question", 2 if len(rep) > 1 else 1,
              "Answers that begin by restating the question. Echoing the prompt is the model's default way to start an answer; it pads the reply "
              "and reads as a template.", "Start with the answer itself: the number, the yes or no, the instruction.", rep[0], count=len(rep),
              penalty=4.0 if len(rep) > 1 else 2.0)
        for r in rep[1:]:
            H.add("structure", "FAQ answer repeats the question", 2, "", "", r, count=0, penalty=0.0)
        notes.append("%d FAQ answer(s) open by repeating the question." % len(rep))
    return pinfo, hinfo


def _punctuation(md, n_words, social, H, notes):
    text = re.sub(r"```.*?```", " ", md or "", flags=re.S)
    per1k = 1000.0 / n_words if n_words else None
    dash_rx = re.compile(u"—| – | -- ")
    dashes = len(dash_rx.findall(text))
    out = {"emdash": dashes, "emdash_per_1k": round(dashes * per1k, 1) if per1k else None}
    if per1k is None:
        return out

    def example(rx):
        for p in re.split(r"\n\s*\n", text):
            for s in sentences(_norm(p)):
                if rx.search(s):
                    return re.sub(r"[*_#`]", "", s)
        return ""
    d = dashes * per1k
    why = ("Em-dash habit. The dash lets a model keep a sentence going without committing to its grammar, so it uses one wherever a clause could be "
           "attached. Edited human prose averages well under 3 per 1,000 words.")
    if d > 7 and dashes >= 3:
        H.add("punctuation", "em-dash overuse", 3, why, "Replace nearly all of them with full stops, commas or brackets (%d dashes, %.1f per 1,000 words; the limit is 3)." % (dashes, d),
              example(dash_rx), count=dashes, penalty=12.0)
        notes.append("%d em-dashes, %.1f per 1,000 words: more than 7 blocks the gate." % (dashes, d))
    elif d > 3 and dashes >= 2:
        H.add("punctuation", "em-dash density", 2, why, "Cut to at most 3 per 1,000 words (%d dashes here, %.1f per 1,000)." % (dashes, d),
              example(dash_rx), count=dashes, penalty=min(10.0, 3.0 + 1.5 * (d - 3)))
        notes.append("%d em-dashes, %.1f per 1,000 words (the limit is 3)." % (dashes, d))
    semi = len(re.findall(r";(?=\s)", text))
    if semi >= 3 and semi * per1k > 4:
        H.add("punctuation", "semicolon overuse", 1, "Semicolons in volume. Models join related clauses with a semicolon far more often than people writing "
              "web or social copy do.", "Split into two sentences.", example(re.compile(r";\s")), count=semi, penalty=3.0)
    bold = 0
    for line in text.splitlines():
        s = line.strip()
        if not s or s.startswith("#") or s.startswith("|") or re.match(r"^(?:[-*+•]|\d+[.)])\s", s):
            continue
        bold += len([m for m in re.finditer(r"(\*\*|__)(?=\S)(.+?)(?<=\S)\1", s) if m.start() > 0 and m.end() < len(s.rstrip(":"))])
    if bold >= 3 and bold * per1k > 4:
        H.add("punctuation", "bold phrases scattered through paragraphs", 2,
              "Bold inside running text. Chat models bold 'key terms' by habit because their answers are formatted for skimming in a chat window.",
              "Remove the bold; if a phrase matters, put it where the sentence stresses it.", example(re.compile(r"\*\*\S.*?\*\*")), count=bold,
              penalty=min(6.0, 2.0 + bold * per1k / 4.0))
        notes.append("%d bolded phrases inside paragraphs." % bold)
    excl = len(re.findall(r"!(?=\s|$|[\"'”’)])", text))
    limit = 25.0 if social else 3.0
    if excl >= (3 if social else 2) and excl * per1k > limit:
        H.add("punctuation", "exclamation marks", 2 if excl * per1k > 2 * limit else 1,
              "Exclamation marks as enthusiasm. Advertising copy in the training data shouts, so the model does; readers take it as a sales voice.",
              "Keep one at most; let the fact carry the excitement.", example(re.compile(r"!")), count=excl, penalty=min(6.0, 2.0 + 0.5 * excl))
        notes.append("%d exclamation marks in %d words." % (excl, n_words))
    ell = len(re.findall(u"\\.\\.\\.|…", text))
    if ell >= 2:
        H.add("punctuation", "ellipsis for drama", 1, "The trailing ellipsis is a suspense device copied from ad copy and social hooks.",
              "End the sentence.", example(re.compile(u"\\.\\.\\.|…")), count=ell, penalty=min(4.0, 1.0 * ell))
    return out


def _emoji_cta(md, parts, n_words, social, platform, H, notes):
    text = md or ""
    lines = [l for l in text.splitlines() if l.strip()]
    emo = [m for m in EMOJI.finditer(text) if m.group(0) != u"️"]
    n_emo = len(emo)
    em = EMOJI.pattern
    start_rx = re.compile(r"^\s*(?:[-*+•]\s*)?(?:%s)" % em)
    start = [l.strip() for l in lines if start_rx.match(l)]
    out = {"emoji": n_emo, "emoji_line_starts": len(start), "hashtags": 0, "broetry": False}
    why_e = ("Emoji as formatting. Engagement-bait posts in scraped social data use ✅ and 🚀 as bullet points, so the model treats that as the "
             "standard layout of a caption. People put an emoji inside a sentence, where it adds tone.")
    if len(start) >= 2:
        H.add("emoji_cta", "emoji as bullet markers", 2, why_e, "Write the points as a sentence or two; keep at most one or two emoji, inside the text.",
              start[0], count=len(start), penalty=min(10.0, 3.0 + 1.5 * len(start)))
        for l in start[1:]:
            H.add("emoji_cta", "emoji as bullet markers", 2, why_e, "", l, count=0, penalty=0.0)
        notes.append("%d lines start with an emoji used as a bullet marker." % len(start))
    elif len(start) == 1:
        H.add("emoji_cta", "emoji at the start of a line", 1, why_e, "Move the emoji into the sentence or drop it.", start[0], penalty=1.5)
    pts = _POINT.findall(text)
    if pts:
        ex = next((l.strip() for l in lines if _POINT.search(l)), "")
        H.add("emoji_cta", "pointing-finger call to action", 2,
              "The 👉 / 👇 arrow before a call to action is copied from growth-hack post templates; it marks the line as a formula.",
              "Write the call to action as a plain sentence with the real detail (the price, the date, where to go).", ex, count=len(pts),
              penalty=min(5.0, 3.0 + (len(pts) - 1)))
    if n_emo:
        if social:
            allowed = max(1.0, n_words / 40.0)
            if n_emo > allowed:
                H.add("emoji_cta", "emoji density", 1, why_e, "Keep to about one emoji per 40 words (%d here in %d words)." % (n_emo, n_words),
                      next((l.strip() for l in lines if EMOJI.search(l)), ""), count=n_emo, penalty=min(6.0, 2.0 + (n_emo - allowed)), sentence="")
                notes.append("%d emoji in %d words; the norm for this platform is about one per 40 words." % (n_emo, n_words))
        else:
            H.add("emoji_cta", "emoji in body copy", 2, "Emoji in an article or page. Chat models decorate headings and lists with emoji by default; "
                  "edited long-form copy does not use them.", "Remove every emoji.", next((l.strip() for l in lines if EMOJI.search(l)), ""),
                  count=n_emo, penalty=min(10.0, 4.0 + n_emo))
            notes.append("%d emoji in a text that is not a social post." % n_emo)
    tags = [t.lower() for t in _HASHTAG.findall(text)]
    out["hashtags"] = len(tags)
    p = str(platform or "").lower().strip()
    limit = 8
    if p in SOCIAL_PLATFORMS:
        limit = min(8, SOCIAL_PLATFORMS[p]) if SOCIAL_PLATFORMS[p] else 8
    tag_line = next((l.strip() for l in lines if len(_HASHTAG.findall(l)) >= 2), "")
    if len(tags) > limit:
        H.add("emoji_cta", "hashtag wall", 2, "A block of hashtags. The model has seen captions ending in fifteen or twenty tags and reproduces the "
              "block; platforms now treat it as spam and readers skip it.",
              "Keep the %d most specific tags that a customer would actually search (%d here)." % (min(limit, 5), len(tags)), tag_line,
              count=len(tags), penalty=min(8.0, 4.0 + 0.5 * (len(tags) - limit)), sentence="")
        notes.append("%d hashtags (more than %d reads as a hashtag wall%s)." % (len(tags), limit, " on %s" % p if p in SOCIAL_PLATFORMS else ""))
    generic = sorted(set(t for t in tags if t in GENERIC_TAGS))
    if len(generic) >= 2:
        H.add("emoji_cta", "generic hashtags", 2, "Tags such as #success #motivation #growth are the most frequent tags in the training data, so they are "
              "the model's first choice for any post. They reach nobody in particular.",
              "Replace with tags specific to the product, the place or the community: " + ", ".join("#" + g for g in generic[:6]) + ".", tag_line,
              count=len(generic), penalty=3.0, sentence="")
        notes.append("Generic hashtags: %s." % ", ".join("#" + g for g in generic[:8]))
    # broetry: one short sentence per line
    paras = [q for q in (_norm(_STRIP.sub("", x)) for x in parts["paragraphs"]) if words(q)]
    if len(paras) >= 6:
        single = [q for q in paras if len(sentences(q)) == 1 and len(words(q)) <= 14]
        if len(single) / float(len(paras)) >= 0.8:
            out["broetry"] = True
            H.add("emoji_cta", "one sentence per line (\"broetry\")", 2,
                  "A single short sentence on every line. This is the viral LinkedIn template; the model reproduces the layout because it has seen "
                  "thousands of posts shaped this way.", "Write two or three normal paragraphs.", " / ".join(single[:3]), count=len(single), penalty=6.0,
                  sentence=single[0])
            notes.append("%d of %d lines are one short sentence each." % (len(single), len(paras)))
    return out


def scan(inp):
    """gate_scan. See the module docstring and CONTRACT.md for the result shape."""
    inp = inp or {}
    md = inp.get("text")
    if not isinstance(md, str):
        raise ValueError("gate_scan needs `text` (markdown string)")
    kind, platform = inp.get("kind") or "", inp.get("platform")
    threshold = inp.get("threshold")
    threshold = 95 if threshold is None else float(threshold)
    allow = sorted(set(_norm(str(a)).lower() for a in (inp.get("allow") or []) if a and str(a).strip()))
    banned = sorted(set(_norm(str(b)) for b in (inp.get("banned_terms") or []) if b and str(b).strip()))
    social = is_social(kind, platform)

    parts = md_parts(md)
    clean = lambda s: _norm(_STRIP.sub("", s))
    paras = [p for p in (clean(x) for x in parts["paragraphs"]) if words(p)]
    bullets = [b for b in (clean(x) for x in parts["bullets"]) if words(b)]
    heads = [h["text"] for h in parts["headings"] if h["text"]]
    units = [("heading", h) for h in heads] + [("para", p) for p in paras] + [("bullet", b) for b in bullets]
    n_words = sum(len(words(u)) for t, u in units if t != "heading")
    notes = []
    H = _Hits(scale=500.0 / max(n_words, 300))
    if n_words == 0:
        notes.append("The text has no words to measure.")
    enough = n_words >= 80

    _scan_phrases(units, H, allow, banned)
    triads = _triads(units, H, n_words) if n_words else {"count": 0, "per_1k": None}
    emo = _emoji_cta(md, parts, n_words, social, platform, H, notes)
    rhythm = _rhythm(paras, H, notes, enough)
    pinfo, hinfo = _structure(md, parts, paras, H, notes, inp.get("title"), emo["broetry"], enough)
    punct = _punctuation(md, n_words, social, H, notes)
    if not enough and n_words:
        notes.append("Under 80 words: sentence rhythm and paragraph shape are not judged on a text this short.")
    elif not rhythm["measured"] and n_words:
        notes.append("Only %d sentences of running prose: too few to judge rhythm." % rhythm["n"])

    vd = None
    if inp.get("voice"):
        vd = voice_distance(voice_vector("\n\n".join(paras + bullets), paras or None), inp.get("voice"))
        if vd is None:
            notes.append("Voice distance could not be measured (the text or the brand sample is too short).")
        elif vd > 0.45:
            H.pen["voice"] += min(CAPS["voice"], 3.0 + (vd - 0.45) * 20.0)
            notes.append("The measured style is far from the brand's own writing (voice distance %.2f; above 0.45 is a different voice)." % vd)

    hits = H.hits()
    lex_n = sum(h["count"] for h in hits if h["kind"] == "lexical")
    if lex_n:
        notes.insert(0, "Machine vocabulary: %d flagged use(s) across %d distinct terms." % (lex_n, len([h for h in hits if h["kind"] == "lexical"])))
    con_n = sum(h["count"] for h in hits if h["kind"] == "construction")
    if con_n:
        notes.insert(1 if lex_n else 0, "Machine sentence shapes: %d (%s)." % (con_n, ", ".join(h["term"] for h in hits if h["kind"] == "construction")[:160]))
    if triads["count"] > 1 and triads["per_1k"] is not None:
        notes.append("%d three-item lists (%.1f per 1,000 words)." % (triads["count"], triads["per_1k"]))

    cats = dict((k, round(min(CAPS[k], H.pen[k]), 1)) for k in CAPS)
    score = int(max(0, min(100, round(100.0 - sum(cats.values())))))
    blocking = [h for h in hits if h["severity"] == 3]
    passed = bool(score >= threshold and not blocking and n_words > 0)
    if passed:
        verdict = "Passes the AI check gate: score %d against a threshold of %g, with no blocking tells." % (score, threshold)
    else:
        worst = sorted(cats.items(), key=lambda kv: -kv[1])[0]
        bits = []
        if blocking:
            bits.append("%d blocking tell%s (%s)" % (len(blocking), "" if len(blocking) == 1 else "s", ", ".join(h["term"] for h in blocking[:4])))
        if worst[1] > 0:
            bits.append("the heaviest penalty is %s (%.1f points)" % (worst[0].replace("_", " / "), worst[1]))
        verdict = "Fails the AI check gate: score %d against a threshold of %g%s." % (score, threshold, "; " + "; ".join(bits) if bits else "")
    for h in hits:
        h.pop("banned", None)
    rhythm_out = dict((k, rhythm[k]) for k in ("n", "mean", "cv", "short", "long", "uniform_share", "same_start_runs", "equal_runs"))
    return {"score": score, "pass": passed, "threshold": threshold, "words": n_words, "social": social, "categories": cats, "blocking": blocking, "hits": hits,
            "flagged_sentences": H.flagged(), "rhythm": rhythm_out, "paragraphs": pinfo, "headings": hinfo, "punctuation": punct,
            "emoji": {"count": emo["emoji"], "line_starts": emo["emoji_line_starts"], "hashtags": emo["hashtags"], "broetry": emo["broetry"]},
            "triads": triads, "voice_distance": vd, "notes": notes, "verdict": verdict}


def scan_many(inp):
    inp = inp or {}
    items = inp.get("items")
    if not isinstance(items, list):
        raise ValueError("gate_scan_many needs `items`: [{id, text, kind, platform?}]")
    results, scores, passed = {}, [], 0
    for i, it in enumerate(items):
        key = str(it.get("id") if it.get("id") is not None else i)
        r = scan({"text": it.get("text") or "", "kind": it.get("kind") or inp.get("kind"), "platform": it.get("platform") or inp.get("platform"),
                  "title": it.get("title"), "allow": (inp.get("allow") or []) + (it.get("allow") or []),
                  "banned_terms": inp.get("banned_terms"), "voice": inp.get("voice"), "threshold": inp.get("threshold")})
        results[key] = r
        scores.append(r["score"])
        passed += 1 if r["pass"] else 0
        log("gate %s: score %d, %s" % (key, r["score"], "pass" if r["pass"] else "fail"))
    avg = safe_div(sum(scores), len(scores))
    return {"results": results, "average": round(avg, 1) if avg is not None else None, "passed": passed, "failed": len(scores) - passed}


def rules(inp):
    """gate_rules: the standing brief for the writing models, and the user's explanation of how the gate works."""
    from cgm.aigate.constructions import RHYTHM_RULES, STRUCTURE_RULES, TEACH
    inp = inp or {}
    kind, platform = inp.get("kind") or "", str(inp.get("platform") or "").lower().strip()
    social = is_social(kind, platform)
    entries = _lexicon()[0]
    never = [e["term"] for e in entries if e["severity"] == 3]
    avoid = [e["term"] for e in entries if e["severity"] == 2]
    cons = ["%s: %s Instead: %s" % (c[0], c[3].split(". ")[0] + ".", c[4]) for c in _constructions()]
    if social:
        limit = SOCIAL_PLATFORMS.get(platform) or 8
        prules = [
            "Emoji are allowed%s, inside sentences only: about one per 40 words. Never as bullet markers or at the start of lines." % (" on " + platform if platform else ""),
            "No pointing-finger (👉 👇) calls to action.",
            "At most %d hashtags, each specific to the product, place or community. Never #success, #motivation, #growth or other generic tags." % min(limit, 8),
            "No engagement boilerplate: \"Ready to …?\", \"Don't miss out\", \"Click the link in bio\", \"Let me know in the comments\", \"Tag a friend\", \"Follow for more\".",
            "No \"Here's what I learned:\" hooks and no one-sentence-per-line layout; write short normal paragraphs.",
            "Open with the news, the scene or the number, the way a person at the brand would type it.",
            "Texts under 80 words are not judged on sentence rhythm or paragraph shape; every other check applies.",
        ]
        if platform == "linkedin":
            prules.append("LinkedIn: no \"I'm thrilled / humbled to announce\"; three to five hashtags at most.")
        if platform in ("x", "twitter"):
            prules.append("X: one or two hashtags at most; no thread-bait (\"A thread 🧵\").")
    else:
        prules = [
            "No emoji anywhere in articles, pages, emails or descriptions.",
            "No hashtags and no social-style calls to action.",
            "Bold at most one or two phrases in the whole piece; never a bold lead on every bullet.",
        ]
    return {"kind": kind, "platform": platform or None, "social": social,
            "how_it_works": ("The gate starts every text at 100 and subtracts for each machine tell it measures: vocabulary, sentence shapes, rhythm, "
                             "structure, punctuation, emoji and call-to-action boilerplate, and distance from the brand's own voice. Phrase penalties are "
                             "scaled per 1,000 words. Any never-use term, any banned term and more than 7 em-dashes per 1,000 words block the text outright."),
            "why_ai_is_predictable": TEACH, "never_use": never, "avoid": avoid, "constructions": cons, "rhythm_rules": RHYTHM_RULES,
            "structure_rules": STRUCTURE_RULES, "platform_rules": prules, "lexicon_size": len(entries),
            "caps": CAPS, "threshold": 95}


def lexicon(inp=None):
    """Every lexicon entry with its why and fix (for the user-facing reference table)."""
    return {"entries": [{"term": e["term"], "severity": e["severity"], "kind": e["kind"], "why": e["why"], "fix": e["fix"]} for e in _lexicon()[0]]}


gate_scan, gate_scan_many, gate_rules = scan, scan_many, rules
COMMANDS = {"gate_scan": scan, "gate_scan_many": scan_many, "gate_rules": rules, "gate_lexicon": lexicon}


# ---- fixes that need no model ----------------------------------------------------------------------------------------
# Only swaps that are safe wherever they occur: the replacement means the same and fits the same grammar. Anything
# that needs judgement stays with the rewriting model.
_SWAPS = [
    (r"utili[sz]e", "use", "v"), (r"leverage", "use", "v"), (r"facilitate", "help", "v"), (r"commence", "start", "v"), (r"endeavou?r", "try", "v"),
    (r"in order to", "to", ""), (r"due to the fact that", "because", ""), 
    (r"prior to", "before", ""), (r"subsequent to", "after", ""), (r"in the event that", "if", ""),
    (r"at this point in time", "now", ""), (r"a number of", "several", ""), (r"the majority of", "most", ""), (r"in close proximity to", "near", ""),
    (r"with regards? to", "about", ""), (r"each and every", "every", ""), (r"first and foremost", "first", ""),
]
_DROPS = [r"it(?:'s| is) (?:important|worth|crucial|essential) (?:to note|noting|to remember|to mention|mentioning|to understand) that\s+", r"it (?:should|must) be noted that\s+",
          r"needless to say,?\s+", r"as (?:previously )?mentioned (?:earlier|above|before),?\s+", r"in today's (?:fast-paced|digital|modern|busy|ever-changing) (?:world|age|era|landscape),?\s+",
          r"at the end of the day,?\s+", r"when all is said and done,?\s+", r"in conclusion,?\s+", r"to sum(?:marise|marize)?(?: up| it up)?,?\s+", r"all in all,?\s+"]
_OPENERS = [(r"additionally", "Also"), (r"furthermore", "Also"), (r"moreover", "And"), (r"consequently", "So"), (r"therefore", "So"), (r"nevertheless", "Still"), (r"nonetheless", "Still"), (r"subsequently", "Then")]
_INFL = {"use": ("uses", "used", "using"), "help": ("helps", "helped", "helping"), "start": ("starts", "started", "starting"), "try": ("tries", "tried", "trying")}


def _case(src, rep):
    return rep[:1].upper() + rep[1:] if src[:1].isupper() else rep


def autofix(inp):
    """gate_autofix: the tells that have one safe correction, corrected in code. → {"text", "applied": [{"from","to","count"}]}"""
    inp = inp or {}
    md = inp.get("text") or ""
    if not isinstance(md, str) or not md.strip():
        return {"text": md, "applied": []}
    social = is_social(inp.get("kind") or "", inp.get("platform"))
    allow = [str(a).lower() for a in (inp.get("allow") or []) if a]
    keep = []

    def hide(m):
        keep.append(m.group(0))
        return "\x00%d\x00" % (len(keep) - 1)
    # links, addresses, code and the allowed names are never touched
    text = re.sub(r"\]\([^)]*\)|https?://\S+|`[^`]*`|<[^>\n]+>", hide, md)
    for a in sorted(allow, key=len, reverse=True):
        if len(a) >= 3:
            text = re.sub(r"(?<!\w)%s(?!\w)" % re.escape(a), hide, text, flags=re.I)
    applied = {}

    def note(a, b):
        k = (a.lower().strip(), b)
        applied[k] = applied.get(k, 0) + 1

    forms = lambda rep: dict(zip(("", "s", "es", "d", "ed", "ing"), (rep, _INFL[rep][0], _INFL[rep][0], _INFL[rep][1], _INFL[rep][1], _INFL[rep][2])))

    def verb(m, rep):
        out = forms(rep).get((m.group(1) or "").lower(), rep)
        note(m.group(0), out)
        return _case(m.group(0), out)

    def lev(m):
        w = m.group(2)
        out = {"leverage": "use", "leverages": "uses", "leveraged": "used", "leveraging": "using"}[w.lower()]
        note(w, out)
        return (m.group(1) or "") + _case(w, out)
    for rx, rep, mode in _SWAPS:
        if rx == "leverage":
            # "leverage" is also a noun: only its verb forms, and the bare word right after a word that takes a verb
            text = re.sub(r"\b((?:to|can|will|could|may|must|should|we|you|they)\s+)(leverage)\b|()\b(leverag(?:es|ed|ing))\b", lambda m: lev(m) if m.group(2) else (note(m.group(4), {"leverages": "uses", "leveraged": "used", "leveraging": "using"}[m.group(4).lower()]) or _case(m.group(4), {"leverages": "uses", "leveraged": "used", "leveraging": "using"}[m.group(4).lower()])), text, flags=re.I)
        elif mode == "v":
            text = re.sub(r"(?<![\w-])" + (rx[:-1] if rx.endswith("e") else rx) + ("e?" if rx.endswith("e") else "") + r"(s|es|d|ed|ing)?(?![\w-])", lambda m, rep=rep: verb(m, rep), text, flags=re.I)
        else:
            text = re.sub(r"(?<![\w-])" + rx + r"(?![\w-])", lambda m, rep=rep: (note(m.group(0), rep) or _case(m.group(0), rep)), text, flags=re.I)
    for rx in _DROPS:
        def drop(m):
            note(m.group(2), "(removed)")
            lead, nxt = m.group(1), m.group(3)
            return lead + (nxt if lead.rstrip().endswith(",") else nxt.upper())
        text = re.sub(r"(^|[.!?]\s+|\n|,\s+)(" + rx + r")(\w|\x00)", drop, text, flags=re.I | re.M)
    for rx, rep in _OPENERS:
        text = re.sub(r"(^|[.!?]\s+|\n)(" + rx + r"),\s+", lambda m, rep=rep: (note(m.group(2), rep) or m.group(1) + rep + ", "), text, flags=re.I | re.M)
    # dashes used as punctuation: a comma does the same work
    n_dash = len(re.findall(u"\\s*—\\s*|\\s+–\\s+|\\s+--\\s+", text))
    if n_dash:
        text = re.sub(u"(\\w)\\s*—\\s*(\\w)|(\\w)\\s+–\\s+(\\w)|(\\w)\\s+--\\s+(\\w)", lambda m: "%s, %s" % (m.group(1) or m.group(3) or m.group(5), m.group(2) or m.group(4) or m.group(6)), text)
        applied[("dash as punctuation", ",")] = n_dash
    if not social:
        n_ex = len(re.findall(r"(?<=\w)!+(?=\s|$|[\"')\]])", text, flags=re.M))
        if n_ex:
            text = re.sub(r"(?<=\w)!+(?=\s|$|[\"')\]])", ".", text, flags=re.M)
            applied[("!", ".")] = n_ex
    text = re.sub(r"[ \t]{2,}", " ", text)
    text = re.sub(r"\x00(\d+)\x00", lambda m: keep[int(m.group(1))], text)
    return {"text": text, "applied": [{"from": a, "to": b, "count": c} for (a, b), c in applied.items()]}


COMMANDS["gate_autofix"] = autofix
