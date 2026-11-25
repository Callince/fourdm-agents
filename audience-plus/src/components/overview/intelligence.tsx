"use client";
import * as React from "react";
import Link from "next/link";
import { ArrowRight, ArrowDownRight, ArrowUpRight, CalendarHeart, FlaskConical, MessageSquareHeart, Route } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/states";
import { Sparkline } from "@/components/ui/charts";
import { CoverageCard } from "@/components/outcomes/coverage-card";
import { useApi } from "@/lib/api";
import { cn, fmt } from "@/lib/utils";

type S2S = {
  index: number | null; lag: number | null; yield: number | null; status: string; confidence: string | null;
  trend: { values: number[]; delta: number | null }; insight: string | null;
  topRegion: { name: string; index: number | null; lag: number | null } | null; topTopic: { name: string; index: number | null; lag: number | null } | null;
  maturity: { level: string; progress: number; weeks: number; deals: number }; demo: boolean; href: string;
};
type Senti = { ready: boolean; demo: boolean; net7: number | null; netPrev7: number | null; mentions7: number; spark: number[]; headline: string | null; lagWeeks: number | null; p: number | null; maturity: string };

/** The flagship: Search-to-Sale Index, front and centre on the command center. */
function S2SHero() {
  const s = useApi<S2S>("/api/s2s/overview");
  if (s.loading && !s.data) return <Skeleton className="h-44 rounded-3xl" />;
  if (s.error || !s.data) return null;
  const d = s.data;
  const up = (d.trend.delta ?? 0) >= 0;
  return (
    <Link href={d.href} className="group block">
      <Card className="relative overflow-hidden border-0 bg-[#0e0a1f] p-6 text-white shadow-xl shadow-violet-900/20 transition group-hover:-translate-y-0.5 sm:p-7">
        <div className="pointer-events-none absolute inset-0 opacity-90" style={{ background: "radial-gradient(38rem 20rem at 0% 0%, rgba(124,58,237,.55), transparent 60%), radial-gradient(30rem 18rem at 100% 100%, rgba(16,185,129,.35), transparent 60%)" }} />
        <div className="relative flex flex-col gap-6 lg:flex-row lg:items-center">
          <div className="flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="brand-gradient rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider">Flagship</span>
              <span className="flex items-center gap-1.5 text-sm font-semibold text-white/80"><Route className="size-4" /> Search-to-Sale Index</span>
              {d.demo && <Badge className="bg-white/10 text-white"><FlaskConical />Demo visibility</Badge>}
              {d.confidence && <Badge className="bg-white/10 capitalize text-white">{d.confidence} confidence</Badge>}
            </div>
            <p className="mt-3 max-w-2xl font-display text-xl font-semibold leading-snug sm:text-2xl">
              {d.insight ?? "Search visibility → research → dealer demand → closed deals, measured end to end."}
            </p>
            <p className="mt-2 text-sm text-white/60">Market search visibility, your first-party behaviour and dealer close-outs — joined in one place.</p>
          </div>
          <div className="grid grid-cols-3 gap-3 lg:w-[420px]">
            <div className="rounded-2xl bg-white/10 p-3 backdrop-blur">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-white/60">Index</p>
              <p className="mt-1 font-display text-4xl font-bold tabular">{d.index ?? "—"}</p>
              {d.trend.delta != null && (
                <span className={cn("mt-1 inline-flex items-center text-xs font-bold", up ? "text-emerald-300" : "text-rose-300")}>
                  {up ? <ArrowUpRight className="size-3.5" /> : <ArrowDownRight className="size-3.5" />}{Math.abs(d.trend.delta)}
                </span>
              )}
            </div>
            <div className="rounded-2xl bg-white/10 p-3 backdrop-blur">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-white/60">Lag</p>
              <p className="mt-1 font-display text-4xl font-bold tabular">{d.lag ?? "—"}<span className="text-base font-semibold text-white/60">{d.lag != null ? " wk" : ""}</span></p>
              <p className="text-xs text-white/60">visibility → deals</p>
            </div>
            <div className="rounded-2xl bg-white/10 p-3 backdrop-blur">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-white/60">Yield</p>
              <p className="mt-1 font-display text-4xl font-bold tabular">{d.yield != null ? fmt(d.yield, 1) : "—"}</p>
              <p className="text-xs text-white/60">deals / 1k search visits</p>
            </div>
          </div>
        </div>
        <div className="relative mt-5 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-white/70">
          {d.topRegion && <span>Strongest region: <b className="text-white">{d.topRegion.name}</b>{d.topRegion.index != null ? ` · ${d.topRegion.index}` : ""}</span>}
          {d.topTopic && <span>Strongest topic: <b className="text-white">{d.topTopic.name}</b>{d.topTopic.index != null ? ` · ${d.topTopic.index}` : ""}</span>}
          <span>Data maturity: <b className="capitalize text-white">{d.maturity.level}</b> · {d.maturity.weeks} weeks · {d.maturity.deals} deals</span>
          <span className="ml-auto inline-flex items-center gap-1 font-semibold text-white">Open <ArrowRight className="size-3.5 transition group-hover:translate-x-0.5" /></span>
        </div>
      </Card>
    </Link>
  );
}

function SentimentCard() {
  const s = useApi<Senti>("/api/sentiment/overview");
  if (s.loading && !s.data) return <Skeleton className="h-48 rounded-2xl" />;
  const d = s.data;
  return (
    <Link href={d?.ready ? "/sentiment" : "/settings?tab=data"} className="group">
      <Card className="h-full p-5 transition group-hover:-translate-y-0.5 group-hover:shadow-lg">
        <div className="flex items-center gap-2">
          <MessageSquareHeart className="size-4 text-m-audience" />
          <p className="text-[13px] font-semibold text-muted-foreground">Sentiment → dealer demand</p>
          {d?.demo && <Badge variant="muted" className="ml-auto"><FlaskConical />Demo</Badge>}
        </div>
        {!d || !d.ready ? (
          <p className="mt-4 text-sm text-muted-foreground">Connect brand mentions (DataForSEO, CSV or Apify) in Settings → Data inputs to see how sentiment moves dealer-locator demand.</p>
        ) : (
          <>
            <div className="mt-2 flex items-end gap-3">
              <p className="font-display text-3xl font-bold tabular">{d.net7 != null ? `${d.net7 > 0 ? "+" : ""}${fmt(d.net7, 1)}` : "—"}</p>
              <p className="mb-1 text-xs text-muted-foreground">net sentiment, 7 days{d.netPrev7 != null ? ` (prev ${fmt(d.netPrev7, 1)})` : ""}</p>
            </div>
            <div className="mt-2"><Sparkline data={d.spark} color="var(--c2)" /></div>
            <p className="mt-2 line-clamp-2 text-xs text-muted-foreground">{d.headline ?? `${d.mentions7} mentions this week.`}</p>
          </>
        )}
      </Card>
    </Link>
  );
}

type FestItem = { region: string; event: string; eventStart: string; recommendedStart: string; daysUntilStart: number; basis: string };
type FestOverview = { items: FestItem[] };

function FestivalCard() {
  const s = useApi<FestOverview>("/api/calendar/overview");
  if (s.loading && !s.data) return <Skeleton className="h-48 rounded-2xl" />;
  const list = (s.data?.items ?? []).slice(0, 3);
  const d = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
  return (
    <Link href="/festivals" className="group">
      <Card className="h-full p-5 transition group-hover:-translate-y-0.5 group-hover:shadow-lg">
        <div className="flex items-center gap-2">
          <CalendarHeart className="size-4 text-m-campaigns" />
          <p className="text-[13px] font-semibold text-muted-foreground">Next festival windows</p>
        </div>
        {s.error || !list.length ? (
          <p className="mt-4 text-sm text-muted-foreground">Regional festival and wedding-season timing, with the date to start each campaign. Review the calendar in Settings → Data inputs.</p>
        ) : (
          <ul className="mt-3 space-y-2.5">
            {list.map((e, i) => (
              <li key={i} className="text-sm">
                <p className="font-semibold">{e.event}<span className="font-normal text-muted-foreground"> · {e.region}</span></p>
                <p className="text-xs text-muted-foreground">
                  {e.daysUntilStart <= 0 ? <b className="text-amber-600 dark:text-amber-400">Campaign window open now</b> : <>Start by <b className="text-foreground">{d(e.recommendedStart)}</b> ({e.daysUntilStart}d)</>} · event {d(e.eventStart)}
                  {/default/i.test(e.basis) && <span> · default timing</span>}
                </p>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </Link>
  );
}

/** Cross-domain intelligence strip for the Overview. */
export function IntelligenceStrip() {
  return (
    <section className="flex flex-col gap-4">
      <S2SHero />
      <div className="grid gap-4 md:grid-cols-3">
        <CoverageCard />
        <SentimentCard />
        <FestivalCard />
      </div>
    </section>
  );
}
