// Cold-start audit, part 2: every assessment, segmentation, research, exports, leads and
// outcomes exercised on a brand with ZERO rows. Run against an EMPTY AUDIENCE_DATA_DIR.
import { call, ok, note, section, summary, type Called } from "./coldstart-kit.mjs";
import { tx } from "../src/server/db";

if (!process.env.AUDIENCE_DATA_DIR || process.env.AUDIENCE_DATA_DIR.endsWith("apdata-template")) {
  throw new Error("Point AUDIENCE_DATA_DIR at an EMPTY scratch dir");
}

const mods: Record<string, Record<string, unknown>> = {};
async function m(spec: string) {
  if (!mods[spec]) mods[spec] = (await import(spec)) as Record<string, unknown>;
  return mods[spec];
}
type R = Called & { crash?: string };
const wrap = async (f: () => Promise<Called>): Promise<R> => {
  try { return await f(); } catch (e) { return { status: -1, body: null, headers: new Headers(), crash: (e as Error).message }; }
};
const GET = async (spec: string, path: string, params?: Record<string, string | string[]>) => wrap(async () => call(await m(spec), "GET", path, { params }));
const POST = async (spec: string, path: string, b?: unknown, params?: Record<string, string | string[]>) => wrap(async () => call(await m(spec), "POST", path, { body: b ?? {}, params }));
const shape = (r: R) => (r.crash ? `CRASH ${r.crash}` : `${r.status}`);
const errOf = (r: R) => (r.body as { error?: { code?: string; message?: string; hint?: string } } | null)?.error;

// ── bootstrap the cold install ───────────────────────────────────────
await POST("../src/app/api/auth/setup/route", "/api/auth/setup", {
  agencyName: "Northline Digital", name: "Priya Sharma", email: "priya@northline.example",
  password: "correct horse battery", loadDemo: false,
});
const t = await POST("../src/app/api/tenants/route", "/api/tenants", { name: "Kestrel Motors", domain: "kestrelmotors.example", industry: "automotive" });
const TID = (t.body as { id: string }).id;
note("fresh tenant", TID);

// ══════════════════════════════════════════════════════════════════════
section("A. All 19 assessments previewed on an empty brand");
{
  const cat = await GET("../src/app/api/assessments/route", "/api/assessments");
  const items = (cat.body as { items: { key: string; name: string; needsMarket: boolean }[] }).items;
  ok(items.length === 19, `catalog lists ${items.length} assessments`, items.length);
  for (const it of items) {
    const r = await POST("../src/app/api/assessments/[key]/preview/route", `/api/assessments/${it.key}/preview`,
      { params: { days: 30 } }, { key: it.key });
    const bad = !!r.crash || r.status >= 500;
    ok(!bad, `preview ${it.key} → ${shape(r)}`, { e: errOf(r), crash: r.crash });
    if (r.status === 200) {
      const b = r.body as { headline?: unknown; facts?: Record<string, unknown>; charts?: unknown[]; caveats?: string[]; insufficient?: unknown };
      const js = JSON.stringify(b);
      ok(!/\bNaN\b|\bInfinity\b/.test(js), `   ${it.key}: no NaN/Infinity in the zero-row result`, js.slice(0, 500));
      const emptyCharts = (b.charts ?? []).length === 0;
      note(`   ${it.key}: caveats=${(b.caveats ?? []).length} charts=${(b.charts ?? []).length}${emptyCharts ? "" : ""} first caveat: ${(b.caveats ?? [])[0] ?? "(none)"}`);
      if ((b.caveats ?? []).length === 0) note(`   !! ${it.key} returned a result with NO caveat on an empty brand`, b);
    } else {
      note(`   ${it.key} → ${shape(r)}`, errOf(r));
    }
  }
}

section("B. Segmentation on zero visitors");
{
  const rule = await POST("../src/app/api/segments/preview/route", "/api/segments/preview",
    { kind: "rule", definition: { combinator: "and", rules: [{ field: "engagement_score", op: ">=", value: 50 }] } });
  note(`rule preview → ${shape(rule)}`, rule.body);
  ok(rule.status < 500, "rule preview with no visitors is not a 500", errOf(rule));

  const cluster = await POST("../src/app/api/segments/preview/route", "/api/segments/preview", { kind: "cluster", k: 4 });
  note(`k-means preview with 0 feature vectors → ${shape(cluster)}`, cluster.body);
  ok(cluster.status < 500, "k-means on an empty brand is not a 500", errOf(cluster));
  ok(!!errOf(cluster)?.hint || cluster.status === 200, "…and says what to do next", errOf(cluster));

  const save = await POST("../src/app/api/segments/route", "/api/segments",
    { kind: "rule", name: "Hot researchers", definition: { combinator: "and", rules: [{ field: "engagement_score", op: ">=", value: 50 }] } });
  note(`save an empty rule segment → ${shape(save)}`, save.body);
  ok(save.status < 500, "saving a segment that matches nobody is not a 500", errOf(save));
  const segId = (save.body as { id?: string })?.id;

  if (segId) {
    const mem = await GET("../src/app/api/segments/[id]/members/route", `/api/segments/${segId}/members`, { id: segId });
    note(`members of an empty segment → ${shape(mem)}`, mem.body);
    ok(mem.status < 500, "listing members of an empty segment is not a 500", errOf(mem));

    const ex = await POST("../src/app/api/exports/route", "/api/exports", { segmentId: segId, platform: "google_ads" });
    note(`file export of an empty segment → ${shape(ex)}`, ex.body);
    ok(ex.status < 500, "exporting an empty segment is not a 500", errOf(ex));

    const sync = await POST("../src/app/api/sync/route", "/api/sync", { segmentId: segId, platform: "google_ads", schedule: "manual" });
    note(`create a sync with no credential → ${shape(sync)}`, sync.body);
    ok(sync.status < 500, "wiring a sync with no credential fails with a hint, not a 500", errOf(sync));
  }
}

section("C. Deep Research with no model key and no data");
{
  const rq = await POST("../src/app/api/research/route", "/api/research",
    { question: "Which regions are worth more spend next quarter?" });
  note(`ask Deep Research on an empty brand → ${shape(rq)}`, rq.body);
  ok(rq.status < 500, "Deep Research with no key and no data is not a 500", errOf(rq));
  const id = (rq.body as { id?: string })?.id;
  if (id) {
    await new Promise((r) => setTimeout(r, 4000));
    const job = await GET("../src/app/api/research/[id]/route", `/api/research/${id}`, { id });
    const b = job.body as { status?: string; error?: unknown; report?: { narratedBy?: string } };
    note(`job after 4s → ${shape(job)} status=${b.status}`, b);
  }
}

section("D. Leads / dealers / outcomes from nothing");
{
  const d = await POST("../src/app/api/dealers/route", "/api/dealers",
    { name: "Kestrel Kothrud", city: "Pune", region: "Maharashtra", sla_minutes: 30 });
  note(`create a dealer → ${shape(d)}`, d.body);
  ok(d.status < 500, "creating the first dealer is not a 500", errOf(d));
  const dealerId = (d.body as { id?: string })?.id;

  const lead = await POST("../src/app/api/ingest/import/leads/route", "/api/ingest/import/leads", {
    rows: [{ name: "Ramesh Iyer", phone: "+919812349999", model: "K-100", city: "Pune", region: "Maharashtra", source: "showroom_walkin", message: "Wants a test ride this weekend, budget 1.3L", lead_followup_consent: "yes" }],
    mapped: ["phone", "lead_followup_consent"], lawfulBasis: "consent", consentSource: "Showroom register",
  });
  note(`import one lead → ${shape(lead)}`, lead.body);
  ok(lead.status < 500, "importing the first lead is not a 500", errOf(lead));

  const stats = await GET("../src/app/api/leads/stats/route", "/api/leads/stats");
  note("lead stats with exactly one lead", stats.body);

  const list = await GET("../src/app/api/leads/route", "/api/leads");
  const leadId = ((list.body as { items?: { id: string }[] }).items ?? [])[0]?.id;
  note("first lead", ((list.body as { items?: Record<string, unknown>[] }).items ?? [])[0]);

  if (dealerId) {
    const tk = await POST("../src/app/api/outcomes/portal-tokens/route", "/api/outcomes/portal-tokens", { dealerId });
    note(`dealer close-out link → ${shape(tk)}`, tk.body);
    ok(tk.status < 500, "minting a real dealer link works", errOf(tk));
    const url = (tk.body as { url?: string; token?: string });
    note("the link a dealer would receive", url);
  }

  if (leadId) {
    const rescore = await POST("../src/app/api/leads/[id]/rescore/route", `/api/leads/${leadId}/rescore`, {}, { id: leadId });
    note(`rescore with no Anthropic key → ${shape(rescore)}`, rescore.body);
    ok(rescore.status < 500, "rescoring without a model key degrades, not 500s", errOf(rescore));

    const out = await POST("../src/app/api/leads/[id]/outcome/route", `/api/leads/${leadId}/outcome`,
      { stage: "sold", amount: 132000, closed_at: new Date().toISOString().slice(0, 10) }, { id: leadId });
    note(`record an outcome → ${shape(out)}`, out.body);
    ok(out.status < 500, "recording the first outcome is not a 500", errOf(out));
  }

  const retrain = await POST("../src/app/api/leads/model/retrain/route", "/api/leads/model/retrain", {});
  note(`retrain the scoring model on ~1 outcome → ${shape(retrain)}`, retrain.body);
  ok(retrain.status < 500, "retraining with almost no outcomes is not a 500", errOf(retrain));
}

section("E. Rollup + overview after the very first rows");
{
  const { runRollup } = await import("../src/server/rollup");
  await runRollup(TID, "manual");
  const ov = await GET("../src/app/api/overview/route", "/api/overview?days=30");
  const kpis = (ov.body as { kpis: { key: string; value: unknown }[] }).kpis;
  note("overview KPIs after one lead + one sale", kpis.map((k) => `${k.key}=${JSON.stringify(k.value)}`).join(" "));
  const intel = (ov.body as { intelligence?: unknown }).intelligence;
  note("overview intelligence block", intel);
  ok(!/\bNaN\b|\bInfinity\b/.test(JSON.stringify(ov.body)), "overview has no NaN after the first rows");
}

section("F. Alerts raised during this cold walk-through");
{
  const al = await tx([TID], (q) => q.q<{ kind: string; severity: string; title: string; detail: string | null }>(
    `select kind, severity, title, detail from alerts where tenant_id = $1 order by created_at`, [TID]));
  note(`alerts: ${al.length}`, al);
}

section("G. What the app tells a first-time user about readiness");
{
  const st = await GET("../src/app/api/connect/status/route", "/api/connect/status");
  const cards = (st.body as { cards: { key: string; title: string; state: string; stateLabel: string; priority: number }[] }).cards;
  note(`connection cards: ${cards.length}`, cards.map((c) => `${c.priority}:${c.key}=${c.state}`).join(" "));
  const ready = (st.body as { readiness?: unknown }).readiness;
  note("readiness", ready);
  const pipe = await GET("../src/app/api/pipeline/route", "/api/pipeline");
  note("pipeline/health view", pipe.body);
}

summary();
process.exit(0);
