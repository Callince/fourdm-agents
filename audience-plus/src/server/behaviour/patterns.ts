import "server-only";
import { tx } from "@/server/db";
import { LLMUnavailable, parseJson, runLLM } from "@/server/llm";
import { MIN_PATTERN_SESSIONS, ZONE_LABEL } from "@/lib/experience";
import { attention, journeys, pages, type Filters } from "./science";
import { latestArchetypes } from "./archetypes";

/**
 * Science engine, step 6: LLM pattern summaries (spec §5, "LLM session summaries").
 *
 * The spec's three constraints are enforced here rather than requested in the prompt:
 *
 *  1. **Masked aggregates only.** The model is handed pattern rows — counts, rates, section names,
 *     path templates — and never an event, a selector, a recording or a session id. runLLM's own
 *     guard is a second line of defence.
 *  2. **≥30 supporting sessions.** A pattern below that is not offered to the model at all, so it
 *     cannot be written about.
 *  3. **Every claim links to its evidence.** A claim must cite pattern keys; any claim citing a key
 *     we did not supply is DROPPED, not shown with a caveat. The UI turns each cited key into a
 *     link to the view holding those sessions.
 *
 * The result is cached per tenant. Without an LLM key the patterns themselves are still returned —
 * they are computed here, not by the model — and the UI lists them without a narrative.
 */

export type PatternLink = { tab: "heatmaps" | "attention" | "journeys" | "friction" | "recordings"; path?: string; archetype?: number };
export type Pattern = {
  key: string;
  kind: "friction" | "attention" | "journey" | "archetype";
  label: string;
  sessions: number;
  detail: Record<string, string | number | null>;
  link: PatternLink;
};

export type PatternSummary = {
  days: number;
  patterns: Pattern[];
  claims: { text: string; keys: string[] }[];
  narrative: string | null;
  model: string | null;
  generatedAt: string | null;
  note: string | null;
  dropped: number;
};

/**
 * Build the candidate patterns from the derived tables, reusing the same functions the dashboard
 * reads so a narrative can never disagree with the screen next to it.
 */
export async function gatherPatterns(tenantId: string, f: Filters): Promise<Pattern[]> {
  const out: Pattern[] = [];
  const enough = (n: number) => n >= MIN_PATTERN_SESSIONS;

  const { pages: rows } = await pages(tenantId, f);
  // Friction where it costs the most: the pages the fix-priority ranking puts on top.
  for (const p of [...rows].sort((a, b) => b.priority - a.priority).slice(0, 5)) {
    if (!enough(p.sessions) || p.F === null) continue;
    out.push({
      key: `friction:${p.path_t}`,
      kind: "friction",
      label: `Friction on ${p.path_t}`,
      sessions: p.sessions,
      detail: {
        friction_score: Math.round(p.F),
        conversion_rate: p.cr === null ? null : Number((p.cr * 100).toFixed(2)),
        best_comparable_rate: p.crTarget === null ? null : Number((p.crTarget * 100).toFixed(2)),
        best_cohort: p.bestChannel,
        worst_friction_type: p.rates ? (Object.entries(p.rates).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null) : null,
      },
      link: { tab: "heatmaps", path: p.path_t },
    });
  }

  // Sections that are reached and then skipped, on the highest-priority page only — attention is a
  // per-page read and one page's worth of sections is enough for a narrative.
  const top = [...rows].sort((a, b) => b.priority - a.priority)[0];
  if (top && enough(top.sessions)) {
    const a = await attention(tenantId, top.path_t, f);
    for (const s of a.sections.filter((x) => x.zone === "seen_skipped" && enough(x.sessions)).slice(0, 4))
      out.push({
        key: `attention:${top.path_t}:${s.section}`,
        kind: "attention",
        label: `"${s.section}" on ${top.path_t} is seen and skipped`,
        sessions: s.sessions,
        detail: {
          zone: ZONE_LABEL.seen_skipped,
          reach: s.reach === null ? null : Number((s.reach * 100).toFixed(1)),
          read_depth: s.readDepth === null ? null : Number(s.readDepth.toFixed(2)),
          words: s.words,
          tenant_key_section: s.isKey ? "yes" : "no",
        },
        link: { tab: "attention", path: top.path_t },
      });
  }

  // Pages that carry visitors to a lead, which is usually not the busiest page.
  const j = await journeys(tenantId, f);
  if (j.enough)
    for (const p of j.pages.slice(0, 4)) {
      if (!enough(p.visits)) continue;
      out.push({
        key: `journey:${p.page}`,
        kind: "journey",
        label: `${p.page} carries conversions`,
        sessions: p.visits,
        detail: {
          removal_effect: Number((p.removalEffect * 100).toFixed(1)),
          share_of_total_effect: Number((p.share * 100).toFixed(1)),
          base_conversion: j.baseConversion === null ? null : Number((j.baseConversion * 100).toFixed(2)),
        },
        link: { tab: "journeys" },
      });
    }

  // Archetypes, but only from a run that passed its stability gate and only named clusters.
  const arch = await latestArchetypes(tenantId);
  if (arch?.stable)
    for (const c of arch.clusters.filter((x) => enough(x.nSessions)).slice(0, 6))
      out.push({
        key: `archetype:${c.label}`,
        kind: "archetype",
        label: c.name ? `Archetype "${c.name}"` : `Archetype ${c.label} (unnamed)`,
        sessions: c.nSessions,
        detail: {
          conversion_rate: c.convRate === null ? null : Number((c.convRate * 100).toFixed(2)),
          qualified_rate: c.qualifiedRate === null ? null : Number((c.qualifiedRate * 100).toFixed(2)),
          eqi_median: c.eqiMedian === null ? null : Number(c.eqiMedian.toFixed(1)),
          ...Object.fromEntries(Object.entries(c.centroid).map(([k, v]) => [`avg_${k}`, Number(v.toFixed(2))])),
        },
        link: { tab: "recordings", archetype: c.label },
      });

  return out;
}

/** Read the cached summary without calling the model. */
export async function cachedPatterns(tenantId: string): Promise<PatternSummary | null> {
  return tx([tenantId], async (q) => {
    const r = await q.one<{ days: number; payload: PatternSummary; model: string | null; generated_at: string }>(
      `select days, payload, model, generated_at from bx_patterns where tenant_id = $1`,
      [tenantId],
    );
    if (!r) return null;
    return { ...r.payload, days: r.days, model: r.model, generatedAt: new Date(r.generated_at).toISOString() };
  });
}

/**
 * Compute the patterns and, if a model is configured, a narrative over them. Claims citing a key we
 * did not supply are dropped and counted, so the UI can say how many were discarded.
 */
export async function summarisePatterns(tenantId: string, f: Filters): Promise<PatternSummary> {
  const patterns = await gatherPatterns(tenantId, f);
  const base: PatternSummary = {
    days: f.days, patterns, claims: [], narrative: null, model: null,
    generatedAt: new Date().toISOString(), note: null, dropped: 0,
  };

  if (!patterns.length)
    return { ...base, note: `No pattern yet has the ${MIN_PATTERN_SESSIONS} supporting sessions a summary requires.` };

  const forModel = patterns.map((p) => ({ key: p.key, what: p.label, sessions: p.sessions, ...p.detail }));

  let summary: PatternSummary;
  try {
    const res = await runLLM({
      tenantId,
      task: "stat_narration",
      json: true,
      maxTokens: 2000,
      system:
        "You write short analyst notes about website behaviour for a marketing team. You are given pattern rows, each with a key. " +
        "Write claims that each cite the keys they rest on. Use only the figures given: never estimate, never infer a visitor's motive, " +
        "never mention a person, and never claim causation from a correlation. If the rows do not support an interesting claim, say so in one claim. " +
        "Prefer plain sentences a client would understand over analytics jargon.",
      prompt:
        `Window: last ${f.days} days. Cohort: ${f.channel ?? "all"}. Device: ${f.device ?? "all"}.\n\n` +
        `Patterns:\n${JSON.stringify(forModel, null, 2)}\n\n` +
        `Return {"claims":[{"text":"<one sentence>","keys":["<pattern key>"]}],"narrative":"<2-4 sentence overview>"}`,
    });
    const parsed = (res.json ?? parseJson(res.text)) as { claims?: { text: string; keys: string[] }[]; narrative?: string } | null;
    const valid = new Set(patterns.map((p) => p.key));
    const raw = parsed?.claims ?? [];
    const claims = raw.filter(
      (c) => c && typeof c.text === "string" && Array.isArray(c.keys) && c.keys.length > 0 && c.keys.every((k) => valid.has(k)),
    ).map((c) => ({ text: c.text.trim().slice(0, 400), keys: c.keys }));
    summary = {
      ...base,
      claims,
      narrative: typeof parsed?.narrative === "string" ? parsed.narrative.trim().slice(0, 800) : null,
      model: res.model,
      dropped: raw.length - claims.length,
      note: raw.length - claims.length > 0 ? `${raw.length - claims.length} claim(s) were dropped for citing evidence that was not supplied.` : null,
    };
  } catch (e) {
    const why = e instanceof LLMUnavailable ? e.message : e instanceof Error ? e.message : "narration failed";
    summary = { ...base, note: `Patterns computed without a narrative: ${why}` };
  }

  await tx([tenantId], (q) =>
    q.q(
      `insert into bx_patterns (tenant_id, days, payload, model, generated_at) values ($1,$2,$3,$4, now())
       on conflict (tenant_id) do update set days = excluded.days, payload = excluded.payload, model = excluded.model, generated_at = now()`,
      [tenantId, f.days, JSON.stringify(summary), summary.model],
    ),
  );
  return summary;
}
