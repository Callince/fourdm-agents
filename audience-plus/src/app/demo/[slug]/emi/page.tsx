import type { Metadata } from "next";
import { Emi } from "./emi";

export const metadata: Metadata = { title: "EMI calculator" };

export default async function EmiPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ model?: string }> }) {
  const { slug } = await params;
  const { model } = await searchParams;
  return (
    <div data-audience-page data-audience-topic="pricing">
      <Emi base={`/demo/${slug}`} initialModel={model ?? "s1-pro"} />
    </div>
  );
}
