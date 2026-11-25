"use client";
import * as React from "react";
import { Clock, AlertTriangle, CheckCircle2 } from "lucide-react";
import { useShell } from "@/components/shell/app-shell";
import { Tip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export type Band = "hot" | "warm" | "cool" | "cold";
export type Status = "new" | "assigned" | "contacted" | "visit_scheduled" | "negotiation" | "won" | "lost";

export type LeadCard = {
  id: string; name: string | null; productInterest: string | null; city: string | null; source: string; status: Status;
  explicit: number | null; implicit: number | null; combined: number | null; band: Band | null;
  dealerId: string | null; dealerName: string | null; slaDueAt: string | null; firstContactAt: string | null; assignedAt: string | null;
  escalationLevel: number; createdAt: string; updatedAt: string; routingFlag: string | null; repeatCount: number; scoredBy: string | null;
};

export type Dealer = {
  id: string; name: string; city: string; region: string | null; pincode: string | null; phone: string | null; email: string | null;
  capacityPerDay: number; slaMinutes: number; active: boolean; totalLeads: number; openLeads: number; today: number;
};

export const STATUSES: { key: Status; label: string; tone: string }[] = [
  { key: "new", label: "New", tone: "var(--c8)" },
  { key: "assigned", label: "Assigned", tone: "var(--c1)" },
  { key: "contacted", label: "Contacted", tone: "var(--c2)" },
  { key: "visit_scheduled", label: "Visit scheduled", tone: "var(--c3)" },
  { key: "negotiation", label: "Negotiation", tone: "var(--c4)" },
  { key: "won", label: "Won", tone: "#10b981" },
  { key: "lost", label: "Lost", tone: "#94a3b8" },
];
export const statusLabel = (s: string) => STATUSES.find((x) => x.key === s)?.label ?? s;

export const BAND_COLOR: Record<Band, string> = { hot: "#e11d48", warm: "#f59e0b", cool: "#0ea5e9", cold: "#94a3b8" };
export const BAND_LABEL: Record<Band, string> = { hot: "Hot", warm: "Warm", cool: "Cool", cold: "Cold" };

export const SOURCE_LABEL: Record<string, string> = {
  web_form: "Web form", whatsapp: "WhatsApp", ivr: "IVR call", manual: "Manual", walk_in: "Walk-in", phone: "Phone", event: "Event", test_ride: "Test-ride form",
};
export const sourceLabel = (s: string) => SOURCE_LABEL[s] ?? s.replace(/_/g, " ");

export const FLAG_LABEL: Record<string, string> = {
  no_consent: "No follow-up consent", no_dealer: "No dealer for this area", no_capacity: "Dealers at capacity", no_location: "No location given", manual_hold: "On hold",
};

/** The viewer's role on the active brand (from the shell). */
export function useRole() {
  const s = useShell();
  const role = (s?.tenants.find((t) => t.id === s.tenantId)?.role ?? "viewer") as "admin" | "analyst" | "dealer_ops" | "viewer";
  return { role, canMove: role !== "viewer", canAdmin: role === "admin", canAnalyse: role === "admin" || role === "analyst" };
}

/** Re-render every `ms` so countdowns stay live between polls. */
export function useNow(ms = 30000) {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

export function ScoreRing({ score, band, size = 40, stroke = 4, className }: { score: number | null; band: Band | null; size?: number; stroke?: number; className?: string }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const v = Math.max(0, Math.min(100, score ?? 0));
  const color = band ? BAND_COLOR[band] : "var(--muted-foreground)";
  return (
    <div className={cn("relative shrink-0", className)} style={{ width: size, height: size }} aria-label={score == null ? "Not scored" : `Score ${Math.round(v)}, ${band}`}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--muted)" strokeWidth={stroke} />
        {score != null && <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={stroke} strokeLinecap="round" strokeDasharray={`${(v / 100) * c} ${c}`} />}
      </svg>
      <span className="absolute inset-0 grid place-items-center font-display text-[13px] font-bold tabular" style={{ fontSize: size < 36 ? 11 : size > 60 ? 20 : 13 }}>
        {score == null ? "—" : Math.round(v)}
      </span>
    </div>
  );
}

export function BandBadge({ band, className }: { band: Band | null; className?: string }) {
  if (!band) return <span className={cn("rounded-full bg-muted px-2 py-0.5 text-[11px] font-semibold text-muted-foreground", className)}>Unscored</span>;
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold", className)} style={{ background: `color-mix(in oklab, ${BAND_COLOR[band]} 15%, transparent)`, color: BAND_COLOR[band] }}>
      <span className="size-1.5 rounded-full" style={{ background: BAND_COLOR[band] }} />
      {BAND_LABEL[band]}
    </span>
  );
}

/** Explicit (what they said) vs implicit (what they did) — always shown side by side, never merged. */
export function FaceBars({ explicit, implicit, compact }: { explicit: number | null; implicit: number | null; compact?: boolean }) {
  const row = (label: string, full: string, v: number | null, color: string) => (
    <Tip content={`${full}: ${v == null ? "not scored" : Math.round(v)}`}>
      <div className="flex items-center gap-1.5">
        <span className="w-2.5 text-[10px] font-bold text-muted-foreground">{label}</span>
        <div className={cn("flex-1 overflow-hidden rounded-full bg-muted", compact ? "h-1" : "h-1.5")}>
          <div className="h-full rounded-full" style={{ width: `${Math.max(0, Math.min(100, v ?? 0))}%`, background: color }} />
        </div>
        {!compact && <span className="w-6 text-right text-[11px] font-semibold tabular text-muted-foreground">{v == null ? "—" : Math.round(v)}</span>}
      </div>
    </Tip>
  );
  return (
    <div className="flex flex-col gap-1">
      {row("E", "Explicit — what they told us", explicit, "var(--c1)")}
      {row("I", "Implicit — what they did before enquiring", implicit, "var(--c3)")}
    </div>
  );
}

function fmtDur(ms: number) {
  const m = Math.round(Math.abs(ms) / 60000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${m % 60 ? `${m % 60}m` : ""}`.trim();
  return `${Math.round(h / 24)}d`;
}

/** SLA countdown for leads awaiting first contact; red once overdue. */
export function SlaChip({ lead, now }: { lead: Pick<LeadCard, "status" | "slaDueAt" | "firstContactAt" | "assignedAt" | "escalationLevel">; now: number }) {
  if (lead.firstContactAt && lead.assignedAt) {
    if (lead.status !== "contacted") return null;
    const ms = new Date(lead.firstContactAt).getTime() - new Date(lead.assignedAt).getTime();
    const met = lead.slaDueAt ? new Date(lead.firstContactAt) <= new Date(lead.slaDueAt) : true;
    return (
      <span className={cn("inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10.5px] font-semibold", met ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300" : "bg-muted text-muted-foreground")}>
        <CheckCircle2 className="size-3" />{fmtDur(ms)}
      </span>
    );
  }
  if (lead.status !== "assigned" || !lead.slaDueAt) return null;
  const left = new Date(lead.slaDueAt).getTime() - now;
  const overdue = left < 0;
  const soon = !overdue && left < 10 * 60000;
  return (
    <Tip content={overdue ? `SLA missed ${fmtDur(left)} ago${lead.escalationLevel ? ` · escalation level ${lead.escalationLevel}` : ""}` : `First contact due in ${fmtDur(left)}`}>
      <span
        className={cn(
          "inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10.5px] font-bold tabular",
          overdue ? "bg-rose-500/15 text-rose-700 dark:text-rose-300" : soon ? "bg-amber-500/15 text-amber-700 dark:text-amber-300" : "bg-muted text-muted-foreground",
        )}
      >
        {overdue ? <AlertTriangle className="size-3" /> : <Clock className="size-3" />}
        {overdue ? `${fmtDur(left)} over` : fmtDur(left)}
        {lead.escalationLevel > 0 && <span className="ml-0.5 rounded bg-rose-600 px-1 text-[9px] text-white">L{lead.escalationLevel}</span>}
      </span>
    </Tip>
  );
}

export function Stat({ label, value, sub, tone }: { label: string; value: React.ReactNode; sub?: React.ReactNode; tone?: string }) {
  return (
    <div className="min-w-0">
      <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">{label}</p>
      <p className="mt-0.5 font-display text-xl font-bold tabular" style={tone ? { color: tone } : undefined}>{value}</p>
      {sub && <p className="text-xs text-muted-foreground">{sub}</p>}
    </div>
  );
}
