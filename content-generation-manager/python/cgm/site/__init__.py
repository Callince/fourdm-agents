"""Site reader and the site cache.

    site_read        crawl one site (Scrapy → Selenium → Apify, robots.txt obeyed) and cache it
    site_read_many   competitors side by side: home page + the most content-like internal pages (plain HTTP, robots.txt obeyed)
    site_fetch_urls  fetch exactly the URLs given (search-result pages) and cache them

The cache is `<cache_dir>/<key>.json`; this package is its only writer. `load_cache(cache_dir, key)` is what the readers
(style, compmap, products, seoplan, score) use: a missing or unreadable file is "no pages + a gap", never an exception.
"""
import datetime
import json
import os
import re

from cgm.util import log

PAGE_FIELDS = ["url", "kind", "title", "meta_description", "h1", "h2", "h3", "text", "word_count", "internal_links", "ld_products", "prices", "schema_types", "lang"]
MAX_LINKS = 120  # internal links kept per cached page
_KEY = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$")
_TS = "%Y-%m-%dT%H:%M:%SZ"

# internal links never worth reading for content
_SKIP_LINK = re.compile(
    r"(?<![a-z])(?:login|log-in|signin|sign-in|signup|sign-up|register|account|my-account|cart|basket|bag|checkout|wishlist|"
    r"privacy|terms|cookies?|legal|disclaimer|refund|returns?|shipping|policy|policies|sitemap|search|tag|tags|author|feed|"
    r"wp-admin|wp-login|cdn-cgi|careers?|jobs?|track|order-tracking|unsubscribe|password|compare)(?![a-z])", re.I)
_GOOD_PATH = re.compile(r"(?<![a-z])(?:blogs?|articles?|guides?|stories|journal|insights?|learn|resources|news|recipes?|how-to|products?|collections?|shop)(?![a-z])", re.I)
_SKIP_KINDS = ("checkout", "legal", "careers", "lead", "store_locator")


# ───────────────────────── cache ─────────────────────────

def _path(cache_dir, key):
    if not cache_dir:
        raise ValueError("cache_dir is required.")
    if not key or not _KEY.match(str(key)):
        raise ValueError("key must be a short name made of letters, digits, '-' and '_' (got %r)." % (key,))
    return os.path.join(str(cache_dir), "%s.json" % key)


def load_cache(cache_dir, key):
    """→ (doc, gap). `doc` always has `pages` (a list, possibly empty); `gap` is a sentence when the file is missing or unreadable."""
    empty = {"key": key, "label": key, "url": "", "read_at": None, "method": "none", "pages": []}
    try:
        path = _path(cache_dir, key)
    except ValueError as e:
        return empty, "%s" % e
    if not os.path.isfile(path):
        return empty, "%s: this site has not been read yet (no cache file %s.json)." % (key, key)
    try:
        with open(path, encoding="utf-8") as f:
            doc = json.load(f)
    except Exception as e:
        return empty, "%s: the cache file could not be read (%s)." % (key, type(e).__name__)
    if not isinstance(doc, dict):
        return empty, "%s: the cache file is not a site record." % key
    pages = [p for p in (doc.get("pages") or []) if isinstance(p, dict) and p.get("url")]
    doc["pages"] = pages
    doc.setdefault("key", key)
    doc["label"] = doc.get("label") or key
    doc.setdefault("url", "")
    return doc, (None if pages else "%s: the site was read but no page with content came back." % doc["label"])


def _slim(page):
    """A parsed page → the cached page (the contract's fields only)."""
    out = {}
    for k in PAGE_FIELDS:
        v = page.get(k)
        if k in ("h1", "h2", "h3", "ld_products", "prices", "schema_types"):
            v = list(v or [])
        elif k == "internal_links":
            v = [{"url": l.get("url"), "text": l.get("text") or ""} for l in (v or []) if isinstance(l, dict) and l.get("url")][:MAX_LINKS]
        elif k == "word_count":
            v = int(v) if isinstance(v, (int, float)) else len((page.get("text") or "").split())
        else:
            v = v or ""
        out[k] = v
    out["kind"] = out["kind"] or "other"
    return out


def _dedupe(pages):
    seen, out = set(), []
    for p in pages:
        u = (p.get("url") or "").rstrip("/")
        if not u or u in seen:
            continue
        seen.add(u)
        out.append(p)
    return out


def _now():
    return datetime.datetime.utcnow()


def _write(cache_dir, key, label, url, method, pages, gaps, notes):
    path = _path(cache_dir, key)
    os.makedirs(str(cache_dir), exist_ok=True)
    doc = {"key": key, "label": label or key, "url": url or "", "read_at": _now().strftime(_TS), "method": method or "none",
           "pages": [_slim(p) for p in _dedupe(pages)], "gaps": list(gaps or []), "notes": list(notes or [])}
    tmp = "%s.%d.tmp" % (path, os.getpid())
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False)
    os.replace(tmp, path)
    return doc


def _age_hours(doc):
    try:
        t = datetime.datetime.strptime(str(doc.get("read_at")), _TS)
    except Exception:
        return None
    return (_now() - t).total_seconds() / 3600.0


def _fresh(cache_dir, key, max_age_h, urls=None):
    """The cached record when it exists, has pages, is younger than max_age_h and is about the same site; else None."""
    doc, _gap = load_cache(cache_dir, key)
    if not doc["pages"]:
        return None
    age = _age_hours(doc)
    if age is None or age < -1 or age > float(max_age_h):
        return None
    if urls:
        from cgm.crawl.parse import registered_domain
        want = set(registered_domain(u) for u in urls if u)
        have = set(registered_domain(p["url"]) for p in doc["pages"][:200]) | set([registered_domain(doc.get("url") or "")])
        if want and not (want & have):
            return None
    return doc


def summarise(doc, cached=False, gaps=None, notes=None):
    """The summary every `site_*` command returns for one cached site."""
    from cgm.site.common import page_words
    pages = doc.get("pages") or []
    kinds = {}
    total = 0
    for p in pages:
        w = page_words(p)
        total += w
        k = kinds.setdefault(p.get("kind") or "other", {"kind": p.get("kind") or "other", "pages": 0, "words": 0})
        k["pages"] += 1
        k["words"] += w
    sample = sorted(pages, key=lambda p: -page_words(p))[:25]
    g = list(gaps if gaps is not None else (doc.get("gaps") or []))
    n = list(notes if notes is not None else (doc.get("notes") or []))
    if not pages and not g:
        g.append("%s: no page could be read." % (doc.get("label") or doc.get("key")))
    empty = sum(1 for p in pages if not (p.get("text") or "").strip())
    if empty:
        n.append("%d of %d pages carry no body text (titles and headings only)." % (empty, len(pages)))
    return {"key": doc.get("key"), "label": doc.get("label"), "url": doc.get("url") or "", "pages": len(pages), "words": total,
            "method": doc.get("method") or "none", "cached": bool(cached), "read_at": doc.get("read_at"),
            "by_kind": sorted(kinds.values(), key=lambda k: (-k["pages"], -k["words"], k["kind"])),
            "sample": [{"url": p["url"], "title": p.get("title") or "", "kind": p.get("kind") or "other", "word_count": page_words(p)} for p in sample],
            "gaps": g, "notes": n}


def _norm(u):
    u = (u or "").strip()
    if not u:
        return ""
    return u if u.startswith(("http://", "https://")) else "https://" + u


def _urls(inp):
    raw = inp.get("urls")
    if isinstance(raw, str):
        raw = [raw]
    urls = []
    for u in list(raw or []) + [inp.get("url")]:
        u = _norm(u) if isinstance(u, str) else ""
        if u and u not in urls:
            urls.append(u)
    return urls


def _int(v, default, lo, hi):
    try:
        return max(lo, min(hi, int(v)))
    except (TypeError, ValueError):
        return default


def _num(v, default):
    try:
        return float(v)
    except (TypeError, ValueError):
        return default


# ───────────────────────── commands ─────────────────────────

def site_read(inp):
    key, cache_dir = inp.get("key"), inp.get("cache_dir")
    _path(cache_dir, key)
    label = inp.get("label") or key
    urls = _urls(inp)
    max_age = _num(inp.get("max_age_h"), 24.0)
    if not inp.get("force"):
        doc = _fresh(cache_dir, key, max_age, urls)
        if doc is not None:
            log("%s: using the copy read %s (%d pages) — no crawl" % (doc["label"], doc.get("read_at"), len(doc["pages"])))
            return summarise(doc, cached=True)
    if not urls:
        raise ValueError("site_read needs at least one URL in `urls` (there is no fresh cached copy of %r to reuse)." % key)
    max_pages = _int(inp.get("max_pages"), 40, 1, 500)
    budget = _int(inp.get("budget_s"), 120, 10, 1800)
    log("Reading %s — %s (up to %d pages, %ds, robots.txt obeyed)" % (label, urls[0], max_pages, budget))
    from cgm.crawl import crawl_site
    selenium = inp.get("selenium")
    r = crawl_site(urls, max_pages=max_pages, budget_s=budget, label=label, selenium=True if selenium is None else bool(selenium),
                   apify_token=inp.get("apify_token") or None)
    pages = [p for p in (r.get("pages") or []) if p.get("status", 200) == 200][:max_pages]
    gaps, notes = list(r.get("gaps") or []), list(r.get("notes") or [])
    if not pages:
        old, _g = load_cache(cache_dir, key)
        if old["pages"]:  # a failed re-read must not wipe what was read before
            notes.append("This read returned no pages; the copy from %s is kept." % old.get("read_at"))
            out = summarise(old, cached=True, gaps=gaps, notes=notes)
            return out
    doc = _write(cache_dir, key, label, urls[0], r.get("method"), pages, gaps, notes)
    log("%s: %d pages cached via %s in %ss" % (label, len(doc["pages"]), doc["method"], r.get("seconds")))
    return summarise(doc, cached=False)


def _link_score(link, home_url):
    """How content-like an internal link looks (higher is better); None = do not read it."""
    from cgm.crawl.parse import page_kind, SKIP_EXT
    from urllib.parse import urlparse
    url, text = link.get("url") or "", (link.get("text") or "").strip()
    if not url or len(url) > 200 or SKIP_EXT.search(url):
        return None
    p = urlparse(url)
    path = p.path or "/"
    if path.rstrip("/") == (urlparse(home_url).path or "/").rstrip("/"):
        return None
    if _SKIP_LINK.search(path) or _SKIP_LINK.search(text.replace(" ", "-")):
        return None
    kind = page_kind(url, text)
    if kind in _SKIP_KINDS or kind == "home":
        return None
    segs = [s for s in path.split("/") if s]
    score = {"blog": 5.0, "product": 4.0, "pricing": 2.5, "about": 2.5, "contact": 1.0}.get(kind, 2.0)
    if kind == "blog" and len(segs) < 2:
        score -= 1.0  # the blog index is worth less than an article
    if _GOOD_PATH.search(path):
        score += 0.5
    if segs and len(segs[-1].split("-")) >= 4:
        score += 1.0  # a long slug is nearly always an article or a product
    if len(text.split()) >= 4:
        score += 0.5
    if p.query:
        score -= 1.5
    if len(segs) > 4:
        score -= 0.5
    return score


def pick_links(home_page, n):
    """The n most content-like internal links of a parsed home page, best first, at most 60 % of them of one kind of path."""
    from cgm.crawl.parse import same_site, registered_domain
    root = registered_domain(home_page["url"])
    best = {}
    for i, l in enumerate(home_page.get("internal_links") or []):
        if not same_site(l.get("url") or "", root):
            continue
        s = _link_score(l, home_page["url"])
        if s is None:
            continue
        u = l["url"].split("#")[0]
        if u not in best or s > best[u][0]:
            best[u] = (s, i if u not in best else best[u][1])
    ranked = sorted(best.items(), key=lambda kv: (-kv[1][0], kv[1][1]))
    return [u for u, _s in ranked][:n]


def _parse(f, url, depth, gaps, label):
    """One fetch_many result → parsed page or None (with the reason added to gaps)."""
    from cgm.crawl.parse import parse_page, looks_blocked
    if f.get("status") != 200 or not f.get("html"):
        gaps.append("%s: %s was not read — %s." % (label, url, f.get("error") or "no answer"))
        return None
    try:
        pg = parse_page(f["html"], f.get("final_url") or url, 200, depth)
    except Exception as e:
        gaps.append("%s: %s could not be parsed (%s)." % (label, url, type(e).__name__))
        return None
    if pg["word_count"] < 150 and looks_blocked(f["html"]):
        gaps.append("%s: %s answered with a bot check instead of the page." % (label, url))
        return None
    return pg


def site_read_many(inp):
    cache_dir = inp.get("cache_dir")
    sites = [s for s in (inp.get("sites") or []) if isinstance(s, dict)]
    if not sites:
        raise ValueError("site_read_many needs `sites`: [{key, label, url}].")
    each = _int(inp.get("pages_each"), 8, 1, 40)
    max_age = _num(inp.get("max_age_h"), 24.0)
    out = [None] * len(sites)
    todo = []
    for i, s in enumerate(sites):
        _path(cache_dir, s.get("key"))
        s = dict(s, url=_norm(s.get("url")), label=s.get("label") or s.get("key"))
        sites[i] = s
        doc = None if inp.get("force") else _fresh(cache_dir, s["key"], max_age, [s["url"]] if s["url"] else None)
        if doc is not None:
            out[i] = summarise(doc, cached=True)
        elif not s["url"]:
            out[i] = summarise({"key": s["key"], "label": s["label"], "url": "", "pages": []}, gaps=["%s: no URL was given." % s["label"]], notes=[])
        else:
            todo.append(i)
    if todo:
        from cgm.fastcrawl import fetch_many
        log("Reading %d site(s) side by side: %s" % (len(todo), ", ".join(sites[i]["label"] for i in todo)))
        try:
            first = fetch_many([sites[i]["url"] for i in todo], workers=12)
        except Exception as e:
            first = [{"status": None, "html": "", "final_url": sites[i]["url"], "error": "the fetch failed (%s)" % type(e).__name__} for i in todo]
        state, follow = {}, []
        for i, f in zip(todo, first):
            s = sites[i]
            gaps, notes, pages = [], [], []
            home = _parse(f, s["url"], 0, gaps, s["label"])
            want = []
            if home is not None:
                pages.append(home)
                want = pick_links(home, each - 1 + 3)  # a few spares for pages that fail
                if each > 1 and not want:
                    notes.append("The home page links to no content pages a crawler can follow.")
                follow.extend((i, u) for u in want)
            state[i] = {"gaps": gaps, "notes": notes, "pages": pages, "want": len(want)}
        if follow:
            try:
                second = fetch_many([u for _i, u in follow], workers=16)
            except Exception as e:
                second = [{"status": None, "html": "", "final_url": u, "error": "the fetch failed (%s)" % type(e).__name__} for _i, u in follow]
            for (i, u), f in zip(follow, second):
                st = state[i]
                if len(st["pages"]) >= each:
                    continue
                skipped = []
                pg = _parse(f, u, 1, skipped, sites[i]["label"])
                if pg is not None:
                    st["pages"].append(pg)
                else:
                    st.setdefault("failed", []).extend(skipped)
        for i in todo:
            s, st = sites[i], state[i]
            if len(st["pages"]) < min(each, 1 + st["want"]):
                st["gaps"].extend(st.get("failed") or [])
            if not st["pages"]:
                old, _g = load_cache(cache_dir, s["key"])
                if old["pages"]:
                    st["notes"].append("This read returned no pages; the copy from %s is kept." % old.get("read_at"))
                    out[i] = summarise(old, cached=True, gaps=st["gaps"], notes=st["notes"])
                    continue
            doc = _write(cache_dir, s["key"], s["label"], s["url"], "requests" if st["pages"] else "none", st["pages"], st["gaps"], st["notes"])
            out[i] = summarise(doc, cached=False)
        log("Side-by-side read: %d page(s) from %d site(s)" % (sum(o["pages"] for i, o in enumerate(out) if i in todo), len(todo)))
    return {"sites": out}


def site_fetch_urls(inp):
    key, cache_dir = inp.get("key"), inp.get("cache_dir")
    _path(cache_dir, key)
    label = inp.get("label") or key
    urls = _urls(inp)
    if not urls:
        raise ValueError("site_fetch_urls needs `urls`.")
    from cgm.fastcrawl import fetch_many
    log("%s: fetching %d URL(s)" % (label, len(urls)))
    try:
        res = fetch_many(urls, workers=12)
    except Exception as e:
        res = [{"status": None, "html": "", "final_url": u, "error": "the fetch failed (%s)" % type(e).__name__} for u in urls]
    gaps, pages = [], []
    for u, f in zip(urls, res):
        pg = _parse(f, u, 0, gaps, label)
        if pg is not None:
            pages.append(pg)
    if not pages:
        old, _g = load_cache(cache_dir, key)
        if old["pages"]:
            return summarise(old, cached=True, gaps=gaps, notes=["This fetch returned no pages; the copy from %s is kept." % old.get("read_at")])
    doc = _write(cache_dir, key, label, urls[0], "requests" if pages else "none", pages, gaps, [])
    log("%s: %d of %d URL(s) read" % (label, len(doc["pages"]), len(urls)))
    return summarise(doc, cached=False)


# ───────────────────────── the brand's own articles ─────────────────────────
_EDITORIAL = re.compile(r"/(?:blogs?|news|stories|articles?|journal|insights?|guides?|learn|magazine|recipes?|posts?)/[^/?#]+/[^/?#]{4,}|/(?:blogs?|articles?|journal|insights?|stories|guides?|magazine|posts?)/[^/?#]{12,}", re.I)
_SM_EDITORIAL = re.compile(r"blog|article|post|news|stor|journal|insight|guide", re.I)


def _sitemap_urls(home, budget_s=40):
    """Article URLs listed by the site's own sitemaps, newest first. → (urls, note)."""
    import time
    from urllib.parse import urlparse
    from cgm.fastcrawl import fetch_many
    p = urlparse(home)
    root = "%s://%s" % (p.scheme or "https", p.netloc)
    start = time.time()
    seen, found = set(), {}
    queue = [root + "/sitemap.xml", root + "/sitemap_index.xml", root + "/post-sitemap.xml"]
    rounds = 0
    while queue and rounds < 3 and time.time() - start < budget_s:
        rounds += 1
        batch = [u for u in queue if u not in seen][:12]
        queue = []
        seen.update(batch)
        try:
            res = fetch_many(batch, workers=6, timeout=10, retries=1)
        except Exception:
            break
        for u, f in zip(batch, res):
            xml = f.get("html") or ""
            if f.get("status") != 200 or "<loc" not in xml:
                continue
            for m in re.finditer(r"<(sitemap|url)>(.*?)</\1>", xml, re.S | re.I):
                loc = re.search(r"<loc>\s*([^<\s]+)\s*</loc>", m.group(2), re.I)
                if not loc:
                    continue
                link = loc.group(1).replace("&amp;", "&")
                if m.group(1).lower() == "sitemap":
                    if _SM_EDITORIAL.search(link):
                        queue.insert(0, link)
                    elif rounds == 1:
                        queue.append(link)
                elif _EDITORIAL.search(urlparse(link).path or "") and not _SKIP_LINK.search(urlparse(link).path or ""):
                    lm = re.search(r"<lastmod>\s*([^<\s]+)", m.group(2), re.I)
                    found.setdefault(link, lm.group(1) if lm else "")
    urls = [u for u, _d in sorted(found.items(), key=lambda kv: kv[1], reverse=True)]
    return urls, ("%d article URL(s) listed in the site's sitemaps" % len(urls))


def site_editorial(inp):
    """The brand's own articles (blog, guides, stories): the like-for-like reference for long-form voice and for
    originality. Found through the sitemap first, then through article links on pages already read."""
    key, cache_dir = inp.get("key") or "brand-editorial", inp.get("cache_dir")
    _path(cache_dir, key)
    label = inp.get("label") or key
    urls = _urls(inp)
    if not urls:
        raise ValueError("site_editorial needs the site's `urls`.")
    n = _int(inp.get("max_pages"), 24, 1, 80)
    fresh = _fresh(cache_dir, key, _num(inp.get("max_age_h"), 24.0))
    if fresh is not None and fresh["pages"]:
        return summarise(fresh, cached=True)
    notes, gaps = [], []
    found, note = [], ""
    try:
        found, note = _sitemap_urls(urls[0])
    except Exception as e:
        gaps.append("%s: the sitemap could not be read (%s)." % (label, type(e).__name__))
    if note:
        notes.append(note + ".")
    if len(found) < n and inp.get("from_key"):
        from urllib.parse import urlparse
        doc, _g = load_cache(cache_dir, inp["from_key"])
        host = urlparse(urls[0]).netloc.replace("www.", "")
        extra = []
        for pg in doc.get("pages") or []:
            for l in pg.get("internal_links") or []:
                u = (l.get("url") if isinstance(l, dict) else None) or ""
                pu = urlparse(u)
                if pu.netloc.replace("www.", "") == host and _EDITORIAL.search(pu.path or "") and u not in found and u not in extra:
                    extra.append(u)
        if extra:
            notes.append("%d more article link(s) taken from the pages already read." % len(extra))
        found += extra
    if not found:
        gaps.append("%s: no article pages (blog, guides, stories) were found on the site." % label)
        return summarise(_write(cache_dir, key, label, urls[0], "none", [], gaps, notes), cached=False)
    from cgm.fastcrawl import fetch_many
    pick = found[:int(n * 1.5)]
    log("%s: reading %d of its own articles (%s)" % (label, min(len(pick), n), note or "linked from the site"))
    try:
        res = fetch_many(pick, workers=4, timeout=15, retries=2)
    except Exception as e:
        res = [{"status": None, "html": "", "final_url": u, "error": "the fetch failed (%s)" % type(e).__name__} for u in pick]
    pages, miss = [], []
    for u, f in zip(pick, res):
        pg = _parse(f, u, 1, miss, label)
        if pg is not None and (pg.get("word_count") or 0) >= 250:
            pg["kind"] = "blog"
            pages.append(pg)
        if len(pages) >= n:
            break
    if miss and not pages:
        gaps.extend(miss[:3])
    doc = _write(cache_dir, key, label, urls[0], "requests" if pages else "none", pages, gaps, notes)
    log("%s: %d article(s) read" % (label, len(doc["pages"])))
    return summarise(doc, cached=False)


COMMANDS = {"site_read": site_read, "site_read_many": site_read_many, "site_fetch_urls": site_fetch_urls, "site_editorial": site_editorial}
