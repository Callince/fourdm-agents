"use client";
import { Boxes, Coins, Link2, Tags } from "lucide-react";
import type { AgentViewProps } from "./index";
import { Badge } from "@/components/ui/badge";
import { BarList, Donut } from "@/components/ui/charts";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { compact, money } from "@/lib/utils";
import { PlatformDot, StageTag, Tile, platformLabel } from "@/app/(app)/campaigns/parts";

/** S4 · what the canonical layer holds: how the names were read, currency alignment, and the GA4 tie. */
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? (v as Record<string, unknown>[]) : []);
const num = (v: unknown): number | null => (typeof v === "number" && isFinite(v) ? v : null);
const share = (v: unknown) => (num(v) == null ? "—" : `${(num(v)! * 100).toFixed(num(v)! >= 0.995 ? 0 : 1)}%`);
const METHOD: Record<string, string> = { convention: "Naming convention", rules: "Word rules", settings: "Platform settings", model: "Model" };

export default function View({ output }: AgentViewProps) {
  const o = rec(output);
  if (!o.entities) return null;
  const e = rec(o.entities), parse = rec(o.parse), ga4 = rec(o.ga4_match), cur = rec(o.currency), totals = rec(o.totals);
  const currency = String(cur.audit ?? "INR");
  const by = rec(parse.by_method), platforms = arr(o.platforms), campaigns = arr(o.campaigns), unsure = arr(parse.unsure), converted = arr(cur.converted), match = rec(ga4.by_match);
  const classified = num(parse.classified_spend_share);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label="Entities" value={compact(num(e.campaigns) ?? 0)} sub={`${compact(num(e.adsets) ?? 0)} ad sets · ${compact(num(e.ads) ?? 0)} ads`} icon={Boxes} color="var(--c1)" />
        <Tile label="Spend with a funnel stage" value={share(classified)} sub={classified != null && classified < 0.9 ? "under the 90% gate" : "gate: 90%"} icon={Tags} color={classified != null && classified < 0.9 ? "var(--c7)" : "var(--c5)"} />
        <Tile label="Spend GA4 can see" value={share(ga4.matched_spend_share)} sub="campaigns tied to sessions" icon={Link2} color="var(--c3)" />
        <Tile label="Spend in the window" value={money(num(totals.spend), currency, true)} sub={`${compact(num(totals.results) ?? 0)} ${String(totals.result_name ?? "results")}`} icon={Coins} color="var(--c4)" />
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="rounded-2xl border p-4">
          <p className="mb-3 font-display text-sm font-semibold">How the names were read</p>
          <BarList items={Object.keys(METHOD).map((k) => ({ label: METHOD[k], value: num(by[k]) ?? 0 })).concat(unsure.length ? [{ label: "Not classified", value: unsure.length }] : [])} color="var(--c1)" />
        </div>
        <div className="rounded-2xl border p-4">
          <p className="mb-1 font-display text-sm font-semibold">Spend by platform</p>
          {platforms.length ? <Donut data={platforms.map((p) => ({ label: platformLabel(String(p.platform)), value: num(p.spend) ?? 0 }))} height={180} /> : <p className="py-8 text-center text-sm text-muted-foreground">No spend in the window</p>}
        </div>
        <div className="rounded-2xl border p-4">
          <p className="mb-3 font-display text-sm font-semibold">GA4 tied to campaigns, by how</p>
          {Object.keys(match).length ? <BarList items={Object.entries(match).map(([k, v]) => ({ label: k, value: Math.round((num(v) ?? 0) * 1000) / 10 }))} unit="%" color="var(--c3)" /> : <p className="py-8 text-center text-sm text-muted-foreground">GA4 holds no paid sessions for this period</p>}
          <p className="mt-3 text-xs text-muted-foreground">{converted.length ? converted.map((x) => `${String(x.from)} converted at ${num(x.rate)?.toFixed(4)} — ${String(x.basis)}`).join("; ") : `One currency: ${currency}. Nothing converted.`}</p>
        </div>
      </div>
      {campaigns.length > 0 && (
        <div className="overflow-x-auto rounded-2xl border">
          <Table>
            <THead><TR><TH>Campaign</TH><TH>Funnel stage</TH><TH>Audience</TH><TH>Geography</TH><TH>Read by</TH><TH>GA4</TH><TH className="text-right">Spend</TH></TR></THead>
            <TBody>
              {campaigns.slice(0, 40).map((c) => (
                <TR key={String(c.entity_key)}>
                  <TD className="max-w-[20rem]"><p className="truncate font-medium" title={String(c.campaign)}>{String(c.campaign)}</p><PlatformDot platform={String(c.platform)} /></TD>
                  <TD><StageTag stage={String(c.funnel_stage ?? "")} /></TD>
                  <TD className="text-sm">{String(c.audience_type || "—")}</TD>
                  <TD className="text-sm">{String(c.geo || "—")}</TD>
                  <TD><Badge variant={c.parse_method === "model" ? "info" : "outline"}>{METHOD[String(c.parse_method)] ?? String(c.parse_method || "—")}</Badge></TD>
                  <TD><Badge variant={c.ga4_match === "unmatched" ? "warning" : "success"}>{String(c.ga4_match ?? "—")}</Badge></TD>
                  <TD className="text-right tabular">{money(num(c.spend), currency, true)}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </div>
      )}
    </div>
  );
}
