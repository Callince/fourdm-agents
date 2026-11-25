"use client";
import * as React from "react";
import { Flame, Layers, MousePointerClick } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Field, Select } from "@/components/ui/form";
import { Async, EmptyState, ErrorState, LoadingBlock } from "@/components/ui/states";
import { BarList } from "@/components/ui/charts";
import { api, useApi } from "@/lib/api";
import { fmtInt } from "@/lib/utils";
import { MIN_HEATMAP_CLICKS } from "@/lib/experience";
import { PrivacyNote, canAnalyse, loadReplayer, qs, type Filters, type Me } from "./shared";

type Kind = "click" | "rage" | "dead" | "move" | "scroll";
type Heat = {
  kind: Kind; path_t: string; bp: string; total: number; enough: boolean; threshold: number; includesAnonymous: boolean;
  elements: { selector: string; label: string | null; n: number; points: { x: number; y: number; n: number }[] }[];
  move: { c: number; r: number; n: number }[];
  scroll: { depth: number; reach: number }[];
};
type PageItem = { path_t: string; views: number; desktop: number; tablet: number; mobile: number };

const VW: Record<string, number> = { mobile: 390, tablet: 820, desktop: 1440 };
const MAX_H = 9000;
const RES = 0.5; // the heat canvas is drawn at half resolution and scaled up

/** Classic heatmap: accumulate alpha, then colour by intensity (blue → green → yellow → red). */
function paint(canvas: HTMLCanvasElement, w: number, h: number, pts: { x: number; y: number; n: number }[]) {
  const cw = Math.max(1, Math.round(w * RES)), ch = Math.max(1, Math.round(h * RES));
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, cw, ch);
  if (!pts.length) return;
  const max = Math.max(...pts.map((p) => p.n));
  const r = 22 * RES * 1.6;
  for (const p of pts) {
    const g = ctx.createRadialGradient(p.x * RES, p.y * RES, 0, p.x * RES, p.y * RES, r);
    const a = Math.max(0.08, Math.min(1, p.n / max));
    g.addColorStop(0, `rgba(0,0,0,${a})`);
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(p.x * RES - r, p.y * RES - r, r * 2, r * 2);
  }
  const img = ctx.getImageData(0, 0, cw, ch);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3] / 255;
    if (!a) continue;
    const t = Math.min(1, a * 1.4);
    // 0 → blue, 0.33 → green, 0.66 → yellow, 1 → red
    const rr = t < 0.5 ? 0 : t < 0.75 ? (t - 0.5) * 4 * 255 : 255;
    const gg = t < 0.33 ? t * 3 * 255 : t < 0.75 ? 255 : (1 - t) * 4 * 255;
    const bb = t < 0.33 ? 255 : t < 0.5 ? (0.5 - t) * 6 * 255 : 0;
    d[i] = rr; d[i + 1] = gg; d[i + 2] = bb; d[i + 3] = Math.min(220, 60 + a * 200);
  }
  ctx.putImageData(img, 0, 0);
}

function paintScroll(canvas: HTMLCanvasElement, w: number, h: number, bands: { depth: number; reach: number }[]) {
  const cw = Math.round(w * RES), ch = Math.round(h * RES);
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  for (let i = 0; i < bands.length - 1; i++) {
    const y0 = (bands[i].depth / 100) * ch, y1 = (bands[i + 1].depth / 100) * ch;
    const t = bands[i].reach; // 1 = everyone saw it
    ctx.fillStyle = `hsla(${Math.round(t * 220)}, 85%, 50%, 0.35)`;
    ctx.fillRect(0, y0, cw, y1 - y0 + 1);
  }
  ctx.font = `${Math.round(13 * RES * 2)}px system-ui, sans-serif`;
  for (const mark of [0.75, 0.5, 0.25]) {
    const b = bands.find((x) => x.reach <= mark);
    if (!b) continue;
    const y = (b.depth / 100) * ch;
    ctx.fillStyle = "rgba(0,0,0,0.75)";
    ctx.fillRect(0, y - 1, cw, 2);
    ctx.fillRect(8, y + 4, 150 * RES * 2, 22 * RES * 2);
    ctx.fillStyle = "#fff";
    ctx.fillText(`${Math.round(mark * 100)}% reach here`, 14, y + 4 + 15 * RES * 2);
  }
}

type Backdrop = { doc: Document; frame: HTMLIFrameElement } | null;
const VH: Record<string, number> = { mobile: 780, tablet: 1100, desktop: 900 };

/**
 * The backdrop keeps the device's real viewport (so vh-sized sections lay out as visitors saw them)
 * and scrolls inside the frame; the heat layer is painted once for the whole page and the slice under
 * the frame's scroll position is drawn above it. The frame runs with scripts disabled and pointer events off for links:
 * looking at a heatmap can never track the analyst or navigate the page.
 */
function Viewer({ me, path, bp, heat }: { me: Me; path: string; bp: string; heat: Heat }) {
  const outer = React.useRef<HTMLDivElement>(null);
  const host = React.useRef<HTMLDivElement>(null);
  const [width, setWidth] = React.useState(800);
  const [backdrop, setBackdrop] = React.useState<Backdrop>(null);
  const [status, setStatus] = React.useState<"loading" | "ready" | "none" | "error">("loading");
  const [err, setErr] = React.useState<string | null>(null);
  const vw = VW[bp] ?? 1440, vh = VH[bp] ?? 900;
  const isDemo = !!me.tenant?.is_demo;

  React.useEffect(() => {
    if (!outer.current) return;
    const ro = new ResizeObserver((es) => setWidth(es[0].contentRect.width));
    ro.observe(outer.current);
    return () => ro.disconnect();
  }, []);

  React.useEffect(() => {
    let cancelled = false;
    const el = host.current;
    if (!el) return;
    const ready = (frame: HTMLIFrameElement) => {
      const doc = frame.contentDocument;
      if (cancelled) return;
      if (!doc?.body) { setStatus("none"); return; }
      const st = doc.createElement("style");
      st.textContent = "a,button,input,select,textarea,label,summary{pointer-events:none!important}html,body{overflow:auto!important}";
      doc.head?.appendChild(st);
      setBackdrop({ doc, frame });
      setStatus("ready");
    };
    if (isDemo && me.tenant) {
      const f = document.createElement("iframe");
      f.setAttribute("sandbox", "allow-same-origin");
      f.setAttribute("title", `Page preview: ${path}`);
      f.style.cssText = `width:${vw}px;height:${vh}px;border:0;display:block;background:#fff`;
      f.src = `/demo/${me.tenant.slug}${path === "/" ? "" : path}`;
      f.onload = () => setTimeout(() => ready(f), 250);
      el.appendChild(f);
    } else {
      api.get<{ snapshot: { events: unknown[] } | null }>(`/api/experience/snapshot?${new URLSearchParams({ path, bp })}`)
        .then(async (r) => {
          if (cancelled) return;
          if (!r.snapshot) { setStatus("none"); return; }
          const Replayer = await loadReplayer();
          if (cancelled) return;
          const rep = new Replayer(r.snapshot.events, { root: el, skipInactive: true, showWarning: false, mouseTail: false, triggerFocus: false });
          rep.pause(0);
          const f = rep.iframe;
          f.removeAttribute("scrolling");
          f.style.width = `${vw}px`;
          f.style.height = `${vh}px`;
          if (rep.wrapper) rep.wrapper.style.transform = "none";
          setTimeout(() => ready(f), 400);
        })
        .catch((e) => { if (!cancelled) { setErr((e as Error).message); setStatus("error"); } });
    }
    return () => {
      cancelled = true;
      el.innerHTML = ""; // dev double-mount and page/breakpoint changes never leave a stale frame behind
    };
  }, [isDemo, me.tenant, path, bp, vw, vh]);

  // Resolve elements in the framed document (document coordinates = viewport rect + scroll).
  const overlay = React.useMemo(() => {
    if (!backdrop || heat.kind === "scroll") return { pts: [] as { x: number; y: number; n: number }[], miss: 0 };
    const { doc } = backdrop;
    const sx = doc.defaultView?.scrollX ?? 0, sy = doc.defaultView?.scrollY ?? 0;
    const pts: { x: number; y: number; n: number }[] = [];
    let miss = 0;
    if (heat.kind === "move") {
      for (const m of heat.move) pts.push({ x: ((m.c + 0.5) / 40) * vw, y: m.r * 40 + 20, n: m.n });
    } else {
      for (const e of heat.elements) {
        let node: Element | null = null;
        try { node = doc.querySelector(e.selector); } catch { node = null; }
        if (!node) { miss += e.n; continue; }
        const r = node.getBoundingClientRect();
        for (const p of e.points) pts.push({ x: r.left + sx + p.x * r.width, y: r.top + sy + p.y * r.height, n: p.n });
      }
    }
    return { pts, miss };
  }, [backdrop, heat, vw]);

  // Paint the whole page's heat once, offscreen; a viewport-sized canvas above the frame shows the slice
  // that matches the frame's scroll position (polled each animation frame — the frame runs no scripts).
  const layer = React.useRef<HTMLCanvasElement>(null);
  React.useEffect(() => {
    const view = layer.current;
    if (!backdrop || !view) return;
    const { doc } = backdrop;
    const h = Math.min(MAX_H, Math.max(doc.documentElement.scrollHeight, doc.body?.scrollHeight ?? 0));
    const off = document.createElement("canvas");
    if (heat.kind === "scroll") paintScroll(off, vw, h, heat.scroll);
    else paint(off, vw, h, overlay.pts);
    view.width = Math.round(vw * RES);
    view.height = Math.round(vh * RES);
    const ctx = view.getContext("2d");
    let raf = 0, lastY = -1, lastX = -1;
    const draw = () => {
      const win = doc.defaultView;
      const sy = win ? Math.max(win.scrollY, doc.body?.scrollTop ?? 0, doc.documentElement.scrollTop) : 0;
      const sx = win ? Math.max(win.scrollX, doc.body?.scrollLeft ?? 0) : 0;
      if (ctx && (sy !== lastY || sx !== lastX)) {
        lastY = sy;
        lastX = sx;
        ctx.clearRect(0, 0, view.width, view.height);
        ctx.drawImage(off, sx * RES, sy * RES, view.width, view.height, 0, 0, view.width, view.height);
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [backdrop, heat, vw, vh, overlay]);

  const scale = Math.min(1, width / vw);
  return (
    <div className="space-y-2">
      <div ref={outer} className="relative w-full">
        <div className="relative mx-auto overflow-hidden rounded-2xl border bg-muted/40" style={{ width: vw * scale, height: vh * scale }}>
          <div style={{ width: vw, height: vh, transform: `scale(${scale})`, transformOrigin: "top left", position: "relative" }}>
            <div ref={host} />
            <canvas ref={layer} aria-label={`${heat.kind} heatmap overlay`} className="pointer-events-none absolute left-0 top-0" style={{ width: vw, height: vh }} />
          </div>
          {status === "loading" && <div className="absolute inset-0 grid place-items-center bg-background/60"><LoadingBlock rows={2} className="w-48" /></div>}
          {status === "none" && (
            <div className="absolute inset-0 grid place-items-center overflow-auto bg-background/95 p-4">
              <EmptyState icon={Layers} title="No page snapshot to draw on yet" body="For client sites the backdrop is the latest consented recording of this page at this breakpoint. Turn recordings on (Settings) and it appears after the next recorded visit. The ranked list works without it." />
            </div>
          )}
          {status === "error" && <div className="absolute inset-0 grid place-items-center bg-background/95 p-4"><ErrorState error={err ?? "Could not draw the page"} /></div>}
        </div>
      </div>
      <p className="text-center text-xs text-muted-foreground">Scroll inside the frame to see the whole page ({vw} × {vh} viewport).</p>
      {overlay.miss > 0 && <p className="text-xs text-muted-foreground">{fmtInt(overlay.miss)} interactions are on elements not present in this snapshot (content that changes per visit). They are in the list.</p>}
    </div>
  );
}

export function HeatmapsTab({ filters, me, initialPath }: { filters: Filters; me: Me; initialPath: string | null }) {
  const list = useApi<{ pages: PageItem[] }>(`/api/experience/pages/list?${qs(filters)}`);
  const [picked, setPath] = React.useState<string | null>(initialPath);
  const [bp, setBp] = React.useState("mobile");
  const [kind, setKind] = React.useState<Kind>("click");
  const path = picked ?? list.data?.pages[0]?.path_t ?? null;
  const heat = useApi<Heat>(path ? `/api/experience/heatmap?${qs(filters, { path, bp, kind })}` : null);
  const page = list.data?.pages.find((p) => p.path_t === path);

  return (
    <Async state={list} isEmpty={(d) => d.pages.length === 0} empty={<EmptyState icon={Flame} title="No pages with behaviour yet" body="Heatmaps appear once consented visitors use the site with Experience analytics on." />}>
      {(d) => (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Page">
              <Select value={path ?? ""} onChange={(e) => setPath(e.target.value)}>
                {d.pages.map((p) => <option key={p.path_t} value={p.path_t}>{p.path_t} · {fmtInt(p.views)} views</option>)}
              </Select>
            </Field>
            <Field label="Breakpoint">
              <Select value={bp} onChange={(e) => setBp(e.target.value)}>
                <option value="mobile">Mobile (390 px){page ? ` · ${fmtInt(page.mobile)}` : ""}</option>
                <option value="tablet">Tablet (820 px){page ? ` · ${fmtInt(page.tablet)}` : ""}</option>
                <option value="desktop">Desktop (1440 px){page ? ` · ${fmtInt(page.desktop)}` : ""}</option>
              </Select>
            </Field>
            <Field label="Map">
              <Select value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
                <option value="click">Clicks and taps</option>
                <option value="rage">Rage clicks</option>
                <option value="dead">Dead clicks</option>
                <option value="move">Pointer movement (desktop)</option>
                <option value="scroll">Scroll reach</option>
              </Select>
            </Field>
          </div>
          <Async state={heat} isEmpty={(h) => h.total === 0} empty={<EmptyState icon={MousePointerClick} title="Nothing recorded for this combination" body="Try another breakpoint, a longer window, or All traffic." />}>
            {(h) => (
              <div className="grid gap-4 xl:grid-cols-[1fr_340px]">
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="muted">{fmtInt(h.total)} {h.kind === "scroll" ? "page views" : h.kind === "move" ? "page views" : "interactions"}</Badge>
                    {!h.enough && <Badge variant="warning">Directional only{h.kind === "click" || h.kind === "rage" || h.kind === "dead" ? ` — below ${fmtInt(MIN_HEATMAP_CLICKS)} clicks` : " — below 30 page views"}</Badge>}
                    {h.includesAnonymous && <Badge variant="info">Includes anonymous counters</Badge>}
                  </div>
                  {canAnalyse(me) || me.tenant?.is_demo ? <Viewer key={`${h.path_t}|${bp}`} me={me} path={h.path_t} bp={bp} heat={h} /> : <p className="text-sm text-muted-foreground">The page overlay needs the analyst role. The ranked list shows the same data.</p>}
                  <PrivacyNote>Heatmaps hold an element and a position within it — never what anyone typed. Labels come only from buttons and links.</PrivacyNote>
                </div>
                {h.kind !== "scroll" && h.kind !== "move" && (
                  <Card>
                    <CardHeader><CardTitle>Most {h.kind === "click" ? "clicked" : h.kind} elements</CardTitle><CardDescription>Share of all {h.kind} interactions on this page.</CardDescription></CardHeader>
                    <CardContent>
                      <BarList items={h.elements.slice(0, 15).map((e) => ({ label: e.label || e.selector, value: e.n, sub: e.label ? e.selector : undefined }))} />
                    </CardContent>
                  </Card>
                )}
              </div>
            )}
          </Async>
        </div>
      )}
    </Async>
  );
}
