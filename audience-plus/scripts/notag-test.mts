// No-tag ingestion tests — CSV imports, the server-to-server events route (driven as a real
// NextRequest), rollups over imported data, DPDP erasure/retention, the GTM artefacts and the
// collection-mode switch. Runs against a COPY of the template DB.
//
//   cp -R $TEMPLATE $SCRATCH/notag-db
//   AUDIENCE_DATA_DIR=$SCRATCH/notag-db node --conditions=react-server --import tsx scripts/notag-test.mts
import { NextRequest } from "next/server";
import { sys, tx } from "../src/server/db";
import { runRollup } from "../src/server/rollup";
import { eraseSubject, runRetention } from "../src/server/compliance";
import { hmacHex } from "../src/server/ingest/webhooks";
import { buildAudience } from "../src/server/adsync/identifiers";
import { importCustomers, previewCustomers } from "../src/server/ingest/notag/customers";
import { importLeads, previewLeads } from "../src/server/ingest/notag/leads-import";
import { getCollectionMode, modeState, setCollectionMode, CAPABILITIES } from "../src/server/ingest/notag/mode";
import { containerExport, containerExportJson, gtmPayload, ALL_PAGES_TRIGGER_ID } from "../src/server/ingest/notag/gtm";
import { edgePayload } from "../src/server/ingest/notag/edge";
import { identityAnon } from "../src/server/ingest/notag/subjects";
import * as EVENTS from "../src/app/api/ingest/import/events/route";

if (!process.env.AUDIENCE_DATA_DIR || process.env.AUDIENCE_DATA_DIR.endsWith("apdata-template")) {
  throw new Error("Point AUDIENCE_DATA_DIR at a COPY of the template DB");
}
process.env.AUDIENCE_INGEST_ROLLUP = "off";

let pass = 0, fail = 0;
const ok = (cond: unknown, name: string, extra?: unknown) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}`, extra === undefined ? "" : JSON.stringify(extra).slice(0, 400)); }
};
const section = (s: string) => console.log(`\n${s}`);

const T = (await sys<{ id: string; public_key: string; webhook_secret: string; name: string; slug: string; domain: string | null }>(
  `select id, public_key, webhook_secret, name, slug, domain from tenants where is_demo order by created_at limit 1`,
))[0];
const TID = T.id;
const APP = "http://localhost:4960";
const META = { lawfulBasis: "consent" as const, consentSource: "Dealership enquiry form, Mar 2025", actor: "test", mapped: ["phone", "email", "marketing_consent"] };
const LEAD_META = { lawfulBasis: "consent" as const, consentSource: "Showroom walk-in register", actor: "test", mapped: ["phone", "email", "lead_followup_consent"] };

// Unique-per-run numbers so repeated runs against one DB copy stay independent.
const RUN = Math.floor(Math.random() * 9000) + 1000;
let seq = 0;
const phone = () => `+9198${String(RUN).padStart(4, "0")}${String(++seq).padStart(4, "0")}`;
const email = (n: string) => `${n}.${RUN}.${++seq}@notag.example`;

const anonOf = async (p: string) => {
  const r = await tx([TID], (q) => q.one<{ id: string }>(`select id from identities where tenant_id = $1 and phone = $2`, [TID, p]));
  return r ? identityAnon(r.id) : null;
};
const vf = (anon: string) =>
  tx([TID], (q) => q.one<{ has_marketing_consent: boolean; has_analytics_consent: boolean; funnel_stage: string; top_affinity: string | null; geo_region: string | null }>(
    `select has_marketing_consent, has_analytics_consent, funnel_stage, top_affinity, geo_region from visitor_features where tenant_id = $1 and anon_id = $2`, [TID, anon]));

// ═════════════════════════════════════════════════════════════
section("Customer CSV import — happy path");
const pA = phone(), eA = email("asha");
{
  const rows = [
    { phone: pA, email: eA, name: "Asha Rao", city: "Pune", region: "Maharashtra", product: "Volt X", marketing_consent: "yes", consent_at: "2025-03-14" },
    { phone: phone(), name: "Ravi Menon", city: "Kochi", region: "Kerala", marketing_consent: "no" },
    { email: email("blank"), name: "No Opinion", marketing_consent: "" },
  ];
  const r = await importCustomers(TID, rows, META);
  ok(r.summary.imported === 3, "three contacts imported", r.summary);
  ok(r.summary.activatable === 1, "only the row that granted consent is activatable", r.summary);
  ok(r.summary.excludedNoConsent === 2, "a refusal and a blank are both excluded from activation", r.summary);
  ok(r.summary.consentUnknown === 1, "the blank cell is counted as unknown, not as a refusal", r.summary);

  const anon = (await anonOf(pA))!;
  ok(!!anon, "the identity got an identity-anchored anon id");
  const v = await vf(anon);
  ok(v?.has_marketing_consent === true, "visitor_features carries marketing consent", v);
  ok(v?.top_affinity === "Volt X", "the product column became an affinity", v);
  ok(v?.geo_region === "Maharashtra", "region landed on the feature vector", v);

  const link = await tx([TID], (q) => q.one(`select 1 from identity_links where tenant_id = $1 and anon_id = $2`, [TID, anon]));
  ok(!!link, "identity_links row exists — activation and erasure both traverse it");
  const cr = await tx([TID], (q) => q.q<{ category: string; granted: boolean; source: string; notice_version: number }>(
    `select category, granted, source, notice_version from consent_records where tenant_id = $1 and anon_id = $2`, [TID, anon]));
  ok(cr.length === 1 && cr[0].category === "marketing" && cr[0].granted, "one marketing consent record, granted", cr);
  ok(cr[0].source.startsWith("import:"), "the consent record records where the notice was given", cr[0].source);
  const at = await tx([TID], (q) => q.one<{ y: number }>(`select extract(year from granted_at)::int y from consent_records where tenant_id = $1 and anon_id = $2`, [TID, anon]));
  ok(at?.y === 2025, "consent_at was honoured rather than stamped as today", at);
}

section("Customer CSV import — the consent column is not optional");
{
  let threw: unknown = null;
  try {
    await importCustomers(TID, [{ phone: phone(), marketing_consent: "yes" }], { ...META, mapped: ["phone"] });
  } catch (e) { threw = e; }
  ok(threw && (threw as { status?: number }).status === 400, "importing without a mapped marketing-consent column is refused", (threw as Error)?.message);
  ok(/consent/i.test((threw as Error)?.message ?? ""), "the refusal says why", (threw as Error)?.message);

  let leadThrew: unknown = null;
  try {
    await importLeads(TID, [{ phone: phone() }], { ...LEAD_META, mapped: ["phone"] });
  } catch (e) { leadThrew = e; }
  ok(leadThrew && (leadThrew as { status?: number }).status === 400, "leads without a mapped follow-up consent column are refused too");
}

section("Customer CSV import — malformed contacts");
{
  const rows = [
    { phone: "12345", marketing_consent: "yes" },                          // too short, no email
    { email: "not-an-email", marketing_consent: "yes" },                   // malformed, no phone
    { phone: "not a number", email: email("rescued"), marketing_consent: "yes" }, // email rescues it
    { name: "Nobody", marketing_consent: "yes" },                          // neither
    { phone: "98765 43210", marketing_consent: "YES" },                    // spaced 10-digit → +91
  ];
  const r = await importCustomers(TID, rows, META);
  ok(r.results[0].result === "invalid", "a too-short phone with no email is invalid", r.results[0]);
  ok(r.results[1].result === "invalid", "a malformed email with no phone is invalid", r.results[1]);
  ok(r.results[2].result === "imported", "a bad phone is tolerated when the email is good", r.results[2]);
  ok(r.results[3].result === "invalid", "a row with no contact at all is invalid", r.results[3]);
  ok(r.results[4].result !== "invalid", "a spaced 10-digit Indian mobile normalises to E.164", r.results[4]);
  ok(r.summary.invalid === 3, "three invalid rows, and the rest still imported", r.summary);
}

section("Customer CSV import — duplicate identities merge to one visitor");
{
  const p = phone(), e = email("dup");
  const rows = [
    { phone: p, email: e, name: "Meera", marketing_consent: "yes" },
    { phone: p, name: "Meera K", city: "Chennai", marketing_consent: "yes" },   // same phone
    { email: e, name: "M. Krishnan", marketing_consent: "yes" },                 // same email
  ];
  const r = await importCustomers(TID, rows, META);
  ok(r.summary.visitors === 1, "three rows, one person", r.summary);
  ok(r.summary.merged === 2, "the second and third rows are reported as merged", r.summary);
  const n = await tx([TID], (q) => q.one<{ n: number }>(`select count(*)::int n from identities where tenant_id = $1 and (phone = $2 or email = $3)`, [TID, p, e]));
  ok(n?.n === 1, "one identity row", n);
  const anon = (await anonOf(p))!;
  const links = await tx([TID], (q) => q.one<{ n: number }>(`select count(*)::int n from identity_links where tenant_id = $1 and anon_id = $2`, [TID, anon]));
  ok(links?.n === 1, "one identity_link, not three", links);
}

section("Customer CSV import — a blank cell never withdraws a real consent");
{
  const p = phone();
  await importCustomers(TID, [{ phone: p, marketing_consent: "yes" }], META);
  const anon = (await anonOf(p))!;
  const r = await importCustomers(TID, [{ phone: p, marketing_consent: "", external_id: `keep-${RUN}` }], META);
  ok(r.results[0].consentKept === true, "the existing grant was kept, not silently withdrawn", r.results[0]);
  const v = await vf(anon);
  ok(v?.has_marketing_consent === true, "the person is still activatable", v);
  const withdrawn = await tx([TID], (q) => q.one<{ n: number }>(
    `select count(*)::int n from consent_records where tenant_id = $1 and anon_id = $2 and category = 'marketing' and not granted`, [TID, anon]));
  ok(withdrawn?.n === 0, "no negative record was written over the grant", withdrawn);
}

section("Customer CSV import — idempotent re-import");
{
  const rows = [
    { phone: phone(), name: "Idem One", marketing_consent: "yes", external_id: `idem-a-${RUN}` },
    { phone: phone(), name: "Idem Two", marketing_consent: "no", external_id: `idem-b-${RUN}` },
  ];
  const first = await importCustomers(TID, rows, META);
  const again = await importCustomers(TID, rows, META);
  ok(first.summary.imported === 2, "first pass imports both", first.summary);
  ok(again.summary.duplicate === 2 && again.summary.imported === 0, "second pass changes nothing", again.summary);

  // …and without an external_id, the row hash does the same job.
  const noId = [{ phone: phone(), name: "Hashed", marketing_consent: "yes" }];
  const h1 = await importCustomers(TID, noId, META);
  const h2 = await importCustomers(TID, noId, META);
  ok(h1.summary.imported === 1 && h2.summary.duplicate === 1, "a row with no id is deduped by its content", { h1: h1.summary, h2: h2.summary });
}

section("Customer CSV import — dry run writes nothing");
{
  const p = phone();
  const pre = previewCustomers([{ phone: p, marketing_consent: "yes" }, { phone: "x", marketing_consent: "yes" }]);
  ok(pre.summary.imported === 1 && pre.summary.invalid === 1, "the preview counts what would happen", pre.summary);
  const found = await tx([TID], (q) => q.one(`select 1 from identities where tenant_id = $1 and phone = $2`, [TID, p]));
  ok(!found, "and nothing reached the database");
}

section("Customer CSV import — 10,000 rows");
{
  const big = Array.from({ length: 10_000 }, (_, i) => ({
    phone: `+9177${String(RUN).padStart(4, "0")}${String(i).padStart(4, "0")}`,
    name: `Bulk ${i}`,
    city: i % 2 ? "Pune" : "Nagpur",
    marketing_consent: i % 3 === 0 ? "yes" : i % 3 === 1 ? "no" : "",
  }));
  const t0 = Date.now();
  const r = await importCustomers(TID, big, META);
  const ms = Date.now() - t0;
  ok(r.summary.imported === 10_000, "all ten thousand imported", r.summary);
  ok(r.summary.activatable === 3334, "exactly the consented third is activatable", r.summary.activatable);
  ok(r.summary.invalid === 0, "no row was rejected", r.summary);
  console.log(`    ${ms}ms (${Math.round(10_000 / (ms / 1000))} rows/s)`);
  ok(ms < 300_000, "finished inside five minutes", ms);
}

section("Leads CSV import — scoring, routing, backdating");
let importedLeadId: string | null = null;
const pLead = phone();
{
  const old = new Date(Date.now() - 200 * 864e5).toISOString().slice(0, 10);
  const rows = [
    { name: "Sunil Bhat", phone: pLead, model: "Volt X", city: "Pune", region: "Maharashtra", source: "showroom_walkin", created_at: old, lead_followup_consent: "yes", message: "Wants a test ride" },
    { name: "Fresh Lead", phone: phone(), model: "Volt S", city: "Kochi", region: "Kerala", source: "phone_enquiry", lead_followup_consent: "no" },
    { name: "Broken", phone: "123", lead_followup_consent: "yes" },
  ];
  const r = await importLeads(TID, rows, LEAD_META);
  ok(r.summary.created === 2, "two leads created, one rejected", r.summary);
  ok(r.summary.invalid === 1, "the malformed phone was rejected", r.summary);
  ok(r.summary.historical === 1, "the 200-day-old row is marked historical", r.summary);
  importedLeadId = r.results[0].leadId ?? null;
  ok(!!r.results[0].band, "the imported lead was scored by the existing model", r.results[0]);

  const l = await tx([TID], (q) => q.one<{ created_at: Date; sla_due_at: Date | null; dealer_id: string | null; combined_score: number | null; anon_id: string | null; identity_id: string | null }>(
    `select created_at, sla_due_at, dealer_id, combined_score::float, anon_id, identity_id from leads where tenant_id = $1 and id = $2`, [TID, importedLeadId]));
  ok(l && Date.now() - new Date(l.created_at).getTime() > 190 * 864e5, "created_at was backdated to the real enquiry date", l?.created_at);
  ok(l?.sla_due_at === null, "the SLA clock was cleared, so a year-old import is not a breach today", l?.sla_due_at);
  ok(!!l?.dealer_id, "it was still routed to a dealer", l?.dealer_id);
  ok(l?.combined_score != null, "it carries a combined score", l?.combined_score);
  ok(!!l?.anon_id && !!l?.identity_id, "it is attached to the same subject the customer import would create", { anon: l?.anon_id, id: l?.identity_id });

  const consent = await tx([TID], (q) => q.one<{ granted: boolean }>(
    `select granted from consent_records where tenant_id = $1 and anon_id = $2 and category = 'lead_followup' order by granted_at desc limit 1`, [TID, l!.anon_id]));
  ok(consent?.granted === true, "the follow-up consent from the file was recorded", consent);

  const again = await importLeads(TID, rows, LEAD_META);
  ok(again.summary.duplicate === 2 && again.summary.created === 0, "re-importing the same leads file changes nothing", again.summary);

  const pre = previewLeads(rows);
  ok(pre.summary.created === 2 && pre.summary.historical === 1, "the leads dry run agrees with the import", pre.summary);
}

section("A customer import and a leads import land on ONE visitor");
{
  const p = phone();
  await importCustomers(TID, [{ phone: p, name: "Both Ways", marketing_consent: "yes" }], META);
  const anon = (await anonOf(p))!;
  await importLeads(TID, [{ name: "Both Ways", phone: p, model: "Volt X", lead_followup_consent: "yes" }], LEAD_META);
  const l = await tx([TID], (q) => q.one<{ anon_id: string }>(`select anon_id from leads where tenant_id = $1 and phone = $2 order by created_at desc limit 1`, [TID, p]));
  ok(l?.anon_id === anon, "the lead reuses the anon id the customer import created", { lead: l?.anon_id, customer: anon });
  const n = await tx([TID], (q) => q.one<{ n: number }>(`select count(*)::int n from visitors where tenant_id = $1 and anon_id = $2`, [TID, anon]));
  ok(n?.n === 1, "one visitor, not two", n);
}

// ═════════════════════════════════════════════════════════════
section("Server-to-server events — request plumbing");
const S2S_PATH = `/api/ingest/import/events?key=${T.public_key}`;
function s2s(bodyObj: unknown, opts: { secret?: string | null; sign?: boolean; key?: string } = {}) {
  const raw = JSON.stringify(bodyObj);
  const h: Record<string, string> = { host: "localhost:4960", "content-type": "application/json", "x-forwarded-for": `198.51.100.${RUN % 200}` };
  if (opts.sign !== false) h["x-audience-signature"] = `sha256=${hmacHex(opts.secret ?? T.webhook_secret, raw)}`;
  const path = `/api/ingest/import/events?key=${opts.key ?? T.public_key}`;
  return new NextRequest(`${APP}${path}`, { method: "POST", headers: h, body: raw });
}
const P = { params: Promise.resolve({}) };
const call = async (r: NextRequest) => {
  const res = await EVENTS.POST(r, P);
  return { status: res.status, body: await res.json() as Record<string, never> };
};
const sEvent = (over: Record<string, unknown> = {}) => ({
  idempotency_key: `k-${RUN}-${++seq}`,
  type: "product_view",
  ts: new Date().toISOString(),
  url: `${APP}/models/volt-x`,
  payload: { product: "Volt X" },
  identity: { phone: phone() },
  consent: { analytics: true, marketing: true },
  ...over,
});
void S2S_PATH;

{
  const bad = await call(s2s({ events: [sEvent()] }, { sign: false }));
  ok(bad.status === 401, "an unsigned request is refused", bad);
  ok((bad.body.error as unknown as { code: string })?.code === "bad_signature", "with the contract's error shape", bad.body);

  const wrong = await call(s2s({ events: [sEvent()] }, { secret: "not-the-secret" }));
  ok(wrong.status === 401, "a wrongly signed request is refused", wrong.status);

  const unknown = await call(s2s({ events: [sEvent()] }, { key: "pk_doesnotexist000" }));
  ok(unknown.status === 404, "an unknown site key is a 404", unknown.status);
  ok((unknown.body.error as unknown as { requestId?: string })?.requestId, "every error carries a requestId", unknown.body);
}

section("Server-to-server events — validation errors use the API contract shape");
{
  const noKey = await call(s2s({ events: [{ ...sEvent(), idempotency_key: undefined }] }));
  ok(noKey.status === 422, "a missing idempotency_key is a 422", noKey.status);
  const err = noKey.body.error as unknown as { code: string; fields?: Record<string, string>; message: string };
  ok(err.code === "validation_failed", "code is validation_failed", err);
  ok(!!err.fields && Object.keys(err.fields).some((k) => k.includes("idempotency_key")), "the offending field is named", err.fields);

  const badType = await call(s2s({ events: [sEvent({ type: "Product View" })] }));
  ok(badType.status === 422, "an event type that is not lower_snake_case is a 422", badType.status);

  const empty = await call(s2s({ events: [] }));
  ok(empty.status === 422, "an empty batch is a 422", empty.status);

  const badIdentity = await call(s2s({ events: [sEvent({ identity: {} })] }));
  ok(badIdentity.status === 422, "an identity with nothing in it is a 422", badIdentity.status);
}

section("Server-to-server events — consent gate");
const pS2S = phone();
{
  const noConsent = await call(s2s({ events: [sEvent({ identity: { phone: phone() }, consent: undefined })] }));
  ok(noConsent.status === 200, "the batch itself succeeds", noConsent.status);
  const s = noConsent.body.summary as unknown as { accepted: number; dropped: number; reasons: Record<string, number> };
  ok(s.accepted === 0 && s.dropped === 1, "an event for someone with no consent on record is dropped", s);
  ok(s.reasons.no_consent === 1, "and the reason says so", s.reasons);

  const refused = await call(s2s({ events: [sEvent({ identity: { phone: phone() }, consent: { analytics: false } })] }));
  ok((refused.body.summary as unknown as { accepted: number }).accepted === 0, "an explicit analytics:false is not stored", refused.body.summary);

  const granted = await call(s2s({ events: [sEvent({ idempotency_key: `grant-${RUN}`, identity: { phone: pS2S }, consent: { analytics: true, marketing: true } })] }));
  ok((granted.body.summary as unknown as { accepted: number }).accepted === 1, "with consent in the payload it is accepted", granted.body.summary);

  // …and a later false wins over the grant already on record.
  const laterFalse = await call(s2s({ events: [sEvent({ identity: { phone: pS2S }, consent: { analytics: false } })] }));
  ok((laterFalse.body.summary as unknown as { accepted: number }).accepted === 0, "the more restrictive of payload and record wins", laterFalse.body.summary);

  const anon = (await anonOf(pS2S))!;
  const rows = await tx([TID], (q) => q.one<{ n: number }>(`select count(*)::int n from event_raw where tenant_id = $1 and anon_id = $2`, [TID, anon]));
  ok(rows?.n === 1, "exactly one event row exists for that person", rows);
}

section("Server-to-server events — category gate and idempotency");
{
  const offCategory = await call(s2s({ events: [sEvent({ type: "add_to_cart", identity: { phone: pS2S }, consent: { analytics: true } })] }));
  const s = offCategory.body.summary as unknown as { dropped: number; reasons: Record<string, number> };
  ok(s.reasons.category_disabled === 1 || s.reasons.no_consent === 1, "an event type the brand has not switched on is dropped", s.reasons);

  const key = `idem-${RUN}`;
  const one = await call(s2s({ events: [sEvent({ idempotency_key: key, identity: { phone: pS2S }, consent: { analytics: true } })] }));
  const two = await call(s2s({ events: [sEvent({ idempotency_key: key, identity: { phone: pS2S }, consent: { analytics: true } })] }));
  ok((one.body.summary as unknown as { accepted: number }).accepted === 1, "first delivery accepted", one.body.summary);
  ok((two.body.summary as unknown as { duplicates: number }).duplicates === 1, "a retry with the same key is a duplicate", two.body.summary);
  const anonS2S = (await anonOf(pS2S))!;
  const n = await tx([TID], (q) => q.one<{ n: number }>(`select count(*)::int n from event_raw where tenant_id = $1 and anon_id = $2`, [TID, anonS2S]));
  ok(n?.n === 2, "and no second row was written", n);

  const future = await call(s2s({ events: [sEvent({ ts: new Date(Date.now() + 864e5).toISOString(), identity: { phone: pS2S }, consent: { analytics: true } })] }));
  ok((future.body.summary as unknown as { reasons: Record<string, number> }).reasons.invalid_ts === 1, "a timestamp in the future is dropped", future.body.summary);

  const noPii = await tx([TID], (q) => q.q<{ payload: Record<string, unknown> }>(
    `select payload from event_raw where tenant_id = $1 and anon_id = $2`, [TID, anonS2S]));
  ok(noPii.every((r) => !JSON.stringify(r.payload).includes(pS2S)), "the phone number never reached an event payload");
}

// ═════════════════════════════════════════════════════════════
section("Rollups are produced from imported data");
{
  const anon = (await anonOf(pS2S))!;
  const before = await tx([TID], (q) => q.one<{ n: number }>(`select count(*)::int n from session_rollup where tenant_id = $1 and anon_id = $2`, [TID, anon]));
  await runRollup(TID, "manual");
  const sr = await tx([TID], (q) => q.one<{ n: number; pv: number }>(
    `select count(*)::int n, coalesce(sum(events), 0)::int pv from session_rollup where tenant_id = $1 and anon_id = $2`, [TID, anon]));
  ok((sr?.n ?? 0) > (before?.n ?? 0), "the server-sent events produced a session rollup", { before, after: sr });
  const v = await vf(anon);
  ok(!!v, "and a visitor feature vector");
  ok(v?.has_analytics_consent === true, "with the consent flags the Rollup Engine derives", v);

  // A customer with no events at all is still a first-class member of the audience.
  const anonA = (await anonOf(pA))!;
  const vA = await vf(anonA);
  ok(vA?.has_marketing_consent === true, "an imported customer with zero events keeps a feature vector through a rollup", vA);
  ok(vA?.funnel_stage === "aware", "sitting honestly at the 'aware' stage rather than being invented into 'intent'", vA);

  const ev = await tx([TID], (q) => q.one<{ n: number }>(
    `select count(*)::int n from event_rollup where tenant_id = $1 and period = 'day' and metric = 'product_views'`, [TID]));
  ok((ev?.n ?? 0) > 0, "day-level event rollups exist for the imported product views", ev);
}

section("Imported customers reach audience activation — consent-gated");
{
  const seg = await tx([TID], async (q) => {
    const s = await q.one<{ id: string }>(
      `insert into segments (tenant_id, name, kind, definition, size) values ($1,$2,'rule','{}'::jsonb,0) returning id`,
      [TID, `notag-test-${RUN}`]);
    const anons = await q.q<{ anon_id: string }>(
      `select anon_id from visitor_features where tenant_id = $1 and anon_id like 'i_%' limit 500`, [TID]);
    for (const a of anons) {
      await q.q(`insert into segment_members (tenant_id, segment_id, anon_id) values ($1,$2,$3) on conflict do nothing`, [TID, s!.id, a.anon_id]);
    }
    await q.q(`update segments set size = $3 where tenant_id = $1 and id = $2`, [TID, s!.id, anons.length]);
    return { id: s!.id, n: anons.length };
  });
  ok(seg.n > 0, "a segment of imported-only visitors exists", seg);
  const built = await tx([TID], (q) => buildAudience(q, TID, seg.id, "google_ads"));
  ok(built.counts.eligible > 0, "consented imported customers are uploadable with no tag ever", built.counts);
  ok(built.counts.excluded_no_consent > 0, "and the ones without consent are excluded, not silently included", built.counts);
  ok(built.rows.every((r) => (!r.email || /^[a-f0-9]{64}$/.test(r.email)) && (!r.phone || /^[a-f0-9]{64}$/.test(r.phone))), "only SHA-256 digests leave");
  await tx([TID], (q) => q.q(`delete from segments where tenant_id = $1 and id = $2`, [TID, seg.id]));
}

// ═════════════════════════════════════════════════════════════
section("DPDP — erasure covers imported rows");
{
  const p = phone(), e = email("erase");
  await importCustomers(TID, [{ phone: p, email: e, name: "Erase Me", marketing_consent: "yes" }], META);
  await importLeads(TID, [{ name: "Erase Me", phone: p, model: "Volt X", lead_followup_consent: "yes" }], LEAD_META);
  const anon = (await anonOf(p))!;
  await call(s2s({ events: [sEvent({ identity: { phone: p }, consent: { analytics: true } })] }));

  const before = await tx([TID], (q) => q.one<{ vis: number; ids: number; links: number; cons: number; feats: number; leads: number; ev: number }>(
    `select (select count(*) from visitors where tenant_id=$1 and anon_id=$2)::int vis,
            (select count(*) from identities where tenant_id=$1 and phone=$3)::int ids,
            (select count(*) from identity_links where tenant_id=$1 and anon_id=$2)::int links,
            (select count(*) from consent_records where tenant_id=$1 and anon_id=$2)::int cons,
            (select count(*) from visitor_features where tenant_id=$1 and anon_id=$2)::int feats,
            (select count(*) from leads where tenant_id=$1 and phone=$3)::int leads,
            (select count(*) from event_raw where tenant_id=$1 and anon_id=$2)::int ev`, [TID, anon, p]));
  ok(before && before.vis && before.ids && before.links && before.cons && before.feats && before.leads && before.ev, "the imported person exists across every table", before);

  const res = await eraseSubject(TID, { type: "phone", value: p }, null);
  ok(res.matched, "erasure by phone matched the imported person", res.counts);

  const after = await tx([TID], (q) => q.one<{ vis: number; ids: number; links: number; cons: number; feats: number; leads: number; ev: number }>(
    `select (select count(*) from visitors where tenant_id=$1 and anon_id=$2)::int vis,
            (select count(*) from identities where tenant_id=$1 and phone=$3)::int ids,
            (select count(*) from identity_links where tenant_id=$1 and anon_id=$2)::int links,
            (select count(*) from consent_records where tenant_id=$1 and anon_id=$2)::int cons,
            (select count(*) from visitor_features where tenant_id=$1 and anon_id=$2)::int feats,
            (select count(*) from leads where tenant_id=$1 and phone=$3)::int leads,
            (select count(*) from event_raw where tenant_id=$1 and anon_id=$2)::int ev`, [TID, anon, p]));
  ok(after && !after.vis && !after.ids && !after.links && !after.cons && !after.feats && !after.leads && !after.ev, "every trace is gone", after);
}

section("DPDP — imported rows hold no clear identifiers outside the identity layer");
{
  const receipts = await tx([TID], (q) => q.q<{ idem_sha256: string }>(`select idem_sha256 from import_receipts where tenant_id = $1 limit 50`, [TID]));
  ok(receipts.length > 0 && receipts.every((r) => /^[a-f0-9]{64}$/.test(r.idem_sha256)), "idempotency keys are stored hashed, never raw", receipts[0]);
  const batches = await tx([TID], (q) => q.q<{ counts: Record<string, unknown>; lawful_basis: string; consent_source: string }>(
    `select counts, lawful_basis, consent_source from import_batches where tenant_id = $1 order by created_at desc limit 5`, [TID]));
  ok(batches.length > 0 && batches.every((b) => !!b.lawful_basis && !!b.consent_source), "every batch records a lawful basis and where the notice was given", batches[0]);
}

section("DPDP — retention purges imported rows on the same policy as collected ones");
{
  const p = phone();
  await importCustomers(TID, [{ phone: p, name: "Old Contact", marketing_consent: "yes", first_seen: "2021-01-05", consent_at: "2021-01-05" }], META);
  const anon = (await anonOf(p))!;
  await tx([TID], (q) => q.q(`update identities set created_at = now() - interval '1500 days' where tenant_id = $1 and phone = $2`, [TID, p]));
  await tx([TID], (q) => q.q(`update identity_links set linked_at = now() - interval '1500 days' where tenant_id = $1 and anon_id = $2`, [TID, anon]));
  await tx([TID], (q) => q.q(
    `insert into retention_policies (tenant_id, data_category, days) values ($1,'identity',400),($1,'consent_records',400)
     on conflict (tenant_id, data_category) do update set days = excluded.days`, [TID]).catch(() => {}));
  const out = await runRetention(TID);
  ok((out.identity ?? 0) >= 1, "the aged imported identity was purged by the identity policy", out);
  ok((out.consent_records ?? 0) >= 1, "and its backdated consent record by the consent policy", out);
  const left = await tx([TID], (q) => q.one<{ n: number }>(`select count(*)::int n from identities where tenant_id = $1 and phone = $2`, [TID, p]));
  ok(left?.n === 0, "nothing of it is left", left);
}

// ═════════════════════════════════════════════════════════════
section("GTM artefacts");
{
  const g = gtmPayload({ publicKey: T.public_key, cnameHost: null, cnameStatus: "pending", appOrigin: APP }, T.name, T.slug);
  ok(g.tag.html.includes(T.public_key), "the tag body carries this brand's public key", T.public_key);
  ok(g.tag.html.includes(`${APP}/s/${T.public_key}/sdk.js`), "and points at this brand's SDK URL");
  ok(!g.tag.html.includes(T.webhook_secret), "the webhook secret is nowhere in it");
  ok(!/secret|api[_-]?key|password|token/i.test(g.tag.html), "and no secret-shaped word appears at all", g.tag.html.slice(0, 120));
  ok(g.steps.length >= 6 && g.steps.some((s) => /All Pages/i.test(s.do)), "the click-path names the All Pages trigger");
  ok(g.consent.withCmp.types.includes("analytics_storage"), "Consent Mode guidance gates on analytics_storage", g.consent.withCmp.types);
  ok(/answers twice|no way to hand/i.test(g.consent.caveat), "and is honest about the double-prompt with a CMP");

  const json = containerExportJson(g.tag, T.name);
  const parsed = JSON.parse(json) as ReturnType<typeof containerExport>;
  ok(parsed.exportFormatVersion === 2, "exportFormatVersion is the number 2, as GTM emits it", parsed.exportFormatVersion);
  ok(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(parsed.exportTime), "exportTime uses GTM's space-separated format", parsed.exportTime);
  const tag = parsed.containerVersion.tag[0];
  ok(tag.type === "html", "the tag type is the lowercase 'html'", tag.type);
  ok(tag.parameter[0].key === "html" && tag.parameter[0].type === "TEMPLATE", "the body parameter is TEMPLATE/html", tag.parameter[0]);
  ok(tag.parameter[1].key === "supportDocumentWrite" && tag.parameter[1].value === "false", "supportDocumentWrite is the STRING 'false'", tag.parameter[1]);
  ok(tag.firingTriggerId[0] === ALL_PAGES_TRIGGER_ID, "it fires on the reserved All Pages trigger id", tag.firingTriggerId);
  ok(!("trigger" in parsed.containerVersion), "and does not invent a trigger object for it — GTM's own exports do not either");
  ok(parsed.containerVersion.container.usageContext[0] === "WEB", "usageContext is WEB", parsed.containerVersion.container.usageContext);
  ok(json.includes("<\\/script>"), "closing script tags are escaped the way GTM escapes them");
  ok(!json.includes(T.webhook_secret), "the container file contains no secret");
  ok(parsed.containerVersion.tag[0].parameter[0].value.includes(T.public_key), "and does carry the right brand key");
}

section("Edge / proxy artefacts");
{
  const e = edgePayload({ proxyHost: `collect.${T.domain ?? "example.com"}`, upstream: APP, publicKey: T.public_key, domain: T.domain }, APP);
  ok(e.worker.includes("x-forwarded-host"), "the Worker forwards the host Audience+ needs to scope the cookie");
  ok(e.worker.includes("x-forwarded-proto"), "and the protocol");
  ok(/ALLOW|\^\\\/\(c\|s\)/.test(e.worker), "it only proxies /c/ and /s/, so it cannot become an open proxy");
  ok(e.snippet.includes(`collect.${T.domain ?? "example.com"}`), "the proxy snippet points at the proxy host, not the app origin");
  ok(/does not put anything on your pages/i.test(e.warning), "the warning says a proxy alone collects nothing", e.warning);
  ok(e.workerWithInject.includes("HTMLRewriter"), "the edge-include variant injects via HTMLRewriter");
  ok(e.nginx.includes("X-Forwarded-Host"), "the nginx config sets the same headers");
  ok(e.cloudflare.length >= 4, "and there are Cloudflare steps", e.cloudflare.length);
}

// ═════════════════════════════════════════════════════════════
section("No-tag mode changes behaviour, not just copy");
{
  const start = await getCollectionMode(TID);
  ok(start === "sdk", "brands default to the tag path", start);

  await setCollectionMode(TID, "none");
  const st = await modeState(TID);
  ok(st.mode === "none" && st.tagless, "the mode is stored on the brand's settings JSON", st.mode);
  ok(st.suppress.cnameAlert && st.suppress.domainStep && st.suppress.firstEventNag, "the setup checks are stood down", st.suppress);

  const t = await tx([TID], (q) => q.one<{ settings: Record<string, unknown> }>(`select settings from tenants where id = $1`, [TID]));
  ok(t?.settings.test_mode === true, "test_mode is set, which the setup wizard already honours as 'this CNAME will never verify'", t?.settings);
  ok(t?.settings.collection_mode === "none", "and no new table was needed", t?.settings);

  const { setupState } = await import("../src/server/settings");
  const s = await setupState(TID);
  const domain = s.steps.find((x) => x.key === "domain")!;
  ok(domain.testMode === true, "setupState now reports the domain step as non-blocking", domain);

  ok(st.works.length + st.missing.length === CAPABILITIES.length, "every capability is classified — nothing is left vague", { works: st.works.length, missing: st.missing.length });
  ok(st.works.some((c) => c.key === "activation") && st.works.some((c) => c.key === "lead_scoring"), "activation and lead scoring are listed as working");
  ok(st.missing.some((c) => c.key === "sessions") && st.missing.some((c) => c.key === "s2s_research"), "session rollups and the on-site research leg are listed as not working");
  ok(st.missing.some((c) => c.key === "consent_at_source"), "and so is consent captured at source");
  ok(st.imported.customers > 10_000, "the panel knows how much has been imported", st.imported);

  await setCollectionMode(TID, "gtm");
  const back = await tx([TID], (q) => q.one<{ settings: Record<string, unknown> }>(`select settings from tenants where id = $1`, [TID]));
  ok(back?.settings.test_mode === undefined, "switching back to a tag path clears test_mode again, because the CNAME matters again", back?.settings);
  ok((await modeState(TID)).tagless === false, "and GTM is not a tagless mode — it loses nothing");
  await setCollectionMode(TID, "sdk");
}

console.log(`\n${fail ? "✗" : "✓"} ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
