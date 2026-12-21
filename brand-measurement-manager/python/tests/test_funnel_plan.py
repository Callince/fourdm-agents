"""Media-plan import (.csv / .xlsx, and the Performance Campaign Manager's export) and the demo plan."""
import os
import tempfile
import unittest

from bmm import funnelfill as F


class Numbers(unittest.TestCase):
    def test_parse_number(self):
        self.assertEqual(F.parse_number("12,50,000"), 1250000)
        self.assertEqual(F.parse_number("1.2M"), 1200000)
        self.assertEqual(F.parse_number("5 lakh"), 500000)
        self.assertEqual(F.parse_number("2.5 crores"), 25000000)
        self.assertEqual(F.parse_number("45k"), 45000)
        self.assertEqual(F.parse_number("₹3,00,000"), 300000)
        self.assertEqual(F.parse_number("Rs. 900"), 900)
        self.assertIsNone(F.parse_number("about a million"))
        self.assertIsNone(F.parse_number(None))

    def test_platform(self):
        self.assertEqual(F.norm_platform("Instagram Reels"), "meta")
        self.assertEqual(F.norm_platform("YouTube"), "google_ads")
        self.assertEqual(F.norm_platform("All"), "")
        self.assertEqual(F.norm_platform("Hoardings"), "")


class Import(unittest.TestCase):
    def test_csv(self):
        fd, path = tempfile.mkstemp(suffix=".csv")
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write("Plan for Q3,,,,,\n")
            fh.write("Name,Stage,Platform,Available audience,Planned reach,Budget,Campaign contains\n")
            fh.write("Urban commuters,TOFU,Meta,\"52,00,000\",30 lakh,750000,\n")
            fh.write("Site visitors,Retargeting,All,58k,,₹2,\n")
            fh.write("Searchers,Conversion,Google Ads,,6L,900000,Search_Brand; Search_NonBrand\n")
            fh.write("Total,,,,,1650002,\n")
        out = F.parse_plan({"path": path, "filename": "plan.csv"})
        os.remove(path)
        self.assertEqual(out["source"], "table")
        a, b, c = out["segments"]
        self.assertEqual((a["name"], a["funnel_stage"], a["platform"], a["available_size"], a["planned_reach"], a["planned_budget"]), ("Urban commuters", "awareness", "meta", 5200000, 3000000, 750000))
        self.assertEqual(a["size_basis"], "estimated")
        self.assertEqual(a["match"], {"platforms": ["meta"], "funnel_stages": ["awareness"]})
        self.assertEqual(b["platform"], "")
        self.assertEqual(b["match"], {"audience_types": ["retargeting"]})
        self.assertIsNone(c["available_size"])
        self.assertEqual(c["size_basis"], "assumed")
        self.assertEqual(c["match"]["campaign_like"], ["Search_Brand", "Search_NonBrand"])
        self.assertTrue(any("no available audience" in w for w in out["warnings"]))

    def test_media_plan_export_xlsx(self):
        import openpyxl
        wb = openpyxl.Workbook()
        wb.active.title = "Summary"
        wb.active.append(["Platform", "Line items", "Budget"])
        ws = wb.create_sheet("Media plan")
        ws.append(["#", "Platform", "Medium / placement", "Campaign", "Campaign type", "Funnel stage", "Audience", "Targeting", "Geography", "Communication narrative", "Formats", "Bidding", "Budget", "Share",
                   "KPI", "KPI target", "Line objective", "Est. impressions", "Est. clicks", "Est. leads", "CPM", "CPC", "CPL", "Retargeting", "Funnel outcome", "Rationale"])
        ws.append([1, "Meta", "Instagram Reels", "VM_TOFU", "Video", "Awareness", "Broad 18–34", "Five cities", "IN", "Range", "Video", "CPM", 500000, 0.4, "Reach", "", "", 8000000, 30000, 0, 60, 16, None, "No", "", "x"])
        ws.append([2, "Google", "Search", "VM_Search", "Search", "Conversion", "In-market searchers", "Keywords", "IN", "Price", "RSA", "tCPA", 700000, 0.6, "Leads", "", "", 900000, 40000, 1500, None, 17, 466, "No", "", "y"])
        ws.append([3, "Meta", "Feed", "VM_RTG", "Lead form", "Conversion", "Site visitors 30d", "Retargeting list", "IN", "Offer", "Image", "CPL", 100000, 0.1, "Leads", "", "", 300000, 9000, 300, None, 11, 333, "Yes", "", "z"])
        fd, path = tempfile.mkstemp(suffix=".xlsx")
        os.close(fd)
        wb.save(path)
        out = F.parse_plan({"path": path, "filename": "Voltra media plan.xlsx"})
        os.remove(path)
        self.assertEqual(out["source"], "media_plan_export")
        self.assertEqual(out["sheet"], "Media plan")
        self.assertEqual(len(out["segments"]), 3)
        a, b, c = out["segments"]
        self.assertEqual(a["name"], "Meta · Awareness · Broad 18–34")
        self.assertEqual((a["platform"], a["funnel_stage"], a["planned_budget"]), ("meta", "awareness", 500000))
        self.assertIsNone(a["available_size"])
        self.assertIsNone(a["planned_reach"])                 # impressions are never read as reach
        self.assertIn("8,000,000 impressions", a["notes"])
        self.assertEqual(a["match"]["audience_types"], ["broad"])
        self.assertEqual(b["platform"], "google_ads")
        self.assertEqual(c["match"], {"platforms": ["meta"], "audience_types": ["retargeting"]})
        self.assertIn("no audience sizes", out["warnings"][0])

    def test_no_header(self):
        fd, path = tempfile.mkstemp(suffix=".csv")
        with os.fdopen(fd, "w") as fh:
            fh.write("a,b,c\n1,2,3\n")
        with self.assertRaises(ValueError):
            F.parse_plan({"path": path})
        os.remove(path)


class Demo(unittest.TestCase):
    def test_plan(self):
        segs = F.demo_plan()["segments"]
        self.assertTrue(6 <= len(segs) <= 9)
        self.assertEqual(F.demo_plan()["segments"], segs)                       # deterministic
        self.assertEqual(sum(1 for s in segs if s["available_size"] is None), 1)
        self.assertEqual(set(s["funnel_stage"] for s in segs), set(F.STAGES))
        self.assertEqual([s["sort"] for s in segs], list(range(len(segs))))


if __name__ == "__main__":
    unittest.main()
