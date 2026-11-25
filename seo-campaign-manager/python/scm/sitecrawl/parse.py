"""HTML → crawl record. Pure functions, no network: the Scrapy spider, the Selenium render pass, the demo site
and the unit tests all go through `parse_html`, so a real crawl and the demo crawl produce the same shape.

Everything recorded here was literally found in the page or its response headers.
"""
import hashlib
import json
import re
from urllib.parse import urljoin, urlparse, urlunparse, parse_qsl, urlencode

TRACKING_PARAMS = re.compile(r"^(utm_[a-z]+|gclid|fbclid|msclkid|mc_cid|mc_eid|_ga|ref|srsltid)$", re.I)
SKIP_EXT = re.compile(r"\.(jpe?g|png|gif|webp|avif|svg|ico|css|js|mjs|json|xml|zip|gz|rar|7z|mp4|webm|mov|avi|mp3|wav|woff2?|ttf|eot|docx?|xlsx?|pptx?|csv|apk|dmg|exe)(\?|$)", re.I)
PDF_EXT = re.compile(r"\.pdf(\?|$)", re.I)
GENERIC_ANCHORS = set("click here|here|read more|learn more|more|know more|view|view more|details|link|this|this page|see more|continue|go".split("|"))
GENERIC_ALT = re.compile(r"^(image|img|photo|picture|pic|banner|logo|icon|untitled|dsc[_-]?\d*|img[_-]?\d*|screenshot.*|\d+)$", re.I)

MAX_LINKS = 150
MAX_HEADINGS = 60
MAX_SCHEMA_CHARS = 6000


def norm_url(u, base=None):
    """Absolute, fragment-free, tracking-parameter-free URL; host lower-cased; '' when it is not http(s)."""
    if not u:
        return ""
    u = u.strip()
    if base:
        u = urljoin(base, u)
    p = urlparse(u)
    if p.scheme not in ("http", "https") or not p.netloc:
        return ""
    host = p.netloc.lower()
    if (p.scheme == "http" and host.endswith(":80")) or (p.scheme == "https" and host.endswith(":443")):
        host = host.rsplit(":", 1)[0]
    q = [(k, v) for k, v in parse_qsl(p.query, keep_blank_values=True) if not TRACKING_PARAMS.match(k)]
    return urlunparse((p.scheme, host, p.path or "/", "", urlencode(q), ""))


def host_of(u):
    return (urlparse(u).netloc or "").lower().split(":")[0]


def bare_host(u):
    h = host_of(u)
    return h[4:] if h.startswith("www.") else h


_TLD = [None]


def registrable(u):
    """Registrable domain (example.co.in) from the bundled public-suffix snapshot — never fetches the list."""
    h = bare_host(u) if "//" in u else u.lower()
    try:
        if _TLD[0] is None:
            import tldextract
            _TLD[0] = tldextract.TLDExtract(suffix_list_urls=(), cache_dir=None)
        e = _TLD[0](h)
        if e.domain and e.suffix:
            return "%s.%s" % (e.domain, e.suffix)
    except Exception:
        pass
    parts = h.split(".")  # a suffix the list does not know (.test, .example, .internal): the last two labels
    return ".".join(parts[-2:]) if len(parts) > 2 and not parts[-1].isdigit() else h


def in_scope(url, start_url, scope="domain"):
    """Is `url` inside the brief's site scope?  domain = same registrable domain; subdomain = same host
    (www-insensitive); folder = same host and under the start URL's path."""
    if not url:
        return False
    if scope == "subdomain":
        return bare_host(url) == bare_host(start_url)
    if scope == "folder":
        base = (urlparse(start_url).path or "/").rstrip("/") + "/"
        path = urlparse(url).path or "/"
        return bare_host(url) == bare_host(start_url) and (path.rstrip("/") + "/").startswith(base)
    return registrable(url) == registrable(start_url)


def _text(el):
    return re.sub(r"\s+([,.;:!?])", r"\1", re.sub(r"\s+", " ", " ".join(el.itertext()))).strip()


def _types_of(node, out):
    if isinstance(node, list):
        for n in node:
            _types_of(n, out)
    elif isinstance(node, dict):
        t = node.get("@type")
        for x in (t if isinstance(t, list) else [t]):
            if isinstance(x, str) and x not in out:
                out.append(x)
        for k, v in node.items():
            if k != "@type" and isinstance(v, (dict, list)):
                _types_of(v, out)


def extract_jsonld(tree):
    """→ (blocks[parsed], types[], errors[{error, detail}]) from every <script type="application/ld+json">."""
    blocks, types, errors = [], [], []
    for s in tree.xpath('//script[translate(@type,"ABCDEFGHIJKLMNOPQRSTUVWXYZ","abcdefghijklmnopqrstuvwxyz")="application/ld+json"]'):
        raw = (s.text or "").strip()
        if not raw:
            errors.append({"error": "empty JSON-LD block", "detail": ""})
            continue
        try:
            data = json.loads(raw)
        except Exception as e:
            cleaned = re.sub(r",\s*([}\]])", r"\1", re.sub(r"^\s*<!--|-->\s*$", "", raw))
            try:
                data = json.loads(cleaned)
                errors.append({"error": "JSON-LD only parses after clean-up (trailing comma or HTML comment)", "detail": str(e)[:120]})
            except Exception:
                errors.append({"error": "JSON-LD is not valid JSON", "detail": str(e)[:160]})
                continue
        blocks.append(data)
        _types_of(data.get("@graph", data) if isinstance(data, dict) else data, types)
    return blocks, types, errors


def dom_signature(body):
    """Short hash of the page's structural skeleton (tag + first class, two levels under <body>), so pages built
    from the same template share a signature whatever their copy says."""
    if body is None:
        return ""
    parts = []
    for el in body:
        if not isinstance(el.tag, str) or el.tag in ("script", "style", "noscript", "link", "template", "svg", "iframe"):
            continue
        kids = []
        for k in el:
            if isinstance(k.tag, str) and k.tag not in ("script", "style", "noscript", "link", "template"):
                kids.append(k.tag + "." + re.sub(r"[\d_-]+$", "", ((k.get("class") or "").split() or [""])[0]))
        # runs of the same child (cards, list items) collapse so a 5-item list and a 9-item list still match
        dedup = [k for i, k in enumerate(kids) if i == 0 or k != kids[i - 1]]
        parts.append(el.tag + "." + re.sub(r"[\d_-]+$", "", ((el.get("class") or "").split() or [""])[0]) + ">" + ",".join(dedup[:14]))
    return hashlib.sha1("|".join(parts).encode("utf-8")).hexdigest()[:8] if parts else ""


CMS_SIGNS = [
    ("WordPress", re.compile(r"/wp-content/|/wp-includes/|wp-json", re.I)),
    ("Shopify", re.compile(r"cdn\.shopify\.com|Shopify\.theme|myshopify\.com", re.I)),
    ("Magento / Adobe Commerce", re.compile(r"/static/version\d+/|Magento_|mage/cookies|/pub/static/", re.I)),
    ("Wix", re.compile(r"static\.wixstatic\.com|wix-warmup-data|_wixCIDX", re.I)),
    ("Squarespace", re.compile(r"static1\.squarespace\.com|Static\.SQUARESPACE_CONTEXT", re.I)),
    ("Webflow", re.compile(r"assets\.website-files\.com|data-wf-site|webflow\.js", re.I)),
    ("Drupal", re.compile(r"/sites/default/files/|Drupal\.settings|drupal-settings-json", re.I)),
    ("Next.js", re.compile(r"__NEXT_DATA__|/_next/static/|self\.__next_f", re.I)),
    ("Nuxt", re.compile(r"__NUXT__|/_nuxt/", re.I)),
    ("Gatsby", re.compile(r"___gatsby|/page-data/", re.I)),
    ("Angular", re.compile(r"ng-version=|<app-root", re.I)),
    ("React (client-rendered)", re.compile(r'<div id="root">\s*</div>|data-reactroot', re.I)),
    ("Vue", re.compile(r'data-v-app|<div id="app">\s*</div>', re.I)),
]


def detect_signs(html, generator=""):
    found = []
    g = (generator or "").lower()
    for name in ("WordPress", "Drupal", "Joomla", "Wix", "Squarespace", "Shopify", "Webflow", "Ghost", "Hugo", "Gatsby", "Next.js"):
        if name.lower() in g:
            found.append(name)
    head = html[:400000]
    for name, rx in CMS_SIGNS:
        if name not in found and rx.search(head):
            found.append(name)
    return found


def parse_html(html, url, status=200, headers=None):
    """One crawl record from an HTML document. `headers` = response headers ({name: value}, any case)."""
    import lxml.html

    headers = {str(k).lower(): str(v) for k, v in (headers or {}).items()}
    url = norm_url(url) or url
    rec = {
        "url": url, "status": status, "title": "", "title_count": 0, "meta_description": "", "desc_count": 0, "h1": "", "h1_count": 0, "headings": [],
        "word_count": 0, "canonical": "", "robots": "", "noindex": False, "nofollow": False, "hreflang": [], "lang": "", "schema_types": [], "schema_raw": [],
        "schema_errors": [], "links": [], "links_total": 0, "external_links": 0, "nofollow_links": 0, "generic_anchors": 0, "images": 0, "images_missing_alt": 0, "images_generic_alt": 0,
        "images_no_dimensions": 0, "images_lazy": 0, "image_samples": [], "og": {}, "viewport": False, "charset": False, "doctype": False, "scripts": 0, "scripts_external": 0,
        "scripts_blocking": 0, "third_party_hosts": [], "stylesheets": 0, "mixed_content": 0, "generator": "", "signs": [], "dom_sig": "", "text_excerpt": "", "forms": 0,
        "videos": 0, "pdf_links": [], "faq_pairs": [], "breadcrumb": False, "rel_next": "", "rel_prev": "", "heading_skips": 0, "iframes": 0, "has_nav": False,
        "security": {}, "server": "", "cache_control": "", "bytes": len(html.encode("utf-8", "ignore")) if isinstance(html, str) else len(html or b""),
        "date_published": "", "date_modified": "", "years_mentioned": [],
    }
    xr = headers.get("x-robots-tag", "")
    rec["security"] = {"hsts": "strict-transport-security" in headers, "csp": "content-security-policy" in headers,
                       "x_content_type_options": "x-content-type-options" in headers, "x_frame_options": "x-frame-options" in headers or "frame-ancestors" in headers.get("content-security-policy", ""),
                       "referrer_policy": "referrer-policy" in headers}
    rec["server"] = (headers.get("x-powered-by") or headers.get("server") or "")[:80]
    rec["cache_control"] = headers.get("cache-control", "")[:120]
    if isinstance(html, bytes):
        html = html.decode("utf-8", "replace")
    if not html or not html.strip():
        rec["robots"] = ("x-robots-tag: " + xr) if xr else ""
        rec["noindex"] = "noindex" in xr.lower()
        return rec
    rec["doctype"] = html.lstrip()[:15].lower().startswith("<!doctype")
    try:
        tree = lxml.html.fromstring(html)
    except Exception:
        rec["robots"] = ("x-robots-tag: " + xr) if xr else ""
        rec["noindex"] = "noindex" in xr.lower()
        return rec
    root = tree.getroottree().getroot()
    rec["lang"] = (root.get("lang") or "").strip()[:20]
    base_href = (tree.xpath("//base/@href") or [""])[0]
    base = urljoin(url, base_href) if base_href else url
    lower = "translate(@%s,'ABCDEFGHIJKLMNOPQRSTUVWXYZ','abcdefghijklmnopqrstuvwxyz')"

    titles = [_text(t) for t in tree.xpath("//head//title")] or [_text(t) for t in tree.xpath("//title[not(ancestor::svg)]")]
    rec["title_count"] = len(titles)
    rec["title"] = (titles[0] if titles else "")[:300]
    descs = [d.strip() for d in tree.xpath("//meta[%s='description']/@content" % (lower % "name"))]
    rec["desc_count"] = len(descs)
    rec["meta_description"] = (descs[0] if descs else "")[:500]
    rec["charset"] = bool(tree.xpath("//meta[@charset] | //meta[%s='content-type']" % (lower % "http-equiv")))
    rec["viewport"] = bool(tree.xpath("//meta[%s='viewport']" % (lower % "name")))
    rec["generator"] = ((tree.xpath("//meta[%s='generator']/@content" % (lower % "name")) or [""])[0])[:80]
    meta_robots = ", ".join(x.strip().lower() for x in tree.xpath("//meta[%s='robots' or %s='googlebot']/@content" % (lower % "name", lower % "name")))
    rec["robots"] = "; ".join(x for x in [meta_robots, ("x-robots-tag: " + xr.lower()) if xr else ""] if x)
    rec["noindex"] = "noindex" in rec["robots"] or "none" in re.split(r"[,;\s]+", meta_robots)
    rec["nofollow"] = "nofollow" in meta_robots
    canon = tree.xpath("//link[contains(concat(' ',%s,' '),' canonical ')]/@href" % (lower % "rel"))
    rec["canonical"] = norm_url(canon[0], base) if canon else ""
    rec["canonical_count"] = len(canon)
    for l in tree.xpath("//link[contains(concat(' ',%s,' '),' alternate ')][@hreflang]" % (lower % "rel")):
        rec["hreflang"].append({"lang": (l.get("hreflang") or "").strip(), "href": norm_url(l.get("href") or "", base)})
    rec["rel_next"] = norm_url((tree.xpath("//link[%s='next']/@href" % (lower % "rel")) or [""])[0], base)
    rec["rel_prev"] = norm_url((tree.xpath("//link[%s='prev']/@href" % (lower % "rel")) or [""])[0], base)
    for m in tree.xpath("//meta[starts-with(@property,'og:')]"):
        k = m.get("property")[3:]
        if k in ("title", "description", "image", "type", "url") and k not in rec["og"]:
            rec["og"][k] = (m.get("content") or "")[:300]
    pub = tree.xpath("//meta[@property='article:published_time']/@content | //time[@datetime]/@datetime")
    mod = tree.xpath("//meta[@property='article:modified_time']/@content | //meta[@property='og:updated_time']/@content")
    rec["date_published"] = (pub[0] if pub else "")[:25]
    rec["date_modified"] = (mod[0] if mod else "")[:25]

    blocks, types, errors = extract_jsonld(tree)
    rec["schema_types"] = types
    raw = json.dumps(blocks, ensure_ascii=False)
    rec["schema_raw"] = blocks if len(raw) <= MAX_SCHEMA_CHARS else [{"_trimmed": True, "types": types, "excerpt": raw[:MAX_SCHEMA_CHARS]}]
    rec["schema_blocks"] = blocks  # full blocks for validation; dropped before storing
    rec["schema_errors"] = errors
    for t in tree.xpath("//*[@itemscope][@itemtype]/@itemtype"):
        name = t.rstrip("/").split("/")[-1]
        if name and name not in rec["schema_types"]:
            rec["schema_types"].append(name)
            rec.setdefault("microdata_types", []).append(name)
    if not rec["date_published"]:
        for b in blocks:
            for node in (b.get("@graph", [b]) if isinstance(b, dict) else b if isinstance(b, list) else []):
                if isinstance(node, dict):
                    rec["date_published"] = rec["date_published"] or str(node.get("datePublished") or "")[:25]
                    rec["date_modified"] = rec["date_modified"] or str(node.get("dateModified") or "")[:25]

    # scripts / styles / mixed content (before stripping them for the copy)
    own = registrable(url)
    third = []
    for s in tree.xpath("//script"):
        if (s.get("type") or "").lower() in ("application/ld+json", "application/json", "text/template"):
            continue
        rec["scripts"] += 1
        src = s.get("src")
        if src:
            rec["scripts_external"] += 1
            full = norm_url(src, base)
            if full and registrable(full) != own and host_of(full) not in third:
                third.append(host_of(full))
            in_head = any(a.tag == "head" for a in s.iterancestors())
            if in_head and s.get("async") is None and s.get("defer") is None and (s.get("type") or "").lower() != "module":
                rec["scripts_blocking"] += 1
    rec["third_party_hosts"] = third[:25]
    rec["stylesheets"] = len(tree.xpath("//link[contains(%s,'stylesheet')]" % (lower % "rel")))
    if url.startswith("https://"):
        rec["mixed_content"] = len([1 for v in tree.xpath("//img/@src | //script/@src | //link[contains(%s,'stylesheet')]/@href | //iframe/@src | //video/@src | //source/@src" % (lower % "rel")) if v.strip().lower().startswith("http://")])
    rec["signs"] = detect_signs(html, rec["generator"])
    rec["forms"] = len(tree.xpath("//form"))  # counted, never submitted
    rec["iframes"] = len(tree.xpath("//iframe"))
    rec["videos"] = len(tree.xpath("//video")) + len([1 for v in tree.xpath("//iframe/@src") if re.search(r"youtube\.com|youtu\.be|vimeo\.com|wistia", v, re.I)])
    rec["has_nav"] = bool(tree.xpath("//nav | //*[@role='navigation']"))
    rec["breadcrumb"] = bool(tree.xpath("//*[contains(%s,'breadcrumb')] | //nav[contains(translate(@aria-label,'B','b'),'breadcrumb')]" % (lower % "class"))) or "BreadcrumbList" in rec["schema_types"]

    body = tree.find(".//body")
    rec["dom_sig"] = dom_signature(body)

    # images
    samples_missing, samples_ok = [], []
    for im in tree.xpath("//img"):
        src = im.get("src") or im.get("data-src") or (im.get("srcset") or "").split(" ")[0]
        if not src or src.startswith("data:"):
            continue
        if (im.get("width") in ("1", "0") or im.get("height") in ("1", "0")):
            continue  # tracking pixels are not content images
        rec["images"] += 1
        alt = im.get("alt")
        role = (im.get("role") or "").lower()
        full = norm_url(src, base) or src
        if alt is None or (not alt.strip() and role != "presentation" and im.get("aria-hidden") != "true"):
            rec["images_missing_alt"] += 1
            if len(samples_missing) < 10:
                samples_missing.append({"src": full[:300], "alt": ""})
        else:
            if alt.strip() and GENERIC_ALT.match(alt.strip()):
                rec["images_generic_alt"] += 1
            if len(samples_ok) < 4 and alt.strip():
                samples_ok.append({"src": full[:300], "alt": alt.strip()[:200]})
        if not (im.get("width") and im.get("height")):
            rec["images_no_dimensions"] += 1
        if (im.get("loading") or "").lower() == "lazy":
            rec["images_lazy"] += 1
    rec["image_samples"] = samples_missing + samples_ok

    # links
    seen = set()
    for a in tree.xpath("//a[@href]"):
        href = (a.get("href") or "").strip()
        if not href or href.startswith(("#", "javascript:", "mailto:", "tel:", "whatsapp:", "sms:")):
            continue
        full = norm_url(href, base)
        if not full:
            continue
        rel = (a.get("rel") or "").lower()
        anchor = _text(a)[:120] or ((a.xpath(".//img/@alt") or [""])[0].strip()[:120])
        if registrable(full) != own:
            rec["external_links"] += 1
            continue
        if PDF_EXT.search(full):
            if len(rec["pdf_links"]) < 20 and full not in rec["pdf_links"]:
                rec["pdf_links"].append(full)
            continue
        if SKIP_EXT.search(full):
            continue
        rec["links_total"] += 1
        if "nofollow" in rel:
            rec["nofollow_links"] += 1
        if anchor.lower() in GENERIC_ANCHORS:
            rec["generic_anchors"] += 1
        key = (full, anchor.lower())
        if full == url or key in seen:
            continue
        seen.add(key)
        if len(rec["links"]) < MAX_LINKS:
            in_chrome = any(x.tag in ("nav", "header", "footer") for x in a.iterancestors())
            rec["links"].append({"to": full, "anchor": anchor, "nofollow": "nofollow" in rel, "nav": in_chrome})

    # headings + FAQ-like question/answer pairs (kept before the copy is stripped)
    last = 0
    for hd in tree.xpath("//h1|//h2|//h3|//h4|//h5|//h6"):
        t = _text(hd)
        if not t:
            continue
        lvl = int(hd.tag[1])
        if last and lvl > last + 1:
            rec["heading_skips"] += 1
        last = lvl
        if lvl == 1:
            rec["h1_count"] += 1
            rec["h1"] = rec["h1"] or t[:300]
        if len(rec["headings"]) < MAX_HEADINGS:
            rec["headings"].append({"level": lvl, "text": t[:200]})
        if lvl >= 2 and t.endswith("?") and len(rec["faq_pairs"]) < 12:
            ans = []
            for sib in hd.itersiblings():
                if isinstance(sib.tag, str) and re.match(r"h[1-6]$", sib.tag):
                    break
                if isinstance(sib.tag, str) and sib.tag in ("p", "div", "ul", "ol", "dl", "table", "blockquote", "section", "span"):
                    ans.append(_text(sib))
                if sum(len(x) for x in ans) > 500:
                    break
            a_text = " ".join(x for x in ans if x)[:500]
            if a_text:
                rec["faq_pairs"].append({"q": t[:200], "a": a_text})
    for dt in tree.xpath("//details[summary]"):
        if len(rec["faq_pairs"]) >= 12:
            break
        q = _text(dt.find("summary"))
        a_text = _text(dt)[len(q):].strip()[:500]
        if q and a_text and not any(p["q"] == q for p in rec["faq_pairs"]):
            rec["faq_pairs"].append({"q": q[:200], "a": a_text})

    # visible copy
    if body is not None:
        for bad in body.xpath(".//script|.//style|.//noscript|.//template|.//svg|.//iframe"):
            bad.drop_tree()
        text = _text(body)
        rec["word_count"] = len(re.findall(r"[^\W_]+(?:['’-][^\W_]+)*", text, re.U))
        main = body.xpath(".//main | .//article | .//*[@role='main']")
        mtext = _text(main[0]) if main else text
        rec["text_excerpt"] = mtext[:700]
        rec["years_mentioned"] = sorted(set(int(y) for y in re.findall(r"\b(20[12]\d)\b", text)))[:8]
    return rec


def render_diff(raw, rendered):
    """What exists only after JavaScript ran: compare the raw-HTML record with the browser-rendered one."""
    raw_links = set(l["to"] for l in raw.get("links") or [])
    ren_links = set(l["to"] for l in rendered.get("links") or [])
    return {
        "words_raw": raw.get("word_count") or 0, "words_rendered": rendered.get("word_count") or 0,
        "links_raw": len(raw_links), "links_rendered": len(ren_links),
        "links_only_rendered": sorted(ren_links - raw_links)[:12],
        "schema_only_rendered": [t for t in rendered.get("schema_types") or [] if t not in (raw.get("schema_types") or [])],
        "title_changed": (raw.get("title") or "") != (rendered.get("title") or ""),
        "title_raw": (raw.get("title") or "")[:160], "title_rendered": (rendered.get("title") or "")[:160],
        "description_changed": (raw.get("meta_description") or "") != (rendered.get("meta_description") or ""),
        "canonical_changed": (raw.get("canonical") or "") != (rendered.get("canonical") or ""),
        "h1_only_rendered": bool(rendered.get("h1")) and not raw.get("h1"),
        "noindex_changed": bool(raw.get("noindex")) != bool(rendered.get("noindex")),
    }
