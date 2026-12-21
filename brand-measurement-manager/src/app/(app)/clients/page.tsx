"use client";
import * as React from "react";
import { toast } from "sonner";
import { Copy, Pencil, Plus, Trash2, UserRound, UsersRound } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Checkbox, Field, Input, Label } from "@/components/ui/form";
import { Async, EmptyState } from "@/components/ui/states";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { ago } from "@/lib/utils";

type Client = { id: string; name: string; email: string; brand_ids: string[]; last_login_at: string | null };
type Brand = { id: string; name: string; isDemo: boolean };
type Payload = { clients: Client[]; brands: Brand[] };
type Draft = { id?: string; name: string; email: string; password: string; brandIds: string[] };
const A = "var(--m-aiq)";

/** Client logins for the read-only client portal (/portal). Agency admins only; the API refuses anyone else. */
export default function ClientsPage() {
  const state = useApi<Payload>("/api/admin/clients");
  const [draft, setDraft] = React.useState<Draft | null>(null);
  const [portal, setPortal] = React.useState("/portal");
  React.useEffect(() => setPortal(`${window.location.origin}/portal`), []);

  async function remove(c: Client) {
    if (!window.confirm(`Delete ${c.name}'s login? They are signed out at once and can no longer open the client portal.`)) return;
    try {
      await api.del(`/api/admin/clients?id=${c.id}`);
      toast.success(`${c.name} deleted`);
      state.reload();
    } catch (e) {
      const x = e as ApiClientError;
      toast.error(x.message, { description: x.hint });
    }
  }
  const brandName = (id: string) => state.data?.brands.find((b) => b.id === id)?.name ?? "A removed brand";

  return (
    <>
      <PageHeader title="Clients" icon={UsersRound} accent={A}
        description="People outside the agency who may see their own brands. Each client signs in to the client portal with the email and password you set here, and sees only the brands you tick — read-only."
        actions={<Button variant="brand" onClick={() => setDraft({ name: "", email: "", password: "", brandIds: [] })}><Plus /> Add a client</Button>} />
      <Card className="mb-4">
        <CardContent className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
          <span>Clients sign in at <span className="font-mono font-semibold">{portal}</span></span>
          <Button size="sm" variant="secondary" onClick={() => navigator.clipboard.writeText(portal).then(() => toast.success("Portal address copied"))}><Copy /> Copy</Button>
        </CardContent>
      </Card>
      <Async state={state} isEmpty={(d) => !d.clients.length}
        empty={<EmptyState icon={UserRound} title="No clients yet" body="Add a client, tick the brands they may see, then send them the portal address and their password." />}>
        {(d) => (
          <Card>
            <CardContent className="p-0">
              <Table>
                <THead><TR><TH>Client</TH><TH>Brands they see</TH><TH>Last signed in</TH><TH className="text-right">Actions</TH></TR></THead>
                <TBody>
                  {d.clients.map((c) => (
                    <TR key={c.id}>
                      <TD><div className="font-semibold">{c.name}</div><div className="text-xs text-muted-foreground">{c.email}</div></TD>
                      <TD>{c.brand_ids.length ? <div className="flex flex-wrap gap-1">{c.brand_ids.map((id) => <Badge key={id} variant="outline">{brandName(id)}</Badge>)}</div>
                        : <span className="text-xs text-muted-foreground">None ticked: they see an empty portal</span>}</TD>
                      <TD className="text-sm text-muted-foreground">{c.last_login_at ? ago(c.last_login_at) : "Never"}</TD>
                      <TD className="text-right">
                        <Button size="sm" variant="ghost" aria-label={`Edit ${c.name}`} onClick={() => setDraft({ id: c.id, name: c.name, email: c.email, password: "", brandIds: c.brand_ids })}><Pencil /> Edit</Button>
                        <Button size="sm" variant="ghost" aria-label={`Delete ${c.name}`} onClick={() => remove(c)}><Trash2 /> Delete</Button>
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </CardContent>
          </Card>
        )}
      </Async>
      {draft && state.data && <ClientDialog draft={draft} brands={state.data.brands} onClose={() => setDraft(null)} onSaved={() => { setDraft(null); state.reload(); }} />}
    </>
  );
}

function ClientDialog({ draft, brands, onClose, onSaved }: { draft: Draft; brands: Brand[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = React.useState(draft);
  const [err, setErr] = React.useState<Record<string, string>>({});
  const [busy, setBusy] = React.useState(false);
  const editing = !!draft.id;
  const toggle = (id: string, on: boolean) => setF({ ...f, brandIds: on ? [...f.brandIds, id] : f.brandIds.filter((x) => x !== id) });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr({});
    try {
      await api.post("/api/admin/clients", { ...(f.id ? { id: f.id } : {}), name: f.name, email: f.email, brandIds: f.brandIds, ...(f.password ? { password: f.password } : {}) });
      toast.success(editing ? `${f.name} saved` : `${f.name} added — send them the portal address and their password`);
      onSaved();
    } catch (e) {
      const x = e as ApiClientError;
      setErr(x.fields && Object.keys(x.fields).length ? x.fields : { _: x.message });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent title={editing ? `Edit ${draft.name}` : "Add a client"} description="The client sees only the brands ticked here, read-only, in the client portal.">
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <Field label="Name" error={err.name}>
            <Input autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Meera Rao, Aroma" required />
          </Field>
          <Field label="Email" error={err.email}>
            <Input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} autoComplete="off" required />
          </Field>
          <Field label={editing ? "New password (optional)" : "Password"} error={err.password}
            hint={editing ? "Leave empty to keep the current one. A new password signs them out everywhere." : "At least 10 characters. Give it to the client yourself."}>
            <Input type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete="new-password" required={!editing} />
          </Field>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-semibold">Brands they can see</legend>
            {brands.length === 0 && <p className="text-sm text-muted-foreground">There are no brands yet.</p>}
            {brands.map((b) => (
              <div key={b.id} className="flex items-center gap-2">
                <Checkbox id={`brand-${b.id}`} checked={f.brandIds.includes(b.id)} onCheckedChange={(v) => toggle(b.id, v === true)} />
                <Label htmlFor={`brand-${b.id}`} className="flex cursor-pointer items-center gap-2 font-normal">{b.name}{b.isDemo && <Badge variant="muted">Demo</Badge>}</Label>
              </div>
            ))}
          </fieldset>
          {err._ && <p role="alert" className="text-sm text-destructive">{err._}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit" variant="brand" loading={busy}>{editing ? "Save" : "Add client"}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
