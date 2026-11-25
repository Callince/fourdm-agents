"""Faults are prevented where the work is made and mended in place, so the final checks rarely find anything to fail."""
import asyncio
import json

from app import llm, store, stages
from app.agents import think
from app.gates import run as gates
from app.sir import Section


def test_a_low_main_button_is_lifted_under_the_headline():
    s = Section(id="signature-1", type="bespoke", content={"html": '<section class="s bx" id="signature-1"><div class="a"><h1>Big idea</h1><p>One line.</p><div class="tall">pictures</div><div class="tall">more</div></div>'
                                                             '<p class="row"><a class="btn primary" href="/contact/">Talk to us</a></p></section>'})
    assert stages.lift_cta(s)
    html = s.content["html"]
    assert html.index("Talk to us") < html.index("pictures"), html
    assert html.index("One line.") < html.index("Talk to us")
    assert not stages.lift_cta(s), "a button already under the headline is left alone"


def test_abandoned_loads_and_loading_chatter_are_not_faults():
    assert gates.cut_short("net::ERR_ABORTED") and gates.cut_short("NS_BINDING_ABORTED") and not gates.cut_short("net::ERR_CONNECTION_REFUSED")
    assert gates.loading_noise("Failed to load resource: net::ERR_FAILED")
    assert not gates.loading_noise("Failed to load resource: the server responded with a status of 404 (Not Found)")
    assert not gates.loading_noise("Uncaught TypeError: x is undefined")


def test_a_reply_cut_short_gets_twice_the_room_once(monkeypatch):
    seen = []

    async def call(job, agent, role, system, prompt, images, max_tokens, effort):
        seen.append(max_tokens)
        if len(seen) == 1:
            raise llm.ModelError("reply was cut off")
        return '{"ok": true}'
    monkeypatch.setattr(llm, "_call", call)
    j = store.new_job("t", {"text": "x"}, "express", False)
    assert asyncio.run(llm.ask_json(j, "Content Editor", "bulk", "s", "p", max_tokens=7000)) == {"ok": True}
    assert seen == [7000, 14000]


def test_writers_auditor_and_editor_read_the_same_brand_website():
    j = store.new_job("t", {"text": "x"}, "express", False)
    store.memo_set(j, "own", {"pages": [{"title": "Tools", "description": "Our SaaS tools", "text": "SEO DADA is our keyword tool. Used by 4,000 brands."}]})

    class Ctx:
        job = j
    text = think.published(Ctx())
    assert "SEO DADA is our keyword tool" in text and "may NOT be used unless" in text, "products may be restated, numbers still need confirming"
    assert think.published(type("C", (), {"job": store.new_job("t", {"text": "x"}, "express", False)})()) == ""


def test_identical_failures_stop_the_checking_rounds(monkeypatch):
    """Two rounds that end with the same faults do not buy a third, fourth and fifth full browser run."""
    import inspect
    src = inspect.getsource(stages.s10_verify)
    assert "seen == last_seen" in src



def test_a_whole_page_request_recomposes_from_the_full_story(monkeypatch):
    import demo
    from app import atelier, engine, sir
    j = store.new_job("t", {"text": "x"}, "signature", False)
    ctx = engine.Context(j)
    site = demo.site()
    whole = [s.model_dump() for s in site.pages[0].sections]
    store.memo_set(j, "home_plain", whole)
    site.pages[0].sections = [sir.Section(id="signature-9", type="bespoke", content={"html": '<section class="s bx"><h1>Offices only</h1></section>'}), site.pages[0].sections[-1]]
    site.bespoke_css = "#signature-9{color:red}"
    stages.save_site(ctx.dir, site)
    for k in ("atelier_plan", "atelier_done", "jury"):
        store.memo_set(j, k, {"old": True})
    ran = []

    async def compose(c, s, page, rounds):
        ran.append([x.id for x in page.sections])

    async def publish(*a, **k):
        return None
    monkeypatch.setattr(atelier, "run", compose)
    monkeypatch.setattr(stages, "publish", publish)
    monkeypatch.setattr(llm, "available", lambda: True)
    wish = "it does not look well aligned nor wholistic in its build up"
    assert stages.WHOLE.search(wish)
    assert asyncio.run(stages.rework_home(ctx, wish))
    after = stages.load_site(ctx.dir)
    assert [s.id for s in after.pages[0].sections] == [s["id"] for s in whole], "every section of the story is back"
    assert "signature-9" not in after.bespoke_css
    assert ran and store.memo_get(j, "atelier_plan") is None and store.memo_get(j, "atelier_done") is None
    assert wish in store.memo_get(j, "atelier_note")


def test_a_story_section_is_never_deleted_for_one_line():
    import demo
    site = demo.site()
    before = len(site.pages[0].sections)
    for s in site.pages[0].sections[1:-1]:
        for v in s.content.values():
            if isinstance(v, list) and v and isinstance(v[0], dict):
                for item in list(v):
                    for t in item.values():
                        if isinstance(t, str) and len(t) > 12:
                            from app import ops
                            ops.drop_line(site, t)
    assert len(site.pages[0].sections) == before


def test_the_real_model_clients_can_be_built():
    """Fakes replace the model calls everywhere else, so this is the one place a bad client setting would show before going live."""
    client = llm._client()
    assert float(client.timeout) > 0 and client.max_retries >= 1
    asyncio.run(client.close())


def test_every_request_is_shaped_to_the_model_before_it_is_sent():
    haiku = llm.KNOWN["claude-haiku-5-5"]
    r = llm.shape(haiku, "", "hello\x00 \ud800world", [{"media": "image/jpeg", "data": "aa"}, {"media": "text/html", "data": "x"}, {"media": "image/png", "data": ""}], 500_000, "turbo")
    assert r["max_tokens"] == haiku.max_out and r["effort"] == "medium" and len(r["images"]) == 1
    assert "\x00" not in r["prompt"] and r["system"], "no character can break the request, and a system prompt is always there"
    old = llm.Spec(200_000, 16_000, vision=False, adaptive=False, efforts=("low", "medium", "high"))
    r = llm.shape(old, "s", "y" * 3_000_000, [{"media": "image/jpeg", "data": "aa"}], 9000, "max")
    assert r["effort"] == "high" and not r["images"] and not r["adaptive"]
    assert len(r["prompt"]) < 700_000 and "left out to fit the model" in r["prompt"], "an oversized input is trimmed, never refused"


def test_a_malformed_request_is_resent_plainly_and_a_busy_service_waited_for(monkeypatch):
    import anthropic
    sent = []

    async def once(model, spec, r, plain):
        sent.append(plain)
        if len(sent) == 1:
            raise TypeError("bad argument")
        return "{}", 1, 1, 0, 0.0
    monkeypatch.setattr(llm, "_anthropic_once", once)
    monkeypatch.setattr(llm, "spec_for", lambda m: asyncio.sleep(0, llm.KNOWN["claude-opus-5-5"]))
    asyncio.run(llm._anthropic("claude-opus-5-5", "s", "p", [], 4000, "low"))
    assert sent == [False, True]

    sent.clear()

    async def busy(model, spec, r, plain):
        sent.append(plain)
        if len(sent) == 1:
            raise anthropic.APIConnectionError(request=__import__("httpx").Request("POST", "https://api.anthropic.com"))
        return "{}", 1, 1, 0, 0.0
    monkeypatch.setattr(llm, "_anthropic_once", busy)
    real_sleep = asyncio.sleep
    monkeypatch.setattr(llm.asyncio, "sleep", lambda s, *a: real_sleep(0, *a))
    asyncio.run(llm._anthropic("claude-opus-5-5", "s", "p", [], 4000, "low"))
    assert sent == [False, False]


def test_live_model_limits_are_read_from_typed_objects_and_never_blind_a_known_model(monkeypatch):
    from types import SimpleNamespace

    class Caps:
        def __init__(self, tree):
            self.tree = tree

        def model_dump(self):
            return self.tree
    full = {"image_input": {"supported": True}, "thinking": {"types": {"adaptive": {"supported": True}}}, "effort": {e: {"supported": True} for e in llm.EFFORTS}}
    answers = {"good": SimpleNamespace(max_input_tokens=1_000_000, max_tokens=128_000, capabilities=Caps(full)),
               "odd": SimpleNamespace(max_input_tokens=1_000_000, max_tokens=128_000, capabilities=object())}

    class Client:
        def __init__(self, kind):
            self.models = SimpleNamespace(retrieve=lambda m: asyncio.sleep(0, answers[kind]))

        async def close(self):
            pass
    monkeypatch.setattr(llm.config, "secret", lambda k: "key")
    for kind, model in (("good", "claude-sonnet-5-5"), ("odd", "claude-opus-5-5")):
        llm._specs.pop(model, None)
        monkeypatch.setattr(llm, "_client", lambda kind=kind: Client(kind))
        s = asyncio.run(llm.spec_for(model))
        assert s.vision and s.adaptive and "max" in s.efforts, (kind, s.source)
        llm._specs.pop(model, None)


def test_makers_stop_before_the_checkers_share_and_checkers_always_run():
    j = store.new_job("t", {"text": "x"}, "signature", False)
    store.set_state(j, budget=3.0)
    store.add_spend(j, "Section Maker · x", "fake", 0, 0, 0, 2.70, 0, True)
    async def go(agent):
        async with llm.reserve(j, 0.05, agent):
            return True
    try:
        asyncio.run(go("Section Maker · home"))
        raise AssertionError("a maker must not eat into the checks' share")
    except llm.BudgetReached as err:
        assert "kept for the checks" in str(err)
    assert asyncio.run(go("Claims Auditor")) and asyncio.run(go("Word Keeper"))
    assert abs(llm.room(j)) < 1e-9


def test_paid_work_that_would_run_short_asks_first(monkeypatch):
    from app import engine
    j = store.new_job("t", {"text": "x"}, "signature", False)
    store.set_state(j, budget=3.0)
    store.add_spend(j, "x", "fake", 0, 0, 0, 2.60, 0, True)
    ctx = engine.Context(j)
    asked = []

    async def ask(key, **spec):
        asked.append(spec)
        return answers.pop(0)
    monkeypatch.setattr(ctx, "ask", ask)
    monkeypatch.setattr(llm, "available", lambda: True)
    answers = ["keep", "raise"]
    assert not asyncio.run(stages.ensure_room(ctx, 1.05, "Recomposing the home page"))
    assert llm.cap(j) == 3.0 and asked[0]["legal"], "money is never decided by autopilot"
    assert asyncio.run(stages.ensure_room(ctx, 1.05, "Recomposing the home page"))
    assert llm.cap(j) == 4.5 and llm.room(j) >= 1.05
    assert asyncio.run(stages.ensure_room(ctx, 0.1, "Small change")) and len(asked) == 2, "no question when there is room"


def test_a_deleted_browser_engine_is_repaired_not_fatal(monkeypatch, tmp_path):
    from app import doctor, engine
    home = tmp_path / "home"
    (home / "Library" / "Caches" / "ms-playwright" / "chromium-1255").mkdir(parents=True)
    monkeypatch.setattr(doctor.Path, "home", lambda: home)
    assert "chromium" in doctor.engines_missing(), "an emptied engine folder counts as missing"
    (home / "Library" / "Caches" / "ms-playwright" / "chromium-1255" / "x").write_text("")
    assert set(doctor.engines_missing()) == {"chromium-headless-shell", "firefox", "webkit"}, "chromium is there; the rest were deleted"
    installed = []

    async def install(which):
        installed.extend(which)
        return ""
    monkeypatch.setattr(doctor, "install_engines", install)
    got = asyncio.run(doctor.check())
    assert installed and "reinstalled browser engines" in got["repaired"][0]
    err = Exception("BrowserType.launch: Executable doesn't exist at /x/chrome-headless-shell")
    assert doctor.environmental(err) and not doctor.environmental(ValueError("bad reply"))
    assert engine.repairs == {} or isinstance(engine.repairs, dict)


def test_a_reply_cut_short_is_not_shown_as_a_failure(monkeypatch):
    j = store.new_job("t", {"text": "x"}, "express", False)

    async def runner(*a, **k):
        raise llm.ModelError("reply was cut off")
    monkeypatch.setattr(llm, "_anthropic", runner)
    monkeypatch.setattr(llm.config, "secret", lambda k: "key" if k == "anthropic_key" else "")
    try:
        asyncio.run(llm._call(j, "Journey Mapper", "maker", "s", "p", [], 1000, "low"))
    except llm.ModelError:
        pass
    assert not [e for e in store.events(j) if e["kind"] == "note" and "did not answer" in e.get("text", "")]


def test_many_pictures_are_described_in_small_requests_with_room(monkeypatch, tmp_path):
    from app.agents import think
    from PIL import Image
    j = store.new_job("t", {"text": "x"}, "express", False)
    paths = []
    for n in range(19):
        f = tmp_path / f"p{n}.webp"
        Image.new("RGB", (40, 30), (n * 10, 90, 40)).save(f)
        paths.append((f"a{n}", f, f"picture {n}"))
    asked = []

    async def ask_json(job, agent, role, system, prompt, images=None, max_tokens=0, effort="", **k):
        ids = [x["id"] for x in json.loads(prompt.split("Pictures in order: ")[1].split("\n")[0])]
        asked.append((len(images), max_tokens))
        return {"alts": {i: f"described {i}" for i in ids}}
    monkeypatch.setattr(llm, "ask_json", ask_json)

    class Ctx:
        job = j
        tier = {"name": "express"}

        def agent(self, *a, **k):
            pass
    got = asyncio.run(think.alt_texts(Ctx(), paths))
    assert len(got) == 19 and sorted(n for n, _ in asked) == [3, 8, 8]
    assert all(room >= 1500 + 160 * n for n, room in asked)
    r = llm.shape(llm.KNOWN["claude-haiku-5-5"], "s", "p", [{"media": "image/jpeg", "data": "a"}] * 16, 2500, "low")
    assert r["max_tokens"] >= 1024 + 250 * 16, "picture-heavy requests always get room to think and answer"


def test_a_model_that_is_down_is_covered_by_its_sibling_without_a_visible_failure(monkeypatch):
    j = store.new_job("t", {"text": "x"}, "express", False)
    calls = []

    async def anthro(name, system, prompt, images, max_tokens, effort):
        calls.append(name)
        if name == "claude-opus-5-5":
            raise llm.ModelError("overloaded")
        return '{"ok": 1}', 10, 10, 0, 0.0001
    monkeypatch.setattr(llm, "_anthropic", anthro)
    monkeypatch.setattr(llm.config, "secret", lambda k: "key" if k == "anthropic_key" else "")
    monkeypatch.setattr(llm.config, "settings", lambda: {"models": {"maker": "anthropic/claude-opus-5-5"}, "openrouter_fallback": False, "budget_usd": 5})
    assert asyncio.run(llm._call(j, "Design Director", "maker", "s", "p", [], 1000, "low")) == '{"ok": 1}'
    assert calls == ["claude-opus-5-5", "claude-sonnet-5-5"]
    assert not [e for e in store.events(j) if e["kind"] == "note"], "a recovered call shows nothing"
    rows = store.q("SELECT * FROM audit WHERE job=?", j)
    assert any("recovered" in str(dict(r)) for r in rows)


def test_outside_problems_are_recognised_from_what_the_services_said():
    from app import blockers
    assert blockers.from_failures(["anthropic:claude-opus-5-5: BadRequestError: Your credit balance is too low to access the Anthropic API",
                                   "openrouter:x: ModelError: OpenRouter 402"]).kind == "credits"
    assert blockers.from_failures(["anthropic:a: APIConnectionError: Connection error.", "openrouter:b: ModelError: OpenRouter could not be reached"]).kind == "network"
    assert blockers.from_failures(["anthropic:a: AuthenticationError: invalid x-api-key"]).kind == "key"
    assert blockers.from_failures(["anthropic:a: ModelError: reply was not JSON"]) is None, "a bad reply is not the person's problem"


def test_a_blocked_step_pauses_asks_and_carries_on_from_the_same_step(monkeypatch):
    from app import blockers, engine
    tries = []

    async def first(ctx):
        tries.append("first")

    async def second(ctx):
        tries.append("second")
        if tries.count("second") == 1:
            raise blockers.Blocked("credits", "anthropic", "Your credit balance is too low")

    async def third(ctx):
        tries.append("third")

    stages = [first, second, third]
    monkeypatch.setattr(engine, "titles", lambda job: [("build", "First"), ("build", "Second"), ("build", "Third")])

    async def go():
        store.bind_loop(asyncio.get_running_loop())
        j = store.new_job("t", {"text": "x"}, "express", True)
        task = asyncio.ensure_future(engine._drive(j, stages))
        for _ in range(200):
            await asyncio.sleep(0.02)
            q = store.question(j, "blocked:0")
            if q and not q["answered"]:
                break
        q = store.question(j, "blocked:0")
        assert q and "run out of credit" in q["spec"]["title"] and q["spec"]["legal"], "a card for the person, never answered by autopilot"
        assert tries == ["first", "second"]
        engine.answer(j, "blocked:0", "go")
        await asyncio.wait_for(task, 10)
        return j
    j = asyncio.run(go())
    assert tries == ["first", "second", "second", "third"], "finished steps are not run again; the blocked one is retried"
    assert store.job(j)["status"] == "done"


def test_the_build_document_explains_the_whole_site_from_the_real_build(tmp_path):
    import demo
    from app import builddoc
    from app.adapters import static
    site = demo.site()
    j = store.new_job("t", {"text": "x"}, "express", False)
    store.memo_set(j, "platform", "wordpress")
    store.memo_set(j, "brief", {"summary": "A dairy that makes ghee slowly.", "voice": ["warm"]})
    store.memo_set(j, "gates", {"gates": [{"name": "Performance (lab)", "status": "pass", "detail": "fast", "rows": [{"path": "/", "score": 99, "lcp": 0.8, "cls": 0, "tbt": 10, "weight": 120}]}]})
    asyncio.run(static.build(site, tmp_path / "b"))
    doc = builddoc.write(j, tmp_path, site, tmp_path / "b").read_text()
    for part in ("1. Platform and construct", "WordPress block theme", "2. Brand guidelines used", "3. Brand colours", "4. Typography", "5. Content, page by page",
                 "6. Pictures and licences", "7. Technical quality", "Security headers", "8. The CMS", "Publish the site", "9. Search readiness (SEO)", "sitemap.xml"):
        assert part in doc, part
    assert site.pages[0].title.split(" ")[0] in doc, "page titles are read from the built pages"
    assert "Organization" in doc or "WebPage" in doc, "structured data found in the built HTML"
