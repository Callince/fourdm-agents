"""Scrapy reader for a fixed list of the brand's own pages, run as its own process (bmm.fastcrawl.run_spider):

    echo '{"urls": ["https://…"], "max_pages": 150, "budget_s": 180}' | python -m bmm.sitecrawl.spider

It reads exactly the URLs it is given — the pages visitors land on, from GA4 — and follows no links. robots.txt is
obeyed, one host never gets more than two requests a second (BMM_MIN_DELAY 0.5 s under bmm.fastcrawl.VisitorPace), and
the read stops as soon as the site answers 429 three times. Each page is parsed here and only its features and a
text sample leave the process.
"""
import json
import sys


def run(cfg):
    import scrapy
    from scrapy.crawler import CrawlerProcess
    from bmm.fastcrawl import Spool, fast_settings
    from bmm.sitecrawl.parse import parse_html

    urls = [u for u in cfg.get("urls") or [] if u]
    max_pages = int(cfg.get("max_pages") or 150)
    budget = int(cfg.get("budget_s") or 180)
    urls = urls[:max_pages]
    pages, failures = [], []
    spool = Spool(cfg.get("spool"))
    state = {"429": 0}

    class PagesSpider(scrapy.Spider):
        name = "bmm_site_pages"
        handle_httpstatus_list = [401, 403, 404, 410, 429, 451]
        custom_settings = fast_settings(budget, {
            "BMM_MIN_DELAY": max(0.5, float(cfg.get("min_delay") or 0)),   # at most two requests a second to one host
            "DOWNLOAD_DELAY": 0.6,
            "CONCURRENT_REQUESTS_PER_DOMAIN": 2,
            "DOWNLOAD_MAXSIZE": 4 * 1024 * 1024,
            "RETRY_TIMES": 2,
            "RETRY_HTTP_CODES": [500, 502, 503, 504, 522, 524, 408],        # a 429 is not retried: it is a request to stop
        })

        async def start(self):
            for r in self.start_requests():
                yield r

        def start_requests(self):
            for i, u in enumerate(urls):
                yield scrapy.Request(u, callback=self.parse, errback=self.fail, priority=len(urls) - i, meta={"asked": u}, dont_filter=True)

        def fail(self, failure):
            req = failure.request
            reason = failure.value.__class__.__name__
            if reason == "IgnoreRequest":
                reason = "robots.txt disallows this URL"
            elif reason in ("TimeoutError", "TCPTimedOutError", "ResponseNeverReceived"):
                reason = "the page did not answer"
            elif reason == "DNSLookupError":
                reason = "the host name does not resolve"
            f = {"url": req.meta.get("asked") or req.url, "reason": reason, "status": None}
            failures.append(f)
            spool.put("failure", f)

        def parse(self, response):
            asked = response.meta.get("asked") or response.url
            if response.status == 429:
                state["429"] += 1
                f = {"url": asked, "reason": "HTTP 429 (the site asked the reader to slow down)", "status": 429}
                failures.append(f)
                spool.put("failure", f)
                if state["429"] >= 3:
                    sys.stderr.write("the site answered 429 three times — the read stops here; pages read so far are kept\n")
                    sys.stderr.flush()
                    try:
                        self.crawler.engine.close_spider(self, "site_said_stop")
                    except Exception:
                        pass
                return
            if response.status != 200:
                f = {"url": asked, "reason": "HTTP %d" % response.status, "status": int(response.status)}
                failures.append(f)
                spool.put("failure", f)
                return
            ctype = (response.headers.get("Content-Type") or b"").decode("latin1").lower()
            try:
                body = response.text
            except Exception:
                body = ""
            if "html" not in ctype and not body.lstrip()[:200].lower().startswith(("<!doctype", "<html")):
                f = {"url": asked, "reason": "not an HTML page (%s)" % (ctype.split(";")[0] or "unknown type"), "status": 200}
                failures.append(f)
                spool.put("failure", f)
                return
            page = parse_html(body, asked, response.status)
            page["final_url"] = response.url
            page["method"] = "scrapy"
            pages.append(page)
            spool.put("page", page)
            if len(pages) == 1 or len(pages) % 10 == 0 or len(pages) == len(urls):
                sys.stderr.write("crawled %d/%d pages\n" % (len(pages), len(urls)))
                sys.stderr.flush()

    proc = CrawlerProcess(install_root_handler=False)
    crawler = proc.create_crawler(PagesSpider)
    proc.crawl(crawler)
    proc.start()
    st = crawler.stats.get_stats()
    spool.close()
    return {"pages": pages, "failures": failures,
            "stats": {"requests": st.get("downloader/request_count", 0), "responses": st.get("downloader/response_count", 0), "robots_forbidden": st.get("robotstxt/forbidden", 0),
                      "finish_reason": st.get("finish_reason"), "elapsed_s": st.get("elapsed_time_seconds"), "status_429": st.get("downloader/response_status_count/429", 0)}}


if __name__ == "__main__":
    cfg = json.loads(sys.stdin.read() or "{}")
    real, sys.stdout = sys.stdout, sys.stderr
    try:
        out = {"ok": True, "data": run(cfg)}
    except Exception as e:  # noqa
        out = {"ok": False, "error": "%s: %s" % (type(e).__name__, e)}
    sys.stdout = real
    from bmm.fastcrawl import emit_result
    emit_result(cfg, out)
