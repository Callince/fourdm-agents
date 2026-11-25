"""Aesthetic+ design engine.

The Python half of the build pipeline: colour science, type metrics, layout
constraints, vector plates, image intelligence, the quality gate, code
generation for the staging site, reels and PSD. It runs as ONE long-lived
worker (engine/worker.py) that Node talks to over JSON lines, so a model is
loaded once and reused for the whole build rather than once per picture.

Each capability is a module exposing ``OPS = {"name": callable}``; the worker
imports a module the first time one of its operations is called.
"""
import os

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.dirname(HERE)


def models_dir():
    """One place for every downloaded model, so its size can be shown and it
    can be cleared. Set by lib/engine.js; falls back to data/models."""
    d = os.environ.get('AP_MODELS_DIR') or os.path.join(APP, 'data', 'models')
    os.makedirs(d, exist_ok=True)
    return d


def fetch(url, timeout=20, headers=None):
    """GET a URL with a real CA bundle (the python.org build ships none).
    Returns (status, bytes); raises only on network failure."""
    import ssl
    import urllib.error
    import urllib.request
    try:
        import certifi
        ctx = ssl.create_default_context(cafile=certifi.where())
    except Exception:
        ctx = ssl.create_default_context()
    req = urllib.request.Request(url, headers={'User-Agent': 'aesthetic-plus-engine/1', **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=ctx) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read() if hasattr(e, 'read') else b''


def point_caches_at_models():
    """Every library that downloads weights is pointed at data/models, so
    nothing lands in ~/.cache where it cannot be found or measured."""
    d = models_dir()
    for var, sub in (('TORCH_HOME', 'torch'), ('HF_HOME', 'huggingface'), ('U2NET_HOME', 'rembg'),
                     ('XDG_CACHE_HOME', 'xdg'), ('PYIQA_HOME', 'pyiqa')):
        os.environ.setdefault(var, os.path.join(d, sub))
    return d
