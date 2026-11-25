import type { Metadata } from "next";
import { dealersFor } from "../_lib/dealers";
import { DealerLocator } from "./locator";

export const metadata: Metadata = { title: "Find a dealer" };

export default async function DealersPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const dealers = await dealersFor(slug);
  return (
    <div data-audience-page data-audience-topic="service">
      <DealerLocator base={`/demo/${slug}`} dealers={dealers} />
    </div>
  );
}
