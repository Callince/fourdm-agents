"""One-off patch: editable line budgets on the media plan page."""
import io

p = "src/app/(app)/plan/page.tsx"
s = io.open(p, encoding="utf-8").read()

def rep(a, b):
    global s
    assert a in s, "anchor not found: " + a[:70]
    s = s.replace(a, b, 1)

rep('import { ChevronDown, Download, Search, Table2, Workflow } from "lucide-react";',
    'import { toast } from "sonner";\nimport { ChevronDown, Download, Lock, LockOpen, Pencil, RotateCcw, Search, Table2, Workflow } from "lucide-react";')
rep('import { useApi } from "@/lib/api";', 'import { api, useApi, type ApiClientError } from "@/lib/api";')
rep("est_impressions: number | null; est_clicks: number | null; est_leads: number | null; cpm: number | null; cpc: number | null; cpl: number | null; is_retargeting: boolean; rationale: string;\n};",
    "est_impressions: number | null; est_clicks: number | null; est_leads: number | null; cpm: number | null; cpc: number | null; cpl: number | null; is_retargeting: boolean; rationale: string;\n  base_budget: number | null;\n};")
rep("audience_flow: string[]; saved_audiences: string[];", "edited: number; audience_flow: string[]; saved_audiences: string[];")

a = s.index("function Row(")
b = s.index("export default function PlanPage()")
ROW = r'''/** The one figure a user types. Enter or leaving the field saves; Escape puts the old value back. */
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

function Row({ i, n, cur, busy, onBudget, onReset }: { i: Item; n: number; cur: string; busy: boolean; onBudget: (v: number) => void; onReset: () => void }) {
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

'''
s = s[:a] + ROW + s[b:]

rep('''  const [stage, setStage] = React.useState<string | null>(null);
''', '''  const [stage, setStage] = React.useState<string | null>(null);
  const [keepTotal, setKeepTotal] = React.useState(true);
  const [busy, setBusy] = React.useState<string | null>(null);
  // One edit at a time: the server recomputes the whole plan, then the page reloads it.
  async function change(id: string, call: () => Promise<unknown>, done: string) {
    setBusy(id);
    try {
      await call();
      state.reload();
      toast.success(done);
    } catch (e) {
      const x = e as ApiClientError;
      toast.error(x.message, { description: x.hint });
      state.reload();
    } finally {
      setBusy(null);
    }
  }
''')

rep('''              <span>· Budgets sum exactly to {money(p.items.reduce((s, i) => s + i.budget, 0), cur)}</span>
            </div>''',
    '''              <span>· Budgets sum exactly to {money(p.items.reduce((s, i) => s + i.budget, 0), cur)}</span>
            </div>
            <div className="flex flex-wrap items-center gap-3 rounded-2xl border bg-card p-3 text-sm">
              <Pencil className="size-4 shrink-0 text-[var(--m-plan)]" />
              <p className="min-w-0 flex-1 basis-72"><b>Budgets are editable.</b> Type a new figure on any line — share, monthly phasing, projected impressions, clicks and leads, and every total above recalculate from it.</p>
              <button onClick={() => setKeepTotal(!keepTotal)} aria-pressed={keepTotal} title="When on, raising one line lowers the others in proportion so the plan total does not move"
                className={cn("inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-semibold transition", keepTotal ? "border-transparent bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" : "bg-card hover:bg-muted")}>
                {keepTotal ? <Lock className="size-3.5" /> : <LockOpen className="size-3.5" />} {keepTotal ? "Plan total fixed — other lines rebalance" : "Plan total free — only this line changes"}
              </button>
              {p.edited > 0 && <Button variant="outline" size="sm" disabled={!!busy} onClick={() => change("all", () => api.post("/api/plan/reset", { campaignId: p.campaign.id }), "Back to the architect's budgets")}><RotateCcw /> Undo all {p.edited} change{p.edited === 1 ? "" : "s"}</Button>}
            </div>
            {(() => {
              const total = p.items.reduce((s, i) => s + i.budget, 0);
              const brief = p.campaign.budget?.total ?? 0;
              const diff = total - brief;
              return brief > 0 && Math.abs(diff) >= 1 ? (
                <p className={cn("rounded-xl border px-3 py-2 text-xs", diff > 0 ? "border-rose-500/30 bg-rose-500/10 text-rose-800 dark:text-rose-200" : "border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-200")}>
                  The plan now totals <b>{money(total, cur)}</b> — {money(Math.abs(diff), cur)} {diff > 0 ? "over" : "under"} the {money(brief, cur)} budget in the brief.
                </p>
              ) : null;
            })()}''')

rep("{shown.map((i) => <Row key={i.id} i={i} n={p.items.indexOf(i) + 1} cur={cur} />)}",
    '''{shown.map((i) => (
                  <Row key={i.id} i={i} n={p.items.indexOf(i) + 1} cur={cur} busy={!!busy}
                    onBudget={(v) => change(i.id, () => api.patch(`/api/plan/items/${i.id}`, { campaignId: p.campaign.id, budget: v, mode: keepTotal ? "keep_total" : "free" }), keepTotal ? "Budget changed — other lines rebalanced, plan recalculated" : "Budget changed — plan recalculated")}
                    onReset={() => change(i.id, () => api.del(`/api/plan/items/${i.id}?c=${p.campaign.id}`), "Line back to the architect's budget")} />
                ))}''')
io.open(p, "w", encoding="utf-8").write(s)

# .xlsx: say when budgets were edited
p = "python/pcm/planxlsx/__init__.py"
s = io.open(p, encoding="utf-8").read()
a = '''        ("Generated", inp.get("generated_at")),
    ]'''
assert a in s
s = s.replace(a, '''        ("Generated", inp.get("generated_at")),
    ]
    n_edited = sum(1 for i in items if i.get("base_budget") is not None)
    if n_edited:
        facts.insert(7, ("Budgets edited", "%d line budget(s) were changed by the user after the architect built the plan; shares, phasing and projections are recalculated from the edited figures." % n_edited))''', 1)
io.open(p, "w", encoding="utf-8").write(s)
print("patched")
