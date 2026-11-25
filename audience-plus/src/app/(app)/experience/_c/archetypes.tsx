"use client";
import * as React from "react";
import { toast } from "sonner";
import { Check, RefreshCw, Shapes, TriangleAlert } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Async, EmptyState } from "@/components/ui/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/form";
import { Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { api, useApi } from "@/lib/api";
import { fmtInt } from "@/lib/utils";
import { ARCHETYPE_MIN_ARI, ARCHETYPE_MIN_SESSIONS } from "@/lib/experience";
import { PrivacyNote, canAnalyse, type Me } from "./shared";

type Cluster = {
  label: number;
  draftName: string | null;
  name: string | null;
  approvedAt: string | null;
  nSessions: number;
  convRate: number | null;
  qualifiedRate: number | null;
  eqiMedian: number | null;
  centroid: Record<string, number>;
};
type Run = {
  runId: number | null;
  runAt?: string;
  nSessions?: number;
  nClusters?: number;
  nNoise?: number;
  eps?: number | null;
  ari?: number | null;
  silhouette?: number | null;
  stable?: boolean;
  reason?: string | null;
  clusters: Cluster[];
};

const FIELD_LABEL: Record<string, string> = {
  pages: "Pages viewed",
  page_types: "Distinct page types",
  dur_s: "Session length (s)",
  max_scroll: "Deepest scroll (%)",
  key_actions: "Key interactions",
  key_reach: "Key-section reach",
  read_depth: "Read depth",
  eqi: "EQI",
  friction_types: "Distinct friction types",
};

function ClusterCard({ c, runId, canEdit, onSaved }: { c: Cluster; runId: number; canEdit: boolean; onSaved: () => void }) {
  const [name, setName] = React.useState(c.name ?? c.draftName ?? "");
  const [busy, setBusy] = React.useState(false);
  const approve = async () => {
    setBusy(true);
    try {
      await api.post("/api/experience/archetypes/approve", { runId, label: c.label, name });
      toast.success(`Archetype ${c.label} is now "${name}"`);
      onSaved();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2">
            {c.name ?? `Archetype ${c.label}`}
            {c.name ? <Badge variant="success">Approved</Badge> : c.draftName ? <Badge variant="outline">Draft</Badge> : <Badge variant="muted">Unnamed</Badge>}
          </CardTitle>
          <span className="text-xs text-muted-foreground">{fmtInt(c.nSessions)} sessions</span>
        </div>
        <CardDescription>
          Conversion {c.convRate === null ? "—" : `${(c.convRate * 100).toFixed(1)}%`} ·
          dealer-qualified {c.qualifiedRate === null ? "—" : `${(c.qualifiedRate * 100).toFixed(1)}%`} ·
          median EQI {c.eqiMedian?.toFixed(0) ?? "—"}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <Table>
          <THead><TR><TH>Average</TH><TH className="text-right">Value</TH></TR></THead>
          <TBody>
            {Object.entries(c.centroid).map(([k, v]) => (
              <TR key={k}><TD>{FIELD_LABEL[k] ?? k}</TD><TD className="text-right tabular">{v.toFixed(2)}</TD></TR>
            ))}
          </TBody>
        </Table>
        {canEdit && (
          <div className="flex items-end gap-2">
            <Field label={c.name ? "Rename" : "Approve a name"} className="flex-1">
              <Input
                value={name}
                maxLength={60}
                placeholder={c.draftName ?? "e.g. Deep readers, no enquiry"}
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
            <Button variant="outline" disabled={busy || !name.trim()} onClick={approve}><Check /> {c.name ? "Update" : "Approve"}</Button>
          </div>
        )}
        {c.draftName && !c.name && <p className="text-xs text-muted-foreground">Drafted by the model from the averages above. It appears nowhere until a person approves it.</p>}
      </CardContent>
    </Card>
  );
}

export function ArchetypesTab({ me }: { me: Me }) {
  const s = useApi<Run>("/api/experience/archetypes");
  const [busy, setBusy] = React.useState(false);

  const refit = async () => {
    setBusy(true);
    try {
      const r = await api.post<{ run: Run; naming: { drafted: number; reason: string | null } }>("/api/experience/archetypes/refit", { days: 90, includeSynthetic: true });
      toast.success(
        r.run.stable
          ? `${r.run.nClusters} clusters, stable — ${r.naming.drafted} name(s) drafted`
          : `Clustered, but held back: ${r.run.reason ?? "unstable"}`,
      );
      s.reload();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Async state={s} isEmpty={(d) => !d.runId}
      empty={
        <div className="space-y-3">
          <EmptyState icon={Shapes} title="No clustering run yet" body={`Archetypes are refit weekly once the window holds ${ARCHETYPE_MIN_SESSIONS}+ sessions.`} />
          {canAnalyse(me) && <Button variant="outline" disabled={busy} onClick={refit}><RefreshCw /> {busy ? "Clustering…" : "Cluster now"}</Button>}
        </div>
      }>
      {(d) => (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <PrivacyNote>
              Sessions are grouped by how they behaved — pages, dwell, scroll, key interactions, friction. Groups are
              behaviour, not people: nothing here identifies a visitor, and unclustered sessions are never named.
            </PrivacyNote>
            {canAnalyse(me) && <Button variant="outline" disabled={busy} onClick={refit}><RefreshCw /> {busy ? "Clustering…" : "Refit now"}</Button>}
          </div>

          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <CardTitle className="flex items-center gap-2">
                  Run {d.runId}
                  {d.stable ? <Badge variant="success">Stable</Badge> : <Badge variant="muted">Held back</Badge>}
                </CardTitle>
                <span className="text-xs text-muted-foreground">
                  {fmtInt(d.nSessions ?? 0)} sessions · {d.nClusters ?? 0} clusters · {fmtInt(d.nNoise ?? 0)} unclustered
                </span>
              </div>
              <CardDescription>
                Week-on-week agreement (Adjusted Rand Index) {d.ari === null || d.ari === undefined ? "— no previous run to compare" : <b className="tabular">{d.ari.toFixed(3)}</b>}
                {d.ari != null && <> against a gate of {ARCHETYPE_MIN_ARI}</>}. Separation (silhouette) {d.silhouette?.toFixed(3) ?? "—"}.
              </CardDescription>
            </CardHeader>
            {!d.stable && (
              <CardContent>
                <p className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-sm">
                  <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-600" />
                  <span><b>These archetypes are held back.</b> {d.reason ?? "The clustering did not pass its stability gate."} They are shown here for us, and are not offered to narratives, segments or client reads until a refit passes.</span>
                </p>
              </CardContent>
            )}
          </Card>

          {d.clusters.length === 0 ? (
            <EmptyState icon={Shapes} title="No cluster reached the support threshold" body="Every session fell into noise. That usually means the window is too short or behaviour is too uniform to separate." />
          ) : (
            <div className="grid gap-4 lg:grid-cols-2">
              {d.clusters.map((c) => <ClusterCard key={c.label} c={c} runId={d.runId!} canEdit={canAnalyse(me)} onSaved={s.reload} />)}
            </div>
          )}
        </div>
      )}
    </Async>
  );
}
