// What happened in the recorded data pulls? Read-only. Run ONLY while the service is stopped. No keys printed.
import { sys } from "@/server/db";

const tenants = await sys<{ id: string; name: string }>(`select id, name from tenants where not is_demo order by created_at`);
for (const t of tenants) {
  console.log(`\n=== ${t.name}`);
  const conns = await sys<{ key: string; route: string; status: string; accounts: { id: string; name: string }[]; check_result: Record<string, unknown> | null; config: { last_pull?: Record<string, unknown> } | null; updated_at: string }>(
    `select key, route, status, accounts, check_result, config, updated_at::text from connections where tenant_id = $1 order by key`, [t.id]);
  for (const c of conns) {
    console.log(`- ${c.key} via ${c.route}: ${c.status} · accounts ${JSON.stringify(c.accounts)}`);
    console.log(`    check: ${JSON.stringify(c.check_result ?? {}).slice(0, 500)}`);
    console.log(`    last pull: ${JSON.stringify(c.config?.last_pull ?? null).slice(0, 900)}`);
  }
  const runs = await sys<{ trigger: string; days: number | null; started_at: string; ok: boolean; rows: unknown; messages: string[]; error: string | null }>(`select trigger, days, started_at::text, ok, rows, messages, error from pull_runs where tenant_id = $1 order by started_at desc limit 5`, [t.id]);
  for (const r of runs) {
    console.log(`  run ${r.started_at.slice(0, 16)} [${r.trigger}] ok=${r.ok} rows=${JSON.stringify(r.rows)} ${r.error ?? ""}`);
    for (const m of r.messages) console.log(`     · ${m.slice(0, 700)}`);
  }
  const stored = await sys<{ platform: string; source: string; n: number; a: string; b: string }>(`select platform, source, count(*)::int n, min(date)::text a, max(date)::text b from ad_rows where tenant_id = $1 group by 1, 2`, [t.id]);
  console.log(`  ad_rows stored: ${JSON.stringify(stored)}`);
}
process.exit(0);
