import type { Metadata } from "next";
import Link from "next/link";
import { ARTICLES } from "../_lib/data";

export const metadata: Metadata = { title: "Learn" };

export default async function LearnIndex({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const base = `/demo/${slug}`;
  return (
    <div data-audience-page>
      <section className="mx-auto max-w-6xl px-4 py-14 sm:px-6">
        <p className="text-sm font-semibold uppercase tracking-[0.2em] text-cyan-300">Learn</p>
        <h1 className="mt-3 font-display text-5xl font-extrabold tracking-tight sm:text-6xl">Everything about going electric.</h1>
        <div className="mt-12 grid gap-5 md:grid-cols-2">
          {ARTICLES.map((a, i) => (
            <Link key={a.topic} href={`${base}/learn/${a.topic}`}
              className={`group rounded-3xl border border-white/10 p-7 transition hover:border-white/30 ${i === 0 ? "bg-gradient-to-br from-cyan-500/20 to-violet-600/20 md:col-span-2" : "bg-white/[0.03]"}`}>
              <p className="text-xs font-semibold uppercase tracking-wider text-white/50">{a.topic} · {a.minutes} min read</p>
              <p className="mt-3 font-display text-3xl font-bold">{a.title}</p>
              <p className="mt-2 text-white/60">{a.dek}</p>
            </Link>
          ))}
        </div>
      </section>
    </div>
  );
}
