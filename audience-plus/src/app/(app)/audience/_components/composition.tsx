"use client";
import * as React from "react";
import { ShieldAlert, ShieldCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { BarList, Chart, Donut } from "@/components/ui/charts";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { ago, cn, fmt, fmtInt, pct } from "@/lib/utils";
import { STAGE_LABEL, type Member, type Profile } from "./types";

/** Size, consent and lift tiles — the numbers that sit next to the narrative. */
export function ProfileStats({ p, className }: { p: Profile; className?: string }) {
  const tiles = [
    { label: "Members", value: fmtInt(p.size), sub: `${pct(p.share)} of ${fmtInt(p.total)}` },
    { label: "Marketing-consented", value: fmtInt(p.consented), sub: p.size ? `${pct(p.consentRate, 0)} can be synced` : "—" },
    { label: "Conversion", value: pct(p.conversionRate), sub: `vs ${pct(p.overallConversionRate)} overall`, delta: p.conversionRate - p.overallConversionRate },
    { label: "Avg engagement", value: fmt(p.avgEngagement, 1), sub: `vs ${fmt(p.overallEngagement, 1)} overall`, delta: p.avgEngagement - p.overallEngagement },
  ];
  return (
    <div className={cn("grid grid-cols-2 gap-2 sm:grid-cols-4", className)}>
      {tiles.map((t) => (
        <div key={t.label} className="rounded-xl border bg-card p-3">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{t.label}</p>
          <p className={cn("mt-1 font-display text-xl font-bold tabular", t.delta != null && (t.delta > 0 ? "text-emerald-600 dark:text-emerald-400" : t.delta < 0 ? "text-rose-600 dark:text-rose-400" : ""))}>{t.value}</p>
          <p className="truncate text-xs text-muted-foreground tabular">{t.sub}</p>
        </div>
      ))}
    </div>
  );
}

/** Always-visible consent exclusion line. */
export function ConsentNotice({ size, consented, className }: { size: number; consented: number; className?: string }) {
  const excluded = Math.max(0, size - consented);
  if (!size) return null;
  return excluded > 0 ? (
    <div className={cn("flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-sm", className)}>
      <ShieldAlert className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
      <span>
        <b className="tabular">{fmtInt(excluded)}</b> member{excluded === 1 ? "" : "s"} excluded from export — no marketing consent. Only the {fmtInt(consented)} consented members can be synced to ad platforms, as SHA-256 hashes.
      </span>
    </div>
  ) : (
    <div className={cn("flex items-start gap-2 rounded-xl border border-emerald-500/25 bg-emerald-500/5 px-3 py-2 text-sm", className)}>
      <ShieldCheck className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
      <span>Every member has marketing consent — all {fmtInt(size)} are eligible for export (hashed).</span>
    </div>
  );
}

/** Composition vs overall: funnel mix, regions, devices, affinities with lift. */
export function Composition({ p, compact: small }: { p: Profile; compact?: boolean }) {
  const funnel = p.funnel.map((f) => ({ label: STAGE_LABEL[f.label] ?? f.label, segment: +(f.share * 100).toFixed(1), overall: +(f.overallShare * 100).toFixed(1) }));
  return (
    <div className="grid gap-4">
      <section>
        <h4 className="mb-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">Funnel mix vs overall</h4>
        <Chart
          spec={{ type: "bar", data: funnel, x: "label", unit: "%", height: small ? 170 : 200, series: [{ key: "segment", label: "This segment", color: "var(--m-audience)" }, { key: "overall", label: "Everyone", color: "var(--c3)" }] }}
        />
      </section>
      <div className={cn("grid gap-4", !small && "sm:grid-cols-2")}>
        <section>
          <h4 className="mb-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">Top regions</h4>
          {p.regions.length ? (
            <BarList color="var(--m-audience)" unit="%" items={p.regions.slice(0, 6).map((r) => ({ label: r.label, value: +(r.share * 100).toFixed(1), sub: liftSub(r.lift) }))} />
          ) : (
            <Empty />
          )}
        </section>
        <section>
          <h4 className="mb-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">Content affinity</h4>
          {p.affinities.length ? (
            <BarList color="var(--c2)" unit="%" items={p.affinities.slice(0, 6).map((r) => ({ label: r.label, value: +(r.share * 100).toFixed(1), sub: liftSub(r.lift) }))} />
          ) : (
            <Empty />
          )}
        </section>
      </div>
      <section>
        <h4 className="mb-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">Devices</h4>
        {p.devices.length ? <Donut height={small ? 120 : 140} data={p.devices.map((d) => ({ label: d.label, value: d.value }))} /> : <Empty />}
      </section>
    </div>
  );
}

const liftSub = (l: number | null) => (l == null ? undefined : `${l.toFixed(2)}× avg`);
const Empty = () => <p className="rounded-lg border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">No members yet</p>;

/** Cohort table — truncated anonymous ids and behaviour only; never PII. */
export function MembersTable({ items, footer }: { items: Member[]; footer?: React.ReactNode }) {
  return (
    <div className="rounded-xl border">
      <Table>
        <THead>
          <TR>
            <TH>Visitor</TH>
            <TH className="text-right">Engagement</TH>
            <TH>Stage</TH>
            <TH>Region</TH>
            <TH>Device</TH>
            <TH>Last seen</TH>
            <TH>Consent</TH>
          </TR>
        </THead>
        <TBody>
          {items.map((m, i) => (
            <TR key={`${m.visitor}-${i}`}>
              <TD className="font-mono text-xs">{m.visitor}</TD>
              <TD className="text-right tabular font-semibold">{fmt(m.engagement, 1)}</TD>
              <TD>{STAGE_LABEL[m.funnel_stage ?? ""] ?? m.funnel_stage ?? "—"}</TD>
              <TD className="whitespace-nowrap">{m.city ?? m.region ?? "—"}</TD>
              <TD className="capitalize">{m.device ?? "—"}</TD>
              <TD className="whitespace-nowrap text-muted-foreground">{m.last_seen ? ago(m.last_seen) : "—"}</TD>
              <TD>{m.consent ? <Badge variant="success">Marketing</Badge> : <Badge variant="warning">Excluded</Badge>}</TD>
            </TR>
          ))}
        </TBody>
      </Table>
      {footer}
    </div>
  );
}
