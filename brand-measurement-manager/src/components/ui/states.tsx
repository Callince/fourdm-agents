"use client";
import * as React from "react";
import { AlertTriangle, RefreshCw, Inbox } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "./button";
import type { ApiClientError } from "@/lib/api";
import { rememberBuild, reloadIfNewBuild } from "@/lib/build";

rememberBuild();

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

/** True when a client is signed in; the app shell sets it. Outside the shell nobody is a client. */
export const ClientCtx = React.createContext(false);

/** An empty state. A client sees only the calm line: empty states carry set-up steps and staff reasons.
 *  `forClients` keeps the words for an empty state the client caused themselves, such as a filter with no match. */
export function EmptyState({
  icon: Icon = Inbox,
  title,
  body,
  action,
  className,
  forClients = false,
}: {
  icon?: React.ComponentType<{ className?: string }>;
  title: string;
  body?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
  forClients?: boolean;
}) {
  const client = React.useContext(ClientCtx);
  if (client && !forClients) return <NothingYet className={className} />;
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

/** What a client sees where nothing has been measured yet: no reasons, no buttons. */
export function NothingYet({ className }: { className?: string }) {
  return <p className={cn("rounded-2xl border bg-card px-4 py-6 text-center text-sm text-muted-foreground", className)}>Nothing to show for this period yet.</p>;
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
  return <Guard resetKey={state.data} onRetry={state.reload}>{typeof children === "function" ? children(state.data) : null}</Guard>;
}

/**
 * A fence around one section or chart. If it fails to draw, only that section shows a plain message with a retry —
 * the rest of the screen stays up. The failure is sent to the Code Fixer, and if a newer version of the app has gone
 * live since this tab was opened the page reloads itself once (stale code is the usual cause).
 */
export class Guard extends React.Component<{ children: React.ReactNode; resetKey?: unknown; onRetry?: () => void; what?: string; compact?: boolean }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error) {
    void reloadIfNewBuild().then((reloading) => {
      if (reloading) return;
      void import("@/components/fixer/error-watch").then((m) => m.reportClientError(error.message || "A section failed to render", error.stack, window.location.pathname)).catch(() => {});
    });
  }
  componentDidUpdate(prev: { resetKey?: unknown }) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });   // new data: try again
  }
  render() {
    if (!this.state.error) return this.props.children;
    const retry = () => { this.setState({ error: null }); this.props.onRetry?.(); };
    return <ErrorState compact={this.props.compact} error={{ message: `${this.props.what ?? "This section"} could not be shown.`, hint: "The rest of the page is unaffected. Try again; the problem has been reported to the Code Fixer." } as Error & { hint: string }} onRetry={retry} />;
  }
}
