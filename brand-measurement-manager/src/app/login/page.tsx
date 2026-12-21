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
  const [state, setState] = React.useState<{ needsSetup: boolean; gatewayEmail?: string | null } | null>(null);
  const [loadErr, setLoadErr] = React.useState<ApiClientError | null>(null);
  const [f, setF] = React.useState({ agencyName: "", name: "", email: "", password: "", loadDemo: true });
  const [err, setErr] = React.useState<ApiClientError | null>(null);
  const [busy, setBusy] = React.useState(false);
  // Password reset: null = signing in; otherwise the code has been written to this file on the machine running the app.
  const [reset, setReset] = React.useState<{ file: string; minutes: number } | null>(null);
  const [r, setR] = React.useState({ code: "", password: "", again: "" });

  async function startReset() {
    setBusy(true);
    setErr(null);
    try {
      setReset(await api.post<{ file: string; minutes: number }>("/api/auth/reset/request", {}));
      setR({ code: "", password: "", again: "" });
    } catch (e) {
      setErr(e as ApiClientError);
    }
    setBusy(false);
  }
  async function finishReset(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    if (r.password !== r.again) return setErr({ message: "The two passwords are not the same", fields: { again: "Type the same password again" } } as unknown as ApiClientError);
    setBusy(true);
    try {
      await api.post("/api/auth/reset/confirm", { email: f.email, code: r.code, password: r.password });
      window.location.assign(next);
    } catch (e) {
      setErr(e as ApiClientError);
      setBusy(false);
    }
  }

  const load = React.useCallback(() => {
    setLoadErr(null);
    api.get<{ needsSetup: boolean; signedIn: boolean; gatewayEmail: string | null }>("/api/auth/state")
      .then((s) => (s.signedIn ? router.replace(next) : setState(s)))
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

  // Signed in to the Apps Dashboard, but no brand here is allotted to them yet.
  if (state.gatewayEmail && !setup)
    return (
      <div className="mb-2">
        <h1 className="font-display text-3xl font-bold tracking-tight">No brand for you yet</h1>
        <p className="mt-1.5 text-sm text-muted-foreground">
          You're signed in to the Apps Dashboard as <strong>{state.gatewayEmail}</strong>, but no Brand Measurement Manager brand is
          allotted to you yet. Ask an admin to tick your brands under Admin → Brand Measurement Manager brands, then reload this page.
        </p>
      </div>
    );

  if (reset)
    return (
      <form onSubmit={finishReset} className="flex flex-col gap-4" noValidate>
        <div className="mb-2">
          <h1 className="font-display text-3xl font-bold tracking-tight">Reset your password</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            A one-time code has been written to a file on the computer this app runs on. Open it, then type the code here. It is valid for {reset.minutes} minutes.
          </p>
        </div>
        <div className="rounded-xl border bg-muted/40 p-3 text-xs">
          <div className="font-semibold text-foreground">The file</div>
          <code className="mt-1 block break-all text-muted-foreground">{reset.file}</code>
          <div className="mt-2 text-muted-foreground">It also lists the sign-in emails of this workspace — check yours is spelled the same way.</div>
        </div>
        <Field label="Work email" error={fe.email}>
          <Input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} autoComplete="email" aria-invalid={!!fe.email} required />
        </Field>
        <Field label="Reset code" error={fe.code}>
          <Input value={r.code} onChange={(e) => setR({ ...r, code: e.target.value })} placeholder="XXXXX-XXXXX" autoComplete="one-time-code" autoCapitalize="characters" spellCheck={false} aria-invalid={!!fe.code} required autoFocus />
        </Field>
        <Field label="New password" error={fe.password} hint="At least 10 characters.">
          <Input type="password" value={r.password} onChange={(e) => setR({ ...r, password: e.target.value })} autoComplete="new-password" aria-invalid={!!fe.password} required />
        </Field>
        <Field label="New password again" error={fe.again}>
          <Input type="password" value={r.again} onChange={(e) => setR({ ...r, again: e.target.value })} autoComplete="new-password" aria-invalid={!!fe.again} required />
        </Field>
        {err && !Object.keys(fe).length && <ErrorState error={err} compact />}
        <Button type="submit" variant="brand" size="lg" loading={busy} className="mt-1">
          Set password and sign in <ArrowRight />
        </Button>
        <div className="flex items-center justify-between text-sm">
          <button type="button" className="font-medium text-primary underline-offset-4 hover:underline" onClick={() => { setReset(null); setErr(null); }}>Back to sign in</button>
          <button type="button" className="font-medium text-primary underline-offset-4 hover:underline disabled:opacity-50" disabled={busy} onClick={startReset}>Write a new code</button>
        </div>
      </form>
    );

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <div className="mb-2">
        <h1 className="font-display text-3xl font-bold tracking-tight">{setup ? "Set up your workspace" : "Welcome back"}</h1>
        <p className="mt-1.5 text-sm text-muted-foreground">
          {setup ? "Create the agency account. Each brand you brief becomes its own workspace." : "Sign in to your Brand Measurement Manager workspace."}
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
      {setup && (
        <div className="flex items-start gap-3 rounded-xl border bg-muted/40 p-3">
          <Checkbox id="demo" checked={f.loadDemo} onCheckedChange={(v) => setF({ ...f, loadDemo: v === true })} className="mt-0.5" />
          <Label htmlFor="demo" className="cursor-pointer font-normal">
            <span className="font-semibold">Load a demo brand</span>
            <span className="block text-xs text-muted-foreground">A synthetic brand, “Voltra Motors”, with a year of Meta and Google Ads, GA4, Search Console, organic social and a lead sheet — clearly labelled as demo data — so the data refresh can be run and every screen has something to show.</span>
          </Label>
        </div>
      )}
      {err && !Object.keys(fe).length && <ErrorState error={err} compact />}
      <Button type="submit" variant="brand" size="lg" loading={busy} className="mt-1">
        {setup ? "Create workspace" : "Sign in"} <ArrowRight />
      </Button>
      {!setup && (
        <button type="button" className="self-center text-sm font-medium text-primary underline-offset-4 hover:underline disabled:opacity-50" disabled={busy} onClick={startReset}>
          Forgot your password? Reset it
        </button>
      )}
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
            From brief to measurement.<br />Every number traced.
          </h2>
          <p className="mt-4 text-lg text-white/75">Write the measurement brief, connect the brand's accounts, and a fixed, gated pipeline builds one canonical data layer — with every figure computed in code and traced to its source.</p>
          <ul className="mt-8 grid gap-3 text-sm">
            {[
              [Workflow, "A fixed pipeline whose stages each end in a gate: a failed check stops the run with a named reason instead of carrying a bad number forward"],
              [ListChecks, "Spend reconciled against each platform's own totals, and GA4 sessions set beside clicks"],
              [Filter, "Campaign names read into funnel stage, audience, geography and theme; currencies aligned"],
              [Activity, "Ask the data in words — the answer is computed from the stored rows, under a hard cost cap per run"],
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
        <p className="relative text-xs text-white/50">Brand Measurement Manager</p>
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
