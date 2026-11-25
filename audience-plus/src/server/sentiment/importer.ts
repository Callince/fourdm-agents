import "server-only";
import { z } from "zod";
import { tx } from "@/server/db";
import { lexiconScore, normalizeRegion, normalizeSentiment } from "./lexicon";
import { scoreTexts, type ScoreResult } from "./scoring";
import { finishRun, insertSamples, startRun, upsertDaily, type DailyRow, type SampleIn } from "./store";
import type { Label, MentionSource } from "./types";

/**
 * CSV import from any listening tool (Brandwatch, Talkwalker, Meltwater…). The browser parses the file and
 * posts rows as JSON: date, text?, sentiment?, region?, source?, reach?, url?, title?.
 * Rows without a sentiment are labelled by the model (labels only) or the lexicon; every count is aggregated
 * here in code. Mode "replace" (default) replaces this source's rows for the dates in the file, so re-importing
 * the same export never double-counts.
 */

export const ImportRowSchema = z.object({
  date: z.string().trim().min(6).max(40),
  text: z.string().max(4000).optional().nullable(),
  title: z.string().max(400).optional().nullable(),
  sentiment: z.union([z.string().max(40), z.number()]).optional().nullable(),
  region: z.string().max(80).optional().nullable(),
  source: z.string().max(80).optional().nullable(),
  reach: z.union([z.number(), z.string().max(30)]).optional().nullable(),
  url: z.string().max(1000).optional().nullable(),
});
export const ImportSchema = z.object({
  rows: z.array(ImportRowSchema).min(1, "The file has no rows").max(50000, "Import at most 50,000 rows at a time"),
  mode: z.enum(["replace", "add"]).default("replace"),
  preview: z.boolean().default(false),
  source: z.enum(["csv", "manual"]).default("csv"),
});
export type ImportInput = z.infer<typeof ImportSchema>;

type Parsed = { date: string; region: string; label: Label | null; text: string | null; title: string | null; url: string | null; reach: number };

function parseDate(s: string): string | null {
  const t = s.trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(t);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/.exec(t); // Indian exports: DD/MM/YYYY
  if (m) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  const d = Date.parse(t);
  return Number.isNaN(d) ? null : new Date(d).toISOString().slice(0, 10);
}

export function parseRows(rows: ImportInput["rows"]) {
  const ok: Parsed[] = [];
  const invalid: { row: number; reason: string }[] = [];
  const today = new Date().toISOString().slice(0, 10);
  const oldest = new Date(Date.now() - 3 * 366 * 864e5).toISOString().slice(0, 10);
  rows.forEach((r, i) => {
    const date = parseDate(r.date);
    if (!date || Number.isNaN(Date.parse(date))) return invalid.push({ row: i + 1, reason: `Unreadable date "${r.date.slice(0, 30)}"` });
    if (date > today) return invalid.push({ row: i + 1, reason: `Date ${date} is in the future` });
    if (date < oldest) return invalid.push({ row: i + 1, reason: `Date ${date} is more than 3 years old` });
    const label = normalizeSentiment(r.sentiment);
    if (r.sentiment != null && r.sentiment !== "" && !label) return invalid.push({ row: i + 1, reason: `Unknown sentiment "${String(r.sentiment).slice(0, 20)}"` });
    const reach = Number(String(r.reach ?? "").replace(/,/g, ""));
    ok.push({ date, region: normalizeRegion(r.region), label, text: r.text?.trim() || null, title: r.title?.trim() || null, url: r.url?.trim() || null, reach: isFinite(reach) && reach > 0 ? reach : 0 });
  });
  return { ok, invalid };
}

/** Aggregate labelled items into daily rows (per date × region). Unlabelled rows count as neutral. */
export function aggregate(items: { date: string; region: string; label: Label | null; reach?: number }[], source: MentionSource): DailyRow[] {
  const m = new Map<string, DailyRow & { reachSum: number }>();
  for (const it of items) {
    const k = `${it.date}|${it.region}`;
    const cur = m.get(k) ?? { date: it.date, source, region: it.region, positive: 0, neutral: 0, negative: 0, reach: null, reachSum: 0 };
    if (it.label === "positive") cur.positive++;
    else if (it.label === "negative") cur.negative++;
    else cur.neutral++;
    cur.reachSum += it.reach ?? 0;
    m.set(k, cur);
  }
  return [...m.values()].map(({ reachSum, ...r }) => ({ ...r, reach: reachSum > 0 ? reachSum : null }));
}

export async function importMentions(tenantId: string, input: ImportInput) {
  const { ok, invalid } = parseRows(input.rows);
  const needs = ok.filter((r) => !r.label && (r.text || r.title));
  const dates = [...new Set(ok.map((r) => r.date))].sort();
  const regions = [...new Set(ok.map((r) => r.region))];
  const summary = { rows: input.rows.length, valid: ok.length, invalid: invalid.length, invalidSample: invalid.slice(0, 10), from: dates[0] ?? null, to: dates[dates.length - 1] ?? null, days: dates.length, regions: regions.slice(0, 40), needsScoring: needs.length, withSentiment: ok.filter((r) => r.label).length };

  if (input.preview) {
    // Preview never calls a model: the lexicon shows roughly what scoring will do.
    const lex = ok.map((r) => r.label ?? (r.text || r.title ? lexiconScore(`${r.title ?? ""} ${r.text ?? ""}`).label : null));
    const counts = { positive: 0, neutral: 0, negative: 0, unscored: 0 };
    lex.forEach((l) => (l ? counts[l]++ : counts.unscored++));
    return { preview: true, ...summary, labels: counts, sample: ok.slice(0, 5).map((r, i) => ({ date: r.date, region: r.region, sentiment: r.label ?? lex[i] ?? "neutral", scored: !r.label, text: (r.text ?? r.title ?? "").slice(0, 140) })) };
  }
  if (!ok.length) throw new Error("No valid rows to import");

  let score: ScoreResult | null = null;
  if (needs.length) {
    score = await scoreTexts(tenantId, needs.map((r) => `${r.title ? `${r.title}. ` : ""}${r.text ?? ""}`));
    needs.forEach((r, i) => (r.label = score!.labels[i]));
  }
  const rows = aggregate(ok, input.source);
  const samples: SampleIn[] = ok.filter((r) => r.text || r.title).map((r) => ({ date: r.date, source: input.source, region: r.region, sentiment: r.label ?? "neutral", text: (r.text ?? r.title) as string, title: r.text ? r.title : null, url: r.url }));
  return tx([tenantId], async (q) => {
    const run = await startRun(q, tenantId, "import", input.source, { rows: input.rows.length, mode: input.mode });
    if (input.mode === "replace") {
      await q.q(`delete from brand_mentions_daily where tenant_id = $1 and source = $2 and date = any($3::date[])`, [tenantId, input.source, dates]);
    } else {
      // "add": merge into existing counts for the same day/region.
      const cur = await q.q<{ d: string; region: string; positive: number; neutral: number; negative: number; reach: number | null }>(
        `select to_char(date,'YYYY-MM-DD') d, region, positive, neutral, negative, reach from brand_mentions_daily where tenant_id = $1 and source = $2 and date = any($3::date[])`,
        [tenantId, input.source, dates],
      );
      const k = new Map(cur.map((c) => [`${c.d}|${c.region}`, c]));
      for (const r of rows) {
        const c = k.get(`${r.date}|${r.region}`);
        if (c) { r.positive += c.positive; r.neutral += c.neutral; r.negative += c.negative; r.reach = (r.reach ?? 0) + (c.reach ?? 0) || null; }
      }
    }
    const n = await upsertDaily(q, tenantId, rows);
    const s = await insertSamples(q, tenantId, samples, 3);
    await finishRun(q, run, {
      status: score?.errors.length ? "partial" : "ok",
      costUsd: score?.llm?.costUsd ?? 0,
      rows: n,
      notes: { valid: ok.length, invalid: invalid.length, scoredBy: score?.by ?? "provided", llm: score?.llm ?? null, samples: s },
      error: score?.errors.join(" · ") || null,
    });
    await q.q(`delete from sentiment_results where tenant_id = $1`, [tenantId]);
    return { preview: false, ...summary, dayRows: n, samples: s, scoredBy: score?.by ?? "provided", scoring: score ? { llm: score.llm, errors: score.errors, unavailable: score.unavailable ?? null } : null };
  });
}
