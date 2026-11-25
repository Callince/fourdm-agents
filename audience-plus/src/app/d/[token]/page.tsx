import type { Metadata } from "next";
import { headers } from "next/headers";
import { rateLimit } from "@/server/ingest/net";
import { PortalError, portalView, resolvePortal } from "@/server/outcomes/portal";
import { DealerPortal, type PortalData } from "./portal";

/**
 * Public dealer close-out page — /d/<token>. No login and no app shell. Rendered on the server with
 * the dealer's leads already in the HTML (one round trip on a 3G phone); the client part only
 * handles taps. The link itself is the credential, so the page is noindex + no-referrer.
 */
export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Lead updates",
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
};

export default async function DealerPortalPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const h = await headers();
  const ip = (h.get("x-forwarded-for") || "").split(",")[0].trim() || h.get("x-real-ip") || "local";
  if (rateLimit(`dp|${ip}`, 1)) return <DealerPortal token={token} initial={null} error={{ code: "rate_limited", message: "Too many requests — wait a minute and reload." }} />;
  let data: PortalData | null = null;
  let error: { code: string; message: string; brand?: string } | null = null;
  try {
    data = await portalView(await resolvePortal(token));
  } catch (e) {
    if (!(e instanceof PortalError)) throw e;
    if (e.code === "invalid") rateLimit(`dp|${ip}`, 10);
    error = { code: e.code, message: e.message, brand: e.brand };
  }
  return <DealerPortal token={token} initial={data} error={error} />;
}
