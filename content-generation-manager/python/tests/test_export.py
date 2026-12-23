# -*- coding: utf-8 -*-
"""Export package: every file is written to a temporary folder and opened again to check what is inside."""
import os
import shutil
import tempfile
import unittest
import zipfile

from cgm.export import COMMANDS, export_docx, export_html, export_md_docx, export_xlsx, export_zip, md_plain, parse_blocks, parse_inline

BLOG_MD = """# How long to brew Assam tea

Four minutes is right for most **second-flush** Assam. Our grower, [Mr. Baruah](https://example.com/baruah), brews his for *five*.

## What changes the time

- Leaf size: broken leaf brews faster
- Water at `95 C` or hotter
  - Soft water needs less time
- Whether you add milk

1. Warm the pot.
2. Add 2 g of leaf per cup.
3. Pour and wait.

| Tea | Minutes | Milk |
|-----|---------|------|
| Assam | 4 | yes |
| Darjeeling | 3 | no |

> Bitter tea is nearly always over-brewed tea.

### A second list

1. Taste at three minutes.
2. Taste again at four.
"""

OUTPUTS = [
    {"idx": 1, "label": "Blog 1", "title": "How long to brew Assam tea", "text_md": BLOG_MD, "words": 96,
     "meta": {"meta_title": "How Long to Brew Assam Tea: 4 Minutes, and Why", "meta_description": "Second-flush Assam needs four minutes at 95 C. What changes the time, and how to fix a bitter cup.",
              "slug": "how-long-brew-assam-tea", "h1": "How long to brew Assam tea",
              "faqs": [{"q": "Can I brew Assam twice?", "a": "Yes, but the second cup is **weaker**; add a minute."}, {"q": "Does milk go in first?", "a": "No. Pour the tea, then the milk."}],
              "alt_texts": [{"image": "pot.jpg", "alt": "A brown teapot beside a 250 g tin of Assam"}], "author_note": "Checked with the grower"},
     "scores": {"overall": 91, "parts": {"human": 97, "seo": 88, "voice": None}}},
    {"idx": 2, "label": "Instagram 1", "title": "Second flush is back", "text_md": "The second-flush Assam is back as of this morning. 120 tins.\n\nBrew it four minutes.",
     "meta": {"platform": "Instagram", "format": "Carousel", "scheduled_date": "2027-01-12", "hook": "120 tins. That's it.", "cta": "Order before Friday",
              "hashtags": ["assamtea", "#looseleaf"], "visual_direction": "Tin on a steel counter, morning light"},
     "scores": {"overall": 84, "parts": {"human": 96}}},
    {"idx": 3, "label": "LinkedIn 1", "title": "Why we raised the price", "text_md": "=We put the price up by forty rupees.\n\nHere is where the money went.",
     "meta": {"platform": "LinkedIn", "format": "Text post", "scheduled_date": "2027-01-05", "hook": "Forty rupees more."}},
]


class Parser(unittest.TestCase):
    def test_blocks(self):
        blocks = parse_blocks(BLOG_MD)
        kinds = [b["t"] for b in blocks]
        self.assertEqual(kinds.count("h"), 3)
        self.assertEqual(kinds.count("li"), 9)
        self.assertEqual(kinds.count("table"), 1)
        self.assertEqual(kinds.count("quote"), 1)
        table = [b for b in blocks if b["t"] == "table"][0]
        self.assertTrue(table["header"])
        self.assertEqual(len(table["rows"]), 3)
        nested = [b for b in blocks if b["t"] == "li" and b["depth"] == 1]
        self.assertEqual(len(nested), 1)
        self.assertEqual([b["num"] for b in blocks if b["t"] == "li" and b["ordered"]], [1, 2, 3, 1, 2])

    def test_inline(self):
        runs = parse_inline("Four **bold and *both*** words, a [link to **us**](https://example.com/a?b=1) and `code`, plus https://example.org/x.")
        self.assertEqual("".join(r["text"] for r in runs), "Four bold and both words, a link to us and code, plus https://example.org/x.")
        both = [r for r in runs if r["text"] == "both"][0]
        self.assertTrue(both["bold"] and both["italic"])
        link = [r for r in runs if r["url"] == "https://example.com/a?b=1"]
        self.assertEqual([r["text"] for r in link], ["link to ", "us"])
        self.assertTrue(link[1]["bold"])
        self.assertTrue([r for r in runs if r["text"] == "code"][0]["code"])
        self.assertEqual([r for r in runs if r["text"] == "https://example.org/x"][0]["url"], "https://example.org/x")
        self.assertEqual(parse_inline("snake_case_name and 2 * 3 * 4")[0]["text"], "snake_case_name and 2 * 3 * 4")

    def test_plain(self):
        plain = md_plain(BLOG_MD)
        self.assertIn("How long to brew Assam tea", plain)
        self.assertIn(u"• Leaf size: broken leaf brews faster", plain)
        self.assertIn("2. Add 2 g of leaf per cup.", plain)
        self.assertIn("Assam | 4 | yes", plain)
        self.assertNotIn("**", plain)
        self.assertNotIn("](", plain)


class Files(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="cgm-export-")

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def test_docx(self):
        import docx
        path = os.path.join(self.dir, "sub", "pack.docx")
        r = export_docx({"path": path, "title": "January content pack", "brand": "Levista", "subtitle": "Blogs and social posts", "outputs": OUTPUTS,
                         "include_meta": True, "include_scores": True})
        self.assertEqual(sorted(r), ["bytes", "outputs", "path"])
        self.assertEqual((r["path"], r["outputs"]), (path, 3))
        self.assertEqual(r["bytes"], os.path.getsize(path))
        self.assertGreater(r["bytes"], 5000)
        d = docx.Document(path)
        paras = [(p.style.name, p.text) for p in d.paragraphs]
        texts = [t for _, t in paras]
        self.assertEqual(paras[0], ("Normal", "LEVISTA"))
        self.assertIn(("Title", "January content pack"), paras)
        self.assertIn("Blogs and social posts", texts)
        self.assertTrue(any("3 outputs" in t for t in texts))
        h1 = [t for s, t in paras if s == "Heading 1"]
        self.assertEqual(h1, ["How long to brew Assam tea", "Second flush is back", "Why we raised the price"])   # the body's own H1 is not repeated
        self.assertIn(("Heading 2", "What changes the time"), paras)
        self.assertIn(("Heading 3", "A second list"), paras)
        self.assertIn(("Heading 2", "FAQs"), paras)
        self.assertIn(("Heading 2", "Image alt texts"), paras)
        self.assertIn(("List Bullet", "Leaf size: broken leaf brews faster"), paras)
        self.assertIn(("List Bullet 2", "Soft water needs less time"), paras)
        numbered = [t for _, t in paras if t[:2] in ("1.", "2.", "3.")]
        self.assertEqual(numbered, ["1.\tWarm the pot.", "2.\tAdd 2 g of leaf per cup.", "3.\tPour and wait.", "1.\tTaste at three minutes.", "2.\tTaste again at four."])
        self.assertIn("Can I brew Assam twice?", texts)
        self.assertIn("Yes, but the second cup is weaker; add a minute.", texts)
        self.assertTrue(any(t.startswith("BLOG 1") and "96 WORDS" in t for t in texts))
        # bold and italic survive as run formatting, not as asterisks
        intro = [p for p in d.paragraphs if p.text.startswith("Four minutes is right")][0]
        self.assertNotIn("*", intro.text)
        self.assertTrue([r for r in intro.runs if r.text == "second-flush"][0].bold)
        self.assertTrue([r for r in intro.runs if r.text == "five"][0].italic)
        # the link is a real hyperlink
        xml = intro._p.xml
        self.assertIn("w:hyperlink", xml)
        self.assertIn("Mr. Baruah", xml)
        rels = [rel.target_ref for rel in d.part.rels.values() if rel.reltype.endswith("/hyperlink")]
        self.assertEqual(rels, ["https://example.com/baruah"])
        # tables: metadata, scores, the markdown table, alt texts, then the two social outputs' metadata and scores
        tables = [[[c.text for c in row.cells] for row in t.rows] for t in d.tables]
        meta = tables[0]
        self.assertEqual(meta[0][0], "Meta title")
        self.assertIn("(46 characters)", meta[0][1])
        self.assertIn(["URL slug", "how-long-brew-assam-tea"], meta)
        self.assertIn(["Author note", "Checked with the grower"], meta)
        self.assertEqual(tables[1], [["Score", "Value"], ["Overall", "91"], ["Human", "97"], ["Seo", "88"], ["Voice", "not applicable"]])
        self.assertEqual(tables[2], [["Tea", "Minutes", "Milk"], ["Assam", "4", "yes"], ["Darjeeling", "3", "no"]])
        self.assertEqual(tables[3], [["Image", "Alt text"], ["pot.jpg", "A brown teapot beside a 250 g tin of Assam"]])
        self.assertIn(["Hashtags", "#assamtea #looseleaf"], tables[4])
        self.assertIn(["Scheduled date", "2027-01-12"], tables[4])
        self.assertEqual(d.element.xml.count('w:br w:type="page"'), 3)       # each output starts on a new page

    def test_docx_without_meta_or_scores(self):
        import docx
        path = os.path.join(self.dir, "plain.docx")
        export_docx({"path": path, "title": "Pack", "brand": "Levista", "outputs": OUTPUTS[:1], "include_meta": False})
        d = docx.Document(path)
        tables = [[[c.text for c in row.cells] for row in t.rows] for t in d.tables]
        self.assertEqual([t[0] for t in tables], [["Tea", "Minutes", "Milk"], ["Image", "Alt text"]])
        with self.assertRaises(ValueError):
            export_docx({"path": path, "title": "x", "brand": "y", "outputs": []})
        with self.assertRaises(ValueError):
            export_docx({"title": "x", "brand": "y", "outputs": OUTPUTS})

    def test_md_docx(self):
        import docx
        path = os.path.join(self.dir, "report.docx")
        r = export_md_docx({"path": path, "title": "Style report", "brand": "Levista", "sections": [
            {"heading": "Voice", "markdown": "The brand writes in **short** sentences.\n\n## Numbers\n\n- Mean sentence: 13 words\n- Contractions: 2.1 per 100 words"},
            {"heading": "Competitors", "markdown": "| Site | Words |\n|---|---|\n| A | 900 |\n\nSee [the map](https://example.com/map)."}]})
        self.assertEqual(r["path"], path)
        self.assertEqual(r["bytes"], os.path.getsize(path))
        d = docx.Document(path)
        paras = [(p.style.name, p.text) for p in d.paragraphs]
        self.assertIn(("Title", "Style report"), paras)
        self.assertEqual([t for s, t in paras if s == "Heading 1"], ["Voice", "Competitors"])
        self.assertIn(("Heading 2", "Numbers"), paras)
        self.assertIn(("List Bullet", "Mean sentence: 13 words"), paras)
        self.assertEqual([[c.text for c in row.cells] for row in d.tables[0].rows], [["Site", "Words"], ["A", "900"]])
        self.assertIn("the map", d.element.xml)

    def test_xlsx_calendar(self):
        import openpyxl
        path = os.path.join(self.dir, "calendar.xlsx")
        r = export_xlsx({"path": path, "kind": "calendar", "brand": "Levista", "outputs": OUTPUTS})
        self.assertEqual((r["path"], r["rows"]), (path, 3))
        self.assertEqual(r["bytes"], os.path.getsize(path))
        wb = openpyxl.load_workbook(path)
        self.assertEqual(wb.sheetnames, ["Content", "Calendar"])
        ws = wb["Content"]
        header = [c.value for c in ws[1]]
        self.assertEqual(header, ["#", "Label", "Title", "Words", "Platform", "Format", "Scheduled date", "Hook", "Body", "Hashtags", "CTA", "Meta title",
                                  "Meta description", "Slug", "Overall score", "Human score"])
        self.assertEqual(ws.max_row, 4)
        row = dict(zip(header, [c.value for c in ws[2]]))
        self.assertEqual((row["#"], row["Label"], row["Words"], row["Slug"], row["Overall score"], row["Human score"]), (1, "Blog 1", 96, "how-long-brew-assam-tea", 91, 97))
        self.assertIn(u"• Leaf size: broken leaf brews faster", row["Body"])
        self.assertNotIn("**", row["Body"])
        row2 = dict(zip(header, [c.value for c in ws[3]]))
        self.assertEqual((row2["Platform"], row2["Format"], row2["Scheduled date"], row2["Hashtags"], row2["CTA"]),
                         ("Instagram", "Carousel", "2027-01-12", "#assamtea #looseleaf", "Order before Friday"))
        self.assertEqual(row2["Words"], 15)                     # counted when the output does not carry a word count
        row3 = dict(zip(header, [c.value for c in ws[4]]))
        self.assertIsNone(row3["Overall score"])
        self.assertTrue(row3["Body"].startswith("=We put the price up"))
        self.assertEqual(ws.cell(row=4, column=9).data_type, "s")          # text beginning with "=" stays text
        self.assertTrue(ws["A1"].font.bold)
        self.assertEqual(ws.freeze_panes, "A2")
        self.assertTrue(ws.cell(row=2, column=9).alignment.wrap_text)
        self.assertGreater(ws.column_dimensions["I"].width, 50)
        cal = wb["Calendar"]
        self.assertEqual([c.value for c in cal[1]][:5], ["Date", "Platform", "Format", "Label", "Title"])
        dates = [cal.cell(row=i, column=1).value for i in range(2, 5)]
        self.assertEqual(dates, ["2027-01-05", "2027-01-12", "not scheduled"])
        self.assertEqual(cal.cell(row=2, column=4).value, "LinkedIn 1")

    def test_xlsx_meta(self):
        import openpyxl
        path = os.path.join(self.dir, "meta.xlsx")
        r = export_xlsx({"path": path, "kind": "meta", "brand": "Levista", "outputs": OUTPUTS[:1]})
        self.assertEqual(r["rows"], 1)
        wb = openpyxl.load_workbook(path)
        self.assertEqual(wb.sheetnames, ["Content", "Metadata"])
        ws = wb["Metadata"]
        self.assertEqual([c.value for c in ws[1]], ["Page", "Meta title", "Title length", "Meta description", "Description length", "H1", "Slug", "Alt texts"])
        vals = [c.value for c in ws[2]]
        self.assertEqual(vals[0], "Blog 1")
        self.assertEqual(vals[2], len(OUTPUTS[0]["meta"]["meta_title"]))
        self.assertEqual(vals[4], len(OUTPUTS[0]["meta"]["meta_description"]))
        self.assertEqual(vals[5], "How long to brew Assam tea")
        self.assertEqual(vals[7], "pot.jpg: A brown teapot beside a 250 g tin of Assam")
        plain = export_xlsx({"path": os.path.join(self.dir, "blog.xlsx"), "kind": "blog", "brand": "Levista", "outputs": OUTPUTS})
        self.assertEqual(openpyxl.load_workbook(plain["path"]).sheetnames, ["Content"])

    def test_zip(self):
        docx_path = os.path.join(self.dir, "a.docx")
        export_docx({"path": docx_path, "title": "Pack", "brand": "Levista", "outputs": OUTPUTS[:1]})
        path = os.path.join(self.dir, "out", "pack.zip")
        r = export_zip({"path": path, "files": [{"name": "blog-1.md", "text": BLOG_MD}, {"name": "docs/pack.docx", "path": docx_path},
                                                {"name": "blog-1.md", "text": "second file, same name"}, {"name": "notes/ünïcode.txt", "text": u"₹460 for the tin ☕"}]})
        self.assertEqual((r["path"], r["files"]), (path, 4))
        self.assertEqual(r["bytes"], os.path.getsize(path))
        with zipfile.ZipFile(path) as z:
            self.assertIsNone(z.testzip())
            self.assertEqual(z.namelist(), ["blog-1.md", "docs/pack.docx", "blog-1-2.md", "notes/ünïcode.txt"])
            self.assertEqual(z.read("blog-1.md").decode("utf-8"), BLOG_MD)
            self.assertEqual(z.read("notes/ünïcode.txt").decode("utf-8"), u"₹460 for the tin ☕")
            with open(docx_path, "rb") as fh:
                self.assertEqual(z.read("docs/pack.docx"), fh.read())
        for bad in [{"name": "../evil.txt", "text": "x"}, {"name": "", "text": "x"}, {"name": "a.txt"}, {"name": "b.docx", "path": os.path.join(self.dir, "missing.docx")}]:
            with self.assertRaises(ValueError):
                export_zip({"path": os.path.join(self.dir, "bad.zip"), "files": [bad]})
        with self.assertRaises(ValueError):
            export_zip({"path": path, "files": []})


class Html(unittest.TestCase):
    def test_document(self):
        from xml.dom import minidom
        r = export_html({"text_md": BLOG_MD + "\n\nTea & <biscuits> at 4 > 3.\n\n```\nif a < b:\n    pass\n```\n\n![A brown teapot](pot.jpg)"})
        html = r["html"]
        self.assertTrue(html.startswith("<!DOCTYPE html>"))
        self.assertIn("<title>How long to brew Assam tea</title>", html)
        self.assertEqual(html.count("<h1>"), 1)
        self.assertIn("<h2>What changes the time</h2>", html)
        self.assertIn("<strong>second-flush</strong>", html)
        self.assertIn("<em>five</em>", html)
        self.assertIn('<a href="https://example.com/baruah">Mr. Baruah</a>', html)
        self.assertIn("<code>95 C</code>", html)
        self.assertIn("<ul>\n<li>Leaf size: broken leaf brews faster</li>\n<li>Water at <code>95 C</code> or hotter\n<ul>\n<li>Soft water needs less time</li></ul></li>", html)
        self.assertEqual(html.count("<ol>"), 2)
        self.assertIn("<thead><tr><th>Tea</th><th>Minutes</th><th>Milk</th></tr></thead>", html)
        self.assertIn("<td>Darjeeling</td><td>3</td><td>no</td>", html)
        self.assertIn("<blockquote><p>Bitter tea is nearly always over-brewed tea.</p></blockquote>", html)
        self.assertIn("Tea &amp; &lt;biscuits&gt; at 4 &gt; 3.", html)
        self.assertIn("<pre><code>if a &lt; b:\n    pass</code></pre>", html)
        self.assertIn("[Image: A brown teapot]", html)
        self.assertNotIn("**", html)
        self.assertNotIn("style=", html)                     # one small stylesheet in the head, no inline styles
        self.assertEqual(html.count("<style>"), 1)
        for tag in ["html", "head", "body", "main", "article", "ul", "ol", "li", "table", "p"]:
            self.assertEqual(html.count("<" + tag + ">") + html.count("<" + tag + " "), html.count("</" + tag + ">"), tag)
        # well-formed: an XML parser accepts it once the two void elements are closed
        xml = html.replace("<!DOCTYPE html>", "").replace('<meta charset="utf-8">', '<meta charset="utf-8"/>') \
                  .replace('<meta name="viewport" content="width=device-width, initial-scale=1">', "")
        minidom.parseString(xml.encode("utf-8"))

    def test_title_and_safety(self):
        r = export_html({"text_md": "Just a paragraph with a [bad link](javascript:alert(1)).", "title": "Notes & <things>"})
        self.assertIn("<title>Notes &amp; &lt;things&gt;</title>", r["html"])
        self.assertIn("<h1>Notes &amp; &lt;things&gt;</h1>", r["html"])
        self.assertNotIn("javascript:", r["html"])
        self.assertIn("<title>Document</title>", export_html({"text_md": "No heading here."})["html"])
        with self.assertRaises(ValueError):
            export_html({})
        self.assertEqual(sorted(COMMANDS), ["export_docx", "export_html", "export_md_docx", "export_xlsx", "export_zip"])


if __name__ == "__main__":
    unittest.main()
