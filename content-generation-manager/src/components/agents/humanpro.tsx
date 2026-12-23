"use client";
import { Ban, GraduationCap, ShieldCheck, TrendingUp, UserCheck, XCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { HUMAN_PASS, scoreColor } from "@/lib/content";
import { Chips, Grid, Kpi, PointList, Section, arr, dec, int, num, rec, str, strs, type AgentViewProps } from "./bits";

const Score = ({ v }: { v: unknown }) => (num(v) == null ? <span className="text-muted-foreground">—</span> : <span className="font-semibold tabular" style={{ color: scoreColor(num(v)) }}>{dec(v, 0)}</span>);
const RULES: [string, string][] = [["constructions", "Sentence constructions flagged"], ["rhythm_rules", "Rhythm"], ["structure_rules", "Structure"], ["platform_rules", "Platform"]];

/** Human Pro: the AI check gate, round by round, and how the gate works. */
export default function HumanProView({ output }: AgentViewProps) {
  const o = rec(output);
  const outs = arr(o.outputs), rules = rec(o.rules), why = arr(rules.why_ai_is_predictable);
  const pass = num(o.threshold) ?? HUMAN_PASS;
  const noModel = outs.length > 0 && outs.every((x) => x.noModel === true);
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi icon={ShieldCheck} label="Passed" value={`${int(o.passed)} of ${outs.length}`} sub={`at ${pass} or above`} color="var(--c5)" />
        <Kpi icon={XCircle} label="Not passed" value={int(o.failed)} sub={num(o.max_rounds) != null ? `after up to ${int(o.max_rounds)} rewrite rounds` : "after the rewrite rounds"} color="var(--c7)" />
        <Kpi icon={TrendingUp} label="Average before" value={num(o.average_before) != null ? dec(o.average_before, 0) : "—"} sub="first drafts" color="var(--c4)" />
        <Kpi icon={TrendingUp} label="Average after" value={num(o.average_after) != null ? dec(o.average_after, 0) : "—"} sub="after Human Pro" color="var(--c1)" />
      </div>

      <p className="rounded-2xl border bg-muted/40 p-4 text-sm leading-relaxed text-muted-foreground">
        The score is this app&apos;s own measure, computed in code from the patterns below. It is not a guarantee about any third-party AI detector: those tools use their own models and disagree with each other.
        {noModel && <b className="text-foreground"> No rewriting model was available, so the drafts were measured but not rewritten.</b>}
      </p>

      <Section title="Output by output" icon={UserCheck} color="var(--m-builder)" description="Each round measures the text in code, then rewrites only the flagged passages. A rewrite is kept only when it scores higher, holds the length and keeps the planned keywords.">
        <Grid head={["#", "Output", "Before", "After", "Gate", "Rounds", "Second opinion", "Still flagged"]} right={[0, 2, 3]} wide={[5]} empty="No output was checked."
          rows={outs.map((x) => [
            int(x.idx), <div key="l" className="min-w-[7rem]"><p className="font-medium">{str(x.label)}</p>{str(x.title) && <p className="text-xs text-muted-foreground">{str(x.title)}</p>}</div>,
            <Score key="f" v={x.first} />, <Score key="a" v={x.final} />,
            x.pass === true ? <Badge key="g" variant="success">passed</Badge> : <Badge key="g" variant="danger">not passed</Badge>,
            <ol key="r" className="space-y-1 text-xs">
              {arr(x.rounds).map((r, i) => <li key={i}><span className="font-semibold tabular">Round {str(r.round) || i + 1}</span> <span className="text-muted-foreground">· score {num(r.score) ?? "n/a"} · {int(r.hits)} tell{num(r.hits) === 1 ? "" : "s"}{num(r.blocking) ? `, ${int(r.blocking)} blocking` : ""}{num(r.reader) ? ` · ${int(r.reader)} passage${num(r.reader) === 1 ? "" : "s"} from the reader` : ""}</span><br />{str(r.action)}</li>)}
              {arr(x.rounds).length === 0 && <li className="text-muted-foreground">—</li>}
            </ol>,
            str(x.judge) ? <Badge key="j" variant={/^(human|mostly human)$/i.test(str(x.judge)) ? "success" : "warning"}>{str(x.judge)}</Badge> : <span key="j" className="text-muted-foreground">—</span>,
            <Chips key="c" items={strs(x.left)} cap={4} variant="warning" empty="—" />,
          ])} />
        <p className="mt-3 text-xs text-muted-foreground">The second opinion is another model&apos;s reading of the final text. It is recorded beside the code score and never used in place of it.</p>
      </Section>

      {why.length > 0 && (
        <Section title="How the gate works — why machine text is predictable" icon={GraduationCap} color="var(--c1)" description="The patterns the gate looks for, why a language model produces each, and what a person writes instead.">
          <Grid head={["Pattern", "Why a model writes it", "What a person writes instead"]} wide={[0, 1, 2]}
            rows={why.map((w) => [<span key="p" className="font-medium">{str(w.pattern)}</span>, <span key="w" className="text-muted-foreground">{str(w.why)}</span>, str(w.instead)])} />
        </Section>
      )}

      <div className="grid gap-5 lg:grid-cols-2">
        <Section title="Never use" icon={Ban} color="var(--c7)" description="Words and phrases that block the gate."><Chips items={strs(rules.never_use)} cap={40} variant="danger" empty="No list was supplied." /></Section>
        <Section title="Avoid" icon={Ban} color="var(--c4)" description="Words that lower the score when they pile up."><Chips items={strs(rules.avoid)} cap={40} variant="warning" empty="No list was supplied." /></Section>
      </div>

      {RULES.some(([k]) => strs(rules[k]).length > 0) && (
        <div className="grid gap-5 lg:grid-cols-2">
          {RULES.filter(([k]) => strs(rules[k]).length > 0).map(([k, label]) => <Section key={k} title={label} color="var(--c6)"><PointList items={strs(rules[k])} color="var(--c6)" /></Section>)}
        </div>
      )}
    </div>
  );
}
