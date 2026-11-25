// Read-only diagnostic: where did "400" / Apify errors get recorded? Run ONLY while the service is stopped
// (PGlite is single-process). Never prints a secret.
import { sys } from "@/server/db";

const creds = await sys<{ kind: string; status: string; hint: string | null; last_test_message: string | null; updated_at: Date; name: string }>(
  `select c.kind, c.status, c.hint, c.last_test_message, c.updated_at, t.name from credentials c join tenants t on t.id = c.tenant_id order by c.updated_at desc`);
console.log("CREDENTIALS:");
for (const c of creds) console.log(" ", c.name, "|", c.kind, "|", c.hint, "|", c.updated_at.toISOString());

const runs = await sys<{ agent: string; status: string; error: string | null; log: { at: string; msg: string }[]; name: string }>(
  `select r.agent, r.status, r.error, r.log, c.name from agent_runs r join campaigns c on c.id = r.campaign_id order by r.started_at desc nulls last limit 40`);
console.log("\nAGENT RUN LINES mentioning apify / 400 / refused:");
for (const r of runs) {
  const hits = (r.log ?? []).filter((l) => /apify|\b400\b|refused|rejected/i.test(l.msg));
  if (r.error && /apify|400/i.test(r.error)) console.log(" ", r.name, "|", r.agent, "| ERROR:", r.error.slice(0, 400));
  for (const h of hits) console.log(" ", r.name, "|", r.agent, "|", h.at.slice(11, 19), h.msg.slice(0, 420));
}
const gaps = await sys<{ name: string; gaps: unknown }>(
  `select c.name, r.output->'coverage'->'gaps' gaps from agent_runs r join campaigns c on c.id = r.campaign_id where r.agent = 'competitors' and r.output is not null order by r.finished_at desc limit 3`);
console.log("\nCOMPETITOR COVERAGE GAPS:");
for (const g of gaps) for (const x of (Array.isArray(g.gaps) ? g.gaps : []) as string[]) if (/apify|400/i.test(x)) console.log(" ", g.name, "|", String(x).slice(0, 420));
const audit = await sys<{ action: string; target: string | null; created_at: Date }>(`select action, target, created_at from audit_log where action like 'credential%' order by created_at desc limit 10`);
console.log("\nAUDIT:", audit.map((a) => `${a.created_at.toISOString().slice(11, 19)} ${a.action} ${a.target}`).join(" · "));
process.exit(0);
