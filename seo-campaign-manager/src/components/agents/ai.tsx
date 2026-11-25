"use client";
import * as React from "react";
import { Bot, BotMessageSquare, CircleCheck, CircleX, Compass, Link2, MessagesSquare, MousePointerClick, Quote, Radar, Sparkles, Target, TriangleAlert } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { BarList, Chart } from "@/components/ui/charts";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { ActionsCard, BasisBadge, CoverageCard, Empty, Kpi, NarrativeCard, Scroll, Section, StatusBadge, arr, monthLabel, n, num, rec, s, share } from "./algorithms";

const tone = (v: number | null) => (v == null ? "bg-muted text-muted-foreground" : v >= 0.5 ? "bg-emerald-500/25 text-emerald-800 dark:text-emerald-200" : v >= 0.25 ? "bg-amber-500/25 text-amber-800 dark:text-amber-200" : v > 0 ? "bg-rose-500/15 text-rose-700 dark:text-rose-200" : "bg-rose-500/30 text-rose-800 dark:text-rose-100");

/** Agent 9 — AI visibility. Every figure is a rate with its number of runs; an unmeasured engine shows "not measured", never 0. */
export default function View({ output: o }: { output: Record<string, unknown>; campaignId: string }) {
  const engines = arr(o.engines), prompts = arr(o.prompts), sources = arr(o.trusted_sources), readiness = arr(o.readiness), referrals = arr(o.referrals), overviews = arr(o.overviews);
  const ov = rec(o.overall), os = rec(o.overview_summary);
  const [stage, setStage] = React.useState("all");
  const measured = engines.filter((e) => (n(e.runs) ?? 0) > 0);
  const has = o.has_data === true;
  // prompt × engine matrix of mention rates
  const cols = measured.filter((e) => prompts.some((p) => p.engine === e.engine));
  const stages = [...new Set(prompts.map((p) => s(p.stage)).filter(Boolean))];
  const rows = [...new Map(prompts.filter((p) => stage === "all" || p.stage === stage).map((p) => [s(p.prompt), p])).values()];
  const cell = (prompt: string, engine: string) => prompts.find((p) => p.prompt === prompt && p.engine === engine);
  const refTotal = referrals.reduce((a, r) => a + (n(r.sessions) ?? 0), 0);
  const clusters = arr(o.sov_by_cluster).filter((c) => n(c.brand_sov) != null);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-5">
        <Kpi icon={MessagesSquare} label="Brand named in" value={share(ov.mention_rate, 1)} sub={has ? `of ${num(ov.runs)} runs · ${num(ov.prompts)} questions` : "not measured"} color="var(--c1)" />
        <Kpi icon={Link2} label="Cited with a link" value={share(ov.citation_rate, 1)} sub={has ? `of ${num(ov.runs)} runs` : "not measured"} color="var(--c3)" />
        <Kpi icon={Radar} label="AI share of voice" value={share(ov.sov, 1)} sub="vs the competitors named" color="var(--c2)" />
        <Kpi icon={Sparkles} label="AI Overviews citing the brand" value={n(os.with_overview) ? `${num(os.brand_cited)} / ${num(os.with_overview)}` : "—"} sub={n(os.keywords_checked) ? `${num(os.keywords_checked)} target keywords checked` : "results pages not read"} color="var(--c4)" />
        <Kpi icon={MousePointerClick} label="AI referral sessions" value={referrals.length ? num(refTotal) : "—"} sub="GA4, last 90 days" color="var(--c5)" />
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">{has ? <BasisBadge basis={o.basis} /> : <Badge variant="muted">Visibility not measured</Badge>}<span>AI answers vary between runs, so every figure is a rate over the number of runs shown — never a single yes / no.</span></div>
      <NarrativeCard o={o} color="var(--c1)" />
      <Section title="By engine" description="Rates with the number of runs behind them, and the 95% interval for “named in”." icon={Bot} color="var(--c1)">
        <Scroll><Table>
          <THead><TR><TH>Engine</TH><TH className="text-right">Questions</TH><TH className="text-right">Runs</TH><TH>Named in</TH><TH className="text-right">95% interval</TH><TH className="text-right">Cited in</TH><TH className="text-right">Share of voice</TH></TR></THead>
          <TBody>{engines.map((e) => {
            const r = n(e.runs) ?? 0, m = n(e.mention_rate), ci = Array.isArray(e.mention_ci) ? (e.mention_ci as number[]) : null;
            return (
              <TR key={s(e.engine)} className={cn(!r && "text-muted-foreground")}>
                <TD className="font-medium">{s(e.label) || s(e.engine)}{s(e.note) && <span className="block max-w-xs text-[11px] font-normal text-muted-foreground">{s(e.note)}</span>}</TD>
                <TD className="text-right tabular">{r ? num(e.prompts) : "—"}</TD>
                <TD className="text-right tabular">{r ? num(r) : <Badge variant="muted">not measured</Badge>}</TD>
                <TD className="min-w-[140px]">{m == null ? "—" : <div className="flex items-center gap-2"><div className="h-2 flex-1 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-[var(--c1)]" style={{ width: `${Math.max(2, m * 100)}%` }} /></div><span className="w-12 text-right font-semibold tabular">{share(m, 1)}</span></div>}</TD>
                <TD className="text-right text-xs tabular">{ci ? `${share(ci[0])}–${share(ci[1])}` : "—"}</TD>
                <TD className="text-right tabular">{share(e.citation_rate, 1)}</TD>
                <TD className="text-right tabular">{share(e.sov, 1)}</TD>
              </TR>
            );
          })}</TBody>
        </Table></Scroll>
      </Section>
      {has && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Section title="AI share of voice by cluster" description="The brand's namings as a share of all brand and competitor namings." icon={Radar} color="var(--c2)">
            <BarList unit="%" color="var(--c2)" items={[...clusters].sort((a, b) => (n(b.brand_sov) ?? 0) - (n(a.brand_sov) ?? 0)).map((c) => ({ label: s(c.cluster), value: (n(c.brand_sov) ?? 0) * 100, sub: `${num(c.runs)} runs · leader: ${s(c.leader)}` }))} />
          </Section>
          <Section title="Who the engines name" description="Share of runs in which each name appears." icon={BotMessageSquare} color="var(--c6)">
            <BarList unit="%" color="var(--c6)" items={[{ label: "The brand", value: (n(ov.mention_rate) ?? 0) * 100, sub: `${num(ov.runs)} runs` }, ...arr(o.competitor_mentions).map((c) => ({ label: s(c.name), value: (n(c.mention_rate) ?? 0) * 100, sub: `${num(c.runs_named)} runs` }))].sort((a, b) => b.value - a.value)} />
          </Section>
        </div>
      )}
      {rows.length > 0 && cols.length > 0 && (
        <Section title="Question by engine" description="Share of runs in which the brand is named. Hover a cell for the runs, the citation rate and who else is named." icon={MessagesSquare} color="var(--c3)"
          right={<select value={stage} onChange={(e) => setStage(e.target.value)} className="rounded-lg border bg-card px-2 py-1 text-xs font-semibold"><option value="all">All stages</option>{stages.map((x) => <option key={x} value={x}>{x}</option>)}</select>}>
          <Scroll className="max-h-[480px] overflow-y-auto">
            <table className="w-full border-separate border-spacing-1 text-xs">
              <thead><tr><th className="sticky left-0 bg-card text-left font-semibold text-muted-foreground">Question</th>{cols.map((e) => <th key={s(e.engine)} className="px-1 font-semibold text-muted-foreground">{s(e.label)}</th>)}</tr></thead>
              <tbody>{rows.map((p) => (
                <tr key={s(p.prompt)}>
                  <td className="sticky left-0 min-w-[220px] max-w-[340px] bg-card pr-2 align-middle"><span className="line-clamp-2 font-medium">{s(p.prompt)}</span><span className="text-[10px] uppercase tracking-wide text-muted-foreground">{s(p.stage)}{s(p.cluster) ? ` · ${s(p.cluster)}` : ""}</span></td>
                  {cols.map((e) => {
                    const c = cell(s(p.prompt), s(e.engine)), m = c ? n(c.mention_rate) : null;
                    return <td key={s(e.engine)} title={c ? `${num(c.runs)} runs · named ${share(c.mention_rate)} · cited ${share(c.citation_rate)}${arr(c.competitors).length || Array.isArray(c.competitors) ? ` · also named: ${(c.competitors as unknown[]).map(String).join(", ")}` : ""}` : "not asked"} className={cn("min-w-[64px] rounded-lg px-1 py-2 text-center font-semibold tabular", tone(m))}>{m == null ? "—" : share(m)}{c && <span className="block text-[9px] font-normal opacity-70">{num(c.runs)} runs</span>}</td>;
                  })}
                </tr>
              ))}</tbody>
            </table>
          </Scroll>
          <p className="mt-2 text-xs text-muted-foreground">{s(o.accuracy_note)}</p>
        </Section>
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Sources the engines trust" description="Domains the engines cite for these questions, and whether the brand's backlink profile shows a link from them." icon={Quote} color="var(--c4)">
          {sources.length ? (
            <Scroll className="max-h-80 overflow-y-auto"><Table>
              <THead><TR><TH>Source</TH><TH className="text-right">Cited in runs</TH><TH className="text-right">Share</TH><TH>Brand present</TH></TR></THead>
              <TBody>{sources.slice(0, 25).map((x) => <TR key={s(x.domain)}><TD className="font-medium">{s(x.domain)}{x.kind === "competitor" && <Badge variant="outline" className="ml-1.5">competitor</Badge>}</TD><TD className="text-right tabular">{num(x.citations)}</TD><TD className="text-right tabular">{share(x.share_of_runs)}</TD>
                <TD>{x.brand_present === true ? <Badge variant="success">Yes</Badge> : x.brand_present === false ? <Badge variant="danger">Absent</Badge> : <Badge variant="muted">Not checked</Badge>}</TD></TR>)}</TBody>
            </Table></Scroll>
          ) : <Empty>No engine answer was read, so the sources they rely on are not known.</Empty>}
        </Section>
        <Section title="Readiness" description="Whether AI engines can read, quote and recognise the brand's own pages." icon={Compass} color="var(--c5)">
          <ul className="space-y-2">{readiness.map((r) => <li key={s(r.check)} className="flex gap-2.5 text-[13px]">{r.status === "pass" ? <CircleCheck className="mt-0.5 size-4 shrink-0 text-emerald-500" /> : r.status === "fail" ? <CircleX className="mt-0.5 size-4 shrink-0 text-rose-500" /> : <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-500" />}<span><b>{s(r.check)}</b> <StatusBadge status={n(r.value) == null && r.status === "warn" ? "not verified" : r.status} /><span className="block text-muted-foreground">{s(r.note)}</span></span></li>)}</ul>
          {arr(o.crawlers).length > 0 && <div className="mt-3 flex flex-wrap gap-1.5">{arr(o.crawlers).map((b) => <span key={s(b.bot)} title={`${s(b.operator)} — ${s(b.purpose)}. ${s(b.rule)}`} className={cn("rounded-lg px-2 py-1 text-[11px] font-semibold", b.allowed === true ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300" : b.allowed === false ? "bg-rose-500/12 text-rose-700 dark:text-rose-300" : "bg-muted text-muted-foreground")}>{s(b.bot)} {b.allowed === true ? "allowed" : b.allowed === false ? "blocked" : "not read"}</span>)}</div>}
        </Section>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="AI Overviews on the target keywords" description={n(os.keywords_checked) ? `${num(os.with_overview)} of ${num(os.keywords_checked)} keywords show an overview; the brand is a cited source on ${num(os.brand_cited)}. One results-page snapshot per keyword.` : "Not measured — no results pages are stored for the target keywords."} icon={Sparkles} color="var(--c4)">
          {overviews.filter((x) => x.has_overview === true).length ? (
            <Scroll className="max-h-72 overflow-y-auto"><Table>
              <THead><TR><TH>Keyword</TH><TH>Brand cited</TH><TH className="text-right">Impressions (90 d)</TH><TH className="text-right">Position</TH></TR></THead>
              <TBody>{overviews.filter((x) => x.has_overview === true).slice(0, 40).map((x) => <TR key={s(x.keyword)}><TD className="font-medium">{s(x.keyword)}</TD><TD>{x.brand_cited === true ? <Badge variant="success">Cited</Badge> : <Badge variant="danger">Not cited</Badge>}</TD><TD className="text-right tabular">{num(x.impressions_90d)}</TD><TD className="text-right tabular">{num(x.position, 1)}</TD></TR>)}</TBody>
            </Table></Scroll>
          ) : <Empty>{n(os.keywords_checked) ? "None of the keywords checked shows an AI Overview." : "No results pages are stored for the target keywords."}</Empty>}
        </Section>
        <Section title="Referrals from AI engines" description="GA4 sessions whose source is ChatGPT, Perplexity, Claude, Gemini or Copilot." icon={MousePointerClick} color="var(--c5)" right={referrals.length ? <BasisBadge basis="observed" /> : undefined}>
          {referrals.length ? <BarList color="var(--c5)" items={referrals.map((r) => ({ label: s(r.engine), value: n(r.sessions) ?? 0, sub: `${num(r.key_events)} key events · ${share(r.cvr, 1)} conversion` }))} /> : <Empty>No AI-engine referral session is recorded in GA4 for the last 90 days (or GA4 is not connected — see the coverage note).</Empty>}
          {arr(o.referrals_monthly).length > 1 && <Chart className="mt-3" spec={{ type: "area", data: arr(o.referrals_monthly).map((m) => ({ month: monthLabel(m.month), sessions: n(m.sessions) ?? 0 })), x: "month", series: [{ key: "sessions", label: "AI referral sessions", color: "var(--c5)" }], unit: "count", height: 150 }} />}
        </Section>
      </div>
      {arr(o.strategy).length > 0 && (
        <Section title="The scalable strategy" icon={Target} color="var(--c1)">
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{arr(o.strategy).map((x, i) => <div key={i} className="rounded-xl border p-3.5"><p className="flex items-center gap-2 text-sm font-semibold"><span className="grid size-6 place-items-center rounded-full text-[11px] font-bold text-white" style={{ background: `var(--c${(i % 8) + 1})` }}>{i + 1}</span>{s(x.pillar)}</p><p className="mt-1.5 text-[13px] leading-relaxed text-muted-foreground">{s(x.what)}</p><p className="mt-1.5 text-xs"><b>Measured by:</b> {s(x.measure)}</p></div>)}</div>
        </Section>
      )}
      {arr(o.targets_by_month).length > 0 && (
        <Section title="Targets by month" description={s(o.target_rule)} icon={Target} color="var(--c2)" right={<BasisBadge basis="assumed" />}>
          {arr(o.targets_by_month).some((t) => n(t.mention_rate_target) != null) && <Chart spec={{ type: "line", data: arr(o.targets_by_month).map((t) => ({ month: monthLabel(t.month), named: (n(t.mention_rate_target) ?? 0) * 100, cited: (n(t.citation_rate_target) ?? 0) * 100 })), x: "month", series: [{ key: "named", label: "Named in (target)" }, { key: "cited", label: "Cited in (target)", color: "var(--c3)" }], unit: "%", height: 200 }} />}
          <div className="mt-3 flex flex-wrap gap-2">{arr(o.targets_by_month).map((t) => <span key={s(t.month)} className="rounded-xl border px-3 py-2 text-xs"><b className="block">{monthLabel(t.month)}</b>{num(t.answer_pages_cumulative)} answer pages · {num(t.third_party_sources_cumulative)} sources</span>)}</div>
        </Section>
      )}
      <ActionsCard o={o} />
      <CoverageCard o={o} />
    </div>
  );
}
