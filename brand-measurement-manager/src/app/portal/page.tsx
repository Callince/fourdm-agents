"use client";
import * as React from "react";
import { ArrowRight, Download, FileSpreadsheet, FileText, LogOut, Presentation } from "lucide-react";
import { Logo } from "@/components/logo";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/form";
import { Async, EmptyState, ErrorState, LoadingBlock } from "@/components/ui/states";
import { DeltaChip } from "@/components/measure/perf/ui";
import { PARTS, val, type Group } from "@/components/measure/scorecard";
import { api, useApi, ApiClientError } from "@/lib/api";
import { dateTime } from "@/lib/utils";

// The client portal: a client of the agency signs in here (not at /login) and sees, read-only, only the brands an
// agency admin ticked for them on the Clients page. Everything here comes from /api/portal/*.
type Me = { client: { name: string; email: string }; brands: { id: string; name: string }[] };
type Period = { from: string; to: string };
type BrandView = {
  brand: { id: string; name: string };
  brief: { name: string; start_date: string | null; end_date: string | null; currency: string } | null;
  period: Period | null; compare: Period | null; groups: (Omit<Group, "error"> & { error: boolean })[];
  reports: { id: string; kind: string; filename: string; size: number; created_at: string }[];
};
const ICON: Record<string, React.ComponentType<{ className?: string }>> = { docx: FileText, pptx: Presentation, xlsx: FileSpreadsheet };
const KIND: Record<string, string> = { docx: "Word document", pptx: "PowerPoint deck", xlsx: "Excel workbook" };
const range = (p: Period | null) => (p ? `${p.from} to ${p.to}` : "");

export default function PortalPage() {
  const [me, setMe] = React.useState<Me | null | undefined>(undefined); // undefined: still asking
  const [loadErr, setLoadErr] = React.useState<ApiClientError | null>(null);
  const load = React.useCallback(() => {
    setLoadErr(null);
    api.get<Me>("/api/portal/me").then(setMe).catch((e: ApiClientError) => (e.status === 401 ? setMe(null) : setLoadErr(e)));
  }, []);
  React.useEffect(load, [load]);

  if (loadErr) return <Frame><ErrorState error={loadErr} onRetry={load} /></Frame>;
  if (me === undefined) return <Frame><LoadingBlock /></Frame>;
  if (me === null) return <Frame narrow><SignIn onDone={load} /></Frame>;
  return <Signed me={me} onOut={() => setMe(null)} />;
}

function Frame({ children, narrow }: { children: React.ReactNode; narrow?: boolean }) {
  return (
    <main className="min-h-dvh bg-background px-4 py-10">
      <div className={narrow ? "mx-auto max-w-sm" : "mx-auto max-w-5xl"}>
        <div className="mb-8"><Logo /></div>
        {children}
      </div>
    </main>
  );
}

function SignIn({ onDone }: { onDone: () => void }) {
  const [f, setF] = React.useState({ email: "", password: "" });
  const [err, setErr] = React.useState<ApiClientError | null>(null);
  const [busy, setBusy] = React.useState(false);
  const fe = err?.fields ?? {};
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await api.post("/api/portal/login", f);
      onDone();
    } catch (x) {
      setErr(x as ApiClientError);
    }
    setBusy(false);
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <div className="mb-2">
        <h1 className="font-display text-3xl font-bold tracking-tight">Client portal</h1>
        <p className="mt-1.5 text-sm text-muted-foreground">Sign in with the email and password your agency gave you to see your brands&apos; results.</p>
      </div>
      <Field label="Email" error={fe.email}>
        <Input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} autoComplete="email" aria-invalid={!!fe.email} required autoFocus />
      </Field>
      <Field label="Password" error={fe.password}>
        <Input type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete="current-password" aria-invalid={!!fe.password} required />
      </Field>
      {err && !Object.keys(fe).length && <ErrorState error={err} compact />}
      <Button type="submit" variant="brand" size="lg" loading={busy} className="mt-1">Sign in <ArrowRight /></Button>
    </form>
  );
}

function Signed({ me, onOut }: { me: Me; onOut: () => void }) {
  const [brandId, setBrandId] = React.useState(me.brands[0]?.id ?? null);
  const state = useApi<BrandView>(brandId ? `/api/portal/brand?id=${brandId}` : null);
  async function signOut() {
    await api.post("/api/portal/logout").catch(() => null);
    onOut();
  }
  return (
    <Frame>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight">Hello, {me.client.name}</h1>
          <p className="text-sm text-muted-foreground">{me.client.email}</p>
        </div>
        <Button variant="ghost" onClick={signOut}><LogOut /> Sign out</Button>
      </div>
      {me.brands.length === 0 ? (
        <EmptyState title="No brands to show yet" body="Your agency hasn't shared a brand with you yet. Ask your agency contact." />
      ) : (
        <>
          {me.brands.length > 1 && (
            <div className="mb-5 flex flex-wrap gap-2" role="tablist" aria-label="Your brands">
              {me.brands.map((b) => (
                <Button key={b.id} role="tab" aria-selected={b.id === brandId} variant={b.id === brandId ? "brand" : "secondary"} size="sm" onClick={() => setBrandId(b.id)}>{b.name}</Button>
              ))}
            </div>
          )}
          <Async state={state}>{(d) => <Brand d={d} />}</Async>
        </>
      )}
    </Frame>
  );
}

function Brand({ d }: { d: BrandView }) {
  if (!d.brief) return <EmptyState title={`${d.brand.name}: nothing measured yet`} body="Your agency hasn't set up a measurement brief for this brand yet." />;
  const cur = d.brief.currency;
  return (
    <div className="space-y-6">
      <div>
        <h2 className="font-display text-xl font-bold">{d.brand.name}</h2>
        <p className="text-sm text-muted-foreground">{d.brief.name}{d.period ? ` · ${range(d.period)}` : ""}{d.compare ? `, compared with ${range(d.compare)}` : ""}</p>
      </div>

      <Card>
        <CardHeader><CardTitle>Reports</CardTitle><CardDescription>The reports your agency has prepared for this brand.</CardDescription></CardHeader>
        <CardContent>
          {d.reports.length === 0 ? <p className="text-sm text-muted-foreground">No report has been prepared yet.</p> : (
            <ul className="divide-y">
              {d.reports.map((r) => {
                const I = ICON[r.kind] ?? FileText;
                return (
                  <li key={r.id} className="flex items-center justify-between gap-3 py-2.5">
                    <span className="flex min-w-0 items-center gap-3"><I className="size-5 shrink-0 text-muted-foreground" />
                      <span className="min-w-0"><span className="block truncate text-sm font-semibold">{r.filename}</span>
                        <span className="text-xs text-muted-foreground">{KIND[r.kind] ?? r.kind} · {dateTime(r.created_at)}</span></span></span>
                    <Button asChild size="sm" variant="secondary"><a href={`/api/portal/file?brand=${d.brand.id}&id=${r.id}`} download><Download /> Download</a></Button>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      {!d.period ? <p className="text-sm text-muted-foreground">The brief has no dates yet, so there are no figures to show.</p> : ([1, 2, 3] as const).map((p) => {
        const gs = d.groups.filter((g) => g.part === p);
        if (!gs.length) return null;
        return (
          <section key={p} className="space-y-3">
            <div><h3 className="font-display text-base font-bold">{PARTS[p].title}</h3><p className="text-xs text-muted-foreground">{PARTS[p].sub}</p></div>
            <div className="grid gap-3 lg:grid-cols-2">
              {gs.map((g) => (
                <Card key={g.key} className="overflow-hidden">
                  <CardContent className="p-0">
                    <div className="flex items-center gap-2 border-b px-4 py-3 font-display text-sm font-bold">
                      <span className="size-2.5 rounded-full" style={{ background: g.accent }} />{g.title}
                      {g.band && <Badge variant={g.band.tone === "good" ? "success" : g.band.tone === "bad" ? "danger" : "warning"}>{g.band.label}</Badge>}
                    </div>
                    {g.error ? <p className="px-4 py-4 text-sm text-muted-foreground">Not measured for this period.</p>
                      : g.tiles.length === 0 ? <p className="px-4 py-4 text-sm text-muted-foreground">{g.note || "Nothing measured for this period yet."}</p> : (
                      <dl className="grid grid-cols-2 gap-px bg-border sm:grid-cols-3">
                        {g.tiles.slice(0, 6).map((t) => (
                          <div key={t.key} className="min-w-0 bg-card px-4 py-3">
                            <dt className="line-clamp-2 text-[11px] leading-tight text-muted-foreground">{t.label}</dt>
                            <dd className="mt-1 font-display text-xl font-bold tabular">{val(t, cur)}</dd>
                            <dd className="mt-0.5">{t.delta.before != null || t.delta.change != null ? <DeltaChip d={t.delta} good={t.good} compactText /> : <span className="text-xs">&nbsp;</span>}</dd>
                          </div>
                        ))}
                      </dl>
                    )}
                  </CardContent>
                </Card>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
