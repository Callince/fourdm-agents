"use client";
import * as React from "react";
import Link from "next/link";
import { ErrorState } from "@/components/ui/states";
import { reportClientError } from "@/components/fixer/error-watch";
import { reloadIfNewBuild } from "@/lib/build";

export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  React.useEffect(() => {
    // A tab opened before a new version went live reloads itself once; only a failure on current code is reported.
    void reloadIfNewBuild().then((reloading) => {
      if (!reloading) reportClientError(error.message || "A screen failed to render", error.stack, typeof window !== "undefined" ? window.location.pathname : "");
    });
  }, [error]);
  return (
    <div className="mx-auto mt-10 max-w-xl">
      <ErrorState error={{ message: "This screen hit an unexpected error.", hint: `Try again. If it keeps happening, quote reference ${error.digest ?? "n/a"}.` } as Error & { hint: string }} onRetry={reset} />
      <p className="mt-3 text-center text-sm text-muted-foreground">This error has been sent to the <Link href="/fixer?tab=errors" className="font-semibold text-primary underline">Code Fixer</Link>, where it can be diagnosed and corrected.</p>
    </div>
  );
}
