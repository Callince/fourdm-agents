"use client";
import * as React from "react";
import { toast } from "sonner";
import { Cpu, ExternalLink, RefreshCw } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Async, EmptyState } from "@/components/ui/states";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { ago, cn } from "@/lib/utils";

type Platform = { key: string; asset: string; asset_label: string; label: string; surfaces: string[]; feeds: { url: string }[]; last_checked: string | null; pointers: number };
type Pointer = { id: string; pointer: string; detail: string; status: string; source: string; applies_to: string[]; origin: string; updated_at: string };
type Update = { id: number; platform: string; date: string | null; title: string; url: string; official: boolean; digested: boolean };
type Data = { state: { platforms: number; pointers: number; confirmed: number; learnt: number; updates: number; undigested: number; last: string | null }; platforms: Platform[]; platform: string | null; pointers: Pointer[]; updates: Update[] };

export default function AlgorithmsPage() {
  const [sel, setSel] = React.useState<string | null>(null);
  const state = useApi<Data>(`/api/algorithms${sel ? `?platform=${sel}` : ""}`);
  const [busy, setBusy] = React.useState(false);
  async function refresh() {
    setBusy(true);
    try {
      const r = await api.post<{ added: number; sources: number; sources_ok: number; skipped: boolean; failed: string[]; closed: string[]; error?: string }>("/api/algorithms", {});
      if (r.error) toast.message("The change feeds could not be read just now", { description: "The stored pointers are unaffected. Try again in a little while." });
      else toast.success(`${r.sources_ok} of ${r.sources} sources read — ${r.added} new change${r.added === 1 ? "" : "s"} stored`, { description: [r.added ? "They are turned into pointers on the next builder run." : "", r.closed.length ? `${r.closed.length} source(s) do not allow automated reading and are left alone.` : "", r.failed.length ? `${r.failed.length} did not answer and will be tried again.` : ""].filter(Boolean).join(" ") || undefined });
      state.reload();
    } catch (e) {
      toast.error((e as ApiClientError).message, { description: (e as ApiClientError).hint });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div>
      <PageHeader icon={Cpu} accent="var(--m-keywords)" title="Algorithm knowledge"
        description="How every platform of every digital asset ranks, recommends and delivers — kept in the database and reused on every run, so it is never researched twice. The platforms' official change feeds are read once a day; only a new change costs a model call."
        actions={<Button variant="outline" onClick={refresh} loading={busy}><RefreshCw /> Read the official feeds now</Button>} />
      <Async state={state}>{(d) => {
        if (!d.platforms.length) return <EmptyState icon={Cpu} title="The knowledge base is empty" body="The bundled seed could not be loaded. Run the Algorithm intelligence agent from the builder to load it." />;
        const assets = [...new Map(d.platforms.map((p) => [p.asset, p.asset_label || p.asset])).entries()];
        const cur = d.platforms.find((p) => p.key === d.platform);
        const label = new Map(d.platforms.map((p) => [p.key, p.label]));
        return (
          <div className="space-y-5">
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
              {[["Platforms", d.state.platforms, `${assets.length} digital assets`], ["Pointers", d.state.pointers, `${d.state.confirmed} stated by the platform itself`], ["Learnt from changes", d.state.learnt, "added after the seed"], ["Changes on record", d.state.updates, d.state.undigested ? `${d.state.undigested} waiting for the next run` : "all read"], ["Feeds last read", d.state.last ? ago(d.state.last) : "never", "refreshed daily"]].map(([l, v, s]) => (
                <Card key={String(l)}><CardContent className="p-4"><p className="text-xs text-muted-foreground">{l}</p><p className="font-display text-xl font-bold tabular">{typeof v === "number" ? v.toLocaleString("en-IN") : v}</p><p className="text-[11px] text-muted-foreground">{s}</p></CardContent></Card>
              ))}
            </div>
            <div className="grid gap-5 lg:grid-cols-[260px_minmax(0,1fr)]">
              <nav aria-label="Platforms" className="flex gap-2 overflow-x-auto pb-1 lg:sticky lg:top-6 lg:max-h-[calc(100vh-3rem)] lg:flex-col lg:gap-0.5 lg:self-start lg:overflow-y-auto lg:overflow-x-visible scrollbar-thin">
                {assets.map(([a, al]) => (
                  <React.Fragment key={a}>
                    <p className="hidden px-1 pt-3 text-[10px] font-bold uppercase tracking-wider text-[var(--m-keywords)] lg:block">{al}</p>
                    {d.platforms.filter((p) => p.asset === a).map((p) => (
                      <button key={p.key} onClick={() => setSel(p.key)} aria-current={p.key === d.platform} className={cn("flex min-w-[170px] items-center justify-between gap-2 rounded-lg px-3 py-1.5 text-left text-[13px] font-semibold transition lg:min-w-0", p.key === d.platform ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/60")}>
                        <span className="truncate">{p.label}</span><span className="tabular text-[11px] text-muted-foreground">{p.pointers}</span>
                      </button>
                    ))}
                  </React.Fragment>
                ))}
              </nav>
              <div className="min-w-0 space-y-4">
                {cur && (
                  <Card><CardContent className="p-5">
                    <div className="flex flex-wrap items-center gap-2"><h2 className="font-display text-xl font-bold">{cur.label}</h2><Badge variant="muted">{cur.asset_label}</Badge>{cur.surfaces.slice(0, 8).map((s) => <Badge key={s} variant="outline">{s}</Badge>)}</div>
                    <p className="mt-1 text-xs text-muted-foreground">{d.pointers.length} pointers · change sources: {cur.feeds.length ? cur.feeds.map((f) => f.url.replace(/^https?:\/\//, "").split("/")[0]).join(", ") : "none on record"} · last read {cur.last_checked ? ago(cur.last_checked) : "not yet"}</p>
                    <ol className="mt-4 space-y-3">
                      {d.pointers.map((p, i) => (
                        <li key={p.id} className="rounded-xl border p-3">
                          <p className="flex flex-wrap items-center gap-2 text-sm font-semibold"><span className="tabular text-muted-foreground">{i + 1}</span>{p.pointer}
                            <Badge variant={p.status === "confirmed" ? "success" : "warning"}>{p.status === "confirmed" ? "stated by the platform" : "inferred from practice"}</Badge>
                            {p.origin === "update" && <Badge variant="info">recent change</Badge>}</p>
                          <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">{p.detail}</p>
                          <p className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                            {p.applies_to.map((a) => <span key={a} className="rounded-md bg-muted px-1.5 py-0.5">{a}</span>)}
                            {/^https?:\/\//.test(p.source) && <a href={p.source} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-semibold text-primary hover:underline">Source <ExternalLink className="size-3" /></a>}
                          </p>
                        </li>
                      ))}
                    </ol>
                  </CardContent></Card>
                )}
                <Card><CardContent className="p-5">
                  <h2 className="font-display text-base font-bold">Change log</h2>
                  <p className="mt-0.5 text-xs text-muted-foreground">Items read from the platforms' own announcement feeds. “Pending” items are read by the model on the next builder run and become pointers if they change anything for a brand.</p>
                  {!d.updates.length ? <p className="mt-3 text-sm text-muted-foreground">No change has been read yet. Use “Read the official feeds now”, or wait for the daily read.</p> : (
                    <ul className="mt-3 divide-y text-sm">
                      {d.updates.map((u) => (
                        <li key={u.id} className="flex flex-wrap items-center gap-2 py-2">
                          <span className="w-20 shrink-0 tabular text-xs text-muted-foreground">{u.date ?? "undated"}</span><Badge variant="muted">{label.get(u.platform) ?? u.platform}</Badge>
                          <a href={u.url || undefined} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate hover:underline">{u.title}</a>
                          <Badge variant={u.digested ? "success" : "warning"}>{u.digested ? "read" : "pending"}</Badge>
                        </li>
                      ))}
                    </ul>
                  )}
                </CardContent></Card>
              </div>
            </div>
          </div>
        );
      }}</Async>
    </div>
  );
}
