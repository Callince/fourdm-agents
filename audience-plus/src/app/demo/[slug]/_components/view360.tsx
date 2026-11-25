"use client";

import { useRef, useState } from "react";
import { Rotate3d } from "lucide-react";
import { Scooter } from "./scooter";
import { track } from "../_lib/audience";

/** A "360° view": drag or use the slider to turn the scooter. Reports one view_360_rotate per session of use. */
export function View360({ hue, product, id }: { hue: [string, string]; product: string; id: string }) {
  const [angle, setAngle] = useState(0);
  const [on, setOn] = useState(false);
  const reported = useRef(false);
  const drag = useRef<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const turn = (a: number) => {
    setAngle(((a % 360) + 360) % 360);
    if (!reported.current) {
      reported.current = true;
      track("view_360_rotate", { product });
    }
  };
  const rad = (angle * Math.PI) / 180;
  const scaleX = Math.cos(rad);
  return (
    <div className="relative">
      <div
        className={`relative select-none ${on ? "cursor-grab active:cursor-grabbing" : ""}`}
        onPointerDown={(e) => { if (on) { drag.current = e.clientX; setDragging(true); (e.target as HTMLElement).setPointerCapture?.(e.pointerId); } }}
        onPointerMove={(e) => { if (on && drag.current !== null) { turn(angle + (e.clientX - drag.current) * 0.8); drag.current = e.clientX; } }}
        onPointerUp={() => { drag.current = null; setDragging(false); }}
        style={{ perspective: "900px" }}
      >
        <div style={{ transform: `scaleX(${Math.abs(scaleX) < 0.12 ? 0.12 * Math.sign(scaleX || 1) : scaleX})`, transition: dragging ? undefined : "transform .25s ease" }}>
          <Scooter hue={hue} id={id} className="w-full drop-shadow-2xl" />
        </div>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button type="button" onClick={() => { setOn(true); turn(angle + 45); }} className="inline-flex items-center gap-2 rounded-full border border-white/20 px-4 py-2 text-sm font-semibold hover:bg-white/10">
          <Rotate3d className="size-4" /> {on ? "Turn 45°" : "360° view"}
        </button>
        {on && (
          <label className="flex flex-1 items-center gap-3 text-xs text-white/60">
            <span className="sr-only">Rotation</span>
            <input type="range" min={0} max={359} value={Math.round(angle)} onChange={(e) => turn(Number(e.target.value))} className="w-full accent-lime-300" aria-label="Rotate the scooter" />
            <span className="w-10 tabular">{Math.round(angle)}°</span>
          </label>
        )}
      </div>
    </div>
  );
}
