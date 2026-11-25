import type { Metadata } from "next";
import { Download, FileText } from "lucide-react";
import { DOWNLOADS } from "../_lib/data";

export const metadata: Metadata = { title: "Downloads" };

export default async function DownloadsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const base = `/demo/${slug}`;
  return (
    <div data-audience-page>
      <section className="mx-auto max-w-5xl px-4 py-14 sm:px-6">
        <h1 className="font-display text-5xl font-extrabold tracking-tight sm:text-6xl">Downloads</h1>
        <p className="mt-3 text-white/65">Brochures, spec sheets, prices and warranty terms — all as PDFs.</p>
        <ul className="mt-10 divide-y divide-white/10 overflow-hidden rounded-3xl border border-white/10">
          {DOWNLOADS.map((d) => (
            <li key={d.file}>
              <a href={`${base}/files/${d.file}`} download data-audience-download-type={d.type} data-audience-product={d.product}
                className="flex items-center gap-4 px-5 py-5 transition hover:bg-white/[0.04] sm:px-7">
                <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-white/5"><FileText className="size-5 text-lime-300" /></span>
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold">{d.title}</span>
                  <span className="block text-sm text-white/50">{d.size}</span>
                </span>
                <Download className="size-5 text-white/60" />
              </a>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
