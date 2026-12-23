"use client";
import Link from "next/link";
import { ArrowRight, FileText, Gauge, PenLine, Repeat2, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { HUMAN_PASS, SIMILARITY_LIMIT, scoreColor } from "@/lib/content";
import { Chips, Grid, Kpi, Section, arr, dec, int, num, rec, str, strs, withCampaign, type AgentViewProps } from "./bits";

const TITLE: Record<string, string> = { writer: "Outputs written", social: "Posts written", copywriter: "Copy sets written" };
const Score = ({ v }: { v: unknown }) => (num(v) == null ? <span className="text-muted-foreground">n/a</span> : <span className="font-semibold tabular" style={{ color: scoreColor(num(v)) }}>{dec(v, 0)}</span>);

/** The three writing agents share one view: what was written, measured as a first draft. */
export default function WriterView({ agent, output, campaignId }: AgentViewProps) {
  const o = rec(output);
  const outs = arr(o.outputs), max = rec(rec(o.similarity).max), rebuilt = Array.isArray(o.rebuilt) ? o.rebuilt.map(num).filter((x): x is number => x != null) : [];
  const gates = outs.map((x) => num(x.gate)).filter((x): x is number => x != null);
  const avg = gates.length ? gates.reduce((t, x) => t + x, 0) / gates.length : null;
  const copy = agent === "copywriter";
  const teams = outs.filter((x) => arr(x.team).length > 0);
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi icon={PenLine} label={copy ? "Copy sets" : "Outputs"} value={int(outs.length)} sub={num(o.word_target) != null ? `about ${int(o.word_target)} words each` : "drafted"} color="var(--m-builder)" />
        <Kpi icon={Gauge} label="First-draft gate" value={avg == null ? "—" : dec(avg, 0)} sub={`average, before Human Pro · pass mark ${HUMAN_PASS}`} color="var(--c5)" />
        <Kpi icon={Repeat2} label="Rebuilt" value={int(rebuilt.length)} sub="for reading too much like another output" color="var(--c4)" />
        <Kpi icon={FileText} label="Closest pair" value={num(max.combined) != null ? dec(max.combined, 2) : "—"} sub={num(max.combined) != null ? `#${str(max.a)} and #${str(max.b)} · limit ${SIMILARITY_LIMIT}` : "similarity, with two or more outputs"} color="var(--c1)" />
      </div>

      <Section title={TITLE[agent] ?? "Outputs written"} icon={PenLine} color="var(--m-builder)" description="These are first drafts. Human Pro, the grammar check and the final score run on them next."
        right={<Button asChild variant="outline" size="sm"><Link href={withCampaign("/score", campaignId)}>Read the outputs <ArrowRight /></Link></Button>}>
        <Grid right={[0, 3, 4, 5, 6]} wide={[2, 7]} empty="Nothing was written."
          head={copy ? ["#", "Output", "Title", "Words", "Gate", "", "", "Left for Human Pro"] : ["#", "Output", "Title", "Words", "Gate", "Keywords", "Revisions", "Built as"]}
          rows={outs.map((x) => {
            const c = rec(x.construction), problems = strs(x.problems);
            return [
              int(x.idx),
              <div key="l" className="min-w-[7rem]"><span className="font-medium">{str(x.label)}</span>{rebuilt.includes(num(x.idx) ?? -1) && <Badge variant="warning" className="ml-1.5">rebuilt</Badge>}</div>,
              str(x.title), int(x.words), <Score key="g" v={x.gate} />,
              copy ? "" : <Score key="k" v={x.keywords} />, copy ? "" : int(x.revisions),
              <div key="c" className="text-xs text-muted-foreground">
                {str(c.opening) && <p><b className="text-foreground">Opens:</b> {str(c.opening)}</p>}
                {str(c.structure) && <p><b className="text-foreground">Structure:</b> {str(c.structure)}</p>}
                {problems.length > 0 && <p className="mt-1">{problems.length} point{problems.length === 1 ? "" : "s"} left for Human Pro: {problems.slice(0, 2).join(" ")}</p>}
                {!str(c.opening) && !str(c.structure) && !problems.length && "—"}
              </div>,
            ];
          })} />
        {rebuilt.length > 0 && <p className="mt-3 text-xs text-muted-foreground">{rebuilt.length === 1 ? `Output #${rebuilt[0]} was` : `Outputs ${rebuilt.map((r) => `#${r}`).join(", ")} were`} written a second time from scratch because the first draft scored over {SIMILARITY_LIMIT} on similarity with another output.</p>}
      </Section>

      {copy && teams.length > 0 && (
        <Section title="The team's pitches" icon={Users} color="var(--c2)" description="Each set began as pitches from up to three models; the creative director chose and finished.">
          <Grid head={["#", "Set", "Pitches"]} right={[0]} wide={[2]}
            rows={teams.map((x) => [int(x.idx), <span key="t" className="font-medium">{str(x.title) || str(x.label)}</span>,
              <div key="p" className="space-y-1.5">{arr(x.team).map((t, i) => <p key={i} className="text-xs"><Badge variant="info">{str(t.seat) || "Writer"}</Badge> <span className="tabular">{int(t.lines)} lines</span>{str(t.territory) && <span className="text-muted-foreground"> · {str(t.territory)}</span>}</p>)}</div>])} />
        </Section>
      )}
      {copy && outs.length > 0 && teams.length === 0 && <Chips items={["No team model answered, so the creative director wrote every set alone."]} variant="warning" />}
    </div>
  );
}
