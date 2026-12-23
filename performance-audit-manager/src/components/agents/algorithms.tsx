"use client";
import * as React from "react";
import { BookOpenCheck, ClockAlert, ExternalLink, ListChecks, Scale } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import type { AgentViewProps } from "./index";

/** S1 view: the rule base by platform — every rule with its source page and the date it was last confirmed. */
type Rule = { rule_key: string; platform: string; area?: string; title: string; statement: string; check_def?: { metric: string; op: string; threshold: number; unit?: string; window_days?: number } | null; source_title?: string; source_url?: string; as_of?: string; age_days?: number; stale?: boolean; basis?: string };
type Out = { rules?: Rule[]; stale_count?: number; platforms?: string[]; checks_for_s5?: unknown[]; kb_version?: number; last_refresh?: string | null; focus?: { rule_key: string; why: string }[] };
const LABEL: Record<string, string> = { meta: "Meta Ads", google_ads: "Google Ads", youtube: "YouTube", linkedin: "LinkedIn Ads", instagram_organic: "Instagram (organic)", facebook_organic: "Facebook (organic)", google_search: "Google Search" };
const COLOR: Record<string, string> = { meta: "var(--c6)", google_ads: "var(--c4)", youtube: "var(--c7)", linkedin: "var(--c3)", instagram_organic: "var(--c2)", facebook_organic: "var(--c1)", google_search: "var(--c5)" };
const threshold = (c: NonNullable<Rule["check_def"]>) => `${c.metric.replace(/_/g, " ")} ${c.op} ${c.unit === "ratio" ? `${Math.round(c.threshold * 100)}%` : c.unit === "pct" ? `${c.threshold}%` : c.threshold}${c.unit === "x" ? "×" : c.unit === "seconds" ? " s" : c.unit === "ms" ? " ms" : ""}`;

function Tile({ icon: Icon, color, label, value, sub }: { icon: React.ComponentType<{ className?: string }>; color: string; label: string; value: React.ReactNode; sub?: string }) {
  return (
    <Card className="glow-card" style={{ "--glow": color } as React.CSSProperties}>
      <CardContent className="flex items-start gap-3 p-4">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl text-white shadow-sm" style={{ background: color }}><Icon className="size-5" /></span>
        <div className="min-w-0"><p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">{label}</p><p className="font-display text-xl font-bold tabular">{value}</p>{sub && <p className="text-xs text-muted-foreground">{sub}</p>}</div>
      </CardContent>
    </Card>
  );
}

export default function View({ output }: AgentViewProps) {
  const o = (output ?? {}) as Out;
  const rules = Array.isArray(o.rules) ? o.rules : [];
  const [platform, setPlatform] = React.useState<string | null>(null);
  if (!rules.length) return null;
  const platforms = [...new Set(rules.map((r) => r.platform))];
  const active = platform && platforms.includes(platform) ? platform : platforms[0];
  const shown = rules.filter((r) => r.platform === active);
  const observed = rules.filter((r) => r.basis === "observed").length;
  const focus = (o.focus ?? []).map((f) => ({ ...f, rule: rules.find((r) => r.rule_key === f.rule_key) })).filter((f) => f.rule);
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Tile icon={BookOpenCheck} color="var(--c1)" label="Rules in force" value={rules.length} sub={`${platforms.length} platform(s) · rule base v${o.kb_version ?? "—"}`} />
        <Tile icon={ListChecks} color="var(--c5)" label="Checked against the account" value={(o.checks_for_s5 ?? []).length} sub="Rules with a threshold, used by the Algorithm Alignment Score" />
        <Tile icon={Scale} color="var(--c4)" label="Practice, not documented" value={observed} sub="Marked as practice — never the platform's word" />
        <Tile icon={ClockAlert} color={o.stale_count ? "var(--c7)" : "var(--c3)"} label="Older than 90 days" value={o.stale_count ?? 0} sub={o.last_refresh ? `Sources last re-read ${o.last_refresh}` : "Sources not re-read since shipping"} />
      </div>
      {focus.length > 0 && (
        <Card>
          <CardHeader><CardTitle>The rules that matter most for this account</CardTitle></CardHeader>
          <CardContent className="grid gap-3 md:grid-cols-2">
            {focus.slice(0, 8).map((f) => (
              <div key={f.rule_key} className="rounded-xl border p-3.5" style={{ borderLeft: `3px solid ${COLOR[f.rule!.platform] ?? "var(--c1)"}` }}>
                <p className="text-sm font-semibold">{f.rule!.title}</p>
                <p className="mt-1 text-sm text-muted-foreground">{f.rule!.statement}</p>
                <p className="mt-1.5 text-xs italic text-muted-foreground">{f.why}</p>
              </div>
            ))}
          </CardContent>
        </Card>
      )}
      <Card>
        <CardHeader>
          <CardTitle>How each platform ranks and delivers</CardTitle>
          <CardDescription>Every rule names the platform&apos;s own page and the date that page was last read and found to still say it.</CardDescription>
          <div className="flex flex-wrap gap-1.5 pt-2">
            {platforms.map((p) => (
              <button key={p} onClick={() => setPlatform(p)} className={cn("rounded-full border px-3 py-1 text-xs font-semibold transition", p === active ? "border-transparent text-white" : "text-muted-foreground hover:bg-muted")} style={p === active ? { background: COLOR[p] ?? "var(--c1)" } : undefined}>
                {LABEL[p] ?? p} <span className="opacity-70">{rules.filter((r) => r.platform === p).length}</span>
              </button>
            ))}
          </div>
        </CardHeader>
        <CardContent className="overflow-x-auto px-2 sm:px-5">
          <Table>
            <THead><TR><TH>Rule</TH><TH>Check</TH><TH>Basis</TH><TH>Source</TH><TH className="text-right">Confirmed</TH></TR></THead>
            <TBody>
              {shown.map((r) => (
                <TR key={r.rule_key}>
                  <TD className="min-w-64"><p className="font-semibold">{r.title}</p><p className="text-xs text-muted-foreground">{r.statement}</p></TD>
                  <TD className="whitespace-nowrap text-xs">{r.check_def ? <Badge variant="info">{threshold(r.check_def)}</Badge> : <span className="text-muted-foreground">guidance</span>}</TD>
                  <TD><Badge variant={r.basis === "observed" ? "warning" : "success"}>{r.basis === "observed" ? "practice" : "documented"}</Badge></TD>
                  <TD className="max-w-56 text-xs">{r.source_url ? <a href={r.source_url} target="_blank" rel="noreferrer" className="inline-flex items-start gap-1 text-primary hover:underline"><span className="line-clamp-2">{r.source_title || "Source"}</span><ExternalLink className="mt-0.5 size-3 shrink-0" /></a> : "—"}</TD>
                  <TD className="whitespace-nowrap text-right text-xs tabular">{r.as_of ?? "—"}{r.stale && <Badge variant="danger" className="ml-1.5">stale</Badge>}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
