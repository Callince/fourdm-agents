"use client";
import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import { AlertTriangle, CalendarHeart, CalendarPlus, CloudDownload, FileUp, Pencil, RotateCcw, Search, Trash2 } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox, Field, Input, Label, Select, Switch, Textarea } from "@/components/ui/form";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Async, EmptyState } from "@/components/ui/states";
import { Tip } from "@/components/ui/tooltip";
import { api, useApi, type ApiClientError } from "@/lib/api";
import { cn } from "@/lib/utils";
import { CAL_KINDS, INDIAN_REGIONS, KIND_LABEL, type CalendarEvent, type CalKind } from "@/server/calendar/types";
import { KIND_BADGE, dateRange, monthYear, todayIso } from "../../festivals/_c/format";

/**
 * Settings → Data inputs → Calendar. The brand's own copy of the festival / wedding-season calendar:
 * a month-by-month timeline with region chips, kind badges and "reference — verify" markers; edit,
 * add, bulk enable/disable, CSV and Calendarific import, and restoring the reference dates.
 */

type Resp = { items: CalendarEvent[]; meta: { seeded_at: string; reference_count: number; last_import: Record<string, unknown> } | null };
type ImportResult = { imported: number; updated: number; skipped: number; confirmed?: number; conflicts?: { name: string; ours: string; theirs: string }[]; errors: { line: number; message: string }[]; fetched?: number };

const err = (e: unknown) => {
  const x = e as ApiClientError;
  toast.error(x.message, { description: x.hint });
};

export function CalendarPanel() {
  const state = useApi<Resp>("/api/calendar/events");
  const [scope, setScope] = React.useState<string>("upcoming");
  const [kind, setKind] = React.useState<"" | CalKind>("");
  const [search, setSearch] = React.useState("");
  const [showDisabled, setShowDisabled] = React.useState(true);
  const [sel, setSel] = React.useState<Set<string>>(new Set());
  const [edit, setEdit] = React.useState<CalendarEvent | "new" | null>(null);
  const [csvOpen, setCsvOpen] = React.useState(false);
  const [calOpen, setCalOpen] = React.useState(false);
  const [resetOpen, setResetOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);

  const items = React.useMemo(() => state.data?.items ?? [], [state.data]);
  const years = React.useMemo(() => [...new Set(items.map((e) => e.start.slice(0, 4)))].sort(), [items]);
  const today = todayIso();
  const filtered = React.useMemo(() => {
    const s = search.trim().toLowerCase();
    return items.filter((e) => {
      if (scope === "upcoming" && e.end < today) return false;
      if (scope !== "upcoming" && scope !== "all" && e.start.slice(0, 4) !== scope) return false;
      if (kind && e.kind !== kind) return false;
      if (!showDisabled && !e.enabled) return false;
      if (s && !`${e.name} ${e.regions.join(" ")} ${e.key}`.toLowerCase().includes(s)) return false;
      return true;
    });
  }, [items, scope, kind, search, showDisabled, today]);
  const months = React.useMemo(() => {
    const m = new Map<string, CalendarEvent[]>();
    for (const e of filtered) m.set(e.start.slice(0, 7), [...(m.get(e.start.slice(0, 7)) ?? []), e]);
    return [...m.entries()];
  }, [filtered]);
  const unverified = items.filter((e) => e.enabled && !e.verified && e.end >= today).length;

  const toggle = (id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const bulk = async (enabled: boolean) => {
    setBusy(true);
    try {
      const r = await api.patch<{ updated: number }>("/api/calendar/events", { ids: [...sel], enabled });
      toast.success(`${r.updated} event${r.updated === 1 ? "" : "s"} ${enabled ? "enabled" : "disabled"}`);
      setSel(new Set());
      state.reload();
    } catch (e) { err(e); } finally { setBusy(false); }
  };
  const setEnabled = async (e: CalendarEvent, enabled: boolean) => {
    state.setData({ ...state.data!, items: items.map((x) => (x.id === e.id ? { ...x, enabled } : x)) });
    try { await api.patch(`/api/calendar/events/${e.id}`, { enabled }); } catch (x) { err(x); state.reload(); }
  };

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader className="gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2"><CalendarHeart className="size-4" /> Festival &amp; wedding-season calendar</CardTitle>
            <CardDescription>
              Feeds <Link href="/festivals" className="font-medium text-foreground underline-offset-4 hover:underline">Festival timing</Link>: which dates count as festivals, sales or wedding seasons in each region. This is your brand's own copy — edits never affect other brands.
            </CardDescription>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => setEdit("new")}><CalendarPlus /> Add event</Button>
            <Button size="sm" variant="outline" onClick={() => setCsvOpen(true)}><FileUp /> Import CSV</Button>
            <Button size="sm" variant="outline" onClick={() => setCalOpen(true)}><CloudDownload /> Calendarific</Button>
            <Button size="sm" variant="ghost" onClick={() => setResetOpen(true)}><RotateCcw /> Restore reference</Button>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {unverified > 0 && (
            <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/8 p-3 text-sm">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <p><span className="font-semibold">{unverified} upcoming event{unverified === 1 ? "" : "s"} use reference dates.</span> <span className="text-muted-foreground">Lunar festival dates shift by year, region and almanac — check them, edit if needed (editing a date marks it verified), or import this year's holidays from Calendarific to confirm them automatically.</span></p>
            </div>
          )}
          <div className="grid gap-2 sm:grid-cols-[1fr_auto_auto_auto] sm:items-end">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name or region" className="pl-9" aria-label="Search events" />
            </div>
            <Select value={scope} onChange={(e) => setScope(e.target.value)} aria-label="Which dates">
              <option value="upcoming">Upcoming</option>
              {years.map((y) => <option key={y} value={y}>{y}</option>)}
              <option value="all">All years</option>
            </Select>
            <Select value={kind} onChange={(e) => setKind(e.target.value as CalKind | "")} aria-label="Kind">
              <option value="">All kinds</option>
              {CAL_KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
            </Select>
            <label className="flex h-10 items-center gap-2 text-sm"><Switch checked={showDisabled} onCheckedChange={setShowDisabled} aria-label="Show disabled" /> Show disabled</label>
          </div>
          {sel.size > 0 && (
            <div className="sticky top-2 z-10 flex flex-wrap items-center gap-2 rounded-xl border bg-card/95 p-2 shadow-sm backdrop-blur">
              <span className="px-1 text-sm font-semibold">{sel.size} selected</span>
              <Button size="sm" variant="secondary" loading={busy} onClick={() => bulk(true)}>Enable</Button>
              <Button size="sm" variant="secondary" loading={busy} onClick={() => bulk(false)}>Disable</Button>
              <Button size="sm" variant="ghost" onClick={() => setSel(new Set(filtered.map((e) => e.id)))}>Select all {filtered.length}</Button>
              <Button size="sm" variant="ghost" onClick={() => setSel(new Set())}>Clear</Button>
            </div>
          )}
        </CardContent>
      </Card>

      <Async
        state={state}
        isEmpty={() => filtered.length === 0}
        empty={
          <EmptyState icon={CalendarHeart} title={items.length ? "No events match these filters" : "Your calendar is empty"}
            body={items.length ? "Try another year or kind, or clear the search." : "Restore the reference festival calendar or add your own sales, launches and festivals."}
            action={items.length ? <Button size="sm" variant="outline" onClick={() => { setScope("all"); setKind(""); setSearch(""); }}>Clear filters</Button> : <Button size="sm" onClick={() => setResetOpen(true)}><RotateCcw /> Restore reference calendar</Button>} />
        }
      >
        {() => (
          <div className="flex flex-col gap-4">
            {months.map(([ym, evs]) => (
              <Card key={ym}>
                <div className="flex items-center justify-between border-b px-4 py-2.5">
                  <h3 className="font-display text-sm font-semibold">{monthYear(`${ym}-01`)}</h3>
                  <span className="text-xs text-muted-foreground">{evs.length} event{evs.length === 1 ? "" : "s"}</span>
                </div>
                <ul className="divide-y">
                  {evs.map((e) => (
                    <li key={e.id} className={cn("flex items-start gap-3 px-4 py-3", !e.enabled && "opacity-55")}>
                      <Checkbox checked={sel.has(e.id)} onCheckedChange={() => toggle(e.id)} aria-label={`Select ${e.name}`} className="mt-1" />
                      <div className="w-20 shrink-0 pt-0.5 text-sm font-semibold tabular">{dateRange(e.start, e.end)}</div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-medium">{e.name}</span>
                          <Badge variant={KIND_BADGE[e.kind]}>{KIND_LABEL[e.kind]}</Badge>
                          {e.purchase && <Badge variant="success">Purchase occasion</Badge>}
                          {!e.verified && (
                            <Tip content={e.source === "reference" ? "Reference date — check it against this year's almanac for each region." : "Imported but not confirmed yet."}>
                              <span><Badge variant="warning"><AlertTriangle /> {e.source === "reference" ? "Reference — verify" : "Verify"}</Badge></span>
                            </Tip>
                          )}
                          {e.source !== "reference" && <Badge variant="outline">{e.source === "calendarific" ? "Calendarific" : e.source === "csv" ? "CSV" : "Custom"}</Badge>}
                        </div>
                        <RegionChips regions={e.regions} className="mt-1.5" />
                        {e.note && <p className="mt-1 text-xs text-muted-foreground">{e.note}</p>}
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <Switch checked={e.enabled} onCheckedChange={(v) => setEnabled(e, v)} aria-label={`${e.enabled ? "Disable" : "Enable"} ${e.name}`} />
                        <Button size="icon" variant="ghost" onClick={() => setEdit(e)} aria-label={`Edit ${e.name}`}><Pencil /></Button>
                      </div>
                    </li>
                  ))}
                </ul>
              </Card>
            ))}
          </div>
        )}
      </Async>

      <EditDialog value={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); state.reload(); }} />
      <CsvDialog open={csvOpen} onOpenChange={setCsvOpen} onDone={state.reload} />
      <CalendarificDialog open={calOpen} onOpenChange={setCalOpen} onDone={state.reload} />
      <ResetDialog open={resetOpen} onOpenChange={setResetOpen} onDone={state.reload} />
    </div>
  );
}

export function RegionChips({ regions, className, max = 4 }: { regions: string[]; className?: string; max?: number }) {
  const [all, setAll] = React.useState(false);
  if (regions.includes("ALL")) return <div className={cn("flex flex-wrap gap-1", className)}><Badge variant="brand">All India</Badge></div>;
  const shown = all ? regions : regions.slice(0, max);
  return (
    <div className={cn("flex flex-wrap gap-1", className)}>
      {shown.map((r) => <Badge key={r} variant="outline">{r}</Badge>)}
      {regions.length > max && (
        <button type="button" onClick={() => setAll((x) => !x)} className="rounded-full px-1.5 text-[11px] font-semibold text-muted-foreground hover:text-foreground">
          {all ? "less" : `+${regions.length - max} more`}
        </button>
      )}
    </div>
  );
}

type Form = { name: string; start: string; end: string; kind: CalKind; regions: string[]; purchase: boolean; verified: boolean; enabled: boolean; note: string };
const blank = (): Form => ({ name: "", start: todayIso(), end: todayIso(), kind: "sale", regions: ["ALL"], purchase: true, verified: true, enabled: true, note: "" });

function EditDialog({ value, onClose, onSaved }: { value: CalendarEvent | "new" | null; onClose: () => void; onSaved: () => void }) {
  return (
    <Dialog open={!!value} onOpenChange={(o) => !o && onClose()}>
      {value && <EditForm key={value === "new" ? "new" : value.id} value={value} onClose={onClose} onSaved={onSaved} />}
    </Dialog>
  );
}

function EditForm({ value, onClose, onSaved }: { value: CalendarEvent | "new"; onClose: () => void; onSaved: () => void }) {
  const isNew = value === "new";
  const [f, setF] = React.useState<Form>(() => (value === "new" ? blank() : { name: value.name, start: value.start, end: value.end, kind: value.kind, regions: value.regions, purchase: value.purchase, verified: value.verified, enabled: value.enabled, note: value.note ?? "" }));
  const [fields, setFields] = React.useState<Record<string, string>>({});
  const [busy, setBusy] = React.useState(false);
  const [confirmDel, setConfirmDel] = React.useState(false);
  const [regionQ, setRegionQ] = React.useState("");
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }));
  const national = f.regions.includes("ALL");
  const toggleRegion = (r: string) => set("regions", f.regions.includes(r) ? f.regions.filter((x) => x !== r) : [...f.regions.filter((x) => x !== "ALL"), r]);

  async function save() {
    setBusy(true);
    setFields({});
    try {
      const payload = { ...f, note: f.note.trim() || null };
      if (isNew) await api.post("/api/calendar/events", payload);
      else await api.patch(`/api/calendar/events/${(value as CalendarEvent).id}`, payload);
      toast.success(isNew ? "Event added" : "Event saved");
      onSaved();
    } catch (e) {
      const x = e as ApiClientError;
      if (x.fields) setFields(x.fields);
      err(e);
    } finally { setBusy(false); }
  }
  async function del() {
    if (!confirmDel) { setConfirmDel(true); return; }
    setBusy(true);
    try {
      await api.del(`/api/calendar/events/${(value as CalendarEvent).id}`);
      toast.success("Event deleted");
      onSaved();
    } catch (e) { err(e); } finally { setBusy(false); }
  }
  const regionList = INDIAN_REGIONS.filter((r) => r.toLowerCase().includes(regionQ.trim().toLowerCase()));
  return (
      <DialogContent title={isNew ? "Add calendar event" : "Edit calendar event"} description={isNew ? "Sales, launches, subsidy changes or festivals your region teams plan around." : value.source === "reference" ? "Reference event — changing its dates marks it verified for your brand only." : undefined}>
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <Field label="Name" error={fields.name}><Input value={f.name} onChange={(e) => set("name", e.target.value)} required maxLength={120} placeholder="Festive exchange offer" /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Starts" error={fields.start}><Input type="date" value={f.start} onChange={(e) => set("start", e.target.value)} required /></Field>
            <Field label="Ends (inclusive)" error={fields.end}><Input type="date" value={f.end} min={f.start} onChange={(e) => set("end", e.target.value)} required /></Field>
          </div>
          <Field label="Kind" error={fields.kind}>
            <Select value={f.kind} onChange={(e) => set("kind", e.target.value as CalKind)}>
              {CAL_KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
            </Select>
          </Field>
          <div className="flex flex-col gap-2">
            <Label>Regions</Label>
            <label className="flex items-center gap-2 text-sm"><Checkbox checked={national} onCheckedChange={(v) => set("regions", v ? ["ALL"] : [])} /> National — all regions</label>
            {!national && (
              <>
                <Input value={regionQ} onChange={(e) => setRegionQ(e.target.value)} placeholder="Filter states" className="h-9" aria-label="Filter states" />
                <div className="grid max-h-44 grid-cols-1 gap-1 overflow-y-auto rounded-xl border p-2 scrollbar-thin sm:grid-cols-2">
                  {regionList.map((r) => (
                    <label key={r} className="flex items-center gap-2 rounded-lg px-1.5 py-1 text-sm hover:bg-muted"><Checkbox checked={f.regions.includes(r)} onCheckedChange={() => toggleRegion(r)} /> {r}</label>
                  ))}
                </div>
                <RegionChips regions={f.regions} max={8} />
              </>
            )}
            {fields.regions && <p className="text-xs font-medium text-destructive">{fields.regions}</p>}
          </div>
          <div className="grid gap-2 sm:grid-cols-3">
            <label className="flex items-center justify-between gap-2 rounded-xl border p-2.5 text-sm">Purchase occasion <Switch checked={f.purchase} onCheckedChange={(v) => set("purchase", v)} /></label>
            <label className="flex items-center justify-between gap-2 rounded-xl border p-2.5 text-sm">Dates verified <Switch checked={f.verified} onCheckedChange={(v) => set("verified", v)} /></label>
            <label className="flex items-center justify-between gap-2 rounded-xl border p-2.5 text-sm">Enabled <Switch checked={f.enabled} onCheckedChange={(v) => set("enabled", v)} /></label>
          </div>
          <Field label="Note" hint="Optional — e.g. which almanac, or what the offer is." error={fields.note}><Textarea value={f.note} onChange={(e) => set("note", e.target.value)} maxLength={300} className="min-h-16" /></Field>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
            {!isNew ? <Button type="button" variant={confirmDel ? "destructive" : "ghost"} onClick={del} loading={busy && confirmDel}><Trash2 /> {confirmDel ? "Confirm delete" : "Delete"}</Button> : <span />}
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
              <Button type="submit" loading={busy && !confirmDel} disabled={!f.name.trim() || !f.regions.length}>{isNew ? "Add event" : "Save"}</Button>
            </div>
          </div>
        </form>
      </DialogContent>
  );
}

const CSV_EXAMPLE = `name,start,end,regions,kind,purchase,note
Festive exchange offer,2026-10-01,2026-10-31,ALL,sale,yes,Up to ₹10k exchange bonus
State EV subsidy revision,2026-12-01,2026-12-01,Maharashtra,subsidy,yes,
Bonalu,2026-07-12,2026-08-02,Telangana,festival,no,`;

function ImportResultView({ r }: { r: ImportResult }) {
  return (
    <div className="flex flex-col gap-2 rounded-xl border bg-muted/40 p-3 text-sm">
      <p>
        <span className="font-semibold">{r.imported}</span> added · <span className="font-semibold">{r.updated}</span> updated
        {r.confirmed != null && <> · <span className="font-semibold">{r.confirmed}</span> reference dates confirmed</>}
        {r.skipped > 0 && <> · {r.skipped} skipped</>}
        {r.fetched != null && <span className="text-muted-foreground"> (from {r.fetched} holidays)</span>}
      </p>
      {!!r.conflicts?.length && (
        <div>
          <p className="font-semibold text-amber-700 dark:text-amber-300">Date conflicts to review</p>
          <ul className="mt-1 list-disc pl-5 text-xs">{r.conflicts.slice(0, 12).map((c, i) => <li key={i}>{c.name}: calendar says {c.ours}, Calendarific says {c.theirs}</li>)}</ul>
        </div>
      )}
      {!!r.errors.length && (
        <div>
          <p className="font-semibold text-destructive">{r.errors.length} row{r.errors.length === 1 ? "" : "s"} not imported</p>
          <ul className="mt-1 max-h-32 overflow-y-auto list-disc pl-5 text-xs scrollbar-thin">{r.errors.slice(0, 50).map((e, i) => <li key={i}>Line {e.line}: {e.message}</li>)}</ul>
        </div>
      )}
    </div>
  );
}

function CsvDialog({ open, onOpenChange, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const [csv, setCsv] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [res, setRes] = React.useState<ImportResult | null>(null);
  const close = (o: boolean) => { if (!o) setRes(null); onOpenChange(o); };
  async function onFile(file: File | undefined) {
    if (!file) return;
    if (file.size > 500_000) { toast.error("That file is over 500 KB", { description: "Split it into smaller files." }); return; }
    setCsv(await file.text());
  }
  async function run() {
    setBusy(true);
    try {
      const r = await api.post<ImportResult>("/api/calendar/import", { source: "csv", csv });
      setRes(r);
      if (r.imported || r.updated) { toast.success(`Imported ${r.imported + r.updated} events`); onDone(); }
    } catch (e) { err(e); } finally { setBusy(false); }
  }
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent wide title="Import events from CSV" description="Columns: name, start, end, regions (separate with ; or |, or ALL), kind, purchase — optional key, note, enabled, verified. Dates as YYYY-MM-DD or DD/MM/YYYY. Rows with an existing key update that event.">
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild size="sm" variant="outline">
              <label className="cursor-pointer"><FileUp /> Choose file<input type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => onFile(e.target.files?.[0])} /></label>
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setCsv(CSV_EXAMPLE)}>Paste example</Button>
          </div>
          <Textarea value={csv} onChange={(e) => setCsv(e.target.value)} placeholder={CSV_EXAMPLE} className="min-h-40 font-mono text-xs" aria-label="CSV content" />
          {res && <ImportResultView r={res} />}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => close(false)}>Close</Button>
            <Button onClick={run} loading={busy} disabled={!csv.trim()}>Import</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function CalendarificDialog({ open, onOpenChange, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const y = Number(todayIso().slice(0, 4));
  const [year, setYear] = React.useState(y);
  const [busy, setBusy] = React.useState(false);
  const [res, setRes] = React.useState<ImportResult | null>(null);
  const close = (o: boolean) => { if (!o) setRes(null); onOpenChange(o); };
  async function run() {
    setBusy(true);
    try {
      const r = await api.post<ImportResult>("/api/calendar/import", { source: "calendarific", year });
      setRes(r);
      toast.success(`Calendarific ${year}: ${r.imported} added, ${r.confirmed ?? 0} confirmed`);
      onDone();
    } catch (e) { err(e); } finally { setBusy(false); }
  }
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent title="Import holidays from Calendarific" description="Pulls India's national and state holidays for a year. Matching reference festivals are marked verified; date disagreements are listed for you to review. Purchase festivals import enabled, other holidays import disabled.">
        <div className="flex flex-col gap-3">
          <Field label="Year">
            <Select value={String(year)} onChange={(e) => setYear(Number(e.target.value))}>
              {[y - 1, y, y + 1].map((v) => <option key={v} value={v}>{v}</option>)}
            </Select>
          </Field>
          <p className="text-xs text-muted-foreground">Needs a Calendarific API key in <Link href="/settings" className="underline underline-offset-4">Settings → Credentials</Link>.</p>
          {res && <ImportResultView r={res} />}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => close(false)}>Close</Button>
            <Button onClick={run} loading={busy}><CloudDownload /> Import {year}</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ResetDialog({ open, onOpenChange, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const [busy, setBusy] = React.useState<"" | "missing" | "restore">("");
  async function run(mode: "missing" | "restore") {
    setBusy(mode);
    try {
      const r = await api.post<{ restored: number; total: number }>("/api/calendar/reset-reference", { mode });
      toast.success(mode === "restore" ? `Restored ${r.restored} reference events` : `Re-added ${r.restored} missing reference events`);
      onOpenChange(false);
      onDone();
    } catch (e) { err(e); } finally { setBusy(""); }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Restore the reference calendar" description="Your own events (custom, CSV, Calendarific) are never touched.">
        <div className="flex flex-col gap-3 text-sm">
          <div className="rounded-xl border p-3">
            <p className="font-semibold">Re-add missing only</p>
            <p className="mt-0.5 text-muted-foreground">Brings back reference events you deleted. Your edits and verifications stay.</p>
            <Button className="mt-2" size="sm" variant="secondary" loading={busy === "missing"} onClick={() => run("missing")}>Re-add missing</Button>
          </div>
          <div className="rounded-xl border border-destructive/30 p-3">
            <p className="font-semibold">Reset all reference events</p>
            <p className="mt-0.5 text-muted-foreground">Puts every reference event back to its reference dates and regions, enabled and unverified — your edits to them are lost.</p>
            <Button className="mt-2" size="sm" variant="destructive" loading={busy === "restore"} onClick={() => run("restore")}><RotateCcw /> Reset reference events</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
