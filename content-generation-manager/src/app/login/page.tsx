"use client";
import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Fingerprint, Gauge, PenLine, Workflow } from "lucide-react";
import { Logo } from "@/components/logo";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { api, ApiClientError } from "@/lib/api";

// No sign-in form: the Apps Dashboard's Google sign-in is the only one. This page just sends you on, signed in.
function Form() {
  const router = useRouter();
  const next = useSearchParams().get("next") || "/overview";
  const [loadErr, setLoadErr] = React.useState<ApiClientError | null>(null);
  const load = React.useCallback(() => {
    setLoadErr(null);
    api.get<{ signedIn: boolean }>("/api/auth/state")
      .then((s) => (s.signedIn ? router.replace(next) : window.location.replace(`/api/auth/auto?next=${encodeURIComponent(next)}`)))
      .catch(setLoadErr);
  }, [router, next]);
  React.useEffect(load, [load]);
  if (loadErr) return <ErrorState error={loadErr} onRetry={load} />;
  return <div className="space-y-3"><Skeleton className="h-8 w-2/3" /><Skeleton className="h-10" /><Skeleton className="h-10" /></div>;
}

export default function LoginPage() {
  return (
    <div className="grid min-h-dvh lg:grid-cols-[1.05fr_1fr]">
      <section className="relative hidden overflow-hidden bg-[#0b0718] text-white lg:flex lg:flex-col lg:justify-between lg:p-12">
        <div className="pointer-events-none absolute inset-0 opacity-90" style={{ background: "radial-gradient(40rem 30rem at 10% 10%, rgba(124,58,237,.55), transparent 60%), radial-gradient(36rem 26rem at 90% 30%, rgba(219,39,119,.45), transparent 60%), radial-gradient(40rem 30rem at 50% 110%, rgba(249,115,22,.35), transparent 60%)" }} />
        <div className="relative"><Logo className="[&_span:last-child]:text-white" /></div>
        <div className="relative max-w-lg">
          <h2 className="font-display text-5xl font-bold leading-[1.05] tracking-tight">
            From brief to finished content.<br />Written to read as human.
          </h2>
          <p className="mt-4 text-lg text-white/75">Brief the content, connect the brand's accounts, and fourteen agents study the brand, its past content, its competitors and the algorithms, then write every output, pass it through the AI check gate, proofread it and score it.</p>
          <ul className="mt-8 grid gap-3 text-sm">
            {[
              [Workflow, "Fourteen agents: brand, past content, objective, algorithms, keywords, competitors, SEO hygiene, products, three writers and three gates"],
              [PenLine, "Every kind of content: website pages, blogs, clusters, landing pages, metadata, LinkedIn, social, calendars, copy and utility text"],
              [Fingerprint, "An AI check gate that knows why machine text is predictable, finds every tell in code and has it rewritten until it passes"],
              [Gauge, "A content score computed in code: human, SEO, keywords, brief fit, brand voice, originality and grammar, with no two outputs alike"],
            ].map(([I, t], i) => {
              const Icon = I as typeof Workflow;
              return (
                <li key={i} className="flex items-center gap-3 rounded-xl bg-white/5 p-3 ring-1 ring-white/10 backdrop-blur">
                  <Icon className="size-5 shrink-0 text-fuchsia-300" /> <span className="text-white/85">{t as string}</span>
                </li>
              );
            })}
          </ul>
        </div>
        <p className="relative text-xs text-white/50">Content Generation Manager</p>
      </section>
      <section className="mesh flex items-center justify-center p-6 sm:p-10">
        <div className="w-full max-w-md">
          <div className="mb-8 lg:hidden"><Logo /></div>
          <div className="rounded-3xl border bg-card/90 p-6 shadow-xl shadow-violet-500/5 backdrop-blur sm:p-8">
            <React.Suspense fallback={<Skeleton className="h-64" />}>
              <Form />
            </React.Suspense>
          </div>
        </div>
      </section>
    </div>
  );
}
