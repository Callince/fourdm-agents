"use client";
import * as React from "react";
import { toast } from "sonner";
import { Pencil, Plus, Power, Store, Trash2 } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Field, Input, Switch } from "@/components/ui/form";
import { Async, EmptyState, LoadingBlock } from "@/components/ui/states";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { api, type ApiClientError, type ApiState } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useRole, type Dealer } from "./shared";

type Form = { id?: string; name: string; city: string; region: string; pincode: string; phone: string; email: string; capacityPerDay: string; slaMinutes: string; active: boolean };
const empty: Form = { name: "", city: "", region: "", pincode: "", phone: "", email: "", capacityPerDay: "20", slaMinutes: "30", active: true };

function DealerDialog({ form, onClose, onSaved }: { form: Form | null; onClose: () => void; onSaved: () => void }) {
  return (
    <Dialog open={!!form} onOpenChange={(o) => !o && onClose()}>
      {form && (
        <DialogContent title={form.id ? "Edit dealer" : "Add a dealer"} description="Routing matches leads by city, then state, then nearest pincode — within each dealer's daily capacity." wide>
          <DealerForm initial={form} onClose={onClose} onSaved={onSaved} />
        </DialogContent>
      )}
    </Dialog>
  );
}

/** Mounted fresh each time the dialog opens, so its state starts from the dealer being edited. */
function DealerForm({ initial, onClose, onSaved }: { initial: Form; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = React.useState<Form>(initial);
  const [busy, setBusy] = React.useState(false);
  const [errs, setErrs] = React.useState<Record<string, string>>({});
  const [err, setErr] = React.useState<string | null>(null);
  const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement>) => setF((s) => ({ ...s, [k]: e.target.value }));
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    setErrs({});
    const payload = { name: f.name, city: f.city, region: f.region || null, pincode: f.pincode || null, phone: f.phone || null, email: f.email || null, capacityPerDay: Number(f.capacityPerDay), slaMinutes: Number(f.slaMinutes), active: f.active };
    try {
      if (f.id) await api.patch("/api/dealers", { id: f.id, ...payload });
      else await api.post("/api/dealers", payload);
      toast.success(f.id ? "Dealer updated" : "Dealer added");
      onSaved();
    } catch (e2) {
      const ae = e2 as ApiClientError;
      setErr(ae.message);
      if (ae.fields) setErrs(ae.fields);
    } finally {
      setBusy(false);
    }
  }
  return (
          <form onSubmit={save} className="grid gap-4 sm:grid-cols-2">
            <Field label="Name" error={errs.name} className="sm:col-span-2"><Input value={f.name} onChange={set("name")} required maxLength={120} placeholder="Green Voltra Indiranagar" autoFocus /></Field>
            <Field label="City" error={errs.city}><Input value={f.city} onChange={set("city")} required placeholder="Bengaluru" /></Field>
            <Field label="State / region" error={errs.region}><Input value={f.region} onChange={set("region")} placeholder="Karnataka" /></Field>
            <Field label="Pincode" error={errs.pincode} hint="Used for nearest-dealer matching"><Input value={f.pincode} onChange={set("pincode")} inputMode="numeric" maxLength={6} placeholder="560038" /></Field>
            <Field label="Phone" error={errs.phone}><Input value={f.phone} onChange={set("phone")} inputMode="tel" placeholder="+91 80 1234 5678" /></Field>
            <Field label="Email" error={errs.email} className="sm:col-span-2"><Input value={f.email} onChange={set("email")} type="email" placeholder="sales@dealer.example" /></Field>
            <Field label="Leads per day" error={errs.capacityPerDay} hint="Routing skips the dealer once it's full for the day"><Input value={f.capacityPerDay} onChange={set("capacityPerDay")} type="number" min={1} max={1000} required /></Field>
            <Field label="First-contact SLA (minutes)" error={errs.slaMinutes} hint="Missed SLA → reassigned, then escalated to you"><Input value={f.slaMinutes} onChange={set("slaMinutes")} type="number" min={5} max={1440} required /></Field>
            <label className="flex items-center gap-3 text-sm sm:col-span-2"><Switch checked={f.active} onCheckedChange={(v) => setF((s) => ({ ...s, active: v }))} />Active — receives new leads</label>
            {err && <p className="text-sm font-medium text-destructive sm:col-span-2">{err}</p>}
            <div className="flex justify-end gap-2 sm:col-span-2">
              <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
              <Button type="submit" loading={busy}>{f.id ? "Save" : "Add dealer"}</Button>
            </div>
          </form>
  );
}

export function DealersTab({ state, onChanged }: { state: ApiState<{ items: Dealer[] }>; onChanged: () => void }) {
  const { canAdmin } = useRole();
  const [form, setForm] = React.useState<Form | null>(null);
  const [confirm, setConfirm] = React.useState<Dealer | null>(null);
  const [busy, setBusy] = React.useState(false);
  const toForm = (d: Dealer): Form => ({ id: d.id, name: d.name, city: d.city, region: d.region ?? "", pincode: d.pincode ?? "", phone: d.phone ?? "", email: d.email ?? "", capacityPerDay: String(d.capacityPerDay), slaMinutes: String(d.slaMinutes), active: d.active });

  async function toggle(d: Dealer) {
    try {
      await api.patch("/api/dealers", { id: d.id, active: !d.active });
      toast.success(d.active ? `${d.name} deactivated` : `${d.name} reactivated`);
      onChanged();
    } catch (e) {
      toast.error((e as ApiClientError).message);
    }
  }
  async function remove(d: Dealer) {
    setBusy(true);
    try {
      const r = await api.del<{ message: string }>(`/api/dealers?id=${d.id}`);
      toast.success(r.message);
      setConfirm(null);
      onChanged();
    } catch (e) {
      toast.error((e as ApiClientError).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">{canAdmin ? "Dealers receive routed leads. Deleting a dealer with leads deactivates it instead." : "Only brand admins can add or edit dealers."}</p>
        {canAdmin && <Button size="sm" onClick={() => setForm(empty)}><Plus />Add dealer</Button>}
      </div>
      <Async
        state={state}
        loading={<LoadingBlock rows={6} />}
        isEmpty={(d) => d.items.length === 0}
        empty={<EmptyState icon={Store} title="No dealers yet" body="Add your dealers so new leads can be routed to them by city, state and pincode." action={canAdmin ? <Button size="sm" onClick={() => setForm(empty)}><Plus />Add the first dealer</Button> : undefined} />}
      >
        {(d) => (
          <Card>
            <CardContent className="p-0">
              <Table>
                <THead>
                  <TR><TH>Dealer</TH><TH>Location</TH><TH className="text-right">Capacity</TH><TH className="text-right">SLA</TH><TH className="text-right">Open</TH><TH className="text-right">All-time</TH><TH>Status</TH>{canAdmin && <TH className="text-right">Actions</TH>}</TR>
                </THead>
                <TBody>
                  {d.items.map((x) => (
                    <TR key={x.id} className={cn(!x.active && "opacity-60")}>
                      <TD><p className="font-semibold">{x.name}</p><p className="text-xs text-muted-foreground">{[x.phone, x.email].filter(Boolean).join(" · ") || "No contact details"}</p></TD>
                      <TD className="whitespace-nowrap">{x.city}{x.region ? `, ${x.region}` : ""}{x.pincode ? <span className="text-muted-foreground"> · {x.pincode}</span> : null}</TD>
                      <TD className="text-right tabular"><span className={cn(x.today >= x.capacityPerDay && "font-bold text-rose-600")}>{x.today}</span>/{x.capacityPerDay}<p className="text-[11px] text-muted-foreground">today</p></TD>
                      <TD className="text-right tabular">{x.slaMinutes}m</TD>
                      <TD className="text-right tabular">{x.openLeads}</TD>
                      <TD className="text-right tabular text-muted-foreground">{x.totalLeads}</TD>
                      <TD>{x.active ? <Badge variant="success">Active</Badge> : <Badge variant="muted">Inactive</Badge>}</TD>
                      {canAdmin && (
                        <TD className="whitespace-nowrap text-right">
                          <Button size="icon" variant="ghost" aria-label={`Edit ${x.name}`} onClick={() => setForm(toForm(x))}><Pencil /></Button>
                          <Button size="icon" variant="ghost" aria-label={x.active ? `Deactivate ${x.name}` : `Reactivate ${x.name}`} onClick={() => toggle(x)}><Power className={x.active ? "" : "text-emerald-600"} /></Button>
                          <Button size="icon" variant="ghost" aria-label={`Delete ${x.name}`} onClick={() => setConfirm(x)}><Trash2 className="text-destructive" /></Button>
                        </TD>
                      )}
                    </TR>
                  ))}
                </TBody>
              </Table>
            </CardContent>
          </Card>
        )}
      </Async>
      <DealerDialog form={form} onClose={() => setForm(null)} onSaved={() => { setForm(null); onChanged(); }} />
      <Dialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
        {confirm && (
          <DialogContent title={`Delete ${confirm.name}?`} description={confirm.totalLeads ? `It has ${confirm.totalLeads} leads, so it will be deactivated instead — its history stays intact.` : "This dealer has no leads and will be removed."}>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setConfirm(null)}>Cancel</Button>
              <Button variant="destructive" loading={busy} onClick={() => remove(confirm)}>{confirm.totalLeads ? "Deactivate" : "Delete"}</Button>
            </div>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
