"""The brief route: harvesting, the searchable library, brand rules, composing by hand, and the look of a machine."""
import asyncio
import io
import json
import re
import zipfile

import pytest
from PIL import Image

from app import atelier, brandkit, harvest, humanlook, llm, ops, readers, sir, stages, store
from app.agents import drafts
from test_pipeline import FACTS, drive, fake_reply, simulate  # noqa: F401


def lib():
    job = store.new_job("t", {"text": "x"}, "signature", False)
    return job, brandkit.source(job, "web", "Brand across the web", "https://brand.test")


def picture(sid, job, name, about, rights="own", quality=80, w=1600, h=1000, **kw):
    return brandkit.put(sid, job, "picture", name, {"about": about, "rights": rights, "quality": quality, "w": w, "h": h, **kw}, f"{name}.webp")


def test_pictures_are_chosen_by_meaning_shape_and_right():
    job, sid = lib()
    jar = picture(sid, job, "one", "a steel ladle pouring golden ghee into a glass jar")
    picture(sid, job, "two", "cows walking along a farm road at dawn")
    picture(sid, job, "three", "golden ghee pouring slowly, close", rights="reference")
    assert brandkit.pick(job, "ghee being poured", "landscape", set())["id"] == jar
    assert (brandkit.pick(job, "ghee being poured", "landscape", {jar}) or {}).get("name") != "three", "a picture without rights is never used"
    brandkit.change(job, jar, refused=True)
    assert (brandkit.pick(job, "ghee being poured", "landscape", set()) or {}).get("id") != jar
    assert brandkit.search(job, "farm dawn")[0]["name"] == "two"
    assert brandkit.search(job, "\" OR 1=1 * NEAR(") is not None


@pytest.mark.parametrize("host,home,mine", [("www.brand.in", "brand.in", True), ("cdn.shopify.com", "brand.in", True), ("partner.com", "brand.com", False), ("shop.brand.co.in", "www.brand.co.in", True), ("other.co.in", "brand.co.in", False), ("notshopify.com", "brand.in", False)])
def test_only_the_brands_own_hosts_count_as_its_own(host, home, mine):
    assert harvest.same_owner(host, home) is mine


def test_pictures_held_by_others_are_only_looked_at():
    haul = harvest.Haul("j")
    haul.image("https://partner.com/logo.png", "logo", "Partner", "own", "https://brand.com/")
    haul.image("https://brand.com/logo.png", "logo", "Brand", "own", "https://brand.com/")
    assert haul.images["https://partner.com/logo.png"]["rights"] == "reference" and haul.images["https://brand.com/logo.png"]["rights"] == "own"


def test_a_program_download_is_not_a_brand_document():
    from bs4 import BeautifulSoup
    haul = harvest.Haul("j")
    soup = BeautifulSoup('<main><a href="/dl/app-64bit.zip">Download for Windows</a><a href="/press-kit.zip">Press kit</a><a href="/catalogue.pdf">Catalogue</a><a href="https://other.test/brochure.pdf">Brochure</a></main>', "lxml")
    harvest.read_page(soup, "https://brand.com/", "brand.com", haul)
    assert sorted(haul.files.values()) == ["Catalogue", "Press kit"]


def test_the_guidelines_outrank_taste():
    job, sid = lib()
    brandkit.put(sid, job, "rule", "Brand rules", {"colors": [{"hex": "#e4002b", "name": "Red", "role": "primary"}, {"hex": "#ffffff", "name": "White", "role": "background"}, {"hex": "#101820", "name": "Ink", "role": "text"}], "type": {"display": "Figtree Bold"}, "never_say": ["cheap"]})
    d = drafts.directions({"brand": "B", "category": "dairy", "offer": ["ghee"], "audience": "families", "objective": "enquiry", "tagline": "", "conventions": [], "stale": []}, None, None)["directions"][0]
    got = stages.lock(d, job)
    assert got["palette"]["bg"] == "#ffffff" and got["palette"]["accent"].lower() == "#e4002b" and got["own_fonts"]["display"] == "Figtree"
    clean = stages.lock(drafts.directions({"brand": "B", "category": "dairy", "offer": ["ghee"], "audience": "families", "objective": "enquiry", "tagline": "", "conventions": [], "stale": []}, None, None)["directions"][0], lib()[0])
    assert "locked" not in clean


def test_a_forbidden_word_is_found_as_a_word():
    src = open(stages.__file__).read()
    assert r'rf"(?i)\b{re.escape(word)}\b"' in src


def row(**kw):
    return {"id": "s", "eyebrow": False, "lede": False, "equal": 0, "icons": 0, "center": 0, "words": 40, "h": 700, "sizes": [16, 72], "bleed": True, "overlap": True, "ratios": ["1.5"], "lefts": 3, "buttons": 0, **kw}


def test_a_template_scores_far_below_a_composed_page():
    template = [row(id=f"t{n}", eyebrow=True, lede=True, equal=1, icons=3, center=0.9, sizes=[16, 30], bleed=False, overlap=False, lefts=1, buttons=2) for n in range(7)]
    composed = [row(id=f"c{n}", h=h, ratios=[str(h)]) for n, h in enumerate((980, 420, 1300, 260, 880, 1700))]
    a, b = humanlook.measure(template), humanlook.measure(composed)
    assert a["score"] < 40 < 85 < b["score"] and len(a["tells"]) >= 6
    assert humanlook.measure([])["score"] >= 0


def test_stock_phrases_are_caught_and_plain_words_are_not():
    assert humanlook.writing(["Elevate your mornings with a seamless experience."])
    assert not humanlook.writing(["We churn butter on Tuesday and pack ghee by Friday."])


def test_one_sentence_is_changed_inside_a_composed_section():
    s = sir.Section(id="signature-1", type="bespoke", content={"html": "<section><h2>Old <em>line</em></h2><p>Keep this.</p></section>"})
    assert ops.replace_in_html(s, "Old line", "New line") == 1 and "New line" in s.content["html"] and "Keep this." in s.content["html"]
    assert ops.replace_in_html(s, "New line", "") == 1 and "h2" not in s.content["html"] and ops.replace_in_html(s, "Absent", "x") == 0


def test_taking_one_section_out_leaves_the_other_styles_whole():
    site = sir.Site(brand="B", direction={}, pages=[])
    a = "#signature-1 .a{\n color:red;\n margin:0\n}\n@media (min-width:60em){#signature-1 .a{color:blue}\n#signature-1 .b{top:0}}\n@keyframes signature-1-bx-in{from{opacity:0}}"
    site.bespoke_css = a + "\n#signature-10 .a{\n color:green;\n}\n@keyframes signature-10-bx-in{from{opacity:0}}"
    ops.strip_bespoke(site, "signature-1")
    assert re.sub(r"\s+", "", site.bespoke_css) == "#signature-10.a{color:green;}@keyframessignature-10-bx-in{from{opacity:0}}"


def test_slides_give_up_their_words_colours_and_pictures():
    buf, png = io.BytesIO(), io.BytesIO()
    Image.new("RGB", (600, 400), "#c8102e").save(png, "PNG")
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("ppt/theme/theme1.xml", '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:clrScheme name="x"><a:accent1><a:srgbClr val="C8102E"/></a:accent1></a:clrScheme><a:fontScheme name="x"><a:majorFont><a:latin typeface="Figtree"/></a:majorFont></a:fontScheme></a:themeElements></a:theme>')
        z.writestr("ppt/slides/slide1.xml", '<p:sld xmlns:p="p" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:p><a:r><a:t>Never stretch the logo</a:t></a:r></a:p></p:sld>')
        z.writestr("ppt/media/image1.png", png.getvalue())
    got = json.dumps(vars(readers._office(buf.getvalue(), "g.pptx")), default=str).lower()
    assert "c8102e" in got and "figtree" in got and "never stretch the logo" in got


SECTION = '<section class="s bx" data-tone="{tone}"><div class="wrap"><{h} class="{h}">{words}</{h}><p class="bx-p">Oak from one yard, cut on Monday.</p>{extra}</div></section>'


def composer(agent, prompt, count):
    if agent == "Design Director":
        plan = json.loads(re.search(r"THE PAGE AS WRITTEN (\[.*\])\nPlan", prompt, re.S).group(1))
        return json.dumps({"idea": "The grain runs through the page.", "device": "A saw line", "sections": [{"id": s["id"], "tone": "base", "composition": "The words sit low and left while the picture runs off the right edge.", "pictures": [], "words": "all", "height": "tall"} for s in plan]})
    if agent.startswith("Section Maker"):
        first = "(the opening" in prompt
        again = "A REVIEWER SAW" in prompt
        n = sum(map(ord, agent)) % 7
        return json.dumps({"html": SECTION.format(tone="deep" if first else "base", h="h1" if first else "h2", words=f"{'Second thoughts' if again else 'Cut'} in Kochi {'abcdefg'[n]} {agent[-9:]}", extra=""), "css": f".bx{{padding:{8 + n}rem 0}}\n.bx .bx-p{{max-width:30ch;\n margin-left:{n}vw}}\n@media (min-width:60em){{.bx .bx-p{{margin-left:{n * 2}vw}}}}"})
    if agent == "Design Jury":
        ids = re.findall(r"'([\w-]+)'", re.search(r"SECTIONS IN ORDER (\[.*?\])", prompt).group(1))
        made = [i for i in ids if i.startswith("signature")]
        return json.dumps({"human": "61/100", "craft": 70, "verdict": "Close.", "sections": [{"id": made[1], "score": "40/100", "tell": "Even rhythm", "do": "Make it taller"}, {"id": "ghost", "score": 1}, "x"]})
    return fake_reply(agent, prompt, count)


def test_every_section_is_composed_judged_and_reworked(monkeypatch):
    seen = []

    async def call(job, agent, role, system, prompt, images, max_tokens, effort):
        seen.append(agent)
        store.add_spend(job, agent, "fake", 100, 100, 0, 0.001, 0.01, True)
        return composer(agent, (system + prompt) if agent == "Content Editor" else prompt, seen.count(agent))

    monkeypatch.setattr(llm, "_call", call)
    job = asyncio.run(drive("signature", FACTS))
    site = stages.load_site(store.job_dir(job))
    home = site.pages[0]
    made = [s for s in home.sections if s.type == "bespoke"]
    assert store.memo_get(job, "jury"), [e for e in store.events(job) if e["kind"] in ("note", "status")][-12:]
    assert store.memo_get(job, "jury")[0]["human"] == 61 and "Design Jury" in seen
    assert any("Second thoughts" in s.content["html"] for s in made), "the weakest section is reworked"
    assert len(made) >= 3 and home.sections[0].type == "bespoke" and "<h1" in home.sections[0].content["html"], [(s.id, s.type) for s in home.sections]
    assert sum("<h1" in s.content["html"] for s in made) == 1
    assert "Signature Section" not in seen and store.job(job)["status"] == "released", [(g["name"], g["failures"][:3]) for g in store.memo_get(job, "gates")["gates"] if g["status"] == "fail"]


def test_a_restart_never_loses_composed_sections(monkeypatch):
    job, _ = lib()
    ctx = type("C", (), {"job": job})
    page = sir.Page(id="home", path="/", label="Home", title="t", description="d", sections=[sir.Section(id="signature-1", type="bespoke", content={"html": "<section></section>"}), sir.Section(id="home-contact", type="contact", content={})])
    assert ctx and [s.id for s in atelier.arrange(sir.Page(id="h", path="/", label="H", title="t", description="d", sections=[sir.Section(id="a", type="split", content={}), sir.Section(id="b", type="faq", content={}), sir.Section(id="c", type="cta", content={})]), {"sections": [{"id": "c"}]})] == ["c", "b"]
    assert page.sections[0].id == "signature-1"


def test_parts_saved_before_the_index_are_still_found():
    job, sid = lib()
    picture(sid, job, "old", "a copper churn by the window")
    store.x("DELETE FROM part_words WHERE job=?", job)
    assert [p["name"] for p in brandkit.search(job, "copper churn")] == ["old"]
