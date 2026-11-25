"""Cost benchmarks and least-cost path (agent 7). Command: benchmarks_build."""


def benchmarks_build(payload):
    from pcm.benchmarks.build import build
    return build(payload or {})


COMMANDS = {"benchmarks_build": benchmarks_build}
