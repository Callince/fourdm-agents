import { LayoutDashboard, ClipboardList, PlugZap, Workflow, Table2, Filter, BrainCircuit, Settings, Sparkles, Route, Wrench } from "lucide-react";

export const NAV = [
  { href: "/overview", label: "Overview", icon: LayoutDashboard, accent: "var(--m-overview)" },
  { href: "/brief", label: "1 · Campaign brief", icon: ClipboardList, accent: "var(--m-brief)" },
  { href: "/connect", label: "2 · Connect accounts", icon: PlugZap, accent: "var(--m-connect)" },
  { href: "/builder", label: "3 · Campaign builder", icon: Workflow, accent: "var(--m-builder)", flagship: true },
  { href: "/plan", label: "Media plan", icon: Table2, accent: "var(--m-plan)" },
  { href: "/flow", label: "Audience flow", icon: Route, accent: "var(--m-flow)" },
  { href: "/funnel", label: "Live funnel", icon: Filter, accent: "var(--m-funnel)" },
  { href: "/aiq", label: "AIQ · ask anything", icon: Sparkles, accent: "var(--m-aiq)" },
  { href: "/leads", label: "Lead classification", icon: BrainCircuit, accent: "var(--m-leads)" },
  { href: "/fixer", label: "Code Fixer", icon: Wrench, accent: "var(--m-fixer)" },
  { href: "/settings", label: "Settings", icon: Settings, accent: "var(--m-settings)" },
] as const;
