// "What the numbers say" — the ranked action plan. `node agents/plan.test.js`
// ponytail: asserts only. Each case is a shape seen on a real account.
const assert = require('assert');
const { actionPlan } = require('./metrics');

const camp = (campaign, objective, spend, outcome, extra = {}) =>
  ({ campaign, objective, spend, outcome, cpl: outcome ? spend / outcome : null, link_clicks: 0, impressions: 0, ...extra });
const snap = (o = {}) => ({
  budget: o.budget || {},
  paid: o.paid || [],
  site: o.site || null,
  search: o.search || null, leads: o.leads || null, targets: o.targets || [],
  provenance: o.provenance || [], platform_compare: o.platform_compare || null
});
const meta = (campaigns) => {
  const spend = campaigns.reduce((a, c) => a + c.spend, 0), outcome = campaigns.reduce((a, c) => a + c.outcome, 0);
  return { platform: 'facebook', total: { spend, outcome, cpl: outcome ? spend / outcome : null }, campaigns };
};
const gads = (campaigns) => ({ ...meta(campaigns), platform: 'google_ads' });
const find = (plan, re) => plan.find(i => re.test(i.headline));

// Wagg n Dine, 1–16 Sep, as measured.
const wagg = snap({
  budget: { planned: 250000, spent: 51810.85, utilisation_pct: 20.72, elapsed_days: 16, window_days: 16, pacing_pct: 20.72 },
  paid: [
    meta([camp('WnD-Traffic-Sep-2026', 'LINK_CLICKS', 15582.38, 6, { link_clicks: 14318 }),
          camp('WnD-IF-Leads-Sep-26', 'OUTCOME_LEADS', 12437.14, 306),
          camp('WnD-IF-OA-Leads-Sep-26', 'OUTCOME_LEADS', 3161.91, 20)]),
    gads([camp('WT-Display-WnD-Sep-2026', '', 11725.19, 2),
          camp('BA-Waggndine-Youtube-Sep-2026', '', 7247.97, 0, { impressions: 121302 }),
          camp('Leads-Search-WND-Sep-2026', '', 1656.26, 2)])
  ]
});
let plan = actionPlan(wagg);

// Budget: the unspent money, and that the window has closed.
const budget = find(plan, /never spent/);
assert.ok(budget, 'an under-spent, closed window must surface');
assert.strictEqual(Math.round(budget.stake), 198189, 'stake is planned minus spent');

// Platform gap: named, sized, and its projection labelled an estimate.
const gap = find(plan, /more per outcome/);
assert.match(gap.headline, /Google Ads costs 55× more per outcome than Meta Ads/);
assert.match(gap.impact.basis, /^ESTIMATE/, 'a projection must say it is an estimate');
assert.strictEqual(gap.impact.value, Math.round(20629.42 / (31181.43 / 332)));

// A traffic campaign is never called a failed lead campaign.
assert.ok(!plan.some(i => /lead campaigns produced no outcome/.test(i.headline) && /WnD-Traffic/.test(i.evidence)),
  'traffic campaigns are judged on clicks, not leads');
// YouTube brand awareness is reported on its own terms, not as waste.
const aware = find(plan, /awareness \/ video/);
assert.strictEqual(aware.severity, 'info', 'awareness spend is context, not a high-severity problem');
assert.match(aware.evidence, /BA-Waggndine-Youtube/);

// The campaign carrying the account is surfaced as an opportunity.
const best = find(plan, /delivers \d+% of Meta Ads results/);
assert.match(best.headline, /WnD-IF-Leads-Sep-26 delivers 92% of Meta Ads results on 40% of its spend/);
assert.strictEqual(best.severity, 'opportunity');

// Ranking: every high item first, largest stake first; then opportunities; then info.
const sev = plan.map(i => i.severity);
assert.deepStrictEqual(sev, [...sev].sort((a, b) => ({ high: 0, opportunity: 1, info: 2 })[a] - ({ high: 0, opportunity: 1, info: 2 })[b]));
const highs = plan.filter(i => i.severity === 'high' && i.stake != null).map(i => i.stake);
assert.deepStrictEqual(highs, [...highs].sort((a, b) => b - a), 'high items ordered by money at stake');
assert.deepStrictEqual(plan.map(i => i.rank), plan.map((_, i) => i + 1), 'ranks are 1..n');

// Materiality: ₹360 of dead spend on a large account is not ranked.
plan = actionPlan(snap({ paid: [meta([camp('Big-Leads', 'OUTCOME_LEADS', 3996493, 23688), camp('KEB-Leads-Goa', 'OUTCOME_LEADS', 360, 0)])] }));
assert.ok(!find(plan, /produced no outcome/), 'immaterial dead spend is not surfaced');
// ...but real dead spend is.
plan = actionPlan(snap({ paid: [meta([camp('Good', 'OUTCOME_LEADS', 50000, 500), camp('Dead-Leads', 'OUTCOME_LEADS', 9000, 0)])] }));
assert.match(find(plan, /produced no outcome/).headline, /₹9,000 on Meta Ads lead campaigns produced no outcome/);

// Long evidence lists are capped.
const many = Array.from({ length: 12 }, (_, i) => camp(`Dead-${i}`, 'OUTCOME_LEADS', 2000 + i, 0));
plan = actionPlan(snap({ paid: [meta([camp('Good', 'OUTCOME_LEADS', 50000, 500), ...many])] }));
assert.match(find(plan, /produced no outcome/).evidence, /\+9 more/, 'top three, then a count');

// Uncounted conversions carry a MEASURED figure, not an estimate.
plan = actionPlan(snap({ site: { key_event_gap: 'GA4 reports 0 key events…', conversion_proxy: { value: 208, basis: 'sum of 1 thank-you-page event(s)' },
  conversion_signals: [{ event: 'lead_thankyou_page_form_submit', count: 208 }] } }));
const meas = find(plan, /form completions are not counted/);
assert.match(meas.fix, /lead_thankyou_page_form_submit/, 'the fix names the exact event to mark');
assert.match(meas.impact.basis, /^MEASURED/);

console.log('action plan: all checks passed');
