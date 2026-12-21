"use client";
import * as React from "react";
import {
  Activity, BarChart3, Bot, Briefcase, Check, CircleAlert, CircleCheck, CircleDashed, CircleMinus, Copy, Database, FileSpreadsheet, Camera, Clapperboard, Loader2, Megaphone, Radar, Search, Share2, Target, TriangleAlert,
} from "lucide-react";
import { toast } from "sonner";
import type { Overview, OverviewItem } from "@/server/connect";
import type { CheckResult, Connection, Fact } from "@/server/connect/store";
import type { ConnState, Route } from "@/server/connect/catalog";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

export type { Overview, OverviewItem, Connection, Route, ConnState, CheckResult, Fact };
export type Account = { id: string; name: string; connector?: string; /** The Windsor account that holds it, when the brand reads through several. */ workspace?: string };
export type Listing = { connector: string; label: string; connected: boolean; accounts: Account[]; error?: string; connectUrl?: string };

type IconT = React.ComponentType<{ className?: string; style?: React.CSSProperties }>;

/** One colour + icon per source so a card is recognisable at a glance (no vendor logos are bundled). */
const LOOK: Record<string, { icon: IconT; color: string }> = {
  meta_ads: { icon: Megaphone, color: "var(--c1)" },
  google_ads: { icon: Target, color: "var(--c2)" },
  linkedin_ads: { icon: Briefcase, color: "var(--c3)" },
  tiktok_ads: { icon: Megaphone, color: "var(--c1)" },
  microsoft_ads: { icon: Megaphone, color: "var(--c2)" },
  snapchat_ads: { icon: Megaphone, color: "var(--c3)" },
  pinterest_ads: { icon: Megaphone, color: "var(--c4)" },
  x_ads: { icon: Megaphone, color: "var(--c5)" },
  reddit_ads: { icon: Megaphone, color: "var(--c6)" },
  dv360: { icon: Megaphone, color: "var(--c7)" },
  amazon_ads: { icon: Megaphone, color: "var(--c1)" },
  ga4: { icon: BarChart3, color: "var(--c4)" },
  gsc: { icon: Search, color: "var(--c5)" },
  organic_social: { icon: Share2, color: "var(--c7)" },
  lead_sheet: { icon: FileSpreadsheet, color: "var(--c6)" },
  bigquery: { icon: Database, color: "var(--c3)" },
  apify: { icon: Bot, color: "var(--c2)" },
  dataforseo: { icon: Radar, color: "var(--c1)" },
  instagram: { icon: Camera, color: "var(--c7)" },
  youtube: { icon: Clapperboard, color: "var(--c8)" },
};
export const lookOf = (item: { key: string }) => LOOK[item.key] ?? { icon: Activity, color: "var(--m-connect)" };

export function SourceChip({ item, size = "md" }: { item: { key: string }; size?: "sm" | "md" }) {
  const { icon: Icon, color } = lookOf(item);
  return (
    <span className={cn("grid shrink-0 place-items-center", size === "md" ? "size-11 rounded-2xl" : "size-9 rounded-xl")} style={{ background: `color-mix(in oklab, ${color} 16%, transparent)` }}>
      <Icon className={size === "md" ? "size-5" : "size-4"} style={{ color }} />
    </span>
  );
}

/** The three states every connection is shown in — plus "not connected" and the two in-between ones. */
export const STATE: Record<ConnState, { label: string; tone: string; text: string; icon: IconT; badge: "success" | "warning" | "danger" | "info" | "muted" }> = {
  ready: { label: "Connected and ready", tone: "border-emerald-500/30 bg-emerald-500/5", text: "text-emerald-600 dark:text-emerald-400", icon: CircleCheck, badge: "success" },
  limited: { label: "Connected with limits", tone: "border-amber-500/40 bg-amber-500/5", text: "text-amber-600 dark:text-amber-400", icon: TriangleAlert, badge: "warning" },
  failed: { label: "Failed", tone: "border-destructive/30 bg-destructive/5", text: "text-destructive", icon: CircleAlert, badge: "danger" },
  checking: { label: "Checking…", tone: "border-sky-500/30 bg-sky-500/5", text: "text-sky-600 dark:text-sky-400", icon: Loader2, badge: "info" },
  pending: { label: "Not checked yet", tone: "border-amber-500/30 bg-amber-500/5", text: "text-amber-600 dark:text-amber-400", icon: CircleDashed, badge: "warning" },
  none: { label: "Not connected", tone: "border-dashed", text: "text-muted-foreground", icon: CircleMinus, badge: "muted" },
};

export function StateBadge({ state, label }: { state: ConnState; label?: string }) {
  const s = STATE[state];
  return <Badge variant={s.badge}><s.icon className={cn(state === "checking" && "animate-spin")} /> {label ?? s.label}</Badge>;
}

export const ROUTE_NAME: Record<Route, string> = { windsor: "Windsor.ai", direct: "Direct", oauth: "OAuth sign-in" };

export function CopyField({ value, label }: { value: string; label?: string }) {
  const [done, setDone] = React.useState(false);
  return (
    <div className="flex items-center gap-2 rounded-xl border bg-muted/50 py-1.5 pl-3 pr-1.5">
      <code className="min-w-0 flex-1 truncate font-mono text-xs" title={value}>{value}</code>
      <button
        type="button"
        aria-label={`Copy ${label ?? "value"}`}
        className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-lg text-muted-foreground hover:bg-card hover:text-foreground"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
            setDone(true);
            setTimeout(() => setDone(false), 1500);
          } catch {
            toast.error("Couldn't copy — select the text and copy it by hand.");
          }
        }}
      >
        {done ? <Check className="size-3.5 text-emerald-600" /> : <Copy className="size-3.5" />}
      </button>
    </div>
  );
}

export function Steps({ items, className }: { items: React.ReactNode[]; className?: string }) {
  return (
    <ol className={cn("flex flex-col gap-2", className)}>
      {items.map((s, i) => (
        <li key={i} className="flex gap-2.5 text-sm text-muted-foreground">
          <span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-secondary text-[11px] font-bold text-secondary-foreground tabular">{i + 1}</span>
          <span className="min-w-0 leading-relaxed">{s}</span>
        </li>
      ))}
    </ol>
  );
}

/** What the check established beyond the login, one line each. */
export function Facts({ facts }: { facts: Fact[] }) {
  if (!facts.length) return null;
  return (
    <ul className="divide-y rounded-xl border bg-card">
      {facts.map((f, i) => {
        const Icon = f.ok === true ? CircleCheck : f.ok === false ? CircleAlert : CircleDashed;
        return (
          <li key={i} className="flex gap-2.5 px-3 py-2.5">
            <Icon className={cn("mt-0.5 size-4 shrink-0", f.ok === true ? "text-emerald-600" : f.ok === false ? "text-destructive" : "text-amber-600")} />
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
                <span className="text-muted-foreground">{f.label}</span>
                <span className="font-semibold tabular">{f.value}</span>
              </p>
              {f.note && <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{f.note}</p>}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** Progress ring: n of total, drawn in the module accent. */
export function Ring({ value, total, size = 132, caption = "required" }: { value: number; total: number; size?: number; caption?: string }) {
  const r = (size - 16) / 2;
  const c = 2 * Math.PI * r;
  const frac = total ? Math.max(0, Math.min(1, value / total)) : 0;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }} role="img" aria-label={`${value} of ${total} ${caption} connections usable`}>
      <svg width={size} height={size} className="-rotate-90">
        <defs>
          <linearGradient id="bmm-ring" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="var(--m-connect)" />
            <stop offset="100%" stopColor="var(--c1)" />
          </linearGradient>
        </defs>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--muted)" strokeWidth={10} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="url(#bmm-ring)" strokeWidth={10} strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - frac)} style={{ transition: "stroke-dashoffset .7s cubic-bezier(.22,1,.36,1)" }} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="font-display text-3xl font-bold leading-none tabular">{value}<span className="text-lg text-muted-foreground">/{total}</span></span>
        <span className="mt-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">{caption}</span>
      </div>
    </div>
  );
}

export const fmtRange = (from?: string | null, to?: string | null) => {
  if (!from || !to) return "—";
  const f = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: from.slice(0, 4) !== to.slice(0, 4) ? "numeric" : undefined });
  return `${f(from)} – ${f(to)}`;
};

export const usd = (n: number | null | undefined) => (n == null ? "—" : `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
