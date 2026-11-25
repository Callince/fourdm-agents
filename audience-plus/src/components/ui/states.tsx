"use client";
import * as React from "react";
import { AlertTriangle, RefreshCw, Inbox } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "./button";
import type { ApiClientError } from "@/lib/api";

/** Every list and chart has three explicit states besides "data": loading, empty, error (§9). */

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("skeleton rounded-lg", className)} />;
}

export function LoadingBlock({ rows = 3, className }: { rows?: number; className?: string }) {
  return (
    <div className={cn("flex flex-col gap-2.5", className)} aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }).map((_, i) => (
        <Skeleton key={i} className={cn("h-9", i === 0 && "w-2/3")} />
      ))}
    </div>
  );
}

export function EmptyState({
  icon: Icon = Inbox,
  title,
  body,
  action,
  className,
}: {
  icon?: React.ComponentType<{ className?: string }>;
  title: string;
  body?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed px-6 py-10 text-center", className)}>
      <div className="grid size-11 place-items-center rounded-2xl bg-secondary text-secondary-foreground">
        <Icon className="size-5" />
      </div>
      <div className="max-w-sm">
        <p className="font-display font-semibold">{title}</p>
        {body && <p className="mt-1 text-sm text-muted-foreground">{body}</p>}
      </div>
      {action}
    </div>
  );
}

export function ErrorState({ error, onRetry, className, compact }: { error: ApiClientError | Error | string; onRetry?: () => void; className?: string; compact?: boolean }) {
  const e = typeof error === "string" ? { message: error } : (error as ApiClientError);
  return (
    <div role="alert" className={cn("flex items-start gap-3 rounded-2xl border border-destructive/30 bg-destructive/5 p-4", className)}>
      <AlertTriangle className="mt-0.5 size-5 shrink-0 text-destructive" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">{e.message}</p>
        {"hint" in e && e.hint && <p className="mt-0.5 text-sm text-muted-foreground">{e.hint}</p>}
        {!compact && "requestId" in e && e.requestId && <p className="mt-1 font-mono text-[11px] text-muted-foreground">request {e.requestId}</p>}
      </div>
      {onRetry && (
        <Button size="sm" variant="outline" onClick={onRetry}>
          <RefreshCw /> Retry
        </Button>
      )}
    </div>
  );
}

/** Render loading / error / empty / data for one fetch. */
export function Async<T>({
  state,
  empty,
  isEmpty,
  loading,
  children,
}: {
  state: { data: T | null; error: ApiClientError | null; loading: boolean; reload: () => void };
  empty?: React.ReactNode;
  isEmpty?: (d: T) => boolean;
  loading?: React.ReactNode;
  children: (d: T) => React.ReactNode;
}) {
  if (state.loading && !state.data) return <>{loading ?? <LoadingBlock />}</>;
  if (state.error && !state.data) return <ErrorState error={state.error} onRetry={state.reload} />;
  if (!state.data) return null;
  if (isEmpty && isEmpty(state.data)) return <>{empty}</>;
  return <>{children(state.data)}</>;
}
