import "server-only";
import type { CouncilSection, Fact, FactPack } from "@/lib/measure";
import type { Scope } from "./period";

/**
 * Which measurement modules feed which section of the insight council. Each module hands over a fact pack; a section that
 * spans modules (the whole picture, a free question) gets the head of every pack, so no single module crowds the others out.
 */
type Loader = (s: Scope) => Promise<FactPack>;
const AREAS: Record<string, { label: string; load: Loader }> = {
  perf: { label: "Campaigns & spend", load: async (s) => (await import("./perf/facts")).perfFacts(s) },
  funnel: { label: "Funnel fill", load: async (s) => (await import("./funnel/facts")).funnelFacts(s) },
  narratives: { label: "Narratives", load: async (s) => (await import("./narratives/facts")).narrativeFacts(s) },
  site: { label: "Website", load: async (s) => (await import("./site/facts")).siteFacts(s) },
  segments: { label: "Segments & nurture", load: async (s) => (await import("./segments/facts")).segmentFacts(s) },
  brand: { label: "Brand connect", load: async (s) => (await import("./brand/facts")).brandFacts(s) },
  seo: { label: "SEO", load: async (s) => (await import("./seo/facts")).seoFacts(s) },
};
export type AreaKey = keyof typeof AREAS;
const ALL = Object.keys(AREAS);
const SECTION_AREAS: Record<CouncilSection, string[]> = {
  overview: ALL, custom: ALL,
  performance: ["perf"], funnel: ["funnel"], narratives: ["narratives"],
  website: ["site"], audience: ["site", "segments"], brand: ["brand", "funnel"], seo: ["seo"],
};
const MAX_FACTS = 250;

export type SectionPack = FactPack & { areas: { key: string; label: string; facts: number; ok: boolean; error?: string }[] };

/** The facts for a council section. A module that fails is left out and named in `gaps`; the read goes ahead on the rest. */
export async function factsFor(s: Scope, section: CouncilSection, log: (line: string) => void = () => {}): Promise<SectionPack> {
  const keys = SECTION_AREAS[section] ?? ALL;
  const packs = await Promise.all(keys.map(async (k) => {
    const t0 = Date.now();
    try {
      const pack = await AREAS[k].load(s);
      log(`${AREAS[k].label}: ${pack.facts.length} facts measured (${Date.now() - t0} ms)`);
      return { k, pack, error: undefined as string | undefined };
    } catch (e) {
      const error = (e instanceof Error ? e.message : String(e)).slice(0, 240);
      log(`${AREAS[k].label}: could not be measured — ${error}`);
      return { k, pack: null, error };
    }
  }));
  const per = Math.max(20, Math.floor(MAX_FACTS / Math.max(1, packs.filter((p) => p.pack).length)));
  const seen = new Set<string>();
  const facts: Fact[] = [];
  const findings: FactPack["rules"]["findings"] = [];
  const allow: string[] = [];
  const gaps: string[] = [];
  const headlines: string[] = [];
  const perFindings = keys.length > 2 ? 2 : 8;
  for (const { k, pack, error } of packs) {
    if (!pack) { gaps.push(`${AREAS[k].label} could not be measured for this period: ${error}`); continue; }
    // The facts the module's own leading findings rest on go in first, then the rest in the module's order, up to its share.
    const top = pack.rules.findings.slice(0, perFindings);
    const cited = new Set(top.flatMap((x) => x.evidence));
    const ordered = [...pack.facts.filter((f) => cited.has(f.id)), ...pack.facts.filter((f) => !cited.has(f.id))];
    for (const f of ordered.slice(0, keys.length === 1 ? MAX_FACTS : per)) {
      if (!f?.id || seen.has(f.id)) continue;
      seen.add(f.id);
      facts.push({ ...f, group: f.group || AREAS[k].label });
    }
    // Only findings whose evidence survived the cut are kept, so the rules read never cites a fact that is not in the table.
    findings.push(...top.filter((x) => x.evidence.every((id) => seen.has(id))));
    if (pack.rules.headline) headlines.push(pack.rules.headline);
    allow.push(...(pack.allow ?? []));
    gaps.push(...pack.gaps);
  }
  return {
    facts, allow: [...new Set(allow)], gaps: [...new Set(gaps)],
    rules: { headline: keys.length === 1 ? headlines[0] ?? "" : headlines.slice(0, 3).join(" "), findings },
    areas: packs.map(({ k, pack, error }) => ({ key: k, label: AREAS[k].label, facts: pack?.facts.length ?? 0, ok: !!pack, error })),
  };
}
