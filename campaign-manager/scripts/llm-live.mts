// One tiny live call per route, to prove the model plumbing (costs about a cent). Scratch DB only.
//   PCM_DATA_DIR=<scratch dir> node --conditions=react-server --import tsx scripts/llm-live.mts
import { fixture } from "./_fixture.mts";
import { runLLM } from "@/server/llm";

const f = await fixture();
for (const task of ["objective", "doc_analysis"] as const) {
  try {
    const r = await runLLM({
      tenantId: f.tenantId, campaignId: f.campaignId, task, json: true,
      system: 'Return JSON {"ok":true,"sum":number}.',
      prompt: "What is 19+23? Reply with the JSON only.",
    });
    console.log(task, "->", r.provider, r.model, "fallback=" + !!r.fallback, JSON.stringify(r.json), `${r.tokensIn}->${r.tokensOut} tok`, `cost ${r.costUsd?.toFixed(5)}`, `${r.ms}ms`);
  } catch (e) {
    console.log(task, "FAILED:", (e as Error).message);
  }
}
process.exit(0);
