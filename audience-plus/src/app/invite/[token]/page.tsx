"use client";
import * as React from "react";
import { useParams } from "next/navigation";
import { ArrowRight } from "lucide-react";
import { Logo } from "@/components/logo";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/form";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { api, useApi, type ApiClientError } from "@/lib/api";

export default function InvitePage() {
  const { token } = useParams<{ token: string }>();
  const inv = useApi<{ email: string; agency: string; role: string }>(`/api/invites/${token}`);
  const [f, setF] = React.useState({ name: "", password: "" });
  const [err, setErr] = React.useState<ApiClientError | null>(null);
  const [busy, setBusy] = React.useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await api.post(`/api/invites/${token}`, f);
      window.location.assign("/overview");
    } catch (e) {
      setErr(e as ApiClientError);
      setBusy(false);
    }
  }
  return (
    <div className="mesh grid min-h-dvh place-items-center p-6">
      <div className="w-full max-w-md rounded-3xl border bg-card/90 p-8 shadow-xl backdrop-blur">
        <Logo />
        {inv.loading ? <Skeleton className="mt-6 h-48" /> : inv.error ? <ErrorState className="mt-6" error={inv.error} /> : inv.data && (
          <form onSubmit={submit} className="mt-6 flex flex-col gap-4">
            <div>
              <h1 className="font-display text-2xl font-bold">Join {inv.data.agency}</h1>
              <p className="mt-1 text-sm text-muted-foreground">You were invited as <b>{inv.data.email}</b>.</p>
            </div>
            <Field label="Your name" error={err?.fields?.name}><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoComplete="name" required /></Field>
            <Field label="Choose a password" hint="At least 10 characters." error={err?.fields?.password}><Input type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete="new-password" required /></Field>
            {err && !err.fields && <ErrorState error={err} compact />}
            <Button type="submit" variant="brand" size="lg" loading={busy}>Accept invite <ArrowRight /></Button>
          </form>
        )}
      </div>
    </div>
  );
}
