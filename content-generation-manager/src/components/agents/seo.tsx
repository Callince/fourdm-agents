"use client";
import { Award, BookOpenText, HelpCircle, Link2, ListChecks, ShieldAlert, Target } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Ext, Facts, Gaps, Grid, Kpi, PointList, Section, arr, host, int, isRec, num, rec, str, strs, type AgentViewProps } from "./bits";

const range = (v: unknown, unit = "") => { const o = rec(v); return num(o.min) == null && num(o.max) == null ? "" : `${num(o.min) ?? "—"}–${num(o.max) ?? "—"}${unit}`; };

/** SEO hygiene: what every output must meet, and the editor's guidance. */
export default function SeoView({ output }: AgentViewProps) {
  const o = rec(output);
  const req = rec(o.requirements), t = rec(o.score_targets), read = rec(o.read);
  const eeat = arr(o.eeat), links = arr(o.interlinks), faqs = arr(o.faq_candidates), perItem = arr(read.items), actions = arr(read.eeat_actions);
  const rows: [string, string][] = ([
    ["Meta title", range(req.meta_title, " characters")],
    ["Meta description", range(req.meta_description, " characters")],
    ["URL slug", isRec(req.slug) && num(req.slug.max_words) != null ? `at most ${int(req.slug.max_words)} words` : ""],
    ["H1", isRec(req.h1) ? "exactly one, with the primary keyword" : ""],
    ["H2 sections", range(req.h2)],
    ["Primary keyword", isRec(req.opening) && num(req.opening.primary_within_words) != null ? `inside the first ${int(req.opening.primary_within_words)} words` : ""],
    ["FAQs", range(req.faq)],
    ["Internal links", range(req.internal_links)],
    ["External references", isRec(req.external_references) && num(req.external_references.min) != null ? `at least ${int(req.external_references.min)}` : ""],
    ["Image alt texts", isRec(req.alt_texts) && num(req.alt_texts.min) != null ? `at least ${int(req.alt_texts.min)}` : ""],
    ["Readability", isRec(req.readability) && num(req.readability.flesch_min) != null ? `Flesch reading ease of ${int(req.readability.flesch_min)} or more` : ""],
    ["Paragraphs", isRec(req.paragraphs) && num(req.paragraphs.max_words) != null ? `at most ${int(req.paragraphs.max_words)} words each` : ""],
    ["Schema", strs(req.schema).join(", ")],
  ] as [string, string][]).filter(([, v]) => v);
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi icon={Target} label="Overall target" value={int(t.overall)} sub="content score to aim for" color="var(--m-builder)" />
        <Kpi icon={Target} label="Human target" value={int(t.human)} sub="AI check gate" color="var(--c5)" />
        <Kpi icon={Target} label="SEO target" value={int(t.seo)} sub="SEO hygiene" color="var(--c6)" />
        <Kpi icon={Target} label="Keyword target" value={int(t.keywords)} sub="keyword plan" color="var(--c1)" />
      </div>

      {(str(read.alignment) || str(read.brand_fit)) && (
        <Section title="The editor's read" icon={BookOpenText} color="var(--m-builder)"><Facts rows={[["Alignment", read.alignment], ["Brand fit", read.brand_fit]]} /></Section>
      )}

      <div className="grid gap-5 lg:grid-cols-2">
        <Section title="What every output must meet" icon={ListChecks} color="var(--c6)" description="Computed in code for this kind of content and word count.">
          <Grid head={["Element", "Requirement"]} wide={[1]} rows={rows.map(([k, v]) => [<span key="k" className="whitespace-nowrap font-medium">{k}</span>, v])} empty="This kind of content has no SEO elements." />
        </Section>
        <Section title="Narrative" icon={BookOpenText} color="var(--c2)" description="How each piece should read as something a person follows.">
          <PointList items={strs(read.narrative)} color="var(--c2)" empty="No narrative guidance was written." />
          {strs(read.cautions).length > 0 && <div className="mt-4"><p className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground"><ShieldAlert className="size-3.5" /> Cautions</p><PointList items={strs(read.cautions)} color="var(--c7)" /></div>}
        </Section>
      </div>

      <Section title="E-E-A-T" icon={Award} color="var(--c4)" description="Each signal checked against the pages read from the brand's site.">
        <Grid head={["Signal", "How it is shown", "On the site today"]} wide={[1]} empty="No signal was checked."
          rows={eeat.map((e) => [<span key="s" className="font-medium">{str(e.signal)}</span>, str(e.how), e.applies === true ? <Badge key="a" variant="success">found</Badge> : <Badge key="a" variant="warning">not found</Badge>])} />
        {actions.length > 0 && (
          <div className="mt-4">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">What the writer does, and what the brand must supply</p>
            <Grid head={["Signal", "In the text", "Needed from the brand"]} wide={[1, 2]} rows={actions.map((a) => [<span key="s" className="font-medium">{str(a.signal)}</span>, str(a.do), str(a.needs_from_brand) || "nothing"])} />
          </div>
        )}
      </Section>

      <Section title="Internal links per output" icon={Link2} color="var(--c3)" description="Pages on the brand's own site that relate to each output, with a natural anchor.">
        <Grid head={["#", "Link to", "Anchor", "Editor's note"]} right={[0]} wide={[1, 3]} cap={12} empty="No internal link target was found."
          rows={links.flatMap((x) => arr(x.links).map((l, j) => [int(x.idx), <Ext key="l" href={l.url}>{str(l.title) || host(l.url)}</Ext>, str(l.anchor), j === 0 ? <span key="n" className="text-xs text-muted-foreground">{str(perItem.find((p) => num(p.idx) === num(x.idx))?.link_note)}</span> : ""]))} />
      </Section>

      <Section title="FAQ candidates" icon={HelpCircle} color="var(--c1)" description="Questions worth answering in each output. The editor's picks are shown where a model was available.">
        <Grid head={["#", "Questions", "Title guidance"]} right={[0]} wide={[1, 2]} cap={10} empty="No FAQ candidate was found."
          rows={faqs.map((f) => {
            const p = rec(perItem.find((x) => num(x.idx) === num(f.idx)));
            const picked = strs(p.faq_pick);
            const qs = picked.length ? picked : strs(f.questions);
            return [int(f.idx), <div key="q">{picked.length > 0 && <Badge variant="success" className="mb-1">editor&apos;s pick</Badge>}<ul className="space-y-1">{qs.slice(0, 6).map((q, i) => <li key={i}>{q}</li>)}</ul></div>, <span key="t" className="text-xs text-muted-foreground">{str(p.title_guidance)}</span>];
          })} />
      </Section>
      <Gaps gaps={o.gaps} />
    </div>
  );
}
