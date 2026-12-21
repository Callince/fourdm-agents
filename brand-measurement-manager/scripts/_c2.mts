// Shared set-up for the C2 tests: the demo brand, its first-party data and the three pipeline stages, on a scratch DB.
import { fixture } from "./_fixture.mts";
import { isBuilding, startBuild } from "@/server/agents/pipeline";
import { guardText } from "@/server/qa/guard";
import type { FactPack } from "@/lib/measure";

export let failed = 0;
export const ok = (cond: unknown, what: string, detail = "") => { if (!cond) failed++; console.log(`${cond ? "  ok  " : " FAIL "} ${what}${detail ? ` — ${detail}` : ""}`); };
export const done = (t0: number) => { console.log(failed ? `\n${failed} check(s) FAILED` : `\nAll checks passed in ${((Date.now() - t0) / 1000).toFixed(1)} s`); process.exit(failed ? 1 : 0); };

export async function setUp() {
  const { tenantId, campaignId } = await fixture();
  let t0 = Date.now();
  const seed = await (await import("@/server/connect/demo")).seedDemo(tenantId, campaignId);
  ok(seed.counts.ga4_rows > 0 && seed.counts.gsc_rows > 0 && seed.counts.social_rows > 0, "seedDemo loads the demo brand", `${seed.from} → ${seed.to} · ga4_rows ${seed.counts.ga4_rows} · ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  if (process.env.C2_SKIP_PIPELINE !== "1") {
    t0 = Date.now();
    const started = await startBuild(tenantId, campaignId);
    ok(started.started, "the three stages start", started.started ? "" : String(started.reason));
    while (isBuilding(campaignId)) {
      if (Date.now() - t0 > 15 * 60_000) { ok(false, "the pipeline finishes within 15 minutes"); break; }
      await new Promise((r) => setTimeout(r, 500));
    }
    ok(true, "brief → ingest → features finished", `${((Date.now() - t0) / 1000).toFixed(1)} s`);
  }
  return { tenantId, campaignId };
}

/** A fact pack is sound when ids are unique and every rule body prints only figures that are facts. */
export function checkPack(pack: FactPack, name: string, min = 20) {
  const ids = pack.facts.map((f) => f.id);
  ok(pack.facts.length >= min, `${name}: at least ${min} facts`, String(pack.facts.length));
  ok(new Set(ids).size === ids.length, `${name}: fact ids are unique`);
  ok(pack.facts.every((f) => f.id && f.label && f.display && f.display !== "—"), `${name}: every fact has an id, a label and a printed value`);
  const cells = new Map(pack.facts.map((f) => [f.id, { display: f.display }]));
  let bad = 0;
  for (const f of pack.rules.findings) {
    const g = guardText(f.body, cells, { allow: pack.allow });
    if (!g.ok) { bad++; console.log(`        guard: "${f.title}" → ${g.problems.map((p) => `${p.kind} ${p.figure}`).join(", ")} :: ${f.body}`); }
    if (!f.evidence.every((id) => cells.has(id))) { bad++; console.log(`        evidence not in facts: ${f.title} → ${f.evidence.filter((id) => !cells.has(id)).join(", ")}`); }
  }
  ok(pack.rules.findings.length >= 4 && bad === 0, `${name}: ${pack.rules.findings.length} rule findings, every body passes the number guard and cites known facts`);
  ok(!!pack.rules.headline && !/\d/.test(pack.rules.headline), `${name}: a headline without figures`, pack.rules.headline);
}
