"use client";
import { AlertTriangle, FileSpreadsheet, Gauge, KeyRound, ListOrdered, MapPin, PenLine } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Chips, Gaps, Grid, Kpi, Section, arr, dec, int, num, rec, str, strs, type AgentViewProps, type Rec } from "./bits";

const GROUPS: { key: string; label: string; color: string }[] = [
  { key: "primary", label: "Primary", color: "var(--c1)" },
  { key: "secondary", label: "Secondary", color: "var(--c6)" },
  { key: "long_tail", label: "Long tail", color: "var(--c3)" },
];
const ISSUE: Record<string, string> = { ungrammatical: "ungrammatical as typed", near_duplicate: "near duplicate", double_wording: "double wording", brand_conflict: "conflicts with the brand", too_long: "too long" };

/** Keyword analyser: the groups, the density and the places, with nothing forced. */
export default function KeywordsView({ output }: AgentViewProps) {
  const o = rec(output);
  const extract = rec(o.extract), plan = rec(o.plan), groups = rec(plan.groups), counts = rec(plan.counts), density = rec(plan.density), dp = rec(density.primary);
  const docs = arr(extract.documents), risks = arr(plan.risks), natural = arr(o.natural), alloc = arr(plan.allocation), placements = arr(plan.placements);
  const total = num(counts.total) ?? 0;
  const range = (a: unknown, b: unknown, d = 0) => (num(a) == null && num(b) == null ? "—" : `${dec(a, d)}–${dec(b, d)}`);
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi icon={KeyRound} label="Keywords" value={int(total)} sub={str(plan.basis) ? `grouped by: ${str(plan.basis)}` : "understood from the files and the brief"} color="var(--m-builder)" />
        <Kpi icon={KeyRound} label="Primary" value={int(counts.primary)} sub="lead an output" color="var(--c1)" />
        <Kpi icon={KeyRound} label="Secondary" value={int(counts.secondary)} sub="support the primary" color="var(--c6)" />
        <Kpi icon={KeyRound} label="Long tail" value={int(counts.long_tail)} sub={num(o.gsc_queries) ? `${int(o.gsc_queries)} Search Console queries matched` : "used once each"} color="var(--c3)" />
      </div>

      {docs.length > 0 && (
        <Section title="Files understood" icon={FileSpreadsheet} color="var(--c5)">
          <Grid head={["File", "Understood as", "Keywords found", "Note"]} right={[2]} wide={[3]}
            rows={docs.map((d) => [<span key="f" className="break-all font-medium">{str(d.filename)}</span>, <Badge key="u" variant={str(d.understood_as) === "empty" ? "danger" : "info"}>{str(d.understood_as) || "—"}</Badge>, int(d.keywords_found), <span key="n" className="text-xs text-muted-foreground">{str(d.note)}</span>])} />
        </Section>
      )}

      {total > 0 && (
        <div className="grid gap-5 xl:grid-cols-3">
          {GROUPS.map((g) => (
            <Section key={g.key} title={g.label} icon={KeyRound} color={g.color} description={`${arr(groups[g.key]).length} keyword${arr(groups[g.key]).length === 1 ? "" : "s"}`}>
              <Grid head={["Keyword", "Volume", "Why here"]} right={[1]} cap={10} empty="None in this group."
                rows={arr(groups[g.key]).map((k) => [<span key="k" className="font-medium">{str(k.keyword)}</span>, int(k.volume), <span key="b" className="text-xs text-muted-foreground">{str(k.basis)}</span>])} />
            </Section>
          ))}
        </div>
      )}

      {total > 0 && (
        <div className="grid gap-5 lg:grid-cols-5">
          <Section className="lg:col-span-2" title="Density for one output" icon={Gauge} color="var(--c4)" description={num(o.word_count) != null ? `For ${int(o.word_count)} words.` : undefined}>
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="rounded-xl border p-3"><p className="text-muted-foreground">Primary keyword</p><p className="mt-1 font-display text-xl font-bold tabular">{range(dp.uses_min, dp.uses_max)}</p><p className="text-muted-foreground">uses · {range(dp.pct_min, dp.pct_max, 2)}% of words</p></div>
              <div className="rounded-xl border p-3"><p className="text-muted-foreground">All keywords together</p><p className="mt-1 font-display text-xl font-bold tabular">{num(density.all_keywords_pct_max) != null ? `≤ ${dec(density.all_keywords_pct_max)}%` : "—"}</p><p className="text-muted-foreground">of the words</p></div>
            </div>
            {str(density.basis) && <p className="mt-3 text-xs leading-relaxed text-muted-foreground">{str(density.basis)}</p>}
          </Section>
          <Section className="lg:col-span-3" title="Where keywords go" icon={MapPin} color="var(--c6)">
            <Grid head={["Place", "Groups", "Rule"]} wide={[2]} empty="No placement applies to this kind of content."
              rows={placements.map((p) => [<span key="p" className="whitespace-nowrap font-medium capitalize">{str(p.place).replace(/_/g, " ")}</span>, <div key="g" className="flex flex-wrap gap-1">{strs(p.groups).map((x) => <Badge key={x} variant="muted">{x.replace(/_/g, " ")}</Badge>)}</div>, <span key="r" className="text-xs text-muted-foreground">{str(p.rule)}</span>])} />
          </Section>
        </div>
      )}

      {natural.length > 0 && (
        <Section title="Natural forms" icon={PenLine} color="var(--c5)" description="How a writer says an awkward keyword in a real sentence, so nothing is forced.">
          <Grid head={["Keyword", "Write it as", "Best place"]} wide={[1]} cap={12}
            rows={natural.map((n) => [<span key="k" className="font-medium">{str(n.keyword)}</span>, n.skip === true ? <span key="s"><Badge variant="warning">skip</Badge> <span className="text-xs text-muted-foreground">{str(n.why_skip)}</span></span> : strs(n.forms).join(" · "), str(n.best_place)])} />
          {str(o.note) && <p className="mt-3 text-sm leading-relaxed text-muted-foreground">{str(o.note)}</p>}
        </Section>
      )}

      {risks.length > 0 && (
        <Section title="Risks flagged in code" icon={AlertTriangle} color="var(--c7)">
          <Grid head={["Keyword", "Issue", "Note", "Code-written forms"]} wide={[2, 3]} cap={10}
            rows={risks.map((r: Rec) => [<span key="k" className="font-medium">{str(r.keyword)}</span>, <Badge key="i" variant="warning">{ISSUE[str(r.issue)] ?? (str(r.issue) || "—")}</Badge>, <span key="n" className="text-xs text-muted-foreground">{str(r.note)}</span>, strs(r.natural_forms).join(" · ")])} />
        </Section>
      )}

      {alloc.length > 0 && total > 0 && (
        <Section title="Keywords per output" icon={ListOrdered} color="var(--c1)" description="Each output leads with a different primary where the list allows.">
          <Grid head={["#", "Primary", "Secondary", "Long tail"]} right={[0]} wide={[2, 3]} cap={12}
            rows={alloc.map((a) => [int(a.idx), str(a.primary) ? <span key="p" className="font-medium">{str(a.primary)}</span> : "none", <Chips key="s" items={strs(a.secondary)} cap={6} empty="—" />, <Chips key="l" items={strs(a.long_tail)} cap={6} empty="—" />])} />
        </Section>
      )}
      <Gaps gaps={o.gaps} />
    </div>
  );
}
