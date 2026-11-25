"use client";
import * as React from "react";
import { Pause, Play, Video } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/form";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Async, EmptyState, ErrorState, LoadingBlock } from "@/components/ui/states";
import { Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { api, useApi } from "@/lib/api";
import { ago, fmtInt } from "@/lib/utils";
import { CHANNEL_LABEL, type Channel } from "@/lib/experience";
import { PrivacyNote, canAnalyse, loadReplayer, qs, type Filters, type Me, type ReplayerCtor } from "./shared";

type Row = { sessionId: string; startedAt: string; channel: Channel; device: string; landing: string; pages: number; durationS: number; rage: number; dead: number; err: number; uturn: number; formAbandon: boolean; eqi: number; converted: boolean; synthetic: boolean; chunks: number; expiresAt: string };

const mmss = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, "0")}`;

function Player({ sessionId }: { sessionId: string }) {
  const host = React.useRef<HTMLDivElement>(null);
  const rep = React.useRef<InstanceType<ReplayerCtor> | null>(null);
  const [state, setState] = React.useState<"loading" | "ready" | "error">("loading");
  const [err, setErr] = React.useState<string | null>(null);
  const [playing, setPlaying] = React.useState(false);
  const [t, setT] = React.useState(0);
  const [total, setTotal] = React.useState(0);
  const [speed, setSpeed] = React.useState(1);

  React.useEffect(() => {
    let cancelled = false, raf = 0;
    (async () => {
      try {
        // Short-lived, per-user ticket; the server logs every viewing in the audit trail.
        const tk = await api.post<{ ticket: string }>(`/api/experience/replays/${sessionId}/ticket`);
        const [Replayer, data] = await Promise.all([loadReplayer(), api.get<{ events: unknown[] }>(`/api/experience/replays/${sessionId}/events?t=${encodeURIComponent(tk.ticket)}`)]);
        if (cancelled || !host.current) return;
        host.current.innerHTML = "";
        const r = new Replayer(data.events, { root: host.current, skipInactive: true, showWarning: false, mouseTail: { strokeStyle: "rgba(219,39,119,.6)" }, triggerFocus: false });
        rep.current = r;
        // Scale the recorded viewport to the dialog width.
        const meta = r.getMetaData();
        setTotal(meta.totalTime);
        const fit = () => {
          const w = host.current?.clientWidth ?? 800, iw = r.iframe.clientWidth || Number(r.iframe.width) || 1280;
          const s = Math.min(1, w / iw);
          r.wrapper.style.transform = `scale(${s})`;
          r.wrapper.style.transformOrigin = "top left";
          if (host.current) host.current.style.height = `${(r.iframe.clientHeight || Number(r.iframe.height) || 720) * s}px`;
        };
        setTimeout(fit, 50);
        const tick = () => { if (rep.current) setT(rep.current.getCurrentTime()); raf = requestAnimationFrame(tick); };
        raf = requestAnimationFrame(tick);
        setState("ready");
      } catch (e) {
        if (!cancelled) { setErr((e as Error).message); setState("error"); }
      }
    })();
    return () => { cancelled = true; cancelAnimationFrame(raf); rep.current?.pause(); rep.current = null; };
  }, [sessionId]);

  const toggle = () => { const r = rep.current; if (!r) return; if (playing) { r.pause(); setPlaying(false); } else { r.play(t >= total ? 0 : t); setPlaying(true); } };
  const seek = (v: number) => { const r = rep.current; if (!r) return; if (playing) r.play(v); else r.pause(v); setT(v); };

  return (
    <div className="space-y-3">
      {state === "loading" && <LoadingBlock rows={3} />}
      {state === "error" && <ErrorState error={err ?? "Could not load the recording"} />}
      <div ref={host} className="relative w-full overflow-hidden rounded-xl border bg-muted/40" style={{ minHeight: state === "ready" ? 200 : 0 }} />
      {state === "ready" && (
        <div className="flex flex-wrap items-center gap-3">
          <Button size="sm" onClick={toggle} aria-label={playing ? "Pause" : "Play"}>{playing ? <Pause /> : <Play />}{playing ? "Pause" : "Play"}</Button>
          <input type="range" min={0} max={total} value={Math.min(t, total)} onChange={(e) => seek(Number(e.target.value))} className="min-w-40 flex-1 accent-[var(--m-audience)]" aria-label="Seek" />
          <span className="tabular text-xs text-muted-foreground">{mmss(t)} / {mmss(total)}</span>
          <Select value={speed} onChange={(e) => { const s = Number(e.target.value); setSpeed(s); rep.current?.setConfig({ speed: s }); }} className="w-24" aria-label="Speed">
            {[1, 2, 4, 8].map((s) => <option key={s} value={s}>{s}×</option>)}
          </Select>
        </div>
      )}
      <PrivacyNote>Everything typed is masked in the visitor&apos;s browser, and emails and phone numbers are scrubbed again on arrival. This viewing is recorded in the audit log.</PrivacyNote>
    </div>
  );
}

export function ReplaysTab({ filters, me }: { filters: Filters; me: Me }) {
  const [friction, setFriction] = React.useState("");
  const s = useApi<{ sessions: Row[] }>(`/api/experience/replays?${qs(filters, friction ? { friction } : {})}`);
  const [open, setOpen] = React.useState<Row | null>(null);
  if (!canAnalyse(me)) return <EmptyState icon={Video} title="Recordings need the analyst role" body="Ask a brand admin for analyst access. Every viewing is logged." />;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Select value={friction} onChange={(e) => setFriction(e.target.value)} className="w-52" aria-label="Friction filter">
          <option value="">All recorded sessions</option>
          <option value="rage">With rage clicks</option>
          <option value="dead">With dead clicks</option>
          <option value="err">With error clicks</option>
          <option value="uturn">With U-turns</option>
          <option value="fab">With form abandon</option>
        </Select>
        <p className="text-xs text-muted-foreground">Sorted by friction first. Recordings expire automatically (30 days by default).</p>
      </div>
      <Async state={s} isEmpty={(d) => d.sessions.length === 0} empty={<EmptyState icon={Video} title="No recordings in this window" body="Recordings come from a sample of visitors who granted analytics and experience consent. Set the sample rate in Settings; synthetic demo data never includes recordings." />}>
        {(d) => (
          <Table>
            <THead><TR><TH>When</TH><TH>Cohort</TH><TH>Device</TH><TH>Landing</TH><TH className="text-right">Pages</TH><TH className="text-right">Length</TH><TH>Signals</TH><TH className="text-right">EQI</TH><TH /></TR></THead>
            <TBody>
              {d.sessions.map((r) => (
                <TR key={r.sessionId}>
                  <TD className="whitespace-nowrap text-xs">{ago(r.startedAt)}</TD>
                  <TD>{CHANNEL_LABEL[r.channel]}</TD>
                  <TD className="capitalize">{r.device}</TD>
                  <TD className="max-w-[180px] truncate font-mono text-xs">{r.landing}</TD>
                  <TD className="text-right tabular">{fmtInt(r.pages)}</TD>
                  <TD className="text-right tabular">{mmss(r.durationS * 1000)}</TD>
                  <TD className="space-x-1 whitespace-nowrap">
                    {r.rage > 0 && <Badge variant="danger">rage {r.rage}</Badge>}
                    {r.dead > 0 && <Badge variant="warning">dead {r.dead}</Badge>}
                    {r.err > 0 && <Badge variant="danger">error</Badge>}
                    {r.uturn > 0 && <Badge variant="info">U-turn</Badge>}
                    {r.formAbandon && <Badge variant="muted">form left</Badge>}
                    {r.converted && <Badge variant="success">converted</Badge>}
                  </TD>
                  <TD className="text-right tabular">{r.eqi.toFixed(0)}</TD>
                  <TD><Button size="sm" variant="outline" onClick={() => setOpen(r)}><Play /> Watch</Button></TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Async>
      <Dialog open={!!open} onOpenChange={(o) => !o && setOpen(null)}>
        {open && (
          <DialogContent wide title="Session recording" description={`${CHANNEL_LABEL[open.channel]} · ${open.device} · landed on ${open.landing}`}>
            <Player sessionId={open.sessionId} />
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
