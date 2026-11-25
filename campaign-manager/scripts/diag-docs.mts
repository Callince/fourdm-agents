// What happened to the uploaded brief documents? Read-only. Run ONLY while the service is stopped. No keys printed.
import { sys } from "@/server/db";

const docs = await sys<{ id: string; tenant: string; kind: string; filename: string; size: number; status: string; error: string | null; analysis: Record<string, unknown> | null; chars: number; created_at: string }>(
  `select d.id, t.name tenant, d.kind, d.filename, d.size, d.status, d.error, d.analysis, coalesce(length(d.text_excerpt),0) chars, d.created_at::text from documents d join tenants t on t.id = d.tenant_id order by d.created_at`);
for (const d of docs) {
  console.log(`\n=== ${d.tenant} · ${d.filename} (${d.kind}, ${d.size} bytes) ${d.created_at.slice(0, 19)} → ${d.status}`);
  console.log(`  error: ${d.error}`);
  console.log(`  mode: ${d.analysis?.mode} model: ${d.analysis?.model} chars: ${d.analysis?.chars} excerpt chars: ${d.chars}`);
  console.log(`  summary: ${String(d.analysis?.summary ?? "").slice(0, 700)}`);
}
const use = await sys<{ task: string; provider: string; model: string; tokens_in: number; tokens_out: number; ms: number; at: string }>(
  `select task, provider, model, tokens_in, tokens_out, ms, created_at::text at from llm_usage order by created_at desc limit 12`).catch((e) => { console.log("usage:", (e as Error).message); return []; });
console.log("\nrecent model calls:");
for (const u of use) console.log(`  ${u.at.slice(0, 19)} ${u.task} ${u.provider} ${u.model} in=${u.tokens_in} out=${u.tokens_out} ${u.ms}ms`);
process.exit(0);
