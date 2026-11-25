// Run the app's real pull for ONE Meta ad account into a scratch database, to see where it breaks.
//   PCM_DATA_DIR=<scratch> node --conditions=react-server --import tsx scripts/diag-meta-store.mts <account_id> <account name> [days]
import { fixture } from "./_fixture.mts";
import { sys, sysOne } from "@/server/db";
import { pullAll } from "@/server/connect";

const [id, name, days] = [process.argv[2], process.argv[3] ?? process.argv[2], Number(process.argv[4] ?? 14)];
const f = await fixture();
const t = (await sysOne<{ id: string }>(`insert into tenants (agency_id, name, slug) values ($1,'Pull check',$2) returning id`, [f.agencyId, "pull-check-" + Date.now()]))!.id;
await sys(`insert into connections (tenant_id, key, route, accounts, status) values ($1,'meta_ads','windsor',$2::jsonb,'ready')`, [t, JSON.stringify([{ id, name, connector: "facebook" }])]);
const t0 = Date.now();
const mem = () => `${Math.round(process.memoryUsage().rss / 1e6)} MB`;
const r = await pullAll(t, { days, onLog: (l) => console.log(`  [${((Date.now() - t0) / 1000).toFixed(0)}s · ${mem()}] ${l}`) });
console.log(`\nok=${r.ok} rows=${JSON.stringify(r.rows)} in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
for (const m of r.messages) console.log(" ·", m.slice(0, 900));
const s = await sys<{ medium: string; n: number; spend: number; leads: number }>(`select medium, count(*)::int n, round(sum(spend))::float spend, round(sum(leads))::float leads from ad_rows where tenant_id = $1 group by 1 order by 3 desc limit 8`, [t]);
console.log("stored by medium:", JSON.stringify(s));
const k = await sysOne<{ n: number; a: string; b: string; narr: number; aud: number }>(`select count(*)::int n, min(date)::text a, max(date)::text b, count(*) filter (where narrative <> '')::int narr, count(*) filter (where audience <> '')::int aud from ad_rows where tenant_id = $1`, [t]);
console.log("stored:", JSON.stringify(k));
process.exit(0);
