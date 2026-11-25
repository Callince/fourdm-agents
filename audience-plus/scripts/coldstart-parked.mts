// Cold-start audit, part 4: the historical-import routing trap, and the minimum path done right.
import { call, ok, note, section, summary, type Called } from "./coldstart-kit.mjs";
import { tx } from "../src/server/db";

if (!process.env.AUDIENCE_DATA_DIR || process.env.AUDIENCE_DATA_DIR.endsWith("apdata-template")) {
  throw new Error("Point AUDIENCE_DATA_DIR at an EMPTY scratch dir");
}
const mods: Record<string, Record<string, unknown>> = {};
async function m(spec: string) { if (!mods[spec]) mods[spec] = (await import(spec)) as Record<string, unknown>; return mods[spec]; }
type R = Called & { crash?: string };
const wrap = async (f: () => Promise<Called>): Promise<R> => {
  try { return await f(); } catch (e) { return { status: -1, body: null, headers: new Headers(), crash: (e as Error).message }; }
};
const GET = async (spec: string, p: string, params?: Record<string, string | string[]>) => wrap(async () => call(await m(spec), "GET", p, { params }));
const POST = async (spec: string, p: string, b?: unknown, params?: Record<string, string | string[]>) => wrap(async () => call(await m(spec), "POST", p, { body: b ?? {}, params }));
const shape = (r: R) => (r.crash ? `CRASH ${r.crash}` : `${r.status}`);
const errOf = (r: R) => (r.body as { error?: { code?: string; message?: string; hint?: string } } | null)?.error;

await POST("../src/app/api/auth/setup/route", "/api/auth/setup", {
  agencyName: "Northline Digital", name: "Priya Sharma", email: "priya@northline.example", password: "correct horse battery", loadDemo: false,
});
const t = await POST("../src/app/api/tenants/route", "/api/tenants", { name: "Kestrel Motors", domain: "kestrelmotors.example", industry: "automotive" });
const TID = (t.body as { id: string }).id;
await POST("../src/app/api/ingest/import/setup/route", "/api/ingest/import/setup", { mode: "none" });

const flags = () => tx([TID], (q) => q.q<{ routing_flag: string | null; n: number }>(
  `select routing_flag, count(*)::int n from leads where tenant_id = $1 group by 1 order by 2 desc`, [TID]));

// ══════════════════════════════════════════════════════════════════════
section("THE TRAP — the first thing a customer does is import their lead history");
{
  const rows = Array.from({ length: 300 }, (_, i) => ({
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
  const s = (imp.body as { summary?: Record<string, number> }).summary;
  ok(imp.status === 200 && s?.created === 300, "300 historical leads imported", s ?? errOf(imp));
  note("routing flags right after the import (no dealers exist yet)", await flags());

  section("…then the customer adds their dealers (dealers are not a wizard step at all)");
  const ids: string[] = [];
  for (const d of [
    { name: "Kestrel Kothrud", city: "Pune", region: "Maharashtra" },
    { name: "Kestrel Kochi", city: "Kochi", region: "Kerala" },
  ]) {
    const r = await POST("../src/app/api/dealers/route", "/api/dealers", { ...d, capacityPerDay: 20, slaMinutes: 30 });
    ids.push((r.body as { id: string }).id);
  }
  ok(ids.length === 2, "two dealers added", ids);

  section("…and runs the scheduler's lead sweep, which is supposed to retry parked leads");
  const { slaSweep } = (await import("../src/server/leads/jobs")) as unknown as { slaSweep: (t: string) => Promise<Record<string, number>> };
  const r1 = await slaSweep(TID);
  note("sweep #1", r1);
  const r2 = await slaSweep(TID);
  note("sweep #2", r2);
  const after = await flags();
  note("routing flags after two sweeps", after);
  const stuck = after.find((x) => x.routing_flag === "no_dealer")?.n ?? 0;
  ok(stuck === 0, `no lead is left parked 'no_dealer' after dealers exist and the sweep ran — ${stuck} are`, after);

  const why = await tx([TID], (q) => q.one<{ n: number }>(
    `select count(*)::int n from leads where tenant_id = $1 and routing_flag in ('no_dealer','no_capacity') and created_at < now() - interval '7 days'`, [TID]));
  note(`parked leads older than the sweep's 7-day window (src/server/leads/jobs.ts:86): ${why?.n}`);
  ok((why?.n ?? 0) === 0, "…and none of them are excluded purely by the sweep's created_at window", why);

  // Is there ANY endpoint that re-routes in bulk?
  const l = await tx([TID], (q) => q.one<{ id: string }>(`select id from leads where tenant_id = $1 and dealer_id is null limit 1`, [TID]));
  if (l) {
    const one = await POST("../src/app/api/leads/[id]/route", `/api/leads/${l.id}`, { dealerId: ids[0] }, { id: l.id });
    note(`manual single-lead assignment → ${shape(one)}`, errOf(one) ?? one.body);
  }
}

// ══════════════════════════════════════════════════════════════════════
section("THE MINIMUM PATH, done in the right order, with correct CSV columns");
{
  const cov0 = await GET("../src/app/api/outcomes/coverage/route", "/api/outcomes/coverage");
  note("coverage before outcomes", JSON.stringify((cov0.body as { totals: unknown }).totals));

  const leads = await tx([TID], (q) => q.q<{ id: string; phone: string | null; created_at: Date; region: string | null }>(
    `select id, phone, created_at, region from leads where tenant_id = $1 order by created_at limit 200`, [TID]));
  const rows = leads.map((l, i) => ({
    phone: l.phone ?? "",
    status: i % 100 < (l.region === "Kerala" ? 42 : 18) ? "won" : "lost",  // Kerala closes better
    price: i % 2 ? 132000 : 148000,
    closed_at: new Date(new Date(l.created_at).getTime() + 12 * 864e5).toISOString().slice(0, 10),
    lost_reason: "Price too high",
  }));
  const oi = await POST("../src/app/api/outcomes/import/route", "/api/outcomes/import", { rows });
  const s = (oi.body as { summary?: Record<string, unknown> }).summary;
  ok(oi.status === 200 && Number(s?.matched ?? 0) > 100, "outcomes imported and matched to leads by phone", s ?? errOf(oi));

  const { runRollup } = await import("../src/server/rollup");
  await runRollup(TID, "manual");

  const cov = await GET("../src/app/api/outcomes/coverage/route", "/api/outcomes/coverage");
  note("coverage after", JSON.stringify((cov.body as { totals: unknown }).totals));
  const lb = await GET("../src/app/api/dealers/leaderboard/route", "/api/dealers/leaderboard?days=200");
  note("dealer leaderboard", JSON.stringify(lb.body).slice(0, 800));
  const gq = await POST("../src/app/api/assessments/[key]/preview/route", "/api/assessments/geo_quality/preview", { params: { days: 200 } }, { key: "geo_quality" });
  note("geo_quality — a real, cited insight with zero credentials", JSON.stringify((gq.body as { facts?: unknown; kpis?: unknown; caveats?: unknown }).facts) + " | caveats: " + JSON.stringify((gq.body as { caveats?: unknown }).caveats));
  const ls = await POST("../src/app/api/assessments/[key]/preview/route", "/api/assessments/lead_seriousness/preview", { params: { days: 200 } }, { key: "lead_seriousness" });
  note("lead_seriousness facts", JSON.stringify((ls.body as { facts?: unknown }).facts).slice(0, 900));
  const retrain = await POST("../src/app/api/leads/model/retrain/route", "/api/leads/model/retrain", {});
  note(`retrain the scoring model on real outcomes → ${shape(retrain)}`, JSON.stringify(retrain.body).slice(0, 600));
  const bm = await GET("../src/app/api/benchmarks/route", "/api/benchmarks");
  const own = (bm.body as { metrics: { key: string; own: { value: unknown; n: number; enough: boolean } }[] }).metrics.filter((x) => x.own.n > 0);
  note("benchmarks — own metrics that now have enough data", own.map((x) => `${x.key}=${JSON.stringify(x.own)}`).join(" "));
  const ov = await GET("../src/app/api/overview/route", "/api/overview?days=200");
  note("overview KPIs at first value", ((ov.body as { kpis: { key: string; value: unknown }[] }).kpis).map((k) => `${k.key}=${JSON.stringify(k.value)}`).join(" "));
  const s2s = await GET("../src/app/api/s2s/overview/route", "/api/s2s/overview");
  note("Search-to-Sale (the advertised flagship / Overview hero)", s2s.body);
  const setup = await GET("../src/app/api/settings/route", "/api/settings");
  note("wizard state at first value",
    (setup.body as { setup: { steps: { key: string; done: boolean; testMode?: boolean }[] } }).setup.steps.map((x) => `${x.key}:${x.done ? "done" : "-"}`).join(" "));
  const alerts = await tx([TID], (q) => q.q<{ kind: string; severity: string; title: string }>(
    `select kind, severity, title from alerts where tenant_id = $1 and resolved_at is null`, [TID]));
  note(`open alerts at first value: ${alerts.length}`, alerts);
}

summary();
process.exit(0);
