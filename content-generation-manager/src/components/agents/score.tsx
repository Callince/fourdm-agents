"use client";
import Link from "next/link";
import { ArrowRight, Copy, Gauge, ShieldCheck, Sigma, UserCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { HUMAN_PASS, SCORE_PARTS, SIMILARITY_LIMIT, scoreColor } from "@/lib/content";
import { Grid, Kpi, PointList, Section, arr, dec, int, num, rec, str, strs, withCampaign, type AgentViewProps } from "./bits";

const Score = ({ v, bold }: { v: unknown; bold?: boolean }) => (num(v) == null ? <span className="text-muted-foreground">n/a</span> : <span className={bold ? "font-display text-base font-bold tabular" : "font-semibold tabular"} style={{ color: scoreColor(num(v)) }}>{dec(v, 0)}</span>);

/** Final gate & content score: every output, part by part. */
export default function ScoreView({ output, campaignId }: AgentViewProps) {
  const o = rec(output);
  const sum = rec(o.summary), outs = arr(o.outputs), max = rec(rec(o.similarity).max), weights = rec(o.weights);
  const label = (idx: unknown) => str(outs.find((x) => num(x.idx) === num(idx))?.label) || `#${str(idx)}`;
  const pass = num(o.threshold) ?? HUMAN_PASS, limit = num(o.similarity_limit) ?? SIMILARITY_LIMIT;
  const held = outs.filter((x) => x.pass !== true);
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi icon={ShieldCheck} label="Passed the gate" value={`${int(sum.passed)} of ${int(sum.outputs ?? outs.length)}`} sub={num(sum.failed) ? `${int(sum.failed)} held` : "none held"} color="var(--c5)" />
        <Kpi icon={Gauge} label="Average score" value={num(sum.average) != null ? dec(sum.average, 0) : "—"} sub="weighted over the parts that apply" color="var(--m-builder)" />
        <Kpi icon={UserCheck} label="Average human score" value={num(sum.human_average) != null ? dec(sum.human_average, 0) : "—"} sub={`pass mark ${pass}`} color="var(--c1)" />
        <Kpi icon={Copy} label="Closest pair" value={num(max.combined) != null ? dec(max.combined, 2) : "—"} sub={num(max.combined) != null ? `${label(max.a)} and ${label(max.b)} · limit ${limit}` : "similarity, with two or more outputs"} color={num(max.combined) != null && num(max.combined)! > limit ? "var(--c7)" : "var(--c3)"} />
      </div>

      <Section title="Score per output" icon={Gauge} color="var(--m-builder)" description="Every part is computed in code from the text. No model gives or adjusts a score."
        right={<Button asChild variant="outline" size="sm"><Link href={withCampaign("/score", campaignId)}>Open the content score <ArrowRight /></Link></Button>}>
        <Grid head={["#", "Output", "Overall", ...SCORE_PARTS.map((p) => p.label), "Gate"]} right={[0, 2, ...SCORE_PARTS.map((_, i) => i + 3)]} empty="No output was scored."
          rows={outs.map((x) => { const parts = rec(x.parts); return [int(x.idx), <div key="l" className="min-w-[7rem]"><p className="font-medium">{str(x.label)}</p>{num(x.words) != null && <p className="text-xs text-muted-foreground tabular">{int(x.words)} words</p>}</div>, <Score key="o" v={x.overall} bold />, ...SCORE_PARTS.map((p) => <Score key={p.key} v={parts[p.key]} />), x.pass === true ? <Badge key="g" variant="success">passed</Badge> : <Badge key="g" variant="danger">held</Badge>]; })} />
      </Section>

      {held.length > 0 && (
        <Section title="Held at the gate" icon={ShieldCheck} color="var(--c7)">
          <PointList color="var(--c7)" items={held.map((x) => `${str(x.label) || `#${str(x.idx)}`}: ${strs(x.fail_reasons).join("; ") || "below the pass mark"}`)} />
        </Section>
      )}

      <Section title="How the score is made" icon={Sigma} color="var(--c6)" description="A part that does not apply to this kind of content is left out and the weights are rescaled.">
        <Grid head={["Part", "Weight", "What it measures"]} right={[1]} wide={[2]}
          rows={SCORE_PARTS.map((p) => [<span key="l" className="whitespace-nowrap font-medium">{p.label}</span>, `${Math.round((num(weights[p.key]) ?? p.weight) * 100)}%`, <span key="w" className="text-xs text-muted-foreground">{p.what}</span>])} />
        <p className="mt-3 text-xs text-muted-foreground">An output passes when its human score is {pass} or above, no blocking tell is left and it is no more than {limit} similar to any other output. Similarity compares text, structure and opening for every pair.</p>
      </Section>
    </div>
  );
}
