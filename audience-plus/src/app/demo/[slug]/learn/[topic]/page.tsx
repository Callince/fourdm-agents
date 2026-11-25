import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowRight, Share2 } from "lucide-react";
import { ARTICLES, articleByTopic, modelBySlug } from "../../_lib/data";

type P = { params: Promise<{ slug: string; topic: string }> };

export async function generateMetadata({ params }: P): Promise<Metadata> {
  const a = articleByTopic((await params).topic);
  return { title: a?.title ?? "Learn" };
}

export default async function Article({ params }: P) {
  const { slug, topic } = await params;
  const a = articleByTopic(topic);
  if (!a) notFound();
  const base = `/demo/${slug}`;
  const next = ARTICLES[(ARTICLES.indexOf(a) + 1) % ARTICLES.length];
  const shareText = encodeURIComponent(`${a.title} — Voltra Motors`);
  return (
    <div data-audience-page data-audience-topic={a.topic}>
      <article className="mx-auto max-w-3xl px-4 py-14 sm:px-6">
        <nav aria-label="Breadcrumb" className="text-sm text-white/50">
          <Link href={base} className="hover:text-white">Home</Link> <span aria-hidden>/</span> <Link href={`${base}/learn`} className="hover:text-white">Learn</Link>{" "}
          <span aria-hidden>/</span> <span className="capitalize text-white/80">{a.topic}</span>
        </nav>
        <p className="mt-8 text-xs font-semibold uppercase tracking-wider text-cyan-300">{a.minutes} min read</p>
        <h1 className="mt-3 font-display text-5xl font-extrabold leading-[1.02] tracking-tight sm:text-6xl">{a.title}</h1>
        <p className="mt-5 text-xl text-white/65">{a.dek}</p>
        <div className="mt-12 space-y-10">
          {a.sections.map((s) => (
            <section key={s.h}>
              <h2 className="font-display text-2xl font-bold">{s.h}</h2>
              {s.p.map((p, i) => <p key={i} className="mt-4 text-lg leading-relaxed text-white/75">{p}</p>)}
            </section>
          ))}
        </div>
        <div className="mt-12 flex flex-wrap items-center gap-3 border-t border-white/10 pt-8">
          <span className="flex items-center gap-2 text-sm text-white/55"><Share2 className="size-4" /> Share</span>
          <a href={`https://x.com/intent/tweet?text=${shareText}`} target="_blank" rel="noopener noreferrer" className="rounded-full border border-white/15 px-3 py-1.5 text-sm hover:bg-white/10">X</a>
          <a href={`https://www.facebook.com/sharer/sharer.php?u=https%3A%2F%2Fvoltra.example%2Flearn%2F${a.topic}`} target="_blank" rel="noopener noreferrer" className="rounded-full border border-white/15 px-3 py-1.5 text-sm hover:bg-white/10">Facebook</a>
          <a href={`https://wa.me/?text=${shareText}`} target="_blank" rel="noopener noreferrer" className="rounded-full border border-white/15 px-3 py-1.5 text-sm hover:bg-white/10">WhatsApp</a>
        </div>
        {a.related.length > 0 && (
          <div className="mt-12 grid gap-4 sm:grid-cols-2">
            {a.related.map((r) => {
              const m = modelBySlug(r)!;
              return (
                <Link key={r} href={`${base}/models/${r}`} className="rounded-2xl border border-white/10 p-5 hover:border-white/30">
                  <p className="text-xs uppercase tracking-wider text-white/45">Related scooter</p>
                  <p className="mt-2 font-display text-xl font-bold">{m.name}</p>
                  <p className="text-sm text-white/55">{m.range} km · {m.tagline}</p>
                </Link>
              );
            })}
          </div>
        )}
        <Link href={`${base}/learn/${next.topic}`} className="mt-12 flex items-center justify-between rounded-3xl bg-white/[0.04] p-6 hover:bg-white/[0.07]">
          <span>
            <span className="block text-xs uppercase tracking-wider text-white/45">Next read</span>
            <span className="mt-1 block font-display text-2xl font-bold">{next.title}</span>
          </span>
          <ArrowRight className="size-5" />
        </Link>
      </article>
    </div>
  );
}
