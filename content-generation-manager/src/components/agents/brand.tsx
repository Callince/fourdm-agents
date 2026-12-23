"use client";
import { BookOpen, Building2, Fingerprint, Globe2, ListChecks, MessageSquareQuote, Ruler, ShieldAlert, Type, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Chips, Ext, Facts, Gaps, Grid, Kpi, PointList, Section, arr, dec, host, int, num, rec, share, str, strs, type AgentViewProps } from "./bits";

/** Brand & category: what was read on the site, how the brand writes (measured), and the reading of it. */
export default function BrandView({ output }: AgentViewProps) {
  const o = rec(output);
  const site = rec(o.site), p = rec(o.profile), read = rec(o.read);
  const rd = rec(p.readability), person = rec(p.person), ai = rec(p.ai_likeness);
  const measured = Object.keys(p).length > 0 && p.enough !== false;
  const pages = num(site.pages);
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Badge variant={pages ? "success" : "danger"}>Site: {pages ? `${int(pages)} pages read${str(site.method) ? ` (${str(site.method)})` : ""}` : "not read"}</Badge>
        {site.cached === true && <Badge variant="muted">from today&apos;s cache</Badge>}
        <Badge variant={measured ? "info" : "muted"}>Writing style: {measured ? "measured in code" : "not measured"}</Badge>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi icon={Globe2} label="Pages read" value={int(site.pages)} sub={num(site.words) != null ? `${int(site.words)} words` : "No site read"} color="var(--c6)" />
        <Kpi icon={Ruler} label="Sentence length" value={measured ? dec(p.sentence_len_mean) : "—"} sub="words per sentence, on average" color="var(--c1)" />
        <Kpi icon={BookOpen} label="Reading ease" value={measured ? dec(rd.flesch, 0) : "—"} sub={num(rd.grade) != null ? `Flesch · grade ${dec(rd.grade)}` : "Flesch reading ease"} color="var(--c3)" />
        <Kpi icon={Fingerprint} label="Machine-likeness" value={num(ai.score) != null ? dec(ai.score, 0) : "—"} sub={num(ai.sampled_words) != null ? `this app's gate score on ${int(ai.sampled_words)} sampled words` : "of the existing pages — not measured"} color="var(--c4)" />
      </div>

      {(str(read.positioning) || str(read.audience) || str(read.category_read)) && (
        <Section title="The brand in one read" icon={Building2} color="var(--m-builder)">
          <Facts rows={[["Positioning", read.positioning], ["Category", read.category_read], ["Audience", read.audience], ["Published today", read.content_today]]} />
        </Section>
      )}

      <div className="grid gap-5 lg:grid-cols-2">
        <Section title="Measured voice" icon={Type} color="var(--c1)" description={measured ? `Computed from ${int(p.pages)} pages, ${int(p.words)} words.` : "Too little body text was read to measure a writing style."}>
          {measured ? (
            <>
              <Facts rows={[
                ["Spelling", str(p.spelling) || "unknown"],
                ["Formality", num(p.formality) != null ? `${dec(p.formality, 0)} of 100` : ""],
                ["Second person", num(person.second) != null ? `${dec(person.second, 1)} per 100 words ("you / your")` : ""],
                ["First person plural", num(person.first_plural) != null ? `${dec(person.first_plural, 1)} per 100 words ("we / our")` : ""],
                ["Contractions", num(p.contraction_rate) != null ? `${dec(p.contraction_rate, 1)} per 100 words` : ""],
                ["Questions", num(p.question_rate) != null ? `${dec(p.question_rate, 1)}% of sentences` : ""],
                ["Passive voice", num(p.passive_rate) != null ? `${share(p.passive_rate, 1)} of sentences` : ""],
                ["Paragraph length", num(p.paragraph_len_mean) != null ? `${dec(p.paragraph_len_mean, 0)} words` : ""],
              ]} />
              {strs(p.top_terms).length > 0 && <div className="mt-4"><p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Terms the site uses most</p><Chips items={strs(p.top_terms)} cap={24} /></div>}
              {arr(ai.top_tells).length > 0 && <div className="mt-4"><p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Machine tells found on existing pages</p><Chips variant="warning" items={arr(ai.top_tells).map((t) => `${str(t.term)}${num(t.count) != null ? ` × ${int(t.count)}` : ""}`)} cap={12} /></div>}
            </>
          ) : <p className="text-sm text-muted-foreground">Not available.</p>}
        </Section>

        <Section title="What the site publishes" icon={Globe2} color="var(--c6)" description={str(site.url) ? host(site.url) : undefined}>
          <Grid head={["Page type", "Pages", "Words"]} right={[1, 2]} rows={arr(site.by_kind).map((k) => [str(k.kind), int(k.pages), int(k.words)])} empty="No page was read." />
          {arr(site.sample).length > 0 && (
            <div className="mt-4">
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Longest pages</p>
              <Grid head={["Page", "Type", "Words"]} right={[2]} cap={6} rows={arr(site.sample).map((s) => [<Ext key="l" href={s.url}>{str(s.title) || host(s.url)}</Ext>, str(s.kind), int(s.word_count)])} />
            </div>
          )}
        </Section>
      </div>

      {str(read.voice_summary) && (
        <Section title="How the brand sounds" icon={MessageSquareQuote} color="var(--c2)">
          <p className="text-sm leading-relaxed">{str(read.voice_summary)}</p>
          {strs(read.voice_rules).length > 0 && <div className="mt-4"><p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Rules a writer follows to sound like it</p><PointList items={strs(read.voice_rules)} color="var(--c2)" /></div>}
        </Section>
      )}

      <div className="grid gap-5 lg:grid-cols-2">
        <Section title="Vocabulary" icon={ListChecks} color="var(--c5)">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Use</p>
          <Chips variant="success" items={strs(read.vocabulary_use)} empty="None recorded." />
          <p className="mb-2 mt-4 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Avoid</p>
          <Chips variant="danger" items={strs(read.vocabulary_avoid)} empty="None recorded." />
        </Section>
        <Section title="Proof points the brand states" icon={Users} color="var(--c3)">
          <PointList items={strs(read.proof_points)} color="var(--c3)" empty="None was found in the material read." />
        </Section>
      </div>

      {strs(read.watch_outs).length > 0 && <Section title="Watch-outs for writers" icon={ShieldAlert} color="var(--c7)"><PointList items={strs(read.watch_outs)} color="var(--c7)" /></Section>}
      <Gaps gaps={o.gaps} />
    </div>
  );
}
