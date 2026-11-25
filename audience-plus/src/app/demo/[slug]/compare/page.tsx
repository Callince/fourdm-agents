import type { Metadata } from "next";
import { Compare } from "./compare";

export const metadata: Metadata = { title: "Compare scooters" };

export default async function ComparePage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ models?: string }> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const initial = (sp.models ?? "").split(",").filter(Boolean).slice(0, 2);
  return (
    <div data-audience-page data-audience-topic="range">
      <Compare base={`/demo/${slug}`} initial={initial} />
    </div>
  );
}
