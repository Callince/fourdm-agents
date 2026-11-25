"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { MapPin, Navigation, Phone, Search, Store } from "lucide-react";
import type { DemoDealer } from "../_lib/dealers";
import { track } from "../_lib/audience";

export function DealerLocator({ base, dealers }: { base: string; dealers: DemoDealer[] }) {
  const [q, setQ] = useState("");
  const [query, setQuery] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const cities = useMemo(() => [...new Set(dealers.map((d) => d.city))].sort(), [dealers]);
  const results = useMemo(() => {
    if (query === null) return dealers;
    const s = query.trim().toLowerCase();
    return dealers.filter((d) => d.city.toLowerCase().includes(s) || (d.region ?? "").toLowerCase().includes(s) || (d.pincode ?? "").startsWith(s) || d.name.toLowerCase().includes(s));
  }, [dealers, query]);

  const search = (term: string) => {
    const t = term.trim();
    if (!t) return;
    setQuery(t);
    setChosen(null);
    // A city or pincode — not personal data. The dealer's own city is what gets recorded.
    const hits = dealers.filter((d) => d.city.toLowerCase().includes(t.toLowerCase()) || (d.pincode ?? "").startsWith(t));
    track("dealer_locator_used", { query: /^\d+$/.test(t) ? t.slice(0, 3) + "xxx" : t.slice(0, 40), results: hits.length, city: hits[0]?.city });
  };
  const select = (d: DemoDealer) => {
    setChosen(d.id);
    track("dealer_selected", { city: d.city, region: d.region, dealer: d.name, dealer_id: d.id });
  };

  return (
    <section data-ap-section="dealer-locator" className="mx-auto max-w-6xl px-4 py-14 sm:px-6">
      <h1 className="font-display text-5xl font-extrabold tracking-tight sm:text-6xl">Find a dealer</h1>
      <p className="mt-3 text-white/65">{dealers.length} Voltra showrooms across {cities.length} cities. Test rides, financing and service under one roof.</p>

      <form role="search" className="mt-8 flex max-w-xl gap-2" data-audience-ignore onSubmit={(e) => { e.preventDefault(); search(q); }}>
        <label htmlFor="dealer-q" className="sr-only">City or pincode</label>
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-white/40" />
          <input id="dealer-q" value={q} onChange={(e) => setQ(e.target.value)} placeholder="City or pincode, e.g. Pune" autoComplete="address-level2"
            className="w-full rounded-full border border-white/15 bg-white/5 py-3.5 pl-11 pr-4 text-base text-white placeholder:text-white/35 focus:border-lime-300 focus:outline-none" />
        </div>
        <button type="submit" className="rounded-full bg-lime-300 px-6 font-semibold text-black hover:bg-lime-200">Search</button>
      </form>
      <div className="mt-4 flex flex-wrap gap-2">
        {cities.slice(0, 10).map((c) => (
          <button key={c} type="button" onClick={() => { setQ(c); search(c); }} className="rounded-full border border-white/10 px-3 py-1.5 text-xs text-white/70 hover:border-white/30 hover:text-white">{c}</button>
        ))}
      </div>

      <div className="mt-10">
        {results.length === 0 ? (
          <div className="rounded-3xl border border-dashed border-white/15 p-10 text-center">
            <Store className="mx-auto size-8 text-white/40" />
            <p className="mt-3 font-semibold">No showroom in “{query}” yet</p>
            <p className="mt-1 text-sm text-white/55">We deliver across India — request a callback and the nearest dealer will reach you.</p>
            <button type="button" data-ap-key="request-callback" data-audience-event="callback_request" data-audience-city={query ?? ""} className="mt-5 rounded-full border border-white/20 px-5 py-2.5 text-sm font-semibold hover:bg-white/10">Request a callback</button>
          </div>
        ) : (
          <ul className="grid gap-4 md:grid-cols-2">
            {results.map((d) => (
              <li key={d.id} className={`rounded-3xl border p-6 transition ${chosen === d.id ? "border-lime-300 bg-lime-300/[0.06]" : "border-white/10 bg-white/[0.03]"}`}>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="font-display text-xl font-bold">{d.name}</p>
                    <p className="mt-1 flex items-center gap-1.5 text-sm text-white/60"><MapPin className="size-3.5" /> {d.city}{d.region ? `, ${d.region}` : ""}{d.pincode ? ` ${d.pincode}` : ""}</p>
                  </div>
                  {chosen === d.id && <span className="rounded-full bg-lime-300 px-2.5 py-1 text-xs font-semibold text-black">Selected</span>}
                </div>
                <div className="mt-5 flex flex-wrap gap-2 text-sm">
                  <button type="button" data-ap-key="choose-dealer" onClick={() => select(d)} className="rounded-full bg-white px-4 py-2 font-semibold text-black hover:bg-white/90">Choose this dealer</button>
                  <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${d.name} ${d.city}`)}`} target="_blank" rel="noopener noreferrer"
                    data-audience-event="get_directions_click" data-audience-city={d.city} className="inline-flex items-center gap-1.5 rounded-full border border-white/15 px-4 py-2 hover:bg-white/10">
                    <Navigation className="size-3.5" /> Directions
                  </a>
                  {d.phone && (
                    <a href={`tel:${d.phone.replace(/\s/g, "")}`} className="inline-flex items-center gap-1.5 rounded-full border border-white/15 px-4 py-2 hover:bg-white/10"><Phone className="size-3.5" /> Call</a>
                  )}
                  {chosen === d.id && (
                    <Link href={`${base}/test-ride?city=${encodeURIComponent(d.city)}`} data-audience-cta data-ap-key="book-test-ride" data-audience-label="Book a test ride (dealer)" className="rounded-full bg-lime-300 px-4 py-2 font-semibold text-black">Book a test ride here</Link>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
