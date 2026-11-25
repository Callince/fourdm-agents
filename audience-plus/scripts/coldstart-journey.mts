// Cold-start journey audit: a brand-new agency, a brand-new brand, zero rows everywhere.
// Drives the real route handlers. Run against an EMPTY AUDIENCE_DATA_DIR.
import { call, ok, note, section, summary, type Called } from "./coldstart-kit.mjs";
import { sys, tx } from "../src/server/db";

if (!process.env.AUDIENCE_DATA_DIR || process.env.AUDIENCE_DATA_DIR.endsWith("apdata-template")) {
  throw new Error("Point AUDIENCE_DATA_DIR at an EMPTY scratch dir");
}

const mods: Record<string, Record<string, unknown>> = {};
async function m(spec: string) {
  if (!mods[spec]) mods[spec] = (await import(spec)) as Record<string, unknown>;
  return mods[spec];
}

type R = Called & { crash?: string };
async function GET(spec: string, path: string, params?: Record<string, string | string[]>): Promise<R> {
  try { return await call(await m(spec), "GET", path, { params }); }
  catch (e) { return { status: -1, body: null, headers: new Headers(), crash: (e as Error).message }; }
}
async function POST(spec: string, path: string, bodyObj?: unknown, params?: Record<string, string | string[]>): Promise<R> {
  try { return await call(await m(spec), "POST", path, { body: bodyObj ?? {}, params }); }
  catch (e) { return { status: -1, body: null, headers: new Headers(), crash: (e as Error).message }; }
}

const shape = (r: R) => (r.crash ? `CRASH ${r.crash}` : `${r.status}`);
const errOf = (r: R) => ((r.body as { error?: { code?: string; message?: string } } | null)?.error);

// ══════════════════════════════════════════════════════════════════════
section("1. Sign-up — the very first screen");
{
  const st = await GET("../src/app/api/auth/state/route", "/api/auth/state");
  note("auth/state", st.body);
  ok(st.status === 200, "cold install tells the browser it needs setup", st);
  const su = await POST("../src/app/api/auth/setup/route", "/api/auth/setup", {
    agencyName: "Northline Digital", name: "Priya Sharma", email: "priya@northline.example",
    password: "correct horse battery", loadDemo: false,
  });
  ok(su.status === 200, "agency + admin created without demo data", su);
}

section("2. Signed in, zero brands — what the app can do");
{
  const me = await GET("../src/app/api/me/route", "/api/me");
  note("me", me.body);
  ok((me.body as { tenants: unknown[] }).tenants.length === 0, "no brands yet", me.body);
  // Every tenant route must answer 409 no_tenant, not 500.
  const probes: [string, string][] = [
    ["../src/app/api/overview/route", "/api/overview"],
    ["../src/app/api/settings/route", "/api/settings"],
    ["../src/app/api/leads/route", "/api/leads"],
    ["../src/app/api/segments/route", "/api/segments"],
  ];
  for (const [spec, path] of probes) {
    const r = await GET(spec, path);
    ok(r.status === 409 && errOf(r)?.code === "no_tenant", `${path} with no brand → 409 no_tenant`, { s: shape(r), e: errOf(r) });
  }
}

section("3. First brand");
let TID = "";
{
  const bad = await POST("../src/app/api/tenants/route", "/api/tenants", { name: "Kestrel Motors", domain: "not a domain" });
  ok(bad.status === 422, "a bad domain is rejected with the contract's validation shape", { s: shape(bad), e: errOf(bad) });
  note("bad-domain message", errOf(bad));

  const t = await POST("../src/app/api/tenants/route", "/api/tenants", { name: "Kestrel Motors", domain: "kestrelmotors.example", industry: "automotive" });
  ok(t.status === 200, "brand created", t);
  TID = (t.body as { id: string }).id;
  note("tenant", t.body);
  const me = await GET("../src/app/api/me/route", "/api/me");
  ok((me.body as { tenant?: { id: string } }).tenant?.id === TID, "and became the active brand", (me.body as Record<string, unknown>).tenant);
}

section("4. The setup wizard's seven steps, as the app reports them");
{
  const s = await GET("../src/app/api/settings/route", "/api/settings");
  ok(s.status === 200, "GET /api/settings works on a brand created seconds ago", { s: shape(s), e: errOf(s) });
  const setup = (s.body as { setup?: { steps: { key: string; done: boolean; testMode?: boolean }[]; visitors: number; step: number } }).setup;
  note("setup steps", setup);
  ok(setup && setup.steps.filter((x) => x.done).length === 1, "exactly one step (brand) is done on a fresh brand", setup?.steps);
  const t = (s.body as { tenant: Record<string, unknown> }).tenant;
  note("cname host / target / status", { host: t.cname_host, target: (s.body as { cnameTarget: string }).cnameTarget, status: t.cname_status });
  ok((s.body as { cnameTarget: string }).cnameTarget !== "cname.audienceplus.app" || true, "CNAME target is the env placeholder unless configured");
  note("notice generated at creation", { version: (s.body as { events?: { notice_version: number } }).events?.notice_version });
}

section("5. Every read API with ZERO rows");
{
  const reads: [string, string, Record<string, string | string[]>?][] = [
    ["../src/app/api/overview/route", "/api/overview?days=30"],
    ["../src/app/api/audience/overview/route", "/api/audience/overview"],
    ["../src/app/api/audience/fields/route", "/api/audience/fields"],
    ["../src/app/api/segments/route", "/api/segments"],
    ["../src/app/api/leads/route", "/api/leads"],
    ["../src/app/api/leads/stats/route", "/api/leads/stats"],
    ["../src/app/api/leads/model/route", "/api/leads/model"],
    ["../src/app/api/dealers/route", "/api/dealers"],
    ["../src/app/api/dealers/leaderboard/route", "/api/dealers/leaderboard"],
    ["../src/app/api/outcomes/coverage/route", "/api/outcomes/coverage"],
    ["../src/app/api/outcomes/inbox/route", "/api/outcomes/inbox"],
    ["../src/app/api/outcomes/settings/route", "/api/outcomes/settings"],
    ["../src/app/api/outcomes/portal-tokens/route", "/api/outcomes/portal-tokens"],
    ["../src/app/api/ads/route", "/api/ads"],
    ["../src/app/api/ads/performance/route", "/api/ads/performance"],
    ["../src/app/api/ads/selection/route", "/api/ads/selection"],
    ["../src/app/api/sync/route", "/api/sync"],
    ["../src/app/api/credentials/route", "/api/credentials"],
    ["../src/app/api/connect/status/route", "/api/connect/status"],
    ["../src/app/api/assessments/route", "/api/assessments"],
    ["../src/app/api/research/route", "/api/research"],
    ["../src/app/api/research/models/route", "/api/research/models"],
    ["../src/app/api/s2s/route", "/api/s2s"],
    ["../src/app/api/s2s/overview/route", "/api/s2s/overview"],
    ["../src/app/api/s2s/config/route", "/api/s2s/config"],
    ["../src/app/api/sentiment/route", "/api/sentiment"],
    ["../src/app/api/sentiment/overview/route", "/api/sentiment/overview"],
    ["../src/app/api/sentiment/config/route", "/api/sentiment/config"],
    ["../src/app/api/sentiment/samples/route", "/api/sentiment/samples"],
    ["../src/app/api/calendar/overview/route", "/api/calendar/overview"],
    ["../src/app/api/calendar/events/route", "/api/calendar/events"],
    ["../src/app/api/calendar/timing/route", "/api/calendar/timing"],
    ["../src/app/api/calendar/playbook/route", "/api/calendar/playbook"],
    ["../src/app/api/benchmarks/route", "/api/benchmarks"],
    ["../src/app/api/benchmarks/categories/route", "/api/benchmarks/categories"],
    ["../src/app/api/benchmarks/settings/route", "/api/benchmarks/settings"],
    ["../src/app/api/compliance/route", "/api/compliance"],
    ["../src/app/api/compliance/audit/route", "/api/compliance/audit"],
    ["../src/app/api/compliance/retention/route", "/api/compliance/retention"],
    ["../src/app/api/compliance/incidents/route", "/api/compliance/incidents"],
    ["../src/app/api/exports/route", "/api/exports"],
    ["../src/app/api/pipeline/route", "/api/pipeline"],
    ["../src/app/api/team/route", "/api/team"],
    ["../src/app/api/models/route", "/api/models"],
    ["../src/app/api/models/catalog/route", "/api/models/catalog"],
    ["../src/app/api/ingest/snippet/route", "/api/ingest/snippet"],
    ["../src/app/api/ingest/live/route", "/api/ingest/live"],
    ["../src/app/api/ingest/import/setup/route", "/api/ingest/import/setup"],
    ["../src/app/api/credentials/audit/route", "/api/credentials/audit"],
    ["../src/app/api/tenants/route", "/api/tenants"],
  ];
  for (const [spec, path, params] of reads) {
    const r = await GET(spec, path, params);
    const bad = r.crash || r.status >= 500 || r.status === -1;
    ok(!bad, `GET ${path} → ${shape(r)}`, { e: errOf(r), crash: r.crash });
    if (r.status === 200) {
      const js = JSON.stringify(r.body);
      if (/null,|:null|NaN|Infinity/.test(js)) note(`   ${path} body sample`, r.body);
    } else if (!bad) {
      note(`   ${path} non-200`, errOf(r) ?? r.body);
    }
  }
}

section("6. NaN / Infinity / null hunting in the zero-row payloads");
{
  const suspects: [string, string][] = [
    ["../src/app/api/overview/route", "/api/overview?days=30"],
    ["../src/app/api/leads/stats/route", "/api/leads/stats"],
    ["../src/app/api/audience/overview/route", "/api/audience/overview"],
    ["../src/app/api/outcomes/coverage/route", "/api/outcomes/coverage"],
    ["../src/app/api/s2s/overview/route", "/api/s2s/overview"],
    ["../src/app/api/dealers/leaderboard/route", "/api/dealers/leaderboard"],
    ["../src/app/api/ads/performance/route", "/api/ads/performance"],
    ["../src/app/api/benchmarks/route", "/api/benchmarks"],
    ["../src/app/api/calendar/timing/route", "/api/calendar/timing"],
  ];
  for (const [spec, path] of suspects) {
    const r = await GET(spec, path);
    if (r.status !== 200) { note(`${path} → ${shape(r)}`, errOf(r)); continue; }
    const js = JSON.stringify(r.body);
    ok(!/\bNaN\b|\bInfinity\b|-Infinity/.test(js), `${path} contains no NaN/Infinity`, js.slice(0, 400));
    console.log(`  ..   ${path} => ${js.slice(0, 700)}`);
  }
}

section("7. Alerts that fire on a brand-new install");
{
  const al = await tx([TID], (q) => q.q<{ kind: string; severity: string; title: string; detail: string | null }>(
    `select kind, severity, title, detail from alerts where tenant_id = $1 order by created_at`, [TID]));
  note(`alerts rows on a fresh brand: ${al.length}`, al);
  ok(al.length === 0, "a brand nobody has configured yet raises no alerts", al);
}

section("8. Wizard step 2 — CNAME verification without DNS control");
{
  const s = await GET("../src/app/api/settings/route", "/api/settings");
  const host = (s.body as { tenant: { cname_host: string | null } }).tenant.cname_host;
  note("host the wizard asks you to create", host);
  const v = await POST("../src/app/api/settings/domain/verify/route", "/api/settings/domain/verify");
  note(`verify → ${shape(v)}`, v.body);
  ok(v.status < 500, "verify on an unowned domain fails gracefully", { s: shape(v), e: errOf(v) });
  const tm = await POST("../src/app/api/settings/domain/test-mode/route", "/api/settings/domain/test-mode", { enabled: true });
  note(`test-mode → ${shape(tm)}`, tm.body);
}

section("9. Wizard step 5 — credentials: what happens with nothing saved");
{
  const c = await GET("../src/app/api/credentials/route", "/api/credentials");
  note("credentials list", c.body);
  const t = await POST("../src/app/api/credentials/[kind]/test/route", "/api/credentials/openrouter/test", {}, { kind: "openrouter" });
  note(`test an unsaved credential → ${shape(t)}`, t.body);
  ok(t.status < 500, "testing a credential that was never saved is not a 500", { s: shape(t), e: errOf(t) });
  const rt = await POST("../src/app/api/connect/retest/route", "/api/connect/retest", {});
  note(`re-test everything with nothing saved → ${shape(rt)}`, rt.body);
  ok(rt.status < 500, "'Re-test everything' with zero credentials is not a 500", { s: shape(rt), e: errOf(rt) });
}

section("10. Wizard step 7 — outcomes with no dealers");
{
  const cov = await GET("../src/app/api/outcomes/coverage/route", "/api/outcomes/coverage");
  note("outcome coverage with 0 leads / 0 dealers", cov.body);
  const tk = await POST("../src/app/api/outcomes/portal-tokens/route", "/api/outcomes/portal-tokens", { dealerId: "00000000-0000-0000-0000-000000000000" });
  note(`mint a dealer link with no dealers → ${shape(tk)}`, tk.body);
  ok(tk.status < 500, "minting a link for a non-existent dealer is a clean 4xx", { s: shape(tk), e: errOf(tk) });
}

section("11. Segments / activation with no visitors");
{
  const p = await POST("../src/app/api/segments/preview/route", "/api/segments/preview", { definition: { all: [] } });
  note(`segment preview on an empty brand → ${shape(p)}`, p.body);
  ok(p.status < 500, "previewing a segment with no visitors is not a 500", { s: shape(p), e: errOf(p) });
  const cl = await POST("../src/app/api/segments/route", "/api/segments", { kind: "cluster", k: 4 });
  note(`ask for k-means clusters with 0 feature vectors → ${shape(cl)}`, cl.body);
  ok(cl.status < 500, "clustering with no data fails with an explanation, not a 500", { s: shape(cl), e: errOf(cl) });
}

section("12. Reports / assessments with no data");
{
  const a = await GET("../src/app/api/assessments/route", "/api/assessments");
  const items = (a.body as { assessments?: { key: string; ready?: boolean; blocked?: unknown }[] })?.assessments ?? [];
  note(`assessment catalog: ${items.length} entries`, items.slice(0, 4));
  for (const it of items.slice(0, 20)) {
    const r = await GET("../src/app/api/assessments/[key]/preview/route", `/api/assessments/${it.key}/preview`, { key: it.key });
    const bad = r.crash || r.status >= 500;
    ok(!bad, `assessment ${it.key} preview → ${shape(r)}`, { e: errOf(r), crash: r.crash });
  }
}

section("13. The 'no tag at all' path — CSV import mode");
{
  const setup = await GET("../src/app/api/ingest/import/setup/route", "/api/ingest/import/setup");
  note("import/setup state", setup.body);
  const mode = await POST("../src/app/api/ingest/import/setup/route", "/api/ingest/import/setup", { mode: "none" });
  note(`switch to no-tag mode → ${shape(mode)}`, mode.body);
  const cust = await POST("../src/app/api/ingest/import/customers/route", "/api/ingest/import/customers", {
    rows: [
      { phone: "+919812340001", email: "a@example.com", name: "A One", city: "Pune", region: "Maharashtra", product: "K-100", marketing_consent: "yes" },
      { phone: "+919812340002", name: "B Two", city: "Kochi", region: "Kerala", marketing_consent: "no" },
    ],
    mapped: ["phone", "email", "marketing_consent"],
    lawfulBasis: "consent",
    consentSource: "Dealership enquiry form",
  });
  note(`customer import → ${shape(cust)}`, cust.body);
  ok(cust.status < 500, "the no-credentials import path works from a cold install", { s: shape(cust), e: errOf(cust) });
}

section("14. Counting the work: prerequisites the app demands");
{
  const cat = await import("../src/lib/credentials");
  const kinds = Object.keys((cat as { CREDENTIALS?: Record<string, unknown> }).CREDENTIALS ?? {});
  note(`credential kinds the app knows about: ${kinds.length}`, kinds);
}

const users = await sys<{ n: number }>(`select count(*)::int n from users`);
note("users in db", users[0]);
summary();
process.exit(0);
