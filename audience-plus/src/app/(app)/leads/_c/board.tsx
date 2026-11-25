"use client";
import * as React from "react";
import { toast } from "sonner";
import { ArrowRightLeft, Flame, MessageCircle, Phone, Repeat2, Search, ShieldOff, Store, X } from "lucide-react";
import { Dropdown, DropdownContent, DropdownItem, DropdownLabel, DropdownTrigger } from "@/components/ui/dropdown";
import { Input, Select } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, Skeleton } from "@/components/ui/states";
import { Tip } from "@/components/ui/tooltip";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { ago, cn } from "@/lib/utils";
import { OutcomeDialog } from "./dialogs";
import { BAND_COLOR, FaceBars, FLAG_LABEL, ScoreRing, SlaChip, sourceLabel, STATUSES, useNow, useRole, type Band, type Dealer, type LeadCard, type Status } from "./shared";

type BoardResp = { items: LeadCard[]; serverTime: string };
const PER_COLUMN = 50;

function useDebounced<T>(v: T, ms = 300) {
  const [d, setD] = React.useState(v);
  React.useEffect(() => {
    const id = setTimeout(() => setD(v), ms);
    return () => clearTimeout(id);
  }, [v, ms]);
  return d;
}

function SourceIcon({ source }: { source: string }) {
  const Icon = source === "whatsapp" ? MessageCircle : source === "ivr" || source === "phone" ? Phone : source === "walk_in" ? Store : null;
  return Icon ? <Icon className="size-3" /> : null;
}

function MoveMenu({ lead, onMove, align = "end" }: { lead: LeadCard; onMove: (l: LeadCard, s: Status) => void; align?: "start" | "end" }) {
  return (
    <Dropdown>
      <DropdownTrigger asChild>
        <button
          className="grid size-7 place-items-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
          aria-label={`Move ${lead.name ?? "lead"} to another stage`}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <ArrowRightLeft className="size-3.5" />
        </button>
      </DropdownTrigger>
      <DropdownContent align={align} className="min-w-[12rem]" onClick={(e) => e.stopPropagation()}>
        <DropdownLabel>Move to…</DropdownLabel>
        {STATUSES.filter((s) => s.key !== lead.status).map((s) => (
          <DropdownItem key={s.key} onSelect={() => onMove(lead, s.key)}>
            <span className="size-2 rounded-full" style={{ background: s.tone }} />
            {s.label}
          </DropdownItem>
        ))}
      </DropdownContent>
    </Dropdown>
  );
}

function Card({ lead, now, canMove, onOpen, onMove, dragging, setDragging }: {
  lead: LeadCard; now: number; canMove: boolean; onOpen: (id: string) => void; onMove: (l: LeadCard, s: Status) => void;
  dragging?: string | null; setDragging?: (id: string | null) => void;
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      draggable={canMove}
      onDragStart={(e) => {
        e.dataTransfer.setData("text/plain", lead.id);
        e.dataTransfer.effectAllowed = "move";
        setDragging?.(lead.id);
      }}
      onDragEnd={() => setDragging?.(null)}
      onClick={() => onOpen(lead.id)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen(lead.id);
        }
      }}
      className={cn(
        "group relative rounded-xl border bg-card p-3 text-left shadow-[0_1px_2px_rgba(16,16,40,0.04)] transition hover:border-foreground/20 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
        canMove && "cursor-grab active:cursor-grabbing",
        dragging === lead.id && "opacity-40",
      )}
    >
      {lead.band === "hot" && <span className="absolute inset-y-2 left-0 w-0.5 rounded-full" style={{ background: BAND_COLOR.hot }} />}
      <div className="flex items-start gap-2.5">
        <ScoreRing score={lead.combined} band={lead.band} size={38} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1">
            <p className="truncate text-sm font-semibold">{lead.name || "Unnamed lead"}</p>
            {lead.repeatCount > 0 && (
              <Tip content={`Enquired ${lead.repeatCount + 1}× within a week`}>
                <span className="inline-flex items-center gap-0.5 rounded bg-secondary px-1 text-[10px] font-bold text-secondary-foreground"><Repeat2 className="size-3" />{lead.repeatCount + 1}</span>
              </Tip>
            )}
          </div>
          <p className="truncate text-xs text-muted-foreground">{[lead.productInterest, lead.city].filter(Boolean).join(" · ") || "No product or city"}</p>
        </div>
        {canMove && <MoveMenu lead={lead} onMove={onMove} />}
      </div>
      <div className="mt-2.5"><FaceBars explicit={lead.explicit} implicit={lead.implicit} compact /></div>
      <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
        <span className="inline-flex items-center gap-1"><SourceIcon source={lead.source} />{sourceLabel(lead.source)}</span>
        <span>·</span>
        <span>{ago(lead.createdAt)}</span>
        <span className="ml-auto"><SlaChip lead={lead} now={now} /></span>
      </div>
      {(lead.dealerName || lead.routingFlag) && (
        <div className="mt-2 flex items-center gap-1 truncate border-t pt-2 text-[11px]">
          {lead.dealerName ? (
            <><Store className="size-3 shrink-0 text-muted-foreground" /><span className="truncate font-medium">{lead.dealerName}</span></>
          ) : (
            <span className="inline-flex items-center gap-1 font-semibold text-amber-700 dark:text-amber-300"><ShieldOff className="size-3" />{FLAG_LABEL[lead.routingFlag!] ?? lead.routingFlag}</span>
          )}
        </div>
      )}
    </div>
  );
}

function CardSkeleton() {
  return <Skeleton className="h-[118px] rounded-xl" />;
}

export function BoardTab({ dealers, onOpen, refreshSignal, onChanged }: { dealers: Dealer[]; onOpen: (id: string) => void; refreshSignal: number; onChanged: () => void }) {
  const { canMove } = useRole();
  const [q, setQ] = React.useState("");
  const [bands, setBands] = React.useState<Band[]>([]);
  const [dealer, setDealer] = React.useState("");
  const [mobileStatus, setMobileStatus] = React.useState<Status>("assigned");
  const [expanded, setExpanded] = React.useState<Record<string, boolean>>({});
  const [dragging, setDragging] = React.useState<string | null>(null);
  const [over, setOver] = React.useState<Status | null>(null);
  const [outcome, setOutcome] = React.useState<{ lead: LeadCard; converted: boolean } | null>(null);
  const dq = useDebounced(q);
  const qs = new URLSearchParams();
  if (dq.trim()) qs.set("q", dq.trim());
  if (bands.length) qs.set("band", bands.join(","));
  if (dealer) qs.set("dealer", dealer);
  const state = useApi<BoardResp>(`/api/leads?${qs.toString()}`, { poll: 10000 });
  const now = useNow(15000);
  const tickNow = useNow(5000);
  const lastAt = state.data ? Date.parse(state.data.serverTime) : null;
  const { reload } = state;
  React.useEffect(() => {
    if (refreshSignal) reload();
  }, [refreshSignal, reload]);

  const items = React.useMemo(() => state.data?.items ?? [], [state.data]);
  const by = React.useMemo(() => {
    const m = new Map<Status, LeadCard[]>(STATUSES.map((s) => [s.key, []]));
    for (const l of items) m.get(l.status)?.push(l);
    return m;
  }, [items]);

  async function move(lead: LeadCard, to: Status) {
    if (to === lead.status) return;
    if (to === "won" || to === "lost") {
      setOutcome({ lead, converted: to === "won" });
      return;
    }
    const prev = state.data;
    if (prev) state.setData({ ...prev, items: prev.items.map((l) => (l.id === lead.id ? { ...l, status: to, firstContactAt: l.firstContactAt ?? (["contacted", "visit_scheduled", "negotiation"].includes(to) ? new Date().toISOString() : null) } : l)) });
    try {
      await api.patch(`/api/leads/${lead.id}`, { status: to });
      toast.success(`${lead.name ?? "Lead"} → ${STATUSES.find((s) => s.key === to)?.label}`);
      onChanged();
      state.reload();
    } catch (e) {
      if (prev) state.setData(prev);
      toast.error((e as ApiClientError).message, { description: (e as ApiClientError).hint });
    }
  }

  const drop = (to: Status) => (e: React.DragEvent) => {
    e.preventDefault();
    setOver(null);
    const id = e.dataTransfer.getData("text/plain");
    const lead = items.find((l) => l.id === id);
    if (lead) void move(lead, to);
  };

  const toggleBand = (b: Band) => setBands((s) => (s.includes(b) ? s.filter((x) => x !== b) : [...s, b]));
  const filtered = !!(dq.trim() || bands.length || dealer);

  return (
    <div className="flex flex-col gap-3">
      {/* filters */}
      <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
        <div className="relative lg:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, phone, city, product…" className="h-9 pl-9" aria-label="Search leads" />
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {(["hot", "warm", "cool", "cold"] as Band[]).map((b) => (
            <button
              key={b}
              onClick={() => toggleBand(b)}
              aria-pressed={bands.includes(b)}
              className={cn("inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold capitalize transition", bands.includes(b) ? "border-transparent text-white" : "bg-card hover:bg-muted")}
              style={bands.includes(b) ? { background: BAND_COLOR[b] } : undefined}
            >
              {b === "hot" ? <Flame className="size-3.5" /> : <span className="size-2 rounded-full" style={{ background: BAND_COLOR[b] }} />}
              {b}
            </button>
          ))}
          <div className="w-full sm:w-56">
            <Select value={dealer} onChange={(e) => setDealer(e.target.value)} className="h-8 text-xs" aria-label="Filter by dealer">
              <option value="">All dealers</option>
              <option value="none">Unassigned</option>
              {dealers.map((d) => <option key={d.id} value={d.id}>{d.name}{d.active ? "" : " (inactive)"}</option>)}
            </Select>
          </div>
          {filtered && (
            <Button size="sm" variant="ghost" onClick={() => { setQ(""); setBands([]); setDealer(""); }}><X />Clear</Button>
          )}
        </div>
        <p className="text-xs text-muted-foreground lg:ml-auto" aria-live="polite">
          <span className={cn("mr-1.5 inline-block size-1.5 rounded-full align-middle", state.error ? "bg-rose-500" : "bg-emerald-500", state.loading && "animate-pulse")} />
          {state.error && state.data ? "Couldn't refresh — retrying" : lastAt ? `Updated ${tickNow - lastAt < 45000 ? "just now" : ago(new Date(lastAt).toISOString())}` : "Loading…"}
          {state.data && <span className="ml-1.5">· {items.length} leads</span>}
        </p>
      </div>

      {state.error && !state.data ? (
        <ErrorState error={state.error} onRetry={state.reload} />
      ) : !state.data ? (
        <div className="hidden gap-3 md:flex">
          {STATUSES.map((s) => <div key={s.key} className="flex w-[264px] shrink-0 flex-col gap-2"><Skeleton className="h-6 w-28" /><CardSkeleton /><CardSkeleton /></div>)}
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          title={filtered ? "No leads match these filters" : "No leads yet"}
          body={filtered ? "Try another band or dealer, or clear the search." : "Leads arrive from your web forms, WhatsApp and IVR once tracking is installed. You can also add a walk-in by hand."}
          action={filtered ? <Button size="sm" variant="outline" onClick={() => { setQ(""); setBands([]); setDealer(""); }}>Clear filters</Button> : undefined}
        />
      ) : (
        <>
          {/* desktop / tablet: kanban */}
          <div className="-mx-4 hidden overflow-x-auto px-4 pb-3 scrollbar-thin md:block sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8">
            <div className="flex gap-3">
              {STATUSES.map((s) => {
                const list = by.get(s.key) ?? [];
                const show = expanded[s.key] ? list : list.slice(0, PER_COLUMN);
                return (
                  <section
                    key={s.key}
                    aria-label={`${s.label} column`}
                    onDragOver={(e) => {
                      if (!canMove) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                      if (over !== s.key) setOver(s.key);
                    }}
                    onDragLeave={(e) => {
                      if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver((o) => (o === s.key ? null : o));
                    }}
                    onDrop={drop(s.key)}
                    className={cn("flex w-[264px] shrink-0 flex-col rounded-2xl bg-muted/50 p-2 transition", over === s.key && "bg-muted ring-2 ring-[var(--m-leads)]/50")}
                  >
                    <header className="flex items-center gap-2 px-1.5 pb-2 pt-1">
                      <span className="size-2 rounded-full" style={{ background: s.tone }} />
                      <h3 className="text-[13px] font-bold">{s.label}</h3>
                      <span className="rounded-full bg-card px-1.5 text-[11px] font-semibold tabular text-muted-foreground">{list.length}</span>
                    </header>
                    <div className="flex max-h-[calc(100dvh-340px)] min-h-[120px] flex-col gap-2 overflow-y-auto scrollbar-thin">
                      {show.map((l) => <Card key={l.id} lead={l} now={now} canMove={canMove} onOpen={onOpen} onMove={move} dragging={dragging} setDragging={setDragging} />)}
                      {!list.length && <p className="grid flex-1 place-items-center rounded-xl border border-dashed p-4 text-center text-xs text-muted-foreground">{canMove ? "Drop a lead here" : "Nothing here"}</p>}
                      {list.length > PER_COLUMN && !expanded[s.key] && (
                        <Button size="sm" variant="ghost" onClick={() => setExpanded((x) => ({ ...x, [s.key]: true }))}>Show all {list.length}</Button>
                      )}
                    </div>
                  </section>
                );
              })}
            </div>
          </div>

          {/* mobile: one status at a time */}
          <div className="flex flex-col gap-2 md:hidden">
            <Select value={mobileStatus} onChange={(e) => setMobileStatus(e.target.value as Status)} aria-label="Show stage">
              {STATUSES.map((s) => <option key={s.key} value={s.key}>{s.label} ({by.get(s.key)?.length ?? 0})</option>)}
            </Select>
            {(by.get(mobileStatus) ?? []).slice(0, expanded[`m-${mobileStatus}`] ? undefined : PER_COLUMN).map((l) => (
              <Card key={l.id} lead={l} now={now} canMove={canMove} onOpen={onOpen} onMove={move} />
            ))}
            {!(by.get(mobileStatus) ?? []).length && <EmptyState title={`No leads in ${STATUSES.find((s) => s.key === mobileStatus)?.label}`} body="Pick another stage above." />}
            {(by.get(mobileStatus)?.length ?? 0) > PER_COLUMN && !expanded[`m-${mobileStatus}`] && (
              <Button variant="outline" onClick={() => setExpanded((x) => ({ ...x, [`m-${mobileStatus}`]: true }))}>Show all</Button>
            )}
          </div>
        </>
      )}

      <OutcomeDialog
        lead={outcome?.lead ?? null}
        converted={outcome?.converted ?? true}
        onClose={() => setOutcome(null)}
        onDone={() => {
          setOutcome(null);
          onChanged();
          state.reload();
        }}
      />
    </div>
  );
}
