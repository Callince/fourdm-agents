"use client";

import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import { CalendarCheck, CheckCircle2, Loader2, ShieldCheck } from "lucide-react";
import { MODELS } from "../_lib/data";
import { audience } from "../_lib/audience";

type Field = "name" | "phone" | "city" | "model" | "preferred_date" | "consent_lead_followup";
type Errors = Partial<Record<Field, string>>;

const today = () => new Date().toISOString().slice(0, 10);
const plusDays = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

function validate(f: HTMLFormElement): Errors {
  const v = (n: string) => ((f.elements.namedItem(n) as HTMLInputElement | null)?.value ?? "").trim();
  const e: Errors = {};
  if (v("name").length < 2) e.name = "Please tell us your name";
  const digits = v("phone").replace(/\D/g, "").replace(/^(91|0)(?=[6-9]\d{9}$)/, "");
  if (!/^[6-9]\d{9}$/.test(digits)) e.phone = "Enter a 10-digit mobile number";
  if (!v("city")) e.city = "Choose your city";
  if (!v("model")) e.model = "Choose a scooter";
  const d = v("preferred_date");
  if (!d || d < today() || d > plusDays(60)) e.preferred_date = "Pick a date in the next 60 days";
  if (!(f.elements.namedItem("consent_lead_followup") as HTMLInputElement).checked) e.consent_lead_followup = "We need this to arrange your ride";
  return e;
}

export function TestRideForm({ base, cities, initialModel, initialCity }: { base: string; cities: string[]; initialModel: string; initialCity: string }) {
  const [errors, setErrors] = useState<Errors>({});
  const [state, setState] = useState<{ kind: "idle" } | { kind: "sending" } | { kind: "done"; dealer: string | null; ref: string | null } | { kind: "error"; message: string }>({ kind: "idle" });
  const formRef = useRef<HTMLFormElement>(null);
  const minDate = useMemo(() => today(), []);
  const maxDate = useMemo(() => plusDays(60), []);

  const clear = (n: Field) => errors[n] && setErrors((e) => ({ ...e, [n]: undefined }));
  const onSubmit = async (ev: React.FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    const f = ev.currentTarget;
    const e = validate(f);
    setErrors(e);
    const first = Object.keys(e)[0];
    if (first) {
      (f.elements.namedItem(first) as HTMLElement | null)?.focus();
      return;
    }
    const a = audience();
    if (!a) {
      setState({ kind: "error", message: "The booking service didn't load. Please refresh the page and try again." });
      return;
    }
    setState({ kind: "sending" });
    try {
      const res = await a.submitForm(f);
      const lead = res?.lead;
      if (lead?.status === "created") setState({ kind: "done", dealer: lead.lead.dealerName, ref: lead.lead.id.slice(0, 8).toUpperCase() });
      else if (lead?.status === "processing") setState({ kind: "done", dealer: null, ref: null });
      else setState({ kind: "error", message: lead && "message" in lead ? lead.message : "We couldn't send your booking. Please try again, or chat with us on WhatsApp." });
    } catch {
      setState({ kind: "error", message: "Network problem — please try again." });
    }
  };

  if (state.kind === "done") {
    return (
      <section className="mx-auto max-w-2xl px-4 py-24 text-center sm:px-6">
        <CheckCircle2 className="mx-auto size-14 text-lime-300" />
        <h1 className="mt-6 font-display text-5xl font-extrabold">You&apos;re booked in.</h1>
        <p className="mt-4 text-lg text-white/70">
          {state.dealer ? <><b className="text-white">{state.dealer}</b> will call you shortly to confirm the time.</> : "Your nearest Voltra dealer will call you shortly to confirm the time."}
        </p>
        {state.ref && <p className="mt-2 text-sm text-white/45">Reference VT-{state.ref}</p>}
        <div className="mt-10 flex flex-wrap justify-center gap-3">
          <Link href={`${base}/emi`} className="rounded-full border border-white/20 px-6 py-3 font-semibold hover:bg-white/10">Plan your EMI</Link>
          <Link href={`${base}/learn/charging`} className="rounded-full border border-white/20 px-6 py-3 font-semibold hover:bg-white/10">How charging works</Link>
        </div>
      </section>
    );
  }

  const input = "mt-2 w-full rounded-xl border bg-white/[0.04] px-4 py-3 text-base text-white placeholder:text-white/30 focus:outline-none focus:ring-2 focus:ring-lime-300/60";
  const border = (n: Field) => (errors[n] ? "border-rose-400" : "border-white/15");
  const err = (n: Field) => (errors[n] ? <p id={`${n}-err`} className="mt-1.5 text-sm text-rose-300">{errors[n]}</p> : null);
  const aria = (n: Field) => ({ "aria-invalid": !!errors[n], "aria-describedby": errors[n] ? `${n}-err` : undefined });

  return (
    <section data-ap-section="test-ride-form" className="mx-auto grid max-w-6xl gap-12 px-4 py-14 sm:px-6 lg:grid-cols-[1fr_1.1fr]">
      <div>
        <p className="text-sm font-semibold uppercase tracking-[0.2em] text-lime-300">Free · 30 minutes · No obligation</p>
        <h1 className="mt-3 font-display text-5xl font-extrabold tracking-tight sm:text-6xl">Book a test ride</h1>
        <p className="mt-4 text-white/65">Ride any Voltra at a showroom near you — or we&apos;ll bring one to your door in 40 cities.</p>
        <ul className="mt-8 space-y-3 text-sm text-white/75">
          {["A dealer confirms your slot within 30 minutes", "Bring your licence — we provide the helmet", "Talk financing, exchange and subsidy on the spot"].map((x) => (
            <li key={x} className="flex gap-2"><CalendarCheck className="size-4 shrink-0 text-lime-300" /> {x}</li>
          ))}
        </ul>
        <p className="mt-8 flex gap-2 rounded-2xl border border-white/10 p-4 text-xs text-white/55">
          <ShieldCheck className="size-4 shrink-0 text-cyan-300" />
          Your details go only to the Voltra dealer handling your ride. See <a href="#" data-audience-preferences className="underline">privacy choices</a>.
        </p>
      </div>

      <form ref={formRef} id="test_ride" data-audience-form="test_ride" data-audience-lead-form data-audience-manual noValidate onSubmit={onSubmit}
        className="rounded-[2rem] border border-white/10 bg-white/[0.03] p-6 sm:p-8">
        <div className="grid gap-5 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label htmlFor="tr-name" className="text-sm font-medium text-white/75">Full name</label>
            <input id="tr-name" name="name" autoComplete="name" className={`${input} ${border("name")}`} onChange={() => clear("name")} {...aria("name")} />
            {err("name")}
          </div>
          <div className="sm:col-span-2">
            <label htmlFor="tr-phone" className="text-sm font-medium text-white/75">Mobile number</label>
            <div className="relative">
              <span className="pointer-events-none absolute left-4 top-1/2 mt-1 -translate-y-1/2 text-white/45">+91</span>
              <input id="tr-phone" name="phone" type="tel" inputMode="numeric" autoComplete="tel-national" placeholder="98765 43210" className={`${input} ${border("phone")} pl-14`} onChange={() => clear("phone")} {...aria("phone")} />
            </div>
            {err("phone")}
          </div>
          <div>
            <label htmlFor="tr-city" className="text-sm font-medium text-white/75">City</label>
            <select id="tr-city" name="city" defaultValue={initialCity} className={`${input} ${border("city")} bg-[#11111a]`} onChange={() => clear("city")} {...aria("city")}>
              <option value="">Select…</option>
              {cities.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            {err("city")}
          </div>
          <div>
            <label htmlFor="tr-model" className="text-sm font-medium text-white/75">Scooter</label>
            <select id="tr-model" name="model" defaultValue={initialModel} className={`${input} ${border("model")} bg-[#11111a]`} onChange={() => clear("model")} {...aria("model")}>
              <option value="">Select…</option>
              {MODELS.map((m) => <option key={m.slug} value={m.name}>{m.name}</option>)}
            </select>
            {err("model")}
          </div>
          <div className="sm:col-span-2">
            <label htmlFor="tr-date" className="text-sm font-medium text-white/75">Preferred date</label>
            <input id="tr-date" name="preferred_date" type="date" min={minDate} max={maxDate} className={`${input} ${border("preferred_date")} [color-scheme:dark]`} onChange={() => clear("preferred_date")} {...aria("preferred_date")} />
            {err("preferred_date")}
          </div>
          <div className="sm:col-span-2">
            <label htmlFor="tr-msg" className="text-sm font-medium text-white/75">Anything we should know? <span className="text-white/40">(optional)</span></label>
            <textarea id="tr-msg" name="message" rows={3} placeholder="e.g. Budget, exchange of an old scooter, best time to call" className={`${input} border-white/15`} />
          </div>
          <div className="sm:col-span-2">
            <label className="flex items-start gap-3 text-sm text-white/75">
              <input type="checkbox" name="consent_lead_followup" className="mt-0.5 size-5 shrink-0 accent-lime-300" onChange={() => clear("consent_lead_followup")} {...aria("consent_lead_followup")} />
              <span>I agree that the nearest authorised Voltra dealer may contact me about this test ride.</span>
            </label>
            {err("consent_lead_followup")}
          </div>
        </div>
        {state.kind === "error" && <p role="alert" className="mt-5 rounded-xl bg-rose-500/15 px-4 py-3 text-sm text-rose-200">{state.message}</p>}
        <button type="submit" disabled={state.kind === "sending"} data-ap-key="submit-test-ride" data-audience-label="Book a test ride (submit)"
          className="mt-6 inline-flex w-full items-center justify-center gap-2 rounded-full bg-lime-300 px-6 py-4 text-base font-semibold text-black transition hover:bg-lime-200 disabled:opacity-60">
          {state.kind === "sending" ? <><Loader2 className="size-4 animate-spin" /> Booking…</> : "Book my test ride"}
        </button>
      </form>
    </section>
  );
}
