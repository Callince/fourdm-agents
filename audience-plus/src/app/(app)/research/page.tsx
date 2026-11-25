"use client";
import * as React from "react";
import { AlertTriangle, CheckCircle2, History, Loader2, MessageSquarePlus, Sparkles, Trash2 } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/dialog";
import { Async, EmptyState, Skeleton } from "@/components/ui/states";
import { useShell } from "@/components/shell/app-shell";
import { api, type ApiClientError, useApi } from "@/lib/api";
import { ago, cn } from "@/lib/utils";
import { Composer, type Submit } from "./_components/composer";
import { JobView } from "./_components/job-view";
import type { Job, JobSummary } from "./_components/types";

function HistoryList({ state, selected, onSelect, onDelete }: {
  state: ReturnType<typeof useApi<{ items: JobSummary[] }>>;
  selected: string | null;
  onSelect: (id: string | null) => void;
  onDelete: (id: string) => void;
}) {
  return (
    <div className="flex h-full flex-col">
      <Button variant="outline" className="mb-4 w-full justify-start" onClick={() => onSelect(null)}><MessageSquarePlus /> New research</Button>
      <p className="mb-2 px-1 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Past research</p>
      <Async
        state={state}
        isEmpty={(d) => !d.items.length}
        loading={<div className="space-y-2">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-12" />)}</div>}
        empty={<p className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">Nothing yet. Ask a question or run an assessment — every run is kept here.</p>}
      >
        {(d) => (
          <ul className="-mx-1 flex-1 space-y-0.5 overflow-y-auto px-1 scrollbar-thin">
            {d.items.map((j) => {
              const live = j.status === "queued" || j.status === "running";
              return (
                <li key={j.id} className="group relative">
                  <button type="button" onClick={() => onSelect(j.id)}
                    className={cn("w-full rounded-xl px-3 py-2 pr-8 text-left transition", selected === j.id ? "bg-m-research/10" : "hover:bg-muted")}>
                    <span className="line-clamp-2 text-sm font-medium leading-snug">{j.question && j.assessment === "deep_research" ? j.question : j.title}</span>
                    <span className="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                      {live ? <Loader2 className="size-3 animate-spin text-m-research" /> : j.status === "failed" ? <AlertTriangle className="size-3 text-destructive" /> : <CheckCircle2 className="size-3 text-emerald-600 dark:text-emerald-400" />}
                      {live ? "Running…" : j.status === "failed" ? "Failed" : j.narrated_by === "llm" ? "AI narrated" : "Rule-based"}
                      <span>· {ago(j.created_at)}</span>
                    </span>
                  </button>
                  <button type="button" aria-label="Delete" onClick={() => onDelete(j.id)}
                    className="absolute right-1.5 top-2 rounded-lg p-1 text-muted-foreground opacity-0 transition hover:bg-card hover:text-destructive focus:opacity-100 group-hover:opacity-100">
                    <Trash2 className="size-3.5" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </Async>
    </div>
  );
}

export default function ResearchPageRoute() {
  return (
    <React.Suspense fallback={<Skeleton className="h-64" />}>
      <ResearchPage />
    </React.Suspense>
  );
}

function ResearchPage() {
  const shell = useShell();
  const role = shell.tenants.find((t) => t.id === shell.tenantId)?.role ?? "viewer";
  const canRun = shell.user.role === "agency_admin" || role === "analyst" || role === "admin";
  // Keep the open job in the URL (?job=…) so a refresh or shared link lands on it.
  const search = useSearchParams();
  const [selected, setSelected] = React.useState<string | null>(() => search.get("job"));
  const [busy, setBusy] = React.useState(false);
  const [drawer, setDrawer] = React.useState(false);
  const [live, setLive] = React.useState(false);
  const history = useApi<{ items: JobSummary[] }>(shell.tenantId ? "/api/research" : null, { poll: live ? 2500 : 20000 });
  const anyLive = !!history.data?.items.some((j) => j.status === "queued" || j.status === "running");
  if (anyLive !== live) setLive(anyLive);
  const select = React.useCallback((id: string | null) => {
    setSelected(id);
    setDrawer(false);
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("job", id); else url.searchParams.delete("job");
    window.history.replaceState(null, "", url);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  async function submit(s: Submit) {
    setBusy(true);
    try {
      const r = await api.post<{ id: string }>("/api/research", s);
      select(r.id);
      history.reload();
    } catch (e) {
      const err = e as ApiClientError;
      toast.error(err.message, { description: err.hint });
    } finally {
      setBusy(false);
    }
  }
  function rerun(job: Job) {
    const days = Math.max(1, Math.round((new Date(job.params.to).getTime() - new Date(job.params.from).getTime()) / 864e5));
    void submit({
      ...(job.assessment === "deep_research" ? { question: job.question ?? "" } : { assessment: job.assessment }),
      params: { days, compare: !!job.params.compareFrom, ...(job.params.design ? { design: job.params.design } : {}), ...(job.params.cohort ? { cohort: job.params.cohort } : {}) },
      ...(job.override ? { override: job.override as Submit["override"] } : {}),
    });
  }
  async function remove(id: string) {
    try {
      await api.del(`/api/research/${id}`);
      if (selected === id) select(null);
      history.reload();
      toast.success("Research deleted");
    } catch (e) {
      toast.error((e as ApiClientError).message);
    }
  }

  if (!shell.tenantId)
    return (
      <div className="mx-auto max-w-2xl">
        <PageHeader title="Deep Research" icon={Sparkles} accent="var(--m-research)" />
        <EmptyState icon={Sparkles} title="Pick a brand first" body="Research runs on one brand's first-party data. Create or pick a brand from the switcher." />
      </div>
    );

  return (
    <div>
      <PageHeader
        title="Deep Research"
        description="Ask a question or run an assessment. Every number is computed from your rollups first; the model only interprets, cites and flags what it can't support."
        icon={Sparkles}
        accent="var(--m-research)"
        actions={
          <>
            <Button variant="outline" size="sm" className="lg:hidden" onClick={() => setDrawer(true)}><History /> History</Button>
            {selected && <Button size="sm" variant="outline" onClick={() => select(null)}><MessageSquarePlus /> New</Button>}
          </>
        }
      />
      <div className="grid gap-6 lg:grid-cols-[260px_minmax(0,1fr)]">
        <aside className="hidden lg:block">
          <div className="sticky top-4 max-h-[calc(100dvh-7rem)]">
            <HistoryList state={history} selected={selected} onSelect={select} onDelete={remove} />
          </div>
        </aside>
        <Sheet open={drawer} onOpenChange={setDrawer} title="Past research" side="right">
          <div className="h-full overflow-hidden p-4"><HistoryList state={history} selected={selected} onSelect={select} onDelete={remove} /></div>
        </Sheet>

        <main className="min-w-0 space-y-8 pb-10">
          {selected ? (
            <>
              <JobView key={selected} id={selected} onRerun={rerun} onDelete={remove} />
              <div className="border-t pt-6">
                <Composer compact onSubmit={submit} busy={busy} canRun={canRun} />
              </div>
            </>
          ) : (
            <div className="mx-auto max-w-4xl">
              <div className="mb-5">
                <h2 className="font-display text-xl font-semibold">What do you want to know?</h2>
                <p className="mt-1 text-sm text-muted-foreground">Ask in plain words — the analyst picks the right assessments, computes the numbers, and explains them with citations you can click.</p>
              </div>
              <Composer onSubmit={submit} busy={busy} canRun={canRun} />
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
