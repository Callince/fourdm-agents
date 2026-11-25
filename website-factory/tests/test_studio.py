"""The creative studio: market study, category study, three concepts, every page composed in the chosen concept, judged against it."""
import asyncio
import json
import re

from app import llm, stages, store
from app.agents import drafts
from test_brand import composer
from test_pipeline import FACTS, drive

BIG_IDEA = "Oak that remembers the hand that cut it"


def studio_reply(agent, prompt, count):
    if agent == "Market Analyst":
        return json.dumps({"competitors": [{"name": "Teak Co", "url": "https://teak.example.org", "why": "same buyers"}], "leaders": [{"name": "Hay", "url": "https://hay.example.org", "why": "the bar"}]})
    if agent == "Category Analyst":
        return json.dumps({"conventions": ["white product grids with prices"], "cliches": ["lifestyle stock of sofas"], "sites": [], "whitespace": ["nobody shows the workshop"],
                           "own": ["the Kochi yard and its makers"], "bar": "Make a buyer trust the wood before the price.", "buyer": "Will it last a lifetime?"})
    if agent == "Creative Director":
        brief = drafts.brief({"text": "Tide Works makes oak furniture, shelves and tables in Kochi."}, None)
        base = drafts.directions(brief, None, None)
        for d in base["directions"]:
            d["concept"] = {"big_idea": BIG_IDEA, "story": "From the yard to the room.", "principles": ["Show the grain", "One wide column", "Workshop light", "Quiet type", "Real measures"],
                            "beats": [{"competitor": "Teak Co", "how": "shows the makers"}], "art_direction": "Raking workshop light on oak, no people's faces",
                            "type_system": "Serif display, sans text", "colour_system": "Oak, ink, one green", "layout_system": "12 columns, 6vw margins, slow rhythm",
                            "signature_device": "A saw line that marks each chapter", "motion": "Slow reveals", "voice": "Plain and sure", "avoid": ["stock sofas"]}
        return json.dumps(base)
    return composer(agent, prompt, count)


def test_a_studio_build_studies_the_category_sets_concepts_and_designs_every_page_in_one(monkeypatch):
    seen = []

    async def call(job, agent, role, system, prompt, images, max_tokens, effort):
        seen.append((agent, system + prompt))
        store.add_spend(job, agent, "fake", 100, 100, 0, 0.001, 0.01, True)
        return studio_reply(agent, (system + prompt) if agent in ("Content Editor", "Design Director") else prompt, sum(a == agent for a, _ in seen))

    async def no_search(*a, **k):
        raise llm.ModelError("no web search in tests")
    monkeypatch.setattr(llm, "_call", call)
    monkeypatch.setattr(llm, "search_json", no_search)
    monkeypatch.setattr(stages.research, "gather", lambda targets, on_site, shots: asyncio.sleep(0, []))
    job = asyncio.run(drive("studio", FACTS))
    agents = [a for a, _ in seen]
    assert agents.index("Market Analyst") < agents.index("Category Analyst") < agents.index("Creative Director"), agents[:12]
    direction = store.memo_get(job, "direction")
    assert direction["concept"]["big_idea"] == BIG_IDEA, "the chosen concept is kept whole"
    for who in ("Section Maker", "Copywriter", "Design Jury"):
        assert any(BIG_IDEA in p for a, p in seen if a.startswith(who)), f"{who} works from the concept"
    assert any("white product grids with prices" in p for a, p in seen if a.startswith("Section Maker")), "designers know what every competitor already does"
    site = stages.load_site(store.job_dir(job))
    inner = [p for p in site.pages[1:] if p.id not in stages.LEGAL_IDS and p.id not in ("credits", "404")]
    composed = [p for p in inner if any(s.type == "bespoke" for s in p.sections)]
    assert inner and len(composed) == len(inner), [e["text"][:120] for e in store.events(job) if e["kind"] == "note" and e.get("level") in ("warn", "good")][-14:]
    assert store.memo_get(job, f"atelier_done:{inner[0].id}") and store.memo_get(job, "atelier_done"), "each page is remembered on its own"
    assert store.job(job)["status"] in ("released", "done", "draft"), store.job(job)["status"]


def test_the_craft_brief_asks_for_the_concept_not_for_gimmicks():
    from app import atelier
    assert "express THE CONCEPT" in atelier.CRAFT and "gimmicks" in atelier.CRAFT
    assert "crops pictures boldly (a detail at full height, a sliver" not in atelier.CRAFT
    assert re.search(r"rotated text with no reason", atelier.CRAFT)
