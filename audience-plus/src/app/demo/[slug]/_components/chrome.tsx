"use client";

import Link from "next/link";
import { useState } from "react";
import { usePathname } from "next/navigation";
import { Menu, MessageCircle, Search, X, Zap } from "lucide-react";
import { WHATSAPP } from "../_lib/data";

const NAV = [
  ["Models", "/models/s1-pro"],
  ["Compare", "/compare"],
  ["EMI", "/emi"],
  ["Dealers", "/dealers"],
  ["Learn", "/learn"],
  ["Stories", "/stories/range"],
  ["Downloads", "/downloads"],
] as const;

export function Header({ base }: { base: string }) {
  const [open, setOpen] = useState(false);
  const path = usePathname();
  const active = (href: string) => path.startsWith(`${base}${href.split("/").slice(0, 2).join("/")}`);
  return (
    <header className="sticky top-0 z-40 border-b border-white/10 bg-[#07070d]/80 text-white backdrop-blur-xl">
      <div className="mx-auto flex h-16 max-w-7xl items-center gap-6 px-4 sm:px-6">
        <Link href={base} className="flex items-center gap-2" aria-label="Voltra Motors home">
          <span className="grid size-8 place-items-center rounded-xl bg-gradient-to-br from-lime-300 to-cyan-400 text-black">
            <Zap className="size-4" strokeWidth={2.6} />
          </span>
          <span className="font-display text-lg font-bold tracking-tight">VOLTRA</span>
        </Link>
        <nav aria-label="Main" className="hidden flex-1 items-center gap-1 lg:flex">
          {NAV.map(([label, href]) => (
            <Link key={href} href={`${base}${href}`} className={`rounded-full px-3 py-1.5 text-sm transition ${active(href) ? "bg-white/10 text-white" : "text-white/65 hover:text-white"}`}>
              {label}
            </Link>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-2">
          <Link href={`${base}/search`} aria-label="Search" className="grid size-9 place-items-center rounded-full text-white/70 hover:bg-white/10 hover:text-white">
            <Search className="size-4" />
          </Link>
          <Link href={`${base}/test-ride`} data-audience-cta data-audience-label="Book a test ride (header)" className="hidden rounded-full bg-lime-300 px-4 py-2 text-sm font-semibold text-black transition hover:bg-lime-200 sm:inline-block">
            Book a test ride
          </Link>
          <button type="button" className="grid size-9 place-items-center rounded-full text-white/80 hover:bg-white/10 lg:hidden" aria-label={open ? "Close menu" : "Open menu"} aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? <X className="size-5" /> : <Menu className="size-5" />}
          </button>
        </div>
      </div>
      {open && (
        <nav aria-label="Mobile" className="border-t border-white/10 px-4 pb-4 lg:hidden">
          {NAV.map(([label, href]) => (
            <Link key={href} href={`${base}${href}`} onClick={() => setOpen(false)} className="block rounded-xl px-3 py-3 text-base text-white/80 hover:bg-white/5">
              {label}
            </Link>
          ))}
          <Link href={`${base}/test-ride`} onClick={() => setOpen(false)} className="mt-2 block rounded-full bg-lime-300 px-4 py-3 text-center font-semibold text-black">
            Book a test ride
          </Link>
        </nav>
      )}
    </header>
  );
}

export function WhatsAppFab() {
  return (
    <a href={WHATSAPP} target="_blank" rel="noopener noreferrer" aria-label="Chat with Voltra on WhatsApp"
      className="fixed bottom-5 right-5 z-40 flex items-center gap-2 rounded-full bg-[#25D366] px-4 py-3 text-sm font-semibold text-white shadow-xl shadow-emerald-900/30 transition hover:scale-105">
      <MessageCircle className="size-5" />
      <span className="hidden sm:inline">Chat on WhatsApp</span>
    </a>
  );
}

export function Footer({ base }: { base: string }) {
  const cols: [string, [string, string][]][] = [
    ["Scooters", [["Voltra S1", "/models/s1"], ["Voltra S1 Pro", "/models/s1-pro"], ["Voltra X3", "/models/x3"], ["Voltra Cargo C", "/models/cargo-c"]]],
    ["Buy", [["Book a test ride", "/test-ride"], ["EMI calculator", "/emi"], ["Find a dealer", "/dealers"], ["Compare models", "/compare"]]],
    ["Learn", [["Range", "/learn/range"], ["Charging", "/learn/charging"], ["Subsidy guide", "/learn/subsidy"], ["Service", "/learn/service"]]],
  ];
  return (
    <footer className="border-t border-white/10 bg-[#050509] text-white/70">
      <div className="mx-auto grid max-w-7xl gap-10 px-4 py-14 sm:px-6 md:grid-cols-[1.4fr_repeat(3,1fr)]">
        <div>
          <p className="font-display text-2xl font-bold text-white">Ride the future. Quietly.</p>
          <p className="mt-3 max-w-sm text-sm">Voltra Motors builds electric scooters in Hosur, Tamil Nadu, for riders across India.</p>
          <div className="mt-5 flex gap-3 text-sm">
            <a href="https://www.instagram.com/voltra.example" target="_blank" rel="noopener noreferrer" className="rounded-full border border-white/15 px-3 py-1.5 hover:bg-white/10">Instagram</a>
            <a href="https://www.youtube.com/@voltra.example" target="_blank" rel="noopener noreferrer" className="rounded-full border border-white/15 px-3 py-1.5 hover:bg-white/10">YouTube</a>
            <a href="https://x.com/voltra_example" target="_blank" rel="noopener noreferrer" className="rounded-full border border-white/15 px-3 py-1.5 hover:bg-white/10">X</a>
          </div>
        </div>
        {cols.map(([h, links]) => (
          <div key={h}>
            <p className="text-sm font-semibold text-white">{h}</p>
            <ul className="mt-3 space-y-2 text-sm">
              {links.map(([l, href]) => (
                <li key={href}><Link href={`${base}${href}`} className="hover:text-white">{l}</Link></li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <div className="border-t border-white/10">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-5 text-xs sm:px-6">
          <span>© 2026 Voltra Motors (demo brand)</span>
          <a href="#" data-audience-preferences className="underline-offset-4 hover:text-white hover:underline">Privacy choices</a>
          <a href="tel:+918045678900" className="hover:text-white">Call 080 4567 8900</a>
          <a href="mailto:hello@voltra.example" className="hover:text-white">hello@voltra.example</a>
          <span className="ml-auto text-white/40">Demo site for Audience+ — every interaction here is recorded, with your consent, by the real SDK.</span>
        </div>
      </div>
    </footer>
  );
}
