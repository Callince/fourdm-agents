// Lead intelligence end-to-end test. Run on a COPY of the template DB:
//   AUDIENCE_DATA_DIR=<copy> node --conditions=react-server --import tsx scripts/leads-test.mts
import assert from "node:assert/strict";
import { sys, tx } from "@/server/db";
import { scoreLead } from "@/server/leads/qualify";
import { createLead } from "@/server/leads/intake";
import { slaSweep, tick } from "@/server/leads/jobs";
import { recordOutcome, retrainModel } from "@/server/leads/outcomes";
import { boardLeads, dealerLeaderboard, dealerList, leadDetail, leadStats } from "@/server/leads/queries";
import { LeadOpError, updateLead } from "@/server/leads/ops";

if (!process.env.AUDIENCE_DATA_DIR || process.env.AUDIENCE_DATA_DIR.endsWith("apdata-template")) throw new Error("Point AUDIENCE_DATA_DIR at a copy of the template DB");
const t0 = Date.now();
const lap = (s: string) => console.log(`\n── ${s}  (+${((Date.now() - t0) / 1000).toFixed(1)}s)`);
const [{ id: T }] = await sys<{ id: string }>(`select id from tenants order by created_at limit 1`);

lap("1. rules-score every demo lead");
const ids = await sys<{ id: string }>(`select id from leads where tenant_id = $1 order by created_at`, [T]);
for (const { id } of ids) await scoreLead(T, id, { allowLLM: false });
const dist = await sys(
  `select l.score_band band, count(*)::int n, count(o.lead_id)::int outcomes, count(*) filter (where o.converted)::int won,
          round(avg(case when o.converted then 1.0 when o.lead_id is not null then 0.0 end), 3)::float won_rate,
          round(avg(l.explicit_score)::numeric, 1)::float avg_explicit, round(avg(l.implicit_score)::numeric, 1)::float avg_implicit
     from leads l left join deal_outcomes o on o.lead_id = l.id where l.tenant_id = $1
    group by 1 order by case l.score_band when 'hot' then 0 when 'warm' then 1 when 'cool' then 2 else 3 end`,
  [T],
);
console.table(dist);
assert.equal((await sys(`select count(*)::int n from leads where tenant_id = $1 and combined_score is null`, [T]))[0].n, 0, "every lead scored");

lap("2. first-time converter baseline");
const firsts = await sys<{ implicit_score: number; sessions: number }>(
  `select implicit_score::float, (implicit_signals->'raw'->>'sessions')::int sessions from leads where tenant_id = $1 and (implicit_signals->'raw'->>'sessions')::int <= 1`,
  [T],
);
console.log(`leads with ≤1 pre-conversion session: ${firsts.length}; min implicit = ${Math.min(...firsts.map((f) => f.implicit_score))}`);
assert.ok(firsts.every((f) => f.implicit_score >= 50), "first-timers never below neutral");

lap("3. createLead end-to-end (no history, WhatsApp) → baseline 50 + routing");
const wa = await createLead(T, { phone: "98450 12345", name: "Test Walkin", city: "Bengaluru", region: "Karnataka", productInterest: "Voltra S1 Pro", message: "Want a test ride this weekend, budget 1.5 lakh", source: "whatsapp", consentLeadFollowup: true });
console.log(wa);
const waRow = (await sys<{ implicit_score: number; phone: string; status: string; sla_due_at: Date; dealer_city: string }>(
  `select l.implicit_score::float, l.phone, l.status, l.sla_due_at, d.city dealer_city from leads l left join dealers d on d.id = l.dealer_id where l.id = $1`, [wa.id]))[0];
console.log(waRow);
assert.equal(waRow.implicit_score, 50, "no history → neutral 50");
assert.equal(waRow.phone, "+919845012345", "E.164 with +91");
assert.equal(waRow.status, "assigned");
assert.equal(waRow.dealer_city, "Bengaluru", "city match");
assert.ok(wa.dealerName);

lap("3b. createLead with a researched visitor's cookie (implicit from rollups)");
const [vis] = await sys<{ anon_id: string; geo_city: string; geo_region: string; sessions: number }>(
  `select anon_id, geo_city, geo_region, sessions from visitor_features where tenant_id = $1 and lead_id is null and sessions >= 4 and high_intent_actions >= 2 order by engagement_score desc limit 1`, [T]);
const web = await createLead(T, { anonId: vis.anon_id, phone: "+91 99000 11122", email: "Riya.K@Example.com", name: "Riya K", city: vis.geo_city, region: vis.geo_region, productInterest: "Voltra X3", message: "Need EMI options, planning to buy before Diwali", source: "web_form", consentLeadFollowup: true, utm: { utm_source: "google" } });
const webRow = (await sys<{ implicit_score: number; explicit_score: number; email: string; implicit_signals: { raw: { sessions: number } } }>(`select implicit_score::float, explicit_score::float, email, implicit_signals from leads where id = $1`, [web.id]))[0];
console.log(web, { explicit: webRow.explicit_score, implicit: webRow.implicit_score, sessions: webRow.implicit_signals.raw.sessions, email: webRow.email });
assert.equal(webRow.email, "riya.k@example.com");
assert.ok(webRow.implicit_signals.raw.sessions >= 4 && webRow.implicit_score > 50, "researched visitor scores above neutral");

lap("3c. repeat enquiry within 7 days → bump, not a duplicate");
const rep = await createLead(T, { phone: "9845012345", message: "Also want to know about exchange", source: "ivr" });
assert.equal(rep.id, wa.id, "same lead");
assert.equal(rep.repeat, true);
const repRow = (await sys<{ repeat_count: number; n: number }>(`select repeat_count, (select count(*)::int from lead_events where lead_id = $1 and kind = 'repeat_enquiry') n from leads where id = $1`, [wa.id]))[0];
assert.equal(repRow.repeat_count, 1);
assert.equal(repRow.n, 1);
console.log("repeat ok", repRow);

lap("3d. no follow-up consent → parked in 'new'");
const nc = await createLead(T, { email: "noconsent@example.com", city: "Pune", source: "web_form", consentLeadFollowup: false });
const ncRow = (await sys<{ status: string; routing_flag: string; dealer_id: string | null }>(`select status, routing_flag, dealer_id from leads where id = $1`, [nc.id]))[0];
console.log(nc, ncRow);
assert.equal(ncRow.status, "new");
assert.equal(ncRow.routing_flag, "no_consent");
assert.equal(ncRow.dealer_id, null);
await assert.rejects(() => createLead(T, { phone: "12", source: "web_form" }), /phone/i);

lap("4. SLA sweep escalation on a faked overdue lead");
const firstDealer = (await sys<{ dealer_id: string }>(`select dealer_id from leads where id = $1`, [wa.id]))[0].dealer_id;
await sys(`update leads set sla_due_at = now() - interval '10 minutes', assigned_at = now() - interval '40 minutes' where id = $1`, [wa.id]);
// keep the rest of the demo's overdue backlog out of this assertion
const r1 = await tick(T, "minute");
console.log("tick 1:", r1);
const e1 = (await sys<{ escalation_level: number; dealer_id: string; sla_due_at: Date; status: string }>(`select escalation_level, dealer_id, sla_due_at, status from leads where id = $1`, [wa.id]))[0];
console.log(e1);
assert.equal(e1.escalation_level, 1);
assert.notEqual(e1.dealer_id, firstDealer, "reassigned to the next-best dealer");
assert.ok(new Date(e1.sla_due_at) > new Date(), "fresh SLA clock");
const a1 = await sys(`select severity, title, dedupe_key from alerts where tenant_id = $1 and dedupe_key = $2`, [T, `sla:${wa.id}:1`]);
assert.equal(a1.length, 1);
await sys(`update leads set sla_due_at = now() - interval '5 minutes' where id = $1`, [wa.id]);
const r2 = await tick(T, "minute");
console.log("tick 2:", r2);
const e2 = (await sys<{ escalation_level: number }>(`select escalation_level from leads where id = $1`, [wa.id]))[0];
assert.equal(e2.escalation_level, 2);
const a2 = await sys<{ severity: string }>(`select severity from alerts where tenant_id = $1 and dedupe_key = $2`, [T, `sla:${wa.id}:2`]);
assert.equal(a2[0]?.severity, "critical");
const r3 = await slaSweep(T);
assert.equal(r3.escalated1 + r3.escalated2, 0, "idempotent: nothing left to escalate");
console.log("events:", (await sys<{ kind: string }>(`select kind from lead_events where lead_id = $1 order by id`, [wa.id])).map((e) => e.kind).join(" → "));

lap("5. read models");
const board = await tx([T], (q) => boardLeads(q, T, {}));
const detail = await tx([T], (q) => leadDetail(q, T, web.id, { mask: true }));
const stats = await tx([T], (q) => leadStats(q, T));
const lb = await tx([T], (q) => dealerLeaderboard(q, T, 30));
console.log(`board ${board.length} cards; detail sessions ${detail!.engagement.sessions.length} (pre ${detail!.engagement.sessions.filter((s) => s.beforeEnquiry).length}), masked phone ${detail!.phone}`);
console.log("stats:", { ...stats, daily: `${stats.daily.length} days` });
console.table((lb as Record<string, unknown>[]).slice(0, 6).map((d) => ({ name: d.name, assigned: d.assigned, slaRate: d.slaRate, med: d.medianResponseMins, conv: d.conversionRate, esc: d.escalations })));

lap("5b. operator moves (PATCH logic)");
const dl = await tx([T], (q) => dealerList(q, T));
assert.ok(dl.length >= 20, "dealer list");
const [assignedLead] = await sys<{ id: string }>(`select id from leads where tenant_id = $1 and status = 'assigned' and first_contact_at is null and id <> $2 limit 1`, [T, wa.id]);
const moved = await tx([T], (q) => updateLead(q, T, assignedLead.id, { status: "contacted", note: "Called, wants Saturday slot" }, "ops@test")) as { status: string; firstContactAt: Date | null };
assert.equal(moved.status, "contacted");
assert.ok(moved.firstContactAt, "first move to contacted stamps first_contact_at");
await assert.rejects(() => tx([T], (q) => updateLead(q, T, assignedLead.id, { status: "won" }, "ops@test")), LeadOpError);
const other = dl.find((d) => (d as { active: boolean }).active && (d as { id: string }).id !== (moved as unknown as { dealerId: string }).dealerId) as { id: string; name: string };
const re = await tx([T], (q) => updateLead(q, T, assignedLead.id, { dealerId: other.id }, "ops@test")) as { dealerName: string; status: string };
assert.equal(re.dealerName, other.name);
assert.equal(re.status, "contacted", "reassigning keeps the stage");
const [wonLead] = await sys<{ id: string }>(`select l.id from leads l join deal_outcomes o on o.lead_id = l.id where l.tenant_id = $1 and l.status = 'won' limit 1`, [T]);
await tx([T], (q) => updateLead(q, T, wonLead.id, { status: "negotiation" }, "ops@test"));
assert.equal((await sys(`select count(*)::int n from deal_outcomes where lead_id = $1`, [wonLead.id]))[0].n, 0, "reopen removes the outcome");
await recordOutcome(T, wonLead.id, { converted: true, priceBand: "₹1.5L+" }, "ops@test");
console.log("moves ok:", (await sys<{ kind: string }>(`select kind from lead_events where lead_id = $1 order by id`, [assignedLead.id])).map((e) => e.kind).join(" → "));

lap("6. outcome + retrain");
const out = await recordOutcome(T, web.id, { converted: true, priceBand: "₹1.2–1.5L" }, "test@local");
console.log("outcome:", out);
const model = await retrainModel(T, "test");
console.log({ trained: model.trained, version: model.version, outcomes: model.outcomes });
console.log("metrics:", { auc: model.metrics?.auc, baselineAuc: model.metrics?.baselineAuc, explicitAuc: model.metrics?.explicitAuc, implicitAuc: model.metrics?.implicitAuc, holdout: model.metrics?.holdout, train: model.metrics?.train });
console.table(model.metrics?.calibration);
console.log("blend:", model.weights?.blend, "\nexplicit:", model.weights?.explicit, "vague", model.weights?.vaguePenalty, "\nimplicit:", model.weights?.implicit);
assert.ok(model.trained && (model.metrics?.auc ?? 0) > 0.5, "retrained model beats chance on the holdout");

console.log(`\nALL LEAD TESTS PASSED in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
process.exit(0);
