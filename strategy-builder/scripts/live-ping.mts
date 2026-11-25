// A few-cent live check of the model wiring: the real Anthropic route (with the cached dossier prefix and a JSON
// reply), and the stand-in route an OpenRouter task takes when no OpenRouter key is saved. Three tiny calls.
//   SB_DATA_DIR=$(mktemp -d) SB_PROVIDERS=off SB_SCHEDULER=off SB_ALLOW_LIVE_MODEL=1 node --conditions=react-server --import tsx scripts/live-ping.mts
import { fixture } from "./_fixture.mts";
import { runLLM } from "@/server/llm";

const { tenantId, campaignId } = await fixture({ brands: [{ name: "Ping Brand" }] });
const dossier = "RESEARCH DOSSIER\n" + Array.from({ length: 260 }, (_, i) => `Fact ${i + 1}: the dummy brand has ${100 + i} followers on platform ${i % 7}.`).join("\n");
const show = (name: string, r: Awaited<ReturnType<typeof runLLM>>) =>
  console.log(`${name.padEnd(34)} ${r.provider}/${r.model} · ${r.tokensIn}→${r.tokensOut} tokens · cached ${r.cachedIn ?? 0} · $${(r.costUsd ?? 0).toFixed(4)} · ${(r.ms / 1000).toFixed(1)}s${r.fallback ? " · stand-in" : ""} · ${JSON.stringify(r.json ?? r.text).slice(0, 90)}`);
try {
  show("anthropic task, cached prefix #1", await runLLM({ tenantId, campaignId, task: "report", json: true, cache: dossier, system: "Answer from the dossier only.", prompt: 'How many followers does Fact 3 state? Return {"followers": number}.' }));
  show("anthropic task, cached prefix #2", await runLLM({ tenantId, campaignId, task: "report", json: true, cache: dossier, system: "Answer from the dossier only.", prompt: 'How many followers does Fact 5 state? Return {"followers": number}.' }));
  show("openrouter task (no OR key)", await runLLM({ tenantId, campaignId, task: "lookup", json: true, system: "Reply with JSON.", prompt: 'Return {"ok": true}.' }));
  console.log("— live model wiring fine");
  process.exit(0);
} catch (e) {
  console.log("LIVE CHECK FAILED:", (e as Error).message);
  process.exit(1);
}
