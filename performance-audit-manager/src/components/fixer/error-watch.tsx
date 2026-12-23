"use client";
import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { toast } from "sonner";
import { AlertTriangle, Bug, ChevronRight, Coins, KeyRound, Stethoscope, Wifi, Wrench, X } from "lucide-react";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/form";
import { FixerWork } from "./workbench";

export type FixError = {
  id: string; kind: "code" | "credit" | "key" | "network"; source: string; where: string; message: string; stack: string | null;
  count: number; firstAt: string; lastAt: string; status: string; sessionId: string | null;
};

export const KIND: Record<FixError["kind"], { label: string; icon: React.ComponentType<{ className?: string }>; variant: "danger" | "warning" | "info" | "muted"; what: string }> = {
  code: { label: "Code error", icon: Bug, variant: "danger", what: "Something in the application's own code failed. The developer agent can find the cause and correct it." },
  credit: { label: "Out of credit", icon: Coins, variant: "warning", what: "A paid service refused the call because its account has no credit left. This is fixed by adding credit, not by changing code." },
  key: { label: "Key problem", icon: KeyRound, variant: "warning", what: "A service did not accept its API key, or no key is saved. This is fixed by saving a working key." },
  network: { label: "Connection problem", icon: Wifi, variant: "info", what: "The application could not reach an outside service. This is usually temporary; if it keeps happening the developer agent can make the call more tolerant." },
};
export const ago = (iso: string) => {
  const s = Math.max(0, (Date.now() - +new Date(iso)) / 1000);
  return s < 90 ? "just now" : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`;
};

/** Report a browser-side error to the inbox. Quiet, throttled, and never throws. */
const sent = new Map<string, number>();
export function reportClientError(message: string, stack: string | null | undefined, where: string, source: "browser" | "request" = "browser") {
  try {
    const key = message.slice(0, 160);
    if (!message || /ResizeObserver loop|Script error\.?$|AbortError|Load failed|NetworkError when attempting|Failed to fetch/i.test(message)) return;
    if (Date.now() - (sent.get(key) ?? 0) < 60_000) return;
    sent.set(key, Date.now());
    void fetch("/api/fixer/errors", { method: "POST", headers: { "content-type": "application/json" }, credentials: "same-origin", keepalive: true, body: JSON.stringify({ where: where.slice(0, 300), message: message.slice(0, 2000), stack: stack?.slice(0, 8000) ?? null, source }) }).catch(() => {});
  } catch {}
}

/** The inspector: what happened → diagnose → fix → review → go live, all in one pop-up. */
export function ErrorInspector({ error, sessionId, onClose }: { error: FixError | null; sessionId?: string | null; onClose: () => void }) {
  const [sid, setSid] = React.useState<string | null>(sessionId ?? null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [note, setNote] = React.useState("");
  const [stack, setStack] = React.useState(false);
  React.useEffect(() => { setSid(sessionId ?? error?.sessionId ?? null); setNote(""); setStack(false); }, [error?.id, error?.sessionId, sessionId]);
  if (!error && !sid) return null;
  const k = error ? KIND[error.kind] : null;

  async function begin(mode: "look" | "work") {
    if (!error) return;
    setBusy(mode);
    try {
      const r = await api.post<{ session: { id: string } }>("/api/fixer/sessions", { kind: "error", errorId: error.id, request: note, mode });
      setSid(r.session.id);
    } catch (e) {
      toast.error((e as Error).message, { description: (e as { hint?: string }).hint });
    }
    setBusy(null);
  }
  async function mark(status: "ignored" | "seen") {
    if (error) await api.patch("/api/fixer/errors", { id: error.id, status }).catch(() => {});
    onClose();
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent wide className="max-w-4xl" title={sid ? "Code Fixer" : "Error inspector"}
        description={sid ? "Diagnose, change, review and go live — without leaving the application." : "What went wrong, and what can be done about it from here."}>
        {error && (
          <div className="mb-4 rounded-2xl border bg-muted/30 p-3">
            <div className="flex flex-wrap items-center gap-2">
              {k && <Badge variant={k.variant}><k.icon /> {k.label}</Badge>}
              <span className="text-xs text-muted-foreground">{error.where || "unknown place"} · {error.source} · {error.count > 1 ? `${error.count} times, last ` : ""}{ago(error.lastAt)}</span>
            </div>
            <p className="mt-2 whitespace-pre-wrap break-words font-mono text-[12.5px] leading-relaxed">{error.message}</p>
            {error.stack && (
              <>
                <button type="button" onClick={() => setStack(!stack)} className="mt-2 flex items-center gap-1 text-xs font-semibold text-muted-foreground hover:text-foreground"><ChevronRight className={cn("size-3.5 transition-transform", stack && "rotate-90")} /> Technical trace</button>
                {stack && <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap rounded-xl bg-muted p-2 font-mono text-[11px] text-muted-foreground scrollbar-thin">{error.stack}</pre>}
              </>
            )}
          </div>
        )}

        {sid ? <FixerWork id={sid} compact /> : error && k && (
          <div className="space-y-4">
            <p className="text-sm">{k.what}</p>
            {(error.kind === "credit" || error.kind === "key") && (
              <div className="flex flex-wrap items-center gap-2 rounded-xl border bg-card p-3">
                <p className="mr-auto text-sm text-muted-foreground">{error.kind === "credit" ? "See which account is empty and open its billing page." : "See which key is missing or rejected."}</p>
                <Button asChild variant="brand"><Link href="/fixer?tab=credits" onClick={onClose}>{error.kind === "credit" ? <Coins /> : <KeyRound />} Open Credits &amp; keys</Link></Button>
              </div>
            )}
            <div className="rounded-xl border bg-card p-3">
              <p className="text-sm font-semibold">{error.kind === "code" ? "Have the developer agent look into it" : "Or have the developer agent check whether the code is at fault"}</p>
              <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} className="mt-2" placeholder="Optional: what were you doing when it happened? Anything you noticed?" />
              <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
                <Button size="sm" variant="ghost" onClick={() => mark("ignored")}>Ignore this error</Button>
                <Button size="sm" variant="outline" onClick={() => mark("seen")}>Later</Button>
                <Button variant="brand" loading={busy === "look"} onClick={() => begin("look")}><Stethoscope /> Diagnose it</Button>
              </div>
              <p className="mt-2 text-[11px] text-muted-foreground">Diagnosing only reads the code. Nothing changes until you press “Fix it”, and nothing goes live until you approve the change.</p>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Mounted once in the app shell. Catches browser errors, watches the inbox, and shows a pop-up when
 * something new went wrong. Only a workspace admin on the computer the app runs on ever sees it.
 */
export function ErrorWatch({ admin }: { admin: boolean }) {
  const pathname = usePathname();
  const [errors, setErrors] = React.useState<FixError[]>([]);
  const [open, setOpen] = React.useState<FixError | null>(null);
  const [hidden, setHidden] = React.useState<Set<string>>(new Set());
  const path = React.useRef(pathname);
  React.useEffect(() => { path.current = pathname; }, [pathname]);

  React.useEffect(() => {
    const onError = (e: ErrorEvent) => reportClientError(e.message || String(e.error), (e.error as Error | undefined)?.stack ?? `${e.filename}:${e.lineno}:${e.colno}`, path.current);
    const onReject = (e: PromiseRejectionEvent) => {
      const r = e.reason as { name?: string; message?: string; stack?: string; status?: number } | undefined;
      if (!r || r.name === "AbortError" || typeof r.status === "number") return; // API errors are shown by the page that made the call
      reportClientError(r.message ?? String(e.reason), r.stack, path.current);
    };
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onReject);
    return () => { window.removeEventListener("error", onError); window.removeEventListener("unhandledrejection", onReject); };
  }, []);

  React.useEffect(() => {
    if (!admin) return;
    let stop = false;
    const tick = () => api.get<{ enabled: boolean; popups: boolean; errors: FixError[] }>("/api/fixer/errors").then((r) => { if (!stop) setErrors(r.enabled && r.popups ? r.errors : []); }).catch(() => {});
    void tick();
    const t = setInterval(tick, 15_000);
    return () => { stop = true; clearInterval(t); };
  }, [admin]);

  if (!admin || pathname.startsWith("/fixer")) return open ? <ErrorInspector error={open} onClose={() => setOpen(null)} /> : null;
  const fresh = errors.filter((e) => !hidden.has(e.id));
  const top = fresh[0];
  const dismiss = (e: FixError, status: "seen" | "ignored") => {
    setHidden((h) => new Set(h).add(e.id));
    void api.patch("/api/fixer/errors", { id: e.id, status }).catch(() => {});
  };
  return (
    <>
      {top && !open && (
        <div role="alert" className="fixed bottom-4 right-4 z-40 w-[min(26rem,calc(100vw-2rem))] animate-fade-up rounded-2xl border bg-card p-4 shadow-2xl">
          <div className="flex items-start gap-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-rose-500/12 text-rose-600"><AlertTriangle className="size-4.5" /></span>
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">Something went wrong <Badge variant={KIND[top.kind].variant}>{KIND[top.kind].label}</Badge></p>
              <p className="mt-0.5 text-[11px] text-muted-foreground">{top.where || top.source} · {top.count > 1 ? `${top.count} times · ` : ""}{ago(top.lastAt)}</p>
              <p className="mt-1.5 line-clamp-3 break-words font-mono text-xs text-muted-foreground">{top.message}</p>
            </div>
            <button type="button" onClick={() => dismiss(top, "seen")} className="rounded-lg p-1 text-muted-foreground hover:bg-muted" aria-label="Dismiss"><X className="size-4" /></button>
          </div>
          <div className="mt-3 flex items-center justify-end gap-2">
            {fresh.length > 1 && <Link href="/fixer" className="mr-auto text-xs font-semibold text-primary hover:underline">+{fresh.length - 1} more</Link>}
            <Button size="sm" variant="ghost" onClick={() => dismiss(top, "ignored")}>Ignore</Button>
            <Button size="sm" variant="brand" onClick={() => { setOpen(top); setHidden((h) => new Set(h).add(top.id)); }}>{top.kind === "code" ? <Wrench /> : <Stethoscope />} Inspect &amp; fix</Button>
          </div>
        </div>
      )}
      {open && <ErrorInspector error={open} onClose={() => setOpen(null)} />}
    </>
  );
}
