"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Pause, Play, RotateCcw } from "lucide-react";
import { track } from "../../_lib/audience";

/**
 * The range film. No video file is fetched: frames are drawn on a canvas (and mirrored into a real
 * <video> element via captureStream), and playback is simulated on a 40-second clock. The player
 * reports video_play / video_pause / video_progress (25/50/75/100) / video_complete itself.
 */

const DURATION = 40;
const VIDEO_ID = "range_real_world";
const CHAPTERS = [
  { at: 0, title: "Bengaluru · 6:10 am", sub: "100% · 195 km estimated" },
  { at: 9, title: "NICE Road", sub: "Eco mode · 58 km/h average" },
  { at: 19, title: "Maddur", sub: "Filter coffee stop — no charging needed" },
  { at: 28, title: "Srirangapatna climb", sub: "Regen braking back down: +3%" },
  { at: 36, title: "Mysuru Palace", sub: "147 km ridden · 21% left" },
];

function draw(ctx: CanvasRenderingContext2D, w: number, h: number, t: number) {
  const p = t / DURATION;
  // sky: dawn → day
  const sky = ctx.createLinearGradient(0, 0, 0, h * 0.6);
  sky.addColorStop(0, `hsl(${265 - p * 60}, 70%, ${18 + p * 30}%)`);
  sky.addColorStop(1, `hsl(${20 + p * 170}, 85%, ${55 + p * 10}%)`);
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h * 0.6);
  // sun
  ctx.fillStyle = "rgba(255,236,170,.9)";
  ctx.beginPath();
  ctx.arc(w * (0.15 + p * 0.6), h * (0.5 - Math.sin(p * Math.PI) * 0.35), h * 0.06, 0, Math.PI * 2);
  ctx.fill();
  // hills
  ctx.fillStyle = `hsl(${150 - p * 30}, 35%, ${22 + p * 8}%)`;
  ctx.beginPath();
  ctx.moveTo(0, h * 0.6);
  for (let x = 0; x <= w; x += 20) ctx.lineTo(x, h * 0.6 - 30 - Math.sin(x / 90 + t * 0.3) * 18 - (p > 0.68 && p < 0.9 ? 40 : 0));
  ctx.lineTo(w, h * 0.6);
  ctx.fill();
  // ground + road
  ctx.fillStyle = "#12121a";
  ctx.fillRect(0, h * 0.6, w, h * 0.4);
  ctx.fillStyle = "#26262f";
  ctx.beginPath();
  ctx.moveTo(w * 0.47, h * 0.6);
  ctx.lineTo(w * 0.53, h * 0.6);
  ctx.lineTo(w * 0.95, h);
  ctx.lineTo(w * 0.05, h);
  ctx.fill();
  // lane dashes (moving)
  ctx.strokeStyle = "#e5e7eb";
  for (let i = 0; i < 8; i++) {
    const z = ((i / 8 + t * 0.9) % 1);
    const y = h * 0.6 + z * z * h * 0.4;
    const len = 4 + z * 26;
    ctx.lineWidth = 1 + z * 6;
    ctx.beginPath();
    ctx.moveTo(w / 2, y);
    ctx.lineTo(w / 2, Math.min(h, y + len));
    ctx.stroke();
  }
  // HUD: battery + km
  const battery = Math.round(100 - p * 79);
  const km = Math.round(p * 147);
  ctx.fillStyle = "rgba(0,0,0,.45)";
  ctx.fillRect(w - 190, 18, 172, 64);
  ctx.fillStyle = "#fff";
  ctx.font = "600 13px system-ui, sans-serif";
  ctx.fillText(`${km} km`, w - 176, 42);
  ctx.fillStyle = battery > 30 ? "#bef264" : "#fb923c";
  ctx.fillRect(w - 176, 54, 1.4 * battery, 12);
  ctx.strokeStyle = "rgba(255,255,255,.6)";
  ctx.lineWidth = 1;
  ctx.strokeRect(w - 176, 54, 140, 12);
  ctx.fillStyle = "#fff";
  ctx.fillText(`${battery}%`, w - 60, 42);
}

export function StoryPlayer() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const st = useRef({ started: false, done: false, marks: new Set<number>(), last: 0, t: 0 });

  const render = useCallback((t: number) => {
    const c = canvas.current;
    const ctx = c?.getContext("2d");
    if (c && ctx) draw(ctx, c.width, c.height, t);
  }, []);

  useEffect(() => {
    render(0);
    const c = canvas.current as (HTMLCanvasElement & { captureStream?: (fps: number) => MediaStream }) | null;
    if (c?.captureStream && video.current) {
      try {
        video.current.srcObject = c.captureStream(30);
      } catch {
        /* the canvas alone is enough */
      }
    }
  }, [render]);

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    st.current.last = performance.now();
    const tick = (now: number) => {
      const s = st.current;
      s.t = Math.min(DURATION, s.t + (now - s.last) / 1000);
      s.last = now;
      render(s.t);
      setTime(s.t);
      const pct = (s.t / DURATION) * 100;
      for (const m of [25, 50, 75, 100]) {
        if (pct >= m - 0.01 && !s.marks.has(m)) {
          s.marks.add(m);
          track("video_progress", { video_id: VIDEO_ID, percent: m, topic: "range" });
        }
      }
      if (s.t >= DURATION) {
        if (!s.done) {
          s.done = true;
          track("video_complete", { video_id: VIDEO_ID, topic: "range" });
        }
        setPlaying(false);
        video.current?.pause();
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, render]);

  const play = () => {
    const s = st.current;
    if (s.t >= DURATION) {
      s.t = 0;
      s.marks.clear();
      s.done = false;
    }
    if (!s.started) {
      s.started = true;
      track("video_play", { video_id: VIDEO_ID, topic: "range" });
    }
    video.current?.play().catch(() => {});
    setPlaying(true);
  };
  const pause = () => {
    setPlaying(false);
    video.current?.pause();
    track("video_pause", { video_id: VIDEO_ID, percent: Math.round((st.current.t / DURATION) * 100) });
  };
  const seek = (v: number) => {
    st.current.t = v;
    setTime(v);
    render(v);
  };
  const chapter = [...CHAPTERS].reverse().find((c) => time >= c.at) ?? CHAPTERS[0];
  const fmt = (s: number) => `0:${String(Math.floor(s)).padStart(2, "0")}`;

  return (
    <figure className="overflow-hidden rounded-[2rem] border border-white/10 bg-black">
      <div className="relative aspect-video">
        <canvas ref={canvas} width={960} height={540} className="absolute inset-0 size-full" aria-label="Film: an S1 Pro riding from Bengaluru to Mysuru" role="img" />
        {/* A real <video> element mirrors the canvas; the player reports its events itself. */}
        <video ref={video} muted playsInline aria-hidden data-audience-ignore className="pointer-events-none absolute bottom-3 left-3 w-24 rounded-md opacity-0" />
        <div className="absolute left-5 top-5 max-w-[70%] rounded-2xl bg-black/45 px-4 py-3 backdrop-blur">
          <p className="font-display text-lg font-bold sm:text-2xl">{chapter.title}</p>
          <p className="text-xs text-white/75 sm:text-sm">{chapter.sub}</p>
        </div>
        {!playing && (
          <button type="button" onClick={play} aria-label={time >= DURATION ? "Replay film" : "Play film"}
            className="absolute inset-0 m-auto grid size-20 place-items-center rounded-full bg-white/90 text-black shadow-2xl transition hover:scale-105">
            {time >= DURATION ? <RotateCcw className="size-8" /> : <Play className="ml-1 size-8" />}
          </button>
        )}
      </div>
      <figcaption className="flex items-center gap-3 px-4 py-3">
        <button type="button" onClick={playing ? pause : play} aria-label={playing ? "Pause" : "Play"} className="grid size-9 place-items-center rounded-full bg-white/10 hover:bg-white/20">
          {playing ? <Pause className="size-4" /> : <Play className="size-4" />}
        </button>
        <span className="w-10 text-xs tabular text-white/70">{fmt(time)}</span>
        <input type="range" min={0} max={DURATION} step={0.1} value={time} onChange={(e) => seek(Number(e.target.value))} aria-label="Seek" className="flex-1 accent-lime-300" />
        <span className="w-10 text-right text-xs tabular text-white/70">{fmt(DURATION)}</span>
      </figcaption>
    </figure>
  );
}
