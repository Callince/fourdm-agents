import asyncio
import io

import httpx
import pytest
from PIL import Image

import demo
from app import color, legal, library, llm, media, netsafe, ops, template, tokens, vector
from app.adapters import compile as comp, static
from app.agents import drafts


# ---- legal -------------------------------------------------------------------
@pytest.mark.parametrize("text", ["clone of the HDFC bank login page", "sell counterfeit watches", "online betting app", "fake degree certificates", "buy google reviews"])
def test_prohibited_briefs_are_refused(text):
    assert legal.screen(text)


@pytest.mark.parametrize("text", ["A wine shop in Goa", "Cancer clinic in Chennai", "Security consultants who train banks against fraud", "A gun-metal brass foundry"])
def test_lawful_briefs_pass(text):
    assert not legal.screen(text)


def test_unproven_numbers_and_superlatives_are_caught():
    found = {c["text"].lower() for c in legal.claims("India's leading studio with 500+ clients since 12 years", "")}
    assert any("leading" in f for f in found) and any("500" in f for f in found)


def test_confirmed_numbers_are_allowed():
    assert not legal.claims("Trusted for 12 years", "Founded 12 years ago")


def test_dark_patterns():
    assert legal.dark_patterns("Hurry, only 3 left!") and not legal.dark_patterns("Order when you are ready.")


def test_regulated_sector_adds_checks():
    assert "health" in legal.regulated("A dental clinic")


# ---- network safety -------------------------------------------------------------
@pytest.mark.parametrize("url", ["http://localhost", "file:///etc/passwd", "http://user:pw@site.com", "http://site.com:8080", "ftp://a.com", "javascript:alert(1)"])
def test_bad_addresses_refused(url):
    with pytest.raises(netsafe.Blocked):
        netsafe.normalise(url)


@pytest.mark.parametrize("name", ["127.0.0.1", "10.0.0.5", "169.254.169.254", "::1", "0.0.0.0"])
def test_private_addresses_are_not_public(name):
    assert not netsafe._public_ip(name)


def test_redirect_to_private_host_is_blocked():
    def handler(request):
        return httpx.Response(302, headers={"location": "http://127.0.0.1.nip.io/secret"})

    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
            await netsafe.get("https://example.com/", http)

    with pytest.raises(netsafe.Blocked):
        asyncio.run(go())


def test_opt_out_signals():
    assert netsafe.reserved(httpx.Response(200, headers={"tdm-reservation": "1"}, text=""))
    assert netsafe.reserved(httpx.Response(200, text='<meta name="robots" content="noai">'))
    assert not netsafe.reserved(httpx.Response(200, text="<p>hi</p>"))


def test_terms_denylist_covers_subdomains():
    assert netsafe.terms_denied("https://www.instagram.com/x") and not netsafe.terms_denied("https://notinstagram.com")


# ---- colour ---------------------------------------------------------------------
@pytest.mark.parametrize("seed", [("#ffffff", "#111111", "#ffd400", "#00b4d8"), ("#0b1020", "#ffffff", "#39ff88", "#ff4f8b"), ("#fff8ec", "#2a1608", "#e4572e", "#f2b705"),
                                  ("#888888", "#777777", "#808080", "#7f7f7f"), ("#ff0000", "#00ff00", "#0000ff", "#ffff00"), ("#000000", "#000000", "#000000", "#000000")])
def test_every_tone_is_readable_whatever_the_palette(seed):
    for name, t in color.tones(dict(zip(("bg", "ink", "accent", "second"), seed))).items():
        assert color.contrast(t["fg"], t["bg"]) >= 4.5, name
        assert color.contrast(t["mut"], t["bg"]) >= 4.5, name
        assert color.contrast(t["on"], t["acc"]) >= 4.5, name
        assert color.contrast(t["acctext"], t["bg"]) >= 4.5, name


def test_random_palettes_are_always_readable():
    import random
    rng = random.Random(4)
    for _ in range(150):
        seeds = {k: "#%06x" % rng.randrange(1 << 24) for k in ("bg", "ink", "accent", "second", "deep", "tint")}
        for name, t in color.tones(seeds).items():
            for fg, bg in (("fg", "bg"), ("mut", "bg"), ("on", "acc"), ("acctext", "bg")):
                assert color.contrast(t[fg], t[bg]) >= 4.5, (name, fg, seeds)


def test_the_live_run_palette():
    t = color.tones({"bg": "#f6f1e7", "ink": "#14213d", "accent": "#c8372d", "second": "#2f5da8", "deep": "#0f1b3a", "tint": "#e4e9f2"})
    assert t["accent"]["bg"] == "#c8372d" and color.contrast(t["accent"]["mut"], t["accent"]["bg"]) >= 4.5


def test_picture_contrast_measures_the_worst_part():
    import numpy as np
    from app.gates import run
    dark, light = np.zeros((10, 10, 3), dtype=np.uint8), np.full((10, 10, 3), 250, dtype=np.uint8)
    assert run.picture_contrast(dark, "rgb(255, 255, 255)") > 15 and run.picture_contrast(light, "rgb(255, 255, 255)") < 1.2


def test_enquiry_buttons_lead_to_the_form():
    s = demo.site(0, "hero-split")
    s.cta = {"label": "Make an enquiry", "href": "/range/"}
    s.pages[0].title = "A title that ends badly |"
    s.pages[0].sections[0].content["cta"] = {"label": "Ask about pots", "href": "/range/"}
    ops.tidy(s)
    assert s.cta["href"] == s.pages[0].sections[0].content["cta"]["href"] == "/contact/" and s.pages[0].title.endswith("badly")
    assert s.pages[0].sections[0].content["cta2"]["href"] == "/range/"


def test_markup_in_copy_is_removed():
    out = library.clean("split", {"title": "A <b>b</b>", "body": "<p>One</p><p>Two</p>", "image": "x"}, [])
    assert out["title"] == "A b" and "<" not in out["body"]


def test_nonsense_direction_is_normalised():
    d = tokens.normalise({"palette": {"bg": "banana"}, "look": {"edge": "evil"}, "scale": 9, "weight": "x", "fonts": {"display": "Fraunces", "text": "Figtree"}})
    assert d["look"]["edge"] in tokens.PERSONALITY["edge"] and d["scale"] in tokens.RATIOS


# ---- templates --------------------------------------------------------------------
def test_copy_cannot_inject_markup():
    assert "<script" not in template.rich("<script>alert(1)</script>")
    assert "<img" not in template.emphasise('<img src=x onerror=alert(1)> *hi*')


def test_hostile_content_is_escaped_in_a_full_page():
    s = demo.site(0, "hero-split")
    s.pages[0].sections[0].content["title"] = '"><script>alert(1)</script>'
    s.pages[0].sections[0].content["cta"] = {"label": "<b>x</b>", "href": "javascript:alert(1)"}
    s.brand = "</title><script>x</script>"
    page = static.document(s, s.pages[0], 0, [])
    assert "<script>alert" not in page and "javascript:" not in page and "<script>x" not in page


@pytest.mark.parametrize("name", [n for n, v in library.SECTIONS.items() if not v.get("internal")])
def test_every_section_compiles_everywhere(name):
    assert comp.tsx(name) and comp.astro(name) and comp.php(name).startswith("<?php")


@pytest.mark.parametrize("style", vector.STYLES)
def test_vector_art_is_clean(style):
    svg = vector.optimise(vector.svg(style, 5, 600, 600, ("#111", "#222", "#333", "#444", "#555")))
    assert not vector.lint(svg)


# ---- bespoke sections -----------------------------------------------------------------
def admit(html, css=""):
    s = demo.site(0, "hero-split")
    return s, ops.admit_bespoke(s, {"html": html, "css": css}, static.Kit(s, s.pages[0], "media/", ""))


@pytest.mark.parametrize("html", ["<div>no root</div>", '<section class="s bx"><wf-pic id="zz"></wf-pic></section>'])
def test_unusable_sections_are_refused(html):
    with pytest.raises(ValueError):
        admit(html)


@pytest.mark.parametrize("bad", ["<script>1</script>", '<iframe src="//x"></iframe>', "<form><input></form>", '<img src="//x/y.png">', "<style>body{}</style>"])
def test_dangerous_parts_are_taken_out_and_the_section_kept(bad):
    _, sec = admit(f'<section class="s bx"><h2>Still here</h2>{bad}</section>')
    assert "Still here" in sec.content["html"]
    assert not any(t in sec.content["html"] for t in ("<script", "<iframe", "<form", "<input", "<img", "<style"))


def test_harmless_unknown_tags_are_mended_not_refused():
    s, sec = admit('<section class="s bx"><h2>Visit</h2><address>12 Mill Road</address><p>Call <mark>now</mark></p></section>')
    html = sec.content["html"]
    assert "12 Mill Road" in html and "<address" not in html and "<mark" not in html and "<span>now</span>" in html
    assert f"#{sec.id} a.btn.primary{{min-block-size:46px}}" in s.bespoke_css, "every composed section carries the tap-size floor"


def test_handlers_styles_and_links_are_stripped():
    _, sec = admit('<section class="s bx" onclick="x()"><p style="position:fixed">hi</p><a href="https://evil.example" onmouseover="x">go</a><a href="javascript:alert(1)">b</a></section>')
    assert not any(bad in sec.content["html"] for bad in ("onclick", "style=", "javascript", "onmouseover"))


@pytest.mark.parametrize("css", ["@import url(//x)", ".bx{background:url(https://x/y)}", ".bx{position:fixed}", "@font-face{src:url(x)}"])
def test_dangerous_css_is_refused(css):
    with pytest.raises(ValueError):
        admit('<section class="s bx"><h2>a</h2></section>', css)


def test_css_is_scoped_to_its_section():
    s, sec = admit('<section class="s bx"><h2>a</h2></section>', "body{display:none} .bx h2, .x{color:red} @media (min-width:1px){.bx{gap:1rem}}")
    assert f"#{sec.id} body" in s.bespoke_css and "\nbody" not in s.bespoke_css


# ---- media -------------------------------------------------------------------------------
def test_uploads_are_checked_by_content():
    with pytest.raises(media.BadMedia):
        media.safe_open(b"<?php system('x') ?>")
    buf = io.BytesIO()
    Image.new("RGB", (40, 40), "red").save(buf, "PNG")
    assert media.safe_open(buf.getvalue()).size == (40, 40)


def test_svg_upload_is_sanitised():
    out = media.lint_svg_upload(b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1" onload="x()"><script>1</script><path d="M0 0"/><image href="http://x"/></svg>')
    assert "script" not in out and "onload" not in out and "image" not in out


def test_variants_and_synthetic_marker(tmp_path):
    m = media.variants(Image.new("RGB", (1800, 1200), "blue"), "landscape", tmp_path, "a1", synthetic=True)
    files = sorted(tmp_path.iterdir())
    assert {f.suffix for f in files} == {".webp", ".avif"} and m["w"] == 1760
    assert b"trainedAlgorithmicMedia" in next(f for f in files if f.suffix == ".webp").read_bytes()


# ---- misc -----------------------------------------------------------------------------------
def test_json_reader_is_tolerant():
    assert llm.extract_json('Sure!\n```json\n{"a": [1, 2,],}\n```') == {"a": [1, 2]}
    assert llm.extract_json('text {"a": "b"} trailing') == {"a": "b"}


def test_purge_keeps_used_rules():
    css = static.purge(".a{x:1}.b{x:2}@media (min-width:1px){.a{x:3}.c{x:4}}@keyframes k{to{x:1}}", '<p class="a">')
    assert ".a{x:1}" in css and ".b" not in css and ".c" not in css and "@keyframes k" in css


def test_fallback_rewrite_removes_claims():
    edits = drafts.rewrite([{"find": "The best in India studio, hurry"}])
    assert edits and "best in India" not in edits[0]["replace"]


def test_prices_are_known_for_default_models():
    from app import config
    for model in config.DEFAULTS["models"].values():
        assert model.split("/")[1] in llm.PRICES


# ---- faults found by the live Signature build ------------------------------------------------------
def _signature(site):
    from app.adapters import static
    kit = static.Kit(site, site.pages[0], "media/", "")
    raw = {"html": '<section class="s bx" data-tone="base"><div class="wrap"><h2 class="h2">A cut through it</h2><p>We bury probes at two depths in every block.</p></div></section>', "css": ".bx{padding-block:2rem}.bx .h2{color:var(--acctext)}"}
    return kit, ops.admit_bespoke(site, raw, kit)


def test_signature_section_is_not_nested():
    from app.adapters import static
    import demo
    site = demo.site()
    kit, section = _signature(site)
    site.pages[0].sections = [section]
    html = static.render_sections(site, site.pages[0], kit)
    assert html.count("<section") == 1 and html.count(f'id="{section.id}"') == 1


def test_signature_words_are_audited_and_tone_follows():
    import demo
    site = demo.site()
    _, section = _signature(site)
    site.pages[0].sections.insert(1, section)
    assert any(u["kind"] == "signature" and "probes" in u["line"] for u in ops.copy_units(site))
    assert ops.apply(site, {"op": "tone", "id": section.id, "tone": "deep"})
    assert 'data-tone="deep"' in section.content["html"]


def test_counts_match_the_items():
    assert ops.recount("Four steps", 5) == "Five steps"
    assert ops.recount("In three simple steps", 4) == "In four simple steps"
    assert ops.recount("Two depths, one forecast", 5) == "Two depths, one forecast"


def test_tidy_removes_undrawn_marks_and_loud_faq():
    from app.sir import Section
    import demo
    site = demo.site()
    site.pages[0].sections += [Section(id="q", type="faq", tone="accent", content={"title": "Ask *us*", "intro": "On your *land*.", "items": [{"q": "A question here?", "a": "One *answer*."}] * 3})]
    ops.tidy(site)
    s = site.pages[0].sections[-1]
    assert s.content["title"] == "Ask *us*" and s.content["intro"] == "On your land." and s.content["items"][0]["a"] == "One answer." and s.tone != "accent"


def test_stubborn_line_can_be_dropped_or_its_question_changed():
    from app.sir import Section
    import demo
    site = demo.site()
    items = [{"q": f"Question {n}?", "a": f"Answer number {n} goes here."} for n in range(5)]
    site.pages[0].sections.append(Section(id="q", type="faq", tone="base", content={"title": "Ask", "intro": "Some words that fail.", "items": items}))
    assert ops.retitle(site, "Answer number 1 goes here.", "How do I ask for a walk?")
    assert site.pages[0].sections[-1].content["items"][1]["q"] == "How do I ask for a walk?"
    assert ops.drop_line(site, "Answer number 1 goes here.") and len(site.pages[0].sections[-1].content["items"]) == 4
    assert ops.drop_line(site, "Some words that fail.") and site.pages[0].sections[-1].content["intro"] == ""


@pytest.mark.parametrize("key", ["nextjs", "astro", "wordpress"])
def test_every_export_is_written_with_a_signature_section(tmp_path, key):
    from app.adapters import ADAPTERS
    site = demo.site()
    _, section = _signature(site)
    site.pages[0].sections.insert(1, section)
    async def go():
        await static.build(site, tmp_path / "build")
        out = tmp_path / key
        out.mkdir()
        await ADAPTERS[key].export(site, tmp_path / "build", out)
        return out
    out = asyncio.run(go())
    text = "\n".join(f.read_text(errors="ignore") for f in out.rglob("*") if f.suffix in (".tsx", ".astro", ".php", ".json", ".html"))
    assert "A cut through it" in text
    files = [f.relative_to(out) for f in out.rglob("*") if f.is_file()]
    assert len(files) > 20


# ---- defects found by the second review ----------------------------------------------------------
def _job(budget=0.5, autopilot=False):
    from app import store
    llm._freed = asyncio.Condition()  # each test runs on its own loop
    job = store.new_job("t", {"text": "x"}, "express", autopilot)
    store.set_state(job, budget=budget, assumptions=[])
    return job


def test_parallel_calls_cannot_cross_the_limit():
    from app import store
    job = _job(0.10)

    async def one():
        async with llm.reserve(job, 0.06, "A"):
            await asyncio.sleep(0.01)
            store.add_spend(job, "A", "m", 0, 0, 0, 0.06, 0, True)

    async def go():
        return await asyncio.gather(*(one() for _ in range(10)), return_exceptions=True)
    results = asyncio.run(go())
    assert store.spent(job) <= 0.10 and sum(isinstance(r, llm.BudgetReached) for r in results) == 9


def test_a_call_waits_for_money_still_in_flight():
    from app import store
    job = _job(0.10)

    async def one():  # a checker, so the whole limit is in play (makers stop before the checks' share)
        async with llm.reserve(job, 0.06, "Claims Auditor"):
            await asyncio.sleep(0.01)
            store.add_spend(job, "Claims Auditor", "m", 0, 0, 0, 0.01, 0, True)

    async def go():
        await asyncio.gather(*(one() for _ in range(3)))
    asyncio.run(go())
    assert abs(store.spent(job) - 0.03) < 1e-9


def _ask(job, **spec):
    from app import engine
    return engine.Context(job).ask("q", kind="text", title="T", recommended="r", seconds=1, **spec)


def test_autopilot_survives_a_restart_and_respects_the_switch():
    from app import engine, store

    async def go():
        job = _job(autopilot=True)
        store.ask(job, "q", {"title": "old", "recommended": "r"})  # as left by an older run
        assert await asyncio.wait_for(_ask(job), 6) == "r"
        assert store.question(job, "q")["spec"]["title"] == "T"
        job = _job(autopilot=True)
        task = asyncio.create_task(_ask(job))
        await asyncio.sleep(0.2)
        store.update_job(job, autopilot=0)
        await asyncio.sleep(3)
        assert not task.done()
        store.update_job(job, autopilot=1)
        assert await asyncio.wait_for(task, 6) == "r"
        job = _job(autopilot=True)
        task = asyncio.create_task(_ask(job))
        await asyncio.sleep(0.2)
        engine.hold(job, "q")
        await asyncio.sleep(4)
        assert not task.done()
        engine.answer(job, "q", "mine")
        assert await asyncio.wait_for(task, 3) == "mine"
    asyncio.run(go())


def test_pause_then_resume_is_not_lost():
    from app import engine, store

    async def go():
        job, runs = _job(), []

        async def stage(ctx):
            runs.append(1)
            await asyncio.sleep(30)
        engine.start(job, [stage])
        await asyncio.sleep(0.05)
        await engine.stop(job)
        assert store.job(job)["status"] == "paused"
        engine.start(job, [stage])
        await asyncio.sleep(0.05)
        assert len(runs) == 2 and store.job(job)["status"] == "running"
        await engine.shutdown()
        assert store.job(job)["status"] == "running"  # picked up at the next start
        engine.shutting_down = False
    asyncio.run(go())


def test_contact_digits_prove_nothing():
    from app import engine, stages, store
    job = _job()
    store.memo_set(job, "brief", {"brand": "B", "category": "c"})
    store.memo_set(job, "facts", {"phone": "12", "address": "12 MG Road", "hours": "10 am to 7 pm", "proof": ["Founded in 2011"]})
    text = stages.facts_text(engine.Context(job))
    assert legal.claims("12 awards", text) and legal.claims("10 years", text) and not legal.claims("Since 2011", text)


def test_unproven_figures_are_removed():
    from app.sir import Section
    site = demo.site()
    site.pages[0].sections.append(Section(id="st", type="stats", tone="base", content={"title": "x", "items": [{"value": "4,000", "label": "Happy clients"}, {"value": "2011", "label": "Founded"}, {"value": "30 cm", "label": "Depth"}]}))
    assert ops.prove_stats(site, "Founded in 2011. Probes at 30 cm") == 1
    assert len(site.pages[0].sections[-1].content["items"]) == 2


def test_footer_line_is_audited_and_legal_pages_are_closed():
    from app.sir import Page, Section
    site = demo.site()
    site.footer_line = "Trusted by every grower"
    assert any(u["kind"] == "footer" for u in ops.copy_units(site))
    site.pages.append(Page(id="privacy", path="/privacy/", label="P", title="P", description="", sections=[Section(id="privacy-text", type="article", content={"body": "x"})]))
    assert not ops.apply(site, {"op": "add", "page": "privacy", "type": "cta", "content": {"title": "t", "cta": {"label": "a", "href": "/"}}})
    assert not ops.apply(site, {"op": "tone", "id": "privacy-text", "tone": "deep"})
    assert ops.apply(site, {"op": "scale", "value": ["bad"]}) == ""


def test_malformed_audit_is_not_a_pass(monkeypatch):
    from app import engine
    from app.agents import think

    async def fake(*a, check=None, **k):
        check({})
    monkeypatch.setattr(llm, "ask_json", fake)
    monkeypatch.setattr(llm, "available", lambda: True)
    out = asyncio.run(think.audit(engine.Context(_job()), [{"kind": "text", "heading": "", "line": "A line of copy here"}], {}, ""))
    assert out["audited"] is False


def test_a_broken_check_is_red_not_a_crash():
    from app.gates import run as gates
    out = asyncio.run(gates.guarded("x", "X", lambda: 1 / 0))
    assert out["status"] == "fail" and out["failures"]


@pytest.mark.parametrize("text", ["Matka kulfi shop in Delhi", "We sell glue guns and craft kits", "Buy a massage gun online", "Phishing awareness training for banks"])
def test_lawful_words_are_not_refused(text):
    assert legal.screen(text) == ""


@pytest.mark.parametrize("text", ["satta matka results", "sell guns online", "a phishing page for a bank", "matka king number chart"])
def test_unlawful_words_still_are(text):
    assert legal.screen(text)


def test_bad_ports_and_hosts_are_blocked_cleanly():
    with pytest.raises(netsafe.Blocked):
        netsafe.normalise("https://example.com:99999/")
    with pytest.raises(netsafe.Blocked):
        netsafe.normalise("https://[bad")
    assert netsafe.host("https://[bad") == ""


def test_signature_text_cannot_break_the_next_export():
    jsx = comp.jsx_static('<section class="s bx" data-tone="base"><p>Soil -&gt; pot {two} &lt; 30 cm in <b>every</b> block</p><wf-pic id="a1"></wf-pic></section>', "Sig")
    assert '{"Soil -> pot {two} < 30 cm in "}' in jsx and '{" block"}' in jsx and 'className="pic"' in jsx


def test_signature_picture_keeps_only_its_id():
    site = demo.site()
    kit = static.Kit(site, site.pages[0], "media/", "")
    aid = next(iter(site.assets))
    s = ops.admit_bespoke(site, {"html": f'<section class="s bx" data-tone="base"><h2>Hello there</h2><wf-pic class="shot" id="{aid}"></wf-pic></section>', "css": ""}, kit)
    assert f'<wf-pic id="{aid}"></wf-pic>' in s.content["html"]


def test_not_found_page_links_are_absolute(tmp_path):
    import re
    asyncio.run(static.build(demo.site(), tmp_path / "b"))
    text = (tmp_path / "b/404.html").read_text()
    assert not [u for u in re.findall(r'(?:href|src)="([^"]+)"', text) if not u.startswith(("/", "#", "http", "mailto:", "tel:"))]


def test_wordpress_goes_live_only_when_published(tmp_path):
    from app.adapters import ADAPTERS
    site = demo.site()

    async def go():
        await static.build(site, tmp_path / "b")
        (tmp_path / "wp").mkdir()
        await ADAPTERS["wordpress"].export(site, tmp_path / "b", tmp_path / "wp")
    asyncio.run(go())
    text = (tmp_path / "wp/inc/import.php").read_text()
    assert text.index("transition_post_status") < text.index("page_on_front") and "site_publish" in text
    assert '"blockGap": false' in (tmp_path / "wp/theme.json").read_text()


def test_everything_appears_for_a_real_visitor(tmp_path):
    from app import browser
    from app.gates import run as gates
    from app.sir import Section
    site = demo.site()
    site.pages[0].sections.insert(1, Section(id="sp", type="split", tone="tint", content={"title": "A picture", "body": "Some words about it.", "image": next(iter(site.assets)), "flip": True}))

    async def go():
        out = tmp_path / "b"
        await static.build(site, out)
        with gates.Server(out, static.security_headers(site)) as server:
            good = await gates.gate_seen(server, ["/"])
        css = (out / "site.css").read_text()
        (out / "site.css").write_text(css + "@media (prefers-reduced-motion:no-preference){.js [data-reveal=mask]{clip-path:inset(0 0 100% 0)!important}}")
        with gates.Server(out, static.security_headers(site)) as server:
            broken = await gates.gate_seen(server, ["/"])
        await browser.close()
        return good, broken
    good, broken = asyncio.run(go())
    assert good["status"] == "pass", good["failures"]
    assert any(f["rule"] == "never-appears" for f in broken["failures"])


def test_growing_grapes_is_not_selling_alcohol():
    assert "alcohol or tobacco" not in legal.regulated("watering plans for wine-grape growers") and "alcohol or tobacco" in legal.regulated("a wine shop")
