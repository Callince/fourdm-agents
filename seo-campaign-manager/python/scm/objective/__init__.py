"""Objective (Agent 3): the brief's objective and targets → objective tree, monthly milestones, feasibility test.

    objective_plan  {objective, targets, months[], business_value, brand_terms, scope, past?, universe?, seasonality?, named?}

Baselines are the past agent's observed figures; the ramp (technical first, content next, authority last) is a
planning assumption and is labelled as one. Nothing is filled in when there is no baseline.
"""


def objective_plan(inp):
    from scm.objective.plan import plan
    return plan(inp)


COMMANDS = {"objective_plan": objective_plan}
