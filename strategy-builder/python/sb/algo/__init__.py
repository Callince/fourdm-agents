"""Platform-algorithm knowledge base.

    sb_algo_seed   {}                       the bundled seed (platforms.json): every asset → platform → pointers
    sb_algo_fetch  {feeds:[{platform, url, kind, official}], since?: 'YYYY-MM-DD', timeout?}
                                            read the platforms' own change feeds → dated items (public pages only)

The seed is loaded into the database once; after that the database is the source and only CHANGES are fetched.
"""
import datetime
import json
import os
import re

from sb.util import log

HERE = os.path.dirname(os.path.abspath(__file__))
CHANGE = re.compile(r"algorithm|ranking|rank(s|ed)?\b|recommend(ation|s|ed)|\breach\b|distribution|core update|spam update|polic(y|ies)|guideline|\bspam\b|ranking signal|eligib|"
                    r"auction|bidding|ad rank|quality score|index(ing|ed)\b|crawl(ing|er)?\b|core web vitals|ai overview|ai mode|helpful content|how .{0,30}(works|ranks|decides)|"
                    r"(new|updat\w+|chang\w+|introduc\w+|launch\w+|deprecat\w+|remov\w+) .{0,40}(feed|reels|shorts|stories|search|review|listing|ads?|creator|monetis|monetiz|discover|label|format)", re.I)


def sb_algo_seed(_inp):
    """The bundled seed: every platforms*.json beside this file, merged (assets with the same key are joined)."""
    assets, order, as_of = {}, [], ""
    for fn in sorted(os.listdir(HERE)):
        if not (fn.startswith("platforms") and fn.endswith(".json")):
            continue
        with open(os.path.join(HERE, fn), encoding="utf-8") as f:
            j = json.load(f)
        as_of = max(as_of, str(j.get("as_of") or ""))
        for a in j.get("assets") or []:
            k = a.get("asset")
            if not k:
                continue
            if k not in assets:
                assets[k] = {"asset": k, "label": a.get("label") or k, "platforms": []}
                order.append(k)
            have = set(p.get("key") for p in assets[k]["platforms"])
            assets[k]["platforms"].extend(p for p in (a.get("platforms") or []) if p.get("key") and p.get("key") not in have)
    if not order:
        raise RuntimeError("no platforms*.json seed file is bundled with the app")
    rank = ["website", "search", "social", "content", "pr", "listings", "paid", "community", "orm"]
    order.sort(key=lambda k: rank.index(k) if k in rank else 99)
    return {"as_of": as_of, "note": "", "assets": [assets[k] for k in order]}


def _strip(html, n=500):
    import html as H
    s = re.sub(r"<[^>]+>", " ", H.unescape(html or ""))
    return re.sub(r"\s+", " ", s).strip()[:n]


def parse_feed(text):
    """RSS 2.0 / Atom → [{date, title, url, summary}]. Pure function (tested without the network)."""
    import email.utils
    from xml.etree import ElementTree as ET
    out = []
    root = ET.fromstring(text)
    ns = {"a": "http://www.w3.org/2005/Atom"}
    for it in root.iter("item"):
        d = None
        try:
            d = email.utils.parsedate_to_datetime(it.findtext("pubDate") or "").date().isoformat()
        except Exception:
            pass
        out.append({"date": d, "title": _strip(it.findtext("title"), 300), "url": (it.findtext("link") or "").strip()[:500], "summary": _strip(it.findtext("description"), 600)})
    for it in root.findall("a:entry", ns):
        link = ""
        for l in it.findall("a:link", ns):
            if l.get("rel") in (None, "alternate"):
                link = l.get("href") or ""
                break
        d = (it.findtext("a:updated", default="", namespaces=ns) or it.findtext("a:published", default="", namespaces=ns))[:10] or None
        out.append({"date": d, "title": _strip(it.findtext("a:title", default="", namespaces=ns), 300), "url": link[:500],
                    "summary": _strip(it.findtext("a:summary", default="", namespaces=ns) or it.findtext("a:content", default="", namespaces=ns), 600)})
    return [o for o in out if o["title"]]


def parse_status_json(text):
    """Google Search Status Dashboard incidents.json → ranking incidents."""
    out = []
    for inc in json.loads(text):
        if (inc.get("service_name") or "").lower() != "ranking":
            continue
        upd = inc.get("most_recent_update") or {}
        out.append({"date": (inc.get("begin") or "")[:10] or None, "title": (inc.get("external_desc") or "")[:300], "url": "https://status.search.google.com/" + (inc.get("uri") or ""),
                    "summary": _strip(upd.get("text"), 600)})
    return [o for o in out if o["title"]]


def parse_html_listing(text, base):
    """An HTML news / blog index → the article links on it (title + URL; pages rarely expose a reliable date)."""
    from urllib.parse import urljoin
    from bs4 import BeautifulSoup
    soup = BeautifulSoup(text, "lxml")
    out, seen = [], set()
    for a in soup.find_all("a", href=True):
        t = re.sub(r"\s+", " ", a.get_text(" ")).strip()
        if not (25 <= len(t) <= 200):
            continue
        u = urljoin(base, a["href"])
        if u in seen or u.rstrip("/") == base.rstrip("/"):
            continue
        seen.add(u)
        tm = a.find_parent().find("time") if a.find_parent() is not None else None
        d = (tm.get("datetime") or "")[:10] if tm is not None and tm.get("datetime") else None
        out.append({"date": d, "title": t, "url": u[:500], "summary": ""})
        if len(out) >= 40:
            break
    return out


def sb_algo_fetch(inp):
    """Feeds are read ten at a time across DIFFERENT hosts (requests to one host stay spaced)."""
    from sb.fastcrawl import fetch_many
    feeds = [f for f in (inp.get("feeds") or []) if isinstance(f, dict) and isinstance(f.get("url"), str) and f["url"].startswith(("http://", "https://")) and f.get("platform")]
    if not feeds:
        return {"items": [], "sources": [], "since": inp.get("since")}
    since = inp.get("since") or (datetime.date.today() - datetime.timedelta(days=int(inp.get("days") or 120))).isoformat()
    by_url = {}
    for f in feeds:
        by_url.setdefault(f["url"], []).append(f)
    urls = list(by_url)
    log("Reading %d official change feed(s) for %d platform(s)" % (len(urls), len(set(f["platform"] for f in feeds))))
    got = fetch_many(urls, workers=12, timeout=int(inp.get("timeout") or 12), retries=1)
    items, sources = [], []
    for u, g in zip(urls, got):
        # state: ok | closed (the site does not allow automated reading — not worth asking again soon) | unreachable (try next time)
        src = {"url": u, "ok": False, "state": "unreachable", "items": 0, "error": None, "platforms": sorted(set(f["platform"] for f in by_url[u]))}
        try:
            if g["status"] != 200 or not g["html"]:
                err = g["error"] or "no answer"
                if "robots" in err or g["status"] in (400, 401, 403, 404, 405, 410, 451):
                    src["state"] = "closed"
                raise RuntimeError(err)
            body = g["html"].lstrip()
            if u.endswith(".json") or body[:1] in ("[", "{"):
                parsed = parse_status_json(body)
            elif body[:200].lower().find("<rss") >= 0 or body[:200].lower().find("<feed") >= 0 or body.startswith("<?xml"):
                parsed = parse_feed(body.encode("utf-8"))
            else:
                parsed = parse_html_listing(body, g["final_url"] or u)
            kept = [p for p in parsed if (p["date"] is None or p["date"] >= since) and CHANGE.search(p["title"] + " " + p["summary"])]
            n = 0
            for f in by_url[u]:
                mine = kept
                if f.get("match"):   # a shared or industry feed: only the items about this platform
                    try:
                        rx = re.compile(f["match"], re.I)
                        mine = [p for p in kept if rx.search(p["title"] + " " + p["summary"])]
                    except re.error:
                        mine = []
                # newest first, a handful per feed: the knowledge base wants what changed lately, not a blog archive
                dated = sorted([p for p in mine if p["date"]], key=lambda p: p["date"], reverse=True)[:8]
                mine = dated + ([] if dated else [p for p in mine if not p["date"]][:4])
                n += len(mine)
                for p in mine:
                    items.append(dict(p, platform=f["platform"], official=bool(f.get("official", True)), kind="update"))
            src["ok"], src["state"], src["items"] = True, "ok", n
        except Exception as e:
            src["error"] = str(e)[:200]
        sources.append(src)
    log("Change feeds: %d of %d read, %d dated item(s) since %s" % (sum(1 for s in sources if s["ok"]), len(sources), len(items), since))
    return {"items": items, "sources": sources, "since": since}


COMMANDS = {"sb_algo_seed": sb_algo_seed, "sb_algo_fetch": sb_algo_fetch}
