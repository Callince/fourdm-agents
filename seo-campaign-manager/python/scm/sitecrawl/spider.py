"""Scrapy full-site spider, run as its own process (Twisted's reactor is one-shot, and the time budget is a hard kill):

    echo '{"start_url": "https://…", "scope": "domain", "max_pages": 300, "budget_s": 240, …}' | python -m scm.sitecrawl.spider

stdout = one JSON document {ok, data: {records[], failures[], stats}}; stderr = progress lines.

Conduct: robots.txt obeyed (own site and competitors alike), an honest User-Agent, auto-throttled, GET only —
no form is ever submitted and no login attempted. Competitor URLs are fetched once each and their links are
not followed.
"""
import json
import sys
import time

from scm.fastcrawl import USER_AGENT  # noqa: E402  (one identity for every request the app makes)


def run(cfg):
    import scrapy
    from scrapy.crawler import CrawlerProcess
    from scm.sitecrawl.parse import parse_html, norm_url, in_scope, SKIP_EXT, PDF_EXT

    start_url = norm_url(cfg["start_url"]) if cfg.get("start_url") else ""
    scope = cfg.get("scope") or "domain"
    max_pages = int(cfg.get("max_pages") or 300)
    budget = int(cfg.get("budget_s") or 240)
    label = cfg.get("label") or "site"
    seeds = [u for u in [start_url] + [norm_url(u) for u in cfg.get("priority_urls") or []] if u]
    sitemap_urls = [norm_url(u) for u in cfg.get("sitemap_urls") or []]
    extra = [e for e in cfg.get("extra_urls") or [] if e.get("url")]
    from scm.fastcrawl import Spool, fast_settings

    class _Spooled(list):
        """A list that also writes each new item to the spool file, so nothing read is lost if the crawl is stopped."""
        def __init__(self, kind, sp):
            list.__init__(self)
            self._k, self._sp = kind, sp

        def append(self, item):
            list.append(self, item)
            self._sp.put(self._k, item)
    spool = Spool(cfg.get("spool"))
    records, failures = _Spooled("record", spool), _Spooled("failure", spool)
    counts = {"own": 0, "skipped_params": 0, "out_of_scope": 0, "frontier_capped": 0}
    t0 = time.time()

    class SiteSpider(scrapy.Spider):
        name = "scm_sitecrawl"
        handle_httpstatus_list = [400, 401, 403, 404, 405, 410, 429, 451, 500, 502, 503, 504]
        # Status codes the audit must SEE (a 429 or 503 page is a finding) are still handed to the spider, so the
        # retry list is kept to transport-level trouble for this crawl.
        custom_settings = fast_settings(budget, {
            "SCM_MIN_DELAY": float(cfg.get("min_delay") or 0),
            "DEPTH_LIMIT": 0,
            "DOWNLOAD_TIMEOUT": 15,
            "DOWNLOAD_MAXSIZE": 6 * 1024 * 1024,
            "DOWNLOAD_WARNSIZE": 0,
            "RETRY_HTTP_CODES": [429, 503, 408, 522, 524],
        })

        def __init__(self, *a, **k):
            super().__init__(*a, **k)
            self.seen = set()
            self.param_paths = {}
            self.extra_pending = 0
            self.closing = False

        def finish_if_done(self):
            """The cap is reached and no competitor page is still outstanding: end the crawl now. Requests already
            in flight complete; nothing further is asked of the site."""
            if self.closing or counts["own"] < max_pages or self.extra_pending > 0:
                return
            self.closing = True
            try:
                self.crawler.engine.close_spider(self, "page_cap_reached")
            except Exception:
                pass

        async def start(self):
            for r in self.start_requests():
                yield r

        def start_requests(self):
            for i, u in enumerate(seeds):
                if u in self.seen:
                    continue
                self.seen.add(u)
                yield scrapy.Request(u, callback=self.parse, errback=self.fail, priority=1000 - i, meta={"own": True, "seed": i == 0}, dont_filter=True)
            for e in extra:
                u = norm_url(e["url"])
                if u and u not in self.seen:
                    self.seen.add(u)
                    self.extra_pending += 1
                    yield scrapy.Request(u, callback=self.parse, errback=self.fail, priority=500, meta={"own": False, "keywords": e.get("keywords") or []}, dont_filter=True)
            # sitemap URLs last: anything the link crawl did not reach is fetched from here (that is how orphans are found)
            for u in sitemap_urls:
                if u and u not in self.seen and in_scope(u, start_url, scope) and not SKIP_EXT.search(u):
                    self.seen.add(u)
                    yield scrapy.Request(u, callback=self.parse, errback=self.fail, priority=-1000, meta={"own": True, "from_sitemap": True})

        def fail(self, failure):
            req = failure.request
            reason = failure.value.__class__.__name__
            if reason == "IgnoreRequest":
                reason = "robots.txt disallows this URL"
            failures.append({"url": req.url, "reason": reason, "seed": bool(req.meta.get("seed")), "own": bool(req.meta.get("own", True))})
            if not req.meta.get("own", True):
                self.extra_pending -= 1
                self.finish_if_done()
            if req.meta.get("own", True) and "robots" in reason:
                records.append({"url": norm_url(req.url), "status": None, "is_own": True, "fetch_error": reason, "robots_blocked_fetch": True, "links": []})

        def parse(self, response):
            own = bool(response.meta.get("own", True))
            if not own:
                self.extra_pending -= 1
            if own and counts["own"] >= max_pages:
                self.finish_if_done()
                return
            headers = {k: v for k, v in response.headers.to_unicode_dict().items()}
            ctype = (headers.get("Content-Type") or headers.get("content-type") or "").lower()
            chain = [norm_url(u) for u in response.meta.get("redirect_urls") or []]
            reasons = list(response.meta.get("redirect_reasons") or [])
            final = norm_url(response.url)
            # each hop of a redirect becomes its own record so chains and internal links to redirects can be reported
            if own:
                for i, hop in enumerate(chain):
                    nxt = chain[i + 1] if i + 1 < len(chain) else final
                    code = reasons[i] if i < len(reasons) and isinstance(reasons[i], int) else 301
                    if hop != nxt:
                        records.append({"url": hop, "status": code, "is_own": True, "redirect_to": nxt, "links": [], "from_sitemap_only": bool(response.meta.get("from_sitemap"))})
            if own and not in_scope(final, start_url, scope):
                counts["out_of_scope"] += 1
                if response.meta.get("seed"):
                    failures.append({"url": response.url, "reason": "the start URL redirects outside the site scope (%s)" % final, "seed": True, "own": True})
                return
            body = response.body or b""
            is_html = "html" in ctype or body.lstrip()[:200].lower().startswith((b"<!doctype", b"<html"))
            ms = response.meta.get("download_latency")
            base = {"is_own": own, "load_ms": int(ms * 1000) if ms is not None else None, "content_type": ctype.split(";")[0][:60], "source": "scrapy"}
            if not is_html:
                rec = {"url": final, "status": response.status, "non_html": True, "bytes": len(body), "links": []}
                rec.update(base)
                records.append(rec)
                return
            try:
                text = response.text
            except Exception:
                text = body.decode("utf-8", "replace")
            rec = parse_html(text, final, response.status, headers)
            rec.update(base)
            rec["bytes"] = len(body)
            if response.meta.get("from_sitemap"):
                rec["from_sitemap_only"] = True
            if not own:
                rec["ranks_for"] = response.meta.get("keywords") or []
                rec["links"] = rec["links"][:40]
                records.append(rec)
                self.finish_if_done()
                return
            records.append(rec)
            counts["own"] += 1
            if counts["own"] == 1 or counts["own"] % 10 == 0:
                sys.stderr.write("%s: crawled %d/%d pages (%.0fs)\n" % (label, counts["own"], max_pages, time.time() - t0))
                sys.stderr.flush()
            if counts["own"] >= max_pages:
                self.finish_if_done()
                return
            if response.status != 200 or rec.get("nofollow"):
                return
            depth = response.meta.get("depth", 0)
            for l in rec["links"]:
                u = l["to"]
                if u in self.seen or len(u) > 300 or PDF_EXT.search(u):
                    continue
                if not in_scope(u, start_url, scope):
                    continue
                if "?" in u:  # at most two query-string variants per path: enough to detect parameter duplication
                    pk = u.split("?")[0]
                    n = self.param_paths.get(pk, 0)
                    if n >= 2:
                        counts["skipped_params"] += 1
                        continue
                    self.param_paths[pk] = n + 1
                if len(self.seen) > max_pages * 6 + 200:
                    # The frontier cap, not the page cap: this link was real and in scope but never queued, so
                    # broken/orphan detection can never see it. Counted (not just dropped) so the audit can say
                    # the crawl was partial instead of silently looking complete.
                    counts["frontier_capped"] += 1
                    continue
                self.seen.add(u)
                yield scrapy.Request(u, callback=self.parse, errback=self.fail, priority=-depth - 1, meta={"own": True, "depth": depth + 1})

    proc = CrawlerProcess(install_root_handler=False)
    crawler = proc.create_crawler(SiteSpider)
    proc.crawl(crawler)
    proc.start()
    st = crawler.stats.get_stats()
    spool.close()
    return {
        "records": list(records),
        "failures": list(failures)[:200],
        "stats": {
            "requests": st.get("downloader/request_count", 0), "responses": st.get("downloader/response_count", 0),
            "robots_forbidden": st.get("robotstxt/forbidden", 0), "finish_reason": st.get("finish_reason"),
            "elapsed_s": round(time.time() - t0, 1), "status_403": st.get("downloader/response_status_count/403", 0),
            "status_429": st.get("downloader/response_status_count/429", 0),
            "timeouts": st.get("downloader/exception_type_count/twisted.internet.error.TimeoutError", 0),
            "dns_errors": st.get("downloader/exception_type_count/twisted.internet.error.DNSLookupError", 0),
            "own_pages": counts["own"], "skipped_params": counts["skipped_params"], "out_of_scope": counts["out_of_scope"], "frontier_capped": counts["frontier_capped"],
            "capped": counts["own"] >= max_pages,
        },
    }


if __name__ == "__main__":
    cfg = json.loads(sys.stdin.read() or "{}")
    real, sys.stdout = sys.stdout, sys.stderr
    try:
        out = {"ok": True, "data": run(cfg)}
    except Exception as e:  # noqa
        out = {"ok": False, "error": "%s: %s" % (type(e).__name__, e)}
    sys.stdout = real
    from scm.fastcrawl import emit_result
    emit_result(cfg, out)
