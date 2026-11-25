"use client";
import * as React from "react";
import Link from "next/link";
import { Megaphone, RefreshCw, Trash2, Layers, ChevronLeft, ChevronRight, Check, ListChecks, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Select } from "@/components/ui/form";
import { Progress } from "@/components/ui/progress";
import { Async, EmptyState, LoadingBlock } from "@/components/ui/states";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Tip } from "@/components/ui/tooltip";
import { api, useApi, type ApiClientError, type ApiState } from "@/lib/api";
import { ago, fmtInt, pct } from "@/lib/utils";
import { Composition, ConsentNotice, MembersTable, ProfileStats } from "./composition";
import { InsightPanel } from "./insight-panel";
import { PLATFORM_LABEL, type Member, type SegmentDetail, type SegmentItem } from "./types";

const SYNC_VARIANT: Record<string, "success" | "warning" | "danger" | "muted" | "info"> = { ok: "success", warning: "warning", error: "danger", blocked: "danger", pending: "muted", running: "info", paused: "muted" };

export function SavedTab({ state, onGoBuild }: { state: ApiState<{ items: SegmentItem[] }>; onGoBuild: () => void }) {
  const [open, setOpen] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);

  const refresh = async (s: SegmentItem) => {
    setBusy(s.id);
    try {
      const r = await api.post<{ size: number; added: number; removed: number }>(`/api/segments/${s.id}/refresh`);
      toast.success(`Refreshed "${s.name}"`, { description: `${fmtInt(r.size)} members (+${r.added} / −${r.removed})` });
      state.reload();
    } catch (e) {
      toast.error((e as ApiClientError).message, { description: (e as ApiClientError).hint });
    } finally {
      setBusy(null);
    }
  };
  const remove = async (s: SegmentItem) => {
    if (!confirm(`Delete "${s.name}"? Its ad-platform connections are removed too (audiences already on the platforms stay there).`)) return;
    try {
      await api.del(`/api/segments/${s.id}`);
      toast.success(`Deleted "${s.name}"`);
      state.reload();
    } catch (e) {
      toast.error((e as ApiClientError).message);
    }
  };

  return (
    <>
      <Async
        state={state}
        isEmpty={(d) => !d.items.length}
        empty={<EmptyState icon={Layers} title="No saved segments yet" body="Build one from rules or discover clusters, then save it here to refresh and sync it." action={<Button onClick={onGoBuild}>Build a segment</Button>} />}
      >
        {(d) => (
          <Card className="overflow-hidden">
            <Table>
              <THead>
                <TR>
                  <TH>Segment</TH>
                  <TH className="text-right">Size</TH>
                  <TH>Consented</TH>
                  <TH className="text-right">Conv.</TH>
                  <TH>Refreshed</TH>
                  <TH>Synced to</TH>
                  <TH />
                </TR>
              </THead>
              <TBody>
                {d.items.map((s) => {
                  const cr = s.size ? s.consented_size / s.size : 0;
                  return (
                    <TR key={s.id} className="cursor-pointer" onClick={() => setOpen(s.id)}>
                      <TD className="max-w-[280px]">
                        <p className="truncate font-semibold">{s.name}</p>
                        <p className="flex items-center gap-1.5 truncate text-xs text-muted-foreground">
                          <Badge variant="outline">{s.kind === "cluster" ? "Cluster" : "Rules"}</Badge>
                          {s.status === "paused" && <Badge variant="warning">Paused</Badge>}
                          <span className="truncate">{s.rule_text ?? s.description ?? ""}</span>
                        </p>
                      </TD>
                      <TD className="text-right font-semibold tabular">{fmtInt(s.size)}</TD>
                      <TD className="min-w-[130px]">
                        <div className="flex items-center gap-2">
                          <Progress value={cr * 100} className="h-1.5 w-16" color="var(--m-audience)" />
                          <span className="text-xs tabular">{pct(cr, 0)}</span>
                        </div>
                        {s.size - s.consented_size > 0 && <p className="text-[11px] text-muted-foreground tabular">{fmtInt(s.size - s.consented_size)} excluded</p>}
                      </TD>
                      <TD className="text-right tabular">{pct(s.conversion_rate)}</TD>
                      <TD className="whitespace-nowrap text-xs text-muted-foreground">
                        {ago(s.last_refreshed_at)}
                        <br />
                        <span className="capitalize">{s.refresh_schedule}</span>
                      </TD>
                      <TD>
                        <div className="flex flex-wrap gap-1">
                          {s.destinations.length ? (
                            s.destinations.map((x) => (
                              <Tip key={x.id} content={x.last_error ?? `Last sync ${ago(x.last_sync_at)}${x.match_rate != null ? ` · match ${pct(x.match_rate)}` : ""}`}>
                                <span>
                                  <Badge variant={SYNC_VARIANT[x.status] ?? "muted"}>{PLATFORM_LABEL[x.platform]}</Badge>
                                </span>
                              </Tip>
                            ))
                          ) : (
                            <span className="text-xs text-muted-foreground">Not synced</span>
                          )}
                        </div>
                      </TD>
                      <TD onClick={(e) => e.stopPropagation()}>
                        <div className="flex justify-end gap-1">
                          <Button size="icon" variant="ghost" aria-label="Refresh now" onClick={() => refresh(s)} loading={busy === s.id}>
                            {busy !== s.id && <RefreshCw />}
                          </Button>
                          <Button size="icon" variant="ghost" aria-label="Delete" onClick={() => remove(s)}>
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
        )}
      </Async>
      <Dialog open={!!open} onOpenChange={(o) => !o && setOpen(null)}>
        {open && <SegmentDialog id={open} onChanged={state.reload} />}
      </Dialog>
    </>
  );
}

function SegmentDialog({ id, onChanged }: { id: string; onChanged: () => void }) {
  const seg = useApi<SegmentDetail>(`/api/segments/${id}`);
  const [page, setPage] = React.useState(1);
  const members = useApi<{ items: Member[]; total: number; page: number; pageSize: number }>(`/api/segments/${id}/members?page=${page}`);
  const s = seg.data;

  const patch = async (body: Record<string, unknown>) => {
    try {
      await api.patch(`/api/segments/${id}`, body);
      seg.reload();
      onChanged();
      toast.success("Saved");
    } catch (e) {
      toast.error((e as ApiClientError).message);
    }
  };

  return (
    <DialogContent wide title={s?.name ?? "Segment"} description={s ? `${s.kind === "cluster" ? "Cluster segment" : "Rule segment"} · refreshed ${ago(s.last_refreshed_at)}` : undefined} className="max-w-5xl">
      <Async state={seg} loading={<LoadingBlock rows={6} />}>
        {(s) => (
          <div className="space-y-4">
            <ProfileStats p={s.profile} />
            <ConsentNotice size={s.size} consented={s.consented_size} />
            <div className="grid gap-4 lg:grid-cols-5">
              <div className="space-y-4 lg:col-span-3">
                {s.profile.ruleText && (
                  <p className="rounded-xl bg-muted px-3 py-2 text-sm">
                    <b>Rules:</b> {s.profile.ruleText}
                  </p>
                )}
                {s.description && <p className="text-sm">{s.description}</p>}
                {!!s.profile.deviations?.length && (
                  <div className="flex flex-wrap gap-1.5">
                    {s.profile.deviations.slice(0, 6).map((d) => (
                      <Badge key={d.key} variant={d.z > 0 ? "info" : "muted"}>
                        {d.z > 0 ? "▲" : "▼"} {d.text}
                      </Badge>
                    ))}
                  </div>
                )}
                {!!s.suggested_actions?.length && (
                  <div>
                    <h4 className="mb-1 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">
                      {s.named_by === "llm" ? <Sparkles className="size-3.5" /> : <ListChecks className="size-3.5" />} Suggested actions
                    </h4>
                    <ul className="space-y-1 text-sm">
                      {s.suggested_actions.map((a) => (
                        <li key={a} className="flex gap-2">
                          <Check className="mt-0.5 size-3.5 shrink-0 text-m-audience" /> {a}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                <div>
                  <h4 className="mb-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">Members</h4>
                  <Async state={members} isEmpty={(m) => !m.items.length} empty={<EmptyState title="No members right now" body="Refresh the segment after the next rollup." />}>
                    {(m) => (
                      <MembersTable
                        items={m.items}
                        footer={
                          <div className="flex items-center justify-between border-t px-3 py-2 text-xs text-muted-foreground">
                            <span className="tabular">
                              {fmtInt((m.page - 1) * m.pageSize + 1)}–{fmtInt(Math.min(m.total, m.page * m.pageSize))} of {fmtInt(m.total)}
                            </span>
                            <div className="flex gap-1">
                              <Button size="icon" variant="ghost" className="size-7" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} aria-label="Previous page">
                                <ChevronLeft />
                              </Button>
                              <Button size="icon" variant="ghost" className="size-7" disabled={m.page * m.pageSize >= m.total} onClick={() => setPage((p) => p + 1)} aria-label="Next page">
                                <ChevronRight />
                              </Button>
                            </div>
                          </div>
                        }
                      />
                    )}
                  </Async>
                </div>
              </div>
              <div className="space-y-4 lg:col-span-2">
                <InsightPanel title={s.name} context={s.profile.ruleText ?? s.description ?? ""} profile={s.profile} fallback={s.profile.summary ?? s.description} />
                <div className="grid grid-cols-2 gap-2">
                  <label className="text-xs font-semibold">
                    Refresh
                    <Select value={s.refresh_schedule} onChange={(e) => patch({ refresh_schedule: e.target.value })} className="mt-1 h-9">
                      <option value="hourly">Hourly</option>
                      <option value="nightly">Nightly</option>
                      <option value="manual">Manual</option>
                    </Select>
                  </label>
                  <label className="text-xs font-semibold">
                    Status
                    <Select value={s.status} onChange={(e) => patch({ status: e.target.value })} className="mt-1 h-9">
                      <option value="active">Active</option>
                      <option value="paused">Paused</option>
                    </Select>
                  </label>
                </div>
                <div className="rounded-2xl border p-3">
                  <div className="mb-2 flex items-center justify-between">
                    <h4 className="text-sm font-semibold">Ad platforms</h4>
                    <Button size="sm" variant="outline" asChild>
                      <Link href={`/campaigns?connect=${s.id}`}>
                        <Megaphone /> Sync to ads
                      </Link>
                    </Button>
                  </div>
                  {s.destinations.length ? (
                    <ul className="space-y-1.5 text-sm">
                      {s.destinations.map((x) => (
                        <li key={x.id} className="flex items-center gap-2">
                          <Badge variant={SYNC_VARIANT[x.status] ?? "muted"}>{x.status}</Badge>
                          <span className="font-medium">{PLATFORM_LABEL[x.platform]}</span>
                          <span className="ml-auto text-xs text-muted-foreground">{ago(x.last_sync_at)}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-xs text-muted-foreground">Not synced anywhere yet. Only the {fmtInt(s.consented_size)} consented members would be uploaded, as SHA-256 hashes.</p>
                  )}
                </div>
                <Composition p={s.profile} compact />
              </div>
            </div>
          </div>
        )}
      </Async>
    </DialogContent>
  );
}
