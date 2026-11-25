"""Brand and category intelligence (Agent 1): size the organic universe in code.

    brandintel_demo_world  {}                      → the demo brand's category keyword set, positions and seasonality (scm.demoworld)
    brandintel_universe    {keywords, positions, brand_domain, brand_terms, listed, curve?, paths?, seasonality?, …}

Search volumes and competitor positions are third-party estimates (or, for the demo brand, the demo world): every
figure built on them is labelled `estimated`. With no keyword source at all, only the brand's own Search Console
floor is reported and the gap is listed — nothing is filled in.
"""


def brandintel_demo_world(inp):
    from scm.brandintel.universe import demo_world
    return demo_world()


def brandintel_universe(inp):
    from scm.brandintel.universe import universe
    return universe(inp)


COMMANDS = {"brandintel_demo_world": brandintel_demo_world, "brandintel_universe": brandintel_universe}
