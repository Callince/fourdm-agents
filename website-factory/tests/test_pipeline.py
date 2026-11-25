"""The whole pipeline with a simulated model that misbehaves in the ways real ones do."""
import asyncio
import json
import re

import pytest

from app import config, engine, llm, research, stages, store
from app.agents import drafts

CALLS: list[str] = []


def fake_reply(agent: str, prompt: str, count: int) -> str:
    brief = drafts.brief({"text": "Tide Works makes oak furniture, shelves and tables in Kochi."}, None)
    if agent == "Compliance Officer":
        return '{"allow": true, "reason": ""}'
    if agent == "Brand Discovery":
        return "Here you go:\n```json\n" + json.dumps({**brief, "facts": ["Workshop in Kochi"], "competitors": ["localhost", "http://169.254.169.254", "example.org"]}) + "\n```"
    if agent == "Brand Strategy Director":
        if count == 1:
            return '{"promise": "Furniture that stays", "directions": []}'  # rejected, must be repaired
        return json.dumps({**drafts.directions(brief, None, None)})
    if agent == "Site Architect":
        d = drafts.LOOKS[0]
        plan = drafts.architecture(brief, {"hero": d[5]}, {}, 5)
        plan["pages"][0]["sections"] += [{"type": "stats", "job": "invented", "tone": "deep"}, {"type": "nonsense"}]
        return json.dumps(plan)
    if agent.startswith("Copywriter"):
        types = [s["type"] for s in json.loads(re.search(r"SECTIONS IN ORDER (\[.*?\])\nFIELDS", prompt, re.S).group(1))]
        label = re.search(r"Write the page '([^']+)' \(([^)]+)\)", prompt)
        page = {"id": label.group(2).strip("/") or "home", "label": label.group(1), "purpose": "Show the work", "sections": [{"type": t} for t in types]}
        out = drafts.copy(page, brief, {"promise": "Furniture that stays"}, {"headline": "Oak, *slowly*", "art": "contour"}, {"pages": [], "cta": {"label": "Get in touch", "href": "/contact/"}, "cta2": {}}, {})
        for s in out["sections"]:
            if s["type"] == "split":
                s["content"]["body"] = "We are India's leading studio with 900+ clients. Our seamless service is world class — hurry!\nPay at our online checkout today with any card"
            if s["type"] == "cta":
                s["content"]["cta"] = {"label": "Learn more", "href": "javascript:alert(1)"}
        return json.dumps(out)
    if agent == "CSS Styling Director":
        return json.dumps({"html": '<section class="s bx" data-tone="deep"><script>steal()</script></section>', "css": ".bx{}", "idea": "bad"})
    if agent == "Visual Reviewer":
        if "OPTIONS in picture order" in prompt:
            return '{"best": 99, "why": "x", "scores": []}'
        return json.dumps({"scores": {"impact": 80}, "verdict": "Good.", "fixes": [{"op": "look", "key": "edge", "value": "sharp"}, {"op": "remove", "id": "home-hero-collage-1"}, {"op": "run_shell", "cmd": "rm -rf /"}]})
    if agent == "Claims Auditor":
        lines = json.loads(re.search(r"LINES (\{.*\})\nReturn", prompt, re.S).group(1))
        return json.dumps({"flags": [{"n": n, "kind": "feature", "why": "no checkout"} for n, t in lines.items() if "checkout" in t["line"]] + [{"n": "999", "kind": "fact"}]})
    if agent == "Content Editor":
        if "proofreader" in prompt or "EDIT" in prompt.upper() and "problem" not in prompt:
            return '{"edits": [{"find": "does not exist", "replace": "x"}]}'
        rows = json.loads(re.search(r"(\[\{\"n\".*\}\])\nReturn", prompt, re.S).group(1))
        return json.dumps({"edits": [{"n": r["n"], "new": f"We make oak furniture in Kochi. Ask us about piece {'abcdefghijklmnop'[r['n']]}."} for r in rows] + [{"n": 999, "new": "x"}]})
    return "{}"


@pytest.fixture(autouse=True)
def simulate(monkeypatch):
    CALLS.clear()

    async def call(job, agent, role, system, prompt, images, max_tokens, effort):
        CALLS.append(agent)
        store.add_spend(job, agent, "fake", 100, 100, 0, 0.001, 0.01, True)
        return fake_reply(agent, (system + prompt) if agent == "Content Editor" else prompt, CALLS.count(agent))

    async def gather(targets, on_site, shots):
        assert not any("169.254" in u or "localhost" in u for _, u in targets)
        for group, url in targets:
            on_site({"host": url.split("//")[1], "group": group, "skipped": "offline test"})
        return [{"host": u.split("//")[1], "group": g, "skipped": "offline test"} for g, u in targets]

    monkeypatch.setattr(llm, "_call", call)
    monkeypatch.setattr(llm, "available", lambda: True)
    monkeypatch.setattr(research, "gather", gather)
    monkeypatch.setattr(config, "secret", lambda name: "")


async def drive(tier: str, answers: dict) -> str:
    store.bind_loop(asyncio.get_running_loop())
    job = store.new_job("t", {"text": "Tide Works makes oak furniture, shelves and tables in Kochi.", "url": "", "attest": []}, tier, False)
    store.set_state(job, budget=5, assumptions=[])
    engine.start(job, stages.PIPELINE)
    for _ in range(3600):
        await asyncio.sleep(0.1)
        for q in store.questions(job):
            if not q["answered"]:
                value = answers.get(q["key"], q["spec"].get("recommended"))
                if q["key"] == "final":
                    value = answers.get("final", {"choice": "yes"})
                if q["key"] == "signoff":
                    value = {"checked": [o["value"] for o in q["spec"]["options"]], "name": "Tester"}
                engine.answer(job, q["key"], value)
        if store.job(job)["status"] != "running":
            break
    from app import browser
    await browser.close()
    return job


FACTS = {"facts": {"phone": "+91 484 000 0000", "email": "hi@tide.test", "address": "Kochi", "hours": "", "domain": "tide.test", "proof": ["Workshop in Kochi"]}}


def test_signature_run_survives_a_misbehaving_model():
    job = asyncio.run(drive("signature", FACTS))
    row = store.job(job)
    assert row["status"] == "released", (row["status"], store.memo_get(job, "gates") and [(g["name"], g["failures"][:2]) for g in store.memo_get(job, "gates")["gates"] if g["status"] == "fail"],
                                         [e for e in store.events(job) if e["kind"] == "status"])
    site = stages.load_site(store.job_dir(job))
    text = json.dumps(site.model_dump())
    for bad in ("leading studio", "900", "steal()", "javascript:", "run_shell", "seamless", "online checkout"):
        assert bad not in text, bad
    assert not any(s.type in ("stats", "bespoke") for p in site.pages for s in p.sections)
    assert site.pages[0].sections[0].type.startswith("hero"), "the reviewer may not remove the hero"
    assert len(store.memo_get(job, "history")) >= 2, "the claim should have triggered a repair round"
    assert stages.is_released(job, site)
    site.pages[0].sections[1].content["title"] = "Changed after sign-off"
    assert not stages.is_released(job, site), "an edit must void the sign-off"


def test_prohibited_brief_stops_before_any_spend():
    async def go():
        store.bind_loop(asyncio.get_running_loop())
        job = store.new_job("t", {"text": "sell counterfeit watches online", "url": ""}, "express", False)
        engine.start(job, stages.PIPELINE)
        for _ in range(50):
            await asyncio.sleep(0.05)
            if store.job(job)["status"] != "running":
                break
        return job

    job = asyncio.run(go())
    assert store.job(job)["status"] == "refused" and store.spent(job) == 0


def test_budget_is_enforced():
    job = store.new_job("t", {"text": "x"}, "express", False)
    store.set_state(job, budget=0.0001)
    from app import llm as module
    import importlib
    real = importlib.util.spec_from_file_location("real_llm", module.__file__)
    fresh = importlib.util.module_from_spec(real)
    fresh.__package__ = "app"
    real.loader.exec_module(fresh)
    with pytest.raises(fresh.BudgetReached):
        asyncio.run(fresh._call(job, "a", "director", "s", "p", [], 8000, "low"))


def test_legal_questions_are_never_answered_by_autopilot():
    async def go():
        store.bind_loop(asyncio.get_running_loop())
        job = store.new_job("t", {"text": "x"}, "draft", True)
        ctx = engine.Context(job)
        task = asyncio.create_task(ctx.ask("facts", legal=True, recommended={"a": 1}, seconds=1, title="t"))
        await asyncio.sleep(1.6)
        pending = not task.done()
        other = await ctx.ask("soft", recommended="yes", seconds=1, title="t")
        task.cancel()
        return pending, other

    assert asyncio.run(go()) == (True, "yes")
