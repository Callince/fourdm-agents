"use client";
import * as React from "react";
import { toast } from "sonner";
import { Copy, Mail, Trash2, UserPlus } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/form";
import { Async } from "@/components/ui/states";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { ago } from "@/lib/utils";
import { copy } from "./domain";

type Resp = { users: { id: string; name: string; email: string; role: string; last_login_at: string | null; tenant_role: string }[]; invites: { id: string; email: string; role: string; tenant_role: string; created_at: string }[]; me: string; canManage: boolean };
const ROLE_HELP: Record<string, string> = { admin: "Everything, incl. credentials & settings", analyst: "Research, segments, syncs", dealer_ops: "Lead board & outcomes", viewer: "Read-only dashboards" };

export function TeamPanel({ onChange }: { onChange?: () => void }) {
  const state = useApi<Resp>("/api/team");
  const [f, setF] = React.useState({ email: "", role: "client_user", tenantRole: "analyst" });
  const [err, setErr] = React.useState<Record<string, string>>({});
  const [link, setLink] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  async function invite(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr({});
    try {
      const r = await api.post<{ link: string }>("/api/team", f);
      setLink(r.link);
      setF({ ...f, email: "" });
      state.reload();
      onChange?.();
    } catch (e) {
      const x = e as ApiClientError;
      setErr(x.fields ?? { email: x.message });
    } finally {
      setBusy(false);
    }
  }
  async function act(fn: () => Promise<unknown>, ok: string) {
    try {
      await fn();
      toast.success(ok);
      state.reload();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }
  return (
    <Async state={state}>
      {(d) => (
        <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
          <Card>
            <CardHeader><CardTitle>People with access to this brand</CardTitle><CardDescription>Agency admins see every client; client users see only the brands they&apos;re granted.</CardDescription></CardHeader>
            <CardContent>
              <ul className="divide-y">
                {d.users.map((u) => (
                  <li key={u.id} className="flex flex-wrap items-center gap-3 py-3">
                    <span className="brand-gradient grid size-9 place-items-center rounded-full text-xs font-bold text-white">{u.name.split(" ").map((p) => p[0]).slice(0, 2).join("")}</span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold">{u.name} {u.id === d.me && <span className="text-muted-foreground">(you)</span>}</p>
                      <p className="truncate text-xs text-muted-foreground">{u.email} · {u.last_login_at ? `active ${ago(u.last_login_at)}` : "never signed in"}</p>
                    </div>
                    {u.role === "agency_admin" ? <Badge>Agency admin</Badge> : (
                      <div className="flex items-center gap-2">
                        <Select value={u.tenant_role} disabled={!d.canManage} onChange={(e) => act(() => api.patch(`/api/team/${u.id}`, { tenantRole: e.target.value }), "Role updated")} className="h-8 w-36 text-xs">
                          {Object.keys(ROLE_HELP).map((r) => <option key={r} value={r}>{r.replace("_", " ")}</option>)}
                        </Select>
                        {d.canManage && u.id !== d.me && <Button size="icon" variant="ghost" aria-label="Remove access" onClick={() => confirm(`Remove ${u.name}'s access to this brand?`) && act(() => api.del(`/api/team/${u.id}`), "Access removed")}><Trash2 /></Button>}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
              {d.invites.length > 0 && (
                <>
                  <p className="mt-4 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Pending invites</p>
                  <ul className="mt-1 divide-y">
                    {d.invites.map((i) => (
                      <li key={i.id} className="flex items-center gap-3 py-2 text-sm">
                        <Mail className="size-4 text-muted-foreground" />
                        <span className="flex-1 truncate">{i.email} · {i.tenant_role.replace("_", " ")}</span>
                        <span className="text-xs text-muted-foreground">{ago(i.created_at)}</span>
                        {d.canManage && <Button size="sm" variant="ghost" onClick={() => act(() => api.del(`/api/team/invites/${i.id}`), "Invite revoked")}>Revoke</Button>}
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle className="flex items-center gap-2"><UserPlus className="size-4" /> Invite someone</CardTitle><CardDescription>You&apos;ll get a one-time link (valid 7 days) to send them.</CardDescription></CardHeader>
            <CardContent>
              <form onSubmit={invite} className="flex flex-col gap-3">
                <Field label="Email" error={err.email}><Input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} required disabled={!d.canManage} /></Field>
                <Field label="Account type"><Select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })} disabled={!d.canManage}><option value="client_user">Client user (this brand only)</option><option value="agency_member">Agency member</option><option value="agency_admin">Agency admin (all brands)</option></Select></Field>
                <Field label="Role on this brand" hint={ROLE_HELP[f.tenantRole]}><Select value={f.tenantRole} onChange={(e) => setF({ ...f, tenantRole: e.target.value })} disabled={!d.canManage}>{Object.keys(ROLE_HELP).map((r) => <option key={r} value={r}>{r.replace("_", " ")}</option>)}</Select></Field>
                <Button type="submit" loading={busy} disabled={!d.canManage}>Create invite link</Button>
                {link && (
                  <div className="rounded-xl bg-secondary/60 p-3 text-xs">
                    <p className="mb-1 font-semibold">Send this link:</p>
                    <button type="button" onClick={() => copy(link, "Invite link copied")} className="flex w-full items-center gap-2 break-all text-left font-mono hover:text-primary">{link}<Copy className="size-3.5 shrink-0" /></button>
                  </div>
                )}
              </form>
            </CardContent>
          </Card>
        </div>
      )}
    </Async>
  );
}
