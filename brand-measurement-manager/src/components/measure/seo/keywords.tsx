"use client";
import * as React from "react";
import { DownloadCloud, FileUp, Plus, RefreshCw, Search, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/form";
import { Async, EmptyState, LoadingBlock } from "@/components/ui/states";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { useCanEdit } from "@/components/shell/app-shell";
import type { Job } from "@/server/measure/cache";
import type { MeasureState } from "@/lib/period";
import type { TrackResult, TrackedKeyword } from "./types";
import { NotMeasured, Section, day, int, pos } from "./ui";

const SRC: Record<string, string> = { dataforseo: "tracker", import: "imported", demo: "demo tracker", gsc: "Search Console average" };
const ORIGIN: Record<string, string> = { manual: "added", gsc: "Search Console", import: "import", demo: "demo" };
type ImportResult = { kind: string; keywords_added: number; keywords_updated: number; readings: number; work_added: number; notes: string[] };

/** The tracked keywords: add, take from Search Console, import a sheet, update rankings (with the job's log). */
export function KeywordsTab({ m, onChanged }: { m: MeasureState; onChanged: () => void }) {
  const base = `/api/measure/seo/keywords?c=${m.campaignId}`;
  const canEdit = useCanEdit();
  const list = useApi<{ keywords: TrackedKeyword[] }>(m.campaignId ? base : null);
  const track = useApi<{ job: Job<TrackResult> | null }>(m.withP("/api/measure/seo/track"), { poll: 3000 });
  const [text, setText] = React.useState("");
  const [q, setQ] = React.useState("");
  const [busy, setBusy] = React.useState<string | null>(null);
  const [msg, setMsg] = React.useState<{ ok: boolean; text: string } | null>(null);
  const file = React.useRef<HTMLInputElement>(null);
  const job = track.data?.job ?? null;
  const running = job?.status === "running";
  const watching = React.useRef<string | null>(null);
  const reloadList = list.reload;
  React.useEffect(() => {
    if (!job) return;
    if (job.status === "running") watching.current = job.id;
    else if (watching.current === job.id) { watching.current = null; reloadList(); onChanged(); }    // the run this page watched has finished
  }, [job, reloadList, onChanged]);

  const act = async (name: string, fn: () => Promise<string>) => {
    setBusy(name); setMsg(null);
    try { setMsg({ ok: true, text: await fn() }); list.reload(); onChanged(); }
    catch (e) { const x = e as ApiClientError & { hint?: string }; setMsg({ ok: false, text: [x.message, x.hint].filter(Boolean).join(" ") }); }
    finally { setBusy(null); }
  };
  const add = () => act("add", async () => {
    const r = await api.post<{ added: number; updated: number; total: number }>(base, { text });
    setText("");
    return `${r.added} added, ${r.updated} already tracked. ${r.total} keywords are tracked.`;
  });
  const fromGsc = () => act("gsc", async () => {
    const r = await api.post<{ added: number; total: number; non_brand: number; brand: number; from: string | null; to: string | null }>(`/api/measure/seo/keywords/from-gsc?c=${m.campaignId}`, {});
    return `Took the top ${r.non_brand} non-brand and ${r.brand} brand queries by clicks, ${day(r.from)} to ${day(r.to)}. ${r.added} are new; ${r.total} keywords are tracked.`;
  });
  const upload = (f: File) => act("import", async () => {
    const form = new FormData(); form.append("file", f); form.append("c", m.campaignId ?? "");
    const res = await fetch("/api/measure/seo/keywords/import", { method: "POST", body: form, credentials: "same-origin" });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw Object.assign(new Error(data?.error?.message ?? "The file could not be read"), { hint: data?.error?.hint });
    const r = data as ImportResult;
    return [`${f.name}: ${r.keywords_added} keywords added, ${r.keywords_updated} updated, ${r.readings} position readings and ${r.work_added} shipped work items stored.`, ...r.notes].join(" ");
  });
  const start = async () => {
    setMsg(null);
    try { const r = await api.post<{ job: Job<TrackResult> }>(m.withP("/api/measure/seo/track")!, {}); track.setData(r); }
    catch (e) { const x = e as ApiClientError; setMsg({ ok: false, text: [x.message, x.hint].filter(Boolean).join(" ") }); }
  };
  const remove = (ids: number[] | "all") => act("remove", async () => {
    const r = await api.del<{ removed: number }>(ids === "all" ? `${base}&all=1` : `${base}&id=${ids.join(",")}`);
    return `${r.removed} ${r.removed === 1 ? "keyword" : "keywords"} removed with their readings.`;
  });

  return (
    <div className="space-y-5">
      <Section title="Tracked keywords" description="The fixed set whose positions are read at the start and the end of every period"
        right={canEdit && <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={fromGsc} disabled={!!busy}><DownloadCloud className="size-4" /> {busy === "gsc" ? "Taking…" : "Take from Search Console"}</Button>
          <Button variant="outline" onClick={() => file.current?.click()} disabled={!!busy}><FileUp className="size-4" /> {busy === "import" ? "Reading…" : "Import .xlsx / .csv"}</Button>
          <input ref={file} type="file" accept=".xlsx,.xlsm,.csv,.tsv" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) upload(f); }} />
          <Button onClick={start} disabled={running || !m.period}><RefreshCw className={running ? "size-4 animate-spin" : "size-4"} /> {running ? "Updating…" : "Update rankings"}</Button>
        </div>}>
        {canEdit && <><div className="grid gap-3 md:grid-cols-[1fr_auto] md:items-end">
          <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} placeholder="Add keywords — one per line, or separated by commas" aria-label="Keywords to add" />
          <Button variant="secondary" onClick={add} disabled={!!busy || !text.trim()}><Plus className="size-4" /> Add</Button>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">The import reads a plain keyword list, the SEO Campaign Manager's keyword board or portfolio export, and its work plan (shipped items go to the work log).</p></>}
        {msg && <p role="status" className={msg.ok ? "mt-2 text-sm text-emerald-700 dark:text-emerald-300" : "mt-2 text-sm text-rose-600 dark:text-rose-400"}>{msg.text}</p>}

        {job && (
          <div className="mt-4 rounded-xl border bg-muted/30 p-3" aria-live="polite">
            <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">Update rankings
              <Badge variant={job.status === "running" ? "info" : job.status === "done" ? "success" : "danger"}>{job.status === "running" ? "running" : job.status === "done" ? "finished" : "failed"}</Badge>
              <span className="text-xs font-normal text-muted-foreground">started {new Date(job.started_at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span></p>
            <ul className="mt-2 max-h-44 space-y-0.5 overflow-y-auto font-mono text-xs text-muted-foreground scrollbar-thin">{job.log.map((l, i) => <li key={i}>{l}</li>)}{job.status === "running" && job.log.length === 0 && <li>Starting…</li>}</ul>
            {job.error && <p className="mt-2 text-sm text-rose-600 dark:text-rose-400">{job.error}</p>}
            {job.result && job.result.gaps.length > 0 && <ul className="mt-2 space-y-1">{job.result.gaps.map((g) => <li key={g}><NotMeasured>{g}</NotMeasured></li>)}</ul>}
          </div>
        )}
      </Section>

      <Async state={list} loading={<LoadingBlock rows={6} />}>{(d) => {
        const rows = d.keywords.filter((k) => !q || k.keyword.includes(q.toLowerCase()) || k.cluster.toLowerCase().includes(q.toLowerCase()));
        if (!d.keywords.length) return <EmptyState icon={Search} title="No keywords are tracked yet" body="Take the top queries from Search Console, import a sheet, or type a few above. Until then the Rankings tab shows the period's top Search Console queries." />;
        return (
          <Section title={`${int(d.keywords.length)} keywords`} description="Latest stored position of each. A tracker reading is preferred to a Search Console average."
            right={<div className="flex gap-2"><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a keyword" aria-label="Find a keyword" className="h-9 w-44" />
              {canEdit && <Button variant="ghost" disabled={!!busy} onClick={() => { if (window.confirm(`Remove all ${d.keywords.length} tracked keywords and their readings?`)) remove("all"); }}>Remove all</Button>}</div>}>
            <div className="-mx-2 overflow-x-auto"><Table>
              <THead><TR><TH>Keyword</TH><TH className="hidden sm:table-cell">Cluster</TH><TH className="text-right">Position</TH><TH className="hidden md:table-cell">Read</TH><TH className="hidden text-right lg:table-cell">Searches / month</TH><TH className="hidden md:table-cell">From</TH><TH /></TR></THead>
              <TBody>{rows.slice(0, 300).map((k) => (
                <TR key={k.id}>
                  <TD><span className="font-medium">{k.keyword}</span>{k.kw_type === "brand" && <Badge variant="outline" className="ml-2">brand</Badge>}</TD>
                  <TD className="hidden text-muted-foreground sm:table-cell">{k.cluster || "—"}</TD>
                  <TD className="text-right font-semibold tabular">{k.position_date ? pos(k.position == null ? null : Math.round(k.position * 10) / 10) : <span className="font-normal text-muted-foreground">no reading</span>}</TD>
                  <TD className="hidden text-xs text-muted-foreground md:table-cell">{k.position_date ? `${day(k.position_date, false)} · ${SRC[k.position_source ?? ""] ?? k.position_source}` : "—"}</TD>
                  <TD className="hidden text-right tabular lg:table-cell">{int(k.volume)}</TD>
                  <TD className="hidden text-xs text-muted-foreground md:table-cell">{ORIGIN[k.origin] ?? k.origin}</TD>
                  <TD className="text-right">{canEdit && <Button variant="ghost" size="icon" aria-label={`Remove “${k.keyword}”`} disabled={!!busy} onClick={() => remove([k.id])}><Trash2 className="size-4" /></Button>}</TD>
                </TR>
              ))}</TBody>
            </Table></div>
            {rows.length > 300 && <p className="mt-2 text-xs text-muted-foreground">Showing 300 of {int(rows.length)}.</p>}
            {rows.length === 0 && <NotMeasured>No keyword matches.</NotMeasured>}
          </Section>
        );
      }}</Async>
    </div>
  );
}
