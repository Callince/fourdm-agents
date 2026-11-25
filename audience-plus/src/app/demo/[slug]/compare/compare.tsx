"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { MODELS, inr, modelBySlug, type Model } from "../_lib/data";
import { Scooter } from "../_components/scooter";
import { track } from "../_lib/audience";

const ROWS: [string, (m: Model) => string, (m: Model) => number][] = [
  ["Price (ex-showroom)", (m) => inr(m.price), (m) => -m.price],
  ["Certified range", (m) => `${m.range} km`, (m) => m.range],
  ["Top speed", (m) => `${m.topSpeed} km/h`, (m) => m.topSpeed],
  ["Battery", (m) => `${m.battery.toFixed(1)} kWh`, (m) => m.battery],
  ["Acceleration", (m) => m.accel, () => 0],
  ["Charging", (m) => m.charge, () => 0],
  ["Kerb weight", (m) => `${m.weight} kg`, (m) => -m.weight],
  ["Storage", (m) => `${m.boot} L`, (m) => m.boot],
];

export function Compare({ base, initial }: { base: string; initial: string[] }) {
  const [a, setA] = useState(modelBySlug(initial[0] ?? "")?.slug ?? "s1-pro");
  const [b, setB] = useState(modelBySlug(initial[1] ?? "")?.slug ?? (initial[0] === "x3" ? "s1-pro" : "x3"));
  const viewed = useRef("");
  const ma = modelBySlug(a)!, mb = modelBySlug(b)!;

  useEffect(() => {
    const key = [a, b].sort().join("|");
    if (a === b || viewed.current === key) return;
    viewed.current = key;
    // The SDK may still be loading on first paint; give it a moment.
    const t = setTimeout(() => track("comparison_view", { products: [ma.name, mb.name], product: ma.name }), 600);
    return () => clearTimeout(t);
  }, [a, b, ma.name, mb.name]);

  const pick = (side: "a" | "b", v: string) => {
    (side === "a" ? setA : setB)(v);
    track("comparison_added", { product: modelBySlug(v)!.name });
  };

  return (
    <section className="mx-auto max-w-6xl px-4 py-14 sm:px-6">
      <h1 className="font-display text-5xl font-extrabold tracking-tight sm:text-6xl">Compare</h1>
      <p className="mt-3 text-white/65">Pick any two scooters. The better number in each row is highlighted.</p>
      <div className="mt-10 grid grid-cols-2 gap-4 sm:gap-8">
        {([["a", ma, a], ["b", mb, b]] as const).map(([side, m, v]) => (
          <div key={side} className="rounded-3xl border border-white/10 bg-white/[0.03] p-4 sm:p-6">
            <label className="block text-xs font-medium uppercase tracking-wider text-white/50" htmlFor={`cmp-${side}`}>Model {side === "a" ? "1" : "2"}</label>
            <select id={`cmp-${side}`} name={`compare_${side}`} value={v} onChange={(e) => pick(side, e.target.value)}
              className="mt-2 w-full rounded-xl border border-white/15 bg-[#11111a] px-3 py-2.5 text-base font-semibold text-white">
              {MODELS.map((x) => <option key={x.slug} value={x.slug}>{x.name}</option>)}
            </select>
            <Scooter hue={m.hue} id={`cmp-${side}-${m.slug}`} className="mt-4 w-full" />
            <Link href={`${base}/models/${m.slug}`} className="mt-2 inline-block text-sm font-semibold text-lime-300 hover:text-lime-200">View {m.short} →</Link>
          </div>
        ))}
      </div>
      <div className="mt-8 overflow-x-auto rounded-3xl border border-white/10">
        <table className="w-full min-w-[520px] text-sm">
          <tbody className="divide-y divide-white/10">
            {ROWS.map(([label, fmt, score]) => {
              const sa = score(ma), sb = score(mb);
              return (
                <tr key={label}>
                  <th scope="row" className="w-1/3 px-5 py-4 text-left font-medium text-white/60">{label}</th>
                  <td className={`px-5 py-4 tabular ${sa > sb ? "font-semibold text-lime-300" : ""}`}>{fmt(ma)}</td>
                  <td className={`px-5 py-4 tabular ${sb > sa ? "font-semibold text-lime-300" : ""}`}>{fmt(mb)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="mt-8 flex flex-wrap gap-3">
        <Link href={`${base}/test-ride?model=${a}`} data-audience-cta data-audience-label="Book a test ride (compare)" className="rounded-full bg-lime-300 px-6 py-3 font-semibold text-black hover:bg-lime-200">Test ride the {ma.short}</Link>
        <Link href={`${base}/emi?model=${a}`} className="rounded-full border border-white/20 px-6 py-3 font-semibold hover:bg-white/10">Work out the EMI</Link>
      </div>
    </section>
  );
}
