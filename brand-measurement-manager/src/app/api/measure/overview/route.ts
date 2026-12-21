import { tenantRoute } from "@/server/http";
import type { Basis, Delta } from "@/lib/measure";
import { scopeOf, type Scope } from "@/server/measure/period";
import { latestRun } from "@/server/council";

export type ScoreTile = { key: string; label: string; unit: "money" | "int" | "pct" | "score" | "num" | "x"; delta: Delta; good: "up" | "down" | "none"; basis?: Basis; note?: string };
export type ScoreGroup = { key: string; part: 1 | 2 | 3; title: string; href: string; accent: string; tiles: ScoreTile[]; note?: string; band?: { label: string; tone: string; read: string } | null; error?: string };

const D0: Delta = { now: null, before: null, change: null };
const t = (key: string, label: string, unit: ScoreTile["unit"], delta: Delta | null | undefined, good: ScoreTile["good"] = "up", extra: Partial<ScoreTile> = {}): ScoreTile => ({ key, label, unit, delta: delta ?? D0, good, ...extra });

/** Each module's own cheap headline function, normalised to the same tile shape. A module that fails shows its reason, not a zero. */
export async function groups(s: Scope): Promise<ScoreGroup[]> {
  const defs: (Omit<ScoreGroup, "tiles" | "note" | "band" | "error"> & { load: () => Promise<Pick<ScoreGroup, "tiles" | "note" | "band">> })[] = [
    { key: "perf", part: 1, title: "Campaigns & spend", href: "/performance", accent: "var(--m-builder)", load: async () => {
      const rows = await (await import("@/server/measure/perf/summary")).summary(s);
      return { tiles: rows.map((r) => t(r.key, r.label, r.unit, r.delta, r.good)) };
    } },
    { key: "funnel", part: 1, title: "Funnel fill", href: "/funnel", accent: "var(--m-live)", load: async () => {
      const f = await (await import("@/server/measure/funnel")).summary(s);
      return { tiles: [
        t("reach", f.scope === "plan" ? "People reached in planned segments" : "People reached, top of funnel", "int", f.reach, "up", { basis: f.reach_basis }),
        { ...t("available", "Audience available in the plan", "int", { now: f.available, before: null, change: null }, "none") },
        t("fill", "Share of the available audience reached", "pct", f.fill, "up", { basis: f.reach_basis }),
        t("frequency", "Times each person saw an ad", "num", f.frequency, "none"),
        t("cpr", "Cost per 1,000 people reached", "money", f.cost_per_1000_reached, "down"),
        t("unplanned", "Spend outside the plan", "pct", { now: f.unplanned_share, before: null, change: null }, "none"),
      ], note: f.gaps[0] };
    } },
    { key: "narratives", part: 1, title: "Narratives", href: "/narratives", accent: "var(--m-brief)", load: async () => {
      const n = await (await import("@/server/measure/narratives")).summary(s);
      return { tiles: [
        t("in_play", "Narratives in play", "int", n.in_play, "none"),
        t("working", "Spend behind narratives that work", "pct", n.working_spend_share, "up"),
        t("best_lift", "Lift of the best narrative", "pct", n.best_lift, "up"),
        t("fatiguing", "Narratives wearing out", "int", n.fatiguing, "down"),
      ], note: n.gaps[0] };
    } },
    { key: "site", part: 2, title: "Website movement", href: "/journeys", accent: "var(--m-flow)", load: async () => {
      const w = await (await import("@/server/measure/site/facts")).summary(s);
      return { tiles: [
        t("sessions", "Sessions", "int", w.sessions), t("engaged", "Engaged sessions", "pct", w.engaged_rate), t("key", "Sessions with a key event", "pct", w.key_event_rate),
        t("returning", "Returning visitors", "pct", w.returning_share), t("pps", "Pages per session", "num", w.pages_per_session),
      ], note: w.top_entry ? `Most common way in: ${w.top_entry.page}` : undefined };
    } },
    { key: "segments", part: 2, title: "Segments & nurture", href: "/segments", accent: "var(--m-aiq)", load: async () => {
      const g = await (await import("@/server/measure/segments")).summary(s);
      return { tiles: g.items.map((i) => t(i.key, i.label, i.unit === "count" ? "int" : i.unit, i.delta, i.good, { note: i.note })), note: g.note };
    } },
    { key: "brand", part: 2, title: "Brand connect", href: "/brand", accent: "var(--m-overview)", load: async () => {
      const g = await (await import("@/server/measure/brand")).summary(s);
      return { tiles: g.items.map((i) => t(i.key, i.label, i.unit === "count" ? "int" : i.unit, i.delta, i.good, { note: i.note })), note: g.note, band: g.band ?? null };
    } },
    { key: "seo", part: 3, title: "SEO achievements", href: "/seo", accent: "var(--m-plan)", load: async () => {
      const o = await (await import("@/server/measure/seo")).summary(s);
      return { tiles: [
        t("nb_clicks", "Non-brand clicks from search", "int", o.non_brand_clicks), t("impr", "Search impressions", "int", o.impressions),
        t("page1", "Tracked keywords on page one", "int", o.keywords_on_page_one), t("org_key", "Key events from organic search", "int", o.organic_key_events),
        t("media", "What these clicks would cost as ads", "money", o.media_value, "up", { basis: "estimated" }),
      ], note: o.gaps[0] };
    } },
  ];
  return Promise.all(defs.map(async ({ load, ...g }) => {
    try { return { ...g, ...(await load()) }; }
    catch (e) { return { ...g, tiles: [], error: (e instanceof Error ? e.message : String(e)).slice(0, 300) }; }
  }));
}

/** The one-point scorecard: every part of the brand's measurement for the chosen period, with the newest council headline. */
export const GET = tenantRoute(async ({ auth, req }) => {
  const s = await scopeOf(auth.tenantId, req);
  const [g, run] = await Promise.all([groups(s), latestRun(auth.tenantId, s.campaignId, "overview", s.period).catch(() => null)]);
  return {
    campaign: { id: s.campaign.id, name: s.campaign.name, brand: s.campaign.brand, is_demo: s.campaign.is_demo, currency: (s.campaign as { currency?: string }).currency ?? "INR" },
    period: s.period, compare: s.compare, groups: g,
    council: run?.synthesis ? { id: run.id, headline: run.synthesis.headline, findings: run.synthesis.findings.slice(0, 3).map((f) => ({ title: f.title, kind: f.kind, agree: f.agree, of: f.of })), mode: run.mode, created_at: run.created_at } : null,
  };
});
