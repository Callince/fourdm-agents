"use client";
import { ListOrdered, Ruler, Target } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Facts, Gaps, Grid, PointList, Section, arr, int, rec, str, strs, type AgentViewProps } from "./bits";

/** Objective: what the content must achieve, and the plan for each output. */
export default function ObjectiveView({ output }: AgentViewProps) {
  const o = rec(output);
  const items = arr(o.items);
  const extra = (i: Record<string, unknown>) => [str(i.platform), str(i.format), str(i.page), str(i.scheduled_date).slice(0, 10)].filter(Boolean);
  return (
    <div className="space-y-5">
      <Section title="Working objective" icon={Target} color="var(--m-builder)">
        {str(o.working_objective) ? <p className="text-sm leading-relaxed">{str(o.working_objective)}</p> : <p className="text-sm text-muted-foreground">Not available.</p>}
        <div className="mt-4">
          <Facts rows={[["Reader", o.reader], ["Purpose", o.purpose], ["Takeaway", o.takeaway], ["Measure of success", o.success_measure], ["Why now", o.why_this_content]]} />
        </div>
      </Section>
      {strs(o.angle_rules).length > 0 && <Section title="Rules for every output" icon={Ruler} color="var(--c1)"><PointList items={strs(o.angle_rules)} color="var(--c1)" /></Section>}
      <Section title={`The ${items.length} output${items.length === 1 ? "" : "s"}`} icon={ListOrdered} color="var(--c6)" description="Each output has its own subject and its own way in, so no two say the same thing.">
        <Grid head={["#", "Output", "Topic", "Angle"]} right={[0]} wide={[2, 3]} empty="No output was planned."
          rows={items.map((i) => [
            int(i.idx),
            <div key="l" className="min-w-[8rem]"><p className="font-medium">{str(i.label)}</p>{extra(i).length > 0 && <div className="mt-1 flex flex-wrap gap-1">{extra(i).map((x) => <Badge key={x} variant="muted">{x}</Badge>)}</div>}</div>,
            <div key="t"><p>{str(i.topic)}</p>{str(i.reader_question) && <p className="mt-1 text-xs text-muted-foreground">Answers: {str(i.reader_question)}</p>}</div>,
            str(i.angle),
          ])} />
      </Section>
      <Gaps gaps={o.gaps} />
    </div>
  );
}
