import "server-only";
import type { Block } from "@/lib/strategy";
import { addLearntPointers, algoState, closeOldUpdates, ensureSeed, listPlatforms, listPointers, listUpdates, refreshAlgoUpdates } from "../../algo";
import type { AgentCtx, AgentResult } from "../types";
import { asArr, asStr, clip, mdTable, obj, STYLE } from "../shared";
import { kpi, nf } from "../kit";

const SYSTEM = `${STYLE}

You maintain a knowledge base of how digital platforms rank, recommend, distribute and deliver content and ads. You are given newly published items — most from the platforms' own change feeds ("from_the_platform_itself": true), some from industry trackers (false) — and the list of platform keys.
For each item that actually changes how a platform ranks, distributes, reviews or delivers content, write ONE pointer a strategist must now obey. Ignore product news, events, hiring, case studies and anything that changes nothing for a brand's reach.
A pointer is "confirmed" only when the item is from the platform itself and states it; anything from an industry tracker is "inferred". Never add detail the item does not contain.
Return JSON: {"pointers":[{"update_id": number, "platform": string (one of the given keys), "pointer": string (≤18 words), "detail": string (40–80 words: what changed and what a brand should do), "status": "confirmed"|"inferred",
"applies_to": [subset of "brand","technical","seo","social","content","narrative","pr","design","creative","paid"]}], "ignored": [number]}`;

async function build(ctx: AgentCtx): Promise<AgentResult> {
  const seeded = await ensureSeed(ctx.log).catch((e) => { ctx.log(`The bundled algorithm seed could not be loaded (${(e as Error).message.slice(0, 160)}) — using what the database already holds.`); return { seeded: false, platforms: 0, pointers: 0 }; });
  if (!seeded.seeded && seeded.pointers) ctx.log(`Algorithm pointers read from the database (${seeded.pointers} seed pointers on ${seeded.platforms} platforms) — nothing is researched again.`);
  const refresh = await refreshAlgoUpdates({ onLog: ctx.log, maxAgeHours: 20, signal: ctx.signal });
  if (ctx.signal?.aborted) throw new Error("Stopped by the user");
  ctx.log(refresh.error ? `The change feeds were not read this time (${refresh.error}) — the stored pointers are used as they are.`
    : refresh.skipped ? "The change feeds were already read in the last 20 hours — not read again."
    : `Change feeds: ${refresh.sources_ok} of ${refresh.sources} read, ${refresh.added} new item(s) stored${refresh.closed.length ? `; ${refresh.closed.length} source(s) do not allow automated reading and are left alone` : ""}${refresh.failed.length ? `; ${refresh.failed.length} did not answer and will be tried next time` : ""}.`);
  // Only what is new costs anything: undigested, official, recent items go to the model once and are then marked done.
  await closeOldUpdates(60).catch(() => {});
  const pending = await listUpdates(60, true).catch(() => []);
  let learnt = 0, mode: "llm" | "rules" = "rules";
  if (pending.length) {
    const platforms = await listPlatforms();
    const keys = new Set(platforms.map((p) => p.key));
    const r = await ctx.llm({ system: SYSTEM, json: true, prompt: clip({ platform_keys: platforms.map((p) => `${p.key} (${p.label})`), items: pending.slice(0, 45).map((u) => ({ update_id: u.id, platform: u.platform, date: u.date, title: u.title, summary: u.summary, url: u.url, from_the_platform_itself: u.official })) }, 40_000, 60) });
    if (r) {
      mode = "llm";
      const byId = new Map(pending.map((u) => [u.id, u]));
      const rows = asArr(obj(r.json).pointers).map((x) => obj(x)).filter((x) => keys.has(asStr(x.platform)) && asStr(x.pointer) && byId.has(Number(x.update_id)))
        .map((x) => ({ platform: asStr(x.platform), pointer: asStr(x.pointer, 300), detail: asStr(x.detail, 1200), status: byId.get(Number(x.update_id))!.official ? asStr(x.status) : "inferred", source: byId.get(Number(x.update_id))!.url, applies_to: asArr(x.applies_to).map((a) => asStr(a, 20)).filter(Boolean) }));
      learnt = await addLearntPointers(rows, pending.slice(0, 45).map((u) => u.id)).catch((e) => { ctx.log(`The new pointers could not be stored (${(e as Error).message.slice(0, 160)}) — they will be read again next run.`); return 0; });
      ctx.log(`${pending.slice(0, 45).length} new change item(s) read by the model: ${learnt} became pointers, the rest changed nothing for a brand.`);
    } else ctx.log(`${pending.length} new change item(s) are stored but not yet turned into pointers (no model available) — they are listed in the change log.`);
  } else ctx.log("No new official change since the last run — no model call was needed.");

  const [state, platforms, pointers, updates] = await Promise.all([algoState(), listPlatforms(), listPointers(), listUpdates(40)]);
  const byAsset = new Map<string, { asset: string; label: string; platforms: typeof platforms }>();
  for (const p of platforms) byAsset.set(p.asset, { asset: p.asset, label: p.asset_label || p.asset, platforms: [...(byAsset.get(p.asset)?.platforms ?? []), p] });
  const assets = [...byAsset.values()];
  const display: Block[] = [
    { type: "kpis", items: [kpi("Platforms covered", nf(state.platforms), `${assets.length} digital assets`, "info"), kpi("Pointers in the database", nf(state.pointers), `${nf(state.confirmed)} stated by the platform itself`),
      kpi("Learnt from recent changes", nf(state.learnt)), kpi("Changes on record", nf(state.updates), state.undigested ? `${state.undigested} not yet read by the model` : "all read"),
      kpi("Feeds last read", state.last ? state.last.slice(0, 10) : "never"), kpi("Model cost this run", pending.length && mode === "llm" ? "small" : "none", pending.length ? `${pending.length} new item(s)` : "nothing new") ] },
    { type: "table", title: "Coverage by digital asset", columns: ["Asset", "Platforms", "Pointers"], rows: assets.map((a) => [a.label, a.platforms.map((p) => p.label).join(", "), a.platforms.reduce((s, p) => s + p.pointers, 0)]) },
  ];
  if (updates.length) display.push({ type: "table", title: "Latest changes read from the official feeds", columns: ["Date", "Platform", "Change", "Read into pointers"], rows: updates.slice(0, 20).map((u) => [u.date ?? "undated", u.platform, u.title, u.digested ? "yes" : "pending"]) });
  if (refresh.failed.length || refresh.closed.length) display.push({ type: "note", tone: "info", text: `${refresh.closed.length ? `${refresh.closed.length} source(s) do not allow automated reading and are left alone for two weeks. ` : ""}${refresh.failed.length ? `${refresh.failed.length} source(s) did not answer this time and will be tried on the next run. ` : ""}This does not affect the ${nf(state.pointers)} stored pointers the strategy builders use — it only means no new change was picked up from those sources today.` });
  const label = new Map(platforms.map((p) => [p.key, p.label]));
  let md = `# Algorithm intelligence\n\nThe knowledge base holds ${nf(state.pointers)} pointers on ${nf(state.platforms)} platforms across ${assets.length} digital assets; ${nf(state.confirmed)} are stated by the platform itself, the rest are marked as inferred from practice. ` +
    `It lives in the database: this run read it from there${seeded.seeded ? " after loading the bundled seed for the first time" : ""}, checked the platforms' change feeds${!refresh.skipped && !refresh.error ? ` (${refresh.added} new item(s))` : refresh.error ? " (not reachable this time)" : " (already read today)"}, and ${learnt ? `added ${learnt} pointer(s) from new changes` : "found nothing that changes a pointer"}. Every strategy builder is given the pointers for its discipline.\n\n`;
  md += mdTable(["Asset", "Platform", "Pointers"], platforms.map((p) => [p.asset_label || p.asset, p.label, p.pointers]));
  for (const a of assets) {
    md += `\n## ${a.label}\n`;
    for (const p of a.platforms) {
      const mine = pointers.filter((x) => x.platform === p.key);
      if (!mine.length) continue;
      md += `\n### ${p.label}\n\n${mine.map((x) => `- **${x.pointer}**${x.status === "confirmed" ? "" : " _(inferred)_"}${x.origin === "update" ? " _(recent change)_" : ""} — ${x.detail}`).join("\n")}\n`;
    }
  }
  if (updates.length) md += `\n## Change log\n\n${mdTable(["Date", "Platform", "Change"], updates.slice(0, 30).map((u) => [u.date ?? "undated", label.get(u.platform) ?? u.platform, u.title]))}`;
  return { output: { state, assets: assets.map((a) => ({ asset: a.asset, label: a.label, platforms: a.platforms.map((p) => ({ key: p.key, label: p.label, pointers: p.pointers })) })), changelog: updates.slice(0, 40), learnt, display,
    coverage: { sources: [`Algorithm knowledge base (database): ${state.pointers} pointers`, ...(!refresh.skipped && !refresh.error ? [`${refresh.sources_ok} change feeds`] : [])], gaps: [] } }, markdown: md, mode };
}

/**
 * The agent never fails a run: the knowledge base is reference data already in the database, so whatever goes wrong
 * while refreshing it, the builders still get the stored pointers and this document says what happened.
 */
export async function run(ctx: AgentCtx): Promise<AgentResult> {
  try {
    return await build(ctx);
  } catch (e) {
    if (ctx.signal?.aborted) throw e;
    const why = (e as Error).message.slice(0, 240);
    ctx.log(`Algorithm intelligence met a problem (${why}) — the strategy builders use the pointers already stored.`);
    const state = await algoState().catch(() => ({ platforms: 0, pointers: 0, confirmed: 0, learnt: 0, updates: 0, undigested: 0, last: null }));
    return { output: { state, assets: [], changelog: [], learnt: 0, display: [
      { type: "kpis", items: [kpi("Platforms covered", nf(state.platforms)), kpi("Pointers in the database", nf(state.pointers), `${nf(state.confirmed)} stated by the platform itself`)] },
      { type: "note", tone: "info", text: `The knowledge base could not be refreshed or listed in full this time (${why}). The ${nf(state.pointers)} pointers already stored are what the strategy builders use, so the run is not affected. Run this agent again to refresh.` }],
      coverage: { sources: [`Algorithm knowledge base (database): ${state.pointers} pointers`], gaps: [] } },
      markdown: `# Algorithm intelligence\n\nThe knowledge base holds ${nf(state.pointers)} pointers on ${nf(state.platforms)} platforms. It could not be refreshed or listed in full this time (${why}); the stored pointers are used as they are.\n`, mode: "rules" };
  }
}
