"use client";
import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { ArrowLeft, ArrowRight, Check, CircleDashed, Settings as SettingsIcon, Rocket } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Async, Skeleton } from "@/components/ui/states";
import { api, useApi, type ApiState } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useShell } from "@/components/shell/app-shell";
import { CapabilityPanel, GtmCard, ImportCard, ModeChooser, type Setup } from "@/components/install/no-tag-panel";
import type { SettingsData, SetupState, SetupStep } from "./_c/types";
import { BrandPanel } from "./_c/brand";
import { DomainPanel } from "./_c/domain";
import { InstallPanel, LiveEventsCard, SnippetCard } from "./_c/install";
import { ConsentEventsPanel } from "./_c/consent";
import { CredentialsPanel } from "./_c/credentials";
import { ModelsPanel } from "./_c/models";
import { TeamPanel } from "./_c/team";
import { PipelinePanel } from "./_c/pipeline";
import { AdsPanel } from "./_c/ads";
import { CalendarPanel } from "./_c/calendar-panel";
import { MentionsPanel } from "./_c/mentions-panel";

/**
 * The setup wizard.
 *
 * Step 1 is "can you put a tag on the site?" — the answer reshapes everything after it, because it
 * decides whether a DNS record is part of this brand's setup at all. The step list, its copy, what
 * is optional and how progress is scored all come from the server (`setupState`), so the wizard and
 * the API can never disagree about how much work is left.
 */
function Wizard({ data, reload }: { data: SettingsData; reload: () => void }) {
  const setup = data.setup;
  const steps = React.useMemo(() => setup.steps.filter((s) => s.applies), [setup.steps]);
  const settled = (s: SetupStep) => s.done || (s.key === "domain" && Boolean(s.testMode));
  const [key, setKey] = React.useState<string>(() => (setup.next?.key ?? steps.find((s) => !settled(s))?.key ?? steps[0].key));
  const i = Math.max(0, steps.findIndex((s) => s.key === key));
  const step = steps[i];
  const phase1 = steps.filter((s) => s.phase === 1);
  const requiredLeft = setup.progress.total - setup.progress.done;
  const canContinue = settled(step) || step.optional || step.key === "install" || step.key === "outcomes";
  const modeApi = useApi<Setup>("/api/ingest/import/setup");

  async function next() {
    try {
      const reviewed = step.key === "team" ? "team_reviewed" : step.key === "install" ? "install_reviewed" : undefined;
      await api.post("/api/settings/step", { step: Math.min(12, i + 2), reviewed });
      reload();
      if (i < steps.length - 1) setKey(steps[i + 1].key);
      else toast.success(requiredLeft > 0 ? "Saved — the steps still open are listed above" : "Setup complete — your brand is ready");
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <Card className="overflow-hidden">
        <div className="brand-gradient h-1 transition-all duration-500" style={{ width: `${setup.progress.pct ?? 0}%` }} />
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-3 pt-3">
          <p className="text-sm font-semibold">
            {requiredLeft === 0 ? "Everything this brand needs is done" : `${setup.progress.done} of ${setup.progress.total} done`}
            <span className="ml-1 font-normal text-muted-foreground">
              {requiredLeft === 0
                ? setup.optionalRemaining > 0
                  ? ` · ${setup.optionalRemaining} optional extra${setup.optionalRemaining > 1 ? "s" : ""} left, whenever you need them`
                  : ""
                : " · these are the in-app steps; nothing here needs a key or DNS"}
            </span>
          </p>
          {setup.next && <p className="text-xs text-muted-foreground">Next: <b className="text-foreground">{setup.next.label}</b> — {setup.next.unlocks}</p>}
        </div>
        <ol className="grid grid-cols-3 gap-1 p-3 sm:grid-cols-5 lg:grid-cols-9" aria-label="Setup steps">
          {steps.map((s, idx) => {
            const ok = settled(s);
            return (
              <li key={s.key}>
                <button onClick={() => setKey(s.key)} aria-current={idx === i ? "step" : undefined}
                  className={cn("flex w-full items-center gap-2 rounded-xl p-2 text-left transition", idx === i ? "bg-secondary" : "hover:bg-muted")}>
                  <span className={cn("grid size-7 shrink-0 place-items-center rounded-full text-xs font-bold",
                    ok ? "bg-emerald-500 text-white" : idx === i ? "bg-primary text-white" : s.optional ? "border bg-card text-muted-foreground" : "bg-muted text-muted-foreground")}>
                    {ok ? <Check className="size-4" /> : s.phase === 1 ? phase1.findIndex((p) => p.key === s.key) + 1 : <CircleDashed className="size-4" />}
                  </span>
                  <span className="hidden min-w-0 flex-col md:flex">
                    <span className="truncate text-xs font-semibold">{s.label}</span>
                    {s.optional && <span className="text-[10px] uppercase tracking-wide text-muted-foreground">Optional</span>}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      </Card>
      <div>
        <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
          {step.phase === 1 ? `Start here · step ${phase1.findIndex((p) => p.key === step.key) + 1} of ${phase1.length}` : "Optional · connect the outside world"}
        </p>
        <h2 className="font-display text-xl font-bold">{step.label}</h2>
        <p className="max-w-3xl text-sm text-muted-foreground">{step.body}</p>
        <p className="mt-1 max-w-3xl text-sm"><span className="text-muted-foreground">What this gives you:</span> {step.unlocks}</p>
      </div>
      <div className="animate-fade-up" key={step.key}>
        {step.key === "collection" && <CollectionStep state={modeApi} reload={() => { modeApi.reload(); reload(); }} mode={setup.mode} answered={setup.modeAnswered} />}
        {step.key === "brand" && <BrandPanel data={data} onSaved={reload} />}
        {step.key === "domain" && <DomainPanel data={data} onChange={reload} optional={step.optional} />}
        {step.key === "install" && <InstallStep data={data} state={modeApi} reload={() => { modeApi.reload(); reload(); }} mode={setup.mode} />}
        {step.key === "consent" && <ConsentEventsPanel data={data} onSaved={reload} mode="consent" />}
        {step.key === "events" && <ConsentEventsPanel data={data} onSaved={reload} mode="events" />}
        {step.key === "credentials" && <CredentialsPanel onChange={reload} />}
        {step.key === "team" && <TeamPanel onChange={reload} />}
        {step.key === "outcomes" && <OutcomesStep />}
      </div>
      <div className="sticky bottom-3 z-10 flex items-center justify-between gap-3 rounded-2xl border bg-card/90 p-3 shadow-lg backdrop-blur">
        <Button variant="ghost" onClick={() => setKey(steps[Math.max(0, i - 1)].key)} disabled={i === 0}><ArrowLeft /> Back</Button>
        <p className="hidden text-center text-xs text-muted-foreground sm:block">
          {!canContinue && step.key === "collection"
            ? "Pick one of the three — it decides what the rest of setup asks you for."
            : !canContinue
              ? "Save this step to continue."
              : step.optional
                ? "Optional — skip it and come back when you need it."
                : requiredLeft === 0
                  ? "Everything's set."
                  : `${requiredLeft} step${requiredLeft > 1 ? "s" : ""} left after this.`}
        </p>
        <Button variant="brand" onClick={next} disabled={!canContinue}>
          {i === steps.length - 1 ? <>Finish <Rocket /></> : step.key === "install" && !step.done ? <>I&apos;ve done this <ArrowRight /></> : <>Continue <ArrowRight /></>}
        </Button>
      </div>
    </div>
  );
}

/** Step 1 — the question that shapes the rest of setup. */
function CollectionStep({ state, reload, mode, answered }: { state: ApiState<Setup>; reload: () => void; mode: SetupState["mode"]; answered: boolean }) {
  return (
    <div className="flex flex-col gap-4">
      <Async state={state} loading={<Skeleton className="h-64 rounded-2xl" />}>
        {(d) => (
          <>
            <ModeChooser d={d} reload={reload} />
            {answered && (
              <Card className="p-5">
                <p className="font-display text-base font-semibold">
                  {mode === "none"
                    ? "Good — no DNS record, no developer, nothing to wait for"
                    : mode === "gtm"
                      ? "Good — the next step is a GTM tag, not a DNS record"
                      : "Good — you'll get the whole product"}
                </p>
                <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
                  {mode === "none"
                    ? "The tracking-domain step has been removed from your setup. From here: publish the consent notice, add your dealers, then import the leads and customers you already hold — that reaches a real, cited insight without a single credential."
                    : mode === "gtm"
                      ? "Paste one Custom HTML tag on All Pages (or import the container file) and everything works. The first-party CNAME becomes an optional improvement you can do later."
                      : "One script in the <head>, plus one CNAME so the identity cookie is first-party. If the DNS belongs to the client, you can continue without it and come back."}
                </p>
                <p className="mt-3 text-sm text-muted-foreground">
                  You can change this answer at any time — it only changes what Audience+ asks for and what it promises, never your data.
                </p>
              </Card>
            )}
            <CapabilityPanel state={d.state} />
          </>
        )}
      </Async>
    </div>
  );
}

/** Step — "how the data actually arrives", which is a different job in each mode. */
function InstallStep({ data, state, reload, mode }: { data: SettingsData; state: ApiState<Setup>; reload: () => void; mode: SetupState["mode"] }) {
  if (mode === "sdk")
    return (
      <div className="grid gap-4 lg:grid-cols-2">
        <SnippetCard data={data} />
        <LiveEventsCard />
      </div>
    );
  return (
    <Async state={state} loading={<Skeleton className="h-64 rounded-2xl" />}>
      {(d) =>
        mode === "gtm" ? (
          <div className="flex flex-col gap-4">
            <GtmCard gtm={d.gtm} />
            <LiveEventsCard />
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <ImportCard d={d} reload={reload} />
            <Card className="p-5">
              <p className="font-display text-base font-semibold">Already have analytics history?</p>
              <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
                GA4 and Search Console can be connected later for aggregate history and search demand — they need a Google sign-in, not a
                tag, and nothing in this step waits for them. Your own backend can also post events server-side (Settings → Install).
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button asChild variant="outline"><Link href="/connections">Open Connections</Link></Button>
                <Button asChild variant="ghost"><Link href="/settings?tab=install">Server-to-server events</Link></Button>
              </div>
            </Card>
          </div>
        )
      }
    </Async>
  );
}

function OutcomesStep() {
  return (
    <Card className="p-6">
      <p className="font-display text-lg font-semibold">Dealers first, then close-outs</p>
      <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
        Add your dealers or sales outlets before importing any leads — routing, SLA, the leaderboard and outcome coverage all hang off
        them, and leads that arrive with no dealer to go to sit unassigned. Then pick at least one way for closed deals to come back:
      </p>
      <ul className="mt-4 grid gap-3 sm:grid-cols-3">
        {[
          ["Dealer close-out links", "A no-login phone page per dealer: tap Won or Lost in two taps. Share it on WhatsApp."],
          ["Connect your DMS / CRM", "A signed webhook that sends won/lost the moment a deal closes."],
          ["Upload a CSV", "Import past or weekly close-outs; unmatched rows wait in an inbox."],
        ].map(([t, b]) => (
          <li key={t} className="rounded-xl border p-3 text-sm"><p className="font-semibold">{t}</p><p className="mt-1 text-muted-foreground">{b}</p></li>
        ))}
      </ul>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button asChild variant="brand"><Link href="/leads?tab=dealers">Add dealers</Link></Button>
        <Button asChild variant="outline"><Link href="/leads?tab=outcomes">Set up outcome capture</Link></Button>
      </div>
    </Card>
  );
}

export default function SettingsPage() {
  const shell = useShell();
  const router = useRouter();
  const path = usePathname();
  const sp = useSearchParams();
  const state = useApi<SettingsData>(shell.tenantId ? "/api/settings" : null);
  const isAdmin = shell.tenants.find((t) => t.id === shell.tenantId)?.role === "admin";
  // Land on the wizard while anything this brand actually needs is still open.
  const tab = sp.get("tab") ?? (state.data && (state.data.setup.progress.done < state.data.setup.progress.total) && !state.data.tenant.is_demo ? "setup" : "brand");
  const setTab = (t: string) => router.replace(`${path}?tab=${t}`, { scroll: false });
  if (!shell.tenantId) return <PageHeader title="Settings" description="Add a brand first." icon={SettingsIcon} accent="var(--m-settings)" />;
  return (
    <>
      <PageHeader title="Settings" description="Setup, tracking, consent, credentials, models and team for this brand." icon={SettingsIcon} accent="var(--m-settings)" />
      {!isAdmin && <p className="mb-4 rounded-xl bg-muted p-3 text-sm text-muted-foreground">You can view settings; changes need the admin role on this brand.</p>}
      <Async state={state} loading={<Skeleton className="h-96 rounded-2xl" />}>
        {(d) => (
          <Tabs value={tab} onValueChange={setTab}>
            <TabsList>
              <TabsTrigger value="setup">Setup wizard</TabsTrigger>
              <TabsTrigger value="brand">Brand & domain</TabsTrigger>
              <TabsTrigger value="install">Install</TabsTrigger>
              <TabsTrigger value="consent">Consent & events</TabsTrigger>
              <TabsTrigger value="ads">Ad accounts</TabsTrigger>
              <TabsTrigger value="data">Data inputs</TabsTrigger>
              <TabsTrigger value="credentials">Credentials</TabsTrigger>
              <TabsTrigger value="models">AI models</TabsTrigger>
              <TabsTrigger value="team">Team</TabsTrigger>
              <TabsTrigger value="pipeline">Data pipeline</TabsTrigger>
            </TabsList>
            <TabsContent value="setup"><Wizard data={d} reload={state.reload} /></TabsContent>
            <TabsContent value="brand"><div className="grid gap-4 xl:grid-cols-2"><BrandPanel data={d} onSaved={state.reload} /><DomainPanel data={d} onChange={state.reload} /></div></TabsContent>
            <TabsContent value="install"><InstallPanel data={d} /></TabsContent>
            <TabsContent value="consent"><ConsentEventsPanel data={d} onSaved={state.reload} /></TabsContent>
            <TabsContent value="ads">{tab === "ads" && <AdsPanel />}</TabsContent>
            <TabsContent value="data">
              {tab === "data" && (
                <div className="flex flex-col gap-6">
                  <section>
                    <h2 className="font-display text-lg font-semibold">Festival &amp; wedding-season calendar</h2>
                    <p className="mb-3 text-sm text-muted-foreground">Regional events that shape demand timing. Reference dates are pre-loaded — review them, add your own sales, launches or subsidy changes.</p>
                    <CalendarPanel />
                  </section>
                  <section>
                    <h2 className="font-display text-lg font-semibold">Brand mentions &amp; sentiment</h2>
                    <p className="mb-3 text-sm text-muted-foreground">News, reviews and social mentions — correlated with dealer-locator demand to measure the lag.</p>
                    <MentionsPanel />
                  </section>
                </div>
              )}
            </TabsContent>
            <TabsContent value="credentials">{tab === "credentials" && <CredentialsPanel />}</TabsContent>
            <TabsContent value="models">{tab === "models" && <ModelsPanel />}</TabsContent>
            <TabsContent value="team">{tab === "team" && <TeamPanel />}</TabsContent>
            <TabsContent value="pipeline">{tab === "pipeline" && <PipelinePanel />}</TabsContent>
          </Tabs>
        )}
      </Async>
    </>
  );
}
