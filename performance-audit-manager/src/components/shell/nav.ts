import { LayoutDashboard, ClipboardList, PlugZap, Workflow, Table2, Users, Swords, Target, Activity, Settings, Wrench, TerminalSquare } from "lucide-react";

export const NAV = [
  { href: "/overview", label: "Overview", icon: LayoutDashboard, accent: "var(--m-overview)" },
  { href: "/brief", label: "1 · Audit brief", icon: ClipboardList, accent: "var(--m-brief)" },
  { href: "/connect", label: "2 · Connect accounts", icon: PlugZap, accent: "var(--m-connect)" },
  { href: "/builder", label: "3 · Run the audit", icon: Workflow, accent: "var(--m-builder)", flagship: true },
  { href: "/campaigns", label: "Campaign forensics", icon: Table2, accent: "var(--m-keywords)" },
  { href: "/audience", label: "Audience & funnel", icon: Users, accent: "var(--m-live)" },
  { href: "/competitors", label: "Competitors", icon: Swords, accent: "var(--m-aiq)" },
  { href: "/plan", label: "Next campaign & reports", icon: Target, accent: "var(--m-plan)" },
  { href: "/dashboard", label: "Live dashboard", icon: Activity, accent: "var(--m-live)" },
  { href: "/ask", label: "Ask the data", icon: TerminalSquare, accent: "var(--m-aiq)" },
  { href: "/fixer", label: "Code Fixer", icon: Wrench, accent: "var(--m-fixer)" },
  { href: "/settings", label: "Settings", icon: Settings, accent: "var(--m-settings)" },
] as const;
