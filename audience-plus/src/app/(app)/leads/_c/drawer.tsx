"use client";
import * as React from "react";
import * as D from "@radix-ui/react-dialog";
import { toast } from "sonner";
import {
  ArrowRightLeft, Bot, Calculator, CheckCircle2, Clock, Download, ExternalLink, GitCompare, Mail, MapPin, MessageCircle, Minus, Phone, Plus,
  RefreshCw, Send, ShieldOff, Sparkles, Store, Trophy, Video, X, XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, Textarea } from "@/components/ui/form";
import { ErrorState, LoadingBlock } from "@/components/ui/states";
import { Tip } from "@/components/ui/tooltip";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { ago, cn, dateTime, fmt } from "@/lib/utils";
import { OutcomeDialog } from "./dialogs";
import { BandBadge, FLAG_LABEL, ScoreRing, SlaChip, sourceLabel, statusLabel, STATUSES, useNow, useRole, type Band, type Dealer, type Status } from "./shared";

type Evidence = { label: string; points: number; kind: "plus" | "minus" | "neutral" };
type Session = {
  sessionId: string; startedAt: string; durationS: number; pageViews: number; path: string[]; products: string[]; topics: string[]; searchTerms: string[];
  device: string | null; geoCity: string | null; utmSource: string | null; utmMedium: string | null; utmCampaign: string | null; landingPage: string | null;
  calcUses: number; dealerLocator: number; whatsapp: number; comparisons: number; videoCompletes: number; downloads: number; formSubmits: number; converted: boolean; beforeEnquiry: boolean;
};
type LeadEvent = { id: string; kind: string; detail: Record<string, unknown>; actor: string | null; at: string };
export type LeadFull = {
  id: string; name: string | null; phone: string | null; email: string | null; masked: boolean; city: string | null; region: string | null; pincode: string | null;
  productInterest: string | null; message: string | null; source: string; utm: Record<string, string | null>; status: Status;
  explicit: number | null; implicit: number | null; combined: number | null; band: Band | null;
  explicitSignals: { features?: Record<string, number>; evidence?: Evidence[]; extracted?: { budgetInr: number | null; timeline: string | null; asks: string[] }; llm?: { signals?: string[]; model?: string } };
  implicitSignals: { evidence?: Evidence[]; baseline?: boolean; raw?: { sessions: number; spanDays: number } };
  rationale: string | null; scoredBy: string | null; scoredAt: string | null; scoreMeta: { model?: string; costUsd?: number | null; tokensIn?: number; tokensOut?: number; ms?: number };
  modelVersion: number | null; dealerId: string | null; dealerName: string | null; dealerPhone: string | null; dealerCity: string | null; dealerSlaMinutes: number | null;
  assignedAt: string | null; firstContactAt: string | null; slaDueAt: string | null; escalationLevel: number; routingFlag: string | null; followupConsent: boolean | null;
  preferredDate: string | null; repeatCount: number; lastEnquiryAt: string | null; createdAt: string; updatedAt: string; hasVisitorProfile: boolean;
  outcome: { converted: boolean; priceBand: string | null; timeToCloseDays: number; lostReason: string | null; recordedBy: string | null; recordedAt: string } | null;
  events: LeadEvent[];
  engagement: {
    visitor: null | { sessions: number; pageViews: number; totalTimeS: number; funnelStage: string; rfmSegment: string | null; topAffinity: string | null; primaryDevice: string | null; firstSource: string | null; firstCampaign: string | null; firstSeen: string; lastSeen: string; engagementScore: number };
    sessions: Session[];
  };
};

function Section({ title, children, action, className }: { title: string; children: React.ReactNode; action?: React.ReactNode; className?: string }) {
  return (
    <section className={cn("border-t px-5 py-4", className)}>
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <h3 className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

function EvidenceList({ items }: { items?: Evidence[] }) {
  if (!items?.length) return <p className="text-xs text-muted-foreground">No evidence recorded.</p>;
  return (
    <ul className="space-y-1">
      {items.map((e, i) => (
        <li key={i} className="flex items-start gap-2 text-[13px]">
          <span className={cn("mt-0.5 grid size-4 shrink-0 place-items-center rounded-full", e.kind === "plus" ? "bg-emerald-500/15 text-emerald-600" : e.kind === "minus" ? "bg-rose-500/15 text-rose-600" : "bg-muted text-muted-foreground")}>
            {e.kind === "plus" ? <Plus className="size-2.5" strokeWidth={3} /> : e.kind === "minus" ? <Minus className="size-2.5" strokeWidth={3} /> : <span className="size-1 rounded-full bg-current" />}
          </span>
          <span className="flex-1">{e.label}</span>
          {e.points !== 0 && <span className={cn("tabular text-xs font-semibold", e.points > 0 ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400")}>{e.points > 0 ? "+" : ""}{fmt(e.points, 1)}</span>}
        </li>
      ))}
    </ul>
  );
}

const EVENT_TEXT: Record<string, (d: Record<string, unknown>) => string> = {
  created: (d) => `Lead created from ${sourceLabel(String(d.source ?? "web_form"))}`,
  scored: (d) => `Scored ${Math.round(Number(d.combined))} (${d.band}) · E ${Math.round(Number(d.explicit))} / I ${Math.round(Number(d.implicit))} · ${d.scoredBy}${d.llmError ? ` · model failed: ${d.llmError}` : ""}`,
  assigned: (d) => `Assigned to ${d.dealerName}${d.reason ? ` — ${d.reason}` : ""}`,
  routing_parked: (d) => `Not routed: ${d.reason}`,
  status: (d) => `Moved ${statusLabel(String(d.from))} → ${statusLabel(String(d.to))}${d.firstContact ? " (first contact)" : ""}`,
  escalated: (d) => (Number(d.level) === 1 ? `SLA missed by ${d.fromDealer ?? "dealer"} (${d.overdueMinutes}m) — ${d.rerouted ? `reassigned to ${d.toDealer}` : "no other dealer available"}` : `Second SLA miss — escalated to the brand admin`),
  repeat_enquiry: (d) => `Enquired again via ${sourceLabel(String(d.source ?? ""))}${d.message ? `: “${d.message}”` : ""}`,
  outcome: (d) => (d.converted ? `Won${d.priceBand ? ` at ${d.priceBand}` : ""} after ${fmt(Number(d.timeToCloseDays), 1)} days` : `Lost — ${d.lostReason}`),
  reopened: (d) => `Reopened (${statusLabel(String(d.from))} → ${statusLabel(String(d.to))}); outcome removed`,
  note: (d) => String(d.text ?? ""),
};

function Timeline({ events }: { events: LeadEvent[] }) {
  if (!events.length) return <p className="text-xs text-muted-foreground">No activity yet.</p>;
  return (
    <ol className="relative space-y-3 border-l pl-4">
      {events.map((e) => (
        <li key={e.id} className="relative">
          <span className={cn("absolute -left-[21px] top-1 size-2.5 rounded-full border-2 border-card", e.kind === "escalated" ? "bg-rose-500" : e.kind === "outcome" ? "bg-emerald-500" : e.kind === "note" ? "bg-sky-500" : "bg-muted-foreground/40")} />
          <p className={cn("text-[13px]", e.kind === "note" && "rounded-lg bg-muted px-2.5 py-1.5")}>{(EVENT_TEXT[e.kind] ?? ((d) => `${e.kind} ${JSON.stringify(d)}`))(e.detail ?? {})}</p>
          <p className="text-[11px] text-muted-foreground">{dateTime(e.at)} · {e.actor ?? "system"}</p>
        </li>
      ))}
    </ol>
  );
}

function SessionRow({ s }: { s: Session }) {
  const acts: [number, React.ComponentType<{ className?: string }>, string][] = [
    [s.calcUses, Calculator, "EMI / price calculator"], [s.dealerLocator, MapPin, "Dealer locator"], [s.comparisons, GitCompare, "Comparisons"],
    [s.whatsapp, MessageCircle, "WhatsApp"], [s.videoCompletes, Video, "Videos completed"], [s.downloads, Download, "Downloads"],
  ];
  return (
    <li className={cn("rounded-xl border p-3", !s.beforeEnquiry && "opacity-70")}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        <span className="font-semibold">{dateTime(s.startedAt)}</span>
        <span className="text-muted-foreground">{Math.max(1, Math.round(s.durationS / 60))} min · {s.pageViews} pages · {s.device ?? "?"}</span>
        <span className="text-muted-foreground">· {s.utmSource ?? (s.utmMedium === "none" ? "direct" : "referral")}{s.utmCampaign ? ` / ${s.utmCampaign}` : ""}</span>
        {s.converted && <Badge variant="success">Enquired</Badge>}
        {!s.beforeEnquiry && <Badge variant="muted">After enquiry</Badge>}
      </div>
      {s.path.length > 0 && (
        <p className="mt-1.5 line-clamp-2 break-all font-mono text-[11px] text-muted-foreground">{s.path.join(" → ")}</p>
      )}
      <div className="mt-1.5 flex flex-wrap items-center gap-1">
        {s.products.map((p) => <Badge key={p} variant="outline">{p}</Badge>)}
        {s.searchTerms.map((t) => <Badge key={t} variant="info">“{t}”</Badge>)}
        {acts.filter(([n]) => n > 0).map(([n, Icon, label]) => (
          <Tip key={label} content={label}><span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-500/12 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300"><Icon className="size-3" />{n}</span></Tip>
        ))}
      </div>
    </li>
  );
}

export function LeadDrawer({ id, onClose, dealers, onChanged }: { id: string | null; onClose: () => void; dealers: Dealer[]; onChanged: () => void }) {
  const { canMove } = useRole();
  const state = useApi<LeadFull>(id ? `/api/leads/${id}` : null, { poll: id ? 15000 : undefined });
  const now = useNow(15000);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [note, setNote] = React.useState("");
  const [outcome, setOutcome] = React.useState<boolean | null>(null);
  const [showAll, setShowAll] = React.useState(false);
  const l = state.data && state.data.id === id ? state.data : null;

  async function act(key: string, fn: () => Promise<unknown>, ok?: string) {
    setBusy(key);
    try {
      await fn();
      if (ok) toast.success(ok);
      state.reload();
      onChanged();
    } catch (e) {
      toast.error((e as ApiClientError).message, { description: (e as ApiClientError).hint });
    } finally {
      setBusy(null);
    }
  }
  const move = (to: Status) => {
    if (!l) return;
    if (to === "won" || to === "lost") return setOutcome(to === "won");
    void act("move", () => api.patch(`/api/leads/${l.id}`, { status: to }), `Moved to ${statusLabel(to)}`);
  };
  const rescore = () =>
    l &&
    act("rescore", async () => {
      const r = await api.post<{ message: string; narratedBy: string; llmError?: string }>(`/api/leads/${l.id}/rescore`);
      if (r.llmError) toast.error(r.message);
      else if (r.narratedBy === "rules") toast.message("Rule-based score", { description: r.message });
      else toast.success(r.message);
    });

  const pre = l?.engagement.sessions.filter((s) => s.beforeEnquiry) ?? [];
  const post = l?.engagement.sessions.filter((s) => !s.beforeEnquiry) ?? [];
  const sessions = showAll ? [...pre, ...post] : pre.slice(0, 6);

  return (
    <D.Root open={!!id} onOpenChange={(o) => !o && onClose()}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-black/30 backdrop-blur-[1px]" />
        <D.Content className="fixed inset-y-0 right-0 z-50 flex w-full max-w-[560px] flex-col border-l bg-card shadow-2xl outline-none data-[state=open]:animate-[fade-up_.2s]">
          <D.Title className="sr-only">{l?.name ?? "Lead"}</D.Title>
          <D.Description className="sr-only">Lead details, scores, engagement history and timeline</D.Description>
          <div className="flex items-start gap-3 border-b p-5">
            {l ? <ScoreRing score={l.combined} band={l.band} size={56} stroke={5} /> : <div className="size-14 rounded-full skeleton" />}
            <div className="min-w-0 flex-1">
              <p className="truncate font-display text-lg font-bold">{l ? l.name || "Unnamed lead" : "Loading…"}</p>
              {l && (
                <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                  <BandBadge band={l.band} />
                  <Badge variant="outline">{statusLabel(l.status)}</Badge>
                  <span>{sourceLabel(l.source)} · {ago(l.createdAt)}</span>
                  <SlaChip lead={l} now={now} />
                </div>
              )}
            </div>
            <D.Close className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted" aria-label="Close"><X className="size-4" /></D.Close>
          </div>

          <div className="flex-1 overflow-y-auto scrollbar-thin">
            {state.error && !l ? (
              <div className="p-5"><ErrorState error={state.error} onRetry={state.reload} /></div>
            ) : !l ? (
              <div className="p-5"><LoadingBlock rows={8} /></div>
            ) : (
              <>
                {/* actions */}
                {canMove && (
                  <div className="flex flex-wrap items-center gap-2 px-5 py-3">
                    <div className="w-44">
                      <Select value={l.status} onChange={(e) => move(e.target.value as Status)} disabled={busy === "move"} aria-label="Stage" className="h-9">
                        {STATUSES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
                      </Select>
                    </div>
                    {!["won", "lost"].includes(l.status) && (
                      <>
                        <Button size="sm" variant="outline" onClick={() => setOutcome(true)}><Trophy />Won</Button>
                        <Button size="sm" variant="outline" onClick={() => setOutcome(false)}><XCircle />Lost</Button>
                      </>
                    )}
                    <Button size="sm" variant="outline" onClick={rescore} loading={busy === "rescore"} className="ml-auto"><Sparkles />Rescore with AI</Button>
                  </div>
                )}

                <Section title="Contact">
                  <div className="grid gap-2 text-sm sm:grid-cols-2">
                    <p className="flex items-center gap-2"><Phone className="size-4 text-muted-foreground" />{l.phone ? (l.masked ? l.phone : <a className="font-medium hover:underline" href={`tel:${l.phone}`}>{l.phone}</a>) : <span className="text-muted-foreground">No phone</span>}</p>
                    <p className="flex items-center gap-2 truncate"><Mail className="size-4 shrink-0 text-muted-foreground" />{l.email ? (l.masked ? l.email : <a className="truncate font-medium hover:underline" href={`mailto:${l.email}`}>{l.email}</a>) : <span className="text-muted-foreground">No email</span>}</p>
                    <p className="flex items-center gap-2"><MapPin className="size-4 text-muted-foreground" />{[l.city, l.region, l.pincode].filter(Boolean).join(", ") || <span className="text-muted-foreground">No location</span>}</p>
                    <p className="flex items-center gap-2"><Store className="size-4 text-muted-foreground" />{l.productInterest ?? <span className="text-muted-foreground">No product chosen</span>}</p>
                  </div>
                  {l.masked && <p className="mt-2 text-xs text-muted-foreground">Contact details are masked for the viewer role.</p>}
                  {l.message && <blockquote className="mt-3 whitespace-pre-line rounded-xl border-l-4 bg-muted/60 px-3 py-2 text-sm" style={{ borderColor: "var(--m-leads)" }}>“{l.message}”</blockquote>}
                  <div className="mt-2 flex flex-wrap gap-1.5 text-xs">
                    {l.preferredDate && <Badge variant="info">Preferred date {l.preferredDate}</Badge>}
                    {l.repeatCount > 0 && <Badge variant="warning">Enquired {l.repeatCount + 1}× this week</Badge>}
                    {l.utm?.utm_source && <Badge variant="outline">{l.utm.utm_source}{l.utm.utm_campaign ? ` / ${l.utm.utm_campaign}` : ""}</Badge>}
                    {l.followupConsent === false && <Badge variant="danger"><ShieldOff />No follow-up consent</Badge>}
                  </div>
                </Section>

                <Section title="Dealer">
                  {l.dealerName ? (
                    <div className="text-sm">
                      <p className="font-semibold">{l.dealerName}</p>
                      <p className="text-xs text-muted-foreground">
                        {l.dealerCity} · SLA {l.dealerSlaMinutes}m · assigned {l.assignedAt ? ago(l.assignedAt) : "—"}
                        {l.firstContactAt ? ` · first contact ${ago(l.firstContactAt)}` : ""}
                      </p>
                    </div>
                  ) : (
                    <p className="text-sm text-amber-700 dark:text-amber-300">{l.routingFlag ? FLAG_LABEL[l.routingFlag] ?? l.routingFlag : "Not assigned yet"}</p>
                  )}
                  {canMove && !["won", "lost"].includes(l.status) && (
                    <div className="mt-2.5 flex flex-wrap gap-2">
                      <div className="min-w-0 flex-1">
                        <Select
                          value=""
                          onChange={(e) => e.target.value && act("dealer", () => api.patch(`/api/leads/${l.id}`, { dealerId: e.target.value }), "Dealer reassigned")}
                          disabled={busy === "dealer"}
                          className="h-9 text-sm"
                          aria-label="Reassign dealer"
                        >
                          <option value="">Reassign to…</option>
                          {dealers.filter((d) => d.active && d.id !== l.dealerId).map((d) => <option key={d.id} value={d.id}>{d.name} ({d.city}) · {d.today}/{d.capacityPerDay} today</option>)}
                        </Select>
                      </div>
                      {["new", "assigned"].includes(l.status) && (
                        <Button size="sm" variant="outline" className="h-9" loading={busy === "route"} onClick={() => act("route", () => api.patch(`/api/leads/${l.id}`, { autoRoute: true }), "Re-routed")}>
                          <ArrowRightLeft />Auto-route
                        </Button>
                      )}
                    </div>
                  )}
                </Section>

                <Section
                  title="Scores"
                  action={<span className="text-[11px] text-muted-foreground">{l.scoredBy === "rules" ? "Rule-based" : l.scoredBy ? <span className="inline-flex items-center gap-1"><Bot className="size-3" />{l.scoredBy.replace("rules+", "AI · ")}</span> : "Not scored"}{l.scoredAt ? ` · ${ago(l.scoredAt)}` : ""}{l.modelVersion ? ` · model v${l.modelVersion}` : " · default weights"}</span>}
                >
                  <div className="grid grid-cols-3 gap-2">
                    {([["Explicit", l.explicit, "What they told us", "var(--c1)"], ["Implicit", l.implicit, "What they did first", "var(--c3)"], ["Combined", l.combined, "Blended", "var(--m-leads)"]] as const).map(([k, v, sub, c]) => (
                      <div key={k} className="rounded-xl border p-3">
                        <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">{k}</p>
                        <p className="font-display text-2xl font-bold tabular" style={{ color: c }}>{v == null ? "—" : Math.round(v)}</p>
                        <p className="text-[11px] text-muted-foreground">{sub}</p>
                      </div>
                    ))}
                  </div>
                  {l.rationale && <p className="mt-3 rounded-xl bg-muted/60 p-3 text-[13px] leading-relaxed">{l.rationale}</p>}
                  {l.scoredBy === "rules" && <p className="mt-1.5 text-[11px] text-muted-foreground">Rule-based summary — add an Anthropic key in Settings → Credentials for AI reading of the enquiry.</p>}
                  <div className="mt-4 grid gap-4 sm:grid-cols-2">
                    <div>
                      <p className="mb-1.5 text-xs font-bold">Explicit evidence</p>
                      <EvidenceList items={l.explicitSignals?.evidence} />
                      {!!l.explicitSignals?.llm?.signals?.length && (
                        <div className="mt-2">
                          <p className="mb-1 text-[11px] font-semibold text-muted-foreground">AI picked up</p>
                          <ul className="space-y-0.5 text-xs">{l.explicitSignals.llm.signals.map((s, i) => <li key={i}>• {s}</li>)}</ul>
                        </div>
                      )}
                    </div>
                    <div>
                      <p className="mb-1.5 text-xs font-bold">Implicit evidence</p>
                      <EvidenceList items={l.implicitSignals?.evidence} />
                    </div>
                  </div>
                  {l.scoreMeta?.model && (
                    <p className="mt-3 text-[11px] text-muted-foreground">
                      Last AI read: {l.scoreMeta.model} · {l.scoreMeta.tokensIn ?? 0}/{l.scoreMeta.tokensOut ?? 0} tokens{l.scoreMeta.costUsd != null ? ` · $${l.scoreMeta.costUsd.toFixed(4)}` : ""}{l.scoreMeta.ms ? ` · ${(l.scoreMeta.ms / 1000).toFixed(1)}s` : ""}
                    </p>
                  )}
                </Section>

                {l.outcome ? (
                  <Section title="Outcome">
                    <div className={cn("flex items-start gap-3 rounded-xl border p-3", l.outcome.converted ? "border-emerald-500/30 bg-emerald-500/5" : "border-rose-500/25 bg-rose-500/5")}>
                      {l.outcome.converted ? <Trophy className="size-5 text-emerald-600" /> : <XCircle className="size-5 text-rose-600" />}
                      <div className="text-sm">
                        <p className="font-semibold">{l.outcome.converted ? `Won${l.outcome.priceBand ? ` · ${l.outcome.priceBand}` : ""}` : `Lost · ${l.outcome.lostReason ?? "no reason"}`}</p>
                        <p className="text-xs text-muted-foreground">Closed in {fmt(l.outcome.timeToCloseDays, 1)} days · recorded {ago(l.outcome.recordedAt)} by {l.outcome.recordedBy ?? "—"}</p>
                      </div>
                    </div>
                  </Section>
                ) : null}

                <Section title="Before the enquiry" action={l.implicitSignals?.baseline ? <Badge variant="muted">First-time converter</Badge> : undefined}>
                  {l.engagement.visitor ? (
                    <div className="mb-3 grid grid-cols-3 gap-2 text-center text-xs">
                      <div className="rounded-xl bg-muted/60 p-2"><p className="font-display text-base font-bold tabular">{l.engagement.visitor.sessions}</p><p className="text-muted-foreground">sessions</p></div>
                      <div className="rounded-xl bg-muted/60 p-2"><p className="font-display text-base font-bold tabular">{l.engagement.visitor.pageViews}</p><p className="text-muted-foreground">pages</p></div>
                      <div className="rounded-xl bg-muted/60 p-2"><p className="font-display text-base font-bold tabular">{Math.round(l.engagement.visitor.totalTimeS / 60)}m</p><p className="text-muted-foreground">on site</p></div>
                      <p className="col-span-3 text-left text-[11px] text-muted-foreground">
                        First seen {ago(l.engagement.visitor.firstSeen)} via {l.engagement.visitor.firstSource ?? "—"}{l.engagement.visitor.firstCampaign ? ` / ${l.engagement.visitor.firstCampaign}` : ""}
                        {l.engagement.visitor.topAffinity ? ` · most interested in ${l.engagement.visitor.topAffinity}` : ""}{l.engagement.visitor.rfmSegment ? ` · ${l.engagement.visitor.rfmSegment}` : ""}
                      </p>
                    </div>
                  ) : null}
                  {l.engagement.sessions.length === 0 ? (
                    <p className="rounded-xl border border-dashed p-4 text-center text-sm text-muted-foreground">
                      {l.hasVisitorProfile ? "No sessions rolled up yet — they appear after the next rollup run." : "No browsing history linked to this person (e.g. WhatsApp, IVR or walk-in). Implicit score sits at a neutral 50."}
                    </p>
                  ) : (
                    <>
                      <ul className="space-y-2">{sessions.map((s) => <SessionRow key={s.sessionId} s={s} />)}</ul>
                      {(pre.length > 6 || post.length > 0) && (
                        <Button size="sm" variant="ghost" className="mt-2" onClick={() => setShowAll((v) => !v)}>
                          {showAll ? "Show fewer" : `Show all ${pre.length + post.length} sessions${post.length ? ` (${post.length} after the enquiry)` : ""}`}
                        </Button>
                      )}
                    </>
                  )}
                </Section>

                <Section title="Timeline" action={<RefreshCw className={cn("size-3.5 text-muted-foreground", state.loading && "animate-spin")} />}>
                  {canMove && (
                    <form
                      className="mb-4 flex gap-2"
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (!note.trim()) return;
                        void act("note", () => api.patch(`/api/leads/${l.id}`, { note: note.trim() }).then(() => setNote("")), "Note added");
                      }}
                    >
                      <Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add a note (call outcome, next step…)" maxLength={1000} className="min-h-[40px] flex-1 py-2" rows={1} />
                      <Button type="submit" size="icon" className="h-10 w-10 shrink-0" loading={busy === "note"} aria-label="Add note"><Send /></Button>
                    </form>
                  )}
                  <Timeline events={l.events} />
                </Section>
                <div className="px-5 pb-6 text-[11px] text-muted-foreground">
                  <span className="inline-flex items-center gap-1"><Clock className="size-3" />Updated {ago(l.updatedAt)}</span>
                  {l.firstContactAt && <span className="ml-2 inline-flex items-center gap-1"><CheckCircle2 className="size-3" />Contacted {dateTime(l.firstContactAt)}</span>}
                  <a href={`/leads?lead=${l.id}`} className="ml-2 inline-flex items-center gap-1 hover:underline"><ExternalLink className="size-3" />Link</a>
                </div>
              </>
            )}
          </div>
          <OutcomeDialog
            lead={outcome != null && l ? { id: l.id, name: l.name } : null}
            converted={outcome ?? true}
            onClose={() => setOutcome(null)}
            onDone={() => {
              setOutcome(null);
              state.reload();
              onChanged();
            }}
          />
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
