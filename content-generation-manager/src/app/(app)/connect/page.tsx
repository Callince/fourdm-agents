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

/** Readiness header: how many of the five required connections are usable, in which of the three states, and the way on. */
function Readiness({ o, builderHref, brand }: { o: Overview; builderHref: string; brand: string }) {
  const r = o.readiness;
  const required = o.items.filter((i) => i.group === "required");
  const all = r.requiredReady === r.required;
  const canGo = true;
  const count = (st: ConnState) => o.items.filter((i) => i.state === st && i.kind !== "info").length;
  const headline = o.demo
    ? "Demo brand — running on bundled demo data"
    : all
      ? r.limited ? "Every recommended connection works — some with limits" : "Every recommended connection is connected and ready"
      : r.requiredReady
        ? `${r.requiredReady} of ${r.required} recommended connections are usable`
        : "Connect this brand's Search Console, GA4, website data and social profiles";
  return (
    <section className="mesh relative overflow-hidden rounded-3xl border p-5 sm:p-7 animate-fade-up">
      <div className="flex flex-col gap-6 lg:flex-row lg:items-center">
        <Ring value={r.requiredReady} total={r.required} />
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-xl font-bold tracking-tight sm:text-2xl">{headline}</h2>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            {o.demo
              ? "The demo brand holds 16 months of synthetic Search Console and GA4 history. Nothing is pulled from real accounts and the paid tools are never called for it."
              : `A connection counts only after a live check: the property is ${brand}'s, it holds history, a test pull returned rows, and each tool key has credit. Every connection is optional: the agents write from the brief and the brand's website alone, and write better with these.`}
          </p>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {LEGEND.map((st) => {
              const s = STATE[st];
              return <span key={st} className={cn("inline-flex items-center gap-1.5 rounded-full border bg-card/70 px-2.5 py-1 text-xs font-semibold backdrop-blur")}><s.icon className={cn("size-3.5", s.text)} /> <span className="tabular">{count(st)}</span> {s.label.toLowerCase()}</span>;
            })}
          </div>
          <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-5">
            {required.map((i) => <StatusDot key={i.key} item={i} />)}
          </div>
        </div>
        <div className="flex shrink-0 flex-col gap-2 lg:w-64">
          {canGo ? (
            <Button asChild variant="brand" size="lg"><Link href={builderHref}><Workflow /> Content builder <ArrowRight /></Link></Button>
          ) : (
            <Button variant="brand" size="lg" disabled><Workflow /> Content builder <ArrowRight /></Button>
          )}
          <p className="text-xs text-muted-foreground">
            {o.demo ? "Demo data is already loaded." : all ? "Everything the agents can use is in place." : "You can continue now — the agents work from the brief and the website, and say what they could not see."}
          </p>
        </div>
      </div>
      {!o.demo && r.missing.length > 0 && (
        <div className="mt-5 rounded-2xl border bg-card/70 p-4 backdrop-blur">
          <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">What the agents will go without</p>
          <ul className="mt-2 grid gap-2 md:grid-cols-2">
            {r.missing.map((m) => (
              <li key={m.key} className="flex gap-2 text-sm">
                <CircleDashed className="mt-0.5 size-4 shrink-0 text-amber-600" />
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
    if (sp.get("ok")) toast.success("Signed in with Google", { description: "Now pick this brand's property on the OAuth tab of the card and check it." });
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
      toast.success("Pulling Search Console and GA4 for this brand");
      setTimeout(() => document.getElementById("pull-data")?.scrollIntoView({ behavior: "smooth", block: "center" }), 100);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const header = (
    <PageHeader
      title="Connect accounts"
      description="Optional, and recommended: the brand's own search and analytics data, its social profiles, and the data tools the agents can call. Windsor.ai first; a key you create if you'd rather go direct; a Google sign-in only as a last resort. No password is ever asked for, and every connection is checked live before it counts."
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
          const by = (k: string) => o.items.find((i) => i.key === k)!;
          const card = (i: OverviewItem, compact = false) => <div key={i.key} id={`c-${i.key}`} className="scroll-mt-24"><ConnectionCard item={i} overview={o} brand={brand} onChange={state.reload} compact={compact} /></div>;
          const optional = o.items.filter((i) => i.group === "optional");
          const relevant = optional.filter((i) => i.applies);
          const notNeeded = optional.filter((i) => !i.applies);
          const keyReload = o.items.filter((i) => i.kind === "key").map((i) => `${i.key}:${i.state}:${i.connection?.updated_at ?? ""}`).join("|");
          const canGo = true;
          return (
            <div className="flex flex-col gap-8">
              <Readiness o={o} builderHref={`/builder?c=${campaign.id}`} brand={brand} />

              <section className="flex flex-col gap-4">
                <SectionHead
                  title="The brand's own data"
                  text="Search Console shows which queries and pages already bring readers; GA4 shows which pages hold them. The past-content and keyword agents use both to decide what to write and what to leave alone."
                  right={<Badge variant="outline"><ShieldCheck /> Read-only — nothing is ever changed in an account</Badge>}
                />
                <WindsorKey creds={o.credentials} onChange={state.reload} disabled={false} />
                <div className="grid items-start gap-4 lg:grid-cols-2">{[by("gsc"), by("ga4")].map((i) => card(i))}</div>
              </section>

              <PullPanel key={pullKey} overview={o} onChange={state.reload} />

              <section className="flex flex-col gap-4">
                <SectionHead
                  title="Data tools"
                  text="Paid tools reached with an API key from the shared credential store or this brand's vault. DataForSEO finds the pages that rank for each keyword so the competitor agent can read them; Apify reads past social posts and sites that need a browser. Their figures are third-party estimates and are labelled so."
                  right={<Badge variant="outline"><Lock /> Keys are never shown again once saved</Badge>}
                />
                <div className="grid items-start gap-4 lg:grid-cols-3">{["dataforseo", "ahrefs", "apify"].map((k) => card(by(k)))}</div>
                <EstimatePanel campaignId={campaign.id} reloadKey={keyReload} />
              </section>

              <section className="flex flex-col gap-4">
                <SectionHead title="Also available" text="Listed so nothing is hidden. Each is yours to add or leave — the agents run without them and say what they could not see." />
                <div className="grid items-start gap-3 md:grid-cols-2 xl:grid-cols-3">{relevant.map((i) => card(i, true))}</div>
                {notNeeded.length > 0 && (
                  <>
                    <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Not needed for this brief</p>
                    <div className="grid items-start gap-3 md:grid-cols-2 xl:grid-cols-3">{notNeeded.map((i) => card(i, true))}</div>
                  </>
                )}
              </section>

              <section className="brand-gradient relative flex flex-col items-start justify-between gap-4 overflow-hidden rounded-3xl p-6 text-white sm:flex-row sm:items-center sm:p-8">
                <div>
                  <p className="font-display text-xl font-bold tracking-tight sm:text-2xl">Next: the content builder</p>
                  <p className="mt-1 max-w-2xl text-sm text-white/85">
                    {o.demo ? "The demo brand is ready to go."
                      
                      : o.readiness.missing.length ? `${o.readiness.requiredReady} of ${o.readiness.required} recommended connections are usable. Not connected: ${o.readiness.missing.map((m) => m.label).join(", ")} — the agents run on what they have and list each gap.`
                      : o.readiness.limited ? "Every recommended connection works; the limits shown above are stated wherever they matter."
                      : "Every recommended connection is connected and ready."}
                  </p>
                </div>
                {canGo ? (
                  <Button asChild size="lg" variant="secondary" className="shrink-0"><Link href={`/builder?c=${campaign.id}`}><Workflow /> Content builder <ArrowRight /></Link></Button>
                ) : (
                  <Button size="lg" variant="secondary" disabled className="shrink-0"><Workflow /> Content builder <ArrowRight /></Button>
                )}
              </section>
            </div>
          );
        }}
      </Async>
    </>
  );
}
