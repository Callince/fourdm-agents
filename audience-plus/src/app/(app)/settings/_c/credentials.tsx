"use client";
import * as React from "react";
import { toast } from "sonner";
import { CheckCircle2, CircleDashed, ExternalLink, KeyRound, Lock, PlugZap, RotateCw, ShieldCheck, Trash2, XCircle } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/form";
import { Async, EmptyState } from "@/components/ui/states";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { ago, cn } from "@/lib/utils";
import type { CredKind } from "@/lib/credentials";

type Saved = { hint: string; status: "ok" | "failed" | "untested"; last_tested_at: string | null; last_test_message: string | null; updated_at: string; key_version: number };
type Resp = { kinds: (CredKind & { saved: Saved | null })[]; vault: { keyVersion: number | null; rotatedAt: string | null; kek: string } };
type AuditRow = { id: string; actor: string; action: string; target: string; created_at: string; detail: Record<string, unknown> };

function StatusBadge({ s }: { s: Saved | null }) {
  if (!s) return <Badge variant="muted"><CircleDashed />Not connected</Badge>;
  if (s.status === "ok") return <Badge variant="success"><CheckCircle2 />Connected</Badge>;
  if (s.status === "failed") return <Badge variant="danger"><XCircle />Failing</Badge>;
  return <Badge variant="warning">Untested</Badge>;
}

function CredCard({ k, onChange }: { k: Resp["kinds"][number]; onChange: () => void }) {
  const [edit, setEdit] = React.useState(false);
  const [vals, setVals] = React.useState<Record<string, string>>({});
  const [err, setErr] = React.useState<Record<string, string>>({});
  const [busy, setBusy] = React.useState<"save" | "test" | "del" | null>(null);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy("save");
    setErr({});
    try {
      const r = await api.put<{ test: { ok: boolean; message: string } }>(`/api/credentials/${k.kind}`, { values: vals });
      if (r.test.ok) toast.success(`${k.name} connected`, { description: r.test.message });
      else toast.error(`${k.name} saved, but the test failed`, { description: r.test.message });
      setEdit(false);
      setVals({});
      onChange();
    } catch (e) {
      const x = e as ApiClientError;
      setErr(x.fields ?? {});
      toast.error(x.message);
    } finally {
      setBusy(null);
    }
  }
  async function test() {
    setBusy("test");
    try {
      const r = await api.post<{ ok: boolean; message: string }>(`/api/credentials/${k.kind}/test`);
      r.ok ? toast.success(r.message) : toast.error("Test failed", { description: r.message });
      onChange();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  }
  async function remove() {
    if (!confirm(`Remove the ${k.name} credential? Anything that uses it will stop working.`)) return;
    setBusy("del");
    try {
      await api.del(`/api/credentials/${k.kind}`);
      toast.success(`${k.name} removed`);
      onChange();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  }
  const s = k.saved;
  return (
    <Card className={cn(s?.status === "failed" && "border-destructive/40")}>
      <div className="flex flex-col gap-3 p-5">
        <div className="flex items-start gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-secondary"><PlugZap className="size-5 text-primary" /></span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2"><p className="font-display font-semibold">{k.name}</p><StatusBadge s={s} /></div>
            <p className="text-sm text-muted-foreground">{k.purpose}</p>
          </div>
        </div>
        {s && (
          <div className={cn("rounded-xl px-3 py-2 text-xs", s.status === "failed" ? "bg-destructive/10" : "bg-muted")}>
            <span className="font-mono">{s.hint}</span> · updated {ago(s.updated_at)}{s.last_tested_at && <> · tested {ago(s.last_tested_at)}</>}
            {s.last_test_message && <p className="mt-1 text-[12.5px]">{s.last_test_message}</p>}
          </div>
        )}
        {edit ? (
          <form onSubmit={save} className="flex flex-col gap-3 rounded-xl border p-3">
            {k.fields.map((f) => (
              <Field key={f.key} label={<>{f.label}{f.optional && <span className="font-normal text-muted-foreground"> (optional)</span>}</>} hint={f.help ?? (s && f.secret ? "Leave blank to keep the stored value" : undefined)} error={err[f.key]}>
                <Input type={f.secret ? "password" : "text"} autoComplete="off" placeholder={s && f.secret ? "••••••••" : f.placeholder} value={vals[f.key] ?? ""} onChange={(e) => setVals({ ...vals, [f.key]: e.target.value })} aria-invalid={!!err[f.key]} />
              </Field>
            ))}
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><Lock className="size-3.5" /> Encrypted with this brand&apos;s vault key before it&apos;s stored. Never shown again.</p>
            <div className="flex gap-2">
              <Button type="submit" loading={busy === "save"}>Save & test connection</Button>
              <Button type="button" variant="ghost" onClick={() => { setEdit(false); setVals({}); setErr({}); }}>Cancel</Button>
            </div>
          </form>
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant={s ? "outline" : "default"} onClick={() => setEdit(true)}><KeyRound /> {s ? "Update" : "Connect"}</Button>
            {s && <Button size="sm" variant="outline" onClick={test} loading={busy === "test"}><RotateCw /> Test connection</Button>}
            {s && <Button size="sm" variant="ghost" onClick={remove} loading={busy === "del"}><Trash2 /> Remove</Button>}
            {k.docs && <Button asChild size="sm" variant="link"><a href={k.docs} target="_blank" rel="noreferrer">Where do I find this? <ExternalLink /></a></Button>}
          </div>
        )}
      </div>
    </Card>
  );
}

export function CredentialsPanel({ onChange }: { onChange?: () => void }) {
  const state = useApi<Resp>("/api/credentials");
  const auditState = useApi<{ items: AuditRow[] }>("/api/credentials/audit?scope=credentials");
  const [rotating, setRotating] = React.useState(false);
  const refresh = () => { state.reload(); auditState.reload(); onChange?.(); };
  async function rotate() {
    setRotating(true);
    try {
      const r = await api.post<{ version: number; reencrypted: number }>("/api/credentials/rotate");
      toast.success(`Vault key rotated to v${r.version}`, { description: `${r.reencrypted} credential(s) re-encrypted` });
      refresh();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setRotating(false);
    }
  }
  return (
    <Async state={state}>
      {(d) => {
        const groups = [...new Set(d.kinds.map((k) => k.group))];
        return (
          <div className="flex flex-col gap-6">
            <Card className="mesh">
              <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center">
                <ShieldCheck className="size-9 text-primary" />
                <div className="flex-1">
                  <p className="font-display font-semibold">Encrypted secrets vault</p>
                  <p className="text-sm text-muted-foreground">AES-256-GCM per brand, data key wrapped by the {d.vault.kek.toLowerCase()} · key v{d.vault.keyVersion ?? "—"}{d.vault.rotatedAt ? ` since ${ago(d.vault.rotatedAt)}` : ""}. Every save, test and removal is audit-logged.</p>
                </div>
                <Button variant="outline" onClick={rotate} loading={rotating}><RotateCw /> Rotate data key</Button>
              </div>
            </Card>
            {groups.map((g) => (
              <section key={g}>
                <h3 className="mb-3 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">{g}</h3>
                <div className="grid gap-4 lg:grid-cols-2">{d.kinds.filter((k) => k.group === g).map((k) => <CredCard key={k.kind} k={k} onChange={refresh} />)}</div>
              </section>
            ))}
            <Card>
              <CardHeader><CardTitle>Access audit log</CardTitle><CardDescription>Who changed or tested which credential, and when.</CardDescription></CardHeader>
              <CardContent>
                <Async state={auditState} isEmpty={(a) => !a.items.length} empty={<EmptyState title="No credential activity yet" />}>
                  {(a) => (
                    <ul className="divide-y text-sm">
                      {a.items.map((r) => (
                        <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                          <Badge variant="outline" className="font-mono">{r.action}</Badge>
                          <span className="font-semibold">{r.target}</span>
                          {typeof r.detail?.ok === "boolean" && <Badge variant={r.detail.ok ? "success" : "danger"}>{r.detail.ok ? "passed" : "failed"}</Badge>}
                          <span className="text-muted-foreground">{r.actor}</span>
                          <span className="ml-auto text-xs text-muted-foreground">{ago(r.created_at)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </Async>
              </CardContent>
            </Card>
          </div>
        );
      }}
    </Async>
  );
}
