"use client";
import * as React from "react";
import { Sparkles, ListChecks } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/states";
import { api } from "@/lib/api";
import { pct } from "@/lib/utils";
import { Markdown } from "@/app/(app)/research/_components/markdown";
import type { Profile } from "./types";

type InsightRes = { narrative?: string; text?: string; summary?: string; narratedBy?: string; provider?: string; model?: string };

/** Pre-aggregated facts only, in the shared Fact format the insight engine cites ([F1], [F2]…) and verifies. */
export function profileFacts(p: Profile, context: string) {
  type F = { id: string; label: string; value: number | string; unit?: string; source: string };
  const facts: F[] = [];
  const add = (label: string, value: number | string | null | undefined, unit?: string) => {
    if (value == null || (typeof value === "number" && !isFinite(value))) return;
    const v = typeof value === "number" ? Math.round(value * 100) / 100 : String(value).slice(0, 200);
    facts.push({ id: `F${facts.length + 1}`, label: `${label}`.slice(0, 200), value: v, unit, source: "visitor_features" });
  };
  const share = (x: number | null | undefined) => (x == null ? null : x * 100);
  add(`Audience: ${context}`.slice(0, 200), p.size, "visitors");
  add("Share of all known visitors", share(p.share), "%");
  add("Members with marketing consent (exportable)", p.consented, "visitors");
  add("Members excluded from export — no marketing consent", p.excludedNoConsent, "visitors");
  add("Conversion rate in this audience", share(p.conversionRate), "%");
  add("Conversion rate across all visitors", share(p.overallConversionRate), "%");
  add("Average engagement score (0–100)", p.avgEngagement);
  add("Average engagement score, all visitors", p.overallEngagement);
  add("Average sessions per visitor", p.avgSessions);
  add("Average sessions per visitor, all visitors", p.overallSessions);
  add("Average days since last visit", p.avgRecencyDays, "days");
  for (const f of p.funnel.slice(0, 5)) add(`Funnel stage “${f.label}” share (overall ${pct(f.overallShare)})`, share(f.share), "%");
  for (const r of p.regions.slice(0, 3)) add(`Region ${r.label} share (overall ${pct(r.overallShare)})`, share(r.share), "%");
  for (const d of p.devices.slice(0, 3)) add(`Device ${d.label} share (overall ${pct(d.overallShare)})`, share(d.share), "%");
  for (const a of p.affinities.slice(0, 4)) add(`Interest “${a.label}” share (overall ${pct(a.overallShare)})`, share(a.share), "%");
  return facts.slice(0, 40);
}

/**
 * Right-hand narrative. Calls POST /api/insight (research engineer's endpoint); if that is
 * missing or fails, shows the rule-based summary computed from the same profile.
 */
export function InsightPanel({ title, profile, context, fallback }: { title: string; profile: Profile | null; context: string; fallback: string | null }) {
  const [state, setState] = React.useState<{ text: string; by: "llm" | "rules"; model?: string; note?: string } | null>(null);
  const [loading, setLoading] = React.useState(false);
  const key = profile ? `${title}|${profile.size}|${profile.consented}|${profile.avgEngagement}|${profile.conversionRate}` : "";

  React.useEffect(() => {
    if (!profile || !profile.size) {
      setState(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    const t = setTimeout(() => {
      api
        .post<InsightRes>("/api/insight", { title, facts: profileFacts(profile, context) })
        .then((r) => {
          if (cancelled) return;
          const text = r.narrative ?? r.text ?? r.summary;
          if (!text) throw new Error("empty");
          setState({ text, by: r.narratedBy === "rules" ? "rules" : "llm", model: r.model });
        })
        .catch((e) => {
          if (cancelled) return;
          const status = (e as { status?: number }).status;
          setState({
            text: fallback ?? "",
            by: "rules",
            note: status === 404 ? undefined : `AI insight unavailable (${(e as Error).message}) — showing the rule-based summary.`,
          });
        })
        .finally(() => !cancelled && setLoading(false));
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return (
    <div className="rounded-2xl border bg-gradient-to-br from-[color-mix(in_oklab,var(--m-audience)_8%,transparent)] to-transparent p-4">
      <div className="mb-2 flex items-center gap-2">
        {state?.by === "llm" ? <Sparkles className="size-4 text-m-audience" /> : <ListChecks className="size-4 text-m-audience" />}
        <h3 className="font-display text-sm font-semibold">What this audience is</h3>
        {state && (
          <Badge variant={state.by === "llm" ? "brand" : "muted"} className="ml-auto">
            {state.by === "llm" ? `AI narration${state.model ? ` · ${state.model.split("/").pop()}` : ""}` : "Rule-based summary"}
          </Badge>
        )}
      </div>
      {!profile || !profile.size ? (
        <p className="text-sm text-muted-foreground">Add rules or discover clusters — the narrative appears next to the numbers as soon as a preview has members.</p>
      ) : loading && !state ? (
        <div className="space-y-2">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-11/12" />
          <Skeleton className="h-4 w-3/4" />
        </div>
      ) : state ? (
        <>
          <Markdown text={state.text} className="text-sm leading-relaxed" />
          {state.by === "rules" && <p className="mt-2 text-xs text-muted-foreground">{state.note ?? "Rule-based summary — add an API key in Settings → Credentials for AI narration."}</p>}
        </>
      ) : null}
    </div>
  );
}
