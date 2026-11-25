"""Technical SEO audit over the stored crawl (Agent 13).

    technical_audit  {pages_csv, site_info{robots_status, robots_txt, robots, sitemaps, sitemap_urls, summary}, brand, brand_url, cms_brief,
                      directives[], cwv{source, rows[{template, url, lcp, inp, cls, ttfb}], field}, gaps[]}

Every figure here is counted from crawl rows. A check that could not be run (no render pass, no lab data) is
`na` and is left out of the score — it is never scored as a pass.
"""


def _audit(inp):
    from scm.technical.audit import audit
    return audit(inp)


COMMANDS = {"technical_audit": _audit}
