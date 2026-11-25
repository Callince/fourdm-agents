"use client";
import * as React from "react";
import { toast } from "sonner";
import { Trophy, XCircle } from "lucide-react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox, Field, Input, Select, Textarea } from "@/components/ui/form";
import { api, ApiClientError } from "@/lib/api";
import { cn } from "@/lib/utils";
import { BAND_COLOR, type Band } from "./shared";

export const PRICE_BANDS = ["Under ₹1.0L", "₹1.0–1.2L", "₹1.2–1.5L", "₹1.5L+"];
export const LOST_REASONS = ["Price too high", "Bought competitor", "Range concerns", "Financing rejected", "No response", "Delayed purchase", "Not a genuine enquiry", "Other"];

type OutcomeResp = { retrain: "scheduled" | "not_enough_outcomes" | "waiting_for_more"; outcomes: number; time_to_close_days: number };

/** Won/Lost capture. Opens from a drag to Won/Lost, the "Move to…" menu, or the lead drawer. */
export function OutcomeDialog({ lead, converted, onClose, onDone }: {
  lead: { id: string; name: string | null } | null;
  converted: boolean;
  onClose: () => void;
  onDone: (converted: boolean) => void;
}) {
  return (
    <Dialog open={!!lead} onOpenChange={(o) => !o && onClose()}>
      {lead && (
        <DialogContent
          title={converted ? `Won — ${lead.name ?? "lead"}` : `Lost — ${lead.name ?? "lead"}`}
          description="Outcomes train the lead scoring model and feed Brand Uplift. Time to close is worked out from when the lead came in."
        >
          <OutcomeForm lead={lead} converted={converted} onClose={onClose} onDone={onDone} />
        </DialogContent>
      )}
    </Dialog>
  );
}

function OutcomeForm({ lead, converted, onClose, onDone }: { lead: { id: string; name: string | null }; converted: boolean; onClose: () => void; onDone: (converted: boolean) => void }) {
  const [price, setPrice] = React.useState(PRICE_BANDS[2]);
  const [reason, setReason] = React.useState(LOST_REASONS[0]);
  const [other, setOther] = React.useState("");
  const [note, setNote] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const body = converted
        ? { converted: true, priceBand: price, note: note || undefined }
        : { converted: false, lostReason: reason === "Other" ? other.trim() || "Other" : reason, note: note || undefined };
      const r = await api.post<OutcomeResp>(`/api/leads/${lead.id}/outcome`, body);
      toast.success(converted ? "Marked as won" : "Marked as lost", {
        description: r.retrain === "scheduled" ? "Scoring model is re-training on the new outcome." : r.retrain === "not_enough_outcomes" ? `${r.outcomes} outcomes so far — the model trains from 30.` : "Saved. It feeds the next model retrain.",
      });
      onDone(converted);
    } catch (e2) {
      setErr((e2 as ApiClientError).message);
    } finally {
      setBusy(false);
    }
  }

  return (
          <form onSubmit={submit} className="flex flex-col gap-4">
            <div className={cn("flex items-center gap-3 rounded-xl border p-3", converted ? "border-emerald-500/30 bg-emerald-500/5" : "border-rose-500/25 bg-rose-500/5")}>
              {converted ? <Trophy className="size-5 text-emerald-600" /> : <XCircle className="size-5 text-rose-600" />}
              <p className="text-sm">{converted ? "Congratulations — which price band did it close at?" : "What happened? Honest reasons make the model better."}</p>
            </div>
            {converted ? (
              <Field label="Price band">
                <div className="grid grid-cols-2 gap-2">
                  {PRICE_BANDS.map((p) => (
                    <button type="button" key={p} onClick={() => setPrice(p)} className={cn("rounded-xl border px-3 py-2 text-sm font-semibold transition", price === p ? "border-primary bg-primary/10 text-primary" : "hover:bg-muted")}>
                      {p}
                    </button>
                  ))}
                </div>
              </Field>
            ) : (
              <>
                <Field label="Lost reason">
                  <Select value={reason} onChange={(e) => setReason(e.target.value)}>
                    {LOST_REASONS.map((r) => <option key={r}>{r}</option>)}
                  </Select>
                </Field>
                {reason === "Other" && (
                  <Field label="Describe it">
                    <Input value={other} onChange={(e) => setOther(e.target.value)} maxLength={120} placeholder="e.g. Moved to another city" autoFocus />
                  </Field>
                )}
              </>
            )}
            <Field label="Note (optional)">
              <Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} placeholder="Anything the next person should know" className="min-h-[64px]" />
            </Field>
            {err && <p className="text-sm font-medium text-destructive">{err}</p>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
              <Button type="submit" loading={busy} variant={converted ? "default" : "destructive"}>{converted ? "Record win" : "Record loss"}</Button>
            </div>
          </form>
  );
}

type Created = { id: string; combinedScore: number | null; band: Band | null; dealerName: string | null; repeat?: boolean; routingFlag?: string | null };
const blank = { name: "", phone: "", email: "", city: "", region: "", pincode: "", productInterest: "", message: "", preferredDate: "", source: "walk_in", consent: true };

/** Manual entry for walk-ins and phone enquiries — same intake, scoring and routing as web leads. */
export function NewLeadDialog({ open, onOpenChange, products, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; products: string[]; onCreated: (id: string) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Add a lead" description="For walk-ins and phone enquiries. It's scored and routed like a web lead." wide>
        <NewLeadForm onOpenChange={onOpenChange} products={products} onCreated={onCreated} />
      </DialogContent>
    </Dialog>
  );
}

function NewLeadForm({ onOpenChange, products, onCreated }: { onOpenChange: (o: boolean) => void; products: string[]; onCreated: (id: string) => void }) {
  const [f, setF] = React.useState(blank);
  const [busy, setBusy] = React.useState(false);
  const [errs, setErrs] = React.useState<Record<string, string>>({});
  const [err, setErr] = React.useState<string | null>(null);
  const set = (k: keyof typeof blank) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setF((s) => ({ ...s, [k]: e.target.value }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!f.phone.trim() && !f.email.trim()) {
      setErrs({ phone: "Phone or email is required" });
      return;
    }
    setBusy(true);
    setErr(null);
    setErrs({});
    try {
      const r = await api.post<Created>("/api/leads", {
        name: f.name || undefined, phone: f.phone || undefined, email: f.email || undefined, city: f.city || undefined, region: f.region || undefined,
        pincode: f.pincode || undefined, productInterest: f.productInterest || undefined, message: f.message || undefined,
        preferredDate: f.preferredDate || null, source: f.source, consentLeadFollowup: f.consent,
      });
      toast.success(r.repeat ? "Repeat enquiry — added to the existing lead" : `Lead added${r.band ? ` · ${r.band} (${Math.round(r.combinedScore ?? 0)})` : ""}`, {
        description: r.dealerName ? `Routed to ${r.dealerName}` : r.routingFlag ? `Not routed: ${r.routingFlag.replace(/_/g, " ")}` : undefined,
      });
      onOpenChange(false);
      onCreated(r.id);
    } catch (e2) {
      const ae = e2 as ApiClientError;
      setErr(ae.message);
      if (ae.fields) setErrs(ae.fields);
    } finally {
      setBusy(false);
    }
  }

  return (
        <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
          <Field label="Name"><Input value={f.name} onChange={set("name")} maxLength={120} placeholder="Priya Sharma" autoFocus /></Field>
          <Field label="Source">
            <Select value={f.source} onChange={set("source")}>
              <option value="walk_in">Showroom walk-in</option>
              <option value="phone">Phone call</option>
              <option value="whatsapp">WhatsApp</option>
              <option value="event">Event / roadshow</option>
              <option value="manual">Other</option>
            </Select>
          </Field>
          <Field label="Phone" error={errs.phone} hint="10-digit numbers get +91"><Input value={f.phone} onChange={set("phone")} inputMode="tel" placeholder="98450 12345" aria-invalid={!!errs.phone} /></Field>
          <Field label="Email" error={errs.email}><Input value={f.email} onChange={set("email")} type="email" placeholder="name@example.com" aria-invalid={!!errs.email} /></Field>
          <Field label="City"><Input value={f.city} onChange={set("city")} placeholder="Bengaluru" /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="State"><Input value={f.region} onChange={set("region")} placeholder="Karnataka" /></Field>
            <Field label="Pincode" error={errs.pincode}><Input value={f.pincode} onChange={set("pincode")} inputMode="numeric" maxLength={6} placeholder="560001" /></Field>
          </div>
          <Field label="Product">
            <Input value={f.productInterest} onChange={set("productInterest")} list="lead-products" placeholder="Model they asked about" />
            <datalist id="lead-products">{products.map((p) => <option key={p} value={p} />)}</datalist>
          </Field>
          <Field label="Preferred visit / test-ride date" error={errs.preferredDate}><Input type="date" value={f.preferredDate} onChange={set("preferredDate")} /></Field>
          <Field label="What did they say?" className="sm:col-span-2" hint="Their words — timeline, budget, questions. This drives the explicit score.">
            <Textarea value={f.message} onChange={set("message")} maxLength={2000} placeholder="Wants a test ride this weekend, budget around 1.4 lakh…" />
          </Field>
          <label className="flex items-start gap-2.5 text-sm sm:col-span-2">
            <Checkbox checked={f.consent} onCheckedChange={(v) => setF((s) => ({ ...s, consent: v === true }))} className="mt-0.5" />
            <span>The customer agreed to be contacted by a dealer about this enquiry. <span className="text-muted-foreground">Without it the lead is kept but not routed.</span></span>
          </label>
          {err && <p className="text-sm font-medium text-destructive sm:col-span-2">{err}</p>}
          <div className="flex justify-end gap-2 sm:col-span-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" loading={busy}>Add lead</Button>
          </div>
        </form>
  );
}

export const bandDot = (b: Band | null) => (b ? BAND_COLOR[b] : "var(--muted-foreground)");
