// Why did a pipeline run without Apify? Read-only. Run ONLY while the service is stopped. Never prints a token.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sys, tx } from "@/server/db";
import { getCredential } from "@/server/vault";
import { cleanKey } from "@/server/llm";

const seen = new Map<string, string>();
async function probe(label: string, raw: string) {
  const v = cleanKey("apify", raw);
  const id = `${v.length} chars, ending ${v.slice(-4)}`;
  if (!v) return console.log(`  ${label}: empty`);
  if (seen.has(v)) return console.log(`  ${label}: ${id} — same token as "${seen.get(v)}"`);
  seen.set(v, label);
  const h = { authorization: `Bearer ${v}` };
  const me = await fetch("https://api.apify.com/v2/users/me", { headers: h, signal: AbortSignal.timeout(20000) });
  const mj = (await me.json().catch(() => ({}))) as any;
  if (!me.ok) return console.log(`  ${label}: ${id} — HTTP ${me.status} ${mj?.error?.type ?? ""}: ${mj?.error?.message ?? ""}`);
  const lim = await fetch("https://api.apify.com/v2/users/me/limits", { headers: h, signal: AbortSignal.timeout(20000) });
  const lj = (await lim.json().catch(() => ({}))) as any;
  const L = lj?.data ?? {};
  console.log(`  ${label}: ${id} — VALID · plan ${mj?.data?.plan?.id ?? "?"} · monthly usage $${L?.current?.monthlyUsageUsd?.toFixed?.(2) ?? "?"} of $${L?.limits?.maxMonthlyUsageUsd ?? "?"} · cycle ${String(L?.monthlyUsageCycle?.startAt ?? "").slice(0, 10)} → ${String(L?.monthlyUsageCycle?.endAt ?? "").slice(0, 10)}`);
  for (const actor of ["apify~facebook-ads-scraper", "silva95gustavo~google-ads-scraper", "apify~website-content-crawler"]) {
    const a = await fetch(`https://api.apify.com/v2/acts/${actor}`, { headers: h, signal: AbortSignal.timeout(20000) });
    const aj = (await a.json().catch(() => ({}))) as any;
    console.log(`     actor ${actor.replace("~", "/")}: HTTP ${a.status}${a.ok ? ` · pricing ${aj?.data?.pricingInfos?.slice?.(-1)?.[0]?.pricingModel ?? "free/usage"}${aj?.data?.isDeprecated ? " · DEPRECATED" : ""}` : ` ${aj?.error?.message ?? ""}`}`);
  }
}

console.log("TOKENS");
let shared: any = {};
try { shared = JSON.parse(fs.readFileSync(path.join(os.homedir(), ".config/fourdm/connectors.json"), "utf8")); } catch {}
await probe("shared store (~/.config/fourdm/connectors.json — what the other apps use)", String(shared.apify_token ?? ""));
await probe("environment APIFY_TOKEN", process.env.APIFY_TOKEN ?? "");
const tenants = await sys<{ id: string; name: string; is_demo: boolean }>(`select id, name, is_demo from tenants order by created_at`);
const creds = await sys<Record<string, string>>(`select * from credentials`);
console.log("\nBRANDS");
for (const t of tenants) {
  const mine = creds.filter((c) => c.tenant_id === t.id);
  console.log(`- ${t.name}${t.is_demo ? " [DEMO]" : ""}: keys saved → ${mine.map((c) => `${c.kind} (${String(c.updated_at ?? c.created_at ?? "").slice(0, 16)})`).join(", ") || "none"}`);
  if (mine.some((c) => c.kind === "apify")) {
    const c = await tx([t.id], (q) => getCredential(q, t.id, "apify"));
    await probe(`brand vault of ${t.name}`, String(c?.secret?.api_token ?? c?.secret?.api_key ?? ""));
  }
  const camps = await sys<{ id: string; name: string; is_demo: boolean }>(`select id, name, is_demo from campaigns where tenant_id = $1 order by created_at`, [t.id]);
  for (const c of camps) {
    const runs = await sys<{ agent: string; status: string; finished_at: string | null; log: { at: string; msg: string }[] }>(`select agent, status, finished_at::text, log from agent_runs where campaign_id = $1 and agent in ('brand','competitors')`, [c.id]);
    const n = (await sys<{ source: string; n: number }>(`select source, count(*)::int n from competitor_ads where campaign_id = $1 group by 1`, [c.id])).map((r) => `${r.source}:${r.n}`).join(", ");
    console.log(`    campaign "${c.name}"${c.is_demo ? " [DEMO]" : ""} — competitor ads stored: ${n || "none"}`);
    for (const r of runs) {
      console.log(`      ${r.agent}: ${r.status} ${String(r.finished_at ?? "").slice(0, 16)}`);
      for (const l of (r.log ?? []).filter((l) => /apify|ad librar|token|chrome|browser/i.test(l.msg)).slice(0, 8)) console.log(`         ${l.at.slice(0, 16)}  ${l.msg.slice(0, 230)}`);
    }
  }
}
process.exit(0);
