"""The Shopify store: theme, catalogue, and the whole run."""
import asyncio
import csv
import io
import json
import re

import demo
import pytest

from app import catalogue, stages, store
from app.adapters import ADAPTERS, liquid, shopify, static
from app.gates import shopify as gate
from test_pipeline import FACTS, drive, simulate  # noqa: F401


@pytest.fixture(scope="module")
def theme(tmp_path_factory):
    root = tmp_path_factory.mktemp("shop")
    site = demo.site()

    async def go():
        await static.build(site, root / "b")
        await ADAPTERS["shopify"].export(site, root / "b", root / "t")
    (root / "t").mkdir()
    asyncio.run(go())
    return site, root / "b", root / "t"


def test_the_theme_is_complete_and_inside_shopifys_limits(theme):
    _, _, t = theme
    assert shopify.problems(t) == []
    for f in ("layout/theme.liquid", "layout/password.liquid", "config/settings_schema.json", "config/settings_data.json", "locales/en.default.json", "templates/gift_card.liquid", "sections/header-group.json", "sections/footer-group.json",
              *(f"templates/{n}.json" for n in ("index", "product", "collection", "list-collections", "cart", "search", "page", "page.contact", "blog", "article", "404", "password"))):
        assert (t / f).exists(), f
    text = "\n".join(f.read_text() for f in t.rglob("*.liquid"))
    assert "%" + "LOOK%" not in text and not re.search(r"%[A-Z]{3,}%", text)
    assert not list((t / "assets").glob("*/*")), "theme assets live in one folder"
    product = (t / "sections/main-product.liquid").read_text()
    for need in ("payment_button", "payment_terms", "@app", "unit_price" if False else "price", "selling_plan", "swatch", "Recipient email", "complementary"):
        assert need in product, need


def test_shopifys_own_checker_finds_no_errors(theme):
    rows = asyncio.run(gate.theme_check(theme[2]))
    assert not [r for r in rows if r["level"] == "error"], rows[:5]


def test_shopifys_own_checker_really_runs(theme, tmp_path):
    import shutil
    shutil.copytree(theme[2], tmp_path / "t")
    f = tmp_path / "t/sections/main-page.liquid"
    f.write_text(f.read_text().replace("{{ page.content }}", "{{ page.content }}{% render 'nothing-here' %}"))
    assert any(r["level"] == "error" for r in asyncio.run(gate.theme_check(tmp_path / "t")))


def test_every_template_draws_with_no_missing_words(theme, tmp_path):
    site, _, t = theme
    pages = gate.draw(t, tmp_path, site)
    assert {"/", "/products/p1/", "/cart/", "/collections/all/", "/search/", "/missing/", "/password/"} <= set(pages)
    for f in tmp_path.rglob("*.html"):
        text = f.read_text()
        assert "MISSING:" not in text, f
        assert not re.search(r"\{\{|\{%", re.sub(r"<script.*?</script>", "", text, flags=re.S)), f
    product = (tmp_path / "products/p1/index.html").read_text()
    assert "Net quantity" in product and "500 g" in product and "Country of origin" in product
    assert "Net quantity" not in (tmp_path / "products/p2/index.html").read_text(), "a legal line shows only when it is filled in"
    assert "Sold out" in (tmp_path / "products/p3/index.html").read_text()


def test_the_approved_words_survive(theme, tmp_path):
    site, build, t = theme
    gate.draw(t, tmp_path, site)
    home = (build / "index.html").read_text()
    assert gate.same_words(home, (tmp_path / "index.html").read_text()) == []
    assert gate.same_words(home, "<main></main>"), "lost words are noticed"


def test_copy_can_never_run_as_code(tmp_path):
    from app.sir import Section
    site = demo.site()
    site.pages[0].sections.insert(1, Section(id="signature-1", type="bespoke", content={"html": '<section class="s bx" id="signature-1" data-tone="base"><h2>{{ shop.secret }} and {% assign x = 1 %}</h2><p data-x="{{ bad }}">Plain words</p><a class="btn" href="/range/">Go there</a></section>'}))

    async def go():
        await static.build(site, tmp_path / "b")
        (tmp_path / "t").mkdir()
        await ADAPTERS["shopify"].export(site, tmp_path / "b", tmp_path / "t")
    asyncio.run(go())
    text = (tmp_path / "t/sections/signature-1.liquid").read_text()
    markup, schema = text.split("{% schema %}")
    assert "shop.secret" not in markup and "{{ bad }}" not in markup and "section.settings.text_1" in markup
    assert json.loads(schema.split("{% endschema %}")[0])["settings"][0]["default"].startswith("{{ shop.secret }}")  # a setting is text, Shopify never evaluates it
    assert 'href="/pages/range"' in markup
    gate.draw(tmp_path / "t", tmp_path / "d", site)
    assert "{{ shop.secret }}" in (tmp_path / "d/index.html").read_text()


@pytest.mark.parametrize("before,after", [
    (".s[data-tone=base] + .s[data-tone=base]:not(.s-marquee)", ".shopify-section:has(> .s[data-tone=base]) + .shopify-section > .s[data-tone=base]:not(.s-marquee)"),
    ("main > .s:first-child", "main > .shopify-section:first-child > .s"),
    ("[data-divider=curve] .s:is([data-tone=deep]):not(:first-child):not(.s-marquee)", "[data-divider=curve] .shopify-section:not(:first-child) > .s:is([data-tone=deep]):not(.s-marquee)"),
    (".tiles:has(> :nth-child(4):last-child) > :nth-child(4)", ".tiles:has(> :nth-child(4):last-child) > :nth-child(4)"), (".s-cards .grid", ".s-cards .grid"), (".site-head", ".site-head")])
def test_rules_about_neighbours_look_through_the_wrapper(before, after):
    assert shopify.wrapped(before) == after


def test_the_minifier_keeps_descendants():
    assert static.minify(".form :is(input, textarea) { color: red }") == ".form *:is(input,textarea){color:red}"
    assert static.minify(".btn:is(.a, .b) { color: red }") == ".btn:is(.a,.b){color:red}" and "hover 1s" in static.minify(".x { transition: hover 1s }")


def test_addresses_become_shopify_addresses():
    site = demo.site()
    from app.sir import Section
    site.pages[1].id, site.pages[1].path = "shop", "/shop/"
    assert shopify.url(site, "/shop/") == "/pages/shop", "a designed shop page stays as designed"
    site.pages[1].sections.append(Section(id="shelf", type="products", content={"title": "All", "items": []}))
    assert shopify.url(site, "/") == "/" and shopify.url(site, "/shop/#all") == "/collections/all#all" and shopify.url(site, "/about/") == "/pages/about" and shopify.url(site, "https://x.test/") == "https://x.test/"
    assert shopify.plan(site)["menus"][0]["items"][0] == {"title": site.pages[1].label, "type": "CATALOG"}


def test_every_library_section_compiles():
    from app import library
    for name, spec in library.SECTIONS.items():
        if not spec.get("internal"):
            text = liquid.section_file(name, ["check"])
            schema = json.loads(text.split("{% schema %}")[1].split("{% endschema %}")[0])
            assert len(schema["name"]) <= 25 and not any(s.get("default") == "" for s in schema["settings"])


SHOPIFY = "Handle,Title,Body (HTML),Vendor,Option1 Name,Option1 Value,Variant SKU,Variant Price,Variant Compare At Price,Image Src\nghee,Cow Ghee,<p>Good<script>x()</script></p>,Brand,Size,250 ml,G1,320,350,https://b.test/a.jpg\nghee,,,,,500 ml,G2,610.50,,https://b.test/b.jpg\n"


def test_a_shopify_file_comes_back_whole_and_as_drafts():
    got = catalogue.read(SHOPIFY.encode(), "p.csv")
    assert len(got) == 1 and [v["price"] for v in got[0]["variants"]] == ["320", "610.50"] and len(got[0]["images"]) == 2
    rows = list(csv.DictReader(io.StringIO(catalogue.shopify_csv(got))))
    assert len(rows) == 2 and rows[0]["Status"] == "draft" and rows[0]["Published"] == "FALSE" and "script" not in rows[0]["Body (HTML)"] and rows[1]["Option1 Value"] == "500 ml" and rows[1]["Handle"] == "ghee"


def test_a_plain_list_works_and_prices_are_never_guessed():
    got = catalogue.read("Product Name;MRP;Price;Net Weight;FSSAI\nHoney;₹ 1,250.00;1,100;500 g;123\nJaggery;;ask us;;\n=HYPERLINK(1);;5;;\n".encode(), "list.csv")
    assert got[0]["variants"][0]["price"] == "1100" and got[0]["variants"][0]["was"] == "1250.00" and got[0]["law"] == {"net_quantity": "500 g", "fssai_licence": "123"}
    assert got[1]["variants"][0]["price"] == ""
    assert "'=HYPERLINK" in catalogue.shopify_csv(got) and "123" in catalogue.law_csv(got[:1])


@pytest.mark.parametrize("data", [b"", b"a,b\n", b"price,weight\n1,2\n"])
def test_a_file_without_products_is_refused_with_a_reason(data):
    with pytest.raises(catalogue.BadList):
        catalogue.read(data, "x.csv")


def test_a_spreadsheet_is_read():
    from openpyxl import Workbook
    book = Workbook()
    for row in (["Name", "Selling Price", "Size"], ["Butter", 210, "500 g"]):
        book.active.append(row)
    out = io.BytesIO()
    book.save(out)
    assert catalogue.read(out.getvalue(), "x.xlsx")[0]["variants"][0] | {} == {"o1": "500 g", "o2": "", "sku": "", "price": "210", "was": "", "grams": "", "barcode": ""}


def test_a_store_runs_from_brief_to_theme():
    job = asyncio.run(drive("express", {**FACTS, "platform": "shopify", "catalogue": {"files": [], "keep": [], "rights": False}}))
    failed = [(g["name"], [f["msg"] for f in g["failures"][:4]]) for g in (store.memo_get(job, "gates") or {"gates": []})["gates"] if g["status"] == "fail"]
    assert store.job(job)["status"] == "released", (store.job(job)["status"], failed, [e for e in store.events(job) if e["kind"] == "status"][-1:])
    site = stages.load_site(store.job_dir(job))
    assert any(p.path == "/shop/" for p in site.pages) and any(s.type == "products" for s in site.pages[0].sections)
    assert "Shopify" in next(p for p in site.pages if p.id == "privacy").sections[1].content["body"]
    assert next(g for g in store.memo_get(job, "gates")["gates"] if g["gate"] == "shopify")["status"] == "pass"
    folder = store.job_dir(job)
    made = asyncio.run(stages.deliver(job, folder, site, next((folder / "builds").glob("*")), "shopify"))
    import zipfile
    names = zipfile.ZipFile(made).namelist()
    assert "theme-upload.zip" in names and "store-setup/setup.mjs" in names and "store-setup/plan.json" in names and "site/layout/theme.liquid" in names
    inner = zipfile.ZipFile(folder / "export/shopify/theme-upload.zip").namelist()
    assert "layout/theme.liquid" in inner, "Shopify wants the folders at the top of the file"
