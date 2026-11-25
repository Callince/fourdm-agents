"use client";
import * as React from "react";
import { Eye } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Field, Select } from "@/components/ui/form";
import { Async, EmptyState } from "@/components/ui/states";
import { Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { useApi } from "@/lib/api";
import { fmtInt } from "@/lib/utils";
import { ZONE_LABEL, ZONE_READ, ZONE_REACH, type AttentionZone } from "@/lib/experience";
import { Gate, qs, type Filters } from "./shared";

type Section = { section: string; sessions: number; reached: number; reach: number | null; readDepth: number | null; words: number; zone: AttentionZone | null; isKey: boolean; enough: boolean };
const ZONE_VARIANT: Record<AttentionZone, "success" | "warning" | "info" | "muted"> = { seen_read: "success", seen_skipped: "warning", missed_read: "info", missed: "muted" };

/** Reach (x) × read depth (y), one dot per section — the four zones of spec §5.2. */
function ZonePlot({ rows }: { rows: Section[] }) {
  const W = 320, H = 220, P = 28;
  const pts = rows.filter((r) => r.reach != null && r.readDepth != null);
  const x = (v: number) => P + v * (W - 2 * P), y = (v: number) => H - P - (Math.min(1.5, v) / 1.5) * (H - 2 * P);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full max-w-md" role="img" aria-label="Sections by reach and read depth">
      <rect x={x(ZONE_REACH)} y={P} width={x(1) - x(ZONE_REACH)} height={y(ZONE_READ) - P} className="fill-emerald-500/10" />
      <rect x={x(ZONE_REACH)} y={y(ZONE_READ)} width={x(1) - x(ZONE_REACH)} height={H - P - y(ZONE_READ)} className="fill-amber-500/10" />
      <line x1={x(ZONE_REACH)} x2={x(ZONE_REACH)} y1={P} y2={H - P} className="stroke-border" strokeDasharray="3 3" />
      <line x1={P} x2={W - P} y1={y(ZONE_READ)} y2={y(ZONE_READ)} className="stroke-border" strokeDasharray="3 3" />
      <line x1={P} x2={W - P} y1={H - P} y2={H - P} className="stroke-muted-foreground/40" />
      <line x1={P} x2={P} y1={P} y2={H - P} className="stroke-muted-foreground/40" />
      <text x={W - P} y={H - 8} textAnchor="end" className="fill-muted-foreground text-[10px]">reach →</text>
      <text x={6} y={P - 10} className="fill-muted-foreground text-[10px]">read depth ↑</text>
      {pts.map((r, i) => {
        // Nearby dots: stagger labels so they never print over each other.
        const crowd = pts.slice(0, i).filter((o) => Math.abs(x(o.reach!) - x(r.reach!)) < 60 && Math.abs(y(o.readDepth!) - y(r.readDepth!)) < 12).length;
        const ly = y(r.readDepth!) + 3 + crowd * 12;
        return (
          <g key={r.section}>
            <circle cx={x(r.reach!)} cy={y(r.readDepth!)} r={r.isKey ? 6 : 4.5} className={r.isKey ? "fill-[var(--m-audience)]" : "fill-muted-foreground"} />
            {crowd > 0 && <line x1={x(r.reach!) + 4} y1={y(r.readDepth!)} x2={x(r.reach!) + 7} y2={ly - 3} className="stroke-muted-foreground/50" />}
            <text x={x(r.reach!) + 8} y={ly} className="fill-foreground text-[10px]">{r.section}</text>
          </g>
        );
      })}
    </svg>
  );
}

export function AttentionTab({ filters, initialPath }: { filters: Filters; initialPath: string | null }) {
  const list = useApi<{ pages: { path_t: string; views: number }[] }>(`/api/experience/pages/list?${qs(filters)}`);
  const [picked, setPath] = React.useState<string | null>(initialPath);
  const path = picked ?? list.data?.pages[0]?.path_t ?? null;
  const s = useApi<{ sessions: number; sections: Section[] }>(path ? `/api/experience/attention?${qs(filters, { path })}` : null);
  return (
    <Async state={list} isEmpty={(d) => d.pages.length === 0} empty={<EmptyState icon={Eye} title="No pages yet" body="Attention needs sections tagged with data-ap-section on the site." />}>
      {(d) => (
        <div className="space-y-4">
          <Field label="Page" className="max-w-md">
            <Select value={path ?? ""} onChange={(e) => setPath(e.target.value)}>
              {d.pages.map((p) => <option key={p.path_t} value={p.path_t}>{p.path_t} · {fmtInt(p.views)} views</option>)}
            </Select>
          </Field>
          <Async state={s} isEmpty={(a) => a.sections.length === 0} empty={
            <EmptyState icon={Eye} title="No tagged sections on this page" body={<>Add <code className="rounded bg-muted px-1">data-ap-section=&quot;pricing&quot;</code> to the page&apos;s main blocks (pricing, EMI, dealer, specs). Reach and read time start from the next visit.</>} />
          }>
            {(a) => (
              <div className="grid gap-4 lg:grid-cols-[1fr_1.3fr]">
                <Card>
                  <CardHeader><CardTitle>Seen vs read</CardTitle><CardDescription>{fmtInt(a.sessions)} sessions. Dots in the amber zone are seen but skipped: the first fixes.</CardDescription></CardHeader>
                  <CardContent>{a.sessions >= 385 ? <ZonePlot rows={a.sections} /> : <p className="text-sm text-muted-foreground"><Gate n={a.sessions} /> Rates appear at 385 sessions.</p>}</CardContent>
                </Card>
                <Card>
                  <CardHeader><CardTitle>Sections</CardTitle><CardDescription>Reach: share of sessions where ≥50% of the section was on screen. Read depth: median time on screen ÷ time to read it at 200 words a minute (capped at 1.5).</CardDescription></CardHeader>
                  <CardContent>
                    <Table>
                      <THead><TR><TH>Section</TH><TH className="text-right">Words</TH><TH className="text-right">Reach</TH><TH className="text-right">Read depth</TH><TH>Zone</TH></TR></THead>
                      <TBody>
                        {a.sections.map((r) => (
                          <TR key={r.section}>
                            <TD className="font-mono text-xs">{r.section}{r.isKey && <Badge variant="info" className="ml-2">key</Badge>}</TD>
                            <TD className="text-right tabular">{fmtInt(r.words)}</TD>
                            <TD className="text-right tabular">{r.reach == null ? <Gate n={r.sessions} /> : `${(r.reach * 100).toFixed(0)}%`}</TD>
                            <TD className="text-right tabular">{r.readDepth == null ? "—" : r.readDepth.toFixed(2)}</TD>
                            <TD>{r.zone ? <Badge variant={ZONE_VARIANT[r.zone]}>{ZONE_LABEL[r.zone]}</Badge> : "—"}</TD>
                          </TR>
                        ))}
                      </TBody>
                    </Table>
                  </CardContent>
                </Card>
              </div>
            )}
          </Async>
        </div>
      )}
    </Async>
  );
}
