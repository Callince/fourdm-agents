// Read-only pipeline diagnosis: for every brand, where does the data stop?
// PGlite allows one process, so STOP the service first: ./service.sh stop
//   AUDIENCE_DATA_DIR=./data AUDIENCE_SCHEDULER=off node --conditions=react-server --import tsx scripts/why-no-data.mts
import { sys } from "../src/server/db";

const q = async <T,>(label: string, sql: string, params: unknown[] = []): Promise<T[]> => {
  try {
    return await sys<T>(sql, params) as T[];
  } catch (e) {
    console.log(`  (${label}: ${(e as Error).message.slice(0, 90)})`);
    return [];
  }
};

const tenants = await q<{ id: string; name: string; slug: string; domain: string | null; is_demo: boolean; public_key: string; cname_status: string }>(
  "tenants",
  `select id, name, slug, domain, is_demo, public_key, cname_status from tenants order by is_demo, name`,
);
console.log(`\n${tenants.length} brand(s)\n${"=".repeat(60)}`);

for (const t of tenants) {
  console.log(`\n### ${t.name}${t.is_demo ? "  [DEMO]" : ""}`);
  console.log(`  slug=${t.slug}  domain=${t.domain ?? "(none)"}  tracking-domain=${t.cname_status}`);

  // 1 ── is capture even switched on?
  const cfg = await q<{ enabled_categories: string[] }>("event config", `select enabled_categories from tenant_event_config where tenant_id = $1`, [t.id]);
  console.log(`  consent categories enabled: ${cfg[0]?.enabled_categories?.join(", ") || "(none configured)"}`);

  // 2 ── has the tag ever been seen?
  const counts = await q<Record<string, number>>(
    "counts",
    `select
       (select count(*)::int from event_raw        where tenant_id = $1) event_raw,
       (select count(*)::int from session_rollup   where tenant_id = $1) session_rollup,
       (select count(*)::int from visitors         where tenant_id = $1) visitors,
       (select count(*)::int from consent_records  where tenant_id = $1) consent_records,
       (select count(*)::int from leads            where tenant_id = $1) leads,
       (select count(*)::int from bx_pageviews     where tenant_id = $1) bx_pageviews,
       (select count(*)::int from bx_events        where tenant_id = $1) bx_events,
       (select count(*)::int from bx_sessions      where tenant_id = $1) bx_sessions`,
    [t.id],
  );
  const c = counts[0] ?? {};
  for (const [k, v] of Object.entries(c)) console.log(`    ${k.padEnd(16)} ${v}`);

  // 3 ── real vs synthetic, and when the last real hit arrived
  const real = await q<{ n: number; last: string | null }>(
    "real sessions",
    `select count(*)::int n, max(started_at)::text last from bx_sessions where tenant_id = $1 and not synthetic`,
    [t.id],
  );
  if (real[0]) console.log(`    real (non-synthetic) behaviour sessions: ${real[0].n}${real[0].last ? `, last ${real[0].last}` : ""}`);
  const lastRollup = await q<{ last: string | null }>("last rollup", `select max(started_at)::text last from session_rollup where tenant_id = $1`, [t.id]);
  if (lastRollup[0]?.last) console.log(`    last session_rollup: ${lastRollup[0].last}`);

  // 4 ── credentials and whether they passed their test
  const creds = await q<{ kind: string; status: string; last_test_message: string | null; last_tested_at: string | null }>(
    "credentials",
    `select kind, status, last_test_message, last_tested_at::text from credentials where tenant_id = $1 order by kind`,
    [t.id],
  );
  console.log(`  credentials saved: ${creds.length || "none"}`);
  for (const k of creds) console.log(`    ${k.kind.padEnd(18)} ${k.status.padEnd(9)} ${(k.last_test_message ?? "").slice(0, 70)}`);

  // 5 ── mentions (what DataForSEO / Apify actually feed)
  const m = await q<{ n: number; last: string | null }>("mentions", `select count(*)::int n, max(day)::text last from mention_daily where tenant_id = $1`, [t.id]);
  if (m[0]) console.log(`  mentions rows: ${m[0].n}${m[0].last ? `, latest ${m[0].last}` : ""}`);
  const sc = await q<{ settings: unknown }>("sentiment config", `select settings from tenants where id = $1`, [t.id]);
  const sent = (sc[0]?.settings as { sentiment?: { sources?: Record<string, boolean>; terms?: string[] } } | null)?.sentiment;
  if (sent) console.log(`  sentiment sources on: ${Object.entries(sent.sources ?? {}).filter(([, v]) => v).map(([k]) => k).join(", ") || "(none)"} · terms: ${(sent.terms ?? []).length}`);

  // 6 ── the verdict
  const hasAnyFirstParty = (c.event_raw ?? 0) + (c.bx_pageviews ?? 0) + (c.leads ?? 0) > 0;
  const hasReal = (real[0]?.n ?? 0) > 0 || (c.leads ?? 0) > 0;
  console.log(`  →  ${
    !hasAnyFirstParty ? "NOTHING has ever arrived: the tag has never fired and nothing was imported."
    : !hasReal ? "Only synthetic/demo data. No real visitor has been captured."
    : "Real data is present."
  }`);
}

console.log(`\n${"=".repeat(60)}`);
const sched = await q<{ n: number }>("sync runs", `select count(*)::int n from sync_runs`);
console.log(`sync_runs rows (all brands): ${sched[0]?.n ?? "n/a"}`);
process.exit(0);
