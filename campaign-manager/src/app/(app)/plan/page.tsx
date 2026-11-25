"use client";
import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import { ArrowRight, ArrowRightLeft, ChevronDown, Download, Percent, PiggyBank, Pencil, Plus, ClipboardCheck, RotateCcw, Search, Shuffle, Table2, Workflow } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/form";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Async, EmptyState, ErrorState, LoadingBlock } from "@/components/ui/states";
import { Heatmap } from "@/components/ui/charts";
import { PlanSummary, STAGE_COLOR, type Totals } from "@/components/plan-visuals";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { CampaignPicker, NoCampaign, useCampaign } from "@/lib/campaign";
import { ago, cn, compact, money } from "@/lib/utils";
import { parseAmount } from "@/lib/amount";
import { PlanReview } from "@/components/plan-review";

type Item = {
  id: string; platform: string; medium: string; campaign_name: string; campaign_type: string; funnel_stage: string; funnel_outcome: string; audience: string; targeting: string; geo: string; narrative: string;
  formats: string; bidding: string; budget: number; share: number; monthly: { month: string; amount: number }[]; kpi: string; kpi_target: string; objective: string;
  est_impressions: number | null; est_clicks: number | null; est_leads: number | null; cpm: number | null; cpc: number | null; cpl: number | null; is_retargeting: boolean; rationale: string;
  base_budget: number | null;
};
type Plan = {
  campaign: { id: string; name: string; brand: string; budget: { currency: string; total: number }; sales_conversion_pct: number | null }; items: Item[]; built_at: string | null; mode: string | null; model: string | null; totals: Totals | null;
  by_stage: { stage: string; budget: number; lines: number }[]; by_platform: { platform: string; budget: number; lines: number; est_leads: number | null }[]; strategy: string;
  edited: number; holding: number; audience_flow: string[]; saved_audiences: string[]; retargeting_plan: string[]; launch_sequence: string[]; left_out: string[]; estimates_note: string;
};
const mon = (m: string) => new Date(m + "-01T00:00:00Z").toLocaleString("en", { month: "short", year: "2-digit", timeZone: "UTC" });

/** The one figure a user types. Enter or leaving the field saves; Escape puts the old value back. */
function BudgetField({ i, cur, busy, onSave }: { i: Item; cur: string; busy: boolean; onSave: (v: number) => void }) {
  const [v, setV] = React.useState(String(Math.round(i.budget)));
  React.useEffect(() => setV(String(Math.round(i.budget))), [i.budget]);
  const sym = cur === "INR" ? "₹" : cur === "USD" ? "$" : cur === "EUR" ? "€" : cur === "GBP" ? "£" : "";
  const commit = () => {
    const n = Number(v.replace(/[,\s₹$€£]/g, ""));
    if (!v.trim() || !isFinite(n) || n < 0) {
      setV(String(Math.round(i.budget)));
      toast.error("Enter a budget of zero or more");
      return;
    }
    if (Math.round(n) !== Math.round(i.budget)) onSave(Math.round(n));
  };
  return (
    <span className="block text-left" onClick={(e) => e.stopPropagation()}>
      <span className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-muted-foreground">Budget <Pencil className="size-2.5" /></span>
      <span className={cn("mt-0.5 flex h-8 items-center rounded-lg border bg-card px-2 focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/30", i.base_budget != null && "border-amber-500/60 bg-amber-500/5", busy && "opacity-60")}>
        <span className="text-xs text-muted-foreground">{sym}</span>
        <input aria-label={`Budget for ${i.campaign_name}`} inputMode="numeric" disabled={busy} value={v}
          onChange={(e) => setV(e.target.value.replace(/[^\d.,]/g, ""))}
          onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") { setV(String(Math.round(i.budget))); (e.target as HTMLInputElement).blur(); } }}
          onBlur={commit}
          className="w-[92px] bg-transparent px-1 text-right font-display text-sm font-bold tabular outline-none" />
      </span>
    </span>
  );
}

function Row({ i, n, cur, busy, holding, onBudget, onReset, onPlace, onMoveFrom }: { i: Item; n: number; cur: string; busy: boolean; holding: number; onBudget: (v: number) => void; onReset: () => void; onPlace: () => void; onMoveFrom: () => void }) {
  const [open, setOpen] = React.useState(false);
  const c = STAGE_COLOR[i.funnel_stage] ?? "var(--c1)";
  const edited = i.base_budget != null;
  return (
    <div className="overflow-hidden rounded-2xl border bg-card" style={{ borderLeft: `5px solid ${c}` }}>
      <div role="button" tabIndex={0} onClick={() => setOpen(!open)} onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); setOpen(!open); } }}
        className="flex w-full cursor-pointer flex-wrap items-center gap-x-4 gap-y-2 p-4 text-left hover:bg-muted/40" aria-expanded={open}>
        <span className="grid size-8 shrink-0 place-items-center rounded-lg text-xs font-bold text-white" style={{ background: c }}>{n}</span>
        <span className="min-w-0 flex-1 basis-64">
          <span className="block truncate font-semibold">{i.campaign_name}</span>
          <span className="block truncate text-xs text-muted-foreground">{i.platform} · {i.medium}{i.campaign_type && i.campaign_type !== i.medium ? ` · ${i.campaign_type}` : ""}</span>
        </span>
        <span className="flex flex-wrap items-center gap-1.5">
          <Badge variant="outline" style={{ color: c, borderColor: c }}>{i.funnel_stage}</Badge>
          {i.is_retargeting && <Badge variant="info">Retargeting</Badge>}
          <Badge variant="muted">{i.kpi || "KPI"}</Badge>
        </span>
        <span className="flex w-full flex-wrap items-end gap-x-4 gap-y-2 sm:w-auto">
          <BudgetField i={i} cur={cur} busy={busy} onSave={onBudget} />
          <span className="flex flex-col gap-1" onClick={(e) => e.stopPropagation()}>
            {holding >= 1 && <button onClick={onPlace} disabled={busy} title="Put all the unallocated money on this line" className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/15 px-2 py-1 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-500/25 disabled:opacity-50 dark:text-emerald-300"><Plus className="size-3" /> Add {money(holding, cur, true)} here</button>}
            <button onClick={onMoveFrom} disabled={busy || i.budget <= 0} title="Move money from this line to another" className="inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold hover:bg-muted disabled:opacity-50"><ArrowRightLeft className="size-3" /> Move from here</button>
          </span>
          <span className="grid grid-cols-4 gap-3 text-right text-xs sm:min-w-[250px]">
            {[["Share", `${(i.share * 100).toFixed(1)}%`], ["Impr.", i.est_impressions ? compact(i.est_impressions) : "—"], ["Clicks", i.est_clicks ? compact(i.est_clicks) : "—"], ["Leads", i.est_leads ? Math.round(i.est_leads).toLocaleString("en-IN") : "—"]].map(([k, v]) => (
              <span key={k}><span className="block text-[10px] uppercase tracking-wider text-muted-foreground">{k}</span><span className="block font-display text-sm font-bold tabular">{v}</span></span>
            ))}
          </span>
        </span>
        <ChevronDown className={cn("size-4 shrink-0 text-muted-foreground transition", open && "rotate-180")} />
      </div>
      {edited && (
        <div className="flex flex-wrap items-center gap-2 border-t bg-amber-500/5 px-4 py-1.5 text-xs">
          <span className="text-amber-700 dark:text-amber-300">Changed from the architect's {money(i.base_budget, cur)} ({i.budget >= (i.base_budget ?? 0) ? "+" : "−"}{money(Math.abs(i.budget - (i.base_budget ?? 0)), cur, true)})</span>
          <button onClick={onReset} disabled={busy} className="ml-auto inline-flex items-center gap-1 font-semibold text-primary hover:underline disabled:opacity-50"><RotateCcw className="size-3" /> Undo</button>
        </div>
      )}
      {open && (
        <div className="grid gap-4 border-t bg-muted/20 p-4 text-sm md:grid-cols-2 animate-fade-up">
          {[["Audience", i.audience], ["Targeting", i.targeting], ["Communication narrative", i.narrative], ["Funnel outcome", i.funnel_outcome], ["KPI target", i.kpi_target], ["Contribution to the objective", i.objective], ["Formats", i.formats], ["Bidding", i.bidding], ["Geography", i.geo], ["Rationale", i.rationale]]
            .filter(([, v]) => v).map(([k, v]) => <div key={k}><p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">{k}</p><p className="mt-0.5 leading-relaxed">{v}</p></div>)}
          <div className="md:col-span-2 flex flex-wrap gap-x-6 gap-y-1 border-t pt-3 text-xs text-muted-foreground tabular">
            <span>CPM <b className="text-foreground">{money(i.cpm, cur)}</b></span><span>CPC <b className="text-foreground">{money(i.cpc, cur)}</b></span><span>CPL <b className="text-foreground">{money(i.cpl, cur)}</b></span>
            {i.monthly.map((m) => <span key={m.month}>{mon(m.month)} <b className="text-foreground">{money(m.amount, cur, true)}</b></span>)}
          </div>
        </div>
      )}
    </div>
  );
}

/** The one thing only the user knows: what share of leads finally becomes a sale. CPA is worked out from it. */
function ConversionField({ pct, totals, cur, busy, onSave }: { pct: number | null; totals: Totals | null; cur: string; busy: boolean; onSave: (v: number | null) => void }) {
  const [v, setV] = React.useState(pct != null ? String(pct) : "");
  React.useEffect(() => setV(pct != null ? String(pct) : ""), [pct]);
  const n = v.trim() === "" ? null : Number(v);
  const valid = n == null || (isFinite(n) && n > 0 && n <= 100);
  const changed = (n ?? null) !== (pct ?? null);
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (valid && changed) onSave(n); }} className={cn("flex flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl border p-3 text-sm", pct == null ? "border-sky-500/40 bg-sky-500/10" : "bg-card")}>
      <Percent className="size-4 shrink-0 text-[var(--m-plan)]" />
      <label htmlFor="conv" className="min-w-0 flex-1 basis-72"><b>Final sales conversion of the leads generated.</b> {pct == null ? "Enter what percentage of leads finally convert to a sale — the plan CPA is worked out from it." : "Of every 100 leads, how many finally become a sale. Change it and the sales and CPA figures follow."}</label>
      <span className="flex h-9 items-center rounded-lg border bg-card px-2 focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/30">
        <input id="conv" aria-label="Sales conversion percent of leads" inputMode="decimal" placeholder="e.g. 5" value={v} disabled={busy} onChange={(e) => setV(e.target.value.replace(/[^\d.]/g, ""))} className="w-16 bg-transparent px-1 text-right font-display text-sm font-bold tabular outline-none" /><span className="text-xs text-muted-foreground">%</span>
      </span>
      <Button type="submit" size="sm" variant={pct == null ? "brand" : "outline"} disabled={busy || !valid || !changed}>Save</Button>
      {!valid && <span className="w-full text-xs text-rose-600 dark:text-rose-300">Enter a percentage above 0 and up to 100.</span>}
      {pct != null && totals?.plan_cpa != null && (
        <span className="flex w-full flex-wrap gap-x-6 gap-y-1 border-t pt-2 text-xs tabular text-muted-foreground">
          <span>Projected leads <b className="text-foreground">{Math.round(totals.est_leads ?? 0).toLocaleString("en-IN")}</b></span>
          <span>× {pct}% = projected sales <b className="text-foreground">{Math.round(totals.est_sales ?? 0).toLocaleString("en-IN")}</b></span>
          <span>Plan CPL <b className="text-foreground">{money(totals.plan_cpl, cur)}</b></span>
          <span>Plan CPA = budget ÷ sales = <b className="text-foreground">{money(totals.plan_cpa, cur)}</b></span>
        </span>
      )}
    </form>
  );
}

const HOLD = "hold";
/** "Move 5 lakh from this line to that line." Either end can be the unallocated holder. */
function MoveBar({ items, cur, holding, busy, from, setFrom, onMove }: { items: Item[]; cur: string; holding: number; busy: boolean; from: string; setFrom: (v: string) => void; onMove: (from: string | null, to: string | null, amount: number, label: string) => Promise<boolean> }) {
  const [amount, setAmount] = React.useState("");
  const [to, setTo] = React.useState("");
  const amt = parseAmount(amount);
  const f = items.find((i) => i.id === from), t = items.find((i) => i.id === to);
  const avail = from === HOLD ? Math.max(0, holding) : f ? f.budget : 0;
  const problem = !amount.trim() ? null : amt == null ? "Type an amount such as 5 lakh, 5L, 50k, 1.5 cr or 500000" : from && amt > avail ? `Only ${money(avail, cur)} is available there` : null;
  const ready = !!amt && !!from && !!to && from !== to && !problem;
  // What the move does to projected leads — the reason to move money at all.
  const dLeads = ready ? (f?.est_leads != null && f.cpl ? -amt! / f.cpl : 0) + (t?.est_leads != null && t.cpl ? amt! / t.cpl : 0) : 0;
  const name = (v: string) => (v === HOLD ? "Unallocated" : items.find((i) => i.id === v)?.campaign_name ?? "");
  const sel = "h-9 min-w-0 flex-1 basis-52 rounded-lg border bg-card px-2 text-sm outline-none focus:border-ring focus:ring-2 focus:ring-ring/30";
  const opts = (skip: string, hold: string) => <>
    <option value="">Choose…</option>
    {items.map((i, k) => i.id !== skip && <option key={i.id} value={i.id}>{k + 1}. {i.campaign_name} — {money(i.budget, cur, true)}{i.cpl ? ` · CPL ${money(i.cpl, cur)}` : ""}</option>)}
    {skip !== HOLD && <option value={HOLD}>{hold}</option>}
  </>;
  return (
    <form id="move-budget" className="rounded-2xl border bg-card p-3" onSubmit={async (e) => {
      e.preventDefault();
      if (!ready) return;
      if (await onMove(from === HOLD ? null : from, to === HOLD ? null : to, amt!, `${money(amt!, cur)} moved from ${name(from)} to ${name(to)}`)) setAmount("");
    }}>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Shuffle className="size-4 shrink-0 text-[var(--m-plan)]" />
        <b>Move</b>
        <input aria-label="Amount to move" placeholder="5 lakh" value={amount} onChange={(e) => setAmount(e.target.value)} className="h-9 w-28 rounded-lg border bg-card px-2 text-sm font-semibold tabular outline-none focus:border-ring focus:ring-2 focus:ring-ring/30" />
        <span className="text-muted-foreground">from</span>
        <select aria-label="Move from" value={from} onChange={(e) => setFrom(e.target.value)} className={sel}>{opts(to, `Unallocated — ${money(Math.max(0, holding), cur, true)} held`)}</select>
        <ArrowRight className="size-4 shrink-0 text-muted-foreground" />
        <select aria-label="Move to" value={to} onChange={(e) => setTo(e.target.value)} className={sel}>{opts(from, "Unallocated — hold it for now")}</select>
        <Button type="submit" variant="brand" size="sm" disabled={!ready || busy}>Move</Button>
      </div>
      <p className={cn("mt-2 text-xs", problem ? "text-rose-600 dark:text-rose-300" : "text-muted-foreground")}>
        {problem ?? (ready
          ? <>{name(from)}: {from === HOLD ? money(holding, cur) : money(f!.budget, cur)} → {money((from === HOLD ? holding : f!.budget) - amt!, cur)} · {name(to)}: {to === HOLD ? money(Math.max(0, holding), cur) : money(t!.budget, cur)} → {money((to === HOLD ? Math.max(0, holding) : t!.budget) + amt!, cur)}{Math.abs(dLeads) >= 1 && <> · projected leads <b className={dLeads > 0 ? "text-emerald-600 dark:text-emerald-300" : "text-rose-600 dark:text-rose-300"}>{dLeads > 0 ? "+" : "−"}{Math.round(Math.abs(dLeads)).toLocaleString("en-IN")}</b></>}</>
          : "Take money off one campaign and put it exactly where you want it. No other line changes. Repeat for as many moves as you need.")}
      </p>
    </form>
  );
}

export default function PlanPage() {
  const { campaign, campaignId, campaigns, loading, error, reload } = useCampaign();
  const state = useApi<Plan>(campaignId ? `/api/plan?c=${campaignId}` : null);
  const [q, setQ] = React.useState("");
  const [stage, setStage] = React.useState<string | null>(null);
  const [keepTotal, setKeepTotal] = React.useState(false);
  const [moveFrom, setMoveFrom] = React.useState("");
  const [tab, setTab] = React.useState("lines");
  const [busy, setBusy] = React.useState<string | null>(null);
  // One edit at a time: the server recomputes the whole plan, then the page reloads it.
  async function change(id: string, call: () => Promise<unknown>, done: string) {
    setBusy(id);
    try {
      await call();
      state.reload();
      toast.success(done);
      return true;
    } catch (e) {
      const x = e as ApiClientError;
      toast.error(x.message, { description: x.hint });
      state.reload();
      return false;
    } finally {
      setBusy(null);
    }
  }
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading) return <LoadingBlock rows={6} />;
  if (!campaign) return <><PageHeader icon={Table2} accent="var(--m-plan)" title="Media plan" /><NoCampaign what="the media plan" /></>;
  return (
    <div>
      <PageHeader icon={Table2} accent="var(--m-plan)" title="Media plan" description="The campaign architecture, line by line — audience, funnel stage, budget, KPI and narrative — ready to download as a paid-media plan."
        actions={<>
          <CampaignPicker campaigns={campaigns} campaign={campaign} />
          <Button asChild variant="brand" className={cn(!state.data?.items.length && "pointer-events-none opacity-50")}><a href={`/api/plan/export?c=${campaignId}`} download><Download /> Download .xlsx</a></Button>
        </>} />
      <Async state={state}>{(p) => {
        if (!p.items.length) return <EmptyState icon={Workflow} title="No plan yet" body="The Campaign architect writes the plan at the end of the builder run." action={<Button asChild variant="brand"><Link href={`/builder?c=${p.campaign.id}`}>Open the campaign builder</Link></Button>} />;
        const cur = p.campaign.budget?.currency || "INR";
        const months = [...new Set(p.items.flatMap((i) => i.monthly.map((m) => m.month)))].sort();
        const shown = p.items.filter((i) => (!stage || i.funnel_stage === stage) && (!q || `${i.campaign_name} ${i.platform} ${i.medium} ${i.audience} ${i.narrative}`.toLowerCase().includes(q.toLowerCase())));
        const platforms = [...new Set(p.items.map((i) => i.platform))];
        const heat = platforms.flatMap((pl) => months.map((m) => ({ row: pl, col: mon(m), value: p.items.filter((i) => i.platform === pl).reduce((s, i) => s + (i.monthly.find((x) => x.month === m)?.amount ?? 0), 0) })));
        return (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <Badge variant={p.mode === "llm" ? "success" : "warning"}>{p.mode === "llm" ? `Designed by ${p.model}` : "Baseline plan — no model was available"}</Badge>
              {p.built_at && <span>Built {ago(p.built_at)}</span>}
              <span>· Budgets sum exactly to {money(p.items.reduce((s, i) => s + i.budget, 0), cur)}</span>
            </div>
            <div className="flex flex-wrap items-center gap-3 rounded-2xl border bg-card p-3 text-sm">
              <Pencil className="size-4 shrink-0 text-[var(--m-plan)]" />
              <p className="min-w-0 flex-1 basis-72"><b>Budgets are editable.</b> Money you take off a line is held as unallocated until you decide where it goes — move it line to line below, or type a new figure on any line. Share, phasing, projections and every total recalculate.</p>
              <button onClick={() => setKeepTotal(!keepTotal)} aria-pressed={keepTotal} title="When on, typing a new figure on a line spreads the difference across all other lines in proportion, instead of holding it for you to place"
                className={cn("inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-semibold transition", keepTotal ? "border-transparent bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" : "bg-card hover:bg-muted")}>
                <Shuffle className="size-3.5" /> {keepTotal ? "Auto-spread is on — other lines rebalance" : "Auto-spread is off — you place the money"}
              </button>
              {p.edited > 0 && <Button variant="outline" size="sm" disabled={!!busy} onClick={() => change("all", () => api.post("/api/plan/reset", { campaignId: p.campaign.id }), "Back to the architect's budgets")}><RotateCcw /> Undo all {p.edited} change{p.edited === 1 ? "" : "s"}</Button>}
            </div>
            <MoveBar items={p.items} cur={cur} holding={p.holding} busy={!!busy} from={moveFrom} setFrom={setMoveFrom}
              onMove={(from, to, amount, label) => change("move", () => api.post("/api/plan/move", { campaignId: p.campaign.id, from, to, amount }), `${label} — plan recalculated`)} />
            {p.holding >= 1 && (
              <p className="flex flex-wrap items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-200">
                <PiggyBank className="size-4 shrink-0" /> <span><b>{money(p.holding, cur)} is unallocated</b> — taken off lines and held until you place it. Use "Add here" on a line, or Move from Unallocated above. Projections leave this money out until it is placed.</span>
              </p>
            )}
            {p.holding <= -1 && (
              <p className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-800 dark:text-rose-200">
                The plan now totals <b>{money(p.items.reduce((s, i) => s + i.budget, 0), cur)}</b> — {money(-p.holding, cur)} over its budget. Take that much off a line to bring it back.
              </p>
            )}
            <ConversionField pct={p.campaign.sales_conversion_pct} totals={p.totals} cur={cur} busy={!!busy}
              onSave={(v) => change("conv", () => api.post("/api/plan/conversion", { campaignId: p.campaign.id, pct: v }), v == null ? "Sales conversion cleared" : `Sales conversion set to ${v}% — CPA recalculated`)} />
            <PlanSummary totals={p.totals} stages={p.by_stage} platforms={p.by_platform} currency={cur} />
            <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-[var(--m-plan)]/30 bg-[color-mix(in_oklab,var(--m-plan)_8%,transparent)] p-3 text-sm">
              <ClipboardCheck className="size-4 shrink-0 text-[var(--m-plan)]" />
              <p className="min-w-0 flex-1 basis-72"><b>Evaluated the plan?</b> Write your remarks, where it deviates from the requirement and what it must adhere to — the plan is rebuilt against them, and you are told what was and was not achievable.</p>
              <Button size="sm" variant="brand" onClick={() => { setTab("review"); setTimeout(() => document.getElementById("plan-tabs")?.scrollIntoView({ behavior: "smooth", block: "start" }), 50); }}>Review &amp; rebuild</Button>
            </div>
            <Tabs value={tab} onValueChange={setTab} id="plan-tabs">
              <TabsList><TabsTrigger value="lines">Line items</TabsTrigger><TabsTrigger value="phasing">Monthly phasing</TabsTrigger><TabsTrigger value="flow">Audience flow</TabsTrigger><TabsTrigger value="review">Review &amp; rebuild</TabsTrigger></TabsList>
              <TabsContent value="review"><PlanReview campaignId={p.campaign.id} cur={cur} edited={p.edited} onRebuilt={state.reload} /></TabsContent>
              <TabsContent value="lines" className="space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative w-full max-w-xs"><Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" /><Input className="pl-9" placeholder="Search campaigns, audiences…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
                  {[null, ...p.by_stage.map((s) => s.stage)].map((s) => (
                    <button key={s ?? "all"} onClick={() => setStage(s)} className={cn("rounded-full border px-3 py-1.5 text-xs font-semibold transition", stage === s ? "border-transparent text-white" : "bg-card hover:bg-muted")} style={stage === s ? { background: s ? STAGE_COLOR[s] : "var(--primary)" } : undefined}>{s ?? "All stages"}</button>
                  ))}
                  <span className="ml-auto text-xs text-muted-foreground">{shown.length} of {p.items.length}</span>
                </div>
                {shown.map((i) => (
                  <Row key={i.id} i={i} n={p.items.indexOf(i) + 1} cur={cur} busy={!!busy} holding={p.holding}
                    onPlace={() => change(i.id, () => api.post("/api/plan/move", { campaignId: p.campaign.id, from: null, to: i.id, amount: p.holding }), `${money(p.holding, cur)} added to ${i.campaign_name} — plan recalculated`)}
                    onMoveFrom={() => { setMoveFrom(i.id); document.getElementById("move-budget")?.scrollIntoView({ behavior: "smooth", block: "center" }); (document.querySelector('#move-budget input') as HTMLInputElement | null)?.focus(); }}
                    onBudget={(v) => change(i.id, () => api.patch(`/api/plan/items/${i.id}`, { campaignId: p.campaign.id, budget: v, mode: keepTotal ? "keep_total" : "free" }), keepTotal ? "Budget changed — other lines rebalanced, plan recalculated" : v < i.budget ? `${money(i.budget - v, cur)} taken off and held as unallocated` : "Budget changed — plan recalculated")}
                    onReset={() => change(i.id, () => api.del(`/api/plan/items/${i.id}?c=${p.campaign.id}`), "Line back to the architect's budget")} />
                ))}
                {p.estimates_note && <p className="text-xs text-muted-foreground">{p.estimates_note}</p>}
              </TabsContent>
              <TabsContent value="phasing">
                <Card><CardHeader><CardTitle>Budget by platform and month</CardTitle><CardDescription>Darker cells carry more of the budget</CardDescription></CardHeader>
                  <CardContent>{months.length ? <Heatmap data={heat} rows={platforms} cols={months.map(mon)} rowKey="row" colKey="col" valueKey="value" unit="₹" /> : <p className="text-sm text-muted-foreground">Set the campaign period in the brief to phase the budget by month.</p>}</CardContent></Card>
              </TabsContent>
              <TabsContent value="flow" className="grid gap-4 lg:grid-cols-2">
                {([["How the audience flows", p.audience_flow, true], ["Retargeting", p.retargeting_plan, false], ["Reusing saved audiences", p.saved_audiences, false], ["Launch sequence", p.launch_sequence, true], ["Left out, and why", p.left_out, false]] as [string, string[], boolean][])
                  .filter(([, l]) => l?.length).map(([t, l, ordered]) => (
                    <Card key={t}><CardHeader><CardTitle>{t}</CardTitle></CardHeader><CardContent>
                      <ul className="space-y-2">{l.map((s, k) => <li key={k} className="flex gap-3 text-sm">{ordered ? <span className="grid size-6 shrink-0 place-items-center rounded-full brand-gradient text-[11px] font-bold text-white">{k + 1}</span> : <span className="mt-2 size-1.5 shrink-0 rounded-full bg-primary" />}{s}</li>)}</ul>
                    </CardContent></Card>
                  ))}
                {!p.audience_flow?.length && !p.retargeting_plan?.length && <EmptyState title="No audience flow written" body="The baseline plan has no flow narrative — it is written when a model designs the plan." className="lg:col-span-2" />}
              </TabsContent>
            </Tabs>
          </div>
        );
      }}</Async>
    </div>
  );
}
