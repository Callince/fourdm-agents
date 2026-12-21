"use client";
import * as React from "react";
import { Bot, Megaphone, Route, Sparkles, UserPlus, Users, Wallet } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { BarList } from "@/components/ui/charts";
import type { SeoAchievements } from "./types";
import { ACCENT, Change, EstBadge, NotMeasured, Section, SigLine, Stat, cash, int, rate, span } from "./ui";
import { SOV_MEASURES } from "@fourdm/core/rules";

/** What SEO did for the brand: demand for the name, search share of voice, new people, its role in a conversion, AI answers. */
export function BrandImpactTab({ a }: { a: SeoAchievements }) {
  const B = a.brand_impact, bd = B.branded_demand, nu = B.new_users, sos = B.share_of_search, as = B.assisted, mv = B.media_value;
  const head = (Icon: React.ComponentType<{ className?: string }>, t: string) => <span className="flex items-center gap-2"><span style={{ color: ACCENT }}><Icon className="size-4" /></span>{t}</span>;
  return (
    <div className="space-y-5">
      <div>
        <h2 className="font-display text-lg font-bold">What organic search did for the brand, {span(a.period)}</h2>
        <p className="text-sm text-muted-foreground">Each part is shown only when the data supports it. Where it does not, the page says what is missing.</p>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Section title={head(Megaphone, "Branded search demand")} description="People searching for the brand by name">
          {!bd ? <NotMeasured>Branded demand needs Search Console rows for this period.</NotMeasured> : (
            <>
              <div className="grid grid-cols-2 gap-2">
                <Stat label="Brand search impressions" value={int(bd.impressions.vs_compare.now, true)} sub={<span className="flex flex-wrap gap-x-3"><Change d={bd.impressions.vs_compare} label="vs comparison" />{a.baseline && <Change d={bd.impressions.vs_baseline} label="vs pre-campaign" />}</span>} />
                <Stat label="Brand clicks" value={int(bd.clicks.vs_compare.now, true)} sub={<span className="flex flex-wrap gap-x-3"><Change d={bd.clicks.vs_compare} label="vs comparison" />{a.baseline && <Change d={bd.clicks.vs_baseline} label="vs pre-campaign" />}</span>} />
              </div>
              <div className="mt-3 space-y-2"><SigLine s={bd.significance.impressions} what="Brand impressions" />
                <p className="text-xs text-muted-foreground">{bd.note} Brand searches are {rate(bd.share_of_clicks, 0)} of organic clicks.{bd.yoy_clicks?.change != null && <> Against the same dates last year: <Change d={bd.yoy_clicks} />.</>}</p></div>
            </>
          )}
        </Section>

        <Section title={head(Users, SOV_MEASURES.search.label)} description="The brand's estimated organic clicks against the named competitors, over every keyword each site ranks for">
          {!sos.available ? <NotMeasured>Not available. {sos.needs}</NotMeasured> : (
            <>
              <p className="mb-2 flex items-center gap-2 text-sm">The brand holds <span className="font-display text-xl font-bold tabular" style={{ color: ACCENT }}>{rate(sos.brand_share, 0)}</span> <EstBadge basis="estimated" note={sos.note} /></p>
              <BarList items={sos.rows.map((r) => ({ label: r.is_brand ? `${r.domain} (the brand)` : r.domain, value: Math.round(r.share * 1000) / 10 }))} unit="%" color={ACCENT} />
              <p className="mt-2 text-xs text-muted-foreground">{sos.note}</p>
            </>
          )}
        </Section>

        <Section title={head(UserPlus, "New people reached")} description="Users GA4 saw for the first time, arriving from organic search">
          {!nu ? <NotMeasured>New users need GA4 rows for this period.</NotMeasured> : (
            <div className="grid grid-cols-2 gap-2">
              <Stat label="New users from organic search" value={int(nu.organic.vs_compare.now, true)} sub={<span className="flex flex-wrap gap-x-3"><Change d={nu.organic.vs_compare} label="vs comparison" />{a.baseline && <Change d={nu.organic.vs_baseline} label="vs pre-campaign" />}</span>} />
              <Stat label="Organic share of all new users" value={rate(nu.share.vs_compare.now)} sub={<span>{rate(nu.share.vs_compare.before)} in the comparison period</span>} />
            </div>
          )}
        </Section>

        <Section title={head(Route, "Role in the path to conversion")} description="How often an organic visit is part of a converting path">
          {!as.available ? <NotMeasured>{as.note}</NotMeasured> : (
            <>
              <div className="grid grid-cols-2 gap-2">
                <Stat label="Converting paths with an organic visit" value={rate(as.share, 0)} sub={<span>{int(as.with_organic)} of {int(as.converting_paths)} paths</span>} />
                <Stat label="Organic assisted, another channel closed" value={rate(as.assisted_share, 0)} sub={<span>{int(as.assisted_only)} paths</span>} />
              </div>
              <p className="mt-2 text-xs text-muted-foreground">{as.note}</p>
            </>
          )}
        </Section>

        <Section title={head(Bot, "Presence in AI answers")} description="Whether the engines name the brand when buyers ask">
          {!B.ai.available ? <NotMeasured>{a.ai.gaps[0] ?? "Not measured for this period."}</NotMeasured> : (
            <div className="grid grid-cols-2 gap-2">
              <Stat label="Answers that mention the brand" value={rate(B.ai.mention_rate, 0)} sub={<span>n = {int(B.ai.n)} answers, {B.ai.engines} engines</span>} />
              <Stat label="Answers that cite the site" value={rate(B.ai.citation_rate, 0)} sub={B.ai.verdict ? <Badge variant={B.ai.verdict === "up" ? "success" : "muted"}>mentions: {B.ai.verdict}</Badge> : undefined} />
            </div>
          )}
        </Section>

        <Section title={head(Wallet, "Equivalent media value")} description="What the non-brand clicks would have cost as paid search">
          {mv.value == null ? <NotMeasured>{mv.note ?? "Not available for this period."}</NotMeasured> : (
            <>
              <p className="flex flex-wrap items-center gap-2"><span className="font-display text-2xl font-bold tabular" style={{ color: ACCENT }}>{cash(mv.value, mv.currency, false)}</span><EstBadge basis="estimated" />
                <span className="text-xs text-muted-foreground tabular">range {cash(mv.low, mv.currency, false)} – {cash(mv.high, mv.currency, false)}</span></p>
              <p className="mt-1 text-xs text-muted-foreground">{mv.note}</p>
            </>
          )}
        </Section>
      </div>

      <Section title={head(Sparkles, "Do non-brand gains come before brand searches?")} description="A correlation test, shown only when it passes">
        {B.halo.shown ? (
          <>
            <p className="text-sm">{B.halo.text}</p>
            <div className="mt-3 flex flex-wrap gap-2">{B.halo.tested.map((t) => (
              <div key={t.lag_weeks} className="rounded-xl border px-3 py-2 text-center"><p className="text-[11px] text-muted-foreground">{t.lag_weeks} {t.lag_weeks === 1 ? "week" : "weeks"} later</p>
                <p className="font-display font-bold tabular">r = {t.r.toFixed(2)}</p><p className="text-[11px] text-muted-foreground tabular">p = {t.p_adjusted < 0.001 ? "<0.001" : t.p_adjusted.toFixed(3)}</p></div>
            ))}</div>
            <p className="mt-2 text-xs text-muted-foreground">{B.halo.method}</p>
          </>
        ) : <NotMeasured>{B.halo.text}</NotMeasured>}
      </Section>
    </div>
  );
}
