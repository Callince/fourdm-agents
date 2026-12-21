// Narratives, step one: every distinct ad message of the brief gets a theme, a hook, an offer, a tone and a call to action.
// Rules first, then nearest neighbours (python/bmm/narratives); a model is asked only about the messages still under
// 0.5 confidence, in batches of at most 60, and the run is complete without it.
import "server-only";
import { tx } from "@/server/db";
import { runPy } from "@/server/py";
import { LLMUnavailable, runLLM } from "@/server/llm";
import { NARRATIVE_THEMES } from "@/lib/measure";
import type { Scope } from "../period";
import { latestJob, startJob, type Job } from "../cache";
import type { ClassifyResult } from "./types";

export const CLASSIFY_KIND = "narr_classify", CLASSIFY_KEY = "classify";
const THEME_KEYS = new Set<string>(NARRATIVE_THEMES.map((t) => t.key));
const BATCH = 60;

export type Message = { entity_key: string; platform: string; text: string };
type MapRow = { entity_key: string; narrative_text: string; theme: string; method: string; confidence: number | null };
type PyItem = { key: string; text: string; theme: string; sub_theme: string; hook: string; offer: string; tone: string; cta: string; method: string; confidence: number };
type PyOut = { items: PyItem[]; unsure: string[]; by_method: Record<string, number>; distinct: number };

/**
 * The message of every ad that delivered for the brief: the ad's own copy (ad_rows.narrative), else the theme parsed
 * from its name, else the ad name (the campaign name when the platform exposes no ads).
 */
export function loadMessages(tenantId: string, campaignId: string): Promise<Message[]> {
  return tx([tenantId], (q) => q.q<Message>(
    `with f as (select distinct platform, campaign, adset, ad from fact_daily where campaign_id = $1),
          n as (select platform, lower(campaign) campaign, lower(adset) adset, lower(ad) ad, max(narrative) narrative
                  from ad_rows where tenant_id = $2 and narrative <> '' group by 1,2,3,4)
     select lower(concat_ws('|', f.platform, f.campaign, f.adset, f.ad)) entity_key, f.platform,
            coalesce(nullif(n.narrative, ''), nullif(d.theme, ''), nullif(f.ad, ''), f.campaign) "text"
       from f
       left join n on n.platform = f.platform and n.campaign = lower(f.campaign) and n.adset = lower(f.adset) and n.ad = lower(f.ad)
       left join dim_entity d on d.campaign_id = $1 and d.level = 'ad' and d.entity_key = lower(concat_ws('|', f.platform, f.campaign, f.adset, f.ad))
      order by 1`, [campaignId, tenantId]));
}

/** A fingerprint of the brief's classification: part of the cache key, because a correction changes no row count. */
export async function mapSignature(tenantId: string, campaignId: string): Promise<string> {
  const r = await tx([tenantId], (q) => q.one<{ sig: string }>(
    `select md5(coalesce(string_agg(concat_ws('~', entity_key, theme, sub_theme, hook, offer, tone, cta, method), ',' order by entity_key), '')) sig from narrative_map where campaign_id = $1`, [campaignId]));
  return r?.sig ?? "0";
}

async function askModel(s: Scope, texts: string[], log: (l: string) => void): Promise<{ answers: Map<string, { theme: string; confidence: number }>; state: ClassifyResult["model"]; note: string }> {
  const answers = new Map<string, { theme: string; confidence: number }>();
  const system = `You label advertising messages with one communication theme each. Reply with one JSON object: {"items":[{"i":<number>,"theme":"<key>","confidence":<0 to 1>}]}. Use only these theme keys:\n${NARRATIVE_THEMES.map((t) => `${t.key} = ${t.label}`).join("\n")}\nPick the theme the message leads with. Use "other" only when none fits.`;
  for (let at = 0; at < texts.length; at += BATCH) {
    const batch = texts.slice(at, at + BATCH);
    try {
      const res = await runLLM({ tenantId: s.tenantId, campaignId: s.campaignId, task: "tag_first_party", json: true, system,
        prompt: `Brand: ${s.campaign.brand ?? ""}. Category: ${s.campaign.category ?? ""}.\nMessages:\n${batch.map((t, i) => `${i + 1}. ${t.slice(0, 400)}`).join("\n")}` });
      const items = (res.json as { items?: { i?: number; theme?: string; confidence?: number }[] } | undefined)?.items;
      let kept = 0;
      for (const it of Array.isArray(items) ? items : []) {
        const text = typeof it.i === "number" ? batch[it.i - 1] : undefined;
        if (!text || typeof it.theme !== "string" || !THEME_KEYS.has(it.theme)) continue;   // a key outside the list is dropped: the rules result stands
        const c = typeof it.confidence === "number" && isFinite(it.confidence) ? Math.max(0.5, Math.min(0.95, it.confidence)) : 0.75;
        answers.set(text, { theme: it.theme, confidence: c });
        kept++;
      }
      log(`The model labelled ${kept} of ${batch.length} uncertain messages (${res.model}).`);
    } catch (e) {
      if (e instanceof LLMUnavailable) {
        log(`No model is available (${e.message}). The rules results are kept as they are.`);
        return { answers, state: answers.size ? "used" : "unavailable", note: e.message };
      }
      log(`The model call failed (${(e instanceof Error ? e.message : String(e)).slice(0, 160)}). The rules results are kept for this batch.`);
    }
  }
  return { answers, state: answers.size ? "used" : "unavailable", note: answers.size ? "" : "The model returned nothing usable." };
}

/**
 * Classify (or re-classify) the brief's ad messages and store them in narrative_map. Manual corrections always survive.
 * `force` re-asks the model about uncertain messages; without it, earlier model answers are reused.
 */
export async function classifyNarratives(s: Scope, log: (line: string) => void = () => {}, opts: { force?: boolean; model?: boolean } = {}): Promise<ClassifyResult> {
  const [messages, existing] = await Promise.all([
    loadMessages(s.tenantId, s.campaignId),
    tx([s.tenantId], (q) => q.q<MapRow>(`select entity_key, narrative_text, theme, method, confidence from narrative_map where campaign_id = $1`, [s.campaignId])),
  ]);
  if (!messages.length) {
    log("No ads have delivered for this brief yet, so there is nothing to classify.");
    return { total: 0, distinct: 0, by_method: {}, low_confidence: 0, model: "not_needed", model_note: "" };
  }
  // What is kept: a manual correction (always, for every ad with that text), and a model answer unless re-asking.
  const keep = new Map<string, { theme: string; method: string; confidence: number | null }>();
  for (const r of existing) {
    if (!THEME_KEYS.has(r.theme)) continue;
    if (r.method === "manual" || (r.method === "model" && !opts.force)) { if (keep.get(r.narrative_text)?.method !== "manual") keep.set(r.narrative_text, { theme: r.theme, method: r.method, confidence: r.confidence }); }
  }
  const norm = (t: string) => t.replace(/\s+/g, " ").trim();
  const input = (extra: Map<string, { theme: string; method: string; confidence: number | null }>) =>
    ({ items: messages.map((m) => ({ key: m.entity_key, text: m.text, preset: extra.get(norm(m.text)) ?? keep.get(norm(m.text)) ?? keep.get(m.text) })) });
  log(`Reading ${messages.length} ads.`);
  let out = await runPy<PyOut>("narratives_classify", input(new Map()), { timeoutMs: 180_000, onLog: log });
  log(`${out.distinct} distinct messages: ${Object.entries(out.by_method).map(([k, v]) => `${v} by ${k}`).join(", ")}.`);

  let model: ClassifyResult["model"] = "not_needed", note = "";
  if (out.unsure.length && opts.model === false) { model = "skipped"; note = "The model step was not run."; }
  else if (out.unsure.length) {
    log(`${out.unsure.length} messages are under 0.5 confidence: asking a model about those only.`);
    const r = await askModel(s, out.unsure, log);
    model = r.state; note = r.note;
    if (r.answers.size) {
      const extra = new Map([...r.answers].map(([t, a]) => [norm(t), { theme: a.theme, method: "model", confidence: a.confidence }]));
      out = await runPy<PyOut>("narratives_classify", input(extra), { timeoutMs: 180_000, onLog: log });
    }
  } else log("Every message was settled without a model.");

  const platformOf = new Map(messages.map((m) => [m.entity_key, m.platform]));
  const rows = out.items.filter((i) => THEME_KEYS.has(i.theme)).map((i) => ({ entity_key: i.key, platform: platformOf.get(i.key) ?? "", narrative_text: i.text, theme: i.theme, sub_theme: i.sub_theme, hook: i.hook, offer: i.offer, tone: i.tone, cta: i.cta, method: i.method, confidence: i.confidence }));
  await tx([s.tenantId], async (q) => {
    await q.q(`delete from narrative_map where campaign_id = $1`, [s.campaignId]);
    await q.q(
      `insert into narrative_map (tenant_id, campaign_id, entity_key, platform, narrative_text, theme, sub_theme, hook, offer, tone, cta, method, confidence)
       select $1, $2, x.entity_key, x.platform, x.narrative_text, x.theme, x.sub_theme, x.hook, x.offer, x.tone, x.cta, x.method, x.confidence
         from jsonb_to_recordset($3::jsonb) as x(entity_key text, platform text, narrative_text text, theme text, sub_theme text, hook text, offer text, tone text, cta text, method text, confidence float8)
       on conflict (campaign_id, entity_key) do nothing`, [s.tenantId, s.campaignId, JSON.stringify(rows)]);
    await q.q(`delete from measure_cache where campaign_id = $1 and module = 'narratives'`, [s.campaignId]);
  });
  const texts = new Map(rows.map((r) => [r.narrative_text, r]));
  const by_method: Record<string, number> = {};
  let low = 0;
  for (const r of texts.values()) { by_method[r.method] = (by_method[r.method] ?? 0) + 1; if ((r.confidence ?? 0) < 0.5) low++; }
  log(`Saved ${rows.length} ads under ${new Set(rows.map((r) => r.theme)).size} themes.${low ? ` ${low} messages stay under 0.5 confidence: correct them by hand if they look wrong.` : ""}`);
  return { total: rows.length, distinct: texts.size, by_method, low_confidence: low, model, model_note: note };
}

/** Start the classification in the background (one at a time per brief); poll `classifyJob` for the live log. */
export const startClassify = (s: Scope, opts: { force?: boolean } = {}): Promise<Job<ClassifyResult>> =>
  startJob<ClassifyResult>(s, CLASSIFY_KIND, CLASSIFY_KEY, (log) => classifyNarratives(s, log, opts));
export const classifyJob = (s: Scope) => latestJob<ClassifyResult>(s, CLASSIFY_KIND, CLASSIFY_KEY);

/** Rules-only classification of any ad that has none yet, so the board is never missing delivery. */
export async function ensureClassified(s: Scope): Promise<void> {
  const r = await tx([s.tenantId], (q) => q.one<{ missing: number }>(
    `select count(*)::int missing from (select distinct lower(concat_ws('|', platform, campaign, adset, ad)) k from fact_daily where campaign_id = $1) f
      where not exists (select 1 from narrative_map m where m.campaign_id = $1 and m.entity_key = f.k)`, [s.campaignId]));
  if (r?.missing) await classifyNarratives(s, () => {}, { model: false });
}

/**
 * A manual correction. It applies to every ad of the brief that carries the same message, is stored with method
 * "manual", and survives every later re-classification.
 */
export async function correctNarrative(s: Scope, entityKey: string, patch: { theme?: string; sub_theme?: string; hook?: string; offer?: string; tone?: string; cta?: string }): Promise<{ updated: number }> {
  if (patch.theme != null && !THEME_KEYS.has(patch.theme)) throw new Error("Unknown theme");
  const n = await tx([s.tenantId], async (q) => {
    const cur = await q.one<{ narrative_text: string }>(`select narrative_text from narrative_map where campaign_id = $1 and entity_key = $2`, [s.campaignId, entityKey]);
    if (!cur) return 0;
    const r = await q.q<{ id: string }>(
      `update narrative_map set theme = coalesce($3::text, theme), sub_theme = coalesce($4::text, case when $3::text is not null and $3::text <> theme then '' else sub_theme end), hook = coalesce($5::text, hook), offer = coalesce($6::text, offer),
              tone = coalesce($7::text, tone), cta = coalesce($8::text, cta), method = 'manual', confidence = 1
        where campaign_id = $1 and narrative_text = $2 returning id`,
      [s.campaignId, cur.narrative_text, patch.theme ?? null, patch.sub_theme ?? null, patch.hook ?? null, patch.offer ?? null, patch.tone ?? null, patch.cta ?? null]);
    await q.q(`delete from measure_cache where campaign_id = $1 and module = 'narratives'`, [s.campaignId]);
    return r.length;
  });
  return { updated: n };
}
