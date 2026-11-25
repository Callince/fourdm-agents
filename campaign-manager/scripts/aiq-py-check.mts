// Quick check of the AIQ Python engines on the synthetic demo rows (no database).
import { buildDemoRows } from "@/server/pastdata/demo";
import { runPy } from "@/server/py";
const rows = buildDemoRows().map((r: Record<string, unknown>) => ({ date: r.date, platform: r.platform, medium: r.medium, campaign: r.campaign, objective: r.campaign_objective, adset: r.adset, audience: r.audience, spend: r.spend, impressions: r.impressions, clicks: r.clicks, leads: r.leads, conversions: r.conversions, revenue: r.revenue }));
console.log("rows", rows.length);
const a = await runPy<Record<string, unknown>>("aiq_analyze", { rows });
console.log(JSON.stringify({ window: a.window, totals: a.totals, trend: a.cpl_trend, el: (a.spend_elasticity as unknown[])?.slice(0, 2), conc: a.concentration, noLeads: (a.spend_with_no_leads as { share_of_spend: number }).share_of_spend }, null, 1).slice(0, 1500));
const t0 = Date.now();
const m = await runPy<Record<string, any>>("aiq_model", { rows, budget_s: Number(process.env.B ?? 90), weeks: 13, plan: [{ campaign_name: "Lead forms", platform: "Meta", medium: "Lead forms (Instant Forms)", budget: 564600, cpl: 336, est_leads: 1680 }, { campaign_name: "Search", platform: "Google", medium: "Search", budget: 442200, cpl: 450, est_leads: 983 }, { campaign_name: "CTV", platform: "Programmatic", medium: "CTV / OTT", budget: 115200 }] }, { timeoutMs: 400000, onLog: (l) => console.log("  py:", l) });
console.log((Date.now() - t0) / 1000, "s", m.status, m.campaign_weeks, m.weeks);
for (const k of ["reg", "clf"]) console.log(k, JSON.stringify({ algo: m[k]?.algorithm, feats: m[k]?.features, cv: m[k]?.cv_accuracy, holdout: m[k]?.holdout_accuracy, base: m[k]?.baseline_accuracy, status: m[k]?.status, r2: m[k]?.r2, tot: m[k]?.total_error, rounds: m[k]?.rounds?.map((r: any) => [r.round, r.best, +r.best_cv.toFixed(3)]), imp: m[k]?.importance?.slice(0, 4), why: m[k]?.why_below_target }));
console.log(JSON.stringify(m.plan_predictions, null, 0).slice(0, 900));
process.exit(0);
