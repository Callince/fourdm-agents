"""SEO to Sales (Agent 11): query cluster → landing page → on-site path → key event → lead / sale.

    sales_analyze  {paths: {name: csv path}, brand_terms, is_demo, seeds, business_value, sales_sheet?: {path, filename}}

Search Console and GA4 cannot be joined per visitor: the join is at landing page (+ date window) level, and the
output says so. There is no lead classifier in this app — an uploaded sales sheet is only joined to landing pages.
"""


def sales_analyze(inp):
    from scm.sales.analyze import analyze
    return analyze(inp)


COMMANDS = {"sales_analyze": sales_analyze}
