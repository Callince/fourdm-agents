"""On-page content audit (Agent 12): inventory joined to Search Console / GA4, keep-improve-merge-redirect-remove
decisions, content gaps against the keyword portfolio, metadata and alt-text audits with rule-built rewrites
(the model may replace the copy; `onpage_check_copy` re-checks every length and keyword in code), briefs and a
content calendar sized to the team's capacity.

    onpage_audit       {pages_csv, gsc_csv, ga4_csv, portfolio[], seeds{}, brand, brand_terms[], capacity, months[], depth, has_gsc, has_ga4}
    onpage_check_copy  {items[{url, keyword, title, description, h1}], taken_titles[]}
"""


def _audit(inp):
    from scm.onpage.audit import audit
    return audit(inp)


def _check(inp):
    from scm.onpage.copy import check_items
    return check_items(inp)


COMMANDS = {"onpage_audit": _audit, "onpage_check_copy": _check}
