"use client";
import dynamic from "next/dynamic";
import type { ComponentType } from "react";

export type AgentViewProps = { output: Record<string, unknown>; campaignId: string };
const load = (f: () => Promise<{ default: ComponentType<AgentViewProps> }>) => dynamic(f, { ssr: false });

/** One visual summary per agent, loaded on demand. Every view must render safely on partial output. */
export const AGENT_VIEWS: Record<string, ComponentType<AgentViewProps>> = {
  brand: load(() => import("./brand")),
  past: load(() => import("./past")),
  objective: load(() => import("./objective")),
  competitors: load(() => import("./competitors")),
  algorithms: load(() => import("./algorithms")),
  keywords: load(() => import("./keywords")),
  analyser: load(() => import("./analyser")),
  backlinks: load(() => import("./backlinks")),
  ai: load(() => import("./ai")),
  local: load(() => import("./local")),
  sales: load(() => import("./sales")),
  onpage: load(() => import("./onpage")),
  technical: load(() => import("./technical")),
  architecture: load(() => import("./architecture")),
  serp: load(() => import("./serp")),
  eeat: load(() => import("./eeat")),
  media: load(() => import("./media")),
  international: load(() => import("./international")),
  forecast: load(() => import("./forecast")),
  architect: load(() => import("./architect")),
  tracking: load(() => import("./tracking")),
  auditor: load(() => import("./auditor")),
};
