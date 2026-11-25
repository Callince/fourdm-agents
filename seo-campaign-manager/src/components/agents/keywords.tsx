"use client";
import * as React from "react";
import { BrainCircuit, CircleSlash, FilePlus2, KeyRound, Layers, ListChecks, PieChart, Target, TrendingUp } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Chart, PALETTE } from "@/components/ui/charts";
import { Input, Select } from "@/components/ui/form";
import { EmptyState } from "@/components/ui/states";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { KEYWORD_TYPES } from "@/lib/seo";
import { compact, fmtInt } from "@/lib/utils";
import { Basis, Gaps, Kpi, Note, Pager, Section, arr, n, pathOf, posFmt, rec, s, share, strs, usePager } from "@/app/(app)/keywords/kit";

const LABEL = Object.fromEntries(KEYWORD_TYPES.map((t) => [t.key, t.label])) as Record<string, string>;
const COLOR = Object.fromEntries(KEYWORD_TYPES.map((t, i) => [t.key, PALETTE[i % PALETTE.length]])) as Record<string, string>;

/** Agent 6 — keyword selection: the mix across the ten types, clusters and pages, the portfolio, the model as measured. */
export default function View({ output }: { output: Record<string, unknown>; campaignId: string }) {
  const pf = output.portfolio;
  const portfolio = React.useMemo(() => arr(pf), [pf]);
  const mix = arr(output.mix), clusters = arr(output.clusters), excluded = arr(output.excluded), model = rec(output.model), totals = rec(output.totals);
  const [type, setType] = React.useState("");
  const [q, setQ] = React.useState("");
  const rows = React.useMemo(() => portfolio.filter((p) => (!type || p.kw_type === type) && (!q || s(p.keyword).includes(q.toLowerCase().trim()))), [portfolio, type, q]);
  const pager = usePager(rows, 20);
  const metrics = rec(model.metrics), ready = s(model.status) === "ready";

  if (!portfolio.length) {
    return (
      <div className="space-y-4">
        <EmptyState icon={KeyRound} title="No keyword portfolio could be built" body="There are no Search Console queries, no keyword-tool data and no seed keywords to start from. Connect Search Console and add seed keywords to the brief — no keyword is invented in their place." />
        <Gaps coverage={output.coverage} />
      </div>
    );
  }
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi icon={Target} color="var(--m-keywords)" label="Portfolio" value={fmtInt(portfolio.length)} sub={`from ${fmtInt(n(output.universe))} de-duplicated candidates · ${clusters.length} clusters`} />
        <Kpi icon={TrendingUp} color="var(--c5)" label="Expected gain" value={<>{compact(n(totals.exp_clicks_gain))}<span className="text-sm font-semibold text-muted-foreground"> clicks/mo</span></>} sub={n(totals.exp_conversions_gain) != null ? `≈ ${n(totals.exp_conversions_gain)} conversions/mo · probability-weighted` : "probability-weighted · conversions not available"} />
        <Kpi icon={FilePlus2} color="var(--c4)" label="Pages" value={`${fmtInt(n(totals.pages_to_improve))} + ${fmtInt(n(totals.pages_to_create))}`} sub="to improve + to create · one page per keyword" />
        <Kpi icon={ListChecks} color="var(--c3)" label="Tracked" value={<>{fmtInt(n(output.tracked))}<span className="text-sm font-semibold text-muted-foreground"> / {fmtInt(n(output.cap))}</span></>} sub={`${fmtInt(n(output.tracked_owned))} top owned keywords added after the portfolio`} />
      </div>
      <Note>Volumes and difficulty are third-party estimates; positions and clicks are the brand&apos;s own Search Console data. Win probability is the chance of reaching the target inside the campaign period — shown as a probability, never a promise.</Note>

      <Section title="The mix, by keyword type" icon={PieChart} description="All ten types, with the share of each justified against the objective and the length of the period.">
        <div className="grid gap-5 lg:grid-cols-5">
          <div className="lg:col-span-2">
            <Chart spec={{ type: "hbar", data: KEYWORD_TYPES.map((t) => ({ label: t.label.replace("Large / ", ""), count: n(mix.find((m) => m.kw_type === t.key)?.count) ?? 0 })), x: "label", series: [{ key: "count", label: "Keywords", color: "var(--m-keywords)" }], height: 330 }} />
          </div>
          <ul className="space-y-2 lg:col-span-3">
            {KEYWORD_TYPES.map((t) => {
              const m = rec(mix.find((x) => x.kw_type === t.key));
              return (
                <li key={t.key} className="flex gap-3 rounded-xl border p-2.5">
                  <span className="mt-1 size-2.5 shrink-0 rounded-full" style={{ background: COLOR[t.key] }} />
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-x-2 text-sm font-semibold">{t.label}<span className="tabular text-muted-foreground">{fmtInt(n(m.count) ?? 0)} · {share(m.share, 0)} (planned {share(m.planned_share, 0)})</span></p>
                    <p className="text-xs leading-snug text-muted-foreground">{s(m.why) || t.role}</p>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
        {strs(output.mix_notes).length > 0 && <p className="mt-3 text-[13px] text-muted-foreground">{strs(output.mix_notes).map((x) => x[0].toUpperCase() + x.slice(1)).join(". ")}.</p>}
      </Section>

      <Section title="Clusters and their pages" icon={Layers} color="var(--c6)" description="One cluster maps to one page or one page group; no two pages target the same keyword.">
        <Table>
          <THead><TR><TH>Cluster</TH><TH className="text-right">Keywords</TH><TH>Target page</TH><TH>Action</TH><TH className="text-right">Exp. gain</TH><TH className="text-right">Avg. P(top 10)</TH></TR></THead>
          <TBody>
            {clusters.slice(0, 16).map((c) => (
              <TR key={s(c.cluster)}>
                <TD className="font-medium">{s(c.cluster)}</TD><TD className="text-right tabular">{fmtInt(n(c.keywords))}</TD>
                <TD className="max-w-[240px] truncate text-xs" title={s(c.target_page)}>{(n(c.pages) ?? 1) > 1 ? `${n(c.pages)} pages, e.g. ` : ""}{pathOf(s(c.target_page))}</TD>
                <TD><Badge variant={s(c.page_action) === "create" ? "warning" : s(c.page_action) === "improve" ? "info" : "outline"}>{s(c.page_action)}</Badge></TD>
                <TD className="text-right tabular font-semibold">{fmtInt(n(c.exp_clicks_gain))}</TD><TD className="text-right tabular">{share(c.avg_win_prob_top10, 0)}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </Section>

      <Section title="Target keyword portfolio" icon={KeyRound} description="Cluster – keyword – type – volume – difficulty – current position – win probability – target – month – page – expected clicks.">
        <div className="mb-3 grid gap-2 sm:grid-cols-2 lg:max-w-xl">
          <Input placeholder="Search keyword…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search keyword" />
          <Select value={type} onChange={(e) => setType(e.target.value)} aria-label="Keyword type"><option value="">All ten types</option>{KEYWORD_TYPES.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}</Select>
        </div>
        <Table>
          <THead><TR><TH>Keyword</TH><TH>Type</TH><TH className="text-right">Volume</TH><TH className="text-right">KD</TH><TH className="text-right">Now</TH><TH className="text-right">P(top 3)</TH><TH className="text-right">P(top 10)</TH><TH className="text-right">Target</TH><TH>By</TH><TH>Page</TH><TH className="text-right">Exp. clicks</TH></TR></THead>
          <TBody>
            {pager.slice.map((p) => (
              <TR key={s(p.keyword)}>
                <TD><p className="font-semibold">{s(p.keyword)}</p><p className="text-[11px] text-muted-foreground">{s(p.cluster)} · {s(p.intent)}{p.long_shot === true ? " · long shot this period" : ""}</p></TD>
                <TD><Badge variant="outline"><span className="size-1.5 rounded-full" style={{ background: COLOR[s(p.kw_type)] }} />{LABEL[s(p.kw_type)] ?? s(p.kw_type)}</Badge></TD>
                <TD className="text-right tabular" title={s(p.demand_basis)}>{n(p.volume) != null ? compact(n(p.volume)) : <span className="text-muted-foreground" title={s(p.demand_basis)}>—</span>}</TD>
                <TD className="text-right tabular">{n(p.difficulty) ?? "—"}</TD><TD className="text-right tabular">{posFmt(p.position)}</TD>
                <TD className="text-right tabular" title={s(p.win_prob_basis_top3)}>{share(p.win_prob_top3, 0)}</TD>
                <TD className="text-right tabular" title={s(p.win_prob_basis_top10)}>{share(p.win_prob_top10, 0)} <Basis basis={p.basis} className="ml-1" /></TD>
                <TD className="text-right tabular font-semibold">{n(p.target_position) ?? "—"}</TD><TD className="whitespace-nowrap text-xs tabular">{s(p.target_month) || "—"}</TD>
                <TD className="max-w-[200px] truncate text-xs" title={`${s(p.target_page)}${s(p.page_note) ? ` — ${s(p.page_note)}` : ""}`}><Badge variant={s(p.page_action) === "create" ? "warning" : "info"} className="mr-1">{s(p.page_action)}</Badge>{pathOf(s(p.target_page))}</TD>
                <TD className="text-right tabular">{fmtInt(n(p.exp_clicks))}{(n(p.exp_clicks_gain) ?? 0) > 0 && <span className="block text-[11px] text-emerald-600 dark:text-emerald-400">+{fmtInt(n(p.exp_clicks_gain))}</span>}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
        <Pager p={pager} />
      </Section>

      <Section title="Win-probability model" icon={BrainCircuit} color="var(--c2)" description="Trained on the brand's own ranking history; every figure below was measured on a later period the model never saw.">
        {ready ? (
          <div className="space-y-3">
            <div className="grid gap-3 md:grid-cols-2">
              {(["top10", "top3"] as const).map((t) => {
                const m = rec(metrics[t]), ok = s(m.status) === "ready";
                return (
                  <div key={t} className="rounded-2xl border p-4">
                    <p className="flex items-center gap-2 font-display font-semibold">Reaching the {t === "top10" ? "top 10" : "top 3"} <Badge variant={ok ? "success" : "warning"}>{ok ? "Measured on hold-out" : "Insufficient data — rule used"}</Badge></p>
                    {ok ? (
                      <>
                        <div className="mt-3 grid grid-cols-4 gap-2 text-center">
                          {[["Accuracy", share(m.accuracy)], ["Precision", share(m.precision)], ["Recall", share(m.recall)], ["AUC", n(m.roc_auc)?.toFixed(3) ?? "—"]].map(([l, v]) => <div key={l} className="rounded-xl bg-muted p-2"><p className="font-display text-lg font-bold tabular">{v}</p><p className="text-[11px] text-muted-foreground">{l}</p></div>)}
                        </div>
                        <p className="mt-2 text-xs text-muted-foreground tabular">{fmtInt(n(m.n_test))} unseen examples · {fmtInt(n(m.n_train))} training examples · always-guess baseline {share(m.baseline_accuracy)}</p>
                        {s(m.caution) && <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">Caution: {s(m.caution)}.</p>}
                      </>
                    ) : <p className="mt-2 text-[13px] text-muted-foreground">{s(m.need)}</p>}
                  </div>
                );
              })}
            </div>
            <p className="text-xs text-muted-foreground">{s(model.algo)} · {fmtInt(n(model.history_days))} days of history · period {fmtInt(n(model.horizon_days))} days. {s(model.validation)}.</p>
          </div>
        ) : (
          <div className="space-y-2">
            <Badge variant="warning">Not trained — insufficient data</Badge>
            <p className="text-sm">{s(model.need) || "There is not enough ranking history to train and test the model."}</p>
            <p className="text-[13px] text-muted-foreground">Until then probabilities come from this rule and are labelled assumed: {s(model.fallback)}.</p>
          </div>
        )}
      </Section>

      {excluded.length > 0 && (
        <Section title="Deliberately left out" icon={CircleSlash} color="var(--c7)" description={`${fmtInt(n(output.excluded_total) ?? excluded.length)} keywords were left out; the first ${Math.min(12, excluded.length)} with the reason.`}>
          <ul className="grid gap-2 md:grid-cols-2">{excluded.slice(0, 12).map((e) => <li key={s(e.keyword)} className="rounded-xl border p-2.5 text-[13px]"><b>{s(e.keyword)}</b><span className="block text-muted-foreground">{s(e.why)}</span></li>)}</ul>
        </Section>
      )}
      <Gaps coverage={output.coverage} />
    </div>
  );
}
