"use client";
import * as React from "react";
import { Plus, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/form";
import { api, type ApiClientError } from "@/lib/api";
import { useCanEdit } from "@/components/shell/app-shell";
import type { MeasureState } from "@/lib/period";
import type { SeoAchievements, WorkRead } from "./types";
import { ACCENT, Change, NotMeasured, Section, day, int, pathOf, pos } from "./ui";

const STATUS: Record<WorkRead["status"], { label: string; variant: "success" | "muted" | "warning" | "info" }> = {
  read: { label: "before and after", variant: "success" }, too_little: { label: "too little data", variant: "muted" }, too_recent: { label: "too recent", variant: "info" },
  no_page: { label: "site-wide", variant: "muted" }, no_date: { label: "no date", variant: "warning" }, no_read: { label: "no read", variant: "muted" },
};
const KIND: Record<string, string> = { clicks: "var(--c1)", record: "var(--c2)", page_one: "var(--c3)", top3: "var(--c2)", keywords: "var(--c5)", ai: "var(--c6)", authority: "var(--c7)" };

/** Work shipped, lined up against what followed; the dated milestones; and a form to log work. */
export function WorkTab({ a, m, onChanged }: { a: SeoAchievements; m: MeasureState; onChanged: () => void }) {
  const AT = a.attribution, MS = a.milestones;
  const canEdit = useCanEdit();
  const [form, setForm] = React.useState({ title: "", done_on: "", page: "", workstream: "" });
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  const url = `/api/measure/seo/worklog?c=${m.campaignId}`;
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true); setErr(null);
    try { await fn(); onChanged(); } catch (e) { const x = e as ApiClientError; setErr([x.message, x.hint].filter(Boolean).join(" ")); } finally { setBusy(false); }
  };
  const add = () => act(async () => {
    await api.post(url, { title: form.title, done_on: form.done_on || null, page: form.page || null, workstream: form.workstream || null });
    setForm({ title: "", done_on: "", page: "", workstream: "" });
  });
  return (
    <div className="space-y-5">
      <Section title="Work shipped → what followed" description={<>Each item is lined up against its page's clicks in the four weeks before and after. Minimum for a read: {AT.minimum}.</>}>
        {AT.items.length === 0 ? <NotMeasured>{AT.gaps[0] ?? "No shipped work is logged."}</NotMeasured> : (
          <ul className="divide-y">{AT.items.map((i) => (
            <li key={`${i.id}-${i.title}`} className="flex flex-col gap-1.5 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-start sm:gap-4">
              <span className="w-20 shrink-0 text-xs font-semibold tabular text-muted-foreground">{i.done_on ? day(i.done_on, false) : "no date"}</span>
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 text-sm font-medium">{i.title}<Badge variant={STATUS[i.status].variant}>{STATUS[i.status].label}</Badge>{i.workstream && <Badge variant="outline">{i.workstream}</Badge>}</p>
                {i.page && <p className="truncate text-xs text-muted-foreground" title={i.page}>{pathOf(i.page)}</p>}
                <p className="mt-1 text-sm text-muted-foreground">{i.sentence}</p>
                {i.status === "read" && i.clicks && (
                  <p className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-muted-foreground tabular">
                    <span>Page clicks {int(i.clicks.before)} → {int(i.clicks.now)} <Change d={i.clicks} /></span>
                    {i.site && <span>Rest of the site <Change d={i.site} good="none" /></span>}
                    {i.position?.now != null && i.position.before != null && <span>Average position {pos(Math.round(i.position.before * 10) / 10)} → {pos(Math.round(i.position.now * 10) / 10)}</span>}
                    {i.prepost?.significant != null && <span>{i.prepost.significant ? "beyond what the rest of the site explains" : "within what the rest of the site explains"}</span>}
                  </p>
                )}
              </div>
              {canEdit && typeof i.id === "number" && <Button variant="ghost" size="icon" aria-label={`Remove “${i.title}”`} disabled={busy} onClick={() => act(() => api.del(`${url}&id=${i.id}`))}><Trash2 className="size-4" /></Button>}
            </li>
          ))}</ul>
        )}
        <p className="mt-3 text-xs text-muted-foreground">A rise after a change is a timing match, not proof of cause: the rest of the site is shown beside it for that reason.</p>
      </Section>

      {canEdit && <Section title="Log shipped work" description="Add what went live and when. Import the SEO Campaign Manager's work plan from the Keywords tab.">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_2fr_1fr_auto] lg:items-end">
          <Field label="What shipped"><Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="Rewrote the price page" /></Field>
          <Field label="Date"><Input type="date" value={form.done_on} max={a.period.to} onChange={(e) => setForm({ ...form, done_on: e.target.value })} /></Field>
          <Field label="Page (optional)"><Input value={form.page} onChange={(e) => setForm({ ...form, page: e.target.value })} placeholder="/price" /></Field>
          <Field label="Workstream"><Input value={form.workstream} onChange={(e) => setForm({ ...form, workstream: e.target.value })} placeholder="content" /></Field>
          <Button onClick={add} disabled={busy || !form.title.trim()}><Plus className="size-4" /> Add</Button>
        </div>
        {err && <p role="alert" className="mt-2 text-sm text-rose-600 dark:text-rose-400">{err}</p>}
      </Section>}

      <Section title="Milestones" description="A dated timeline of firsts, records and thresholds. Nothing is listed unless the stored data shows it.">
        {MS.items.length === 0 ? <NotMeasured>{MS.gaps[0] ?? "No milestone fell inside this period."}</NotMeasured> : (
          <ol className="relative space-y-4 border-l pl-5">{MS.items.map((x) => (
            <li key={x.date + x.title} className="relative">
              <span className="absolute -left-[1.6rem] top-1 size-3 rounded-full ring-4 ring-card" style={{ background: KIND[x.kind] ?? ACCENT }} />
              <p className="text-xs font-semibold tabular text-muted-foreground">{day(x.date)}</p>
              <p className="text-sm font-medium">{x.title}</p>
              <p className="text-xs text-muted-foreground">{x.detail}</p>
            </li>
          ))}</ol>
        )}
      </Section>
    </div>
  );
}
