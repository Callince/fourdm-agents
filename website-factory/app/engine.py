"""Durable job engine: stages resume where they stopped, questions wait for a person (or autopilot), work runs in the background."""
from __future__ import annotations

import asyncio
import time
import traceback
from typing import Any, Awaitable, Callable

from . import blockers, mind, config, store

TIERS = {
    "draft": {"name": "draft", "limit": 4, "label": "Free draft", "corpus": 0, "shots": 0, "pages": 5, "director": False, "inner_maker": False, "bespoke": 0, "variants": 1, "critique": 0,
              "images": "schnell", "image_count": 0, "lighthouse": 1, "budget": 0.0, "estimate": "$0", "minutes": "1-2"},
    "express": {"name": "express", "limit": 10, "label": "Express", "corpus": 24, "shots": 6, "pages": 5, "director": False, "inner_maker": False, "bespoke": 0, "variants": 1, "critique": 1,
                "images": "schnell", "image_count": 24, "lighthouse": 1, "budget": 0.8, "estimate": "$0.25-0.60", "minutes": "5-8"},
    "signature": {"name": "signature", "limit": 20, "atelier": 1, "studio_research": True, "label": "Signature", "corpus": 60, "shots": 12, "pages": 7, "director": True, "inner_maker": True, "bespoke": 1, "variants": 2, "critique": 2,
                  "images": "dev", "image_count": 14, "lighthouse": 2, "budget": 3.0, "estimate": "$1.20-2.40", "minutes": "10-16"},
    "flagship": {"name": "flagship", "limit": 32, "atelier": 2, "studio_research": True, "label": "Flagship", "corpus": 110, "shots": 20, "pages": 10, "director": True, "inner_maker": True, "bespoke": 2, "variants": 3, "critique": 2,
                 "images": "dev", "image_count": 24, "lighthouse": 3, "budget": 6.0, "estimate": "$2.50-5.00", "minutes": "16-26"},
    "studio": {"name": "studio", "limit": 45, "atelier": 2, "label": "Studio", "corpus": 110, "shots": 20, "pages": 10, "director": True, "inner_maker": True, "bespoke": 2, "variants": 3, "critique": 2,
               "images": "dev", "image_count": 30, "lighthouse": 3, "budget": 15.0, "estimate": "$8-15", "minutes": "35-45", "studio_research": True, "all_pages": True},
    "exact": {"name": "exact", "limit": 12, "label": "Exact design", "corpus": 0, "shots": 0, "pages": 40, "director": True, "inner_maker": True, "bespoke": 0, "variants": 1, "critique": 0,
              "images": "schnell", "image_count": 0, "lighthouse": 2, "budget": 1.5, "estimate": "$0.10-0.40", "minutes": "3-7"},
}
STAGES = [
    ("understand", "Brand, category, objective"), ("understand", "Inspiration research"), ("understand", "Strategy"),
    ("design", "Experience architecture"), ("design", "Style language"), ("design", "Intake and readiness"),
    ("build", "Normalise"), ("build", "Generate"), ("build", "Optimise"),
    ("release", "Verify and repair"), ("release", "Release and monitor"),
]


class Stopped(Exception):
    """The person paused or cancelled the job."""


class Refused(Exception):
    """The job cannot lawfully continue."""


class Reread(Exception):
    """The person changed the design itself, so the project is read again from the start."""


class TimeUp(Exception):
    """The run used the time it is allowed."""


def titles(job: dict) -> list[tuple[str, str]]:
    """The stages of this project. A design-led project has its own."""
    if job["input"].get("mode") == "design":
        from . import design
        return design.STAGES
    return STAGES


class Context:
    """Everything a stage needs: memory, questions, events and background work."""

    def __init__(self, job_id: str):
        self.job = job_id
        row = store.job(job_id)
        self.input: dict = row["input"]
        self.tier: dict = TIERS[row["tier"]]
        self.dir = store.job_dir(job_id)
        self.background: dict[str, asyncio.Task] = {}
        self.limit = self.tier["limit"] * 60
        self.worked = float(row["state"].get("worked") or 0)
        self.stage = int(row["stage"] or 0)

    def left(self) -> float:
        """Seconds of work still allowed. Time spent waiting for a person is never counted."""
        return self.limit - self.worked

    # -- memory
    async def memo(self, key: str, make: Callable[[], Awaitable[Any]]):
        found = store.memo_get(self.job, key)
        if found is not None:
            return found
        value = await make()
        store.memo_set(self.job, key, value)
        return value

    def spawn(self, key: str, make: Callable[[], Awaitable[Any]]) -> asyncio.Task:
        """Start early, collect later. This is where most of the time saving comes from."""
        if key not in self.background:
            self.background[key] = asyncio.create_task(self.memo(key, make))
        return self.background[key]

    # -- reporting
    def agent(self, name: str, state: str, title: str, note: str = ""):
        store.emit(self.job, "agent", agent=name, state=state, title=title, note=note)

    def doing(self, agent: str, text: str):
        """Progress inside a long step, shown live and never stored."""
        store.doing(self.job, agent, text)

    def say(self, text: str, level: str = "info"):
        store.emit(self.job, "note", level=level, text=text)

    def scene(self, name: str, **data):
        store.emit(self.job, "scene", scene=name, **data)

    def assume(self, text: str):
        rows = (store.job(self.job)["state"]).get("assumptions", [])
        if text not in rows:
            store.set_state(self.job, assumptions=rows + [text])

    # -- questions
    async def ask(self, key: str, **spec) -> Any:
        """Put a question to the person. Autopilot answers with the recommendation after a pause, never for legal items."""
        row = store.question(self.job, key)
        if row and row["answered"]:
            return row["answer"]
        spec.setdefault("auto", not spec.get("legal"))
        store.ask(self.job, key, spec)  # an unanswered question is always re-stated, so it never shows an old state
        waits[(self.job, key)] = event = asyncio.Event()
        seconds = int(spec.get("seconds") or config.settings()["autopilot_seconds"])

        def auto() -> bool:
            live = store.job(self.job)
            return bool(live and live["autopilot"] and spec["auto"] and spec.get("recommended") is not None and (self.job, key) not in touched)

        due = time.time() + seconds if auto() else None
        store.emit(self.job, "question", key=key, spec=spec, auto_at=due)
        try:
            while not event.is_set():
                try:
                    await asyncio.wait_for(event.wait(), 1)
                except asyncio.TimeoutError:
                    due = (due or time.time() + seconds) if auto() else None  # the switch and a typing person are respected mid-count
                    if due and time.time() >= due:
                        store.answer(self.job, key, spec["recommended"], "autopilot")
                        store.audit(self.job, "autopilot", f"answered {key}", spec["recommended"])
                        mind.hear_answer(self.job, key, spec, spec["recommended"], "autopilot", seconds)
                        store.emit(self.job, "answered", key=key, by="autopilot", value=spec["recommended"])
                        break
        finally:
            waits.pop((self.job, key), None)
            touched.discard((self.job, key))
        return store.question(self.job, key)["answer"]


waits: dict[tuple[str, str], asyncio.Event] = {}
touched: set[tuple[str, str]] = set()  # a person is typing, so autopilot holds back
running: dict[str, asyncio.Task] = {}
shutting_down = False


repairs: dict[str, int] = {}


async def _ask_past(ctx: "Context", b, stage: int) -> bool:
    """Pause at this step and ask the person to fix what is outside the app. True when they say carry on."""
    spec = blockers.card(b)
    n = len(store.memo_get(ctx.job, "blocked") or [])
    store.memo_set(ctx.job, "blocked", (store.memo_get(ctx.job, "blocked") or []) + [{"kind": b.kind, "service": b.service, "at": time.time()}])
    store.emit(ctx.job, "note", level="warn", text=f"Paused: {spec['title']}. Nothing finished is lost.")
    if b.kind == "budget":
        from . import llm
        add = max(1.0, round(TIERS.get(store.job(ctx.job)["tier"], {}).get("budget", 3) * 0.5, 1))
        spec = {**spec, "body": f"The project has spent ${store.spent(ctx.job):.2f} of its ${llm.cap(ctx.job):.2f} limit. Raise it by ${add:.2f} to finish, or pause and keep what is built.",
                "options": [{"value": "raise", "label": f"Raise the limit to ${llm.cap(ctx.job) + add:.2f}"}, {"value": "pause", "label": "Pause the project"}]}
    while True:
        answer = await ctx.ask(f"blocked:{n}", stage=stage, kind="choice", legal=True, title=spec["title"], body=spec["body"], options=spec["options"], recommended=None,
                               why="This needs you. The build carries on from this step as soon as it is fixed.")
        if answer == "raise":
            from . import llm
            store.set_state(ctx.job, budget=round(llm.cap(ctx.job) + add, 2))
            store.audit(ctx.job, "person", "raised the spending limit", {"to": llm.cap(ctx.job)})
        if answer == "pause":
            store.update_job(ctx.job, status="paused")
            store.emit(ctx.job, "status", status="paused")
            return False
        if b.kind == "network" and not await blockers.online():
            n += 1
            spec = {**spec, "title": "Still no internet connection", "body": "The network still cannot be reached. Check the connection, then carry on."}
            continue
        if b.kind == "disk":
            from . import doctor
            if doctor.free_gb() < 1:
                n += 1
                spec = {**spec, "title": "The disk is still full", "body": f"Only {doctor.free_gb():.1f} GB is free. Free a few GB, then carry on."}
                continue
        store.emit(ctx.job, "note", level="good", text="Carrying on from where it paused.")
        return True


async def _heal(job: str, stages) -> None:
    from . import doctor
    got = await doctor.check()
    if got["problems"]:
        store.emit(job, "note", level="warn", text="It could not be repaired automatically: " + "; ".join(got["problems"])[:300] + ". The build waits; press play once that is fixed.")
        return
    store.emit(job, "note", level="good", text=("Repaired: " + "; ".join(got["repaired"]) if got["repaired"] else "Everything it needs is in place again") + ". Carrying on.")
    start(job, stages)


def answer(job: str, key: str, value) -> None:
    row = store.question(job, key)
    store.answer(job, key, value, "person")
    if row:
        mind.hear_answer(job, key, row["spec"], value, "person", time.time() - (row["asked"] or time.time()))
    store.audit(job, "person", f"answered {key}", value)
    store.emit(job, "answered", key=key, by="person", value=value)
    if event := waits.get((job, key)):
        event.set()


def hold(job: str, key: str) -> None:
    if (job, key) in waits:
        touched.add((job, key))


def start(job: str, stages: list[Callable[[Context], Awaitable[None]]]) -> None:
    if job in running and not running[job].done():
        return
    running[job] = asyncio.create_task(_drive(job, stages))


async def stop(job: str) -> None:
    """Pause: wait until the old run has really let go, so a resume straight after is not lost."""
    task = running.get(job)
    if task and not task.done():
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    store.update_job(job, status="paused")
    store.emit(job, "status", status="paused")


async def shutdown() -> None:
    """The server is stopping: let go of every job but leave it marked running, so the next start picks it up."""
    global shutting_down
    shutting_down = True
    tasks = [t for t in running.values() if not t.done()]
    for task in tasks:
        task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)


async def _bounded(ctx: Context, work: Awaitable[None], last: bool) -> None:
    """Run one stage against the clock. Past the limit loops stop by themselves; well past it the stage is stopped."""
    task, tick, beat = asyncio.ensure_future(work), time.monotonic(), 0.0
    try:
        while not task.done():
            await asyncio.wait({task}, timeout=1)
            now = time.monotonic()
            waiting = any(j == ctx.job for j, _ in waits)
            if not waiting:
                ctx.worked += now - tick
            tick = now
            if int(ctx.worked) % 5 == 0:
                store.set_state(ctx.job, worked=round(ctx.worked))
            if now - beat >= 4:  # the screen always knows the run is alive, and what it is doing
                beat = now
                store.pulse(ctx.job, stage=ctx.stage, worked=round(ctx.worked), limit=round(ctx.limit), waiting=waiting)
            if ctx.worked > ctx.limit * (2.5 if last else 1.3):  # the last stage may check again after a change you ask for
                raise TimeUp()
        await task
    finally:
        store.set_state(ctx.job, worked=round(ctx.worked))
        if not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)


async def _drive(job: str, stages) -> None:
    try:
        await _drive_once(job, stages)
    finally:
        store.settle(job)


async def _drive_once(job: str, stages) -> None:
    ctx = Context(job)
    names = titles(store.job(job))
    store.update_job(job, status="running")
    store.emit(job, "status", status="running")
    try:
        first = store.job(job)["stage"]
        for n, stage in enumerate(stages):
            if n < first:
                continue
            track, title = names[n]
            store.update_job(job, stage=n)
            ctx.stage = n
            store.emit(job, "stage", n=n, track=track, title=title, state="start")
            began = time.monotonic()
            try:
                while True:
                    try:
                        await _bounded(ctx, stage(ctx), n == len(stages) - 1)
                        break
                    except blockers.Blocked as b:
                        if not await _ask_past(ctx, b, n):
                            return  # paused by the person; play resumes from this same step
            except TimeUp:
                if n < 8 or not (ctx.dir / "sir.json").exists():
                    raise
                ctx.assume(f"The {ctx.tier['limit']}-minute limit was reached during {title.lower()}, so what was finished by then is delivered.")
                ctx.say(f"The {ctx.tier['limit']}-minute limit was reached. Finishing with what is ready.", "warn")
            store.emit(job, "stage", n=n, track=track, title=title, state="done", secs=round(time.monotonic() - began, 1))
            store.update_job(job, stage=n + 1)
        status = store.job(job)["state"].get("final", "done")
        store.update_job(job, status=status)
        store.emit(job, "status", status=status)
    except Reread:
        store.memo_drop(job, "figma", "found", "frames", "guide", "rows", "sems", "links", "type", "artwork", "tuned", "alts", "gates", "history", "verified", "signed", "accepted", "match")
        store.x("DELETE FROM questions WHERE job=? AND key NOT IN ('platform','legal_line')", job)
        store.emit(job, "withdrawn", keys=["final", "signoff", "pages", "claims", "fonts"])
        store.update_job(job, stage=0)
        store.set_state(job, worked=0)
        asyncio.get_running_loop().call_later(0.3, lambda: start(job, stages))
    except TimeUp:
        store.update_job(job, status="error")
        store.emit(job, "status", status="error", text=f"This could not be finished within {ctx.tier['limit']} minutes, so it was stopped. Nothing more is being spent. Press play to give it the same time again.")
        store.set_state(job, worked=0)
    except asyncio.CancelledError:
        if not shutting_down:
            store.update_job(job, status="paused")
        raise
    except Refused as err:
        store.update_job(job, status="refused")
        store.audit(job, "Compliance Officer", "refused", str(err))
        store.emit(job, "status", status="refused", text=str(err))
    except Exception as err:  # the job must land in a visible state, whatever went wrong
        if shutting_down:
            return
        traceback.print_exc()
        from . import doctor
        if doctor.environmental(err) and repairs.get(job, 0) < 2:
            # The machine, not the work, failed (a browser engine deleted, the disk full). Repair it and carry on from here.
            repairs[job] = repairs.get(job, 0) + 1
            store.update_job(job, status="paused")
            store.emit(job, "status", status="paused")
            store.emit(job, "note", level="warn", text=f"Something this build needs was missing from the computer ({str(err).splitlines()[0][:120]}). Repairing it; the build then carries on from where it stopped.")
            asyncio.get_running_loop().create_task(_heal(job, stages))
            return
        store.update_job(job, status="error")
        store.emit(job, "status", status="error", text=f"{type(err).__name__}: {str(err)[:240]}")
    finally:
        left = [t for t in ctx.background.values() if not t.done()]
        for task in left:
            task.cancel()
        await asyncio.gather(*left, return_exceptions=True)
