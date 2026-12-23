"use client";
import { CheckCircle2, SearchCheck, SpellCheck, UserRound, Wrench } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Gaps, Grid, Kpi, Section, arr, int, isRec, num, rec, str, type AgentViewProps } from "./bits";

/** Grammar & spelling: what the tools raised and what became of it. */
export default function GrammarView({ output }: AgentViewProps) {
  const o = rec(output);
  const outs = arr(o.outputs);
  const tools = Object.entries(rec(o.tools)).filter(([, v]) => isRec(v)) as [string, Record<string, unknown>][];
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi icon={SearchCheck} label="Issues found" value={int(o.found)} sub={`across ${outs.length} output${outs.length === 1 ? "" : "s"}`} color="var(--c6)" />
        <Kpi icon={CheckCircle2} label="Fixed" value={int(o.fixed)} sub="with the smallest possible edit" color="var(--c5)" />
        <Kpi icon={UserRound} label="Left" value={int(o.remaining)} sub="for a person to decide" color="var(--c4)" />
        <Kpi icon={SpellCheck} label="Language" value={<span className="text-lg">{str(o.language) || "—"}</span>} sub="spelling variant checked" color="var(--c1)" />
      </div>

      <Section title="Output by output" icon={SpellCheck} color="var(--m-builder)" description="The issues left are listed per output on the Content score page.">
        <Grid head={["#", "Output", "Found", "Fixed", "Of which by the model", "Left"]} right={[0, 2, 3, 4, 5]} empty="No output was checked."
          rows={outs.map((x) => [int(x.idx), <span key="l" className="font-medium">{str(x.label)}{x.checked === false && <Badge variant="danger" className="ml-1.5">could not be checked</Badge>}</span>, int(x.found), int(x.fixed), int(x.model_fixed), int(x.remaining)])} />
        <p className="mt-3 text-xs text-muted-foreground">No checker can promise that nothing was missed. What it shows is every issue it raised and what became of it.</p>
      </Section>

      {tools.length > 0 && (
        <Section title="Tools" icon={Wrench} color="var(--c3)">
          <Grid head={["Tool", "Outputs checked", "Could not check", "Note"]} right={[1, 2]} wide={[3]}
            rows={tools.map(([k, v]) => [<span key="k" className="font-medium">{k}</span>, int(v.ok), num(v.fail) ? <Badge key="f" variant="warning">{int(v.fail)}</Badge> : "0", <span key="n" className="text-xs text-muted-foreground">{str(v.note)}</span>])} />
        </Section>
      )}
      <Gaps gaps={o.gaps} />
    </div>
  );
}
