"""SEO achievements (slice D): what organic search achieved in a period and what it did for the brand.

A measurement of achievements, never an audit — no issue lists, no health scores, no fixes. Methods are ported from the
SEO Campaign Manager (the truth-layer grain rule, the brand's own CTR curve, AI-answer probes scored as rates with n,
"what followed" for shipped work) and named in each block's `method`.

Commands (each takes the bundle described in core.py):
  seowins_all            every block in one pass
  seowins_visibility     clicks, impressions, CTR, position; brand vs non-brand; significance; seasonality
  seowins_rankings       position bands at the start and end, movers (and fallers), clusters won, estimated clicks
  seowins_pages          pages that gained, new pages, pages newly on page one
  seowins_traffic_value  organic sessions → key events → revenue, organic share, equivalent media value
  seowins_authority      referring domains and backlinks gained and lost
  seowins_ai             presence in AI answers per engine, with n
  seowins_brand_impact   what SEO did for the brand
  seowins_attribution    work shipped, lined up against what followed
  seowins_milestones     a dated timeline of firsts, records and thresholds
  seowins_demo           demo rows for the demo brand
  seowins_parse_import   read an uploaded keyword / work sheet
  seowins_ai_prompts, seowins_ai_score   the AI probe prompt set and the scoring of answers
  seowins_export         the achievements workbook
"""


def _block(name):
    def run(inp):
        from . import blocks
        from .core import Pack
        pack = Pack(inp)
        try:
            return blocks.run_all(pack) if name == "all" else getattr(blocks, name)(pack)
        finally:
            pack.cleanup()
    return run


def _demo(inp):
    from .demo import demo
    return demo(inp)


def _parse(inp):
    from .parse import parse
    return parse(inp)


def _prompts(inp):
    from .aiprompts import prompts
    return prompts(inp)


def _score(inp):
    from .aiprompts import score_many
    return score_many(inp)


def _robots(inp):
    from .aiprompts import robots
    return robots(inp)


def _export(inp):
    from .xlsx import export
    return export(inp)


COMMANDS = {"seowins_all": _block("all"), "seowins_visibility": _block("visibility"), "seowins_rankings": _block("rankings"), "seowins_pages": _block("pages"),
            "seowins_traffic_value": _block("traffic_value"), "seowins_authority": _block("authority"), "seowins_ai": _block("ai"), "seowins_brand_impact": _block("brand_impact"),
            "seowins_attribution": _block("attribution"), "seowins_milestones": _block("milestones"), "seowins_demo": _demo, "seowins_parse_import": _parse,
            "seowins_ai_prompts": _prompts, "seowins_ai_score": _score, "seowins_ai_robots": _robots, "seowins_export": _export}
