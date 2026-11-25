import Link from "next/link";
import { Logo } from "@/components/logo";

export default function NotFound() {
  return (
    <div className="mesh grid min-h-dvh place-items-center p-6 text-center">
      <div>
        <Logo className="justify-center" />
        <p className="mt-10 font-display text-7xl font-bold brand-text">404</p>
        <h1 className="mt-3 font-display text-2xl font-bold">This page doesn&apos;t exist</h1>
        <p className="mt-2 text-muted-foreground">The link may be old, or the page moved.</p>
        <Link href="/overview" className="mt-6 inline-flex h-10 items-center rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground">Back to the command center</Link>
      </div>
    </div>
  );
}
