/**
 * Regression test for the "not working in the real world" bugs (WORKFLOW-AUDIT.md 3, 4, 5, 7, 9).
 * Runs on an EMPTY scratch dir — it builds the cold-start brand the audit used, so the
 * reproduction and the fix are measured on exactly the same journey.
 *
 *   SCRATCH=/private/tmp/claude-501/-Users-bharathviswanathan-Desktop/<session>/scratchpad
 *   rm -rf $SCRATCH/reroute-db && mkdir -p $SCRATCH/reroute-db
 *   AUDIENCE_DATA_DIR=$SCRATCH/reroute-db node --conditions=react-server --import tsx scripts/leads-reroute-test.mts
 */
import { call, ok, note, section, summary, type Called } from "./coldstart-kit.mjs";
import { tx } from "../src/server/db";
import { MAX_FIRST_RESPONSE_DAYS } from "../src/server/leads/response-time";
import { COVERAGE_MATURITY_DAYS } from "../src/server/outcomes/coverage-def";
import { periodWindow, recentPeriods } from "../src/server/benchmarks/metrics";

if (!process.env.AUDIENCE_DATA_DIR || process.env.AUDIENCE_DATA_DIR.endsWith("apdata-template")) {
  throw new Error("Point AUDIENCE_DATA_DIR at an EMPTY scratch dir (this script builds its own brand).");
}

const mods: Record<string, Record<string, unknown>> = {};
async function m(spec: string) { if (!mods[spec]) mods[spec] = (await import(spec)) as Record<string, unknown>; return mods[spec]; }
const GET = async (spec: string, p: string, params?: Record<string, string | string[]>): Promise<Called> => call(await m(spec), "GET", p, { params });
const POST = async (spec: string, p: string, b?: unknown, params?: Record<string, string | string[]>): Promise<Called> => call(await m(spec), "POST", p, { body: b ?? {}, params });
const errOf = (r: Called) => (r.body as { error?: { code?: string; message?: string; fields?: Record<string, string> } } | null)?.error;

// ── the cold-start brand: no-tag mode, no credentials ─────────────────
await POST("../src/app/api/auth/setup/route", "/api/auth/setup", {
  agencyName: "Northline Digital", name: "Priya Sharma", email: "priya@northline.example", password: "correct horse battery", loadDemo: false,
});
const t = await POST("../src/app/api/tenants/route", "/api/tenants", { name: "Kestrel Motors", domain: "kestrelmotors.example", industry: "automotive" });
const TID = (t.body as { id: string }).id;
await POST("../src/app/api/ingest/import/setup/route", "/api/ingest/import/setup", { mode: "none" });

const flags = () => tx([TID], (q) => q.q<{ routing_flag: string | null; n: number }>(
  `select routing_flag, count(*)::int n from leads where tenant_id = $1 group by 1 order by 2 desc`, [TID]));
const one = <T,>(sql: string, p: unknown[] = []) => tx([TID], (q) => q.one<T>(sql, p));
const parkedCount = async () => (await one<{ n: number }>(
  `select count(*)::int n from leads where tenant_id = $1 and routing_flag in ('no_dealer','no_capacity')`, [TID]))!.n;
const modelVersions = async () => (await one<{ n: number }>(`select count(*)::int n from scoring_models where tenant_id = $1`, [TID]))!.n;

// ══════════════════════════════════════════════════════════════════════
section("Bug 3 — 300 backdated imported leads, no dealers yet");
const N = 300;
const rows = Array.from({ length: N }, (_, i) => ({
  name: `Lead ${i}`, phone: `+9198${String(70000000 + i)}`,
  model: i % 2 ? "K-100" : "K-200",
  city: i % 3 === 0 ? "Kochi" : "Pune", region: i % 3 === 0 ? "Kerala" : "Maharashtra",
  source: "showroom_walkin",
  created_at: new Date(Date.now() - (10 + (i % 170)) * 864e5).toISOString().slice(0, 10),
  message: "Asked about price and EMI", lead_followup_consent: "yes",
}));
const imp = await POST("../src/app/api/ingest/import/leads/route", "/api/ingest/import/leads", {
  rows, mapped: ["phone", "lead_followup_consent"], lawfulBasis: "consent", consentSource: "Showroom register",
});
ok(imp.status === 200 && (imp.body as { summary?: { created?: number } }).summary?.created === N, `${N} historical leads imported`, errOf(imp));
ok((await parkedCount()) === N, `all ${N} park with no dealer to send them to (the audit's starting point)`, await flags());

// ── Bug 9 ─────────────────────────────────────────────────────────────
section("Bug 9 — POST /api/dealers with no capacityPerDay / slaMinutes");
const bare = await POST("../src/app/api/dealers/route", "/api/dealers", { name: "Kestrel Kothrud", city: "Pune", region: "Maharashtra" });
ok(bare.status === 200, "omitting the numeric fields is accepted, not 'expected number, received NaN'", errOf(bare));
const bareId = (bare.body as { id?: string }).id;
const bareRow = await one<{ capacity_per_day: number; sla_minutes: number }>(`select capacity_per_day, sla_minutes from dealers where tenant_id = $1 and id = $2`, [TID, bareId]);
ok(bareRow?.capacity_per_day === 20 && bareRow?.sla_minutes === 30, "…and falls back to the schema's own defaults (20 / 30)", bareRow);
ok((bare.body as { unassignedLeads?: number }).unassignedLeads === N, `the response tells the caller ${N} leads are now routable`, bare.body);
const badNum = await POST("../src/app/api/dealers/route", "/api/dealers", { name: "Bad Numbers", city: "Pune", capacityPerDay: 0 });
ok(badNum.status === 422 && !!errOf(badNum)?.fields?.capacityPerDay && !/NaN/.test(JSON.stringify(errOf(badNum))),
  "a genuinely invalid number still gets a readable field error", errOf(badNum));

const d2 = await POST("../src/app/api/dealers/route", "/api/dealers", { name: "Kestrel Kochi", city: "Kochi", region: "Kerala", capacityPerDay: 20, slaMinutes: 30 });
const dealerIds = [bareId!, (d2.body as { id: string }).id];
ok(dealerIds.every(Boolean), "two dealers now exist", dealerIds);

// ══════════════════════════════════════════════════════════════════════
section("Bug 3a — the sweep retries parked leads on when they were last ATTEMPTED");
const { slaSweep } = (await import("../src/server/leads/jobs")) as unknown as { slaSweep: (t: string) => Promise<Record<string, number>> };
const before1 = await parkedCount();
const s1 = await slaSweep(TID);
const after1 = await parkedCount();
note("sweep #1", s1);
ok(s1.retried > 0, `the sweep actually retries backdated parked leads (retried=${s1.retried}; the audit measured 0)`, s1);
ok(after1 < before1, `parked count moves: ${before1} → ${after1}`);
const s2 = await slaSweep(TID);
note("sweep #2", s2);
const after2 = await parkedCount();
ok(s2.retried > 0 && after2 < after1, `a second sweep keeps making progress: ${after1} → ${after2}`, s2);
const olderThan7d = await one<{ n: number }>(
  `select count(*)::int n from leads where tenant_id = $1 and routing_flag in ('no_dealer','no_capacity') and created_at < now() - interval '7 days'`, [TID]);
note(`still parked and older than the old 7-day created_at window: ${olderThan7d?.n} (all of them used to be unreachable)`);
ok(after2 > 0, "…and some are still parked, so the bulk action has something to prove", after2);

// ══════════════════════════════════════════════════════════════════════
section("Bug 3c — the bulk 'Re-route N unassigned leads' action");
const avail = await GET("../src/app/api/leads/reroute/route", "/api/leads/reroute");
const availN = (avail.body as { total: number }).total;
ok(avail.status === 200 && availN > 0, `GET /api/leads/reroute gives the button its count (${availN})`, avail.body);
const versionsBefore = await modelVersions();
const run = await POST("../src/app/api/leads/reroute/route", "/api/leads/reroute", {});
const sum = run.body as { considered: number; assigned: number; stillParked: number; capacityBasis: Record<string, number>; message: string };
note("run summary", sum);
ok(run.status === 200 && sum.considered === availN, "the run works on exactly the leads it offered", sum);
ok(sum.assigned === availN && sum.stillParked === 0, `every offered lead reaches a dealer (${sum.assigned}/${sum.considered})`, sum);
ok(!!sum.message && /capacity of the day the enquiry came in/.test(sum.message), "the summary states the capacity basis it used", sum.message);
ok((sum.capacityBasis.day_of_enquiry ?? 0) === sum.assigned, "every one of them was judged against its own enquiry day", sum.capacityBasis);
ok((await parkedCount()) === 0, "nothing is left parked", await flags());
const assignedAll = await one<{ n: number }>(`select count(*)::int n from leads where tenant_id = $1 and dealer_id is not null`, [TID]);
ok(assignedAll?.n === N, `all ${N} imported leads now have a dealer`, assignedAll);

section("Bug 3c — idempotent, audit-logged, and no retrain storm");
const again = await POST("../src/app/api/leads/reroute/route", "/api/leads/reroute", {});
const sum2 = again.body as { considered: number; assigned: number; message: string };
ok(sum2.considered === 0 && sum2.assigned === 0, "running it a second time assigns nothing (idempotent)", sum2);
ok(/No unassigned leads/.test(sum2.message), "…and says so", sum2.message);
const versionsAfter = await modelVersions();
ok(versionsAfter === versionsBefore,
  `re-routing ${N} leads created no scoring-model versions (${versionsBefore} → ${versionsAfter}) — the coalesced retrain is untouched`);
const rerouteEvents = await one<{ n: number }>(
  `select count(*)::int n from lead_events where tenant_id = $1 and kind = 'assigned' and actor like 'reroute:%'`, [TID]);
ok((rerouteEvents?.n ?? 0) === sum.assigned, "every assignment left a trail on the lead", rerouteEvents);
const audited = await one<{ n: number }>(`select count(*)::int n from audit_log where tenant_id = $1 and action = 'leads.reroute'`, [TID]);
ok((audited?.n ?? 0) === 1, "the run is in the audit log once (the empty re-run is not)", audited);

section("Backdated leads must not be handed a fresh SLA countdown (no alert storm)");
const armed = await one<{ n: number }>(
  `select count(*)::int n from leads where tenant_id = $1 and sla_due_at is not null and created_at < now() - interval '2 days'`, [TID]);
ok((armed?.n ?? 0) === 0, "no backdated lead was given an SLA deadline by the re-route", armed);
const breach0 = await one<{ n: number }>(`select count(*)::int n from alerts where tenant_id = $1 and kind = 'sla_breach'`, [TID]);
ok((breach0?.n ?? 0) === 0, "and no SLA-breach alert was raised for the import", breach0);

// ══════════════════════════════════════════════════════════════════════
section("Bug 3b — capacity under a bulk import is per enquiry-day, and still enforced");
{
  const day = new Date(Date.now() - 200 * 864e5).toISOString().slice(0, 10);
  const burst = Array.from({ length: 60 }, (_, i) => ({
    name: `Burst ${i}`, phone: `+9197${String(10000000 + i)}`, city: "Pune", region: "Maharashtra",
    source: "showroom_walkin", created_at: day, message: "Walk-in", lead_followup_consent: "yes",
  }));
  const bi = await POST("../src/app/api/ingest/import/leads/route", "/api/ingest/import/leads", {
    rows: burst, mapped: ["phone", "lead_followup_consent"], lawfulBasis: "consent", consentSource: "Showroom register",
  });
  ok(bi.status === 200, "a 60-lead single-day burst imports", errOf(bi));
  const r = await POST("../src/app/api/leads/reroute/route", "/api/leads/reroute", {});
  const bs = r.body as { considered: number; assigned: number; byFlag: Record<string, number>; message: string };
  note("single-day burst re-route", bs);
  ok(bs.assigned > 0 && bs.assigned <= 20, `that day's capacity still bites: ${bs.assigned} assigned (cap 20), not all ${bs.considered}`, bs);
  ok((bs.byFlag.no_capacity ?? 0) > 0, "the rest park as no_capacity", bs.byFlag);
  ok(/raise capacity per day/.test(bs.message), "…and the message ends with the next action", bs.message);
  await call(await m("../src/app/api/dealers/route"), "PATCH", "/api/dealers", { body: { id: dealerIds[0], capacityPerDay: 200 } });
  const r2 = await POST("../src/app/api/leads/reroute/route", "/api/leads/reroute", {});
  const bs2 = r2.body as { assigned: number; stillParked: number };
  ok(bs2.stillParked === 0, `raising capacity and re-running clears the remainder (${bs2.assigned} more assigned)`, bs2);
  ok((await parkedCount()) === 0, "nothing parked anywhere now");
}

// ══════════════════════════════════════════════════════════════════════
section("Outcomes: the downstream layer the audit found empty");
const leads = await tx([TID], (q) => q.q<{ id: string; phone: string | null; created_at: Date; region: string | null }>(
  `select id, phone, created_at, region from leads where tenant_id = $1 and phone like '+9198%' order by created_at limit 200`, [TID]));
const oRows = leads.map((l, i) => ({
  phone: l.phone ?? "",
  status: i % 100 < (l.region === "Kerala" ? 42 : 18) ? "won" : "lost",
  price: i % 2 ? 132000 : 148000,
  closed_at: new Date(new Date(l.created_at).getTime() + 12 * 864e5).toISOString().slice(0, 10),
  lost_reason: "Price too high",
}));
const oi = await POST("../src/app/api/outcomes/import/route", "/api/outcomes/import", { rows: oRows });
const osum = (oi.body as { summary?: Record<string, unknown> }).summary;
ok(oi.status === 200 && Number(osum?.matched ?? 0) >= 190, "200 outcomes imported and matched by phone", osum ?? errOf(oi));

section("Bug 4 — a backfilled outcome must not invent a first-contact time");
const fabricated = await one<{ n: number }>(`select count(*)::int n from leads where tenant_id = $1 and first_contact_at is not null`, [TID]);
ok((fabricated?.n ?? 0) === 0, "recording 200 outcomes wrote 0 first_contact_at values (was: one per outcome, stamped now())", fabricated);
const stats0 = await GET("../src/app/api/leads/stats/route", "/api/leads/stats");
ok((stats0.body as { medianFirstResponseMins: number | null }).medianFirstResponseMins === null,
  "median first response is null, not a fabricated number", (stats0.body as { medianFirstResponseMins: unknown }).medianFirstResponseMins);

// A real, observed contact counts; an implausible one (clock artefact, or a legacy synthesised row) does not.
const sample = await tx([TID], (q) => q.q<{ id: string }>(
  `select id from leads where tenant_id = $1 and dealer_id is not null order by created_at desc limit 40`, [TID]));
await tx([TID], (q) => q.q(
  `update leads set assigned_at = created_at, sla_due_at = created_at + interval '30 minutes', first_contact_at = created_at + interval '25 minutes'
     where tenant_id = $1 and id = any($2::uuid[])`, [TID, sample.slice(0, 35).map((r) => r.id)]));
await tx([TID], (q) => q.q(
  `update leads set first_contact_at = created_at + interval '73 days' where tenant_id = $1 and id = any($2::uuid[])`,
  [TID, sample.slice(35).map((r) => r.id)]));
const bench = await GET("../src/app/api/benchmarks/route", "/api/benchmarks");
const metrics = (bench.body as { metrics: { key: string; own: { value: number | null; n: number; enough: boolean } }[] }).metrics;
const frm = metrics.find((x) => x.key === "first_response_mins")!;
note("benchmark first_response_mins", frm.own);
ok(frm.own.n === 35, `only the 35 observed contacts reach the peer pool; the 5 implausible ones are excluded (n=${frm.own.n})`, frm.own);
ok(frm.own.value != null && frm.own.value < 60, `the contributed median is a real response time (${frm.own.value} min), not 105,066`, frm.own);
ok(MAX_FIRST_RESPONSE_DAYS === 7, "the plausibility bound is one named constant, used by every surface");
const shown = (await GET("../src/app/api/leads/stats/route", "/api/leads/stats")).body as { medianFirstResponseMins: number | null };
note("median first response shown in Leads", shown.medianFirstResponseMins);
ok(shown.medianFirstResponseMins != null && Math.abs(shown.medianFirstResponseMins - 25) < 5,
  "the number the brand sees uses the same rule as the number it contributes", shown.medianFirstResponseMins);

section("Bug 3 downstream — coverage, dealer stats and SLA stop reading zero");
const cov = await GET("../src/app/api/outcomes/coverage/route", "/api/outcomes/coverage");
const totals = (cov.body as { totals: { eligible: number; covered: number; coverage: number | null; unassigned: number; health: string; definition: string } }).totals;
note("coverage totals", totals);
ok(totals.eligible > 0 && totals.coverage != null,
  `coverage is a number, not null (${totals.eligible} eligible, ${Math.round((totals.coverage ?? 0) * 100)}%) — the audit measured eligible: 0`, totals);
ok(totals.health !== "insufficient", `health is no longer "insufficient" with 200 outcomes on file (${totals.health})`, totals.health);
const lb = await GET("../src/app/api/dealers/leaderboard/route", "/api/dealers/leaderboard?days=250");
const items = (lb.body as { items: { name: string; assigned: number; outcomes: number; conversionRate: number | null }[] }).items;
note("dealer leaderboard", items.map((d) => `${d.name}: assigned=${d.assigned} outcomes=${d.outcomes} conv=${d.conversionRate}`).join(" | "));
ok(items.every((d) => d.assigned > 0), "every dealer has assigned leads (both read 0)", items);
ok(items.some((d) => d.conversionRate != null), "conversion rate is computed for at least one dealer (both read null)", items);
const ov = await GET("../src/app/api/overview/route", "/api/overview?days=250");
const kpis = (ov.body as { kpis: { key: string; value: unknown }[] }).kpis;
const sla = kpis.find((k) => k.key === "sla");
note("overview KPIs", kpis.map((k) => `${k.key}=${JSON.stringify(k.value)}`).join(" "));
ok(sla != null && sla.value != null, "the Overview SLA KPI is non-null (was null)", sla);

// ══════════════════════════════════════════════════════════════════════
section("Bug 7 — one definition of outcome coverage, used everywhere");
ok(/shared with a dealer/.test(totals.definition ?? ""), "the coverage API states its definition for the card to render", totals.definition);
{
  const orphan = Array.from({ length: 12 }, (_, i) => ({
    name: `Orphan ${i}`, phone: `+9196${String(20000000 + i)}`, city: "Shillong", region: "Meghalaya",
    source: "showroom_walkin", created_at: new Date(Date.now() - 40 * 864e5).toISOString().slice(0, 10),
    message: "Enquiry", lead_followup_consent: "yes",
  }));
  await POST("../src/app/api/ingest/import/leads/route", "/api/ingest/import/leads", {
    rows: orphan, mapped: ["phone", "lead_followup_consent"], lawfulBasis: "consent", consentSource: "Showroom register",
  });
  const cov2 = await GET("../src/app/api/outcomes/coverage/route", "/api/outcomes/coverage");
  const t2 = (cov2.body as { totals: { eligible: number; unassigned: number; coverage: number | null } }).totals;
  ok(t2.unassigned >= 12, `the ${t2.unassigned} leads no dealer covers are reported apart, not counted`, t2);

  const [period] = recentPeriods(new Date(), 1);
  const w = periodWindow(period);
  const same = await one<{ n: number; done: number; all_leads: number }>(
    `select count(*) filter (where l.dealer_id is not null)::int n,
            count(*) filter (where l.dealer_id is not null and o.lead_id is not null)::int done,
            count(*)::int all_leads
       from leads l left join deal_outcomes o on o.lead_id = l.id
      where l.tenant_id = $1 and l.created_at >= $2 and l.created_at < least($3::timestamptz, now()) - make_interval(days => $4)`,
    [TID, w.start, w.end, COVERAGE_MATURITY_DAYS]);
  const bench2 = await GET("../src/app/api/benchmarks/route", "/api/benchmarks");
  const oc = (bench2.body as { metrics: { key: string; own: { value: number | null; n: number } }[] }).metrics.find((x) => x.key === "outcome_coverage")!;
  note(`benchmark outcome_coverage=${JSON.stringify(oc.own)} · dealer-shared mature leads in the same window=${same?.n} (all leads=${same?.all_leads})`);
  ok(oc.own.n === same?.n, "the benchmark counts dealer-shared mature leads — the same population as the coverage card",
    { bench: oc.own.n, coverageDefinition: same?.n, allLeads: same?.all_leads });
  ok((same?.all_leads ?? 0) > (same?.n ?? 0), "…and that is strictly fewer than 'all leads', so the definitions really did differ", same);
  const expect = same!.n ? same!.done / same!.n : null;
  ok(oc.own.value != null && expect != null && Math.abs(oc.own.value - expect) < 1e-9,
    `both surfaces compute the identical ratio (${oc.own.value} vs ${expect})`, { bench: oc.own.value, recomputed: expect });
}

// ══════════════════════════════════════════════════════════════════════
section("Bug 5 — region analysis from lead/outcome records when there are no sessions");
const noSessions = await one<{ n: number }>(`select count(*)::int n from session_rollup where tenant_id = $1`, [TID]);
ok((noSessions?.n ?? 0) === 0, "this brand has no website sessions at all (no-tag mode)", noSessions);
const gq = await POST("../src/app/api/assessments/[key]/preview/route", "/api/assessments/geo_quality/preview", { params: { days: 250 } }, { key: "geo_quality" });
const geo = gq.body as { facts: { label: string; value: unknown }[]; charts: { title?: string; data: unknown[] }[]; caveats: string[] };
note("geo_quality facts", geo.facts.map((f) => `${f.label}=${JSON.stringify(f.value)}`).join(" | ").slice(0, 700));
note("geo_quality caveats", geo.caveats);
const table = geo.charts.find((c) => c.title === "Region quality");
ok((table?.data.length ?? 0) >= 2, `the region table has rows built from lead records alone (${table?.data.length})`, table?.data.slice(0, 3));
ok(geo.facts.some((f) => /Best lead→sale region/.test(f.label)), "'which regions close best' is answered", geo.facts.map((f) => f.label));
ok(!geo.caveats.some((c) => /Too few recorded dealer outcomes per region/.test(c)),
  "the old 'too few outcomes per region' caveat is gone (it fired with 200 outcomes on file)", geo.caveats);
ok(geo.charts.some((c) => c.title === "Lead→sale rate by region"), "and there is a chart for it", geo.charts.map((c) => c.title));
const srcOk = (table?.data as { source?: string }[] | undefined)?.every((r) => !!r.source);
ok(srcOk === true, "every region row says which source it came from, so nothing is silently mixed", (table?.data as { source?: string }[])?.slice(0, 3));

section("0/0 is 'n/a', not '0%' (audit Bug 6, inside this report)");
const conv = geo.facts.find((f) => /Overall session conversion rate/.test(f.label));
ok(conv?.value === "n/a", "session conversion from zero sessions reads n/a, not 0%", conv);
const engagedCol = (table?.data as { engaged?: string }[] | undefined)?.every((r) => r.engaged === "—");
ok(engagedCol === true, "session columns of lead-only rows read '—'", (table?.data as { engaged?: string }[])?.slice(0, 2));

summary();
process.exit(0);
