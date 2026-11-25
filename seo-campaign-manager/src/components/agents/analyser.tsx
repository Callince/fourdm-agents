"use client";
import * as React from "react";
import { CalendarDays, SlidersHorizontal } from "lucide-react";
import { EmptyState } from "@/components/ui/states";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { WINDOWS, type WindowDays } from "@/lib/seo";
import { StatusBoard, Thresholds } from "@/app/(app)/keywords/board";
import { Gaps, Note, Section, arr, n, rec, s } from "@/app/(app)/keywords/kit";

/** Agent 7 — keyword analyser: the status board for the 30-day and the 60-day window, as tabs. */
export default function View({ output }: { output: Record<string, unknown>; campaignId: string }) {
  const [win, setWin] = React.useState<WindowDays>(30);
  const windows = rec(output.windows);
  const w = rec(windows[String(win)]);
  const any = WINDOWS.some((x) => (n(rec(windows[String(x)]).keywords_total) ?? 0) > 0);
  if (!any) {
    return (
      <div className="space-y-4">
        <EmptyState icon={CalendarDays} title="No keyword could be classified" body="There is no ranking history for this brand yet. Connect Search Console; statuses appear once two periods of daily positions are stored. Nothing is classified from guesses." />
        <Gaps coverage={output.coverage} />
      </div>
    );
  }
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs value={String(win)} onValueChange={(v) => setWin(Number(v) === 60 ? 60 : 30)}>
          <TabsList aria-label="Comparison window">
            {WINDOWS.map((x) => {
              const c = rec(rec(windows[String(x)]).counts);
              return <TabsTrigger key={x} value={String(x)}><CalendarDays /> {x} days <span className="ml-1 text-[11px] font-semibold tabular"><span className="text-emerald-600 dark:text-emerald-400">{n(c.winning) ?? 0}</span>/<span className="text-rose-600 dark:text-rose-400">{n(c.lost) ?? 0}</span>/<span>{n(c.retention) ?? 0}</span></span></TabsTrigger>;
            })}
          </TabsList>
        </Tabs>
        <p className="text-xs text-muted-foreground">Snapshot of this run{s(output.as_of) ? ` · data to ${s(output.as_of)}` : ""}. The Keyword board recomputes it live.</p>
      </div>
      {s(output.summary) && <Note>{s(output.summary)}</Note>}
      <StatusBoard key={win} w={w} window={win} byCluster={arr(output.by_cluster)} compact />
      <Section title="How keywords are classified" icon={SlidersHorizontal} color="var(--c4)" description="Thresholds used by this run. Reasons are checked in code in a fixed order; the model only words them.">
        <Thresholds tolerance={output.tolerance} />
      </Section>
      <Gaps coverage={output.coverage} />
    </div>
  );
}
