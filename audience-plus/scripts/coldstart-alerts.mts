// Cold-start audit, part 5: nightly/scheduled jobs on a brand-new install, Ask-a-question,
// exports download, and the dealer portal. Run against an EMPTY AUDIENCE_DATA_DIR.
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
const t = await POST("../src/app/api/tenants/route", "/api/tenants", { name: "Kestrel Motors", domain: "kestrelmotors.example" });
const TID = (t.body as { id: string }).id;

const alerts = () => tx([TID], (q) => q.q<{ kind: string; severity: string; title: string; detail: string | null }>(
  `select kind, severity, title, detail from alerts where tenant_id = $1 and resolved_at is null order by created_at`, [TID]));

section("Every scheduled job run against a brand created seconds ago");
{
  const jobs: [string, string, string][] = [
    ["../src/server/leads/jobs", "tick", "minute"],
    ["../src/server/leads/jobs", "tick", "hourly"],
    ["../src/server/leads/jobs", "tick", "nightly"],
    ["../src/server/outcomes/jobs", "tick", "minute"],
    ["../src/server/outcomes/jobs", "tick", "nightly"],
    ["../src/server/outcomes/jobs", "tick", "weekly"],
    ["../src/server/segments/jobs", "tick", "nightly"],
    ["../src/server/s2s/jobs", "tick", "nightly"],
    ["../src/server/sentiment/jobs", "tick", "nightly"],
    ["../src/server/benchmarks/jobs", "tick", "nightly"],
    ["../src/server/research/jobs", "tick", "nightly"],
  ];
  for (const [spec, fn, kind] of jobs) {
    try {
      const mod = (await import(spec)) as unknown as Record<string, (t: string, k: string) => Promise<unknown>>;
      if (typeof mod[fn] !== "function") { note(`${spec}.${fn} — not exported`); continue; }
      const out = await mod[fn](TID, kind);
      ok(true, `${spec} ${kind} ran`, out);
      note(`   → ${String(JSON.stringify(out) ?? "(no return value)").slice(0, 300)}`);
    } catch (e) {
      ok(false, `${spec} ${kind} THREW on an empty brand: ${(e as Error).message}`);
    }
  }
  const a = await alerts();
  note(`open alerts after every job on a brand-new install: ${a.length}`, a);
  ok(a.length === 0, "a brand nobody has configured yet is not alarmed at", a);
}

section("Ask a question / insight with no data and no key");
{
  const i = await POST("../src/app/api/insight/route", "/api/insight", { question: "Which dealers are slowest to respond?" });
  ok(i.status < 500, `POST /api/insight → ${shape(i)}`, errOf(i));
  note("insight", JSON.stringify(i.body).slice(0, 600));
}

section("Export download of an empty segment");
{
  const seg = await POST("../src/app/api/segments/route", "/api/segments",
    { kind: "rule", name: "Nobody", definition: { combinator: "and", rules: [{ field: "engagement_score", op: ">=", value: 99 }] } });
  const id = (seg.body as { saved?: { id: string }[] }).saved?.[0]?.id;
  note("segment", id);
  if (id) {
    const ex = await POST("../src/app/api/exports/route", "/api/exports", { segmentId: id, platform: "google_ads" });
    ok(ex.status < 500, `create export of an empty segment → ${shape(ex)}`, errOf(ex) ?? ex.body);
    note("export", JSON.stringify(ex.body).slice(0, 400));
    const exId = (ex.body as { id?: string })?.id;
    if (exId) {
      const dl = await GET("../src/app/api/exports/[id]/download/route", `/api/exports/${exId}/download`, { id: exId });
      ok(dl.status < 500, `download an empty export → ${shape(dl)}`, errOf(dl));
      note("download body", String(typeof dl.body === "string" ? dl.body : JSON.stringify(dl.body)).slice(0, 200));
    }
  }
}

section("Dealer close-out portal opened with a bad token");
{
  const p = await GET("../src/app/api/dealer-portal/[token]/route", "/api/dealer-portal/nonexistenttoken", { token: "nonexistenttoken" });
  ok(p.status < 500, `GET a bad dealer portal token → ${shape(p)}`, errOf(p));
  note("portal error", errOf(p));
}

section("Compliance on an empty brand");
{
  const er = await POST("../src/app/api/compliance/erasure/route", "/api/compliance/erasure", { type: "phone", value: "+919999999999" });
  ok(er.status < 500, `erasure request for someone who does not exist → ${shape(er)}`, errOf(er) ?? er.body);
  note("erasure", JSON.stringify(er.body).slice(0, 300));
  const purge = await POST("../src/app/api/compliance/purge/route", "/api/compliance/purge", {});
  ok(purge.status < 500, `run retention on an empty brand → ${shape(purge)}`, errOf(purge) ?? purge.body);
}

summary();
process.exit(0);
