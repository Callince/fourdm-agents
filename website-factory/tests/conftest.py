import os
import sys
import tempfile
from pathlib import Path

os.environ["WF_DATA"] = tempfile.mkdtemp(prefix="wf-test-")
sys.path[:0] = [str(Path(__file__).parent.parent), str(Path(__file__).parent)]
# Font files are shared with the app so tests do not download them again.
real = Path(__file__).parent.parent / "data/fonts"
if real.exists():
    (Path(os.environ["WF_DATA"]) / "fonts").symlink_to(real)


@__import__("pytest").fixture(autouse=True)
def fresh_locks(monkeypatch):
    """The app runs on one event loop for life; each test has its own, so shared locks start new."""
    import asyncio
    from app import browser, fonts, llm
    from app.gates import run as gates
    monkeypatch.setattr(browser, "_lock", asyncio.Lock())
    monkeypatch.setattr(browser, "_pages", asyncio.Semaphore(3))
    monkeypatch.setattr(llm, "_slots", asyncio.Semaphore(6))
    monkeypatch.setattr(gates, "_slow", asyncio.Lock())
    monkeypatch.setattr(fonts, "_locks", {})
