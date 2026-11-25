import type { Metadata } from "next";
import Link from "next/link";
import { StoryPlayer } from "./player";

export const metadata: Metadata = { title: "Bengaluru to Mysuru on one charge" };

export default async function RangeStory({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const base = `/demo/${slug}`;
  return (
    <div data-audience-page data-audience-topic="range">
      <section className="mx-auto max-w-5xl px-4 py-14 sm:px-6">
        <p className="text-sm font-semibold uppercase tracking-[0.2em] text-pink-300">Stories · Range</p>
        <h1 className="mt-3 font-display text-5xl font-extrabold leading-[1] tracking-tight sm:text-7xl">147 km. One charge. 21% to spare.</h1>
        <p className="mt-5 max-w-2xl text-lg text-white/65">Range anxiety is mostly about the unknown. So we rode an ordinary S1 Pro from Bengaluru to Mysuru on a Tuesday, with a camera running.</p>
        <div className="mt-10">
          <StoryPlayer />
        </div>
        <div className="mt-12 grid gap-6 md:grid-cols-3">
          {[["147 km", "ridden in mixed traffic and highway"], ["58 km/h", "average speed, Eco mode"], ["₹31", "of electricity, charged at home"]].map(([k, v]) => (
            <div key={k} className="rounded-3xl border border-white/10 bg-white/[0.03] p-6">
              <p className="font-display text-4xl font-bold tabular">{k}</p>
              <p className="mt-1 text-sm text-white/55">{v}</p>
            </div>
          ))}
        </div>
        <div className="mt-12 flex flex-wrap gap-3">
          <Link href={`${base}/test-ride?model=s1-pro`} data-audience-cta data-audience-label="Book a test ride (story)" className="rounded-full bg-lime-300 px-6 py-3.5 font-semibold text-black hover:bg-lime-200">Ride an S1 Pro yourself</Link>
          <Link href={`${base}/learn/range`} className="rounded-full border border-white/20 px-6 py-3.5 font-semibold hover:bg-white/10">How range really works</Link>
        </div>
      </section>
    </div>
  );
}
