"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { MODELS, inr, modelBySlug } from "../_lib/data";
import { track } from "../_lib/audience";

function emi(principal: number, annualRate: number, months: number) {
  const r = annualRate / 12 / 100;
  return r === 0 ? principal / months : (principal * r) / (1 - Math.pow(1 + r, -months));
}

export function Emi({ base, initialModel }: { base: string; initialModel: string }) {
  const [model, setModel] = useState(modelBySlug(initialModel)?.slug ?? "s1-pro");
  const [down, setDown] = useState(20);
  const [months, setMonths] = useState(36);
  const [rate, setRate] = useState(10.99);
  const touched = useRef(false);
  const m = modelBySlug(model)!;
  const subsidy = 5000;
  const onRoad = m.price + 6500; // insurance + registration (EV rates)
  const principal = Math.max(0, (onRoad - subsidy) * (1 - down / 100));
  const monthly = emi(principal, rate, months);
  const fuelSaving = 30 * 30 * (2.3 - 0.25); // 30 km/day, petrol vs electric per km

  // One price_calculator_use per settled configuration (debounced), not per slider tick.
  useEffect(() => {
    if (!touched.current) return;
    const t = setTimeout(() => track("price_calculator_use", { product: m.name, tenure: months, down_payment_pct: down, rate }), 900);
    return () => clearTimeout(t);
  }, [m.name, months, down, rate]);
  const touch = <T,>(set: (v: T) => void) => (v: T) => { touched.current = true; set(v); };

  return (
    <section data-ap-section="emi-calculator" className="mx-auto grid max-w-6xl gap-10 px-4 py-14 sm:px-6 lg:grid-cols-[1.2fr_1fr]">
      <div>
        <h1 className="font-display text-5xl font-extrabold tracking-tight sm:text-6xl">EMI calculator</h1>
        <p className="mt-3 text-white/65">Indicative figures from our financing partners. Your dealer confirms the final offer.</p>
        <form className="mt-10 space-y-8" data-audience-ignore onSubmit={(e) => e.preventDefault()}>
          <div>
            <label htmlFor="emi-model" className="text-sm font-medium text-white/70">Scooter</label>
            <select id="emi-model" value={model} onChange={(e) => touch(setModel)(e.target.value)} className="mt-2 w-full rounded-xl border border-white/15 bg-[#11111a] px-3 py-3 text-base font-semibold">
              {MODELS.map((x) => <option key={x.slug} value={x.slug}>{x.name} — {inr(x.price)}</option>)}
            </select>
          </div>
          {([
            ["Down payment", `${down}%`, down, 0, 60, 5, setDown],
            ["Tenure", `${months} months`, months, 12, 48, 6, setMonths],
            ["Interest rate", `${rate.toFixed(2)}% p.a.`, rate, 7, 18, 0.25, setRate],
          ] as const).map(([label, shown, value, min, max, step, set]) => (
            <div key={label}>
              <div className="flex justify-between text-sm"><span className="font-medium text-white/70">{label}</span><span className="font-semibold tabular">{shown}</span></div>
              <input type="range" aria-label={label} min={min} max={max} step={step} value={value} onChange={(e) => touch(set as (v: number) => void)(Number(e.target.value))} className="mt-3 w-full accent-lime-300" />
            </div>
          ))}
        </form>
      </div>
      <div className="lg:pt-24">
        <div className="rounded-[2rem] bg-gradient-to-br from-lime-300 via-emerald-300 to-cyan-300 p-8 text-black">
          <p className="text-sm font-semibold uppercase tracking-wider text-black/60">Your monthly EMI</p>
          <p className="mt-2 font-display text-6xl font-extrabold tabular">{inr(monthly)}</p>
          <dl className="mt-6 space-y-2 text-sm">
            {[["On-road price", inr(onRoad)], ["EV subsidy", `− ${inr(subsidy)}`], ["Loan amount", inr(principal)], ["Total interest", inr(monthly * months - principal)]].map(([k, v]) => (
              <div key={k} className="flex justify-between border-b border-black/10 pb-2"><dt className="text-black/65">{k}</dt><dd className="font-semibold tabular">{v}</dd></div>
            ))}
          </dl>
          <p className="mt-6 rounded-2xl bg-black/10 p-4 text-sm">You&apos;d save about <b>{inr(fuelSaving)}</b> a month on fuel riding 30 km a day — that covers {Math.min(100, Math.round((fuelSaving / monthly) * 100))}% of this EMI.</p>
          <Link href={`${base}/test-ride?model=${model}`} data-audience-cta data-ap-key="book-test-ride" data-audience-label="Book a test ride (EMI)" className="mt-6 block rounded-full bg-black px-6 py-3.5 text-center font-semibold text-white hover:bg-black/85">Book a test ride</Link>
        </div>
      </div>
    </section>
  );
}
