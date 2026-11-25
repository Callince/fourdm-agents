"use client";
import * as React from "react";
import { toast } from "sonner";
import { AlertTriangle, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api, ApiClientError } from "@/lib/api";
import { FLAG_LABEL, useRole } from "./shared";

/**
 * The parked-lead banner, with the action that used to be missing entirely: a bulk re-route.
 * A CSV back-catalogue imported before any dealer existed parks every row `no_dealer`; this is
 * how a human clears it in one click. `no_consent` / `no_location` leads are counted in the
 * banner but never re-routed — a retry can't fix those — so the button's N is the fixable subset.
 */
export function ParkedBanner({ parked, onChanged }: { parked: Record<string, number>; onChanged: () => void }) {
  const { canMove } = useRole();
  const [running, setRunning] = React.useState(false);
  const [result, setResult] = React.useState<string | null>(null);
  const total = Object.values(parked).reduce((a, b) => a + b, 0);
  const fixable = (parked.no_dealer ?? 0) + (parked.no_capacity ?? 0);
  if (!total) return null;
  const flagText = Object.entries(parked)
    .map(([k, v]) => `${v} ${(FLAG_LABEL[k] ?? k.replace(/_/g, " ")).toLowerCase()}`)
    .join(", ");

  const run = async () => {
    setRunning(true);
    setResult(null);
    try {
      const r = await api.post<{ considered: number; assigned: number; stillParked: number; message: string }>("/api/leads/reroute", {});
      setResult(r.message);
      if (r.assigned > 0) toast.success(`${r.assigned} lead${r.assigned > 1 ? "s" : ""} routed to a dealer`, { description: r.message });
      else toast.info("Nothing could be assigned", { description: r.message });
      onChanged();
    } catch (e) {
      const err = e as ApiClientError;
      const next = err.hint ?? "Try again, or assign leads one at a time from the board.";
      toast.error(err.message, { description: next });
      setResult(`${err.message} ${next}`);
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="flex flex-col gap-2 rounded-xl border border-amber-500/30 bg-amber-500/5 px-4 py-2.5 text-sm">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p className="flex items-start gap-2 sm:items-center">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600 sm:mt-0" />
          <span>
            <b>{total}</b> lead{total > 1 ? "s" : ""} parked in New and not shared with a dealer ({flagText}).
          </span>
        </p>
        {canMove && fixable > 0 && (
          <Button size="sm" variant="outline" onClick={run} loading={running} className="shrink-0 self-start sm:self-auto">
            {!running && <Send />}
            {running ? "Re-routing…" : `Re-route ${fixable} unassigned lead${fixable > 1 ? "s" : ""}`}
          </Button>
        )}
      </div>
      {result && <p className="pl-6 text-xs text-muted-foreground">{result}</p>}
    </div>
  );
}
