import "server-only";
import { tx } from "../db";

export type OutputMeta = {
  meta_title?: string; meta_description?: string; slug?: string; h1?: string;
  faqs?: { q: string; a: string }[]; alt_texts?: { image: string; alt: string }[];
  hashtags?: string[]; platform?: string; format?: string; scheduled_date?: string; hook?: string; cta?: string; visual_direction?: string;
  page?: string; product?: { name: string; url: string } | null; lines?: { format: string; line: string; note?: string }[];
  [k: string]: unknown;
};
export type OutputRow = {
  id: string; idx: number; kind: string; label: string; writer: string; blueprint: Record<string, unknown>; title: string;
  draft_md: string | null; human_md: string | null; final_md: string | null; meta: OutputMeta; stage: string;
  gate: Record<string, unknown> | null; gate_history: Record<string, unknown>[]; grammar: Record<string, unknown> | null;
  scores: Record<string, unknown> | null; words: number; model: string | null; updated_at: string;
};
const COLS = `id, idx, kind, label, writer, blueprint, title, draft_md, human_md, final_md, meta, stage, gate, gate_history, grammar, scores, words, model, updated_at`;

export const listOutputs = (tenantId: string, campaignId: string) =>
  tx([tenantId], (q) => q.q<OutputRow>(`select ${COLS} from content_outputs where campaign_id = $1 order by idx`, [campaignId]));

/** The newest text of an output: final → humanised → draft. */
export const textOf = (o: Pick<OutputRow, "final_md" | "human_md" | "draft_md">) => o.final_md ?? o.human_md ?? o.draft_md ?? "";

/** A writing agent starts clean: every output of an earlier run is removed. */
export const clearOutputs = (tenantId: string, campaignId: string) =>
  tx([tenantId], (q) => q.q(`delete from content_outputs where campaign_id = $1`, [campaignId]));

export async function saveDraft(tenantId: string, campaignId: string, o: {
  idx: number; kind: string; label: string; writer: string; blueprint: Record<string, unknown>; title: string; draft_md: string; meta: OutputMeta; words: number; model: string | null;
}) {
  await tx([tenantId], (q) => q.q(
    `insert into content_outputs (tenant_id, campaign_id, idx, kind, label, writer, blueprint, title, draft_md, human_md, final_md, meta, stage, gate, gate_history, grammar, scores, words, model)
     values ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,null,null,$10::jsonb,'drafted',null,'[]',null,null,$11,$12)
     on conflict (campaign_id, idx) do update set kind = excluded.kind, label = excluded.label, writer = excluded.writer, blueprint = excluded.blueprint, title = excluded.title,
       draft_md = excluded.draft_md, human_md = null, final_md = null, meta = excluded.meta, stage = 'drafted', gate = null, gate_history = '[]', grammar = null, scores = null,
       words = excluded.words, model = excluded.model, updated_at = now()`,
    [tenantId, campaignId, o.idx, o.kind, o.label, o.writer, JSON.stringify(o.blueprint), o.title, o.draft_md, JSON.stringify(o.meta), o.words, o.model]));
}

export const saveHuman = (tenantId: string, campaignId: string, idx: number, o: { human_md: string; title: string; meta: OutputMeta; gate: unknown; gate_history: unknown[]; words: number }) =>
  tx([tenantId], (q) => q.q(
    `update content_outputs set human_md = $3, final_md = null, title = $4, meta = $5::jsonb, gate = $6::jsonb, gate_history = $7::jsonb, words = $8, stage = 'humanised', grammar = null, scores = null, updated_at = now()
      where campaign_id = $1 and idx = $2`,
    [campaignId, idx, o.human_md, o.title, JSON.stringify(o.meta), JSON.stringify(o.gate ?? null), JSON.stringify(o.gate_history), o.words]));

export const saveFinal = (tenantId: string, campaignId: string, idx: number, o: { final_md: string; title: string; meta: OutputMeta; grammar: unknown; gate: unknown; words: number }) =>
  tx([tenantId], (q) => q.q(
    `update content_outputs set final_md = $3, title = $4, meta = $5::jsonb, grammar = $6::jsonb, gate = $7::jsonb, words = $8, stage = 'checked', scores = null, updated_at = now() where campaign_id = $1 and idx = $2`,
    [campaignId, idx, o.final_md, o.title, JSON.stringify(o.meta), JSON.stringify(o.grammar ?? null), JSON.stringify(o.gate ?? null), o.words]));

export const saveScores = (tenantId: string, campaignId: string, idx: number, scores: unknown) =>
  tx([tenantId], (q) => q.q(`update content_outputs set scores = $3::jsonb, stage = 'scored', updated_at = now() where campaign_id = $1 and idx = $2`, [campaignId, idx, JSON.stringify(scores ?? null)]));

/** A user's own edit of the final text: the scores are stale from that moment. */
export const saveEdit = (tenantId: string, campaignId: string, idx: number, o: { title: string; final_md: string; words: number }) =>
  tx([tenantId], (q) => q.q(
    `update content_outputs set final_md = $3, title = $4, words = $5, scores = null, stage = 'checked', updated_at = now() where campaign_id = $1 and idx = $2`,
    [campaignId, idx, o.final_md, o.title, o.words]));
