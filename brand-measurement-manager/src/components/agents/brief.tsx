"use client";
import * as React from "react";
import { CalendarRange, CircleHelp, Crosshair, HeartHandshake, Package, Swords, Tags, Users, Wallet } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { OBJECTIVES } from "@/lib/audit";
import { money } from "./parts";
import type { AgentViewProps } from "./index";
import { ink } from "@/lib/utils";

/** S0 view: the intake at a glance, the brand reading (and whether a model or the brief alone wrote it), and what the brief is missing. */
type Out = {
  intake?: { brand?: string; category?: string; geography?: string; objective_type?: string; objective?: string; window?: { start?: string | null; end?: string | null; days?: number | null }; budget?: { total?: number | null; currency?: string; text?: string };
    competitors?: { name: string; url?: string }[]; kpis_promised?: { kpi: string; target: number | null; unit?: string }[]; audit_question?: string; depth?: string };
  understanding?: { product_truth?: string; price_tier?: string; audience?: string; tension?: string; category_dynamics?: string[]; basis?: string };
  missing?: string[]; questions?: string[];
};
const strip = (s?: string) => (s ?? "").replace(/\{\{[^{}]*\}\}/g, "…");

function Tile({ icon: Icon, color, label, value, sub }: { icon: React.ComponentType<{ className?: string }>; color: string; label: string; value: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <Card className="glow-card" style={{ "--glow": color } as React.CSSProperties}>
      <CardContent className="flex items-start gap-3 p-4">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl text-white shadow-sm" style={{ background: color }}><Icon className="size-5" /></span>
        <div className="min-w-0"><p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">{label}</p><p className="truncate font-display text-lg font-bold tabular">{value}</p>{sub && <p className="text-xs text-muted-foreground">{sub}</p>}</div>
      </CardContent>
    </Card>
  );
}

export default function View({ output }: AgentViewProps) {
  const o = (output ?? {}) as Out;
  const i = o.intake, u = o.understanding;
  if (!i && !u) return null;
  const obj = OBJECTIVES.find((x) => x.key === i?.objective_type);
  const fields: [string, string | undefined, React.ComponentType<{ className?: string }>, string][] = [
    ["Product truth", u?.product_truth, Package, "var(--c1)"], ["Price tier", u?.price_tier, Tags, "var(--c4)"], ["Audience", u?.audience, Users, "var(--c3)"], ["Brand tension", u?.tension, HeartHandshake, "var(--c2)"],
  ];
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Tile icon={Crosshair} color="var(--m-brief)" label="Objective" value={obj?.label ?? "Not set"} sub={obj?.what} />
        <Tile icon={CalendarRange} color="var(--c6)" label="Measurement window" value={i?.window?.days != null ? `${i.window.days} days` : "Not set"} sub={i?.window?.start && i.window.end ? `${i.window.start} → ${i.window.end}` : "Set the dates on the brief"} />
        <Tile icon={Wallet} color="var(--c5)" label="Planned spend" value={i?.budget?.total != null ? money(i.budget.total, i.budget.currency) : "Not stated"} sub={i?.budget?.total != null ? "From the brief" : "Pacing cannot be judged without it"} />
        <Tile icon={Swords} color="var(--c7)" label="Competitors named" value={i?.competitors?.length ?? 0} sub={(i?.competitors ?? []).slice(0, 3).map((c) => c.name).join(", ") || "None named"} />
      </div>
      {u && (
        <Card>
          <CardHeader>
            <CardTitle className="flex flex-wrap items-center gap-2">Brand understanding <Badge variant={u.basis === "model" ? "info" : "muted"}>{u.basis === "model" ? "read by the model from the brief and documents" : "from the brief alone — no model step"}</Badge></CardTitle>
            <CardDescription>A light reading to judge the campaigns against. It carries no figures; the numbers come from the stages that follow.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 md:grid-cols-2">
            {fields.map(([label, text, Icon, color]) => (
              <div key={label} className="rounded-xl border p-3.5">
                <p className="ink flex items-center gap-2 text-[11px] font-bold uppercase tracking-wider" style={ink(color)}><Icon className="size-4" /> {label}</p>
                <p className="mt-1.5 text-sm">{strip(text) || "Not available"}</p>
              </div>
            ))}
            {(u.category_dynamics ?? []).length > 0 && (
              <div className="rounded-xl border p-3.5 md:col-span-2">
                <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Category dynamics</p>
                <ul className="mt-1.5 list-disc space-y-1 pl-5 text-sm">{(u.category_dynamics ?? []).map((d, k) => <li key={k}>{strip(d)}</li>)}</ul>
              </div>
            )}
          </CardContent>
        </Card>
      )}
      {((i?.kpis_promised ?? []).length > 0 || (o.missing ?? []).length > 0) && (
        <div className="grid gap-4 lg:grid-cols-2">
          {(i?.kpis_promised ?? []).length > 0 && (
            <Card>
              <CardHeader><CardTitle>KPIs promised to the client</CardTitle></CardHeader>
              <CardContent><ul className="divide-y text-sm">{(i?.kpis_promised ?? []).map((k) => <li key={k.kpi} className="flex items-center justify-between gap-3 py-2"><span>{k.kpi}</span><span className="tabular font-semibold">{k.target != null ? `${new Intl.NumberFormat("en-IN").format(k.target)}${k.unit ? ` ${k.unit}` : ""}` : "no target"}</span></li>)}</ul></CardContent>
            </Card>
          )}
          {(o.missing ?? []).length > 0 && (
            <Card className="border-amber-500/40">
              <CardHeader><CardTitle className="flex items-center gap-2"><CircleHelp className="size-4 text-amber-500" /> Missing from the brief — and what it costs the measurement</CardTitle></CardHeader>
              <CardContent><ul className="list-disc space-y-1.5 pl-5 text-sm">{(o.missing ?? []).map((m, k) => <li key={k}>{strip(m)}</li>)}</ul></CardContent>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}
