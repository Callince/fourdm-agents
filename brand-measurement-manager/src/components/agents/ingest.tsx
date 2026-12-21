"use client";
import * as React from "react";
import { BadgeCheck, CircleAlert, CircleCheck, CircleDashed, CircleMinus, Database, FileSpreadsheet, MousePointerClick, Scale, Wallet } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { BarList, Donut } from "@/components/ui/charts";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { cn, fmtInt, money } from "@/lib/utils";
import type { AgentViewProps } from "./index";

/**
 * S1 · First-party ingest — what was read, whether it reconciles with the platforms' own totals, how GA4 sessions sit
 * beside clicks, and what is missing. Every value comes from the stage's output; anything absent is shown as absent.
 */
type Source = { key: string; label: string; platform: string; status: string; route: string; accounts: string[]; rows: number; from: string | null; to: string | null; note: string };
type Recon = { platform: string; account_id: string; month: string; detail_spend: number; platform_total: number; diff_pct: number | null; passed: boolean };
type Ratio = { platform: string; clicks: number; ga4_sessions: number | null; ratio: number | null };
type Spend = { platform: string; spend: number; history_spend: number; campaigns: number; currency: string };

const arr = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const PLATFORM: Record<string, string> = { meta: "Meta Ads", google_ads: "Google Ads", linkedin: "LinkedIn Ads", tiktok: "TikTok Ads", bing: "Microsoft Ads (Bing)", snapchat: "Snapchat Ads", pinterest: "Pinterest Ads", x: "X (Twitter) Ads", reddit: "Reddit Ads", dv360: "Display & Video 360", amazon_ads: "Amazon Ads" };
const STATUS: Record<string, { label: string; icon: React.ComponentType<{ className?: string }>; cls: string; badge: "success" | "warning" | "danger" | "muted" }> = {
  ready: { label: "Ready", icon: CircleCheck, cls: "text-emerald-600", badge: "success" },
  empty: { label: "No rows", icon: CircleDashed, cls: "text-amber-600", badge: "warning" },
  error: { label: "Check failed", icon: CircleAlert, cls: "text-destructive", badge: "danger" },
  missing: { label: "Not connected", icon: CircleMinus, cls: "text-muted-foreground", badge: "muted" },
};

function Tile({ icon: Icon, color, label, value, sub }: { icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>; color: string; label: string; value: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <div className="glow-card rounded-2xl border bg-card p-4" style={{ ["--glow" as string]: color }}>
      <div className="flex items-center gap-2">
        <span className="grid size-8 place-items-center rounded-lg" style={{ background: `color-mix(in oklab, ${color} 16%, transparent)` }}><Icon className="size-4" style={{ color }} /></span>
        <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</span>
      </div>
      <p className="mt-2 font-display text-2xl font-bold tabular">{value}</p>
      {sub && <p className="mt-0.5 text-xs text-muted-foreground">{sub}</p>}
    </div>
  );
}

export default function View({ output }: AgentViewProps) {
  const o = obj(output);
  const sources = arr<Source>(o.sources);
  const recon = arr<Recon>(o.reconciliation);
  const ratios = arr<Ratio>(o.ga4_vs_clicks);
  const missing = arr<{ key: string; label: string; impact: string }>(o.missing_sources);
  const spend = arr<Spend>(obj(o.spend).by_platform).filter((s) => (num(s.spend) ?? 0) > 0);
  const win = obj(o.window);
  const crm = obj(o.crm);
  const cur = typeof o.currency === "string" ? o.currency : "INR";
  if (!sources.length && !recon.length) return null;

  const ready = sources.filter((s) => s.status === "ready").length;
  const failed = recon.filter((r) => !r.passed);
  const worst = recon.reduce<number | null>((w, r) => (r.diff_pct != null && (w == null || r.diff_pct > w) ? r.diff_pct : w), null);
  const total = num(obj(o.spend).window);
  const depth = o.ga4_depth === "user_level" ? "User level" : o.ga4_depth === "aggregate" ? "Aggregate" : "None";

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Tile icon={Database} color="var(--c1)" label="Sources with data" value={<>{ready}<span className="text-base text-muted-foreground">/{sources.length}</span></>} sub={typeof win.from === "string" ? `Window ${win.from} to ${win.to}` : undefined} />
        <Tile icon={Wallet} color="var(--c4)" label="Spend in the window" value={total != null ? money(total, cur, true) : spend.length ? `${spend.length} platforms` : "—"} sub={total == null && spend.length ? "Accounts are in different currencies — added after conversion" : spend.map((s) => PLATFORM[s.platform] ?? s.platform).join(" · ") || "No spend rows in the window"} />
        <Tile icon={Scale} color={failed.length ? "var(--c7)" : "var(--c5)"} label="Reconciliation" value={recon.length ? (worst != null ? `${worst.toFixed(2)}%` : "—") : "Not possible"} sub={recon.length ? `Largest gap across ${recon.length} account-month${recon.length === 1 ? "" : "s"} · limit 1%` : "No platform totals are stored"} />
        <Tile icon={FileSpreadsheet} color="var(--c6)" label="Leads in the sheet" value={num(crm.in_window) != null && (num(crm.rows) ?? 0) > 0 ? fmtInt(num(crm.in_window)) : "—"} sub={(num(crm.rows) ?? 0) > 0 ? `inside the window · GA4 depth: ${depth}` : `No lead sheet · GA4 depth: ${depth}`} />
      </div>

      {o.is_demo === true && <p className="rounded-xl border border-dashed p-3 text-sm text-muted-foreground">Demo brand — every row is synthetic, generated from the demo world. No real account was read.</p>}

      <div className="grid gap-4 xl:grid-cols-5">
        <Card className="xl:col-span-3">
          <CardHeader><CardTitle className="text-base">What was read</CardTitle></CardHeader>
          <CardContent className="overflow-x-auto">
            <Table>
              <THead><TR><TH>Source</TH><TH>Status</TH><TH className="text-right">Rows</TH><TH>Period</TH></TR></THead>
              <TBody>
                {sources.map((s) => {
                  const st = STATUS[s.status] ?? STATUS.missing;
                  return (
                    <TR key={s.key}>
                      <TD><p className={cn("font-semibold", s.key.includes(".") && "pl-4 font-medium text-muted-foreground")}>{s.label}</p>{s.note && <p className={cn("text-xs text-muted-foreground", s.key.includes(".") && "pl-4")}>{s.note}</p>}</TD>
                      <TD><Badge variant={st.badge}><st.icon /> {st.label}</Badge>{s.route && <p className="mt-1 text-[11px] text-muted-foreground">via {s.route}</p>}</TD>
                      <TD className="text-right tabular">{s.rows ? fmtInt(s.rows) : "—"}</TD>
                      <TD className="whitespace-nowrap text-xs text-muted-foreground">{s.from && s.to ? `${s.from} → ${s.to}` : "—"}</TD>
                    </TR>
                  );
                })}
              </TBody>
            </Table>
          </CardContent>
        </Card>
        <div className="flex flex-col gap-4 xl:col-span-2">
          <Card>
            <CardHeader><CardTitle className="text-base">Spend by platform, in the window</CardTitle></CardHeader>
            <CardContent>
              {spend.length > 1 && total != null ? <Donut data={spend.map((s) => ({ label: PLATFORM[s.platform] ?? s.platform, value: Math.round(s.spend) }))} height={200} />
                : spend.length ? <BarList items={spend.map((s) => ({ label: PLATFORM[s.platform] ?? s.platform, value: Math.round(s.spend), sub: `${s.campaigns} campaign${s.campaigns === 1 ? "" : "s"} · ${s.currency}` }))} color="var(--c4)" />
                : <p className="text-sm text-muted-foreground">No ad spend is stored inside the measurement window.</p>}
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle className="flex items-center gap-2 text-base"><MousePointerClick className="size-4 text-[var(--c2)]" /> GA4 paid sessions per 100 clicks</CardTitle></CardHeader>
            <CardContent>
              {ratios.some((r) => r.ratio != null) ? (
                <>
                  <BarList items={ratios.filter((r) => r.ratio != null).map((r) => ({ label: PLATFORM[r.platform] ?? r.platform, value: Math.round(r.ratio! * 100), sub: `${fmtInt(r.ga4_sessions)} sessions · ${fmtInt(r.clicks)} ${r.platform === "meta" ? "link clicks" : "clicks"}` }))} unit="%" color="var(--c2)" max={130} />
                  <p className="mt-2 text-xs text-muted-foreground">Near 100 is healthy. Well below points to untagged ads, consent loss, slow pages or low-quality clicks — measured per campaign in the indices.</p>
                </>
              ) : <p className="text-sm text-muted-foreground">GA4 has no sessions inside the window, so sessions could not be set beside clicks.</p>}
            </CardContent>
          </Card>
        </div>
      </div>

      <Card>
        <CardHeader><CardTitle className="flex flex-wrap items-center gap-2 text-base"><BadgeCheck className={cn("size-4", failed.length ? "text-destructive" : "text-emerald-600")} /> Detail rows against the platforms&apos; own monthly totals {recon.length > 0 && (failed.length ? <Badge variant="danger">{failed.length} outside 1%</Badge> : <Badge variant="success">All within 1%</Badge>)}</CardTitle></CardHeader>
        <CardContent className="overflow-x-auto">
          {recon.length ? (
            <Table>
              <THead><TR><TH>Platform</TH><TH>Account</TH><TH>Month</TH><TH className="text-right">Detail rows</TH><TH className="text-right">Platform total</TH><TH className="text-right">Difference</TH></TR></THead>
              <TBody>
                {[...failed, ...recon.filter((r) => r.passed)].slice(0, 36).map((r) => (
                  <TR key={`${r.platform}|${r.account_id}|${r.month}`}>
                    <TD className="font-semibold">{PLATFORM[r.platform] ?? r.platform}</TD>
                    <TD className="text-xs text-muted-foreground">{r.account_id}</TD>
                    <TD className="tabular">{r.month}</TD>
                    <TD className="text-right tabular">{fmtInt(r.detail_spend)}</TD>
                    <TD className="text-right tabular">{fmtInt(r.platform_total)}</TD>
                    <TD className={cn("text-right font-semibold tabular", r.passed ? "text-emerald-600" : "text-destructive")}>{r.diff_pct == null ? "—" : `${r.diff_pct.toFixed(2)}%`}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          ) : <p className="text-sm text-muted-foreground">No account totals are stored, so the spend could not be reconciled with the platforms&apos; own figures. This is stated wherever spend is used.</p>}
          {recon.length > 36 && <p className="mt-2 text-xs text-muted-foreground">Showing 36 of {recon.length} account-months; the rest are in the data workbook.</p>}
        </CardContent>
      </Card>

      {missing.length > 0 && (
        <Card>
          <CardHeader><CardTitle className="text-base">What is missing, and what it costs the measurement</CardTitle></CardHeader>
          <CardContent>
            <ul className="grid gap-2 md:grid-cols-2">
              {missing.map((m) => (
                <li key={m.key} className="flex gap-2 rounded-xl border p-3 text-sm">
                  <CircleDashed className="mt-0.5 size-4 shrink-0 text-amber-600" />
                  <span><span className="font-semibold">{m.label}</span> <span className="text-muted-foreground">— {m.impact}</span></span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
