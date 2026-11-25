"""Full-site crawl for the Site slice (technical, on-page, architecture, international).

    sitecrawl_run    {start_url, scope, max_pages, budget_s, render, render_max, priority_urls[], competitor_urls[{url, keywords[]}], label}
    sitecrawl_pages  {urls[{url, keywords[]}]}                      — fetch these public pages only (competitor pages), robots obeyed
    sitecrawl_quick  {start_url, urls[]}                            — robots.txt, sitemap and a handful of priority pages (tracking)
    sitecrawl_demo   {}                                             — the demo brand's site (generated documents, same parsers)

The app only reads. Nothing here submits a form, logs in or writes to a site; robots.txt is obeyed for every fetch.
"""


def _run(inp):
    from scm.sitecrawl.run import crawl
    return crawl(inp)


def _pages(inp):
    from scm.sitecrawl.run import fetch_pages
    return fetch_pages(inp)


def _quick(inp):
    from scm.sitecrawl.run import quick
    return quick(inp)


def _demo(inp):
    from scm.sitecrawl.demo import demo_crawl
    return demo_crawl(inp)


COMMANDS = {"sitecrawl_run": _run, "sitecrawl_pages": _pages, "sitecrawl_quick": _quick, "sitecrawl_demo": _demo}
