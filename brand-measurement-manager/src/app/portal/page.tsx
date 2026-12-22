"use client";
import * as React from "react";
import { ArrowRight } from "lucide-react";
import { Logo } from "@/components/logo";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/form";
import { ErrorState, LoadingBlock } from "@/components/ui/states";
import { api, ApiClientError } from "@/lib/api";

// The client sign-in: a client of the agency signs in here (not at /login) and then uses the app itself, read-only, for
// the brands an agency admin ticked for them on the Clients page. Signed in already: straight to the Overview.
export default function PortalPage() {
  const [signedIn, setSignedIn] = React.useState<boolean | undefined>(undefined);
  const [loadErr, setLoadErr] = React.useState<ApiClientError | null>(null);
  const load = React.useCallback(() => {
    setLoadErr(null);
    api.get("/api/portal/me").then(() => setSignedIn(true)).catch((e: ApiClientError) => (e.status === 401 ? setSignedIn(false) : setLoadErr(e)));
  }, []);
  React.useEffect(load, [load]);
  React.useEffect(() => { if (signedIn) window.location.replace("/overview"); }, [signedIn]);

  if (loadErr) return <Frame narrow><ErrorState error={loadErr} onRetry={load} /></Frame>;
  if (signedIn !== false) return <Frame narrow><LoadingBlock /></Frame>;
  return <Frame narrow><SignIn onDone={() => setSignedIn(true)} /></Frame>;
}

function Frame({ children, narrow }: { children: React.ReactNode; narrow?: boolean }) {
  return (
    <main className="min-h-dvh bg-background px-4 py-10">
      <div className={narrow ? "mx-auto max-w-sm" : "mx-auto max-w-5xl"}>
        <div className="mb-8"><Logo /></div>
        {children}
      </div>
    </main>
  );
}

function SignIn({ onDone }: { onDone: () => void }) {
  const [f, setF] = React.useState({ email: "", password: "" });
  const [err, setErr] = React.useState<ApiClientError | null>(null);
  const [busy, setBusy] = React.useState(false);
  const fe = err?.fields ?? {};
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await api.post("/api/portal/login", f);
      onDone();
    } catch (x) {
      setErr(x as ApiClientError);
    }
    setBusy(false);
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <div className="mb-2">
        <h1 className="font-display text-3xl font-bold tracking-tight">Client portal</h1>
        <p className="mt-1.5 text-sm text-muted-foreground">Sign in with the email and password your agency gave you to see your brands&apos; results.</p>
      </div>
      <Field label="Email" error={fe.email}>
        <Input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} autoComplete="email" aria-invalid={!!fe.email} required autoFocus />
      </Field>
      <Field label="Password" error={fe.password}>
        <Input type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete="current-password" aria-invalid={!!fe.password} required />
      </Field>
      {err && !Object.keys(fe).length && <ErrorState error={err} compact />}
      <Button type="submit" variant="brand" size="lg" loading={busy} className="mt-1">Sign in <ArrowRight /></Button>
    </form>
  );
}
