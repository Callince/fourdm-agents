"use client";
import * as React from "react";
import { ink } from "@/lib/utils";

/** Shared pieces of the stage views: platform and funnel-stage tags, a KPI tile and the money formatter. */
export const PLATFORM_LABEL: Record<string, string> = { meta: "Meta Ads", google_ads: "Google Ads", linkedin: "LinkedIn Ads", bing: "Microsoft Ads", tiktok: "TikTok Ads", snapchat: "Snapchat Ads", pinterest: "Pinterest Ads", x: "X (Twitter) Ads", reddit: "Reddit Ads", dv360: "Display & Video 360", amazon_ads: "Amazon Ads", youtube: "YouTube" };
export const PLATFORM_COLOR: Record<string, string> = { meta: "var(--c6)", google_ads: "var(--c4)", linkedin: "var(--c3)", bing: "var(--c5)", tiktok: "var(--c2)", snapchat: "var(--c5)", pinterest: "var(--c7)", x: "var(--c1)", reddit: "var(--c7)", dv360: "var(--c4)", amazon_ads: "var(--c5)" };
export const STAGE_LABEL: Record<string, string> = { awareness: "Awareness", consideration: "Consideration", conversion: "Conversion", retargeting: "Retargeting", "": "Not classified" };
export const STAGE_COLOR: Record<string, string> = { awareness: "var(--c1)", consideration: "var(--c3)", conversion: "var(--c5)", retargeting: "var(--c4)", "": "var(--c8)" };
export const platformLabel = (p: string) => PLATFORM_LABEL[p] ?? p;

const SYM: Record<string, string> = { INR: "₹", USD: "$", EUR: "€", GBP: "£", AED: "AED " };
export const money = (n: number | null | undefined, cur = "INR") => (n == null || !isFinite(n) ? "—" : `${SYM[cur] ?? cur + " "}${new Intl.NumberFormat(cur === "INR" ? "en-IN" : "en", { maximumFractionDigits: Math.abs(n) < 100 ? 2 : 0 }).format(n)}`);

export function PlatformDot({ platform }: { platform: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground">
      <span className="size-2 rounded-full" style={{ background: PLATFORM_COLOR[platform] ?? "var(--c8)" }} />
      {platformLabel(platform)}
    </span>
  );
}
export function StageTag({ stage }: { stage: string }) {
  const c = STAGE_COLOR[stage] ?? "var(--c8)";
  return <span className="ink inline-flex whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-semibold" style={ink(c, { background: `color-mix(in oklab, ${c} 12%, transparent)` })}>{STAGE_LABEL[stage] ?? stage}</span>;
}

export function Tile({ label, value, sub, icon: Icon, color }: { label: string; value: React.ReactNode; sub?: React.ReactNode; icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>; color: string }) {
  return (
    <div className="glow-card flex items-start gap-3 rounded-2xl border bg-card p-4">
      <span className="grid size-10 shrink-0 place-items-center rounded-xl" style={{ background: `color-mix(in oklab, ${color} 14%, transparent)` }}><Icon className="size-5" style={{ color }} /></span>
      <div className="min-w-0">
        <p className="text-xs font-medium text-muted-foreground">{label}</p>
        <p className="font-display text-2xl font-bold leading-tight tabular">{value}</p>
        {sub && <p className="mt-0.5 truncate text-xs text-muted-foreground">{sub}</p>}
      </div>
    </div>
  );
}
