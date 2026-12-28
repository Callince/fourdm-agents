"use client";
import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { CalendarRange, Check, ChevronDown } from "lucide-react";
import { Dropdown, DropdownContent, DropdownItem, DropdownLabel, DropdownSeparator, DropdownTrigger } from "@/components/ui/dropdown";
import { Input } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { useCampaign, CampaignPicker } from "./campaign";
import { useApi } from "./api";
import { PERIOD_PRESETS, comparePeriod, daysIn, isIsoDate, presetPeriod, updatedLabel, type CompareMode, type Period, type PresetKey } from "./measure";

const fmtDay = (s: string) => new Date(`${s}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
export const periodLabel = (p: Period) => `${fmtDay(p.from)} – ${fmtDay(p.to)}`;
const STORE = "bmm.period";

/**
 * The brief and the period every measurement page works on. The period lives in the URL (?from=&to=&cmp=) so a view can
 * be shared, and the last choice is remembered for the next page. No choice = the brief's own window.
 */
export function useMeasure() {
  const c = useCampaign();
  const sp = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const [remembered, setRemembered] = React.useState<{ preset: PresetKey; from?: string; to?: string; cmp?: CompareMode } | null>(null);
  React.useEffect(() => {
    try { const raw = window.localStorage.getItem(STORE); if (raw) setRemembered(JSON.parse(raw)); } catch { /* ignore */ }
  }, []);

  const qFrom = sp.get("from"), qTo = sp.get("to"), qCmp = sp.get("cmp");
  const brief = React.useMemo(() => ({ start_date: c.campaign?.start_date ?? null, end_date: c.campaign?.end_date ?? null }), [c.campaign?.start_date, c.campaign?.end_date]);
  const fromUrl: Period | null = isIsoDate(qFrom) && isIsoDate(qTo) && qFrom <= qTo ? { from: qFrom, to: qTo } : null;
  const preset: PresetKey = fromUrl ? (PERIOD_PRESETS.find((p) => { const r = presetPeriod(p.key, brief); return r && r.from === fromUrl.from && r.to === fromUrl.to; })?.key ?? "custom") : remembered?.preset ?? "brief";
  const period: Period | null = fromUrl
    ?? (remembered?.preset === "custom" && isIsoDate(remembered.from) && isIsoDate(remembered.to) ? { from: remembered.from, to: remembered.to } : null)
    ?? presetPeriod(remembered?.preset ?? "brief", brief) ?? presetPeriod("brief", brief) ?? presetPeriod("28d", brief);
  const compareMode: CompareMode = qCmp === "yoy" || qCmp === "none" || qCmp === "prev" ? qCmp : remembered?.cmp ?? "prev";
  const compare = period ? comparePeriod(period, compareMode) : null;

  const set = React.useCallback((next: { preset: PresetKey; period?: Period | null; cmp?: CompareMode }) => {
    const p = next.period ?? presetPeriod(next.preset, brief);
    const cmp = next.cmp ?? compareMode;
    const mem = { preset: next.preset, from: p?.from, to: p?.to, cmp };
    try { window.localStorage.setItem(STORE, JSON.stringify(mem)); } catch { /* ignore */ }
    setRemembered(mem);
    const q = new URLSearchParams(sp.toString());
    if (p && next.preset !== "brief") { q.set("from", p.from); q.set("to", p.to); } else { q.delete("from"); q.delete("to"); }
    if (cmp !== "prev") q.set("cmp", cmp); else q.delete("cmp");
    router.replace(`${path}${q.toString() ? `?${q}` : ""}`, { scroll: false });
  }, [brief, compareMode, path, router, sp]);

  /** Add the brief, the period and the comparison to an API url. Null until the brief has loaded (pass straight to useApi). */
  const withP = React.useCallback((url: string): string | null => {
    if (!c.campaignId || !period) return null;
    const sep = url.includes("?") ? "&" : "?";
    return `${url}${sep}c=${c.campaignId}&from=${period.from}&to=${period.to}&cmp=${compareMode}`;
  }, [c.campaignId, period, compareMode]);

  /** Keep the brief and period when linking to another measurement page. */
  const href = React.useCallback((to: string) => {
    const q = new URLSearchParams();
    if (c.campaignId) q.set("c", c.campaignId);
    if (fromUrl) { q.set("from", fromUrl.from); q.set("to", fromUrl.to); }
    if (compareMode !== "prev") q.set("cmp", compareMode);
    return `${to}${q.toString() ? `?${q}` : ""}`;
  }, [c.campaignId, fromUrl, compareMode]);

  return { ...c, period, preset, compare, compareMode, days: period ? daysIn(period) : 0, setPeriod: set, withP, href };
}
export type MeasureState = ReturnType<typeof useMeasure>;

/** "Updated 3 min ago" — and, when the period runs to today, that today's figures are still coming in (connect/api liveRefresh). */
function Freshness({ m }: { m: MeasureState }) {
  const f = useApi<{ at: string | null; live: boolean; today: string }>("/api/measure/fresh", { poll: 60_000 });
  if (!f.data?.at) return null;
  const today = f.data.live && !!m.period && m.period.to >= f.data.today;
  return (
    <span className="text-xs text-muted-foreground" title={new Date(f.data.at).toLocaleString("en-IN")}>
      {updatedLabel(f.data.at)}{today ? " · today so far, still changing" : ""}
    </span>
  );
}

/** Brief switcher + period picker + comparison picker — put it in a PageHeader's `actions`. */
export function MeasureBar({ m, compare = true }: { m: MeasureState; compare?: boolean }) {
  const [from, setFrom] = React.useState(m.period?.from ?? "");
  const [to, setTo] = React.useState(m.period?.to ?? "");
  React.useEffect(() => { setFrom(m.period?.from ?? ""); setTo(m.period?.to ?? ""); }, [m.period?.from, m.period?.to]);
  const ok = isIsoDate(from) && isIsoDate(to) && from <= to;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <CampaignPicker campaigns={m.campaigns} campaign={m.campaign} />
      <Dropdown>
        <DropdownTrigger asChild>
          <button className="flex items-center gap-2 rounded-xl border bg-card px-3 py-2 text-left text-sm font-semibold hover:bg-muted" aria-label="Choose the period">
            <CalendarRange className="size-4 shrink-0 text-primary" />
            <span className="tabular">{m.period ? periodLabel(m.period) : "Choose dates"}</span>
            <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
          </button>
        </DropdownTrigger>
        <DropdownContent className="w-80" align="end">
          <DropdownLabel>Period</DropdownLabel>
          {PERIOD_PRESETS.filter((p) => p.key !== "custom").map((p) => {
            const r = presetPeriod(p.key, { start_date: m.campaign?.start_date ?? null, end_date: m.campaign?.end_date ?? null });
            return (
              <DropdownItem key={p.key} disabled={!r} onSelect={() => m.setPeriod({ preset: p.key })}>
                <span className="flex-1">{p.label}</span>
                {r && <span className="tabular text-[11px] text-muted-foreground">{daysIn(r)} days</span>}
                {m.preset === p.key && <Check className="text-primary" />}
              </DropdownItem>
            );
          })}
          <DropdownSeparator />
          <DropdownLabel>Custom dates</DropdownLabel>
          <div className="flex items-center gap-2 px-2 pb-2" onKeyDown={(e) => e.stopPropagation()}>
            <Input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} aria-label="From" className="h-9" />
            <Input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} aria-label="To" className="h-9" />
            <Button size="sm" disabled={!ok} onClick={() => m.setPeriod({ preset: "custom", period: { from, to } })}>Apply</Button>
          </div>
          {compare && (
            <>
              <DropdownSeparator />
              <DropdownLabel>Compare with</DropdownLabel>
              {([["prev", "The period before"], ["yoy", "Same dates last year"], ["none", "No comparison"]] as const).map(([k, label]) => (
                <DropdownItem key={k} onSelect={() => m.setPeriod({ preset: m.preset, period: m.period, cmp: k })}>
                  <span className="flex-1">{label}</span>
                  {m.compareMode === k && <Check className="text-primary" />}
                </DropdownItem>
              ))}
            </>
          )}
        </DropdownContent>
      </Dropdown>
      <Freshness m={m} />
    </div>
  );
}
