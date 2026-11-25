"use client";
import * as React from "react";
import Link from "next/link";
import { AlertOctagon, CheckCircle2, FileSpreadsheet, History, KeyRound, Megaphone, Pause, Play, Plus, RefreshCw, Trash2, Unplug, Zap } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Select } from "@/components/ui/form";
import { Async, EmptyState, Skeleton } from "@/components/ui/states";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tip } from "@/components/ui/tooltip";
import { ExportPanel } from "@/components/exports/export-panel";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { ago, cn, fmtInt, pct } from "@/lib/utils";
import { ConnectDialog } from "./_components/connect-dialog";
import { HistoryDialog } from "./_components/history-dialog";
import { PaidPerformance } from "./_components/paid";
import { PLATFORM_SHORT, STATUS, splitError, type DestRow, type PlatformKey, type RunOutcome, type SyncList } from "./_components/types";

export default function CampaignsPage() {
  const state = useApi<SyncList>("/api/sync", { poll: 30_000 });
  const [connect, setConnect] = React.useState<{ segmentId?: string; platform?: PlatformKey } | null>(null);
  const [history, setHistory] = React.useState<DestRow | null>(null);
  const [running, setRunning] = React.useState<Set<string>>(new Set());

  // /campaigns?connect=<segmentId> (from the Audience segment dialog)
  React.useEffect(() => {
    const seg = new URLSearchParams(window.location.search).get("connect");
    if (seg) setConnect({ segmentId: seg });
  }, []);

  const runNow = async (id: string, label: string) => {
    setRunning((s) => new Set(s).add(id));
    try {
      const r = await api.post<RunOutcome>(`/api/sync/${id}/run`);
      if (r.status === "ok") toast.success(`${label}: synced`, { description: `${fmtInt(r.uploaded)} hashed identities uploaded · ${fmtInt(r.counts.excluded_no_consent)} excluded (no consent)` });
      else if (r.status === "warning") toast.warning(`${label}: nothing uploaded`, { description: r.error ?? undefined });
      else toast.error(`${label}: ${r.status === "blocked" ? "blocked" : "failed"}`, { description: `${r.error ?? ""}${r.hint ? ` — ${r.hint}` : ""}` });
    } catch (e) {
      toast.error((e as ApiClientError).message, { description: (e as ApiClientError).hint });
    } finally {
      setRunning((s) => {
        const n = new Set(s);
        n.delete(id);
        return n;
      });
      state.reload();
    }
  };
  const patch = async (id: string, body: Record<string, unknown>) => {
    try {
      await api.patch(`/api/sync/${id}`, body);
      state.reload();
    } catch (e) {
      toast.error((e as ApiClientError).message);
    }
  };
  const disconnect = async (d: DestRow) => {
    if (!confirm(`Disconnect "${d.segment_name}" from ${PLATFORM_SHORT[d.platform]}? Future syncs stop; the audience already on the platform is left as is.`)) return;
    try {
      const r = await api.del<{ note?: string }>(`/api/sync/${d.id}`);
      toast.success("Disconnected", { description: r.note });
      state.reload();
    } catch (e) {
      toast.error((e as ApiClientError).message);
    }
  };

  return (
    <div>
      <PageHeader
        title="Campaigns"
        description="Which segments are live on which ad platform — only consented members, hashed before matching — and what paid media really costs per lead and sale."
        icon={Megaphone}
        accent="var(--m-campaigns)"
        actions={
          <>
            <Button variant="outline" size="sm" onClick={state.reload}>
              <RefreshCw /> Refresh
            </Button>
            <Button size="sm" onClick={() => setConnect({})} disabled={!state.data}>
              <Plus /> Connect a segment
            </Button>
          </>
        }
      />
      <Async
        state={state}
        loading={
          <div className="space-y-3">
            <Skeleton className="h-24 rounded-2xl" />
            <Skeleton className="h-64 rounded-2xl" />
          </div>
        }
      >
        {(d) => (
          <div className="space-y-6">
            <FailureBanner items={d.items} onRun={runNow} running={running} />
            <Tabs defaultValue="sync">
              <TabsList>
                <TabsTrigger value="sync">
                  <Zap /> Automatic sync
                </TabsTrigger>
                <TabsTrigger value="file">
                  <FileSpreadsheet /> Upload a file
                </TabsTrigger>
              </TabsList>
              <TabsContent value="file">
                <ExportPanel />
              </TabsContent>
              <TabsContent value="sync" className="space-y-6">
            <PlatformStrip d={d} />
            {!d.items.length ? (
              <EmptyState
                icon={Megaphone}
                title="No segments are synced yet"
                body={
                  d.segments.length
                    ? "Connect a saved segment to Google Ads Customer Match, Meta Custom Audiences or LinkedIn (beta). Connect the platform's credentials in Settings first."
                    : "Save a segment in Audience first, then connect it to an ad platform here."
                }
                action={
                  d.segments.length ? (
                    <Button onClick={() => setConnect({})}>
                      <Plus /> Connect a segment
                    </Button>
                  ) : (
                    <Button asChild>
                      <Link href="/audience">Build a segment</Link>
                    </Button>
                  )
                }
              />
            ) : (
              <>
                <Matrix d={d} onConnect={(segmentId, platform) => setConnect({ segmentId, platform })} onHistory={setHistory} />
                <Card className="overflow-hidden">
                  <CardHeader>
                    <CardTitle>Destinations</CardTitle>
                    <CardDescription>Counts are from the latest run. Match rate is only shown when the platform reports it.</CardDescription>
                  </CardHeader>
                  <Table>
                    <THead>
                      <TR>
                        <TH>Segment → platform</TH>
                        <TH>Status</TH>
                        <TH>Last sync</TH>
                        <TH className="text-right">Uploaded</TH>
                        <TH className="text-right">Eligible</TH>
                        <TH className="text-right">Excluded</TH>
                        <TH className="text-right">Match</TH>
                        <TH>Schedule</TH>
                        <TH />
                      </TR>
                    </THead>
                    <TBody>
                      {d.items.map((x) => {
                        const st = STATUS[x.status] ?? { label: x.status, variant: "muted" as const };
                        const busy = running.has(x.id) || x.status === "running";
                        return (
                          <TR key={x.id}>
                            <TD className="max-w-[240px]">
                              <p className="truncate font-semibold">{x.segment_name}</p>
                              <p className="text-xs text-muted-foreground">{PLATFORM_SHORT[x.platform]}</p>
                            </TD>
                            <TD>
                              <Tip content={x.last_error ?? st.label}>
                                <span>
                                  <Badge variant={st.variant}>{st.label}</Badge>
                                </span>
                              </Tip>
                            </TD>
                            <TD className="whitespace-nowrap text-xs text-muted-foreground">{ago(x.last_sync_at)}</TD>
                            <TD className="text-right font-semibold tabular">{fmtInt(x.uploaded)}</TD>
                            <TD className="text-right tabular">{x.eligible == null ? "—" : fmtInt(x.eligible)}</TD>
                            <TD className="text-right text-xs tabular">
                              {x.excluded_no_consent == null ? (
                                "—"
                              ) : (
                                <Tip content={`${fmtInt(x.excluded_no_consent)} without marketing consent · ${fmtInt(x.excluded_no_identifier ?? 0)} without a hashed email/phone`}>
                                  <span className={cn(x.excluded_no_consent > 0 && "text-amber-700 dark:text-amber-300")}>
                                    {fmtInt(x.excluded_no_consent)} / {fmtInt(x.excluded_no_identifier ?? 0)}
                                  </span>
                                </Tip>
                              )}
                            </TD>
                            <TD className="text-right tabular">{x.match_rate == null ? <span className="text-xs text-muted-foreground">unknown</span> : pct(x.match_rate)}</TD>
                            <TD>
                              <Select value={x.schedule} onChange={(e) => patch(x.id, { schedule: e.target.value })} className="h-8 w-28 text-xs" aria-label="Schedule">
                                <option value="hourly">Hourly</option>
                                <option value="nightly">Nightly</option>
                                <option value="manual">Manual</option>
                              </Select>
                            </TD>
                            <TD>
                              <div className="flex justify-end gap-1">
                                <Button size="sm" variant="outline" onClick={() => runNow(x.id, `${x.segment_name} → ${PLATFORM_SHORT[x.platform]}`)} loading={busy} disabled={x.status === "paused"}>
                                  {!busy && <Play />} Run now
                                </Button>
                                <Button size="icon" variant="ghost" aria-label="Run history" onClick={() => setHistory(x)}>
                                  <History />
                                </Button>
                                <Button size="icon" variant="ghost" aria-label={x.status === "paused" ? "Resume" : "Pause"} onClick={() => patch(x.id, { paused: x.status !== "paused" })}>
                                  {x.status === "paused" ? <Play /> : <Pause />}
                                </Button>
                                <Button size="icon" variant="ghost" aria-label="Disconnect" onClick={() => disconnect(x)}>
                                  <Trash2 />
                                </Button>
                              </div>
                            </TD>
                          </TR>
                        );
                      })}
                    </TBody>
                  </Table>
                </Card>
              </>
            )}
                <PaidPerformance />
              </TabsContent>
            </Tabs>
            <Dialog open={!!connect} onOpenChange={(o) => !o && setConnect(null)}>
              {connect && (
                <ConnectDialog
                  segments={d.segments}
                  platforms={d.platforms}
                  initial={connect}
                  onDone={(created, now) => {
                    setConnect(null);
                    state.reload();
                    if (created && now) runNow(created.id, "New destination");
                  }}
                />
              )}
            </Dialog>
            <Dialog open={!!history} onOpenChange={(o) => !o && setHistory(null)}>
              {history && <HistoryDialog dest={history} />}
            </Dialog>
          </div>
        )}
      </Async>
    </div>
  );
}

/** Loud, top-of-page list of every failing or blocked destination, with the error and the fix. */
function FailureBanner({ items, onRun, running }: { items: DestRow[]; onRun: (id: string, label: string) => void; running: Set<string> }) {
  const bad = items.filter((x) => x.status === "error" || x.status === "blocked");
  if (!bad.length) return null;
  return (
    <div role="alert" className="rounded-2xl border border-rose-500/40 bg-rose-500/8 p-4">
      <div className="mb-3 flex items-center gap-2">
        <AlertOctagon className="size-5 text-rose-600 dark:text-rose-400" />
        <p className="font-display font-semibold text-rose-700 dark:text-rose-300">
          {bad.length} sync{bad.length > 1 ? "s" : ""} not delivering — these audiences are stale on the ad platforms
        </p>
      </div>
      <ul className="space-y-2">
        {bad.map((x) => {
          const { message, fix } = splitError(x.last_error);
          const label = `${x.segment_name} → ${PLATFORM_SHORT[x.platform]}`;
          const credFix = x.status === "blocked" || /credential|token|Settings/i.test(fix ?? "");
          return (
            <li key={x.id} className="flex flex-col gap-2 rounded-xl bg-card/70 p-3 sm:flex-row sm:items-center">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold">
                  <Badge variant="danger" className="mr-1.5">
                    {x.status === "blocked" ? "Blocked" : "Failed"}
                  </Badge>
                  {label}
                </p>
                <p className="mt-0.5 text-sm">{message || "Sync failed"}</p>
                {fix && <p className="mt-0.5 text-sm text-muted-foreground">Fix: {fix}</p>}
              </div>
              <div className="flex shrink-0 gap-2">
                {credFix && (
                  <Button size="sm" variant="outline" asChild>
                    <Link href="/settings?tab=ads">
                      <KeyRound /> Credentials
                    </Link>
                  </Button>
                )}
                <Button size="sm" variant="destructive" onClick={() => onRun(x.id, label)} loading={running.has(x.id)}>
                  Retry
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function PlatformStrip({ d }: { d: SyncList }) {
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      {d.platforms.map((p) => {
        const live = d.items.filter((x) => x.platform === p.platform && x.status === "ok").length;
        const total = d.items.filter((x) => x.platform === p.platform).length;
        return (
          <Card key={p.platform} className="p-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="font-display font-semibold">{p.label}</p>
                <p className="text-xs text-muted-foreground">{p.identifiers}</p>
              </div>
              {p.connected ? (
                <Badge variant={p.credential_status === "ok" ? "success" : p.credential_status === "failed" ? "danger" : "info"}>
                  <CheckCircle2 /> {p.credential_status === "ok" ? "Connected" : p.credential_status === "failed" ? "Test failed" : "Saved, untested"}
                </Badge>
              ) : (
                <Badge variant="muted">
                  <Unplug /> Not connected
                </Badge>
              )}
            </div>
            <p className="mt-3 text-sm tabular">
              <b>{live}</b> live of {total} destination{total === 1 ? "" : "s"}
            </p>
            {!p.connected && (
              <Link href="/settings?tab=ads" className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline">
                <KeyRound className="size-3.5" /> {p.platform === "linkedin" ? "On request — add credentials to enable the beta" : "Connect in Settings → Ad accounts"}
              </Link>
            )}
            {p.connected && p.last_test_message && <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{p.last_test_message}</p>}
          </Card>
        );
      })}
    </div>
  );
}

/** Segment × platform matrix: where each segment is live. */
function Matrix({ d, onConnect, onHistory }: { d: SyncList; onConnect: (segmentId: string, p: PlatformKey) => void; onHistory: (x: DestRow) => void }) {
  const segs = d.segments.filter((s) => d.items.some((x) => x.segment_id === s.id));
  const rest = d.segments.length - segs.length;
  return (
    <Card className="overflow-hidden">
      <CardHeader>
        <CardTitle>Live audiences</CardTitle>
        <CardDescription>Which segment is on which platform{rest > 0 ? ` · ${rest} saved segment${rest > 1 ? "s" : ""} not synced anywhere` : ""}.</CardDescription>
      </CardHeader>
      <CardContent className="px-0 pb-0">
        <Table>
          <THead>
            <TR>
              <TH>Segment</TH>
              {d.platforms.map((p) => (
                <TH key={p.platform}>{PLATFORM_SHORT[p.platform]}</TH>
              ))}
            </TR>
          </THead>
          <TBody>
            {segs.map((s) => (
              <TR key={s.id}>
                <TD className="max-w-[220px]">
                  <p className="truncate font-semibold">{s.name}</p>
                  <p className="text-xs text-muted-foreground tabular">
                    {fmtInt(s.size)} members · {fmtInt(s.consented_size)} consented
                  </p>
                </TD>
                {d.platforms.map((p) => {
                  const x = d.items.find((i) => i.segment_id === s.id && i.platform === p.platform);
                  if (!x)
                    return (
                      <TD key={p.platform}>
                        <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={() => onConnect(s.id, p.platform)}>
                          <Plus /> Connect
                        </Button>
                      </TD>
                    );
                  const st = STATUS[x.status] ?? { label: x.status, variant: "muted" as const };
                  return (
                    <TD key={p.platform}>
                      <button type="button" onClick={() => onHistory(x)} className="text-left">
                        <Badge variant={st.variant}>{st.label}</Badge>
                        <p className="mt-0.5 text-[11px] text-muted-foreground tabular">
                          {x.last_sync_at ? ago(x.last_sync_at) : "never synced"}
                          {x.match_rate != null ? ` · ${pct(x.match_rate, 0)} match` : ""}
                        </p>
                      </button>
                    </TD>
                  );
                })}
              </TR>
            ))}
          </TBody>
        </Table>
      </CardContent>
    </Card>
  );
}
