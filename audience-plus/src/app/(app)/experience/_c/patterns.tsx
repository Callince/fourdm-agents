"use client";
import * as React from "react";
import { toast } from "sonner";
import { Lightbulb, Sparkles } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Async, EmptyState } from "@/components/ui/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { api, useApi } from "@/lib/api";
import { fmtInt } from "@/lib/utils";
import { MIN_PATTERN_SESSIONS } from "@/lib/experience";
import { PrivacyNote, canAnalyse, qs, type Filters, type Me } from "./shared";

type Link = { tab: string; path?: string; archetype?: number };
type Pattern = { key: string; kind: string; label: string; sessions: number; detail: Record<string, string | number | null>; link: Link };
type S = {
  days: number;
  patterns: Pattern[];
  claims: { text: string; keys: string[] }[];
  narrative: string | null;
  model: string | null;
  generatedAt: string | null;
  note: string | null;
  dropped: number;
};

const KIND_LABEL: Record<string, string> = { friction: "Friction", attention: "Attention", journey: "Journey", archetype: "Archetype" };

export function PatternsTab({ filters, me, onOpen }: { filters: Filters; me: Me; onOpen: (l: Link) => void }) {
  const s = useApi<S>(`/api/experience/patterns?${qs(filters)}`);
  const [busy, setBusy] = React.useState(false);

  const generate = async () => {
    setBusy(true);
    try {
      const r = await api.post<S>("/api/experience/patterns", { days: filters.days, channel: filters.channel, device: filters.device });
      toast.success(r.claims.length ? `${r.claims.length} claim(s) from ${r.patterns.length} patterns` : r.note ?? "No claims survived validation");
      s.reload();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Async state={s}>
      {(d) => {
        const byKey = new Map(d.patterns.map((p) => [p.key, p]));
        return (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <PrivacyNote>
                The model reads only the aggregates below — counts, rates, section names and path templates. It never sees an
                event, a recording or a session. Any claim citing evidence we did not supply is discarded rather than shown.
              </PrivacyNote>
              {canAnalyse(me) && <Button variant="outline" disabled={busy} onClick={generate}><Sparkles /> {busy ? "Reading patterns…" : d.generatedAt ? "Regenerate" : "Generate summary"}</Button>}
            </div>

            {d.note && <p className="rounded-xl border border-border bg-muted/40 p-3 text-sm">{d.note}</p>}

            {d.narrative && (
              <Card>
                <CardHeader>
                  <CardTitle>What the behaviour says</CardTitle>
                  <CardDescription>
                    {d.model ? `Drafted by ${d.model}` : "Drafted"}{d.generatedAt ? ` · ${new Date(d.generatedAt).toLocaleString("en-IN")}` : ""}
                    {d.dropped > 0 && ` · ${d.dropped} claim(s) dropped for unsupported evidence`}
                  </CardDescription>
                </CardHeader>
                <CardContent><p className="text-sm leading-relaxed">{d.narrative}</p></CardContent>
              </Card>
            )}

            {d.claims.length > 0 && (
              <Card>
                <CardHeader>
                  <CardTitle>Claims, with their evidence</CardTitle>
                  <CardDescription>Each claim links to the view holding the sessions behind it. A pattern needs {MIN_PATTERN_SESSIONS}+ sessions before it can be written about at all.</CardDescription>
                </CardHeader>
                <CardContent>
                  <ul className="space-y-3">
                    {d.claims.map((c, i) => (
                      <li key={i} className="border-b border-border pb-3 last:border-0 last:pb-0">
                        <p className="text-sm">{c.text}</p>
                        <div className="mt-1.5 flex flex-wrap gap-1.5">
                          {c.keys.map((k) => {
                            const p = byKey.get(k);
                            if (!p) return null;
                            return (
                              <button key={k} type="button" onClick={() => onOpen(p.link)} className="rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground hover:bg-muted">
                                {p.label} · {fmtInt(p.sessions)} sessions
                              </button>
                            );
                          })}
                        </div>
                      </li>
                    ))}
                  </ul>
                </CardContent>
              </Card>
            )}

            {d.patterns.length === 0 ? (
              <EmptyState icon={Lightbulb} title="No pattern has enough support yet" body={`A pattern needs ${MIN_PATTERN_SESSIONS}+ sessions before it is offered as evidence.`} />
            ) : (
              <Card>
                <CardHeader>
                  <CardTitle>Patterns found in the last {d.days} days</CardTitle>
                  <CardDescription>Computed here, not by the model. These are the only things a summary is allowed to draw on.</CardDescription>
                </CardHeader>
                <CardContent>
                  <div className="grid gap-3 md:grid-cols-2">
                    {d.patterns.map((p) => (
                      <button key={p.key} type="button" onClick={() => onOpen(p.link)} className="rounded-2xl border border-border p-3 text-left hover:bg-muted/50">
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-sm font-medium">{p.label}</span>
                          <Badge variant="muted">{KIND_LABEL[p.kind] ?? p.kind}</Badge>
                        </div>
                        <p className="mt-1 text-xs text-muted-foreground">{fmtInt(p.sessions)} sessions</p>
                        <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
                          {Object.entries(p.detail).filter(([, v]) => v !== null).slice(0, 6).map(([k, v]) => (
                            <React.Fragment key={k}>
                              <dt className="text-muted-foreground">{k.replace(/_/g, " ")}</dt>
                              <dd className="tabular text-right">{String(v)}</dd>
                            </React.Fragment>
                          ))}
                        </dl>
                      </button>
                    ))}
                  </div>
                </CardContent>
              </Card>
            )}
          </div>
        );
      }}
    </Async>
  );
}
