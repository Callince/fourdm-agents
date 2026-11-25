"use client";
import * as React from "react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

export const WS: Record<string, { label: string; color: string }> = {
  technical: { label: "Technical", color: "var(--c6)" }, content: { label: "On-page & content", color: "var(--c1)" }, architecture: { label: "Architecture & links", color: "var(--c3)" }, authority: { label: "Backlinks & authority", color: "var(--c2)" },
  ai: { label: "AI visibility", color: "var(--c4)" }, local: { label: "Location", color: "var(--c5)" }, conversion: { label: "Conversion", color: "var(--c7)" }, tracking: { label: "Tracking", color: "var(--c8)" },
};
export const OWNER: Record<string, string> = { developer: "Developer", writer: "Content writer", seo: "SEO specialist", pr: "PR / outreach", designer: "Designer" };
export const mon = (m: string | null | undefined) => (m && /^\d{4}-\d{2}$/.test(m) ? new Date(m + "-01T00:00:00Z").toLocaleString("en", { month: "short", year: "2-digit", timeZone: "UTC" }) : m || "—");
export const hrs = (v: number | null | undefined) => (v == null || !isFinite(v) ? "—" : `${(Math.round(v * 10) / 10).toLocaleString("en-IN")} h`);

export function Tile({ icon: Icon, label, value, sub, color = "var(--m-plan)", className }: { icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>; label: string; value: React.ReactNode; sub?: React.ReactNode; color?: string; className?: string }) {
  return (
    <div className={cn("glow-card rounded-2xl border bg-card p-4", className)}>
      <div className="flex items-center gap-2.5">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl" style={{ background: `color-mix(in oklab, ${color} 16%, transparent)` }}><Icon className="size-[18px]" style={{ color }} /></span>
        <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{label}</span>
      </div>
      <p className="mt-2.5 font-display text-2xl font-bold tabular">{value}</p>
      {sub && <p className="mt-0.5 text-xs text-muted-foreground">{sub}</p>}
    </div>
  );
}

/** A bar that shows used vs capacity; turns amber near the limit and never hides an overrun. */
export function CapBar({ used, cap, unit, color }: { used: number; cap: number | null; unit: string; color: string }) {
  const pct = cap ? Math.min(100, (used / cap) * 100) : used ? 100 : 0;
  const over = cap != null && used > cap + 1e-6;
  return (
    <div>
      <div className="mb-1 flex items-baseline justify-between gap-2 text-[11px]">
        <span className="font-semibold tabular">{Math.round(used * 10) / 10}{cap != null ? ` / ${cap}` : ""} {unit}</span>
        <span className={cn("tabular text-muted-foreground", over && "font-semibold text-destructive")}>{cap == null ? "no capacity in the brief" : cap === 0 ? "none available" : `${Math.round((used / cap) * 100)}%`}</span>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full transition-all duration-500" style={{ width: `${pct}%`, background: over ? "var(--destructive)" : pct > 92 ? "var(--c4)" : color, opacity: cap == null ? 0.45 : 1 }} /></div>
    </div>
  );
}

/** Generate a report on the server and save it. Errors come back as the API's own message, never a blank file. */
export async function download(url: string, onState?: (busy: boolean) => void) {
  onState?.(true);
  try {
    const res = await fetch(url, { credentials: "same-origin" });
    if (!res.ok) {
      const j = await res.json().catch(() => null);
      toast.error(j?.error?.message ?? `Download failed (${res.status})`, { description: j?.error?.hint });
      return;
    }
    const blob = await res.blob();
    const name = /filename\*=UTF-8''([^;]+)/.exec(res.headers.get("content-disposition") ?? "")?.[1];
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name ? decodeURIComponent(name) : "report";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  } catch (e) {
    toast.error("Download failed", { description: (e as Error).message });
  } finally {
    onState?.(false);
  }
}
