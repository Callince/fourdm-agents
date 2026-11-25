"use client";
import * as React from "react";
import { Bot, LayoutGrid, MousePointerClick, Shuffle, Sparkles, Telescope, Trophy } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Chart } from "@/components/ui/charts";
import { Input, Select } from "@/components/ui/form";
import { EmptyState } from "@/components/ui/states";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { compact, fmtInt } from "@/lib/utils";
import { Basis, Gaps, Kpi, Note, Pager, Section, arr, n, pathOf, posFmt, rec, s, share, strs, usePager } from "@/app/(app)/keywords/kit";

/** Agent 15 — SERP features and intent: the feature opportunity map per target keyword. */
export default function View({ output }: { output: Record<string, unknown>; campaignId: string }) {
  const ks = output.keywords;
  const keywords = React.useMemo(() => arr(ks), [ks]);
  const counts = arr(output.feature_counts), winnable = arr(output.winnable), totals = rec(output.totals), labels = rec(output.feature_labels), mism = arr(output.mismatches);
  const lab = (f: unknown) => s(labels[s(f)]) || s(f).replace(/_/g, " ");
  const [feature, setFeature] = React.useState("");
  const [q, setQ] = React.useState("");
  const rows = React.useMemo(() => keywords.filter((k) => (!feature || strs(k.features).includes(feature)) && (!q || s(k.keyword).includes(q.toLowerCase().trim()))).sort((a, b) => (n(b.volume) ?? 0) - (n(a.volume) ?? 0)), [keywords, feature, q]);
  const pager = usePager(rows, 20);
  const measured = n(output.measured) ?? 0;
  const plain = n(totals.est_clicks_plain), after = n(totals.est_clicks_after_features);

  if (!keywords.length) {
    return (
      <div className="space-y-4">
        <EmptyState icon={Telescope} title="No target keywords to read results pages for" body="The keyword-selection agent has not produced a portfolio and nothing is tracked yet." />
        <Gaps coverage={output.coverage} />
      </div>
    );
  }
  return (
    <div className="space-y-5">
      {!measured && <Note tone="warn">No results page is stored for the target keywords (this needs DataForSEO). Features, the rewarded page type and winnable features are shown as <b>not measured</b> — none are assumed from the wording of a keyword.</Note>}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi icon={Telescope} color="var(--c6)" label="Results pages read" value={<>{fmtInt(measured)}<span className="text-sm font-semibold text-muted-foreground"> / {fmtInt(keywords.length)}</span></>} sub="target keywords" />
        <Kpi icon={Bot} color="var(--c1)" label="AI overview" value={fmtInt(n(totals.ai_overview_keywords) ?? 0)} sub={`brand cited on ${fmtInt(n(totals.ai_overview_brand_cited) ?? 0)}`} />
        <Kpi icon={MousePointerClick} color="var(--c4)" label="Clicks left after features" value={plain && after != null ? share(after / plain, 0) : "—"} sub={plain && after != null ? `${compact(after)} of ${compact(plain)} est. clicks/mo at target` : "not enough data"} />
        <Kpi icon={Trophy} color="var(--c5)" label="Winnable features" value={fmtInt(n(output.winnable_total) ?? winnable.length)} sub={`${mism.length} intent mismatch${mism.length === 1 ? "" : "es"}`} />
      </div>

      {counts.length > 0 && (
        <Section title="Features on the target results pages" icon={LayoutGrid} color="var(--c3)" description="How many target keywords show each feature.">
          <Chart spec={{ type: "hbar", data: counts.map((c) => ({ label: lab(c.feature), keywords: n(c.keywords) ?? 0 })), x: "label", series: [{ key: "keywords", label: "Target keywords", color: "var(--c3)" }], height: Math.max(180, counts.length * 32) }} />
        </Section>
      )}

      <Section title="Feature opportunity map" icon={Sparkles} description="Per target keyword: features present, who holds them, the page type the results reward, and the share of the usual clicks left after features.">
        <div className="mb-3 grid gap-2 sm:grid-cols-2 lg:max-w-xl">
          <Input placeholder="Search keyword…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search keyword" />
          <Select value={feature} onChange={(e) => setFeature(e.target.value)} aria-label="Feature"><option value="">All features</option>{counts.map((c) => <option key={s(c.feature)} value={s(c.feature)}>{lab(c.feature)}</option>)}</Select>
        </div>
        <Table>
          <THead><TR><TH>Keyword</TH><TH>Intent</TH><TH>Rewarded page</TH><TH className="min-w-[220px]">Features</TH><TH className="text-right">Pos.</TH><TH className="text-right">Click opportunity</TH><TH className="text-right">Est. clicks at target</TH></TR></THead>
          <TBody>
            {pager.slice.map((k) => (
              <TR key={s(k.keyword)}>
                <TD><p className="font-semibold">{s(k.keyword)}</p><p className="text-[11px] text-muted-foreground">{s(k.cluster)}{n(k.volume) != null ? ` · ${compact(n(k.volume))} searches/mo (est.)` : ""}</p></TD>
                <TD className="text-xs">{s(k.intent)}</TD>
                <TD>{s(k.page_type) ? <Badge variant={k.mismatch === true ? "warning" : "outline"} title={k.mismatch === true ? `The brand's mapped page is a ${s(k.brand_page_type)} page` : undefined}>{s(k.page_type)}{n(k.page_type_share) != null ? ` · ${share(k.page_type_share, 0)}` : ""}</Badge> : <span className="text-xs text-muted-foreground">{s(k.source) === "not measured" ? "not measured" : "not clear from URLs"}</span>}</TD>
                <TD>
                  {s(k.source) === "not measured" ? <span className="text-xs text-muted-foreground">not measured</span> : strs(k.features).length ? <div className="flex flex-wrap gap-1">{strs(k.features).map((f) => <Badge key={f} variant={strs(k.brand_holds).includes(f) ? "success" : f === "ai_overview" ? "brand" : "muted"} title={strs(k.brand_holds).includes(f) ? "The brand holds this feature" : undefined}>{lab(f)}</Badge>)}</div> : <span className="text-xs text-muted-foreground">no features</span>}
                </TD>
                <TD className="text-right tabular">{posFmt(k.position)}</TD>
                <TD className="whitespace-nowrap text-right tabular" title={s(k.click_opportunity_note)}>{n(k.click_opportunity) != null ? <><b>{share(k.click_opportunity, 0)}</b> <Basis basis={k.basis} className="ml-1" /></> : "—"}</TD>
                <TD className="text-right tabular">{fmtInt(n(k.est_clicks_at_target))}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
        <Pager p={pager} />
        <p className="mt-2 text-xs text-muted-foreground">Click opportunity is <b>observed</b> where the brand ranks on the first page with enough Search Console impressions to compare its real click-through with the curve; otherwise it is built from stated assumed feature weights ({Object.entries(rec(output.assumed_feature_loss)).map(([f, v]) => `${lab(f)} −${Math.round((n(v) ?? 0) * 100)}%`).join(", ")}).</p>
      </Section>

      {winnable.length > 0 && (
        <Section title="Features the brand can win" icon={Trophy} color="var(--c5)" description="A feature on the results page that the brand does not hold and can reach from where it ranks — with the format, schema or media needed.">
          <Table>
            <THead><TR><TH>Keyword</TH><TH>Feature</TH><TH className="text-right">Brand pos.</TH><TH>Page</TH><TH className="min-w-[320px]">How</TH></TR></THead>
            <TBody>{winnable.slice(0, 20).map((w, i) => <TR key={i}><TD className="font-medium">{s(w.keyword)}</TD><TD><Badge variant="info">{lab(w.feature)}</Badge></TD><TD className="text-right tabular">{posFmt(w.position)}</TD><TD className="max-w-[180px] truncate text-xs" title={s(w.target_page)}>{pathOf(s(w.target_page)) || "—"}</TD><TD className="text-[13px] leading-snug">{s(w.how)}<span className="block text-[11px] text-muted-foreground">{s(w.why)}</span></TD></TR>)}</TBody>
          </Table>
        </Section>
      )}

      {(mism.length > 0 || strs(output.adjustments).length > 0) && (
        <Section title="Adjustments to the portfolio and the briefs" icon={Shuffle} color="var(--c4)">
          {mism.length > 0 && <div className="mb-3 flex flex-wrap gap-1.5">{mism.slice(0, 10).map((m) => <Badge key={s(m.keyword)} variant="warning">{s(m.keyword)}: results reward {s(m.rewarded)}, mapped page is {s(m.brand_page_type)}</Badge>)}</div>}
          <ul className="space-y-2 text-sm">{strs(output.adjustments).map((a, i) => <li key={i} className="flex gap-2.5"><span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-[var(--c4)] text-[10px] font-bold text-white tabular">{i + 1}</span>{a}</li>)}</ul>
        </Section>
      )}
      <Gaps coverage={output.coverage} />
    </div>
  );
}
