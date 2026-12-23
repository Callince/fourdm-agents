"use client";
import * as React from "react";
import {
  Activity, BarChart3, Check, CircleAlert, CircleCheck, CircleDashed, Copy, Globe2, Heart, Loader2, MapPin, Megaphone, MessageCircle, MonitorPlay, Search, ShoppingBag, Store, Target, Users, Zap,
} from "lucide-react";
import { toast } from "sonner";
import type { Overview, OverviewItem } from "@/server/connect";
import type { Connection } from "@/server/connect/store";
import type { Route } from "@/server/connect/catalog";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

export type { Overview, OverviewItem, Connection, Route };
/** `windsor`: the Windsor.ai account it is read through (absent = main key); `via`: that account's name, listed only when there are several. */
export type Account = { id: string; name: string; connector?: string; windsor?: string; via?: string };
export type Listing = { connector: string; label: string; connected: boolean; accounts: Account[]; error?: string; connectUrl?: string; warnings?: string[] };

type IconT = React.ComponentType<{ className?: string; style?: React.CSSProperties }>;

/** One colour + icon per source so a card is recognisable at a glance (no vendor logos are bundled). */
const LOOK: Record<string, { icon: IconT; color: string }> = {
  meta_ads: { icon: Megaphone, color: "var(--c6)" },
  meta_pages: { icon: Heart, color: "var(--c2)" },
  ga4: { icon: BarChart3, color: "var(--c4)" },
  gsc: { icon: Search, color: "var(--c5)" },
  google_ads: { icon: Target, color: "var(--c6)" },
  youtube: { icon: MonitorPlay, color: "var(--c7)" },
  google_business: { icon: MapPin, color: "var(--c5)" },
  whatsapp_business: { icon: MessageCircle, color: "var(--c5)" },
  shopify: { icon: ShoppingBag, color: "var(--c8)" },
  woocommerce: { icon: Store, color: "var(--c1)" },
};
const CATEGORY_LOOK: Record<string, { icon: IconT; color: string }> = {
  "Paid media": { icon: Zap, color: "var(--c1)" },
  Analytics: { icon: Activity, color: "var(--c4)" },
  Search: { icon: Search, color: "var(--c5)" },
  "Organic social": { icon: Users, color: "var(--c2)" },
  "Commerce & CRM": { icon: Store, color: "var(--c3)" },
  Messaging: { icon: MessageCircle, color: "var(--c5)" },
};
export const lookOf = (item: { key: string; category: string }) => LOOK[item.key] ?? CATEGORY_LOOK[item.category] ?? { icon: Globe2, color: "var(--c1)" };

export function SourceChip({ item, size = "md" }: { item: { key: string; category: string }; size?: "sm" | "md" }) {
  const { icon: Icon, color } = lookOf(item);
  return (
    <span className={cn("grid shrink-0 place-items-center rounded-2xl", size === "md" ? "size-11" : "size-9 rounded-xl")} style={{ background: `color-mix(in oklab, ${color} 16%, transparent)` }}>
      <Icon className={size === "md" ? "size-5" : "size-4"} style={{ color }} />
    </span>
  );
}

export type Status = "ready" | "checking" | "error" | "pending" | "none";
export const statusOf = (c: Connection | null): Status => (c ? c.status : "none");

export function StatusBadge({ status }: { status: Status }) {
  if (status === "ready") return <Badge variant="success"><CircleCheck /> Ready for analysis</Badge>;
  if (status === "checking") return <Badge variant="info"><Loader2 className="animate-spin" /> Checking access…</Badge>;
  if (status === "error") return <Badge variant="danger"><CircleAlert /> Needs attention</Badge>;
  if (status === "pending") return <Badge variant="warning"><CircleDashed /> Not checked yet</Badge>;
  return <Badge variant="muted">Not connected</Badge>;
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

/** Progress ring: n of total, drawn in the module accent. */
export function Ring({ value, total, size = 132 }: { value: number; total: number; size?: number }) {
  const r = (size - 16) / 2;
  const c = 2 * Math.PI * r;
  const frac = total ? Math.max(0, Math.min(1, value / total)) : 0;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }} role="img" aria-label={`${value} of ${total} required accounts ready`}>
      <svg width={size} height={size} className="-rotate-90">
        <defs>
          <linearGradient id="pcm-ring" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="var(--m-connect)" />
            <stop offset="100%" stopColor="var(--c1)" />
          </linearGradient>
        </defs>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--muted)" strokeWidth={10} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="url(#pcm-ring)" strokeWidth={10} strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - frac)} style={{ transition: "stroke-dashoffset .7s cubic-bezier(.22,1,.36,1)" }} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="font-display text-3xl font-bold leading-none tabular">{value}<span className="text-lg text-muted-foreground">/{total}</span></span>
        <span className="mt-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">required</span>
      </div>
    </div>
  );
}

export const fmtRange = (from?: string | null, to?: string | null) => {
  if (!from || !to) return "—";
  const f = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: from.slice(0, 4) !== to.slice(0, 4) ? "numeric" : undefined });
  return `${f(from)} – ${f(to)}`;
};
