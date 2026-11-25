"""Scrapy site crawler, run as its own process:

    echo '{"urls": ["https://…"], "max_pages": 40, "budget_s": 90}' | python -m pcm.crawl.spider

A separate process keeps Twisted's one-shot reactor out of the caller, lets several sites crawl
in parallel and makes the time budget a hard kill. stdout = one JSON document; stderr = progress.

Polite by construction: robots.txt obeyed, same registered domain only, capped depth / pages /
concurrency, a small delay, one retry, an honest User-Agent.
"""
import json
import sys

USER_AGENT = "Mozilla/5.0 (compatible; CampaignManagerBot/1.0; site-audit crawler; respects robots.txt)"


def run(cfg):
    import scrapy
    from scrapy.crawler import CrawlerProcess
    from pcm.crawl.parse import parse_page, norm_url, same_site, registered_domain, page_kind, KIND_PRIORITY, SKIP_EXT

    urls = [u for u in cfg.get("urls") or [] if u]
    root = registered_domain(urls[0])
    max_pages = int(cfg.get("max_pages") or 40)
    max_depth = int(cfg.get("max_depth") or 3)
    budget = int(cfg.get("budget_s") or 90)
    label = cfg.get("label") or root
    pages, failures = [], []

    class SiteSpider(scrapy.Spider):
        name = "pcm_site"
        handle_httpstatus_list = [401, 403, 404, 410, 429, 451, 500, 502, 503]
        custom_settings = {
            "ROBOTSTXT_OBEY": True,
            "USER_AGENT": USER_AGENT,
            "DEPTH_LIMIT": max_depth,
            "DEPTH_PRIORITY": 1,
            "SCHEDULER_DISK_QUEUE": "scrapy.squeues.PickleFifoDiskQueue",
            "SCHEDULER_MEMORY_QUEUE": "scrapy.squeues.FifoMemoryQueue",
            "CLOSESPIDER_PAGECOUNT": max_pages + 8,
            "CLOSESPIDER_TIMEOUT": budget,
            "CONCURRENT_REQUESTS": 4,
            "CONCURRENT_REQUESTS_PER_DOMAIN": 4,
            "DOWNLOAD_DELAY": 0.25,
            "DOWNLOAD_TIMEOUT": 15,
            "DOWNLOAD_MAXSIZE": 4 * 1024 * 1024,
            "RETRY_TIMES": 1,
            "REDIRECT_MAX_TIMES": 5,
            "COOKIES_ENABLED": True,
            "TELNETCONSOLE_ENABLED": False,
            "LOG_LEVEL": "ERROR",
            "REQUEST_FINGERPRINTER_IMPLEMENTATION": "2.7",
            "DEFAULT_REQUEST_HEADERS": {"Accept": "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5", "Accept-Language": "en-IN,en;q=0.9"},
        }

        def __init__(self, *a, **k):
            super().__init__(*a, **k)
            self.seen = set()
            self.paths = set()

        async def start(self):
            for r in self.start_requests():
                yield r

        def start_requests(self):
            for i, u in enumerate(urls):
                self.seen.add(norm_url(u))
                yield scrapy.Request(u, callback=self.parse, errback=self.fail, priority=100 - i, meta={"seed": True}, dont_filter=True)

        def fail(self, failure):
            req = failure.request
            reason = failure.value.__class__.__name__
            if reason == "IgnoreRequest":
                reason = "robots.txt disallows this URL"
            failures.append({"url": req.url, "reason": reason, "seed": bool(req.meta.get("seed"))})

        def parse(self, response):
            if len(pages) >= max_pages:
                return
            ctype = (response.headers.get("Content-Type") or b"").decode("latin1").lower()
            if response.status != 200:
                failures.append({"url": response.url, "reason": "HTTP %d" % response.status, "seed": bool(response.meta.get("seed"))})
                return
            if "html" not in ctype and not response.text.lstrip()[:200].lower().startswith(("<!doctype", "<html")):
                return
            if not same_site(response.url, root):
                failures.append({"url": response.url, "reason": "redirected off-site", "seed": bool(response.meta.get("seed"))})
                return
            depth = response.meta.get("depth", 0)
            page = parse_page(response.text, response.url, response.status, depth)
            page["requested_url"] = response.request.meta.get("redirect_urls", [response.request.url])[0]
            page["seed"] = bool(response.meta.get("seed"))
            pages.append(page)
            if len(pages) == 1 or len(pages) % 5 == 0:
                sys.stderr.write("%s: crawled %d/%d pages\n" % (label, len(pages), max_pages))
                sys.stderr.flush()
            cand = []
            for l in page["internal_links"]:
                u = l["url"]
                if u in self.seen or SKIP_EXT.search(u) or len(u) > 200 or u.count("?") and u.count("&") > 2:
                    continue
                self.seen.add(u)
                pk = u.split("?")[0]
                if "?" in u and pk in self.paths:  # one visit per path: query-string variants add nothing
                    continue
                self.paths.add(pk)
                cand.append((KIND_PRIORITY.get(page_kind(u, l.get("text") or ""), 3), u))
            cand.sort()
            for pr, u in cand[:60]:
                if len(self.seen) > max_pages * 12:
                    break
                yield scrapy.Request(u, callback=self.parse, errback=self.fail, priority=10 - pr)

    proc = CrawlerProcess(install_root_handler=False)
    crawler = proc.create_crawler(SiteSpider)
    proc.crawl(crawler)
    proc.start()
    st = crawler.stats.get_stats()
    return {
        "pages": pages[:max_pages],
        "failures": failures[:60],
        "stats": {
            "requests": st.get("downloader/request_count", 0),
            "responses": st.get("downloader/response_count", 0),
            "robots_forbidden": st.get("robotstxt/forbidden", 0),
            "finish_reason": st.get("finish_reason"),
            "elapsed_s": st.get("elapsed_time_seconds"),
            "status_403": st.get("downloader/response_status_count/403", 0),
            "status_429": st.get("downloader/response_status_count/429", 0),
            "timeouts": st.get("downloader/exception_type_count/twisted.internet.error.TimeoutError", 0),
            "dns_errors": st.get("downloader/exception_type_count/twisted.internet.error.DNSLookupError", 0),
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
    sys.stdout.write(json.dumps(out))
    sys.stdout.flush()
