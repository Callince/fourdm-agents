import Link from "next/link";
import { ArrowRight, BatteryCharging, Gauge, IndianRupee, MapPin, PlayCircle, ShieldCheck, Wrench, Zap } from "lucide-react";
import { ARTICLES, MODELS, inr } from "./_lib/data";
import { Scooter } from "./_components/scooter";

const TOPIC_ICON = { range: Gauge, charging: BatteryCharging, pricing: IndianRupee, subsidy: IndianRupee, safety: ShieldCheck, battery: BatteryCharging, service: Wrench } as const;

export default async function DemoHome({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const base = `/demo/${slug}`;
  const pro = MODELS[1];
  return (
    <div data-audience-page>
      {/* Hero */}
      <section data-ap-section="hero" className="relative overflow-hidden">
        <div aria-hidden className="pointer-events-none absolute inset-0">
          <div className="absolute -left-40 -top-40 size-[36rem] rounded-full bg-violet-600/30 blur-[120px]" />
          <div className="absolute -right-32 top-10 size-[30rem] rounded-full bg-pink-500/25 blur-[120px]" />
          <div className="absolute bottom-0 left-1/3 size-[26rem] rounded-full bg-cyan-400/20 blur-[120px]" />
        </div>
        <div className="relative mx-auto grid max-w-7xl items-center gap-10 px-4 pb-16 pt-14 sm:px-6 md:pt-24 lg:grid-cols-[1.05fr_1fr]">
          <div>
            <p className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/5 px-3 py-1 text-xs font-medium text-white/80">
              <span className="size-1.5 rounded-full bg-lime-300" /> New: Volt Fast — 50 km in 15 minutes
            </p>
            <h1 className="mt-6 font-display text-5xl font-extrabold leading-[0.95] tracking-tight sm:text-7xl lg:text-8xl">
              Go electric.
              <br />
              <span className="bg-gradient-to-r from-lime-300 via-cyan-300 to-violet-400 bg-clip-text text-transparent">Go further.</span>
            </h1>
            <p className="mt-6 max-w-xl text-lg text-white/70">
              Up to 212 km on a charge, about a quarter of a rupee a kilometre, and a dealer within 20 minutes of you in 120 cities.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Link href={`${base}/test-ride`} data-audience-cta data-ap-key="book-test-ride" data-audience-label="Book a test ride (hero)" className="inline-flex items-center gap-2 rounded-full bg-lime-300 px-6 py-3.5 font-semibold text-black transition hover:bg-lime-200">
                Book a free test ride <ArrowRight className="size-4" />
              </Link>
              <Link href={`${base}/models/s1-pro`} data-audience-cta data-ap-key="explore-model" data-audience-label="Explore S1 Pro (hero)" className="inline-flex items-center gap-2 rounded-full border border-white/20 px-6 py-3.5 font-semibold text-white transition hover:bg-white/10">
                Explore S1 Pro
              </Link>
            </div>
            <dl className="mt-12 grid max-w-lg grid-cols-3 gap-6">
              {[["212 km", "certified range"], ["50 min", "to 80% on Volt Fast"], ["₹0.25", "per km to run"]].map(([k, v]) => (
                <div key={v}>
                  <dt className="font-display text-2xl font-bold tabular sm:text-3xl">{k}</dt>
                  <dd className="mt-1 text-xs text-white/55 sm:text-sm">{v}</dd>
                </div>
              ))}
            </dl>
          </div>
          <div className="relative">
            <div className="absolute inset-x-8 bottom-6 h-24 rounded-full bg-gradient-to-r from-violet-500/40 to-pink-500/40 blur-3xl" aria-hidden />
            <Scooter hue={pro.hue} id="hero" className="relative w-full drop-shadow-2xl" />
          </div>
        </div>
      </section>

      {/* Lineup */}
      <section data-ap-section="models" className="mx-auto max-w-7xl px-4 py-20 sm:px-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-sm font-semibold uppercase tracking-[0.2em] text-lime-300">The lineup</p>
            <h2 className="mt-3 font-display text-4xl font-bold sm:text-5xl">One for every road.</h2>
          </div>
          <Link href={`${base}/compare`} className="inline-flex items-center gap-1 text-sm font-semibold text-white/80 hover:text-white">
            Compare all models <ArrowRight className="size-4" />
          </Link>
        </div>
        <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {MODELS.map((m) => (
            <Link key={m.slug} href={`${base}/models/${m.slug}`} className="group relative overflow-hidden rounded-3xl border border-white/10 bg-white/[0.03] p-5 transition hover:-translate-y-1 hover:border-white/25 hover:bg-white/[0.06]">
              <div className="absolute -right-10 -top-10 size-40 rounded-full opacity-40 blur-3xl" style={{ background: `linear-gradient(135deg, ${m.hue[0]}, ${m.hue[1]})` }} aria-hidden />
              <Scooter hue={m.hue} id={`card-${m.slug}`} className="relative -mx-2 w-[calc(100%+1rem)]" />
              <p className="mt-2 font-display text-2xl font-bold">{m.name}</p>
              <p className="text-sm text-white/60">{m.tagline}</p>
              <div className="mt-4 flex items-center justify-between text-sm">
                <span className="tabular text-white/80">{m.range} km · {m.topSpeed} km/h</span>
                <span className="font-semibold tabular">{inr(m.price)}</span>
              </div>
            </Link>
          ))}
        </div>
      </section>

      {/* Story teaser */}
      <section className="mx-auto max-w-7xl px-4 sm:px-6">
        <Link href={`${base}/stories/range`} className="group relative block overflow-hidden rounded-[2rem] border border-white/10 bg-gradient-to-br from-violet-700 via-fuchsia-600 to-orange-500 p-8 sm:p-14">
          <div className="absolute inset-0 bg-[radial-gradient(circle_at_80%_20%,rgba(255,255,255,.25),transparent_45%)]" aria-hidden />
          <div className="relative max-w-2xl">
            <p className="text-sm font-semibold uppercase tracking-[0.2em] text-white/80">Film · 40 seconds</p>
            <h2 className="mt-3 font-display text-4xl font-extrabold leading-tight sm:text-6xl">Bengaluru to Mysuru. One charge.</h2>
            <p className="mt-4 text-white/85">We rode an S1 Pro 147 km through traffic, highway and the Srirangapatna climb — and arrived with 21% to spare.</p>
            <span className="mt-8 inline-flex items-center gap-2 rounded-full bg-white px-5 py-3 font-semibold text-black transition group-hover:gap-3">
              <PlayCircle className="size-5" /> Watch the ride
            </span>
          </div>
        </Link>
      </section>

      {/* Why electric */}
      <section data-ap-section="why-electric" className="mx-auto max-w-7xl px-4 py-20 sm:px-6">
        <div className="grid gap-5 md:grid-cols-3">
          {[
            { icon: IndianRupee, h: "₹40,000 saved", p: "What a 30 km-a-day rider saves on fuel over three years, against a 110 cc petrol scooter." },
            { icon: Zap, h: "1,800+ fast chargers", p: "Volt Fast points in 120 cities, live in the app — plus a home charger in every box." },
            { icon: ShieldCheck, h: "8-year battery warranty", p: "8 years or 80,000 km, with at least 70% capacity guaranteed at the end of it." },
          ].map(({ icon: Icon, h, p }) => (
            <div key={h} className="rounded-3xl border border-white/10 bg-white/[0.03] p-7">
              <Icon className="size-7 text-lime-300" />
              <p className="mt-5 font-display text-2xl font-bold">{h}</p>
              <p className="mt-2 text-sm text-white/65">{p}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Learn */}
      <section data-ap-section="learn" className="border-y border-white/10 bg-white/[0.02]">
        <div className="mx-auto max-w-7xl px-4 py-20 sm:px-6">
          <p className="text-sm font-semibold uppercase tracking-[0.2em] text-cyan-300">Before you buy</p>
          <h2 className="mt-3 font-display text-4xl font-bold sm:text-5xl">Straight answers.</h2>
          <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {ARTICLES.map((a) => {
              const Icon = TOPIC_ICON[a.topic as keyof typeof TOPIC_ICON] ?? Gauge;
              return (
                <Link key={a.topic} href={`${base}/learn/${a.topic}`} className="rounded-2xl border border-white/10 p-5 transition hover:border-white/25 hover:bg-white/[0.04]">
                  <Icon className="size-5 text-cyan-300" />
                  <p className="mt-4 font-semibold">{a.title}</p>
                  <p className="mt-1 text-sm text-white/55">{a.dek}</p>
                </Link>
              );
            })}
          </div>
        </div>
      </section>

      {/* Closing CTA */}
      <section className="mx-auto max-w-7xl px-4 py-20 sm:px-6">
        <div className="grid gap-5 md:grid-cols-2">
          <Link href={`${base}/dealers`} data-audience-cta data-ap-key="find-dealer" data-audience-label="Find a dealer (home)" className="group rounded-3xl bg-lime-300 p-8 text-black">
            <MapPin className="size-7" />
            <p className="mt-6 font-display text-3xl font-bold">Find your nearest Voltra dealer</p>
            <p className="mt-2 text-black/70">Test rides, financing and same-day delivery at 400+ showrooms.</p>
          </Link>
          <Link href={`${base}/emi`} data-audience-cta data-ap-key="calc-emi" data-audience-label="Calculate EMI (home)" className="group rounded-3xl border border-white/15 bg-white/[0.04] p-8">
            <IndianRupee className="size-7 text-lime-300" />
            <p className="mt-6 font-display text-3xl font-bold">EMIs from {inr(2499)}/month</p>
            <p className="mt-2 text-white/65">Work out your monthly payment in 30 seconds.</p>
          </Link>
        </div>
      </section>
    </div>
  );
}
