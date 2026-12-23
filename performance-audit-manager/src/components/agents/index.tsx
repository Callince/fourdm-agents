"use client";
import dynamic from "next/dynamic";
import type { ComponentType } from "react";

export type AgentViewProps = { output: Record<string, unknown>; campaignId: string };
const load = (f: () => Promise<{ default: ComponentType<AgentViewProps> }>) => dynamic(f, { ssr: false });

/** One visual summary per stage, loaded on demand. Every view must render safely on partial output. */
export const AGENT_VIEWS: Record<string, ComponentType<AgentViewProps>> = {
  brief: load(() => import("./brief")),
  algorithms: load(() => import("./algorithms")),
  ingest: load(() => import("./ingest")),
  market: load(() => import("./market")),
  features: load(() => import("./features")),
  indices: load(() => import("./indices")),
  forensics: load(() => import("./forensics")),
  audience: load(() => import("./audience")),
  competitors: load(() => import("./competitors")),
  strategy: load(() => import("./strategy")),
  report: load(() => import("./report")),
};
