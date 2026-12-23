"""Fetch a short list of public URLs with Scrapy, in its own process (Twisted's reactor runs once per process):

    echo '{"urls": ["https://…"], "budget_s": 40}' | python -m pcm.research.fetch

Unlike the site spider this reads any domain, one request per URL, and follows no links. robots.txt is
obeyed. stdout = one JSON document: {"ok": true, "data": {asked_url: {status, url, ctype, body} | {error}}}.
"""
import json
import sys

from pcm.crawl.spider import USER_AGENT

MAX_BODY = 800000


def run(cfg):
    import scrapy
    from scrapy.crawler import CrawlerProcess

    urls = [u for u in cfg.get("urls") or [] if u]
    budget = int(cfg.get("budget_s") or 40)
    out = {}

    class FetchSpider(scrapy.Spider):
        name = "pcm_fetch"
        handle_httpstatus_list = [401, 403, 404, 410, 429, 451, 500, 502, 503]
        custom_settings = {
            "ROBOTSTXT_OBEY": True,
            "USER_AGENT": USER_AGENT,
            "CLOSESPIDER_TIMEOUT": budget,
            "CONCURRENT_REQUESTS": 6,
            "CONCURRENT_REQUESTS_PER_DOMAIN": 2,
            "DOWNLOAD_DELAY": 0.25,
            "DOWNLOAD_TIMEOUT": 15,
            "DOWNLOAD_MAXSIZE": 4 * 1024 * 1024,
            "RETRY_TIMES": 1,
            "REDIRECT_MAX_TIMES": 5,
            "TELNETCONSOLE_ENABLED": False,
            "LOG_LEVEL": "ERROR",
            "REQUEST_FINGERPRINTER_IMPLEMENTATION": "2.7",
            "DEFAULT_REQUEST_HEADERS": {"Accept": "text/html,application/xhtml+xml,application/xml,application/json;q=0.9,*/*;q=0.5", "Accept-Language": "en-IN,en;q=0.9"},
        }

        async def start(self):
            for r in self.start_requests():
                yield r

        def start_requests(self):
            for u in urls:
                yield scrapy.Request(u, callback=self.got, errback=self.fail, dont_filter=True, meta={"asked": u})

        def fail(self, failure):
            name = failure.value.__class__.__name__
            out[failure.request.meta.get("asked", failure.request.url)] = {"error": "robots.txt disallows it" if name == "IgnoreRequest" else name}

        def got(self, response):
            try:
                text = response.text
            except AttributeError:
                text = response.body.decode("utf-8", "replace")
            out[response.meta.get("asked", response.url)] = {
                "status": response.status, "url": response.url,
                "ctype": (response.headers.get("Content-Type") or b"").decode("latin1").lower(),
                "body": text[:MAX_BODY] if response.status == 200 else "",
            }
            sys.stderr.write("fetched %d/%d research pages\n" % (len(out), len(urls)))
            sys.stderr.flush()

    proc = CrawlerProcess(install_root_handler=False)
    proc.crawl(FetchSpider)
    proc.start()
    for u in urls:
        out.setdefault(u, {"error": "not fetched within the %ds budget" % budget})
    return out


if __name__ == "__main__":
    cfg = json.loads(sys.stdin.read() or "{}")
    real, sys.stdout = sys.stdout, sys.stderr
    try:
        res = {"ok": True, "data": run(cfg)}
    except Exception as e:  # noqa
        res = {"ok": False, "error": "%s: %s" % (type(e).__name__, e)}
    sys.stdout = real
    sys.stdout.write(json.dumps(res))
    sys.stdout.flush()
