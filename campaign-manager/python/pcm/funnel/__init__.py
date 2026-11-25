"""First-party audience funnel: GA4 + Search Console aggregates → funnel, buckets, activation plan.

Heavy imports (pandas, numpy) live inside the functions so `python -m pcm` starts fast.
"""


def funnel_analyze(inp):
    from pcm.funnel.analyze import analyze
    return analyze(inp or {})


COMMANDS = {"funnel_analyze": funnel_analyze}
