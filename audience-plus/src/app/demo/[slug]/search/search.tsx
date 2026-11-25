"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { Search, SearchX } from "lucide-react";
import { audience } from "../_lib/audience";

export type Doc = { href: string; title: string; kind: string; text: string; snippet: string };

function run(docs: Doc[], q: string) {
  const terms = q.toLowerCase().split(/\s+/).filter((t) => t.length > 1);
  if (!terms.length) return [];
  return docs
    .map((d) => {
      const hay = `${d.title} ${d.text}`.toLowerCase();
      const score = terms.reduce((s, t) => s + (d.title.toLowerCase().includes(t) ? 3 : 0) + (hay.includes(t) ? 1 : 0), 0);
      const all = terms.every((t) => hay.includes(t));
      return { d, score: all ? score : 0 };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.d);
}

export function SiteSearch({ docs, initial }: { docs: Doc[]; initial: string }) {
  const [q, setQ] = useState(initial);
  const [term, setTerm] = useState(initial);
  const results = useMemo(() => run(docs, term), [docs, term]);
  const sent = useRef<string | null>(null);

  // Report each submitted search once, with its result count (0 → zero_result_search as well).
  useEffect(() => {
    if (!term.trim() || sent.current === term) return;
    let tries = 0;
    const t = setInterval(() => {
      const a = audience();
      if (a || ++tries > 20) {
        clearInterval(t);
        if (a) {
          sent.current = term;
          a.search(term, results.length);
        }
      }
    }, 150);
    return () => clearInterval(t);
  }, [term, results.length]);

  return (
    <section className="mx-auto max-w-4xl px-4 py-14 sm:px-6">
      <h1 className="font-display text-5xl font-extrabold tracking-tight sm:text-6xl">Search</h1>
      <form role="search" className="relative mt-8" data-audience-ignore onSubmit={(e) => { e.preventDefault(); setTerm(q.trim()); window.history.replaceState(null, "", `?q=${encodeURIComponent(q.trim())}`); }}>
        <label htmlFor="site-q" className="sr-only">Search Voltra</label>
        <Search className="pointer-events-none absolute left-5 top-1/2 size-5 -translate-y-1/2 text-white/40" />
        <input id="site-q" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Try “charging time”, “subsidy” or “hydrogen”" autoFocus
          className="w-full rounded-full border border-white/15 bg-white/5 py-4 pl-14 pr-28 text-lg text-white placeholder:text-white/35 focus:border-lime-300 focus:outline-none" />
        <button type="submit" className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-lime-300 px-5 py-2.5 font-semibold text-black hover:bg-lime-200">Search</button>
      </form>

      {term && (
        <div className="mt-10" aria-live="polite">
          {results.length === 0 ? (
            <div className="rounded-3xl border border-dashed border-white/15 p-10 text-center">
              <SearchX className="mx-auto size-8 text-white/40" />
              <p className="mt-3 font-semibold">No results for “{term}”</p>
              <p className="mt-1 text-sm text-white/55">We don&apos;t make that (yet). Try a model name, “range” or “EMI” — or ask us on WhatsApp.</p>
            </div>
          ) : (
            <>
              <p className="text-sm text-white/50">{results.length} result{results.length === 1 ? "" : "s"} for “{term}”</p>
              <ul className="mt-4 space-y-3">
                {results.map((r, i) => (
                  <li key={r.href}>
                    <Link href={r.href} data-audience-event="search_result_click" data-audience-term={term} data-audience-position={i + 1}
                      className="block rounded-2xl border border-white/10 p-5 transition hover:border-white/30 hover:bg-white/[0.04]">
                      <span className="text-xs uppercase tracking-wider text-white/45">{r.kind}</span>
                      <span className="mt-1 block font-display text-xl font-bold">{r.title}</span>
                      <span className="mt-1 block text-sm text-white/60">{r.snippet}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </section>
  );
}
