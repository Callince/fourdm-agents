"""Budget allocation (agent 5). Command: budget_plan. Also: season_calendar (events for a period)."""


def budget_plan(payload):
    from pcm.budget.plan import plan
    return plan(payload or {})


def season_calendar(payload):
    from pcm.budget import calendar as cal
    p = payload or {}
    return {"events": cal.events_between(p["start_date"], p["end_date"], p.get("category", ""), p.get("geography", "")), "covered_years": list(cal.COVERED_YEARS)}


COMMANDS = {"budget_plan": budget_plan, "season_calendar": season_calendar}
