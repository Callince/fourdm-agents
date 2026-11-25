// Cold-start audit, part 3: the dead-ends, the wizard's completability, and the honest
// minimum path to first value. Run against an EMPTY AUDIENCE_DATA_DIR.
import { call, ok, note, section, summary, type Called } from "./coldstart-kit.mjs";
import { sys, tx } from "../src/server/db";
import { CREDENTIAL_KINDS } from "../src/lib/credentials";

if (!process.env.AUDIENCE_DATA_DIR || process.env.AUDIENCE_DATA_DIR.endsWith("apdata-template")) {
  throw new Error("Point AUDIENCE_DATA_DIR at an EMPTY scratch dir");
}

const mods: Record<string, Record<string, unknown>> = {};
async function m(spec: string) { if (!mods[spec]) mods[spec] = (await import(spec)) as Record<string, unknown>; return mods[spec]; }
type R = Called & { crash?: string };
const wrap = async (f: () => Promise<Called>): Promise<R> => {
  try { return await f(); } catch (e) { return { status: -1, body: null, headers: new Headers(), crash: (e as Error).message }; }
};
const M = (method: "GET" | "POST" | "PUT" | "PATCH") => async (spec: string, path: string, b?: unknown, params?: Record<string, string | string[]>) =>
  wrap(async () => call(await m(spec), method, path, { body: method === "GET" ? undefined : (b ?? {}), params }));
const GET = async (spec: string, path: string, params?: Record<string, string | string[]>) => M("GET")(spec, path, undefined, params);
const POST = M("POST"); const PUT = M("PUT");
const shape = (r: R) => (r.crash ? `CRASH ${r.crash}` : `${r.status}`);
const errOf = (r: R) => (r.body as { error?: { code?: string; message?: string; hint?: string } } | null)?.error;

await POST("../src/app/api/auth/setup/route", "/api/auth/setup", {
  agencyName: "Northline Digital", name: "Priya Sharma", email: "priya@northline.example",
  password: "correct horse battery", loadDemo: false,
});

// ══════════════════════════════════════════════════════════════════════
section("BLOCKER TEST 1 — a brand created with no website domain");
{
  // The Add-a-brand dialog does not mark "Website domain" as required, and the API allows "".
  const t = await POST("../src/app/api/tenants/route", "/api/tenants", { name: "Harrow Estates" });
  ok(t.status === 200, "a brand with no domain is accepted", t.body);
  const s = await GET("../src/app/api/settings/route", "/api/settings");
  const tn = (s.body as { tenant: { cname_host: string | null; cname_status: string; settings: Record<string, unknown> } }).tenant;
  const setup = (s.body as { setup: { steps: { key: string; done: boolean; testMode?: boolean }[] } }).setup;
  const domainStep = setup.steps.find((x) => x.key === "domain")!;
  ok(tn.cname_host === null, "cname_host is null, so the DomainPanel renders only a sentence", tn.cname_host);
  ok(domainStep.done === false && domainStep.testMode === false,
    "…and the wizard's step 2 is neither done nor in test mode → Continue is disabled", domainStep);
  const v = await POST("../src/app/api/settings/domain/verify/route", "/api/settings/domain/verify");
  ok(v.status === 400, "Verify DNS refuses: there is no host to verify", errOf(v));
  note("verify message", errOf(v));
  const tm = await POST("../src/app/api/settings/domain/test-mode/route", "/api/settings/domain/test-mode");
  ok(tm.status === 200, "the test-mode API works fine — it is only the BUTTON that the UI hides when cname_host is null", tm.body);
  const s2 = await GET("../src/app/api/settings/route", "/api/settings");
  ok((s2.body as { setup: { steps: { key: string; testMode?: boolean }[] } }).setup.steps.find((x) => x.key === "domain")!.testMode === true,
    "once test mode is on by API, step 2 unblocks — proving the dead-end is purely the hidden control");
}

// ══════════════════════════════════════════════════════════════════════
section("Brand #2, with a domain — walk the seven wizard steps for real");
let TID = "";
{
  const t = await POST("../src/app/api/tenants/route", "/api/tenants", { name: "Kestrel Motors", domain: "kestrelmotors.example", industry: "automotive" });
  TID = (t.body as { id: string }).id;
  const steps = async () => {
    const s = await GET("../src/app/api/settings/route", "/api/settings");
    return (s.body as { setup: { steps: { key: string; done: boolean; testMode?: boolean }[] } }).setup.steps;
  };
  note("step 1 brand", (await steps()).map((x) => `${x.key}:${x.done ? "done" : "-"}${x.testMode ? "(test)" : ""}`).join(" "));

  // step 2
  const v = await POST("../src/app/api/settings/domain/verify/route", "/api/settings/domain/verify");
  note(`step 2 verify against a domain we do not own → ${shape(v)}`, v.body);
  await POST("../src/app/api/settings/domain/test-mode/route", "/api/settings/domain/test-mode");
  // step 3 consent
  const c = await PUT("../src/app/api/settings/consent/route", "/api/settings/consent", { banner: { position: "bottom", accent: "#7c3aed", contact: "privacy@kestrelmotors.example" }, overrides: {} });
  ok(c.status === 200, "step 3: saving the banner marks consent reviewed", c.body);
  // step 4 events
  const e = await PUT("../src/app/api/settings/events/route", "/api/settings/events", { enabled: ["core", "research", "forms"], customRules: [] });
  note(`step 4 events → ${shape(e)}`, e.body);
  if (e.status !== 200) note("  events rejected — category keys are not what the UI offers", errOf(e));
  // step 5 credentials — cannot be completed without a real key
  const st5 = (await steps()).find((x) => x.key === "credentials")!;
  ok(st5.done === false, "step 5 stays incomplete: 'done' requires a credential whose live test passed", st5);
  // step 6 team
  const t6 = await POST("../src/app/api/settings/step/route", "/api/settings/step", { step: 7, reviewed: "team_reviewed" });
  ok(t6.status === 200, "step 6: the wizard itself marks team reviewed on Continue", t6.body);
  // step 7 outcomes
  const st7 = (await steps()).find((x) => x.key === "outcomes")!;
  ok(st7.done === false, "step 7 stays incomplete until a dealer link / DMS feed / outcome exists", st7);
  note("after the whole wizard", (await steps()).map((x) => `${x.key}:${x.done ? "done" : "-"}${x.testMode ? "(test)" : ""}`).join(" "));
}

section("What the Install tab can give you with an unverified CNAME");
{
  const sn = await GET("../src/app/api/ingest/snippet/route", "/api/ingest/snippet");
  note(`snippet → ${shape(sn)}`, typeof sn.body === "object" ? JSON.stringify(sn.body).slice(0, 700) : String(sn.body).slice(0, 400));
  const gtm = await GET("../src/app/api/ingest/import/setup/container/route", "/api/ingest/import/setup/container");
  note(`GTM container export → ${shape(gtm)}`, typeof gtm.body === "string" ? gtm.body.slice(0, 200) : JSON.stringify(gtm.body).slice(0, 300));
}

// ══════════════════════════════════════════════════════════════════════
section("MINIMUM PATH — cold start to a real insight with no credentials at all");
let steps = 0;
const step = (s: string) => { steps++; console.log(`  ${steps}. ${s}`); };
{
  step("switch collection mode to 'I can't touch the site'");
  const mode = await POST("../src/app/api/ingest/import/setup/route", "/api/ingest/import/setup", { mode: "none" });
  ok(mode.status === 200, "   mode switched", errOf(mode));

  step("add two dealers");
  const d1 = await POST("../src/app/api/dealers/route", "/api/dealers", { name: "Kestrel Kothrud", city: "Pune", region: "Maharashtra", capacityPerDay: 20, slaMinutes: 30 });
  const d2 = await POST("../src/app/api/dealers/route", "/api/dealers", { name: "Kestrel Kochi", city: "Kochi", region: "Kerala", capacityPerDay: 20, slaMinutes: 30 });
  ok(d1.status === 200 && d2.status === 200, "   dealers created", { d1: d1.body, d2: d2.body });
  const dealerIds = [(d1.body as { id: string }).id, (d2.body as { id: string }).id];

  step("import a leads CSV (90 days of enquiries)");
  const rows = Array.from({ length: 120 }, (_, i) => {
    const day = new Date(Date.now() - (5 + (i % 85)) * 864e5).toISOString().slice(0, 10);
    const kerala = i % 3 === 0;
    return {
      name: `Lead ${i}`, phone: `+9198${String(70000000 + i)}`.slice(0, 13),
      model: i % 2 ? "K-100" : "K-200", city: kerala ? "Kochi" : "Pune", region: kerala ? "Kerala" : "Maharashtra",
      source: i % 4 === 0 ? "phone_enquiry" : "showroom_walkin", created_at: day,
      message: i % 3 === 0 ? "Wants a test ride this week, budget 1.4L" : "Asked about price",
      lead_followup_consent: "yes",
    };
  });
  const imp = await POST("../src/app/api/ingest/import/leads/route", "/api/ingest/import/leads", {
    rows, mapped: ["phone", "lead_followup_consent"], lawfulBasis: "consent", consentSource: "Showroom register",
  });
  const sum = (imp.body as { summary?: Record<string, number> }).summary;
  ok(imp.status === 200 && (sum?.created ?? 0) > 100, "   leads imported", sum ?? errOf(imp));

  step("assign the imported leads to dealers (routing had nobody when they arrived)");
  const assigned = await tx([TID], (q) => q.q(
    `update leads set dealer_id = case when region = 'Kerala' then $2::uuid else $3::uuid end, assigned_at = created_at
       where tenant_id = $1 and dealer_id is null returning id`, [TID, dealerIds[1], dealerIds[0]]));
  note(`   ${assigned.length} leads routed`);

  step("record outcomes — the CSV close-out route");
  const leads = await tx([TID], (q) => q.q<{ id: string; region: string | null; created_at: Date; phone: string | null }>(
    `select id, region, created_at, phone from leads where tenant_id = $1 order by created_at`, [TID]));
  const csvRows = leads.slice(0, 90).map((l, i) => ({
    phone: l.phone ?? "", stage: i % 4 === 0 ? "sold" : i % 4 === 1 ? "lost" : i % 4 === 2 ? "sold" : "lost",
    amount: i % 2 ? 132000 : 148000, closed_at: new Date(new Date(l.created_at).getTime() + 12 * 864e5).toISOString().slice(0, 10),
    lost_reason: i % 4 === 1 ? "Price too high" : i % 4 === 3 ? "Bought competitor" : "",
  }));
  const oi = await POST("../src/app/api/outcomes/import/route", "/api/outcomes/import", { rows: csvRows });
  note(`   outcome CSV import → ${shape(oi)}`, typeof oi.body === "object" ? JSON.stringify(oi.body).slice(0, 500) : oi.body);
  if (oi.status !== 200) note("   !! the outcome CSV route rejected the shape", errOf(oi));

  step("mint dealer close-out links so future outcomes arrive by themselves");
  const tk = await POST("../src/app/api/outcomes/portal-tokens/route", "/api/outcomes/portal-tokens", { dealerId: dealerIds[0] });
  ok(tk.status === 200, "   link minted", tk.body);

  step("run the rollup");
  const { runRollup } = await import("../src/server/rollup");
  await runRollup(TID, "manual");

  step("read the first insight");
  const stats = await GET("../src/app/api/leads/stats/route", "/api/leads/stats");
  note("   lead stats", stats.body);
  const cov = await GET("../src/app/api/outcomes/coverage/route", "/api/outcomes/coverage");
  note("   outcome coverage", JSON.stringify((cov.body as { totals?: unknown }).totals));
  const lb = await GET("../src/app/api/dealers/leaderboard/route", "/api/dealers/leaderboard?days=120");
  note("   dealer leaderboard", JSON.stringify(lb.body).slice(0, 900));
  const gq = await POST("../src/app/api/assessments/[key]/preview/route", "/api/assessments/geo_quality/preview", { params: { days: 120 } }, { key: "geo_quality" });
  note(`   geo_quality assessment → ${shape(gq)}`, JSON.stringify(gq.body).slice(0, 900));
  const ls = await POST("../src/app/api/assessments/[key]/preview/route", "/api/assessments/lead_seriousness/preview", { params: { days: 120 } }, { key: "lead_seriousness" });
  note(`   lead_seriousness → ${shape(ls)}`, JSON.stringify(ls.body).slice(0, 900));
  const s2s = await GET("../src/app/api/s2s/overview/route", "/api/s2s/overview");
  note("   the flagship Search-to-Sale hero after all that", s2s.body);
  const ov = await GET("../src/app/api/overview/route", "/api/overview?days=120");
  note("   overview KPIs", ((ov.body as { kpis: { key: string; value: unknown }[] }).kpis).map((k) => `${k.key}=${JSON.stringify(k.value)}`).join(" "));
  const setupNow = await GET("../src/app/api/settings/route", "/api/settings");
  note("   wizard after real value was produced",
    (setupNow.body as { setup: { steps: { key: string; done: boolean; testMode?: boolean }[] } }).setup.steps.map((x) => `${x.key}:${x.done ? "done" : "-"}`).join(" "));
  const retrain = await POST("../src/app/api/leads/model/retrain/route", "/api/leads/model/retrain", {});
  note(`   retrain the lead model on real outcomes → ${shape(retrain)}`, JSON.stringify(retrain.body).slice(0, 500));
}
note(`MINIMUM PATH: ${steps} operations, zero credentials, zero external consoles`);

// ══════════════════════════════════════════════════════════════════════
section("HEADLINE METRICS — values to paste and consoles to visit");
{
  let required = 0, optional = 0;
  for (const k of CREDENTIAL_KINDS) {
    for (const f of k.fields) { if (f.optional) optional++; else required++; }
  }
  note(`credential kinds: ${CREDENTIAL_KINDS.length}; required fields: ${required}; optional fields: ${optional}`);
  const st = await GET("../src/app/api/connect/status/route", "/api/connect/status");
  const cards = (st.body as { cards: { key: string; title: string; priority: number; routes?: { key: string; title: string }[] }[] }).cards;
  note(`Connections board cards: ${cards.length}`, cards.map((c) => c.key));
  const ready = (st.body as { readiness?: { done: number; total: number; headline: string } }).readiness;
  note("readiness headline shown to a brand-new customer", ready);
}

section("Alerts after the whole cold walkthrough");
{
  const al = await tx([TID], (q) => q.q<{ kind: string; severity: string; title: string; detail: string | null }>(
    `select kind, severity, title, detail from alerts where tenant_id = $1 order by created_at`, [TID]));
  note(`alerts: ${al.length}`, al);
}

note("tenants in db", await sys(`select name, cname_status, setup_step from tenants order by created_at`));
summary();
process.exit(0);
