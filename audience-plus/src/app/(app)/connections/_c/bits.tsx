"use client";
import * as React from "react";
import { toast } from "sonner";
import { Check, CheckCircle2, Circle, Copy, ExternalLink, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LoadingBlock } from "@/components/ui/states";
import { cn } from "@/lib/utils";
import type { CardState } from "@/server/connect/readiness";

export function copyText(text: string, what = "Copied") {
  navigator.clipboard.writeText(text).then(
    () => toast.success(what),
    () => toast.error("Couldn't reach the clipboard — select the text and copy it by hand"),
  );
}

export function CopyButton({ text, label = "Copy", what }: { text: string; label?: string; what?: string }) {
  return (
    <Button size="sm" variant="outline" onClick={() => copyText(text, what ?? `${label.replace(/^Copy\s*/i, "") || "Text"} copied`)}>
      <Copy /> {label}
    </Button>
  );
}

const DOT: Record<CardState, string> = {
  connected: "bg-emerald-500",
  attention: "bg-amber-500",
  none: "bg-muted-foreground/40",
};

export function StateDot({ state, className }: { state: CardState; className?: string }) {
  return <span aria-hidden className={cn("inline-block size-2.5 shrink-0 rounded-full", DOT[state], className)} />;
}

export function StateBadge({ state, label }: { state: CardState; label: string }) {
  const Icon = state === "connected" ? CheckCircle2 : state === "attention" ? TriangleAlert : Circle;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-semibold",
        state === "connected" && "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
        state === "attention" && "bg-amber-500/15 text-amber-700 dark:text-amber-300",
        state === "none" && "bg-muted text-muted-foreground",
      )}
    >
      <Icon className="size-3" /> {label}
    </span>
  );
}

/** A numbered click-path. Each step is one thing to do, with a copy button where it helps. */
export function Steps({ steps }: { steps: { title: string; body: string; copy?: string; link?: string }[] }) {
  return (
    <ol className="flex flex-col gap-3">
      {steps.map((s, i) => (
        <li key={i} className="flex gap-3">
          <span className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-full bg-secondary text-xs font-bold text-secondary-foreground">{i + 1}</span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold">{s.title}</p>
            <p className="mt-0.5 text-sm text-muted-foreground">{s.body}</p>
            <div className="mt-1.5 flex flex-wrap gap-2">
              {s.link && (
                <Button asChild size="sm" variant="outline">
                  <a href={s.link} target="_blank" rel="noreferrer">
                    Open <ExternalLink />
                  </a>
                </Button>
              )}
              {s.copy && <CopyButton text={s.copy} label={`Copy “${s.copy}”`} />}
            </div>
          </div>
        </li>
      ))}
    </ol>
  );
}

export function Segmented<T extends string>({
  value,
  onChange,
  options,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string; hint?: string; badge?: string }[];
}) {
  return (
    <div className="grid gap-1 rounded-xl bg-muted p-1" role="radiogroup">
      {options.map((o) => (
        <button
          key={o.value}
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            "rounded-lg px-3 py-2 text-left text-sm font-semibold transition",
            value === o.value ? "bg-card shadow-sm" : "text-muted-foreground hover:text-foreground",
          )}
        >
          <span className="flex flex-wrap items-center gap-2">
            {o.label}
            {o.badge && <span className="rounded-full bg-emerald-500/12 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-emerald-700 dark:text-emerald-300">{o.badge}</span>}
          </span>
          {o.hint && <span className="mt-0.5 block text-[11px] font-normal text-muted-foreground">{o.hint}</span>}
        </button>
      ))}
    </div>
  );
}

export function Note({ tone = "info", children }: { tone?: "info" | "warn" | "good"; children: React.ReactNode }) {
  return (
    <div
      className={cn(
        "flex gap-2.5 rounded-xl border p-3 text-sm",
        tone === "warn" && "border-amber-500/30 bg-amber-500/5",
        tone === "good" && "border-emerald-500/30 bg-emerald-500/5",
        tone === "info" && "bg-muted/50",
      )}
    >
      {tone === "warn" ? <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-500" /> : tone === "good" ? <Check className="mt-0.5 size-4 shrink-0 text-emerald-500" /> : null}
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

/**
 * Mounts a component another engineer owns, without a hard import that could break the build
 * if the file isn't there yet. The specifier is built at runtime, so a missing module rejects
 * instead of failing to compile, and we fall back to a plain-language placeholder.
 */
export function Optional<P extends object>({
  dir,
  file,
  name,
  props,
  fallback,
}: {
  dir: string;
  file: string;
  name: string;
  props?: P;
  fallback: React.ReactNode;
}) {
  const [C, setC] = React.useState<React.ComponentType<P> | null | undefined>(undefined);
  React.useEffect(() => {
    let alive = true;
    (async () => {
      try {
        // Relative on purpose: a variable specifier under a directory that definitely exists,
        // so bundlers compile it as a lookup and a missing file rejects at runtime instead of
        // failing the build.
        const mod: Record<string, unknown> = await import(`../../../../components/${dir}/${file}`);
        const found = (mod?.[name] ?? mod?.default) as React.ComponentType<P> | undefined;
        if (alive) setC(typeof found === "function" ? found : null);
      } catch {
        if (alive) setC(null);
      }
    })();
    return () => {
      alive = false;
    };
  }, [dir, file, name]);
  if (C === undefined) return <LoadingBlock rows={2} />;
  if (C === null) return <>{fallback}</>;
  const Comp = C;
  return <Comp {...((props ?? {}) as P)} />;
}
