"use client";
import { ErrorState } from "@/components/ui/states";

export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="mx-auto mt-10 max-w-xl">
      <ErrorState error={{ message: "This screen hit an unexpected error.", hint: `Try again. If it keeps happening, quote reference ${error.digest ?? "n/a"}.` } as Error & { hint: string }} onRetry={reset} />
    </div>
  );
}
