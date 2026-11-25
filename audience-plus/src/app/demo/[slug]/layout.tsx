import type { Metadata } from "next";
import Script from "next/script";
import { notFound } from "next/navigation";
import { tenantBySlug } from "@/server/ingest/tenant";
import { Footer, Header, WhatsAppFab } from "./_components/chrome";

/**
 * Demo brand website (public, no auth) for a tenant slug. It loads the real SDK for that tenant from
 * this app's origin, so every interaction flows through the collector, consent, identity and lead intake.
 */

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: { absolute: "Voltra Motors — Electric scooters", template: "%s · Voltra Motors" },
  description: "Electric scooters with up to 212 km of range. Book a test ride at a Voltra dealer near you.",
  robots: { index: false, follow: false },
};

export default async function DemoLayout({ children, params }: { children: React.ReactNode; params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const tenant = await tenantBySlug(slug);
  if (!tenant) notFound();
  const base = `/demo/${slug}`;
  return (
    <div className="min-h-screen bg-[#07070d] text-white antialiased selection:bg-lime-300/40">
      <meta name="audience:base" content={base} />
      {/* The brand site is always dark, whatever the app theme — including the overscroll area. */}
      <style>{"html,body{background:#07070d;color-scheme:dark}"}</style>
      <Header base={base} />
      <main>{children}</main>
      <Footer base={base} />
      <WhatsAppFab />
      <Script id="audience-sdk" src={`/s/${tenant.publicKey}/sdk.js`} strategy="afterInteractive" />
    </div>
  );
}
