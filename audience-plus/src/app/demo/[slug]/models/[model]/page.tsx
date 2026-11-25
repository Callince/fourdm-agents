import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowRight, Check, Download, FileText, Scale } from "lucide-react";
import { MODELS, inr, modelBySlug } from "../../_lib/data";
import { View360 } from "../../_components/view360";

type P = { params: Promise<{ slug: string; model: string }> };

export async function generateMetadata({ params }: P): Promise<Metadata> {
  const m = modelBySlug((await params).model);
  return { title: m ? m.name : "Model" };
}

export default async function ModelPage({ params }: P) {
  const { slug, model } = await params;
  const m = modelBySlug(model);
  if (!m) notFound();
  const base = `/demo/${slug}`;
  const specs: [string, string][] = [
    ["Certified range (IDC)", `${m.range} km`],
    ["Top speed", `${m.topSpeed} km/h`],
    ["Battery", `${m.battery.toFixed(1)} kWh lithium-ion`],
    ["Acceleration", m.accel],
    ["Charging", m.charge],
    ["Kerb weight", `${m.weight} kg`],
    ["Under-seat storage", `${m.boot} L`],
    ["Ex-showroom price", inr(m.price)],
  ];
  const others = MODELS.filter((x) => x.slug !== m.slug);
  return (
    <div data-audience-page data-audience-product={m.name} data-audience-topic="range">
      <section data-ap-section="model-hero" className="relative overflow-hidden">
        <div aria-hidden className="pointer-events-none absolute -right-40 -top-40 size-[40rem] rounded-full opacity-30 blur-[130px]" style={{ background: `linear-gradient(135deg, ${m.hue[0]}, ${m.hue[1]})` }} />
        <div className="relative mx-auto max-w-7xl px-4 pt-8 sm:px-6">
          <nav aria-label="Breadcrumb" className="text-sm text-white/50">
            <Link href={base} className="hover:text-white">Home</Link> <span aria-hidden>/</span>{" "}
            <Link href={`${base}/compare`} className="hover:text-white">Scooters</Link> <span aria-hidden>/</span> <span className="text-white/80">{m.name}</span>
          </nav>
        </div>
        <div className="relative mx-auto grid max-w-7xl items-center gap-10 px-4 pb-16 pt-8 sm:px-6 lg:grid-cols-2">
          <div>
            <h1 className="font-display text-5xl font-extrabold tracking-tight sm:text-7xl">{m.name}</h1>
            <p className="mt-3 text-xl text-white/75">{m.tagline}</p>
            <p className="mt-5 max-w-lg text-white/60">{m.blurb}</p>
            <div className="mt-8 flex items-baseline gap-3">
              <span className="font-display text-4xl font-bold tabular">{inr(m.price)}</span>
              <span className="text-sm text-white/50">ex-showroom, incl. GST</span>
            </div>
            <div className="mt-8 flex flex-wrap gap-3">
              <Link href={`${base}/test-ride?model=${m.slug}`} data-audience-cta data-ap-key="book-test-ride" data-audience-label={`Book a test ride (${m.short})`} className="inline-flex items-center gap-2 rounded-full bg-lime-300 px-6 py-3.5 font-semibold text-black hover:bg-lime-200">
                Book a test ride <ArrowRight className="size-4" />
              </Link>
              <Link href={`${base}/compare?models=${m.slug}`} data-audience-event="comparison_added" data-audience-product={m.name} className="inline-flex items-center gap-2 rounded-full border border-white/20 px-6 py-3.5 font-semibold hover:bg-white/10">
                <Scale className="size-4" /> Add to compare
              </Link>
              <Link href={`${base}/emi?model=${m.slug}`} className="inline-flex items-center gap-2 rounded-full px-4 py-3.5 font-semibold text-white/80 hover:text-white">
                EMI from {inr(Math.round((m.price * 0.8 * (0.1099 / 12)) / (1 - Math.pow(1 + 0.1099 / 12, -36))))}/mo
              </Link>
            </div>
          </div>
          <View360 hue={m.hue} product={m.name} id={`m-${m.slug}`} />
        </div>
      </section>

      <section data-ap-section="highlights" className="mx-auto max-w-7xl px-4 py-16 sm:px-6">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {m.highlights.map((h) => (
            <div key={h} className="rounded-2xl border border-white/10 bg-white/[0.03] p-5">
              <Check className="size-5 text-lime-300" />
              <p className="mt-3 font-semibold">{h}</p>
            </div>
          ))}
        </div>
      </section>

      <section data-ap-section="specs-price" className="mx-auto grid max-w-7xl gap-10 px-4 pb-20 sm:px-6 lg:grid-cols-[1.3fr_1fr]">
        <div>
          <h2 className="font-display text-3xl font-bold">Specifications</h2>
          <details className="group mt-6 rounded-2xl border border-white/10 bg-white/[0.03]">
            <summary className="cursor-pointer list-none px-5 py-4 font-semibold marker:hidden" data-audience-event="spec_sheet_view" data-audience-product={m.name}>
              <span className="flex items-center justify-between">Full specification sheet <span className="text-sm font-normal text-white/50 group-open:hidden">Show</span><span className="hidden text-sm font-normal text-white/50 group-open:inline">Hide</span></span>
            </summary>
            <dl className="divide-y divide-white/10 border-t border-white/10">
              {specs.map(([k, v]) => (
                <div key={k} className="flex justify-between gap-4 px-5 py-3 text-sm">
                  <dt className="text-white/60">{k}</dt>
                  <dd className="text-right font-medium tabular">{v}</dd>
                </div>
              ))}
            </dl>
          </details>
          <div className="mt-6 flex flex-wrap gap-3">
            <a href={`${base}/files/voltra-${m.slug}-spec-sheet.pdf`} download data-audience-download-type="spec-sheet" data-audience-product={m.name}
              className="inline-flex items-center gap-2 rounded-full border border-white/20 px-5 py-3 text-sm font-semibold hover:bg-white/10">
              <Download className="size-4" /> Download spec sheet (PDF)
            </a>
            <a href={`${base}/files/voltra-range-brochure.pdf`} download data-audience-download-type="brochure" data-audience-product={m.name}
              className="inline-flex items-center gap-2 rounded-full px-5 py-3 text-sm font-semibold text-white/75 hover:text-white">
              <FileText className="size-4" /> Brochure
            </a>
          </div>
        </div>
        <div>
          <h2 className="font-display text-3xl font-bold">Colours</h2>
          <ul className="mt-6 flex flex-wrap gap-2">
            {m.colours.map((c) => (
              <li key={c}>
                <button type="button" data-ap-key="colour-swatch" data-audience-event="configurator_interaction" data-audience-product={m.name} data-audience-option="colour" data-audience-value={c}
                  className="rounded-full border border-white/15 px-4 py-2 text-sm hover:border-white/40 hover:bg-white/10">{c}</button>
              </li>
            ))}
          </ul>
          <div className="mt-10 rounded-3xl border border-white/10 p-6">
            <p className="font-semibold">Also consider</p>
            <ul className="mt-3 space-y-2">
              {others.map((o) => (
                <li key={o.slug}>
                  <Link href={`${base}/models/${o.slug}`} className="flex items-center justify-between rounded-xl px-3 py-2 text-sm hover:bg-white/5">
                    <span>{o.name}</span>
                    <span className="tabular text-white/60">{o.range} km · {inr(o.price)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>
    </div>
  );
}
