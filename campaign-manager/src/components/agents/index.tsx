"use client";
import dynamic from "next/dynamic";
import type { ComponentType } from "react";

type ViewProps = { output: Record<string, unknown>; campaignId: string };
const load = (f: () => Promise<{ default: ComponentType<ViewProps> }>) => dynamic(f, { ssr: false, loading: () => <div className="skeleton h-40 rounded-2xl" /> });

/** Visual summary shown above each agent's document. */
export const AGENT_VIEWS: Record<string, ComponentType<ViewProps>> = {
  brand: load(() => import("./brand")),
  past: load(() => import("./past")),
  objective: load(() => import("./objective")),
  competitors: load(() => import("./competitors")),
  budget: load(() => import("./budget")),
  algorithms: load(() => import("./algorithms")),
  benchmarks: load(() => import("./benchmarks")),
  architect: load(() => import("./architect")),
  firstparty: load(() => import("./firstparty")),
};
