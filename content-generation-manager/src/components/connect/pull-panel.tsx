"use client";
import * as React from "react";
import { toast } from "sonner";
import { BarChart3, CircleAlert, CircleCheck, CloudDownload, Database, EyeOff, FileText, MousePointerClick, Route, Search } from "lucide-react";
import { api, useApi, ApiClientError } from "@/lib/api";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/form";
import { ago, cn, fmtInt } from "@/lib/utils";
import { fmtRange, type Overview } from "./bits";

type Run = { id: string; trigger: string; days: number | null; started_at: string; finished_at: string | null; ok: boolean; rows: { ga4?: number; gsc?: number; pages?: number; paths?: number; events?: number }; messages: string[]; error: string | null };
const WHY: Record<string, string> = { manual: "Pull data button", connect: "property connected", builder: "campaign builder started", daily: "daily refresh" };
type Job = { state: "running" | "done" | "error"; trigger?: string; startedAt: string; finishedAt: string | null; days: number | null; log: string[]; result: { ok: boolean; rows: { ga4: number; gsc: number; pages: number; paths: number; events: number }; messages: string[] } | null; error: string | null };

const TILES = [
  { k: "gsc", label: "Search Console rows", icon: Search, color: "var(--c5)" },
  { k: "ga4", label: "GA4 session rows", icon: BarChart3, color: "var(--c4)" },
  { k: "pages", label: "GA4 page rows", icon: FileText, color: "var(--c3)" },
  { k: "events", label: "GA4 event rows", icon: MousePointerClick, color: "var(--c2)" },
] as const;

/** "Pull data now": starts the pull for every ready connection and shows what it is doing and what came back. */
export function PullPanel({ overview, onChange }: { overview: Overview; onChange: () => void }) {
  const [days, setDays] = React.useState("default");
  const state = useApi<{ job: Job | null; history: Run[] }>("/api/connect/pull");
  const history = state.data?.history ?? [];
  const job = state.data?.job ?? null;
  const running = job?.state === "running";
  const wasRunning = React.useRef(false);
  const reload = state.reload;
  React.useEffect(() => {
    if (wasRunning.current && !running) onChange(); // finished: refresh the stored counts and last-pull lines
    wasRunning.current = running;
    if (!running) return;
    const id = setInterval(reload, 2500); // follow the job while it runs
    return () => clearInterval(id);
  }, [running, reload]); // eslint-disable-line react-hooks/exhaustive-deps

  const can = overview.readiness.firstPartyReady > 0 && !overview.demo;
  const start = async () => {
    try {
      await api.post("/api/connect/pull", days === "default" ? {} : { days: Number(days) });
      state.reload();
    } catch (e) {
      const err = e as ApiClientError;
      toast.error(err.message, { description: err.hint });
    }
  };
  const logRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [job?.log.length]);

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl" style={{ background: "color-mix(in oklab, var(--m-connect) 14%, transparent)" }}><CloudDownload className="size-[18px]" style={{ color: "var(--m-connect)" }} /></span>
          <div>
            <CardTitle id="pull-data">Pull data</CardTitle>
            <CardDescription className="mt-1 max-w-xl">Reads Search Console and GA4 for this brand and stores every row, so history beyond Search Console&apos;s 16 months builds up over time. It also runs by itself: the moment a property passes its check, before the campaign builder runs if the data is over a day old, and once a day. Every row is a day; the last 120 days carry country, device and city as well.</CardDescription>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="w-56">
            <Select value={days} onChange={(e) => setDays(e.target.value)} disabled={running || !can} aria-label="Period to pull">
              <option value="default">Full history — 16 months</option>
              <option value="14">Top up: last 14 days</option>
              <option value="60">Last 60 days</option>
              <option value="120">Last 120 days</option>
            </Select>
          </div>
          <Button onClick={start} loading={running} disabled={!can}>{running ? "Pulling…" : "Pull data"}</Button>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {overview.demo ? (
          <p className="rounded-xl border border-dashed p-3 text-sm text-muted-foreground">Demo brand — its 16 months of Search Console and GA4 history are bundled demo data, so there is nothing to pull.</p>
        ) : !can ? (
          <p className="rounded-xl border border-dashed p-3 text-sm text-muted-foreground">Nothing to pull yet — connect Search Console or GA4 and let its check pass first.</p>
        ) : null}

        <div>
          <p className="mb-2 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground"><Database className="size-3.5" /> Data on hand for this brand</p>
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-3 xl:grid-cols-6">
            {TILES.map((t) => {
              const s = overview.stored[t.k];
              return (
                <div key={t.k} className="rounded-xl border p-3">
                  <div className="flex items-center gap-2">
                    <span className="grid size-7 place-items-center rounded-lg" style={{ background: `color-mix(in oklab, ${t.color} 16%, transparent)` }}><t.icon className="size-3.5" style={{ color: t.color }} /></span>
                    <span className="text-xs font-semibold text-muted-foreground">{t.label}</span>
                  </div>
                  <p className="mt-2 font-display text-xl font-bold tabular">{fmtInt(s?.rows ?? 0)}</p>
                  <p className="text-[11px] text-muted-foreground">{s?.rows ? fmtRange(s.from, s.to) : "nothing stored yet"}</p>
                </div>
              );
            })}
            <div className="rounded-xl border p-3">
              <div className="flex items-center gap-2">
                <span className="grid size-7 place-items-center rounded-lg" style={{ background: "color-mix(in oklab, var(--c1) 16%, transparent)" }}><Route className="size-3.5" style={{ color: "var(--c1)" }} /></span>
                <span className="text-xs font-semibold text-muted-foreground">Audience flow steps</span>
              </div>
              <p className="mt-2 font-display text-xl font-bold tabular">{fmtInt(overview.stored.paths.rows)}</p>
              <p className="text-[11px] text-muted-foreground">{!overview.stored.paths.rows ? "not built yet" : overview.stored.paths.source === "bigquery" ? `exact paths — BigQuery export${overview.demo ? " (demo)" : ""}` : "reconstructed from aggregates — an approximation"}</p>
            </div>
            <div className="rounded-xl border p-3">
              <div className="flex items-center gap-2">
                <span className="grid size-7 place-items-center rounded-lg" style={{ background: "color-mix(in oklab, var(--c7) 16%, transparent)" }}><EyeOff className="size-3.5" style={{ color: "var(--c7)" }} /></span>
                <span className="text-xs font-semibold text-muted-foreground">Clicks with a hidden query</span>
              </div>
              <p className="mt-2 font-display text-xl font-bold tabular">{overview.anonymised?.share == null ? "—" : `${(overview.anonymised.share * 100).toFixed(1)}%`}</p>
              <p className="text-[11px] text-muted-foreground">{overview.anonymised?.share == null ? "needs query and page totals" : "withheld by Google for privacy; measured from page totals"}</p>
            </div>
          </div>
          <p className="mt-1.5 text-[11px] text-muted-foreground">Counted from the stored rows{overview.demo ? " (demo data)" : ""}.</p>
        </div>

        {state.error && !state.data && <p className="text-sm text-destructive">{state.error.message}</p>}

        {job && (
          <div className="flex flex-col gap-3">
            {(running || job.log.length > 0) && (
              <div>
                <p className="mb-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">{running ? <span className="inline-flex items-center gap-1.5"><span className="pulse-dot size-2 rounded-full bg-sky-500" /> Working — started {ago(job.startedAt)}{job.trigger && job.trigger !== "manual" ? ` (${WHY[job.trigger] ?? job.trigger})` : ""}</span> : "Work log"}</p>
                <div ref={logRef} className="max-h-44 overflow-y-auto rounded-xl bg-muted/60 p-3 font-mono text-[11px] leading-relaxed scrollbar-thin" aria-live="polite">
                  {job.log.length ? job.log.slice(-60).map((l, i) => <p key={i} className={cn(/FAILED/.test(l) && "text-destructive")}>{l}</p>) : <p className="text-muted-foreground">Contacting the sources… the first lines appear when the first week comes back (a large Search Console property can take a minute or two).</p>}
                </div>
              </div>
            )}
            {job.state === "error" && <p className="flex items-center gap-2 rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm"><CircleAlert className="size-4 text-destructive" /> {job.error ?? "The pull stopped unexpectedly."} Whatever was stored before is unchanged.</p>}
            {job.result && (
              <div className={cn("rounded-xl border p-4", job.result.ok ? "border-emerald-500/30 bg-emerald-500/5" : "border-amber-500/30 bg-amber-500/5")}>
                <p className="flex items-center gap-2 text-sm font-semibold">
                  {job.result.ok ? <CircleCheck className="size-4 text-emerald-600" /> : <CircleAlert className="size-4 text-amber-600" />}
                  {job.result.ok ? "Pull finished" : "Pull finished with gaps"} · {fmtInt(job.result.rows.gsc)} Search Console rows · {fmtInt(job.result.rows.ga4)} GA4 rows · {fmtInt(job.result.rows.paths ?? 0)} flow steps
                  {job.finishedAt && <span className="font-normal text-muted-foreground">· {ago(job.finishedAt)}</span>}
                </p>
                <ul className="mt-2 flex flex-col gap-1.5">
                  {job.result.messages.map((m, i) => {
                    const [head, ...notes] = m.split(" · ");
                    return (
                      <li key={i} className="text-sm">
                        <span className={cn(/failed|FAILED|not built|RECONSTRUCTED|is not connected/.test(head) && "font-semibold text-amber-700 dark:text-amber-300")}>{head}</span>
                        {notes.length > 0 && <ul className="mt-0.5 list-disc pl-5 text-xs text-muted-foreground">{notes.map((n, j) => <li key={j}>{n}</li>)}</ul>}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>
        )}
        {history.length > 0 && (
          <div>
            <p className="mb-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">Pull history</p>
            <ul className="divide-y rounded-xl border text-sm">
              {history.map((h) => (
                <li key={h.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                  {h.ok ? <CircleCheck className="size-4 shrink-0 text-emerald-600" /> : <CircleAlert className="size-4 shrink-0 text-amber-600" />}
                  <span className="font-medium">{ago(h.started_at)}</span>
                  <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-semibold text-muted-foreground">{WHY[h.trigger] ?? h.trigger}</span>
                  <span className="tabular text-muted-foreground">{fmtInt(h.rows.gsc ?? 0)} Search Console · {fmtInt(h.rows.ga4 ?? 0)} GA4 rows{h.days ? ` · last ${h.days} days` : " · full 16 months"}</span>
                  {!h.ok && <span className="w-full text-xs text-amber-700 dark:text-amber-300">{h.error ?? h.messages.find((m) => /fail/i.test(m)) ?? "Finished with gaps."}</span>}
                </li>
              ))}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
