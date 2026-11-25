"use client";
import * as React from "react";
import { Inbox as InboxIcon, Link as LinkIcon, Search, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/form";
import { Async, EmptyState, LoadingBlock } from "@/components/ui/states";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { ago, dateShort } from "@/lib/utils";
import type { InboxItem } from "./types";

type LeadHit = { id: string; name: string | null; city: string | null; status: string; dealerName: string | null; productInterest: string | null; createdAt: string };

/** Outcomes the DMS/CSV sent that matched no lead — match by hand or dismiss. */
export function OutcomeInbox({ canAct, onChanged }: { canAct: boolean; onChanged: () => void }) {
  const s = useApi<{ items: InboxItem[]; counts: { pending: number; matched: number; dismissed: number } }>("/api/outcomes/inbox", { poll: 60000 });
  const [busy, setBusy] = React.useState<string | null>(null);

  async function match(item: InboxItem, leadId: string) {
    setBusy(item.id);
    try {
      await api.post(`/api/outcomes/inbox/${item.id}/match`, { leadId });
      toast.success("Outcome attached to the lead");
      s.reload();
      onChanged();
    } catch (e) {
      toast.error((e as ApiClientError).message);
    } finally {
      setBusy(null);
    }
  }
  async function dismiss(item: InboxItem) {
    if (!window.confirm("Dismiss this outcome? Use this for sales that never came in as a lead (e.g. walk-ins).")) return;
    setBusy(item.id);
    try {
      await api.del(`/api/outcomes/inbox/${item.id}`);
      s.reload();
    } catch (e) {
      toast.error((e as ApiClientError).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><InboxIcon className="size-4 text-m-leads" />Unmatched outcomes</CardTitle>
        <CardDescription>Sales and lost deals from the DMS or a CSV that didn&apos;t match any lead. They&apos;re re-checked every night; match them by hand to teach the model now.</CardDescription>
      </CardHeader>
      <CardContent>
        <Async
          state={s}
          loading={<LoadingBlock rows={4} />}
          isEmpty={(d) => d.items.length === 0}
          empty={<EmptyState icon={InboxIcon} title="Inbox is empty" body="Every outcome the DMS or a CSV sent matched a lead. Unmatched ones show up here." />}
        >
          {(d) => (
            <ul className="flex flex-col gap-3">
              {d.items.map((it) => (
                <InboxRow key={it.id} it={it} busy={busy === it.id} canAct={canAct} onMatch={(id) => match(it, id)} onDismiss={() => dismiss(it)} />
              ))}
            </ul>
          )}
        </Async>
      </CardContent>
    </Card>
  );
}

function InboxRow({ it, busy, canAct, onMatch, onDismiss }: { it: InboxItem; busy: boolean; canAct: boolean; onMatch: (leadId: string) => void; onDismiss: () => void }) {
  const [q, setQ] = React.useState("");
  const [hits, setHits] = React.useState<LeadHit[] | null>(null);
  const [searching, setSearching] = React.useState(false);

  async function search(e: React.FormEvent) {
    e.preventDefault();
    const term = q.trim();
    if (!term) return;
    setSearching(true);
    try {
      if (/^[0-9a-f-]{36}$/i.test(term)) return onMatch(term);
      const since = new Date(Date.now() - 365 * 864e5).toISOString();
      const r = await api.get<{ items: LeadHit[] }>(`/api/leads?q=${encodeURIComponent(term)}&since=${encodeURIComponent(since)}`);
      setHits(r.items.slice(0, 8));
    } catch (err) {
      toast.error((err as ApiClientError).message);
    } finally {
      setSearching(false);
    }
  }

  const leadBtn = (l: { id: string; name: string | null; city: string | null; status: string; createdAt: string; productInterest: string | null }, dealer?: string | null) => (
    <li key={l.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2">
      <div className="min-w-0 text-sm">
        <p className="font-semibold">{l.name ?? "Unnamed"} <span className="font-normal text-muted-foreground">· {l.status.replace(/_/g, " ")}</span></p>
        <p className="text-xs text-muted-foreground">{[l.productInterest, l.city, dealer, `enquired ${dateShort(l.createdAt)}`].filter(Boolean).join(" · ")}</p>
      </div>
      {canAct && <Button size="sm" variant="outline" loading={busy} onClick={() => onMatch(l.id)}><LinkIcon />Match</Button>}
    </li>
  );

  return (
    <li className="rounded-2xl border p-3.5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="font-semibold">
            <Badge variant={it.converted ? "success" : "muted"}>{it.converted ? "Won" : "Lost"}</Badge>{" "}
            {it.converted ? it.priceBand ?? "no price" : it.lostReason ?? "no reason"}
            {it.dealerName ? ` · ${it.dealerName}` : it.dealerRef ? ` · ${it.dealerRef} (unknown dealer)` : ""}
          </p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {[it.phone, it.email, it.leadRef && `lead ${it.leadRef.slice(0, 8)}…`, it.closedAt && `closed ${dateShort(it.closedAt)}`, `${it.source === "csv" ? "CSV" : "DMS"} ${it.externalId}`, `received ${ago(it.createdAt)}`].filter(Boolean).join(" · ")}
          </p>
          <p className="text-xs text-amber-700 dark:text-amber-300">{it.reason}</p>
        </div>
        {canAct && <Button size="sm" variant="ghost" disabled={busy} onClick={onDismiss}><Trash2 />Dismiss</Button>}
      </div>
      {it.suggestions.length > 0 && (
        <div className="mt-3">
          <p className="mb-1.5 text-xs font-semibold text-muted-foreground">Open leads at this dealer</p>
          <ul className="flex flex-col gap-1.5">{it.suggestions.map((l) => leadBtn(l))}</ul>
        </div>
      )}
      {canAct && (
        <form onSubmit={search} className="mt-3 flex gap-2">
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a lead by name, phone or paste a lead id" className="h-9" />
          <Button size="sm" variant="outline" type="submit" loading={searching}><Search />Find</Button>
        </form>
      )}
      {hits && (
        <ul className="mt-2 flex flex-col gap-1.5">
          {hits.length ? hits.map((l) => leadBtn(l, l.dealerName)) : <li className="text-sm text-muted-foreground">No leads match “{q}”.</li>}
        </ul>
      )}
    </li>
  );
}
