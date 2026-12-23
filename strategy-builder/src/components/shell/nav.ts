import { LayoutDashboard, ClipboardList, Workflow, FileText, Settings, Cpu, Wrench, PlugZap } from "lucide-react";

export const NAV = [
  { href: "/overview", label: "Overview", icon: LayoutDashboard, accent: "var(--m-overview)" },
  { href: "/brief", label: "1 · Strategy brief", icon: ClipboardList, accent: "var(--m-brief)" },
  { href: "/connect", label: "First-party data", icon: PlugZap, accent: "var(--m-connect)" },
  { href: "/builder", label: "2 · Strategy builder", icon: Workflow, accent: "var(--m-builder)", flagship: true },
  { href: "/strategy", label: "3 · Strategy & reports", icon: FileText, accent: "var(--m-plan)" },
  { href: "/algorithms", label: "Algorithm knowledge", icon: Cpu, accent: "var(--m-keywords)" },
  { href: "/fixer", label: "Code Fixer", icon: Wrench, accent: "var(--m-fixer)" },
  { href: "/settings", label: "Settings & keys", icon: Settings, accent: "var(--m-settings)" },
] as const;
