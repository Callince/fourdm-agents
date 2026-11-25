"""Lead classification: ingest a leads database, train a scikit-learn classifier honestly, score new leads.

Heavy libraries are imported inside each command (see pcm.__main__), so this module stays cheap to import.
"""


def _ingest(inp):
    from .ingest import ingest
    return ingest(inp)


def _train(inp):
    from .train import train
    return train(inp)


def _score(inp):
    from .score import score
    return score(inp)


def _demo(inp):
    from .demo import demo
    return demo(inp)


COMMANDS = {
    "leads_ingest": _ingest,
    "leads_train": _train,
    "leads_score": _score,
    "leads_demo": _demo,
}
