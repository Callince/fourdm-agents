"""Past organic performance (Agent 2): Search Console + GA4 aggregates → every table of the past assessment.

    past_analyze  {paths: {name: csv path}, brand_terms, domain, is_demo, depth, updates?: [{date, engine, title, kind}], seeds?}

All arithmetic is here (pandas). The model only ever reads the result.
"""


def past_analyze(inp):
    from scm.past.analyze import analyze
    return analyze(inp)


COMMANDS = {"past_analyze": past_analyze}
