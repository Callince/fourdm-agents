"use client";
import Link from "next/link";
import { ArrowUpRight, CircleSlash, PiggyBank, TrendingUp, Wrench } from "lucide-react";
import type { AgentViewProps } from "./index";
import { Button } from "@/components/ui/button";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { VERDICTS } from "@/lib/audit";
import { money } from "@/lib/utils";
import { ConfidenceChip, PlatformDot, ScoreBar, StageTag, Tile, VerdictChip } from "@/app/(app)/campaigns/parts";

/** S6 · the verdicts, the lever that cost the most in each campaign, and the finding written for it. */
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? (v as Record<string, unknown>[]) : []);
const num = (v: unknown): number | null => (typeof v === "number" && isFinite(v) ? v : null);
const LEVER: Record<string, string> = { cpm: "CPM", ctr: "CTR", cvr: "Conversion rate" };

export default function View({ output, campaignId }: AgentViewProps) {
  const o = rec(output);
  const campaigns = arr(o.campaigns);
  if (!campaigns.length) return null;
  const display = rec(o.display), counts = rec(o.counts);
  // Narrative strings carry figures as {{cell}} tokens; the stage ships the display string of each one it used.
  const fill = (s: unknown) => (typeof s === "string" ? s.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_, id: string) => (typeof display[id.trim()] === "string" ? (display[id.trim()] as string) : "[figure not available]")) : "");
  const saved = campaigns.reduce((s, k) => s + (num(k.could_save) ?? 0), 0);
  const cellOf = (k: Record<string, unknown>, what: string) => { const v = display[`S6.${what}.${String(k.entity_key)}`]; return typeof v === "string" ? v : "—"; };
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label="Scale" value={num(counts.scale) ?? 0} sub="efficient, give more budget" icon={TrendingUp} color={VERDICTS.scale.color} />
        <Tile label="Fix" value={num(counts.fix) ?? 0} sub="keep, repair the lever" icon={Wrench} color={VERDICTS.fix.color} />
        <Tile label="Stop" value={num(counts.stop) ?? 0} sub="costs more than it returns" icon={CircleSlash} color={VERDICTS.stop.color} />
        <Tile label="Could have saved" value={saved && typeof display["S6.could_save.account"] === "string" ? (display["S6.could_save.account"] as string) : saved ? money(saved, String(o.currency ?? "INR"), true) : "—"} sub="sum of each campaign's costliest lever" icon={PiggyBank} color="var(--c5)" />
      </div>
      <div className="overflow-x-auto rounded-2xl border">
        <Table>
          <THead><TR><TH className="w-8">#</TH><TH>Campaign</TH><TH>Verdict</TH><TH>Confidence</TH><TH>Score</TH><TH className="text-right">Cost / result</TH><TH>Lever</TH><TH className="text-right">Could have saved</TH><TH className="min-w-[20rem]">Why</TH></TR></THead>
          <TBody>
            {campaigns.slice(0, 40).map((k) => (
              <TR key={String(k.entity_key)}>
                <TD className="text-muted-foreground tabular">{num(k.rank) ?? ""}</TD>
                <TD className="max-w-[18rem]"><p className="truncate font-medium" title={String(k.campaign)}>{String(k.campaign)}</p><div className="mt-0.5 flex items-center gap-2"><PlatformDot platform={String(k.platform)} /><StageTag stage={String(k.funnel_stage ?? "")} /></div></TD>
                <TD><VerdictChip verdict={String(k.verdict ?? "")} /></TD>
                <TD><ConfidenceChip confidence={k.confidence ? String(k.confidence) : null} /></TD>
                <TD><ScoreBar score={num(k.score)} /></TD>
                <TD className="text-right tabular">{cellOf(k, "cpa")}</TD>
                <TD className="text-sm">{k.lever ? LEVER[String(k.lever)] ?? String(k.lever) : "—"}</TD>
                <TD className="text-right font-semibold tabular">{k.could_save ? cellOf(k, "could_save") : "—"}</TD>
                <TD className="text-xs leading-relaxed text-muted-foreground"><span className="line-clamp-4">{fill(k.why)}</span></TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </div>
      <Button asChild variant="outline" size="sm"><Link href={`/campaigns?c=${campaignId}`}>Open campaign forensics <ArrowUpRight /></Link></Button>
    </div>
  );
}
