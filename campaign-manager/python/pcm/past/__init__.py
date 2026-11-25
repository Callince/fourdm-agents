"""Past-campaign analysis (agent 2). Command: past_analyze."""


def past_analyze(payload):
    from pcm.past.analyze import analyze
    return analyze(payload or {})


COMMANDS = {"past_analyze": past_analyze}
