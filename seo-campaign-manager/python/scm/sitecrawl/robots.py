"""robots.txt and XML sitemap parsing — pure functions over text (the fetch happens in the caller)."""
import re
from urllib.parse import urlparse


def parse_robots(text):
    """→ {groups: [{agents[], allow[], disallow[]}], sitemaps[], crawl_delay, lines, errors[]}"""
    out = {"groups": [], "sitemaps": [], "crawl_delay": None, "lines": 0, "errors": []}
    if text is None:
        return out
    if re.search(r"<\s*(html|!doctype)", text[:400], re.I):
        out["errors"].append("robots.txt returns an HTML page, not a robots file")
        return out
    cur, last_was_agent = None, False
    for raw in text.splitlines():
        line = raw.split("#", 1)[0].strip()
        if not line:
            continue
        out["lines"] += 1
        if ":" not in line:
            out["errors"].append("unparseable line: %s" % line[:80])
            continue
        k, v = line.split(":", 1)
        k, v = k.strip().lower(), v.strip()
        if k == "user-agent":
            if not last_was_agent or cur is None:
                cur = {"agents": [], "allow": [], "disallow": []}
                out["groups"].append(cur)
            cur["agents"].append(v.lower())
            last_was_agent = True
            continue
        last_was_agent = False
        if k == "sitemap":
            if v and v not in out["sitemaps"]:
                out["sitemaps"].append(v)
        elif k in ("allow", "disallow"):
            if cur is None:
                out["errors"].append("%s rule before any User-agent line" % k)
                continue
            if v or k == "allow":
                cur[k].append(v)
        elif k == "crawl-delay":
            try:
                out["crawl_delay"] = float(v)
            except ValueError:
                out["errors"].append("crawl-delay is not a number: %s" % v[:20])
        elif k not in ("host", "clean-param", "request-rate", "visit-time", "noindex"):
            out["errors"].append("unknown directive: %s" % k[:40])
    return out


def _rule_rx(rule):
    rx = re.escape(rule).replace(r"\*", ".*")
    if rx.endswith(r"\$"):
        rx = rx[:-2] + "$"
    return re.compile("^" + rx)


def robots_allows(parsed, url, agent="googlebot"):
    """Google's matching: the most specific user-agent group, then the longest matching rule; allow wins a tie."""
    groups = parsed.get("groups") or []
    agent = agent.lower()
    pick = [g for g in groups if any(a != "*" and a in agent for a in g["agents"])] or [g for g in groups if "*" in g["agents"]]
    if not pick:
        return True
    p = urlparse(url)
    path = (p.path or "/") + ("?" + p.query if p.query else "")
    best = (-1, True)
    for g in pick:
        for kind in ("allow", "disallow"):
            for rule in g[kind]:
                if not rule:
                    continue
                if _rule_rx(rule).match(path):
                    ln = len(rule)
                    if ln > best[0] or (ln == best[0] and kind == "allow"):
                        best = (ln, kind == "allow")
    return best[1]


def blocking_rule(parsed, url, agent="googlebot"):
    """The disallow rule that blocks `url`, or None."""
    if robots_allows(parsed, url, agent):
        return None
    p = urlparse(url)
    path = (p.path or "/") + ("?" + p.query if p.query else "")
    hits = [r for g in parsed.get("groups") or [] for r in g["disallow"] if r and _rule_rx(r).match(path)]
    return max(hits, key=len) if hits else None


def parse_sitemap(xml_bytes):
    """→ {kind: "index"|"urlset"|"invalid", urls: [{loc, lastmod}], sitemaps: [loc], error}"""
    from lxml import etree
    out = {"kind": "invalid", "urls": [], "sitemaps": [], "error": None}
    if not xml_bytes:
        out["error"] = "empty document"
        return out
    if isinstance(xml_bytes, str):
        xml_bytes = xml_bytes.encode("utf-8")
    if xml_bytes[:2] == b"\x1f\x8b":
        import gzip
        try:
            xml_bytes = gzip.decompress(xml_bytes)
        except Exception as e:
            out["error"] = "gzip could not be read (%s)" % e
            return out
    try:
        root = etree.fromstring(xml_bytes, parser=etree.XMLParser(recover=True, resolve_entities=False, no_network=True, huge_tree=False))
    except Exception as e:
        out["error"] = "not well-formed XML (%s)" % str(e)[:100]
        return out
    if root is None:
        out["error"] = "not XML"
        return out
    tag = etree.QName(root).localname.lower() if isinstance(root.tag, str) else ""
    def child(el, name):
        for c in el:
            if isinstance(c.tag, str) and etree.QName(c).localname.lower() == name:
                return (c.text or "").strip()
        return ""
    if tag == "sitemapindex":
        out["kind"] = "index"
        out["sitemaps"] = [x for x in (child(s, "loc") for s in root) if x]
    elif tag == "urlset":
        out["kind"] = "urlset"
        for u in root:
            loc = child(u, "loc")
            if loc:
                out["urls"].append({"loc": loc, "lastmod": child(u, "lastmod")})
    else:
        out["error"] = "root element is <%s>, expected <urlset> or <sitemapindex>" % (tag or "?")
    return out
