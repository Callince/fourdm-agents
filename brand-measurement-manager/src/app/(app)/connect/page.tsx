"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { ArrowRight, CircleDashed, CloudDownload, Lock, PlugZap, ShieldCheck, Workflow } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Async, LoadingBlock, Skeleton } from "@/components/ui/states";
import { api, useApi } from "@/lib/api";
import { CampaignPicker, NoCampaign, useCampaign } from "@/lib/campaign";
import { cn } from "@/lib/utils";
import { Ring, STATE, type ConnState, type Overview, type OverviewItem } from "@/components/connect/bits";
import { WindsorKey } from "@/components/connect/credentials";
import { ConnectionCard } from "@/components/connect/connection-card";
import { PullPanel } from "@/components/connect/pull-panel";
import { EstimatePanel } from "@/components/connect/estimate-panel";

function StatusDot({ item }: { item: OverviewItem }) {
  const s = STATE[item.state];
  return (
    <a href={`#c-${item.key}`} className="flex items-center gap-2 rounded-xl border bg-card/70 px-3 py-2 text-sm font-semibold backdrop-blur transition-colors hover:bg-card" title={s.label}>
      <s.icon className={cn("size-4 shrink-0", s.text, item.state === "checking" && "animate-spin")} />
      <span className="truncate">{item.label}</span>
    </a>
  );
}

const LEGEND: ConnState[] = ["ready", "limited", "failed"];

/** Readiness header: how many of the four required connections are usable, in which of the three states, and the way on. */
function Readiness({ o, builderHref, brand }: { o: Overview; builderHref: string; brand: string }) {
  const r = o.readiness;
  const required = o.items.filter((i) => i.group === "required");
  const all = r.requiredReady === r.required;
  const canGo = r.paidReady > 0 || o.demo;
  const count = (st: ConnState) => o.items.filter((i) => i.state === st).length;
  const headline = o.demo
    ? "Demo brand — running on synthetic demo data"
    : all
      ? r.limited ? "All four required connections work — some with limits" : "All four required connections are connected and ready"
      : r.requiredReady
        ? `${r.requiredReady} of ${r.required} required connections are usable`
        : "Connect this brand's ad accounts, GA4 and Search Console";
  return (
    <section className="mesh relative overflow-hidden rounded-3xl border p-5 sm:p-7 animate-fade-up">
      <div className="flex flex-col gap-6 lg:flex-row lg:items-center">
        <Ring value={r.requiredReady} total={r.required} />
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-xl font-bold tracking-tight sm:text-2xl">{headline}</h2>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            {o.demo
              ? "The demo brand holds twelve months of synthetic ad, GA4, Search Console, social and lead data. Nothing is pulled from real accounts and no paid tool is called for it."
              : `A connection counts only after a live check: a scoped test pull returns ${brand}'s own rows. On every data refresh the detail rows are then reconciled with each platform's own monthly totals — more than 1% apart stops the run.`}
          </p>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {LEGEND.map((st) => {
              const s = STATE[st];
              return <span key={st} className={cn("inline-flex items-center gap-1.5 rounded-full border bg-card/70 px-2.5 py-1 text-xs font-semibold backdrop-blur")}><s.icon className={cn("size-3.5", s.text)} /> <span className="tabular">{count(st)}</span> {s.label.toLowerCase()}</span>;
            })}
          </div>
          <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4">
            {required.map((i) => <StatusDot key={i.key} item={i} />)}
          </div>
        </div>
        <div className="flex shrink-0 flex-col gap-2 lg:w-64">
          {canGo ? (
            <Button asChild variant="brand" size="lg"><Link href={builderHref}><Workflow /> Refresh data <ArrowRight /></Link></Button>
          ) : (
            <Button variant="brand" size="lg" disabled><Workflow /> Refresh data <ArrowRight /></Button>
          )}
          <p className="text-xs text-muted-foreground">
            {o.demo ? "Demo data is already loaded." : !canGo ? "Enabled once Meta Ads or Google Ads is connected — a refresh needs spend inside the measurement window." : all ? "Everything the measurement needs is in place." : "You can continue now — the refresh runs with gaps and says what each one costs."}
          </p>
        </div>
      </div>
      {!o.demo && r.missing.length > 0 && (
        <div className="mt-5 rounded-2xl border bg-card/70 p-4 backdrop-blur">
          <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">What the measurement will go without</p>
          <ul className="mt-2 grid gap-2 md:grid-cols-2">
            {r.missing.map((m) => (
              <li key={m.key} className="flex gap-2 text-sm">
                <CircleDashed className={cn("mt-0.5 size-4 shrink-0", m.need === "required" ? "text-destructive" : "text-amber-600")} />
                <span><a href={`#c-${m.key}`} className="font-semibold underline-offset-2 hover:underline">{m.label}</a> <span className="text-muted-foreground">— {m.impact}</span></span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function SectionHead({ title, text, right }: { title: string; text: string; right?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-2">
      <div>
        <h2 className="font-display text-lg font-bold tracking-tight">{title}</h2>
        <p className="mt-0.5 max-w-3xl text-sm text-muted-foreground">{text}</p>
      </div>
      {right}
    </div>
  );
}

export default function ConnectPage() {
  const { campaign, campaigns, campaignId, loading } = useCampaign();
  const state = useApi<Overview>("/api/connect");
  const sp = useSearchParams();
  const router = useRouter();

  // Coming back from an OAuth sign-in: say what happened, once, then clean the URL.
  React.useEffect(() => {
    if (!sp.get("oauth")) return;
    if (sp.get("ok")) toast.success("Signed in with Google", { description: "Now pick this brand's property on the OAuth tab of the GA4 or Search Console card and check it." });
    else toast.error("The Google sign-in didn't complete", { description: sp.get("error") ?? undefined, duration: 12000 });
    router.replace(campaignId ? `/connect?c=${campaignId}` : "/connect");
  }, [sp]); // eslint-disable-line react-hooks/exhaustive-deps

  // While any check is running, keep the page fresh.
  const checking = state.data?.items.some((i) => i.state === "checking") ?? false;
  React.useEffect(() => {
    if (!checking) return;
    const id = setInterval(state.reload, 3000);
    return () => clearInterval(id);
  }, [checking, state.reload]);

  // The header button: start the pull and bring its panel (progress, results, history) into view.
  const [pullKey, setPullKey] = React.useState(0);
  const pullNow = async () => {
    try {
      await api.post("/api/connect/pull", {});
      setPullKey((k) => k + 1);
      toast.success("Pulling this brand's connected accounts");
      setTimeout(() => document.getElementById("pull-data")?.scrollIntoView({ behavior: "smooth", block: "center" }), 100);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const header = (
    <PageHeader
      title="Connect accounts"
      description="The brand's ad accounts, analytics, search and social through Windsor.ai, the lead sheet, and the keys for competitor data. Read-only: no password is ever asked for, nothing is ever changed in an account, and every connection is checked live before it counts."
      icon={PlugZap}
      accent="var(--m-connect)"
      actions={<>
        <CampaignPicker campaigns={campaigns} campaign={campaign} />
        {!!state.data?.readiness.firstPartyReady && !state.data.demo && <Button variant="brand" onClick={pullNow}><CloudDownload /> Pull data</Button>}
      </>}
    />
  );

  if (loading) return <>{header}<Skeleton className="h-48 rounded-3xl" /><LoadingBlock rows={5} className="mt-6" /></>;
  if (!campaign) return <>{header}<NoCampaign what="connecting accounts" /></>;
  const brand = campaign.brand || "this brand";

  return (
    <>
      {header}
      <Async state={state} loading={<><Skeleton className="h-48 rounded-3xl" /><div className="mt-6 grid gap-4 lg:grid-cols-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-56 rounded-2xl" />)}</div></>}>
        {(o) => {
          const by = (k: string) => o.items.find((i) => i.key === k);
          const card = (i: OverviewItem | undefined, compact = false) => i && <div key={i.key} id={`c-${i.key}`} className="scroll-mt-24"><ConnectionCard item={i} overview={o} brand={brand} onChange={state.reload} compact={compact} /></div>;
          const keys = o.items.filter((i) => i.kind === "key");
          const keyReload = keys.map((i) => `${i.key}:${i.state}:${i.connection?.updated_at ?? ""}`).join("|");
          const canGo = o.readiness.paidReady > 0 || o.demo;
          return (
            <div className="flex flex-col gap-8">
              <Readiness o={o} builderHref={`/builder?c=${campaign.id}`} brand={brand} />

              <section className="flex flex-col gap-4">
                <SectionHead
                  title="Paid media"
                  text="The campaigns being measured, down to ad set, ad and placement by day — with Google's search terms, keyword Quality Score and impression share, and each platform's own monthly totals for the reconciliation check. Every platform the brand advertises on belongs here: any that is not connected is missing from spend, reach and every total."
                  right={<Badge variant="outline"><ShieldCheck /> Read-only — nothing is ever changed in an account</Badge>}
                />
                <WindsorKey creds={o.credentials} onChange={state.reload} disabled={false} />
                <div className="grid items-start gap-4 lg:grid-cols-2">{[by("meta_ads"), by("google_ads")].map((i) => card(i))}</div>
                <div className="grid items-start gap-3 md:grid-cols-2 xl:grid-cols-3">{o.items.filter((i) => i.category === "Paid media" && i.group === "optional").map((i) => card(i, true))}</div>
              </section>

              <section className="flex flex-col gap-4">
                <SectionHead title="What the clicks did" text="GA4 shows what paid traffic did on the site — the basis of the intent tiers, the funnel and the segments. Search Console shows whether awareness spend moved brand search." />
                <div className="grid items-start gap-4 lg:grid-cols-2">{[by("ga4"), by("gsc")].map((i) => card(i))}</div>
                <div className="grid items-start gap-3 md:grid-cols-2 xl:grid-cols-3">{card(by("bigquery"), true)}</div>
              </section>

              <section className="flex flex-col gap-4">
                <SectionHead title="Lead quality and the brand's own social" text="Recommended. Without a lead sheet a cheap lead cannot be told from a good one; without the brand's own pages, share of voice has no first-party side." />
                <div className="grid items-start gap-4 lg:grid-cols-2">{[by("lead_sheet"), by("organic_social")].map((i) => card(i))}</div>
              </section>

              <PullPanel key={pullKey} overview={o} onChange={state.reload} />

              <section className="flex flex-col gap-4">
                <SectionHead
                  title="Competitor and market data"
                  text="Keys, never a password to anyone's account. Apify and DataForSEO are paid and metered against each run's cost cap; the Instagram and YouTube keys read public posts through the platforms' own APIs at no cost. Competitor figures are modelled and are labelled so wherever they appear."
                  right={<Badge variant="outline"><Lock /> Keys are never shown again once saved</Badge>}
                />
                <div className="grid items-start gap-4 lg:grid-cols-2">{keys.map((i) => card(i))}</div>
                <EstimatePanel campaignId={campaign.id} reloadKey={keyReload} />
              </section>

              <section className="brand-gradient relative flex flex-col items-start justify-between gap-4 overflow-hidden rounded-3xl p-6 text-white sm:flex-row sm:items-center sm:p-8">
                <div>
                  <p className="font-display text-xl font-bold tracking-tight sm:text-2xl">Next: refresh the data</p>
                  <p className="mt-1 max-w-2xl text-sm text-white/85">
                    {o.demo ? "The demo brand is ready to go."
                      : !canGo ? "Connect Meta Ads or Google Ads above and let its check pass — a refresh needs spend inside the measurement window."
                      : o.readiness.missing.length ? `${o.readiness.requiredReady} of ${o.readiness.required} required connections are usable. Still missing: ${o.readiness.missing.map((m) => m.label).join(", ")} — the refresh runs on what it has and states what each gap costs.`
                      : o.readiness.limited ? "All four required connections work; the limits shown above are carried into the measurement and stated where they matter."
                      : "All four required connections are connected and ready."}
                  </p>
                </div>
                {canGo ? (
                  <Button asChild size="lg" variant="secondary" className="shrink-0"><Link href={`/builder?c=${campaign.id}`}><Workflow /> Refresh data <ArrowRight /></Link></Button>
                ) : (
                  <Button size="lg" variant="secondary" disabled className="shrink-0"><Workflow /> Refresh data <ArrowRight /></Button>
                )}
              </section>
            </div>
          );
        }}
      </Async>
    </>
  );
}
