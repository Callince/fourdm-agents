"use client";
import dynamic from "next/dynamic";
import type { ComponentType } from "react";
import { LoadingBlock } from "@/components/ui/states";
import type { AgentViewProps } from "./bits";

export type { AgentViewProps } from "./bits";
const load = (f: () => Promise<{ default: ComponentType<AgentViewProps> }>) => dynamic(f, { ssr: false, loading: () => <LoadingBlock rows={4} /> });

/** One structured view per agent, loaded on demand. Every view renders safely on partial output. */
export const AGENT_VIEWS: Record<string, ComponentType<AgentViewProps>> = {
  brand: load(() => import("./brand")),
  past: load(() => import("./past")),
  objective: load(() => import("./objective")),
  algorithms: load(() => import("./algorithms")),
  keywords: load(() => import("./keywords")),
  competitors: load(() => import("./competitors")),
  seo: load(() => import("./seo")),
  products: load(() => import("./products")),
  writer: load(() => import("./writer")),
  social: load(() => import("./social")),
  copywriter: load(() => import("./copywriter")),
  humanpro: load(() => import("./humanpro")),
  grammar: load(() => import("./grammar")),
  score: load(() => import("./score")),
};

export const hasAgentView = (agent: string, output: unknown): boolean =>
  !!AGENT_VIEWS[agent] && !!output && typeof output === "object" && !Array.isArray(output) && Object.keys(output).length > 0;

/** The findings of one agent. Renders nothing when there is no view or no output — the Report tab covers it. */
export function AgentView({ agent, output, campaignId }: { agent: string; output: Record<string, unknown> | null | undefined; campaignId?: string | null }) {
  const View = AGENT_VIEWS[agent];
  if (!View || !hasAgentView(agent, output)) return null;
  return <View agent={agent} output={output as Record<string, unknown>} campaignId={campaignId} />;
}
