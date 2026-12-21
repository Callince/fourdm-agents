import { headers } from "next/headers";
import { LogIn } from "lucide-react";
import { Logo } from "@/components/logo";
import { buttonVariants } from "@/components/ui/button";
import { gatewayMode } from "@/server/auth";

// Where staff land after signing out behind the Apps Dashboard (the gateway lets this page through without a sign-in).
export default async function SignedOutPage() {
  const host = (await headers()).get("x-forwarded-host");
  // Signing in again goes straight to Google through the dashboard and back to the Overview, skipping its sign-in page.
  const again = gatewayMode() && host?.includes(".")
    ? `https://${host.split(".").slice(1).join(".")}/auth/google?next=${encodeURIComponent(`https://${host}/overview`)}`
    : "/login";
  return (
    <main className="min-h-dvh bg-background px-4 py-10">
      <div className="mx-auto max-w-sm">
        <div className="mb-8"><Logo /></div>
        <h1 className="text-xl font-semibold">You&apos;re signed out</h1>
        <p className="mt-2 text-sm text-muted-foreground">You have signed out of Brand Measurement Manager and the Apps Dashboard on this browser.</p>
        <a href={again} className={buttonVariants({ className: "mt-6 w-full" })}><LogIn className="h-4 w-4" /> Sign in again</a>
      </div>
    </main>
  );
}
