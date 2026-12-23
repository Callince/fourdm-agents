"use client";
import { Ban, Search, Sparkles, Swords, Trophy } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Chips, Ext, Gaps, Grid, PointList, Section, arr, dec, host, int, num, rec, str, strs, type AgentViewProps } from "./bits";

/** Competitive mapping: what already exists on each planned topic and what would beat it. */
export default function CompetitorsView({ output }: AgentViewProps) {
  const o = rec(output);
  const map = rec(o.map), coverage = arr(map.coverage), serp = arr(o.serp), saturation = arr(map.saturation);
  const briefs = new Map(arr(o.items).map((x) => [num(x.idx), x]));
  // An output with a brief but no mapped page still gets a row.
  const idxs = [...new Set([...coverage.map((c) => num(c.idx)), ...briefs.keys()])].filter((x): x is number => x != null).sort((a, b) => a - b);
  return (
    <div className="space-y-5">
      {str(o.summary) && <Section title="The competition for this set" icon={Swords} color="var(--m-builder)"><p className="text-sm leading-relaxed">{str(o.summary)}</p></Section>}

      <Section title="Coverage per output" icon={Trophy} color="var(--c1)" description="The strongest competing page found for each output. Similarity is TF-IDF cosine between the planned topic and the page, 0 to 1.">
        <Grid head={["#", "Topic", "Strongest competing page", "Words", "Similarity", "Beat it with"]} right={[0, 3, 4]} wide={[1, 2, 5]} empty="No coverage map was computed."
          rows={idxs.map((idx) => {
            const cv = rec(coverage.find((c) => num(c.idx) === idx));
            const top = arr(cv.competitors)[0];
            const b = rec(briefs.get(idx));
            const depth = num(cv.depth_target_words) ?? (num(b.depth_words) || null);
            return [
              idx, str(cv.topic),
              top ? <div key="t"><p className="font-medium">{str(top.label) || host(top.url)}</p><p className="text-xs text-muted-foreground"><Ext href={top.url}>{str(top.title) || host(top.url)}</Ext></p>{arr(cv.competitors).length > 1 && <p className="mt-0.5 text-[11px] text-muted-foreground">+ {arr(cv.competitors).length - 1} more site{arr(cv.competitors).length === 2 ? "" : "s"}</p>}</div> : <span key="t" className="text-muted-foreground">none found</span>,
              top ? int(top.words) : "—", top ? dec(top.similarity, 2) : "—",
              <div key="b">{str(b.beat_it_with) || <span className="text-muted-foreground">—</span>}{depth != null && <p className="mt-1"><Badge variant="muted">aim for about {int(depth)} words</Badge></p>}{strs(b.include).length > 0 && <p className="mt-1 text-xs text-muted-foreground">Include: {strs(b.include).join("; ")}</p>}{strs(b.do_not_repeat).length > 0 && <p className="mt-1 text-xs text-muted-foreground">Do not repeat: {strs(b.do_not_repeat).join("; ")}</p>}</div>,
            ];
          })} />
      </Section>

      <div className="grid gap-5 lg:grid-cols-2">
        <Section title="Category clichés" icon={Ban} color="var(--c7)" description="Phrases and framings the whole category repeats. Writers do not use them."><PointList items={strs(o.category_cliches)} color="var(--c7)" empty="None recorded." /></Section>
        <Section title="What only this brand can say" icon={Sparkles} color="var(--c5)"><PointList items={strs(o.differentiators)} color="var(--c5)" empty="None recorded." /></Section>
      </div>

      {saturation.length > 0 && (
        <Section title="What everybody says" icon={Ban} color="var(--c4)" description="Terms most sites share in their titles and headings.">
          <Chips cap={30} items={saturation.map((s) => `${str(s.term)}${num(s.sites) != null ? ` · ${int(s.sites)} sites` : ""}`)} />
        </Section>
      )}

      {serp.length > 0 && (
        <Section title="Search results read" icon={Search} color="var(--c6)" description="The pages holding the results for the primary keywords.">
          <Grid head={["Keyword", "Rank", "Site", "Title"]} right={[1]} wide={[3]} cap={10}
            rows={serp.map((r) => [<span key="k" className="font-medium">{str(r.keyword)}</span>, int(r.rank), str(r.domain), <Ext key="t" href={r.url}>{str(r.title) || host(r.url)}</Ext>])} />
        </Section>
      )}
      <Gaps gaps={o.gaps} />
    </div>
  );
}
