import type { Metadata } from "next";
import { ARTICLES, MODELS, inr } from "../_lib/data";
import { SiteSearch, type Doc } from "./search";

export const metadata: Metadata = { title: "Search" };

export default async function SearchPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ q?: string }> }) {
  const { slug } = await params;
  const { q } = await searchParams;
  const base = `/demo/${slug}`;
  const docs: Doc[] = [
    ...MODELS.map((m) => ({ href: `${base}/models/${m.slug}`, title: m.name, kind: "Scooter", text: `${m.tagline} ${m.blurb} ${m.highlights.join(" ")} range ${m.range} km top speed ${m.topSpeed} price ${inr(m.price)} ${m.charge} battery`, snippet: `${m.range} km · ${m.topSpeed} km/h · ${inr(m.price)}` })),
    ...ARTICLES.map((a) => ({ href: `${base}/learn/${a.topic}`, title: a.title, kind: "Guide", text: `${a.topic} ${a.dek} ${a.sections.map((s) => `${s.h} ${s.p.join(" ")}`).join(" ")}`, snippet: a.dek })),
    { href: `${base}/emi`, title: "EMI calculator", kind: "Tool", text: "emi loan finance monthly payment interest down payment price on road", snippet: "Work out your monthly payment" },
    { href: `${base}/dealers`, title: "Find a dealer", kind: "Tool", text: "dealer showroom near me service center location test ride city", snippet: "Showrooms across India" },
    { href: `${base}/test-ride`, title: "Book a test ride", kind: "Tool", text: "test ride book demo trial", snippet: "Free, 30 minutes, no obligation" },
    { href: `${base}/downloads`, title: "Downloads", kind: "Documents", text: "brochure pdf spec sheet price list warranty catalog download", snippet: "Brochures, spec sheets and price list" },
    { href: `${base}/stories/range`, title: "147 km on one charge", kind: "Film", text: "range video story bengaluru mysuru ride film", snippet: "Watch the Bengaluru–Mysuru ride" },
  ];
  return (
    <div data-audience-page>
      <SiteSearch docs={docs} initial={q ?? ""} />
    </div>
  );
}
