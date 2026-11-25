import type { Metadata } from "next";
import { dealersFor } from "../_lib/dealers";
import { modelBySlug } from "../_lib/data";
import { TestRideForm } from "./form";

export const metadata: Metadata = { title: "Book a test ride" };

export default async function TestRidePage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ model?: string; city?: string }> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const cities = [...new Set((await dealersFor(slug)).map((d) => d.city))].sort();
  const model = modelBySlug(sp.model ?? "")?.name ?? "";
  return (
    <div data-audience-page data-audience-topic="test-ride">
      <TestRideForm base={`/demo/${slug}`} cities={cities} initialModel={model} initialCity={cities.includes(sp.city ?? "") ? sp.city! : ""} />
    </div>
  );
}
