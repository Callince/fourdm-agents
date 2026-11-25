"use client";
import * as React from "react";
import { toast } from "sonner";
import { AlertTriangle, Code2, FlaskConical, RefreshCw, Save } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Field, Input, Select, Switch, Textarea } from "@/components/ui/form";
import { Async } from "@/components/ui/states";
import { api, useApi, type ApiClientError } from "@/lib/api";
import type { ExperienceSettings } from "@/lib/experience";
import { canAnalyse, type Me } from "./shared";

type S = { enabled: boolean; noticeVersion: number; settings: ExperienceSettings };

function Form({ data, me, onSaved }: { data: S; me: Me; onSaved: () => void }) {
  const admin = me.tenantRole === "admin";
  const [enabled, setEnabled] = React.useState(data.enabled);
  const [sample, setSample] = React.useState(data.settings.replaySample);
  const [days, setDays] = React.useState(data.settings.replayDays);
  const [anon, setAnon] = React.useState(data.settings.anonTier);
  const [ack, setAck] = React.useState("");
  const [keys, setKeys] = React.useState(data.settings.keySections.join(", "));
  const [rules, setRules] = React.useState(data.settings.pathRules.map((r) => `${r.pattern} => ${r.template}`).join("\n"));
  const [minEffect, setMinEffect] = React.useState(data.settings.minEffect);
  const [sameOrigin, setSameOrigin] = React.useState(data.settings.sameOriginPath ?? "");
  const [busy, setBusy] = React.useState(false);
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const save = async () => {
    setBusy(true);
    setErrors({});
    try {
      const pathRules = rules.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => {
        const [pattern, template] = l.split("=>").map((x) => x.trim());
        return { pattern, template: template ?? "" };
      });
      const r = await api.put<{ noticeChanged: boolean; noticeVersion: number }>("/api/experience/settings", {
        enabled, replaySample: sample, replayDays: days, anonTier: anon, anonTierAcknowledgement: ack || undefined,
        keySections: keys.split(/[\s,]+/).map((k) => k.trim()).filter(Boolean), pathRules, minEffect,
        sameOriginPath: sameOrigin.trim(),
      });
      toast.success(r.noticeChanged ? `Saved — consent notice v${r.noticeVersion} published; visitors will be asked again` : "Saved");
      onSaved();
    } catch (e) {
      const err = e as ApiClientError;
      if (err.fields) setErrors(err.fields);
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader><CardTitle>Collection</CardTitle><CardDescription>Switching this on adds “Experience analytics” to the consent notice as its own purpose. Nothing is captured until a visitor grants it (and analytics).</CardDescription></CardHeader>
        <CardContent className="space-y-4">
          <label className="flex items-center justify-between gap-3 text-sm font-semibold">Experience analytics <Switch checked={enabled} onCheckedChange={setEnabled} disabled={!admin} /></label>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Recording sample" hint="Share of consented sessions recorded. 0 turns recordings off.">
              <Select value={sample} onChange={(e) => setSample(Number(e.target.value))} disabled={!admin}>
                {[0, 0.1, 0.2, 0.3].map((v) => <option key={v} value={v}>{Math.round(v * 100)}%</option>)}
              </Select>
            </Field>
            <Field label="Keep recordings for" hint="Encrypted; deleted automatically.">
              <Select value={days} onChange={(e) => setDays(Number(e.target.value))} disabled={!admin}>
                {[7, 14, 30].map((v) => <option key={v} value={v}>{v} days</option>)}
              </Select>
            </Field>
          </div>
          <Field label="Key sections" hint="data-ap-section ids that count for reach and EQI (comma-separated). Empty = every tagged section." error={errors.keySections}>
            <Input value={keys} onChange={(e) => setKeys(e.target.value)} placeholder="pricing, emi-calculator, dealer-locator" disabled={!admin} />
          </Field>
          <Field label="Page templates" hint="One per line: /blog/* => /blog/[post]. Numeric and ID-like segments are templated automatically." error={errors.pathRules}>
            <Textarea value={rules} onChange={(e) => setRules(e.target.value)} placeholder="/blog/* => /blog/[post]" disabled={!admin} className="font-mono text-xs" />
          </Field>
          <Field
            label="Same-origin collector path"
            hint="A path on the brand's own site that rewrites to Audience+, e.g. /ap. Leave empty to serve from the tracking domain instead. Safari caps storage written through a CNAME that resolves to a third-party IP at 7 days; a true same-origin path is the only arrangement it does not cap, so returning visitors stay recognisable."
            error={errors.sameOriginPath}
          >
            <Input value={sameOrigin} onChange={(e) => setSameOrigin(e.target.value)} placeholder="/ap" disabled={!admin} className="font-mono text-xs" />
          </Field>
          <Field label="Smallest difference worth reporting" hint="Study findings must also be significant after correction.">
            <Select value={minEffect} onChange={(e) => setMinEffect(Number(e.target.value))} disabled={!admin}>
              {[0.05, 0.1, 0.15, 0.2].map((v) => <option key={v} value={v}>{Math.round(v * 100)}% relative</option>)}
            </Select>
          </Field>
        </CardContent>
      </Card>
      <div className="space-y-4">
        <Card className="border-amber-500/40">
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><AlertTriangle className="size-4 text-amber-600" /> Anonymous heatmaps without consent</CardTitle>
            <CardDescription>Off by default. When on, visitors who have not answered the banner contribute day-level click and scroll counters only: no cookie, no session, no visitor id, no recording, no timestamp finer than a day. Anyone who rejects is never counted. Whether this is outside “personal data” under the DPDP Act is a legal judgement for the brand — get written sign-off first.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <label className="flex items-center justify-between gap-3 text-sm font-semibold">Anonymous tier <Switch checked={anon} onCheckedChange={setAnon} disabled={!admin} /></label>
            {anon && !data.settings.anonTier && (
              <Field label="Legal sign-off" hint="Who approved it, e.g. “R. Iyer, Legal counsel, Komaki”. Saved to the audit log." error={errors.anonTierAcknowledgement}>
                <Input value={ack} onChange={(e) => setAck(e.target.value)} maxLength={200} />
              </Field>
            )}
            {data.settings.anonTier && data.settings.anonTierAcknowledgedBy && <p className="text-xs text-muted-foreground">Approved by {data.settings.anonTierAcknowledgedBy}</p>}
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-2"><Code2 className="size-4" /> Tag the site</CardTitle><CardDescription>The SDK already on the site does the capture. These attributes make the science sharper.</CardDescription></CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p><code className="rounded bg-muted px-1">data-ap-section=&quot;emi-calculator&quot;</code> on main blocks — reach and read depth.</p>
            <p><code className="rounded bg-muted px-1">data-ap-key=&quot;book-test-ride&quot;</code> on key controls — stable heatmap anchors and key actions.</p>
            <p><code className="rounded bg-muted px-1">data-ap-mask</code> hides an element&apos;s text in recordings; <code className="rounded bg-muted px-1">data-ap-block</code> leaves it out entirely. Inputs are always masked.</p>
            <p><code className="rounded bg-muted px-1">data-audience-ignore</code> excludes an area from all tracking.</p>
          </CardContent>
        </Card>
        <div className="flex flex-wrap justify-end gap-2">
          {canAnalyse(me) && <Button variant="outline" onClick={async () => { try { const r = await api.post<{ sessions: number }>("/api/experience/derive"); toast.success(`Recomputed ${r.sessions} sessions`); } catch (e) { toast.error((e as Error).message); } }}><RefreshCw /> Recompute now</Button>}
          {admin && me.tenant?.is_demo && (
            <Button variant="outline" onClick={async () => {
              const t = toast.loading("Generating synthetic behaviour — this takes a few minutes; you can keep working.");
              type Job = { state: "running" | "done" | "failed"; result?: { sessions: number }; error?: string };
              try {
                await api.post<{ job: Job }>("/api/experience/demo");
                const poll = async (): Promise<void> => {
                  const { job } = await api.get<{ job: Job | null }>("/api/experience/demo");
                  if (job?.state === "running") { setTimeout(() => void poll().catch((e) => toast.error((e as Error).message, { id: t })), 4000); return; }
                  if (job?.state === "done") { toast.success(`Loaded synthetic behaviour for ${job.result?.sessions ?? 0} demo sessions`, { id: t }); onSaved(); }
                  else toast.error(job?.error ?? "The demo job stopped unexpectedly", { id: t });
                };
                await poll();
              } catch (e) { toast.error((e as Error).message, { id: t }); }
            }}><FlaskConical /> Load synthetic demo behaviour</Button>
          )}
          {admin && <Button onClick={save} loading={busy}><Save /> Save</Button>}
        </div>
      </div>
    </div>
  );
}

export function SettingsTab({ me, onSaved }: { me: Me; onSaved: () => void }) {
  const s = useApi<S>("/api/experience/settings");
  return <Async state={s}>{(d) => <Form key={JSON.stringify(d)} data={d} me={me} onSaved={() => { s.reload(); onSaved(); }} />}</Async>;
}
