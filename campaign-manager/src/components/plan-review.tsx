"use client";
import * as React from "react";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, CircleDashed, ClipboardCheck, Loader2, MessageSquareText, RefreshCw, Target, Trash2, XCircle } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Field, Textarea } from "@/components/ui/form";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { ago, cn, money } from "@/lib/utils";

type Verdict = { text: string; kind: string; status: "met" | "nearest" | "not_achievable" | "addressed" | "needs_input" | "recorded"; target: string | null; achieved: string | null; best_possible: string | null; explanation: string; checked_by: "code" | "model" | "none" };
type T = { budget?: number | null; est_leads?: number | null; plan_cpl?: number | null; est_sales?: number | null; plan_cpa?: number | null; lines?: number | null };
type Review = {
  id: string; round: number; remarks: string; deviations: string; must_adhere: string; status: "running" | "proposed" | "done" | "discarded" | "error"; created_at: string; finished_at: string | null;
  before: { totals?: T; by_platform?: P[] } | null; result: { requirements: Verdict[]; after: T; by_platform?: P[]; mode: string; note: string; tilted: boolean; counts: { met: number; nearest: number; not_achievable: number; open: number } } | null;
};
type P = { platform: string; budget: number; est_leads: number | null };
type Data = { building: boolean; llm: { off: boolean; openrouter: boolean; anthropic: boolean }; house_model: string; architect: { status: string; error: string | null; model: string | null; mode: string | null; log: { at: string; msg: string }[] } | null; reviews: Review[] };

const STATUS: Record<Verdict["status"], { label: string; icon: React.ElementType; tone: string }> = {
  met: { label: "Met", icon: CheckCircle2, tone: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" },
  addressed: { label: "Addressed", icon: CheckCircle2, tone: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" },
  nearest: { label: "Nearest possible", icon: Target, tone: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300" },
  not_achievable: { label: "Not achievable", icon: XCircle, tone: "border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300" },
  needs_input: { label: "Needs your input", icon: AlertTriangle, tone: "border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300" },
  recorded: { label: "Recorded, not applied", icon: CircleDashed, tone: "border-border bg-muted text-muted-foreground" },
};
const num = (n: number | null | undefined) => (n == null ? "—" : Math.round(n).toLocaleString("en-IN"));

function Round({ r, cur, open: initial, onDecide }: { r: Review; cur: string; open: boolean; onDecide: (apply: boolean) => Promise<void> }) {
  const [open, setOpen] = React.useState(initial);
  const [deciding, setDeciding] = React.useState(false);
  const b = r.before?.totals ?? {}, a = r.result?.after ?? {};
  const proposed = r.status === "proposed";
  const plats = [...new Set([...(r.before?.by_platform ?? []), ...(r.result?.by_platform ?? [])].map((p) => p.platform))];
  const budgetOn = (list: P[] | undefined, p: string) => list?.find((x) => x.platform === p)?.budget ?? 0;
  const decide = async (apply: boolean) => {
    setDeciding(true);
    try { await onDecide(apply); } finally { setDeciding(false); }
  };
  const rows: [string, string, string, boolean | null][] = [
    ["Plan budget", money(b.budget, cur), money(a.budget, cur), null],
    ["Projected leads", num(b.est_leads), num(a.est_leads), a.est_leads != null && b.est_leads != null ? a.est_leads >= b.est_leads : null],
    ["Plan CPL", money(b.plan_cpl, cur), money(a.plan_cpl, cur), a.plan_cpl != null && b.plan_cpl != null ? a.plan_cpl <= b.plan_cpl : null],
    ["Projected sales", num(b.est_sales), num(a.est_sales), a.est_sales != null && b.est_sales != null ? a.est_sales >= b.est_sales : null],
    ["Plan CPA", money(b.plan_cpa, cur), money(a.plan_cpa, cur), a.plan_cpa != null && b.plan_cpa != null ? a.plan_cpa <= b.plan_cpa : null],
    ["Line items", num(b.lines), num(a.lines), null],
  ];
  return (
    <Card>
      <CardHeader className="cursor-pointer" onClick={() => setOpen(!open)}>
        <CardTitle className="flex flex-wrap items-center gap-2">Review round {r.round}
          {(r.status === "done" || proposed) && r.result && <>
            {r.result.counts.met > 0 && <Badge variant="success">{r.result.counts.met} met</Badge>}
            {r.result.counts.nearest > 0 && <Badge variant="warning">{r.result.counts.nearest} nearest possible</Badge>}
            {r.result.counts.not_achievable > 0 && <Badge variant="danger">{r.result.counts.not_achievable} not achievable</Badge>}
            {r.result.counts.open > 0 && <Badge variant="muted">{r.result.counts.open} open</Badge>}
          </>}
          {r.status === "running" && <Badge variant="info">Rebuilding…</Badge>}
          {r.status === "error" && <Badge variant="danger">Rebuild did not finish</Badge>}
          {proposed && <Badge variant="info">Waiting for your decision</Badge>}
          {r.status === "discarded" && <Badge variant="muted">Not applied — original plan kept</Badge>}
        </CardTitle>
        <CardDescription>Sent {ago(r.created_at)}{r.result ? ` · ${r.result.mode === "llm" ? "redesigned by the model, checked in code" : "applied in code — no model was available"}` : ""}</CardDescription>
      </CardHeader>
      {open && (
        <CardContent className="space-y-4">
          <div className="grid gap-3 md:grid-cols-3">
            {([["Your remarks", r.remarks], ["Where it deviated", r.deviations], ["Must adhere to", r.must_adhere]] as [string, string][]).filter(([, v]) => v.trim()).map(([k, v]) => (
              <div key={k} className="rounded-xl border bg-muted/30 p-3"><p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">{k}</p><p className="mt-1 whitespace-pre-wrap text-sm">{v}</p></div>
            ))}
          </div>
          {r.result?.note && <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">{r.result.note}</p>}
          {r.result && r.result.requirements.length > 0 && (
            <div className="space-y-2">
              <p className="font-display font-semibold">Requirement by requirement</p>
              {r.result.requirements.map((v, k) => {
                const s = STATUS[v.status];
                return (
                  <div key={k} className={cn("rounded-xl border p-3", s.tone.split(" ").slice(0, 2).join(" "))}>
                    <div className="flex flex-wrap items-start gap-2">
                      <span className={cn("inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-bold", s.tone)}><s.icon className="size-3" /> {s.label}</span>
                      <p className="min-w-0 flex-1 basis-64 text-sm font-semibold text-foreground">{v.text}</p>
                      <span className="text-[10px] uppercase tracking-wider text-muted-foreground">{v.checked_by === "code" ? "checked in code" : v.checked_by === "model" ? "model's account" : ""}</span>
                    </div>
                    {(v.target || v.achieved) && <p className="mt-1.5 flex flex-wrap gap-x-5 gap-y-0.5 text-xs tabular text-muted-foreground">{v.target && <span>Asked: <b className="text-foreground">{v.target}</b></span>}{v.achieved && <span>Plan now: <b className="text-foreground">{v.achieved}</b></span>}{v.best_possible && <span>Best possible on this budget: <b className="text-foreground">{v.best_possible}</b></span>}</p>}
                    <p className="mt-1.5 text-sm leading-relaxed text-foreground/90">{v.explanation}</p>
                  </div>
                );
              })}
            </div>
          )}
          {r.result && r.result.requirements.length === 0 && <p className="text-sm text-muted-foreground">No specific requirement could be read from these remarks{r.result.mode === "llm" ? "" : " without a model"}.</p>}
          {r.result && (
            <div className="overflow-x-auto rounded-xl border">
              <table className="w-full text-sm tabular">
                <thead><tr className="border-b bg-muted/40 text-left text-[11px] uppercase tracking-wider text-muted-foreground"><th className="px-3 py-2">Plan total</th><th className="px-3 py-2 text-right">{proposed ? "Current plan" : "Before the review"}</th><th className="px-3 py-2 text-right">{proposed ? "Proposed plan" : r.status === "discarded" ? "Rebuilt (not applied)" : "After the rebuild"}</th></tr></thead>
                <tbody>{rows.map(([k, x, y, better]) => <tr key={k} className="border-b last:border-0"><td className="px-3 py-2 font-medium">{k}</td><td className="px-3 py-2 text-right text-muted-foreground">{x}</td><td className={cn("px-3 py-2 text-right font-bold", better === true && "text-emerald-600 dark:text-emerald-300", better === false && "text-rose-600 dark:text-rose-300")}>{y}</td></tr>)}</tbody>
              </table>
            </div>
          )}
          {proposed && plats.length > 0 && (
            <div className="overflow-x-auto rounded-xl border">
              <table className="w-full text-sm tabular">
                <thead><tr className="border-b bg-muted/40 text-left text-[11px] uppercase tracking-wider text-muted-foreground"><th className="px-3 py-2">Budget by platform</th><th className="px-3 py-2 text-right">Current plan</th><th className="px-3 py-2 text-right">Proposed plan</th></tr></thead>
                <tbody>{plats.map((p) => { const x = budgetOn(r.before?.by_platform, p), y = budgetOn(r.result?.by_platform, p); return <tr key={p} className="border-b last:border-0"><td className="px-3 py-2 font-medium">{p}</td><td className="px-3 py-2 text-right text-muted-foreground">{money(x, cur)}</td><td className={cn("px-3 py-2 text-right font-bold", y !== x && "text-primary")}>{money(y, cur)}</td></tr>; })}</tbody>
              </table>
            </div>
          )}
          {proposed && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-primary/30 bg-primary/5 p-3">
              <p className="min-w-0 flex-1 basis-64 text-sm">Are these outcomes right? Your current plan has not been changed. Apply this one to make it the plan, or keep the plan you have.</p>
              <Button variant="brand" disabled={deciding} onClick={() => decide(true)}>{deciding ? <Loader2 className="animate-spin" /> : <CheckCircle2 />} Apply this plan</Button>
              <Button variant="outline" disabled={deciding} onClick={() => decide(false)}><XCircle /> Keep my original plan</Button>
            </div>
          )}
        </CardContent>
      )}
    </Card>
  );
}

/** The review space: remarks on the built plan → a rebuild that says what it met, what it could not, and how near it got. */
export function PlanReview({ campaignId, cur, edited, onRebuilt }: { campaignId: string; cur: string; edited: number; onRebuilt: () => void }) {
  const [poll, setPoll] = React.useState(0);
  const state = useApi<Data>(`/api/plan/review?c=${campaignId}`, { poll: poll || undefined });
  const [f, setF] = React.useState({ remarks: "", deviations: "", must_adhere: "" });
  const [busy, setBusy] = React.useState(false);
  const was = React.useRef(false);
  const d = state.data;
  React.useEffect(() => {
    if (!d) return;
    setPoll(d.building ? 2500 : 0);
    if (was.current && !d.building) {
      onRebuilt();
      const last = d.reviews[d.reviews.length - 1];
      if (last?.status === "proposed") toast.success(`Rebuilt plan ready for review round ${last.round}`, { description: "Your current plan is unchanged. Compare below, then apply it or keep your original." });
      else if (last?.status === "done") toast.success(`Plan rebuilt against review round ${last.round}`, { description: "See below what was met and what was not achievable." });
      else toast.error("The rebuild did not finish", { description: d.architect?.error ?? undefined });
    }
    was.current = d.building;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d]);
  if (!d) return <Card><CardContent className="flex items-center gap-2 p-5 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Loading the review space…</CardContent></Card>;
  const hasModel = !d.llm.off && (d.llm.anthropic || d.llm.openrouter);
  const empty = !`${f.remarks}${f.deviations}${f.must_adhere}`.trim();
  async function send() {
    setBusy(true);
    try {
      await api.post("/api/plan/review", { campaignId, ...f });
      setF({ remarks: "", deviations: "", must_adhere: "" });
      was.current = true;
      state.reload();
      toast.success("Review sent — rebuilding the plan");
    } catch (e) {
      const x = e as ApiClientError;
      toast.error(x.message, { description: x.hint });
    } finally {
      setBusy(false);
    }
  }
  async function decide(id: string, apply: boolean) {
    try {
      await api.patch("/api/plan/review", { campaignId, id, apply });
      state.reload();
      if (apply) onRebuilt();
      toast.success(apply ? "The rebuilt plan is now your plan" : "Kept your original plan", { description: apply ? undefined : "These remarks are not applied and will not hold future rebuilds." });
    } catch (e) {
      const x = e as ApiClientError;
      toast.error(x.message, { description: x.hint });
    }
  }
  async function clear() {
    if (!window.confirm("Clear every round of remarks? The plan stays as it is; the next rebuild will no longer be held to them.")) return;
    try {
      await api.del(`/api/plan/review?c=${campaignId}`);
      state.reload();
      toast.success("Remarks cleared");
    } catch (e) {
      toast.error((e as ApiClientError).message);
    }
  }
  const rounds = [...d.reviews].reverse();
  const inForce = d.reviews.filter((r) => r.status === "done").length;
  return (
    <div className="space-y-4">
      <Card className="glow-card" style={{ "--glow": "var(--m-plan)" } as React.CSSProperties}>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><ClipboardCheck className="size-5 text-[var(--m-plan)]" /> Review the plan</CardTitle>
          <CardDescription>Say what you think of it, where it moved away from the requirement, and what it must hold to. The plan is then rebuilt against your remarks — and you are told plainly which requirements were met, which were not achievable, and how near the rebuilt plan gets.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 lg:grid-cols-3">
            <Field label="Your remarks on the plan" hint="Your overall evaluation: what works, what does not."><Textarea rows={6} disabled={d.building} value={f.remarks} onChange={(e) => setF({ ...f, remarks: e.target.value })} placeholder="e.g. Too much on consideration video for a lead campaign. Audiences are fine. Messaging for retargeting is generic." /></Field>
            <Field label="Where the plan deviates from the requirement" hint="What was asked for and is not there, or is different."><Textarea rows={6} disabled={d.building} value={f.deviations} onChange={(e) => setF({ ...f, deviations: e.target.value })} placeholder="e.g. The brief asked for 9,000 leads; the plan projects fewer. Plan CPL is above the ₹450 we agreed." /></Field>
            <Field label="What the plan must adhere to" hint="Hard requirements. Figures are checked in code."><Textarea rows={6} disabled={d.building} value={f.must_adhere} onChange={(e) => setF({ ...f, must_adhere: e.target.value })} placeholder="e.g. CPL under ₹450. At least 30% of the budget on Search. Not more than 10% on awareness. Remove CTV. CPA below ₹9,000." /></Field>
          </div>
          <div className="rounded-xl border bg-muted/30 p-3 text-xs leading-relaxed text-muted-foreground">
            <p><b className="text-foreground">How the rebuild works.</b> The campaign architect runs again at its place in the chain, on the same brand, past-campaign, objective, competitor, budget, algorithm and benchmark findings, and the same code works out every budget, share, monthly phasing and projection. Your remarks sit on top as requirements; rounds you applied stay in force until you clear them.</p>
            <p className="mt-1">{hasModel ? <>The redesign is done by <b className="text-foreground">{d.llm.anthropic ? d.house_model : `${d.house_model} through OpenRouter`}</b> (changeable in Settings → Models). This is a paid model call.</> : <span className="text-amber-700 dark:text-amber-300">No model key is available, so only requirements that are figures or rules — CPL, CPA, leads, sales, budget shares, removals — will be applied. Add a key in Settings for remarks about audiences, messaging and structure.</span>}</p>
            <p className="mt-1">The rebuilt plan is shown to you next to the current one first — your plan only changes if you apply it{edited > 0 ? <>. Applying replaces it <b className="text-foreground">including the {edited} budget{edited === 1 ? "" : "s"} you changed by hand</b> — write those as requirements above if they must stay</> : ""}.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="brand" disabled={busy || d.building || empty} onClick={send}>{d.building || busy ? <Loader2 className="animate-spin" /> : <RefreshCw />} {d.building ? "Rebuilding the plan…" : "Rebuild the plan with these remarks"}</Button>
            {d.reviews.length > 0 && !d.building && <Button variant="outline" onClick={clear}><Trash2 /> Clear all remarks</Button>}
            {inForce > 0 && <span className="text-xs text-muted-foreground"><MessageSquareText className="mr-1 inline size-3.5" />{inForce} round{inForce === 1 ? "" : "s"} of remarks in force</span>}
          </div>
          {d.building && (
            <div className="rounded-xl border bg-card p-3">
              <p className="flex items-center gap-2 text-sm font-semibold"><Loader2 className="size-4 animate-spin text-primary" /> The campaign architect is rebuilding the plan</p>
              <ul className="mt-2 space-y-0.5 font-mono text-[11px] text-muted-foreground">{(d.architect?.log ?? []).slice(-6).map((l, k) => <li key={k}>{l.msg}</li>)}</ul>
            </div>
          )}
          {!d.building && d.architect?.status === "error" && d.reviews.some((r) => r.status === "error") && <p className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-800 dark:text-rose-200">The last rebuild did not finish: {d.architect.error ?? "unknown error"}. The plan on screen may be incomplete — send the review again.</p>}
        </CardContent>
      </Card>
      {rounds.map((r, k) => <Round key={r.id} r={r} cur={cur} open={k === 0} onDecide={(apply) => decide(r.id, apply)} />)}
    </div>
  );
}
