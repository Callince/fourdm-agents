"use client";
import * as React from "react";
import { toast } from "sonner";
import { useRouter } from "next/navigation";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { api, type ApiClientError } from "@/lib/api";
import type { SettingsData } from "./types";

export function BrandPanel({ data, onSaved }: { data: SettingsData; onSaved: () => void }) {
  const router = useRouter();
  const t = data.tenant;
  const [f, setF] = React.useState({ name: t.name, domain: t.domain ?? "", industry: t.settings.industry ?? "", timezone: t.settings.timezone ?? "Asia/Kolkata", currency: t.settings.currency ?? "INR" });
  const [err, setErr] = React.useState<Record<string, string>>({});
  const [busy, setBusy] = React.useState(false);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr({});
    try {
      const r = await api.patch<{ domainChanged: boolean }>("/api/settings/brand", { ...f, domain: f.domain || undefined });
      toast.success(r.domainChanged ? "Saved — verify the new tracking domain next" : "Brand details saved");
      onSaved();
      router.refresh();
    } catch (e) {
      const x = e as ApiClientError;
      setErr(x.fields ?? { _: x.message });
      toast.error(x.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>Brand details</CardTitle>
        <CardDescription>The brand name appears in the consent notice; the domain sets your first-party tracking subdomain.</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={save} className="grid gap-4 sm:grid-cols-2">
          <Field label="Brand name" error={err.name}><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Website domain" error={err.domain} hint={t.is_demo ? "Fixed for the demo brand." : f.domain ? `Tracking subdomain: id.${f.domain.replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*/, "")}` : "e.g. brand.com"}>
            <Input value={f.domain} onChange={(e) => setF({ ...f, domain: e.target.value })} disabled={t.is_demo} inputMode="url" />
          </Field>
          <Field label="Industry" error={err.industry}><Input value={f.industry} onChange={(e) => setF({ ...f, industry: e.target.value })} /></Field>
          <div className="grid grid-cols-2 gap-4">
            <Field label="Time zone"><Select value={f.timezone} onChange={(e) => setF({ ...f, timezone: e.target.value })}>{["Asia/Kolkata", "Asia/Dubai", "Asia/Singapore", "Europe/London", "America/New_York", "UTC"].map((z) => <option key={z}>{z}</option>)}</Select></Field>
            <Field label="Currency"><Select value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value })}>{["INR", "USD", "AED", "SGD", "GBP", "EUR"].map((c) => <option key={c}>{c}</option>)}</Select></Field>
          </div>
          {err._ && <p className="text-sm text-destructive sm:col-span-2">{err._}</p>}
          <div className="sm:col-span-2"><Button type="submit" loading={busy}>Save brand details</Button></div>
        </form>
      </CardContent>
    </Card>
  );
}
