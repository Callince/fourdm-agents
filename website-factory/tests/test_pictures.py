"""Pictures never hold the build up, the screen always shows a sign of life, and every prompt carries one art direction."""
import asyncio
import io
import time

from PIL import Image

from app import images, store
from app.sir import Asset, Site


def jpeg() -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (1600, 1200), (120, 90, 60)).save(out, "JPEG")
    return out.getvalue()


def site(n=4) -> Site:
    return Site(brand="t", direction={"palette": {"accent": "#c8102e", "deep": "#2b1d14"}, "image_style": "Soft daylight, 50mm", "feel": ["warm", "honest"], "avoid": ["neon"]},
                assets={f"a{i}": Asset(id=f"a{i}", brief=f"Picture {i} of hand-printed cotton", alt=f"cotton {i}") for i in range(1, n + 1)})


def job():
    return store.new_job("t", {"text": "pictures"}, "signature", False)


def test_a_slow_picture_service_cannot_hold_the_build(monkeypatch, tmp_path):
    async def stalls(*a, **k):
        await asyncio.sleep(30)
    monkeypatch.setattr(images, "_generate", stalls)
    s, j, seen = site(), job(), []
    began = time.monotonic()
    asyncio.run(images.fill(s, j, tmp_path, "generate", "dev", [], lambda a: None, 10, seconds=1.5, on_progress=lambda *x: seen.append(x)))
    assert time.monotonic() - began < 5, "the set budget is a hard stop"
    assert all(a.origin == "vector" and a.licence for a in s.assets.values()), "every place still gets licensed artwork"
    assert seen and seen[0] == (0, 4, 0), "progress is reported from the first moment"
    notes = [e["text"] for e in store.events(j) if e["kind"] == "note"]
    assert any("original artwork instead of waiting" in n for n in notes), notes


def test_a_stalled_finished_quality_picture_falls_back_to_the_fast_model(monkeypatch, tmp_path):
    calls = []

    async def gen(asset, style, quality, job, hero=False):
        calls.append(quality)
        if quality == "dev":
            await asyncio.sleep(30)
        return jpeg()
    monkeypatch.setattr(images, "_generate", gen)
    monkeypatch.setattr(images, "PICTURE_SECONDS", {"schnell": 2, "dev": 0.3})
    s, j, seen = site(2), job(), []
    asyncio.run(images.fill(s, j, tmp_path, "generate", "dev", [], lambda a: None, 10, seconds=20, on_progress=lambda *x: seen.append(x)))
    assert all(a.origin == "generated" for a in s.assets.values())
    assert calls.count("dev") == 2 and calls.count("schnell") == 2
    assert seen[-1] == (2, 2, 2)


def test_pictures_are_made_side_by_side_not_one_after_another(monkeypatch, tmp_path):
    async def gen(asset, style, quality, job, hero=False):
        await asyncio.sleep(0.5)
        return jpeg()
    monkeypatch.setattr(images, "_generate", gen)
    s = site(8)
    began = time.monotonic()
    asyncio.run(images.fill(s, job(), tmp_path, "generate", "schnell", [], lambda a: None, 10, seconds=30))
    assert time.monotonic() - began < 3.5, "eight pictures at once, not in waves of four"
    assert all(a.origin == "generated" for a in s.assets.values())


def test_every_prompt_carries_one_art_direction_and_fits_its_place():
    s, j = site(), job()
    style = images.art_direction(s, j)
    assert "Soft daylight" in style and "red" in style and "dark brown" in style and "warm" in style and "neon" in style
    hero = images.prompt(s.assets["a1"], style, hero=True)
    card = images.prompt(Asset(id="x", brief="A wooden block", shape="square"), style)
    assert "space on one side" in hero and "space on one side" not in card
    for p in (hero, card):
        assert "Not a stock photo" in p and "No text" in p and "Soft daylight" in p


def test_the_screen_hears_who_is_working_and_how_long_it_has_been_quiet():
    async def go():
        store.bind_loop(asyncio.get_running_loop())
        j = job()
        q = store.subscribe(j)
        store.emit(j, "agent", agent="Image Maker", state="start", title="Sourcing pictures", note="")
        store.doing(j, "Image Maker", "3 of 12 pictures ready")
        store.pulse(j, stage=7, worked=100, limit=1200, waiting=False)
        got = [q.get_nowait() for _ in range(q.qsize())]
        beat = [e for e in got if e["kind"] == "pulse"][0]
        assert beat["active"][0]["agent"] == "Image Maker" and beat["active"][0]["doing"] == "3 of 12 pictures ready"
        assert beat["quiet"] <= 1 and beat["id"] == 0
        assert not [e for e in store.events(j) if e["kind"] == "pulse"], "a heartbeat is never stored"
        store.emit(j, "agent", agent="Image Maker", state="done", title="Sourcing pictures", note="")
        store.pulse(j, stage=7, worked=101, limit=1200, waiting=False)
        assert [e for e in [q.get_nowait() for _ in range(q.qsize())] if e["kind"] == "pulse"][0]["active"] == []
    asyncio.run(go())
