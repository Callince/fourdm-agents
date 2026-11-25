/**
 * Outcome-capture tests. Run on a COPY of the template DB:
 *   cp -R $TEMPLATE $SCRATCH/outcomes-db
 *   AUDIENCE_DATA_DIR=$SCRATCH/outcomes-db AUDIENCE_PUBLIC_ORIGIN=http://localhost:4960 node --conditions=react-server --import tsx scripts/outcomes-test.mts
 */
import crypto from "node:crypto";
import { NextRequest } from "next/server";
import { sys, tx } from "@/server/db";
import { resetRateLimits } from "@/server/ingest/net";
import {
  consumeNonce, issueNonce, issuePortalToken, listPortalTokens, maskName, portalUpdate, portalView, resolvePortal, revokePortalTokens, PortalError,
} from "@/server/outcomes/portal";
import { ingestOutcomes, listInbox, matchInboxItem, rematchInbox } from "@/server/outcomes/match";
import { coverageCore, coverageReport } from "@/server/outcomes/coverage";
import { coverageAlerts, tick, weeklyReminder } from "@/server/outcomes/jobs";
import { saveOutcomeSettings, getOutcomeSettings, DEFAULT_OUTCOME_SETTINGS } from "@/server/outcomes/settings";
import { dealerReminders } from "@/server/outcomes/reminders";
import * as ingestRoute from "@/app/api/outcomes/ingest/route";
import * as portalGet from "@/app/api/dealer-portal/[token]/route";
import * as portalPost from "@/app/api/dealer-portal/[token]/update/route";

const ORIGIN = process.env.AUDIENCE_PUBLIC_ORIGIN ?? "http://localhost:4960";
let pass = 0, fail = 0;
const ok = (cond: unknown, msg: string, extra?: unknown) => {
  if (cond) { pass++; console.log(`  ✓ ${msg}`); } else { fail++; console.log(`  ✗ ${msg}`, extra ?? ""); }
};
const section = (s: string) => console.log(`\n── ${s}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const T = (await sys<{ id: string; public_key: string; webhook_secret: string }>("select id, public_key, webhook_secret from tenants"))[0];
const tid = T.id;
const dealers = await tx([tid], (q) => q.q<{ id: string; name: string; city: string; region: string | null }>(`select id, name, city, region from dealers where tenant_id = $1 and active order by name`, [tid]));
const [D1, D2, D3] = dealers;
console.log(`tenant ${tid}, dealers ${dealers.length}; D1=${D1.name} D2=${D2.name} D3=${D3.name}`);

// Test fixtures: leads created directly (routing/scoring aren't under test here).
async function mkLead(o: { dealerId: string | null; daysAgo: number; status?: string; phone?: string | null; email?: string | null; name?: string }) {
  return tx([tid], async (q) => {
    const r = await q.one<{ id: string }>(
      `insert into leads (tenant_id, name, phone, email, city, product_interest, source, status, dealer_id, assigned_at, sla_due_at, created_at, updated_at)
       values ($1,$2,$3,$4,'Pune','Voltra X2','web_form',$5,$6, case when $6::uuid is null then null else now() - make_interval(days => $7) end,
               case when $6::uuid is null then null else now() - make_interval(days => $7) + interval '30 minutes' end,
               now() - make_interval(days => $7), now()) returning id`,
      [tid, o.name ?? "Test Person", o.phone ?? null, o.email ?? null, o.status ?? (o.dealerId ? "assigned" : "new"), o.dealerId, o.daysAgo],
    );
    return r!.id;
  });
}
const outcomeOf = (leadId: string) => tx([tid], (q) => q.one<{ converted: boolean; price_band: string | null; lost_reason: string | null; recorded_by: string; delivered_on: string | null; time_to_close_days: number }>(
  `select converted, price_band, lost_reason, recorded_by, delivered_on::text, time_to_close_days::float from deal_outcomes where tenant_id = $1 and lead_id = $2`, [tid, leadId]));
const leadOf = (leadId: string) => tx([tid], (q) => q.one<{ status: string; first_contact_at: Date | null }>(`select status, first_contact_at from leads where tenant_id = $1 and id = $2`, [tid, leadId]));

// ───────────────────────────────────────────────
section("1. Portal tokens: create / verify / expire / rotate / revoke");
const t1 = (await tx([tid], (q) => issuePortalToken(q, tid, D1.id, { ttlDays: 30, actor: "test@x" })))!;
ok(/^dp_[A-Za-z0-9_-]{32}$/.test(t1.token), "token format dp_ + 32 url-safe chars");
const stored = await sys<{ token_hash: string; token_sealed: string }>(`select token_hash, token_sealed from dealer_portal_tokens where id = $1`, [t1.tokenId]);
ok(stored[0].token_hash === crypto.createHash("sha256").update(t1.token).digest("hex") && !stored[0].token_sealed.includes(t1.token), "only sha256 + sealed copy stored (no clear token)");
const ctx1 = await resolvePortal(t1.token);
ok(ctx1.dealerId === D1.id && ctx1.tenantId === tid && ctx1.dealerName === D1.name, "resolves to the right tenant + dealer");
const listed = await tx([tid], (q) => listPortalTokens(q, tid, ORIGIN));
ok(listed.find((d) => d.dealerId === D1.id)?.token?.link === `${ORIGIN}/d/${t1.token}`, "admin list re-derives the link from the sealed token");
const tryResolve = async (tok: string) => { try { await resolvePortal(tok); return "ok"; } catch (e) { return e instanceof PortalError ? e.code : String(e); } };
ok((await tryResolve("dp_" + "A".repeat(32))) === "invalid", "unknown token → invalid");
ok((await tryResolve("garbage")) === "invalid", "malformed token → invalid (no DB hit)");
await sys(`update dealer_portal_tokens set expires_at = now() - interval '1 minute' where id = $1`, [t1.tokenId]);
ok((await tryResolve(t1.token)) === "expired", "expired token → expired");
await sys(`update dealer_portal_tokens set expires_at = now() + interval '30 days' where id = $1`, [t1.tokenId]);
const t1b = (await tx([tid], (q) => issuePortalToken(q, tid, D1.id, { ttlDays: 30, actor: "test@x" })))!;
ok(t1b.rotated && (await tryResolve(t1.token)) === "revoked" && (await tryResolve(t1b.token)) === "ok", "rotate revokes the old link, new one works");
const nRev = await tx([tid], (q) => revokePortalTokens(q, tid, D1.id, "test@x"));
ok(nRev === 1 && (await tryResolve(t1b.token)) === "revoked", "revoke switches the link off");
const tok = (await tx([tid], (q) => issuePortalToken(q, tid, D1.id, { ttlDays: 30, actor: "test@x" })))!.token;
const ctx = await resolvePortal(tok);

section("2. Nonces (CSRF): single-use, token-bound, signed");
const n1 = issueNonce(ctx);
ok(consumeNonce(ctx, n1), "fresh nonce accepted");
ok(!consumeNonce(ctx, n1), "same nonce refused the second time");
ok(!consumeNonce({ ...ctx, tokenId: crypto.randomUUID() }, issueNonce(ctx)), "nonce for another token refused");
ok(!consumeNonce(ctx, issueNonce(ctx).replace(/.$/, (c) => (c === "A" ? "B" : "A"))), "tampered nonce refused");
ok(!consumeNonce(ctx, issueNonce(ctx, Date.now() - 3 * 3600_000)), "expired nonce refused");

section("3. Dealer view: masked, only this dealer's open leads");
const LA = await mkLead({ dealerId: D1.id, daysAgo: 2, name: "Rahul Kumar Sharma", phone: "+919800000001" });
const LB = await mkLead({ dealerId: D1.id, daysAgo: 25, name: "Priya Nair", phone: "+919800000002" });
const LC = await mkLead({ dealerId: D1.id, daysAgo: 30, name: "Arjun", email: "arjun.test@example.com" });
const LX = await mkLead({ dealerId: D2.id, daysAgo: 3, name: "Other Dealer Lead" });
const view = await portalView(ctx);
const vA = view.leads.find((l) => l.id === LA);
ok(vA?.name === "Rahul S." && maskName("Priya") === "Priya", "names masked to first name + last initial");
ok(!JSON.stringify(view).includes("+9198000") && !JSON.stringify(view).includes("@example.com"), "no phone/email in the dealer payload");
ok(!view.leads.some((l) => l.id === LX), "other dealers' leads not visible");
ok(view.leads.find((l) => l.id === LB)?.needsCloseOut === true && vA?.needsCloseOut === false, "needsCloseOut flags leads older than the coverage window");
ok(vA?.sla === "overdue", "SLA status computed (overdue)");
ok(view.priceBands.length === 4 && view.lostReasons.length >= 5 && typeof view.nonce === "string", "chips + nonce returned");

section("4. Dealer updates go through updateLead / recordOutcome");
const r1 = await portalUpdate(ctx, { action: "contacted", leadId: LA });
const la = await leadOf(LA);
ok(r1.changed && la?.status === "contacted" && la.first_contact_at, "Contacted → status contacted, first contact stamped");
const evA = await tx([tid], (q) => q.q<{ kind: string; actor: string }>(`select kind, actor from lead_events where tenant_id = $1 and lead_id = $2 order by id`, [tid, LA]));
ok(evA.some((e) => e.kind === "status" && e.actor === `dealer:${D1.name}`) && evA.some((e) => e.kind === "dealer_portal"), "lead_events: status (actor dealer:<name>) + dealer_portal");
const r1b = await portalUpdate(ctx, { action: "contacted", leadId: LA });
ok(!r1b.changed, "repeating Contacted is a no-op (no status regression)");
const r2 = await portalUpdate(ctx, { action: "visit_scheduled", leadId: LA });
ok(r2.changed && (await leadOf(LA))?.status === "visit_scheduled", "Visit scheduled");
const before = (await sys<{ n: number }>(`select count(*)::int n from deal_outcomes where tenant_id = $1`, [tid]))[0].n;
const r3 = await portalUpdate(ctx, { action: "won", leadId: LB, priceBand: "₹1.2–1.5L", deliveredOn: new Date(Date.now() - 864e5).toISOString().slice(0, 10) });
const oB = await outcomeOf(LB);
ok(oB?.converted && oB.price_band === "₹1.2–1.5L" && oB.recorded_by === `dealer:${D1.name}` && !!oB.delivered_on, "Won → deal_outcomes via recordOutcome, actor dealer:<name>, delivered_on stored", oB);
ok((await leadOf(LB))?.status === "won", "lead status won");
ok("retrain" in r3 && r3.retrain === "scheduled", `recordOutcome feedback loop triggered (${before + 1} outcomes ≥ 30, no model yet → retrain scheduled)`, r3);
const errOf = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return e instanceof PortalError ? e.code : String(e); } };
ok((await errOf(portalUpdate(ctx, { action: "lost", leadId: LC, lostReason: "made up" }))) === "bad_request", "unknown lost reason refused");
ok((await errOf(portalUpdate(ctx, { action: "won", leadId: LC, priceBand: "₹9L" }))) === "bad_request", "unknown price band refused");
ok((await errOf(portalUpdate(ctx, { action: "contacted", leadId: LX }))) === "not_found", "another dealer's lead → not_found");
ok((await errOf(portalUpdate(ctx, { action: "won", leadId: LB, priceBand: "₹1.5L+" }))) === "conflict", "closed lead can't be closed again from the portal");
await portalUpdate(ctx, { action: "lost", leadId: LC, lostReason: "Bought competitor" });
ok((await outcomeOf(LC))?.lost_reason === "Bought competitor", "Lost with reason recorded");
const u = await portalUpdate(ctx, { action: "undo", leadId: LC });
ok(u.changed && !(await outcomeOf(LC)) && (await leadOf(LC))?.status === "assigned", "Undo (own, <15 min) removes the outcome and restores the previous status", u);

// wait for the retrain the dealer's click scheduled
let models: { version: number; trained_on: number; auc: number | null }[] = [];
for (let i = 0; i < 60 && !models.length; i++) {
  await sleep(1000);
  models = await sys(`select version, trained_on, (metrics->>'auc')::float auc from scoring_models where tenant_id = $1 order by version`, [tid]);
}
ok(models.length >= 1, `scoring model retrained after the dealer's outcome (v${models.at(-1)?.version}, trained on ${models.at(-1)?.trained_on}, AUC ${models.at(-1)?.auc})`);

section("5. Portal HTTP: public GET, nonce header, cross-site guard, rate limit");
resetRateLimits();
const P = { params: Promise.resolve({ token: tok }) };
const g1 = await portalGet.GET(new NextRequest(`${ORIGIN}/api/dealer-portal/${tok}`), P);
const g1j = (await g1.json()) as { nonce: string; leads: { id: string }[] };
ok(g1.status === 200 && g1j.leads.length >= 1, "GET 200 with leads");
const bad = await portalGet.GET(new NextRequest(`${ORIGIN}/api/dealer-portal/dp_${"B".repeat(32)}`), { params: Promise.resolve({ token: `dp_${"B".repeat(32)}` }) });
ok(bad.status === 404, "unknown token → 404");
const post = (headers: Record<string, string>, b: unknown) =>
  portalPost.POST(new NextRequest(`${ORIGIN}/api/dealer-portal/${tok}/update`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(b) }), P);
const p0 = await post({}, { action: "contacted", leadId: LC });
const p0j = (await p0.json()) as { error: { code: string; nonce?: string } };
ok(p0.status === 409 && p0j.error.code === "stale_nonce" && !!p0j.error.nonce, "no nonce → 409 stale_nonce with a fresh nonce");
const p1 = await post({ "x-portal-nonce": g1j.nonce, origin: ORIGIN, "sec-fetch-site": "same-origin" }, { action: "contacted", leadId: LC });
const p1j = (await p1.json()) as { ok: boolean; nonce: string; status: string };
ok(p1.status === 200 && p1j.ok && p1j.status === "contacted" && !!p1j.nonce, "valid nonce → 200 + next nonce");
const p2 = await post({ "x-portal-nonce": g1j.nonce }, { action: "visit_scheduled", leadId: LC });
ok(p2.status === 409, "replayed nonce → 409");
const p3 = await post({ "x-portal-nonce": p1j.nonce, origin: "https://evil.example", "sec-fetch-site": "cross-site" }, { action: "visit_scheduled", leadId: LC });
ok(p3.status === 403, "cross-site request → 403");
resetRateLimits();
let limited = 0;
for (let i = 0; i < 70; i++) {
  const r = await portalGet.GET(new NextRequest(`${ORIGIN}/api/dealer-portal/${tok}`, { headers: { "x-forwarded-for": "10.9.9.9" } }), P);
  if (r.status === 429) limited++;
}
ok(limited > 0, `rate limited after the burst (${limited}/70 got 429)`);
resetRateLimits();

section("6. DMS webhook: signature, matching, idempotency, inbox");
const LP = await mkLead({ dealerId: D2.id, daysAgo: 10, phone: "+919811122233", name: "Phone Match" });
await mkLead({ dealerId: D2.id, daysAgo: 40, phone: "+919811122233", name: "Phone Match Old", status: "lost" });
const LE = await mkLead({ dealerId: D2.id, daysAgo: 12, email: "email.match@example.com", name: "Email Match" });
const LI = await mkLead({ dealerId: D3.id, daysAgo: 9, name: "Id Match" });
const hook = (raw: string, sig: string | null, key = T.public_key) =>
  ingestRoute.POST(new NextRequest(`${ORIGIN}/api/outcomes/ingest?key=${key}`, { method: "POST", headers: { "content-type": "application/json", ...(sig ? { "x-audience-signature": sig } : {}) }, body: raw }), { params: Promise.resolve({}) });
const sign = (raw: string, secret = T.webhook_secret) => `sha256=${crypto.createHmac("sha256", secret).update(raw).digest("hex")}`;
const run = `t${Date.now()}`;
const batch = [
  { external_id: `${run}-1`, lead_id: LI, status: "won", price: 131000, closed_at: new Date(Date.now() - 2 * 864e5).toISOString() },
  { external_id: `${run}-2`, phone: "98111 22233", dealer_ref: D2.name, status: "won", price_band: "₹1.5l+", delivered_on: "2026-09-15" },
  { external_id: `${run}-3`, email: "EMAIL.Match@Example.com", status: "LOST", lost_reason: "price too high" },
  { external_id: `${run}-4`, phone: "+919700000999", dealer_ref: D3.name, status: "won", price: "1,45,000" },
  { external_id: `${run}-5`, phone: "+919811122233", status: "maybe" },
  { external_id: `${run}-2`, phone: "9811122233", status: "won" },
  { status: "won", phone: "9811122233" },
];
const raw = JSON.stringify({ outcomes: batch });
ok((await hook(raw, null)).status === 401, "missing signature → 401");
ok((await hook(raw, sign(raw, "wrong-secret"))).status === 401, "wrong secret → 401");
ok((await hook(raw.replace("won", "lost"), sign(raw))).status === 401, "body changed after signing → 401");
ok((await hook(raw, sign(raw), "pk_doesnotexist123")).status === 404, "unknown key → 404");
const h1 = await hook(raw, sign(raw));
const h1j = (await h1.json()) as { summary: Record<string, number>; results: { index: number; result: string; leadId?: string; matchedBy?: string; message?: string }[] };
console.log("   summary:", h1j.summary);
const res = (i: number) => h1j.results.find((r) => r.index === i)!;
ok(h1.status === 200, "signed batch → 200");
ok(res(0).result === "matched" && res(0).matchedBy === "lead_id" && res(0).leadId === LI, "matched by lead_id");
ok(res(1).result === "matched" && res(1).matchedBy === "phone" && res(1).leadId === LP, "matched by normalised phone → most recent OPEN lead (not the older closed one)", res(1));
ok(res(2).result === "matched" && res(2).matchedBy === "email" && res(2).leadId === LE, "matched by normalised email");
ok(res(3).result === "unmatched", "unknown phone → unmatched");
ok(res(4).result === "invalid" && /status/.test(res(4).message ?? ""), "bad status → invalid with message");
ok(res(5).result === "duplicate", "repeated external_id in the batch → duplicate");
ok(res(6).result === "invalid" && /external_id/.test(res(6).message ?? ""), "missing external_id → invalid");
const oI = await outcomeOf(LI);
ok(oI?.converted && oI.price_band === "₹1.2–1.5L" && oI.recorded_by === "dms:webhook" && Math.abs(oI.time_to_close_days - 7) < 0.2, "price → band, actor dms:webhook, time-to-close from closed_at", oI);
const oP = await outcomeOf(LP);
ok(oP?.price_band === "₹1.5L+" && oP.delivered_on === "2026-09-15", "price_band snapped to configured label, delivered_on stored", oP);
ok((await outcomeOf(LE))?.lost_reason === "Price too high", "lost reason snapped to configured label");
const h2 = await hook(raw, sign(raw));
const h2j = (await h2.json()) as { summary: Record<string, number> };
ok(h2j.summary.duplicate === 5 && h2j.summary.matched === 0 && h2j.summary.invalid === 2, "re-sent batch → every valid row duplicate, nothing re-written", h2j.summary);
const inbox = await tx([tid], (q) => listInbox(q, tid));
const ib = inbox.items.find((i) => (i as unknown as { externalId: string }).externalId === `${run}-4`) as unknown as { id: string; phone: string; dealerId: string; suggestions: unknown[] };
ok(!!ib && ib.phone.includes("•") && ib.dealerId === D3.id, "unmatched row kept in the inbox, phone masked, dealer resolved from dealer_ref");
const ibRaw = await sys<{ phone_sha256: string }>(`select phone_sha256 from outcome_inbox where id = $1`, [ib.id]);
ok(/^[0-9a-f]{64}$/.test(ibRaw[0].phone_sha256) && !JSON.stringify(ibRaw).includes("9700000999"), "inbox stores only sha256 + masked phone");
// the lead arrives later → nightly re-match
const LLate = await mkLead({ dealerId: D3.id, daysAgo: 1, phone: "+919700000999", name: "Late Lead" });
const rm = await rematchInbox(tid);
ok(rm.matched >= 1 && (await outcomeOf(LLate))?.converted === true, "nightly re-match attaches the inbox outcome once the lead exists");
// manual match
const b2 = [{ external_id: `${run}-9`, phone: "+919700000888", status: "lost", lost_reason: "No response" }];
await ingestOutcomes(tid, b2, { source: "webhook", actor: "dms:webhook" });
const LM = await mkLead({ dealerId: D3.id, daysAgo: 22, name: "Manual Match" });
const ib2 = await sys<{ id: string }>(`select id from outcome_inbox where tenant_id = $1 and external_id = $2`, [tid, `${run}-9`]);
const mm = await matchInboxItem(tid, ib2[0].id, LM, "ops@x");
ok("ok" in mm && (await outcomeOf(LM))?.lost_reason === "No response", "manual inbox match writes the outcome via recordOutcome");
ok("error" in (await matchInboxItem(tid, ib2[0].id, LM, "ops@x")), "matching the same inbox row twice is refused");

section("7. CSV import: dry run writes nothing; commit is idempotent");
const LCsv = await mkLead({ dealerId: D2.id, daysAgo: 26, phone: "+919822200011", name: "Csv Person" });
const csvRows = [{ phone: "9822200011", status: "won", price: "118000" }, { phone: "9000000000", status: "lost" }];
const n0 = (await sys<{ n: number }>(`select count(*)::int n from deal_outcomes where tenant_id = $1`, [tid]))[0].n;
const { csvRowId } = await import("@/server/outcomes/match");
const withIds = csvRows.map((r) => ({ ...r, external_id: csvRowId(r) }));
const dry = await ingestOutcomes(tid, withIds, { source: "csv", actor: "csv:ops@x", dryRun: true });
const n1c = (await sys<{ n: number }>(`select count(*)::int n from deal_outcomes where tenant_id = $1`, [tid]))[0].n;
const inboxN = (await sys<{ n: number }>(`select count(*)::int n from outcome_inbox where tenant_id = $1`, [tid]))[0].n;
ok(dry.summary.matched === 1 && dry.summary.unmatched === 1 && n1c === n0, "dry run: 1 matched / 1 unmatched, no outcome written", dry.summary);
const com = await ingestOutcomes(tid, withIds, { source: "csv", actor: "csv:ops@x" });
ok(com.summary.matched === 1 && (await outcomeOf(LCsv))?.price_band === "₹1.0–1.2L", "commit writes the matched row (price → band)");
ok((await sys<{ n: number }>(`select count(*)::int n from outcome_inbox where tenant_id = $1`, [tid]))[0].n === inboxN + 1, "unmatched CSV row goes to the inbox");
const again = await ingestOutcomes(tid, withIds, { source: "csv", actor: "csv:ops@x" });
ok(again.summary.duplicate === 2, "re-importing the same file → all duplicate");

section("8. Coverage numbers");
// Put D3 over the alert threshold: 12 old, un-closed leads.
for (let i = 0; i < 12; i++) await mkLead({ dealerId: D3.id, daysAgo: 22 + i, name: `Overdue ${i}` });
const s = await tx([tid], (q) => getOutcomeSettings(q, tid));
const core = await tx([tid], (q) => coverageCore(q, tid, s));
const indep = (await sys<{ e: number; c: number }>(
  `select count(*)::int e, count(o.lead_id)::int c from leads l left join deal_outcomes o on o.lead_id = l.id
    where l.tenant_id = $1 and l.dealer_id is not null and l.created_at < now() - interval '21 days' and l.created_at >= now() - interval '180 days'`, [tid]))[0];
ok(core.totals.eligible === indep.e && core.totals.covered === indep.c, `tenant coverage ${core.totals.covered}/${core.totals.eligible} = ${(core.totals.coverage! * 100).toFixed(1)}% matches an independent count`);
const d3 = core.dealers.find((d) => d.dealerId === D3.id)!;
const d3Indep = (await sys<{ n: number }>(
  `select count(*)::int n from leads l left join deal_outcomes o on o.lead_id = l.id where l.tenant_id = $1 and l.dealer_id = $2 and o.lead_id is null
      and l.created_at < now() - interval '21 days' and l.created_at >= now() - interval '180 days'`, [tid, D3.id]))[0].n;
ok(d3.overdue === d3Indep && d3.overdue >= 12, `per-dealer overdue for ${D3.name}: ${d3.overdue}`);
ok(core.dealers.reduce((a, d) => a + d.eligible, 0) === core.totals.eligible, "per-dealer eligible sums to the tenant total");
const rep = await tx([tid], (q) => coverageReport(q, tid));
ok(rep.regions.reduce((a, r) => a + r.eligible, 0) === core.totals.eligible, "per-region eligible sums to the tenant total");
ok(rep.trend.length === 12 && rep.trend.some((w) => !w.mature) && rep.trend.some((w) => w.mature), "12-week cohort trend with maturing/mature weeks");
ok(rep.thisMonth.total >= 5 && rep.thisMonth.dealerLink >= 1 && rep.thisMonth.webhook >= 3 && rep.thisMonth.csv >= 1, "outcomes learned this month split by channel", rep.thisMonth);
ok(rep.moat.totalOutcomes > 397 && rep.moat.withBehaviour > 0 && rep.moat.withBehaviour <= rep.moat.totalOutcomes, `moat: ${rep.moat.totalOutcomes} outcomes, ${rep.moat.withBehaviour} with pre-enquiry behaviour, ${rep.moat.modelVersions} model versions`);
ok(rep.totals.freshnessDays != null && rep.totals.freshnessDays > 0, `freshness median ${rep.totals.freshnessDays?.toFixed(1)} days lead→outcome`);
ok(rep.overdue.length === core.totals.overdue || rep.overdue.length === 200, "overdue list matches the overdue count");
const rem = await tx([tid], (q) => dealerReminders(q, tid, ORIGIN));
const remD1 = rem.find((r) => r.dealerId === D1.id);
ok(!!remD1?.waUrl?.startsWith("https://wa.me/") && remD1.waText!.includes(`/d/${tok}`), "weekly reminder list has the dealer's link + wa.me share URL");

section("9. Alerts: thresholds + dedupe");
const alertRows = (prefix: string) => sys<{ dedupe_key: string; severity: string; resolved_at: Date | null }>(`select dedupe_key, severity, resolved_at from alerts where tenant_id = $1 and dedupe_key like $2 order by created_at`, [tid, `${prefix}%`]);
await tx([tid], (q) => saveOutcomeSettings(q, tid, { warnBelow: 0.99, criticalBelow: 0.2 }));
await coverageAlerts(tid);
await coverageAlerts(tid);
let cov = await alertRows("outcomes:coverage");
ok(cov.filter((a) => !a.resolved_at).length === 1 && cov[0].severity === "warning", "coverage < warn → exactly one open warning after two runs");
const dealerAl = await alertRows(`outcomes:dealer:${D3.id}`);
ok(dealerAl.length === 1 && !dealerAl[0].resolved_at, `dealer with ≥10 overdue (${D3.name}) → one alert, deduped`);
ok((await alertRows(`outcomes:dealer:${D1.id}`)).length === 0, "dealer under the threshold → no alert");
await tx([tid], (q) => saveOutcomeSettings(q, tid, { warnBelow: 0.99, criticalBelow: 0.98 }));
await coverageAlerts(tid);
cov = await alertRows("outcomes:coverage");
ok(cov.filter((a) => !a.resolved_at).length === 1 && cov.find((a) => !a.resolved_at)?.severity === "critical", "falls below critical → warning resolved, one critical open");
await tx([tid], (q) => saveOutcomeSettings(q, tid, { warnBelow: DEFAULT_OUTCOME_SETTINGS.warnBelow, criticalBelow: DEFAULT_OUTCOME_SETTINGS.criticalBelow, dealerOverdueAlert: 100 }));
await coverageAlerts(tid);
ok((await alertRows("outcomes:")).filter((a) => !a.resolved_at && !a.dedupe_key.startsWith("outcomes:reminder")).length === 0, "recovery / higher threshold → coverage + dealer alerts resolved");
await tx([tid], (q) => saveOutcomeSettings(q, tid, { dealerOverdueAlert: 10 }));
await weeklyReminder(tid);
await weeklyReminder(tid);
const remAl = await alertRows("outcomes:reminder");
ok(remAl.filter((a) => !a.resolved_at).length === 1, "weekly reminder → one in-app alert per ISO week");
const tk = await tick(tid, "nightly");
ok(!!tk && "alerts" in tk, "tick(tenant, 'nightly') runs alerts + inbox re-match");

section("10. Learning loop");
await sleep(3000);
const finalModels = await sys<{ version: number; trained_on: number; trigger: string }>(`select version, trained_on, metrics->>'trigger' trigger from scoring_models where tenant_id = $1 order by version`, [tid]);
console.log(`   model versions: ${finalModels.map((m) => `v${m.version}(${m.trained_on},${m.trigger})`).join(" ")}`);
ok(finalModels.length >= 1 && finalModels.at(-1)!.trained_on > 397, "model retrained on the new outcomes");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
