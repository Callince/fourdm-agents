"use client";
import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowRight, Activity, Filter, ListChecks, Workflow } from "lucide-react";
import { Logo } from "@/components/logo";
import { Button } from "@/components/ui/button";
import { Field, Input, Checkbox, Label } from "@/components/ui/form";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { api, ApiClientError } from "@/lib/api";

function Form() {
  const router = useRouter();
  const next = useSearchParams().get("next") || "/overview";
  const [state, setState] = React.useState<{ needsSetup: boolean } | null>(null);
  const [loadErr, setLoadErr] = React.useState<ApiClientError | null>(null);
  const [f, setF] = React.useState({ agencyName: "", name: "", email: "", password: "" });
  const [err, setErr] = React.useState<ApiClientError | null>(null);
  const [busy, setBusy] = React.useState(false);

  const load = React.useCallback(() => {
    setLoadErr(null);
    api.get<{ needsSetup: boolean; signedIn: boolean }>("/api/auth/state")
      .then((s) => (s.signedIn ? router.replace(next) : s.needsSetup ? setState(s) : window.location.replace(`/api/auth/auto?next=${encodeURIComponent(next)}`)))
      .catch(setLoadErr);
  }, [router, next]);
  React.useEffect(load, [load]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      if (state?.needsSetup) await api.post("/api/auth/setup", f);
      else await api.post("/api/auth/login", { email: f.email, password: f.password });
      // Full navigation: the server layout must re-read the new session cookie.
      window.location.assign(state?.needsSetup ? "/overview" : next);
    } catch (e) {
      setErr(e as ApiClientError);
      setBusy(false);
    }
  }

  if (loadErr) return <ErrorState error={loadErr} onRetry={load} />;
  if (!state) return <div className="space-y-3"><Skeleton className="h-8 w-2/3" /><Skeleton className="h-10" /><Skeleton className="h-10" /><Skeleton className="h-10" /></div>;
  const setup = state.needsSetup;
  const fe = err?.fields ?? {};

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <div className="mb-2">
        <h1 className="font-display text-3xl font-bold tracking-tight">{setup ? "Set up your workspace" : "Welcome back"}</h1>
        <p className="mt-1.5 text-sm text-muted-foreground">
          {setup ? "Create the agency account. Each brand you brief becomes its own workspace." : "Sign in to your Strategy Builder workspace."}
        </p>
      </div>
      {setup && (
        <>
          <Field label="Agency or company name" error={fe.agencyName}>
            <Input value={f.agencyName} onChange={(e) => setF({ ...f, agencyName: e.target.value })} placeholder="e.g. 4D Digital" autoComplete="organization" aria-invalid={!!fe.agencyName} required />
          </Field>
          <Field label="Your name" error={fe.name}>
            <Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoComplete="name" aria-invalid={!!fe.name} required />
          </Field>
        </>
      )}
      <Field label="Work email" error={fe.email}>
        <Input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} autoComplete="email" aria-invalid={!!fe.email} required autoFocus={!setup} />
      </Field>
      <Field label="Password" error={fe.password} hint={setup ? "At least 10 characters." : undefined}>
        <Input type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete={setup ? "new-password" : "current-password"} aria-invalid={!!fe.password} required />
      </Field>
      {err && !Object.keys(fe).length && <ErrorState error={err} compact />}
      <Button type="submit" variant="brand" size="lg" loading={busy} className="mt-1">
        {setup ? "Create workspace" : "Sign in"} <ArrowRight />
      </Button>
    </form>
  );
}

export default function LoginPage() {
  return (
    <div className="grid min-h-dvh lg:grid-cols-[1.05fr_1fr]">
      <section className="relative hidden overflow-hidden bg-[#0b0718] text-white lg:flex lg:flex-col lg:justify-between lg:p-12">
        <div className="pointer-events-none absolute inset-0 opacity-90" style={{ background: "radial-gradient(40rem 30rem at 10% 10%, rgba(124,58,237,.55), transparent 60%), radial-gradient(36rem 26rem at 90% 30%, rgba(219,39,119,.45), transparent 60%), radial-gradient(40rem 30rem at 50% 110%, rgba(249,115,22,.35), transparent 60%)" }} />
        <div className="relative"><Logo className="[&_span:last-child]:text-white" /></div>
        <div className="relative max-w-lg">
          <h2 className="font-display text-5xl font-bold leading-[1.05] tracking-tight">
            From brief to brand strategy.<br />Researched and written by sixteen agents.
          </h2>
          <p className="mt-4 text-lg text-white/75">Brief one brand or a group of up to five. The agents read each brand across its digital ecosystem, audit it, track its competitors and its category, apply how every platform ranks content, and write the strategy.</p>
          <ul className="mt-8 grid gap-3 text-sm">
            {[
              [Workflow, "Brand understanding, brand audit, competitive track, category tracker and algorithm intelligence — measured, not guessed"],
              [ListChecks, "Ten strategy builders: brand, technical, SEO, social, content, narrative, PR, design, creative ideas and brand winners"],
              [Filter, "One consolidated strategy — per brand and at group level — with roadmap, measurement and action plan"],
              [Activity, "Word, PowerPoint and Excel downloads; every figure traceable to what was read"],
            ].map(([I, t], i) => {
              const Icon = I as typeof Workflow;
              return (
                <li key={i} className="flex items-center gap-3 rounded-xl bg-white/5 p-3 ring-1 ring-white/10 backdrop-blur">
                  <Icon className="size-5 shrink-0 text-fuchsia-300" /> <span className="text-white/85">{t as string}</span>
                </li>
              );
            })}
          </ul>
        </div>
        <p className="relative text-xs text-white/50">Strategy Builder</p>
      </section>
      <section className="mesh flex items-center justify-center p-6 sm:p-10">
        <div className="w-full max-w-md">
          <div className="mb-8 lg:hidden"><Logo /></div>
          <div className="rounded-3xl border bg-card/90 p-6 shadow-xl shadow-violet-500/5 backdrop-blur sm:p-8">
            <React.Suspense fallback={<Skeleton className="h-64" />}>
              <Form />
            </React.Suspense>
          </div>
        </div>
      </section>
    </div>
  );
}
