"""Algorithm intelligence (Agent 5).

algo_fetch     read the OFFICIAL engine sources (Google Search Status Dashboard, Search Central blog and
               documentation updates, Bing Webmaster blog, Yandex Webmaster blog, Baidu Search Resource
               Platform), then optional industry trackers marked official = false.  Network.
algo_baseline  the bundled, dated baseline of well-established ranking systems (no network).
algo_overlay   update dates laid over the brand's Search Console clicks (14 days before vs after).
algo_annotate  topics of each update and the audits, pillars and check codes it touches (no network).

The parsers are pure functions over text so they are tested without the network.
"""
import datetime, json, os, re

HERE = os.path.dirname(os.path.abspath(__file__))

# (source key, engine, url, parser, official)
SOURCES = [
    ("google_status", "google", "https://status.search.google.com/incidents.json", "status_json", True),
    ("google_blog", "google", "https://feeds.feedburner.com/blogspot/amDG", "rss", True),
    ("google_docs", "google", "https://developers.google.com/search/updates/search_docs_updates.rss", "rss", True),
    ("bing_blog", "bing", "https://blogs.bing.com/webmaster/feed", "rss", True),
    ("yandex_blog", "yandex", "https://webmaster.yandex.ru/blog", "yandex_html", True),
    ("baidu_rules", "baidu", "https://ziyuan.baidu.com/college/getarticlelist?key_name=guides&type=4&pn=1&rn=20", "baidu_json", True),
    ("google_central", "google", "https://developers.google.com/search/blog/feed.xml", "rss", True),
    # Industry publications (SEO++ algorithm-watch list) — never official. Only items about ranking, algorithm,
    # AI search, policy or measurement changes are kept (INDUSTRY_FILTER); the rest is marketing.
    ("ser_tracker", "google", "https://www.seroundtable.com/index.xml", "rss_filtered", False),
    ("sej", "google", "https://www.searchenginejournal.com/feed/", "rss_industry", False),
    ("sel", "google", "https://searchengineland.com/feed", "rss_industry", False),
    ("sew", "google", "https://www.searchenginewatch.com/feed/", "rss_industry", False),
    ("ahrefs_blog", "google", "https://ahrefs.com/blog/feed/", "rss_industry", False),
    ("semrush_blog", "google", "https://www.semrush.com/blog/feed/", "rss_industry", False),
    ("backlinko", "google", "https://backlinko.com/feed", "rss_industry", False),
    ("yoast_blog", "google", "https://yoast.com/feed/", "rss_industry", False),
]
REFRESH_HOURS = 6

KIND_RULES = [
    ("core", r"\bcore (algorithm )?update\b|основн\w+ обновлен"),
    ("spam", r"\bspam update\b|\blink spam update\b|спам|作弊|飓风|清风|惊雷|烽火|劲风"),
    # a documentation change about spam, links or anything else is a documentation change, not a ranking update
    ("documentation", r"^(added|updated|removed|clarif\w+|deprecat\w+|expanded|new|improved|revised|simplified|changed)\b|documentation|\bguidance\b|\bguidelines?\b"),
    ("feature", r"\bai (overviews?|mode|performance)\b|structured data|rich result|search console|webmaster tools|indexnow|sitemap|crawl|copilot|report\b|api\b|markup"),
]
TRACKER_FILTER = r"algorithm|volatility|core update|spam update|ranking (update|system|volatility)|google update|helpful content|search quality|rater guidelines"
INDUSTRY_FILTER = TRACKER_FILTER + r"|ai overviews?|ai mode|spam polic|site reputation|search console|core web vitals|\binp\b|structured data|rich results?|google (search|discover|merchant)|\bindexing\b|crawl(ing|er)?\b|e-?e-?a-?t|helpful|search update"

# Topic of an update (SEO++ categories) → the audits and pillars it touches → the check codes a brand should re-check.
TOPIC_RULES = [
    ("algorithm_update", r"core (algorithm )?update|algorithm|ranking (update|system|volatility)|volatility|helpful content|search update"),
    ("spam_policy", r"spam|site reputation|scaled content|expired domain|manual action|polic(y|ies)"),
    ("links", r"\blinks?\b|backlink|anchor text|disavow|nofollow"),
    ("ai_search", r"\bai\b|ai overviews?|ai mode|gemini|chatgpt|copilot|perplexity|llms?\b|generative|answer engine"),
    ("technical", r"crawl|index|robots|sitemap|canonical|redirect|http|render|javascript|hreflang|status code|indexnow"),
    ("experience", r"core web vitals|\binp\b|\blcp\b|\bcls\b|page experience|speed|mobile|interstitial"),
    ("structured_data", r"structured data|schema|rich results?|markup|json-ld|snippet"),
    ("content", r"content|e-?e-?a-?t|quality rater|title|meta description|headings?|thin|duplicate"),
    ("local", r"\blocal\b|business profile|maps|reviews?|near me|gbp"),
    ("ecommerce", r"merchant|shopping|product|ecommerce|e-commerce|price|free listings?"),
    ("measurement", r"search console|analytics|\bga4\b|report|api\b|data"),
]
TOPIC_AUDITS = {
    "algorithm_update": (["onpage", "meta", "schema", "backlinks"], ["onpage", "eeat", "visibility"]),
    "spam_policy": (["backlinks", "onpage"], ["authority", "onpage"]),
    "links": (["backlinks"], ["authority"]),
    "ai_search": (["schema", "onpage"], ["ai", "onpage"]),
    "technical": (["technical", "backend"], ["technical"]),
    "experience": (["code"], ["experience"]),
    "structured_data": (["schema"], ["onpage"]),
    "content": (["onpage", "meta"], ["onpage", "eeat"]),
    "local": (["local"], ["local"]),
    "ecommerce": (["merchant"], ["local"]),
    "measurement": ([], []),
}


def topics_of(title, summary=""):
    t = ("%s %s" % (title or "", summary or "")).lower()
    return [k for k, pat in TOPIC_RULES if re.search(pat, t)]


def affected(topics):
    """Topics → {audits, pillars, checks}: the check codes (from the registry) a brand should look at again."""
    from cgm.checks.registry import REGISTRY
    audits, pillars = [], []
    for tp in topics:
        a, p = TOPIC_AUDITS.get(tp, ([], []))
        audits += [x for x in a if x not in audits]
        pillars += [x for x in p if x not in pillars]
    checks = [r["code"] for r in REGISTRY if r["audit"] in audits and r["code"] not in ("X00",)]
    return {"audits": audits, "pillars": pillars, "checks": checks}


def annotate(items):
    """Add topics and the affected audits / pillars / check codes to each update (in place); returns the list."""
    for it in items:
        tps = topics_of(it.get("title"), it.get("summary"))
        if it.get("kind") in ("core",) and "algorithm_update" not in tps:
            tps.insert(0, "algorithm_update")
        if it.get("kind") == "spam" and "spam_policy" not in tps:
            tps.insert(0, "spam_policy")
        it["topics"] = tps
        it.update({"touches": affected(tps)})
    return items


RU_MONTHS = {"января": 1, "февраля": 2, "марта": 3, "апреля": 4, "мая": 5, "июня": 6, "июля": 7, "августа": 8, "сентября": 9, "октября": 10, "ноября": 11, "декабря": 12}


def classify_kind(title):
    t = (title or "").lower()
    for kind, pat in KIND_RULES:
        if re.search(pat, t):
            return kind
    return "other"


def _strip(html, n=400):
    import html as H
    s = re.sub(r"<[^>]+>", " ", H.unescape(html or ""))
    s = re.sub(r"<(https?://[^>\s]+)>", r"(\1)", s)
    return re.sub(r"\s+", " ", s).strip()[:n]


def _item(engine, date, title, url, official, summary="", kind=None):
    title = re.sub(r"\s+", " ", (title or "")).strip()[:300]
    if not title:
        return None
    return {"engine": engine, "date": date, "title": title, "url": (url or "").strip()[:500], "kind": kind or classify_kind(title), "official": bool(official), "summary": (summary or "")[:600]}


def parse_status_json(text, engine="google"):
    """Google Search Status Dashboard incidents.json → ranking incidents only (core / spam / other ranking updates)."""
    out = []
    for inc in json.loads(text):
        if (inc.get("service_name") or "").lower() != "ranking":
            continue
        upd = inc.get("most_recent_update") or {}
        txt = re.sub(r"\s*<(https?://[^>\s]+)>", r" (\1)", upd.get("text") or "")
        end = (inc.get("end") or "")[:10]
        it = _item(engine, (inc.get("begin") or "")[:10] or None, inc.get("external_desc"), "https://status.search.google.com/" + (inc.get("uri") or ""), True,
                   (txt + (" Rollout finished %s." % end if end else " Rollout not marked finished on the dashboard.")).strip())
        if it:
            out.append(it)
    return out


def parse_rss(text, engine, official=True, only=None):
    """RSS 2.0 / Atom → dated items. `only` is a regex the title must match (used for unofficial trackers)."""
    import email.utils
    from xml.etree import ElementTree as ET
    root = ET.fromstring(text.encode("utf-8") if isinstance(text, str) else text)
    out = []
    strip_ns = lambda tag: tag.split("}", 1)[-1]
    for el in root.iter():
        if strip_ns(el.tag) not in ("item", "entry"):
            continue
        f = {}
        for ch in el:
            k = strip_ns(ch.tag)
            if k == "link" and not (ch.text or "").strip():
                f.setdefault("link", ch.attrib.get("href", ""))
            else:
                f.setdefault(k, ch.text or "")
        title = f.get("title", "")
        if only and not re.search(only, title, re.I):
            continue
        raw = f.get("pubDate") or f.get("updated") or f.get("published") or f.get("date") or ""
        date = None
        try:
            date = email.utils.parsedate_to_datetime(raw).date().isoformat()
        except Exception:
            m = re.match(r"(\d{4}-\d{2}-\d{2})", raw.strip())
            date = m.group(1) if m else None
        it = _item(engine, date, title, f.get("link", ""), official, _strip(f.get("description") or f.get("summary") or f.get("content") or ""))
        if it:
            out.append(it)
    return out


def parse_yandex_html(text, today=None):
    """Yandex Webmaster blog index → posts. Dates are Russian ('29 октября, 14:06', '3 марта 2025'); a date with no
    year is this year, or last year when that would lie in the future."""
    today = today or datetime.date.today()
    out = []
    pat = re.compile(r'<a class="b-post[^"]*__title-link" href="(/blog/[^"]+)">\s*<div[^>]*>(.*?)</div>\s*</a>\s*<div class="b-post[^"]*__date">(.*?)</div>', re.S)
    for href, title, when in pat.findall(text):
        date = None
        m = re.search(r"(\d{1,2})\s+([а-яё]+)(?:\s+(\d{4}))?", when.lower())
        if m and m.group(2) in RU_MONTHS:
            y = int(m.group(3)) if m.group(3) else today.year
            try:
                d = datetime.date(y, RU_MONTHS[m.group(2)], int(m.group(1)))
                if not m.group(3) and d > today:
                    d = datetime.date(y - 1, d.month, d.day)
                date = d.isoformat()
            except ValueError:
                date = None
        it = _item("yandex", date, _strip(title, 300), "https://webmaster.yandex.ru" + href, True)
        if it:
            out.append(it)
    return out


def parse_baidu_json(text):
    """Baidu Search Resource Platform (搜索学堂 → 优质指南 / 算法规则) article list JSON."""
    d = json.loads(text)
    out = []
    for a in d.get("list") or []:
        when = (a.get("publish_time") or a.get("update_time") or "")[:10]
        it = _item("baidu", when if re.match(r"\d{4}-\d{2}-\d{2}$", when) else None, a.get("title"), "https://ziyuan.baidu.com/college/articleinfo?id=%s" % a.get("id"), True, _strip(a.get("abstract") or ""))
        if it:
            out.append(it)
    return out


def parse(parser, text, engine, official):
    if parser == "status_json":
        return parse_status_json(text, engine)
    if parser == "rss":
        return parse_rss(text, engine, official)
    if parser == "rss_filtered":
        return parse_rss(text, engine, official, only=TRACKER_FILTER)
    if parser == "rss_industry":
        return parse_rss(text, engine, official, only=INDUSTRY_FILTER)
    if parser == "yandex_html":
        return parse_yandex_html(text)
    if parser == "baidu_json":
        return parse_baidu_json(text)
    raise ValueError("unknown parser %r" % parser)


def fetch(inp):
    """{trackers?: bool, timeout?: s, only?: [source keys]} → {items, sources[{source, engine, url, official, ok, items, error}]}"""
    import requests
    from concurrent.futures import ThreadPoolExecutor
    from cgm.util import log
    from cgm.fastcrawl import USER_AGENT   # the same browser identity as every other request the app makes
    timeout = float(inp.get("timeout") or 20)
    want = set(inp.get("only") or [])
    todo = [s for s in SOURCES if not (want and s[0] not in want) and not (not s[4] and inp.get("trackers") is False)]

    def read(source):
        key, engine, url, parser, official = source
        row = {"source": key, "engine": engine, "url": url, "official": official, "ok": False, "items": 0, "error": None}
        got = []
        try:
            r = requests.get(url, headers={"User-Agent": USER_AGENT, "Accept": "*/*"}, timeout=timeout)
            if r.status_code != 200:
                raise RuntimeError("HTTP %s" % r.status_code)
            text = r.content.decode(r.encoding or "utf-8", errors="replace") if parser not in ("rss", "rss_filtered", "rss_industry") else r.content
            got = parse(parser, text, engine, official)
            if key == "google_docs":              # the documentation-updates feed holds documentation changes only
                for it in got:
                    it["kind"] = "documentation"
            if not got and official:
                row["error"] = "read, but no dated items were recognised — the page layout may have changed"
            row["ok"], row["items"] = bool(got) or not official, len(got)
            log("%s: %d item(s)" % (key, len(got)))
        except Exception as e:
            got = []
            row["error"] = ("%s: %s" % (type(e).__name__, e))[:300]
            log("%s could not be read (%s)" % (key, row["error"]))
        return row, got

    # the sources sit on different sites (one request each), so they are read side by side; results keep the list order
    items, report = [], []
    with ThreadPoolExecutor(max_workers=max(1, min(8, len(todo)))) as pool:
        for row, got in pool.map(read, todo):
            report.append(row)
            items.extend(got)
    seen, uniq = set(), []
    for it in items:
        k = (it["engine"], it["title"], it["url"])
        if k not in seen:
            seen.add(k)
            uniq.append(it)
    return {"items": annotate(uniq), "sources": report, "refresh_hours": REFRESH_HOURS}


def baseline(_inp=None):
    with open(os.path.join(HERE, "baseline.json"), encoding="utf-8") as f:
        return json.load(f)


def overlay(inp):
    """{path: csv(date, clicks, impressions), updates: [{date, ...}], window?: 14} → {updates: [... + brand_impact], has_gsc, range}
    brand_impact compares Search Console clicks in the `window` days before the update with the `window` days from it.
    It is a before/after reading, not proof of cause: seasonality and the brand's own changes are in the same numbers."""
    import pandas as pd
    from cgm.util import safe_div
    w = int(inp.get("window") or 14)
    path = inp.get("path")
    from cgm.algo.rows import read_rows
    df = read_rows(path, inp.get("keep") is True)
    has = df is not None and len(df) > 0
    if has:
        df["date"] = pd.to_datetime(df["date"]).dt.normalize()
        daily = df.groupby("date")[["clicks", "impressions"]].sum().sort_index()
        full = pd.date_range(daily.index.min(), daily.index.max(), freq="D")
        present = daily.index
        daily = daily.reindex(full)
    out = []
    for u in inp.get("updates") or []:
        u = dict(u)
        imp = {"window_days": w, "before_clicks": None, "after_clicks": None, "change_pct": None, "verdict": "no data", "basis": "observed", "source": "gsc", "note": ""}
        d = None
        try:
            d = pd.Timestamp(u.get("date")).normalize() if u.get("date") else None
        except Exception:
            d = None
        if not has:
            imp["note"] = "Search Console is not connected, so the effect on the brand cannot be read."
        elif d is None:
            imp["note"] = "The source gives no date for this item."
        else:
            b = daily.loc[(daily.index >= d - pd.Timedelta(days=w)) & (daily.index < d)]
            a = daily.loc[(daily.index >= d) & (daily.index < d + pd.Timedelta(days=w))]
            nb, na = int(b["clicks"].notna().sum()), int(a["clicks"].notna().sum())
            imp["days_before"], imp["days_after"] = nb, na
            if nb < w or na < w:
                imp["note"] = ("Only %d of %d days before and %d of %d days after are in the stored Search Console data — not enough for a like-for-like comparison." % (nb, w, na, w))
            else:
                bc, ac = float(b["clicks"].sum()), float(a["clicks"].sum())
                ch = safe_div(ac - bc, bc)
                imp.update({"before_clicks": round(bc), "after_clicks": round(ac), "change_pct": None if ch is None else round(ch, 4)})
                imp["verdict"] = "no data" if ch is None else ("gained" if ch >= 0.05 else "lost" if ch <= -0.05 else "flat")
                imp["note"] = "Clicks in the %d days from the update against the %d days before it. A before/after reading, not proof of cause." % (w, w)
        u["brand_impact"] = imp
        out.append(u)
    rng = {"from": str(present.min().date()), "to": str(present.max().date()), "days": int(len(present))} if has else None
    return {"updates": out, "has_gsc": bool(has), "range": rng}


def annotate_cmd(inp):
    return {"items": annotate(list(inp.get("items") or []))}


COMMANDS = {"algo_fetch": fetch, "algo_baseline": baseline, "algo_overlay": overlay, "algo_annotate": annotate_cmd}
