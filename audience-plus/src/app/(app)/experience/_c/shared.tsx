"use client";
import * as React from "react";
import { FlaskConical, ShieldAlert } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Select } from "@/components/ui/form";
import { Tip } from "@/components/ui/tooltip";
import { CHANNEL_LABEL, MIN_CELL_SESSIONS, type FrictionKind } from "@/lib/experience";

export const ACCENT = "var(--m-audience)";

export type Filters = { days: number; channel: "all" | "seo" | "paid" | "direct"; device: "all" | "mobile" | "tablet" | "desktop" };
export const DEFAULT_FILTERS: Filters = { days: 90, channel: "all", device: "all" };
export const qs = (f: Filters, extra: Record<string, string> = {}) => new URLSearchParams({ days: String(f.days), channel: f.channel, device: f.device, ...extra }).toString();

export type Me = { tenant: { slug: string; is_demo: boolean; domain: string | null } | null; tenantRole: "admin" | "analyst" | "dealer_ops" | "viewer" | null };
export const canAnalyse = (m: Me | null) => !!m && (m.tenantRole === "admin" || m.tenantRole === "analyst");

export type PageRow = {
  path_t: string; sessions: number; enough: boolean; cr: number | null; qualRate: number | null; F: number | null;
  rates: Record<FrictionKind, number> | null; eqiAvg: number | null; crTarget: number | null; bestChannel: string | null; priority: number;
};
export type Weights = { weights: Record<FrictionKind, number>; method: "default" | "fitted"; nSessions: number; nConversions: number; fittedAt: string | null };

export function FiltersBar({ value, onChange, hideChannel }: { value: Filters; onChange: (f: Filters) => void; hideChannel?: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filters">
      <Select aria-label="Window" value={value.days} onChange={(e) => onChange({ ...value, days: Number(e.target.value) })} className="w-36">
        {[30, 60, 90, 180].map((d) => <option key={d} value={d}>Last {d} days</option>)}
      </Select>
      {!hideChannel && (
        <Select aria-label="Traffic cohort" value={value.channel} onChange={(e) => onChange({ ...value, channel: e.target.value as Filters["channel"] })} className="w-48">
          <option value="all">All traffic</option>
          <option value="seo">{CHANNEL_LABEL.seo}</option>
          <option value="paid">{CHANNEL_LABEL.paid}</option>
          <option value="direct">{CHANNEL_LABEL.direct}</option>
        </Select>
      )}
      <Select aria-label="Device" value={value.device} onChange={(e) => onChange({ ...value, device: e.target.value as Filters["device"] })} className="w-36">
        <option value="all">All devices</option>
        <option value="mobile">Mobile</option>
        <option value="tablet">Tablet</option>
        <option value="desktop">Desktop</option>
      </Select>
    </div>
  );
}

/** Shown instead of a number when a cell is below the 385-session gate. */
export function Gate({ n }: { n: number }) {
  return (
    <Tip content={`Withheld: ${n} sessions, below the ${MIN_CELL_SESSIONS} needed for ±5 points at 95% confidence`}>
      <span className="inline-flex"><Badge variant="muted" className="whitespace-nowrap">n &lt; {MIN_CELL_SESSIONS}</Badge></span>
    </Tip>
  );
}

export function SyntheticNote({ n }: { n: number }) {
  if (!n) return null;
  return (
    <div className="flex items-start gap-2 rounded-2xl border border-amber-500/30 bg-amber-500/5 p-3 text-sm">
      <FlaskConical className="mt-0.5 size-4 shrink-0 text-amber-600" />
      <p><b>Synthetic demo data.</b> {n.toLocaleString("en-IN")} sessions in this window were generated for the demo brand with planted effects. They are not real behaviour.</p>
    </div>
  );
}

export function PrivacyNote({ children }: { children: React.ReactNode }) {
  return (
    <p className="flex items-start gap-2 text-xs text-muted-foreground">
      <ShieldAlert className="mt-0.5 size-3.5 shrink-0" /> <span>{children}</span>
    </p>
  );
}

export const pctOrGate = (v: number | null, n: number, digits = 1) => (v == null ? <Gate n={n} /> : <span className="tabular">{(v * 100).toFixed(digits)}%</span>);

// ───────────── rrweb player loader (vendored, MIT — see src/sdk/vendor/THIRD_PARTY_NOTICES.md) ─────────────

type Replayer = {
  play: (t?: number) => void; pause: (t?: number) => void; setConfig: (c: Record<string, unknown>) => void;
  getCurrentTime: () => number; getMetaData: () => { startTime: number; endTime: number; totalTime: number };
  destroy?: () => void; iframe: HTMLIFrameElement; wrapper: HTMLElement;
};
export type ReplayerCtor = new (events: unknown[], cfg: Record<string, unknown>) => Replayer;
declare global {
  interface Window { rrwebReplay?: { Replayer: ReplayerCtor } }
}
let loading: Promise<ReplayerCtor> | null = null;
export function loadReplayer(): Promise<ReplayerCtor> {
  if (window.rrwebReplay) return Promise.resolve(window.rrwebReplay.Replayer);
  if (loading) return loading;
  loading = new Promise((resolve, reject) => {
    if (!document.getElementById("rrweb-replay-css")) {
      const l = document.createElement("link");
      l.id = "rrweb-replay-css";
      l.rel = "stylesheet";
      l.href = "/vendor/rrweb/rrweb-replay.min.css";
      document.head.appendChild(l);
    }
    const s = document.createElement("script");
    s.src = "/vendor/rrweb/rrweb-replay.min.js";
    s.async = true;
    s.onload = () => (window.rrwebReplay ? resolve(window.rrwebReplay.Replayer) : reject(new Error("Player failed to initialise")));
    s.onerror = () => {
      loading = null;
      reject(new Error("Could not load the recording player"));
    };
    document.head.appendChild(s);
  });
  return loading;
}
