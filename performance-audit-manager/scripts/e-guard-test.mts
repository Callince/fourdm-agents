// Unit test of the number guard — no database.   node --conditions=react-server --import tsx scripts/e-guard-test.mts
import { guardText, guardedOr, cellMap } from "@/server/qa/guard";

let failed = 0;
const eq = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
};

export const CELLS = cellMap([
  { cell_id: "S6.cpa.meta|bofu", display: "₹1,240" },
  { cell_id: "S6.cpa_change.meta|bofu", display: "32%" },
  { cell_id: "S6.cpm_pts.meta|bofu", display: "21" },
  { cell_id: "S5.mei.account", display: "0.84" },
  { cell_id: "S8.spend.ather", display: "₹18,00,000–₹26,00,000" },
  { cell_id: "S9.freq.cap", display: "3.5x" },
  { cell_id: "S9.test.n", display: "3,841" },
  { cell_id: "S9.test.days", display: "24 days" },
  { cell_id: "S5.learning", display: "9 of 14 ad sets" },
  { cell_id: "S9.delta", display: "-4.2%" },
]);
const figs = (t: string, o = {}) => guardText(t, CELLS, o).problems.map((p) => p.figure);

// tokens
eq("fills tokens", guardText("CPA was {{S6.cpa.meta|bofu}}, up {{ S6.cpa_change.meta|bofu }}.", CELLS).text, "CPA was ₹1,240, up 32%.");
eq("token text passes", guardText("CPA was {{S6.cpa.meta|bofu}}, up {{S6.cpa_change.meta|bofu}}, of which CPM explains {{S6.cpm_pts.meta|bofu}} points.", CELLS).ok, true);
eq("unknown token", guardText("CPA was {{S6.cpa.nope}}.", CELLS).problems.map((p) => p.kind), ["unknown_token"]);
eq("unknown token text", guardText("CPA was {{S6.cpa.nope}}.", CELLS).text, "CPA was [figure not available].");
eq("used ids", guardText("{{S5.mei.account}} and {{S5.mei.account}}", CELLS).used, ["S5.mei.account"]);
// bare figures that are registered displays
eq("registered displays typed bare", figs("CPA was ₹1,240, up 32%; MEI 0.84; cap 3.5x; needs 3,841 per arm over 24 days; change -4.2%."), []);
eq("Rs and + forms", figs("CPA was Rs 1,240, up +32%."), []);
eq("composite display", figs("Ather spent ₹18,00,000–₹26,00,000 (modelled); 9 of 14 ad sets left learning."), []);
// bare figures that are NOT registered
eq("wrong currency amount", figs("CPA was ₹1,250."), ["₹1,250"]);
eq("wrong percentage", figs("CTR fell 33% in the window."), ["33%"]);
eq("wrong plain number", figs("The account ran 47 ad sets."), ["47"]);
eq("wrong decimal", figs("MEI of 0.85 is fine."), ["0.85"]);
eq("wrong multiple and lakh", figs("ROAS 4.1x on ₹12 lakh."), ["4.1x", "₹12 lakh"]);
eq("number inside a registered one is not excused", figs("It cost ₹1,2400."), ["₹1,2400"]);
eq("unit matters", figs("Up 21% on last month."), ["21%"]);
// allowed without a cell
eq("dates and years", figs("From 2026-05-01 to 31 October 2026; in May 2026 and on Nov 12, 2026; since 2025; 1–15 June."), []);
eq("ordinals and list numbering", figs("1. The 2nd flight\n2) The 14th week\n- (3) third"), []);
eq("stage codes and identifiers", figs("S5 and S10 read GA4; VM_BOFU_Leads_TestRide_LAL-1pc_BLR, VM_Display_RTG_30d_IN and IN-5Cities; the S2-Launch video; top3; a 30-day window."), []);
eq("small counts in prose", figs("3 campaigns across 2 platforms and 12 ad sets, 0 errors."), []);
eq("a short span of days is a count", figs("Hold for 7 days, then review after 3 days."), []);
eq("a longer span is a figure", figs("Rules older than 90 days are stale."), ["90 days"]);
eq("13 is a figure", figs("13 campaigns were checked."), ["13"]);
eq("small number with a unit is a figure", figs("CTR rose 5% and 3x."), ["5%", "3x"]);
eq("allow list", figs("Campaign VM 2024 Push 45 did well.", { allow: ["VM 2024 Push 45"] }), []);
eq("urls", figs("See https://example.com/a/2024/123456 for the rule."), []);
eq("table rows skipped on request", figs("| Campaign | Spend |\n| --- | --- |\n| A | ₹99,999 |\nProse 77 here.", { skipTables: true }), ["77"]);
eq("table rows checked by default", figs("| A | ₹99,999 |").length, 1);
eq("sentence reported", guardText("Fine here. CPA was ₹1,250 last month. Fine again.", CELLS).problems[0]?.sentence, "CPA was ₹1,250 last month.");
// guardedOr
eq("guardedOr keeps a clean model field", guardedOr("The CPA of {{S6.cpa.meta|bofu}} is the best in the account.", "fallback {{S5.mei.account}}", CELLS).from, "model");
const bad = guardedOr("The CPA of ₹999 is the best in the account by far.", "MEI was {{S5.mei.account}}.", CELLS);
eq("guardedOr falls back on a bare figure", [bad.from, bad.text, bad.problems.length], ["template", "MEI was 0.84.", 1]);

console.log(failed ? `\n${failed} guard case(s) FAILED` : "\nguard: all cases passed");
process.exit(failed ? 1 : 0);
