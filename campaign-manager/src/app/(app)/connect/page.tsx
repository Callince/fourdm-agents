"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { ArrowRight, CircleAlert, CircleCheck, CircleDashed, CloudDownload, Loader2, PlugZap, Search, ShieldCheck, Workflow } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/form";
import { Async, LoadingBlock, Skeleton } from "@/components/ui/states";
import { api, useApi } from "@/lib/api";
import { CampaignPicker, NoCampaign, useCampaign } from "@/lib/campaign";
import { cn } from "@/lib/utils";
import { Ring, statusOf, type Overview, type OverviewItem } from "@/components/connect/bits";
import { WindsorKey } from "@/components/connect/credentials";
import { ConnectionCard } from "@/components/connect/connection-card";
import { PullPanel } from "@/components/connect/pull-panel";

function StatusDot({ item }: { item: OverviewItem }) {
  const s = statusOf(item.connection);
  const Icon = s === "ready" ? CircleCheck : s === "error" ? CircleAlert : s === "checking" ? Loader2 : CircleDashed;
  return (
    <a href={`#c-${item.key}`} className="flex items-center gap-2 rounded-xl border bg-card/70 px-3 py-2 text-sm font-semibold backdrop-blur transition-colors hover:bg-card">
      <Icon className={cn("size-4 shrink-0", s === "ready" ? "text-emerald-600" : s === "error" ? "text-destructive" : s === "checking" ? "animate-spin text-sky-600" : "text-muted-foreground")} />
      <span className="truncate">{item.label}</span>
    </a>
  );
}

/** Readiness header: how many of the four required sources are proven, and the way on to the builder. */
function Readiness({ o, builderHref, brand }: { o: Overview; builderHref: string; brand: string }) {
  const r = o.readiness;
  const required = o.items.filter((i) => i.group === "required");
  const all = r.requiredReady === r.required;
  const canGo = r.anyReady || o.demo;
  const headline = o.demo
    ? "Demo brand — running on bundled demo data"
    : all
      ? "All four required accounts are added and ready for analysis"
      : r.requiredReady
        ? `${r.requiredReady} of ${r.required} required accounts are ready for analysis`
        : r.optionalReady
          ? "No required account is ready yet"
          : "Connect this brand's first-party data";
  return (
    <section className="mesh relative overflow-hidden rounded-3xl border p-5 sm:p-7 animate-fade-up">
      <div className="flex flex-col gap-6 lg:flex-row lg:items-center">
        <Ring value={r.requiredReady} total={r.required} />
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-xl font-bold tracking-tight sm:text-2xl">{headline}</h2>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            {o.demo
              ? "Nothing is pulled from real accounts for the demo brand. Open the builder to see the full workflow on demo data."
              : `An account counts as ready only after a live check has pulled ${brand}'s own rows from it.${r.optionalReady ? ` ${r.optionalReady} optional source${r.optionalReady === 1 ? " is" : "s are"} also ready.` : ""}`}
          </p>
          <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4">
            {required.map((i) => <StatusDot key={i.key} item={i} />)}
          </div>
        </div>
        <div className="flex shrink-0 flex-col gap-2 lg:w-64">
          {canGo ? (
            <Button asChild variant="brand" size="lg"><Link href={builderHref}><Workflow /> Campaign builder <ArrowRight /></Link></Button>
          ) : (
            <Button variant="brand" size="lg" disabled><Workflow /> Campaign builder <ArrowRight /></Button>
          )}
          <p className="text-xs text-muted-foreground">
            {o.demo ? "Demo data is already loaded." : !canGo ? "Enabled once at least one account is ready. The builder runs with gaps, but it needs something to work from." : all ? "Everything the builder needs is in place." : "You can continue now — the builder runs with gaps and says what is missing."}
          </p>
        </div>
      </div>
      {!o.demo && r.missing.length > 0 && r.missing.length < r.required + 1 && (
        <div className="mt-5 rounded-2xl border bg-card/70 p-4 backdrop-blur">
          <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">What the builder will go without</p>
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

function OptionalGroup({ o, brand, onChange }: { o: Overview; brand: string; onChange: () => void }) {
  const items = o.items.filter((i) => i.group === "optional");
  const cats = [...new Set(items.map((i) => i.category))];
  const [cat, setCat] = React.useState<string>("All");
  const [q, setQ] = React.useState("");
  const shown = items
    .filter((i) => (cat === "All" || i.category === cat) && (!q || `${i.label} ${i.use} ${i.category}`.toLowerCase().includes(q.toLowerCase())))
    .sort((a, b) => Number(!!b.connection) - Number(!!a.connection));
  const connected = items.filter((i) => i.connection).length;
  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h2 className="font-display text-lg font-bold tracking-tight">Other accounts you can add</h2>
          <p className="mt-0.5 max-w-2xl text-sm text-muted-foreground">Entirely at your discretion — {items.length} more sources Windsor.ai offers{connected ? `, ${connected} connected` : ""}. Paid platforms feed the past-campaign analysis; the rest are access-checked and listed so nothing is hidden.</p>
        </div>
        <div className="relative w-full lg:w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a source" className="pl-9" aria-label="Find a source" />
        </div>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {["All", ...cats].map((c) => (
          <button key={c} type="button" aria-pressed={cat === c} onClick={() => setCat(c)} className={cn("cursor-pointer rounded-full border px-3 py-1 text-xs font-semibold transition-colors", cat === c ? "border-transparent bg-foreground text-background" : "bg-card text-muted-foreground hover:text-foreground")}>
            {c} <span className="tabular opacity-70">{c === "All" ? items.length : items.filter((i) => i.category === c).length}</span>
          </button>
        ))}
      </div>
      {shown.length ? (
        <div className="grid items-start gap-3 md:grid-cols-2 xl:grid-cols-3">
          {shown.map((i) => <div key={i.key} id={`c-${i.key}`} className="scroll-mt-24"><ConnectionCard item={i} overview={o} brand={brand} onChange={onChange} compact /></div>)}
        </div>
      ) : (
        <p className="rounded-2xl border border-dashed p-6 text-center text-sm text-muted-foreground">No source matches “{q}”.</p>
      )}
    </section>
  );
}

export default function ConnectPage() {
  const { campaign, campaigns, campaignId, loading } = useCampaign();
  const state = useApi<Overview>("/api/connect");
  const sp = useSearchParams();
  const router = useRouter();

  // Coming back from an OAuth sign-in: say what happened, once, then clean the URL.
  React.useEffect(() => {
    const provider = sp.get("oauth");
    if (!provider) return;
    const name = provider === "google" ? "Google" : "Facebook";
    if (sp.get("ok")) toast.success(`Signed in with ${name}`, { description: "Now pick this brand's account on the OAuth tab of the card and check access." });
    else toast.error(`${name} sign-in didn't complete`, { description: sp.get("error") ?? undefined, duration: 12000 });
    router.replace(campaignId ? `/connect?c=${campaignId}` : "/connect");
  }, [sp]); // eslint-disable-line react-hooks/exhaustive-deps

  // While any check is running, keep the page fresh.
  const checking = state.data?.items.some((i) => i.connection?.status === "checking") ?? false;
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
      toast.success("Pulling data from every connected account");
      setTimeout(() => document.getElementById("pull-data")?.scrollIntoView({ behavior: "smooth", block: "center" }), 100);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const header = (
    <PageHeader
      title="Connect accounts"
      description="Bring in the brand's first-party data. Windsor.ai first; a pasted token or key if you'd rather go direct; OAuth sign-in only as a last resort. Every account is checked live before it counts."
      icon={PlugZap}
      accent="var(--m-connect)"
      actions={<>
        <CampaignPicker campaigns={campaigns} campaign={campaign} />
        {state.data?.readiness.anyReady && !state.data.demo && <Button variant="brand" onClick={pullNow}><CloudDownload /> Pull data</Button>}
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
        {(o) => (
          <div className="flex flex-col gap-8">
            <Readiness o={o} builderHref={`/builder?c=${campaign.id}`} brand={brand} />

            <WindsorKey creds={o.credentials} onChange={state.reload} disabled={o.demo} />

            <section className="flex flex-col gap-4">
              <div className="flex flex-wrap items-end justify-between gap-2">
                <div>
                  <h2 className="font-display text-lg font-bold tracking-tight">Required accounts</h2>
                  <p className="mt-0.5 text-sm text-muted-foreground">The four sources the campaign builder is designed around.</p>
                </div>
                <Badge variant="outline"><ShieldCheck /> Read-only everywhere — this page never changes anything in an ad account</Badge>
              </div>
              <div className="grid items-start gap-4 lg:grid-cols-2">
                {o.items.filter((i) => i.group === "required").map((i) => (
                  <div key={i.key} id={`c-${i.key}`} className="scroll-mt-24"><ConnectionCard item={i} overview={o} brand={brand} onChange={state.reload} /></div>
                ))}
              </div>
            </section>

            <PullPanel key={pullKey} overview={o} onChange={state.reload} />

            <OptionalGroup o={o} brand={brand} onChange={state.reload} />

            <section className="flex flex-col items-start justify-between gap-4 rounded-3xl border bg-card p-5 sm:flex-row sm:items-center sm:p-6">
              <div>
                <p className="font-display text-lg font-bold tracking-tight">Next: build the campaign</p>
                <p className="mt-0.5 max-w-2xl text-sm text-muted-foreground">
                  {o.demo ? "The demo brand is ready to go." : o.readiness.anyReady ? (o.readiness.missing.length ? `Ready with ${o.readiness.requiredReady + o.readiness.optionalReady} source(s). Still missing: ${o.readiness.missing.map((m) => m.label).join(", ")} — the builder will say so where it matters.` : "All four required accounts are ready.") : "Connect at least one account above and let its check pass."}
                </p>
              </div>
              {o.readiness.anyReady || o.demo ? (
                <Button asChild variant="brand" size="lg" className="shrink-0"><Link href={`/builder?c=${campaign.id}`}><Workflow /> Campaign builder <ArrowRight /></Link></Button>
              ) : (
                <Button variant="brand" size="lg" disabled className="shrink-0"><Workflow /> Campaign builder <ArrowRight /></Button>
              )}
            </section>
          </div>
        )}
      </Async>
    </>
  );
}
