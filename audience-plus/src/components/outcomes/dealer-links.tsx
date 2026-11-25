"use client";
import * as React from "react";
import { ArrowDown, ArrowUp, Copy, Link2, Link2Off, MessageCircle, RefreshCw, Store } from "lucide-react";
import { toast } from "sonner";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/states";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Tip } from "@/components/ui/tooltip";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { ago, cn, fmt, pct } from "@/lib/utils";
import type { DealerCoverage, PortalTokenRow, Reminder } from "./types";

/** WhatsApp text for a close-out link (mirrors the server's shareText). The admin sends it; the app never does. */
export function waLink(brand: string, dealer: string, link: string, phone: string | null, overdue = 0) {
  const ask = overdue > 0 ? `${overdue} lead${overdue > 1 ? "s" : ""} still need${overdue > 1 ? "" : "s"} an update.` : "Please keep your leads updated.";
  const text = `Hi ${dealer}, ${ask} Mark each one Won / Lost / Contacted in 2 taps — no login needed:\n${link}\n\n(${brand} lead updates · कृपया अपडेट करें)`;
  const p = (phone ?? "").replace(/\D/g, "");
  return `https://wa.me/${p.length >= 10 ? p : ""}?text=${encodeURIComponent(text)}`;
}

export async function copyText(text: string, what = "Link") {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`${what} copied`);
  } catch {
    toast.error("Couldn't copy — select and copy it by hand", { description: text });
  }
}

type SortKey = "name" | "coverage" | "overdue" | "openTotal" | "freshnessDays" | "lastUsed";
const covTone = (c: number | null, warn: number, crit: number) =>
  c == null ? "text-muted-foreground" : c < crit ? "text-rose-600 dark:text-rose-400" : c < warn ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400";

export function DealerLinks({ dealers, brand, warnBelow, criticalBelow, alertAt, canManage, onChanged }: {
  dealers: DealerCoverage[]; brand: string; warnBelow: number; criticalBelow: number; alertAt: number; canManage: boolean; onChanged: () => void;
}) {
  const tokens = useApi<{ items: PortalTokenRow[]; ttlDays: number }>(canManage ? "/api/outcomes/portal-tokens" : null);
  const [sort, setSort] = React.useState<{ key: SortKey; dir: 1 | -1 }>({ key: "overdue", dir: -1 });
  const [busy, setBusy] = React.useState<string | null>(null);
  const byId = new Map((tokens.data?.items ?? []).map((t) => [t.dealerId, t]));

  const rows = [...dealers].sort((a, b) => {
    const ta = byId.get(a.dealerId)?.token?.lastUsedAt;
    const tb = byId.get(b.dealerId)?.token?.lastUsedAt;
    const v = (d: DealerCoverage, t?: string | null): number | string | null =>
      sort.key === "name" ? d.name.toLowerCase() : sort.key === "lastUsed" ? (t ? Date.parse(t) : null) : (d[sort.key] as number | null);
    const x = v(a, ta), y = v(b, tb);
    if (x == null && y == null) return 0;
    if (x == null) return 1;
    if (y == null) return -1;
    return (x < y ? -1 : x > y ? 1 : 0) * sort.dir;
  });

  async function act(dealerId: string, kind: "create" | "rotate" | "revoke") {
    if (kind === "rotate" && !window.confirm("Rotate this link? The old link stops working immediately — send the dealer the new one.")) return;
    if (kind === "revoke" && !window.confirm("Switch this link off? The dealer won't be able to update leads until you create a new one.")) return;
    setBusy(dealerId);
    try {
      if (kind === "revoke") {
        await api.del(`/api/outcomes/portal-tokens?dealerId=${dealerId}`);
        toast.success("Link switched off");
      } else {
        const r = await api.post<{ link: string; rotated: boolean }>("/api/outcomes/portal-tokens", { dealerId });
        await copyText(r.link, r.rotated ? "New link" : "Link");
      }
      tokens.reload();
      onChanged();
    } catch (e) {
      toast.error((e as ApiClientError).message, { description: (e as ApiClientError).hint });
    } finally {
      setBusy(null);
    }
  }

  async function createAll() {
    setBusy("all");
    try {
      const r = await api.post<{ created: number }>("/api/outcomes/portal-tokens", { all: true });
      toast.success(r.created ? `Created ${r.created} close-out link${r.created > 1 ? "s" : ""}` : "Every active dealer already has a link");
      tokens.reload();
    } catch (e) {
      toast.error((e as ApiClientError).message);
    } finally {
      setBusy(null);
    }
  }

  const head = (k: SortKey, children: React.ReactNode, right?: boolean) => (
    <TH className={cn(right && "text-right")}>
      <button type="button" onClick={() => setSort((s) => ({ key: k, dir: s.key === k ? (s.dir === 1 ? -1 : 1) : k === "name" ? 1 : -1 }))} className={cn("inline-flex items-center gap-1 font-semibold", right && "flex-row-reverse")}>
        {children}
        {sort.key === k && (sort.dir === 1 ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />)}
      </button>
    </TH>
  );
  const missing = (tokens.data?.items ?? []).filter((t) => t.active && !t.token).length;

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
        <div>
          <CardTitle>Coverage by dealer</CardTitle>
          <CardDescription>Each dealer gets a private close-out link — no login, 2 taps per lead. Share it on WhatsApp; rotate it if it leaks.</CardDescription>
        </div>
        {canManage && missing > 0 && (
          <Button size="sm" variant="outline" loading={busy === "all"} onClick={createAll}><Link2 />Create links for {missing} dealer{missing > 1 ? "s" : ""}</Button>
        )}
      </CardHeader>
      <CardContent className="p-0">
        {dealers.length === 0 ? (
          <EmptyState className="m-4" icon={Store} title="No dealers yet" body="Add dealers in Leads → Dealers; each one gets a close-out link here." />
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <THead>
                <TR>
                  {head("name", "Dealer")}
                  {head("coverage", "Coverage", true)}
                  {head("overdue", "Overdue", true)}
                  {head("openTotal", "Open", true)}
                  {head("freshnessDays", "Freshness", true)}
                  {canManage && head("lastUsed", "Close-out link")}
                </TR>
              </THead>
              <TBody>
                {rows.map((d) => {
                  const t = byId.get(d.dealerId)?.token ?? null;
                  return (
                    <TR key={d.dealerId} className={cn(!d.active && "opacity-60")}>
                      <TD>
                        <p className="font-semibold">{d.name}</p>
                        <p className="text-xs text-muted-foreground">{d.city}{d.region ? ` · ${d.region}` : ""}{!d.active && " · inactive"}</p>
                      </TD>
                      <TD className="text-right">
                        <p className={cn("font-semibold tabular", covTone(d.coverage, warnBelow, criticalBelow))}>{pct(d.coverage, 0)}</p>
                        <p className="text-xs tabular text-muted-foreground">{d.covered}/{d.eligible}</p>
                      </TD>
                      <TD className="text-right tabular">
                        {d.overdue >= alertAt ? <Badge variant="danger">{d.overdue}</Badge> : d.overdue || "—"}
                      </TD>
                      <TD className="text-right tabular">{d.openTotal}</TD>
                      <TD className="text-right text-sm tabular">
                        <Tip content="Median days from enquiry to the outcome being recorded (last 90 days)"><span>{d.freshnessDays == null ? "—" : `${fmt(d.freshnessDays, 0)}d`}</span></Tip>
                      </TD>
                      {canManage && (
                        <TD>
                          {tokens.loading && !tokens.data ? (
                            <span className="text-xs text-muted-foreground">…</span>
                          ) : tokens.error ? (
                            <span className="text-xs text-destructive">{tokens.error.message}</span>
                          ) : !d.active ? (
                            <span className="text-xs text-muted-foreground">Dealer inactive</span>
                          ) : !t ? (
                            <Button size="sm" variant="outline" loading={busy === d.dealerId} onClick={() => act(d.dealerId, "create")}><Link2 />Create link</Button>
                          ) : (
                            <div className="flex items-center gap-1">
                              <Tip content="Copy link"><Button size="icon" variant="ghost" aria-label="Copy link" disabled={!t.link} onClick={() => t.link && copyText(t.link)}><Copy /></Button></Tip>
                              <Tip content="Share on WhatsApp (opens WhatsApp — you press send)">
                                <Button size="icon" variant="ghost" aria-label="Share on WhatsApp" disabled={!t.link} asChild={!!t.link}>
                                  {t.link ? <a href={waLink(brand, d.name, t.link, d.phone, d.overdue)} target="_blank" rel="noopener noreferrer"><MessageCircle className="text-emerald-600" /></a> : <MessageCircle />}
                                </Button>
                              </Tip>
                              <Tip content="Rotate — old link stops working"><Button size="icon" variant="ghost" aria-label="Rotate link" disabled={busy === d.dealerId} onClick={() => act(d.dealerId, "rotate")}><RefreshCw /></Button></Tip>
                              <Tip content="Switch off"><Button size="icon" variant="ghost" aria-label="Revoke link" disabled={busy === d.dealerId} onClick={() => act(d.dealerId, "revoke")}><Link2Off className="text-rose-600" /></Button></Tip>
                              <span className="ml-1 whitespace-nowrap text-[11px] text-muted-foreground">
                                {t.lastUsedAt ? `opened ${ago(t.lastUsedAt)} · ${t.updateCount} updates` : "never opened"}
                              </span>
                            </div>
                          )}
                        </TD>
                      )}
                    </TR>
                  );
                })}
              </TBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/** This week's reminder list — one WhatsApp tap per dealer. */
export function Reminders({ items, onCreateLink }: { items: Reminder[]; onCreateLink?: () => void }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>This week&apos;s reminders</CardTitle>
        <CardDescription>Dealers with open or overdue leads. Tap to open WhatsApp with the message and link filled in — you press send.</CardDescription>
      </CardHeader>
      <CardContent>
        {items.length === 0 ? (
          <EmptyState icon={MessageCircle} title="Nobody to remind" body="Every dealer is up to date on their close-outs." />
        ) : (
          <ul className="flex flex-col divide-y">
            {items.slice(0, 30).map((r) => (
              <li key={r.dealerId} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <div className="min-w-0">
                  <p className="font-semibold">{r.name}</p>
                  <p className="text-xs text-muted-foreground">{r.city} · {r.overdue} overdue · {r.open} open{r.lastUsedAt ? ` · link opened ${ago(r.lastUsedAt)}` : r.link ? " · link never opened" : ""}</p>
                </div>
                {r.waUrl ? (
                  <div className="flex gap-1.5">
                    <Button size="sm" variant="ghost" onClick={() => r.waText && copyText(r.waText, "Message")}><Copy />Copy</Button>
                    <Button size="sm" asChild className="bg-emerald-600 text-white shadow-none">
                      <a href={r.waUrl} target="_blank" rel="noopener noreferrer"><MessageCircle />WhatsApp</a>
                    </Button>
                  </div>
                ) : (
                  <Button size="sm" variant="outline" onClick={onCreateLink}><Link2 />Needs a link</Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
