import { LayoutDashboard, PlugZap, Workflow, Gauge, Download, Wrench, NotebookPen, Settings } from "lucide-react";

export const NAV = [
  { href: "/overview", label: "1 · Overview & brief", icon: LayoutDashboard, accent: "var(--m-overview)" },
  { href: "/connect", label: "2 · Connect accounts", icon: PlugZap, accent: "var(--m-connect)" },
  { href: "/builder", label: "3 · Content builder", icon: Workflow, accent: "var(--m-builder)", flagship: true },
  { href: "/score", label: "4 · Content score", icon: Gauge, accent: "var(--m-keywords)" },
  { href: "/downloads", label: "5 · Downloads", icon: Download, accent: "var(--m-plan)" },
  { href: "/fixer", label: "Code Fixer", icon: Wrench, accent: "var(--m-fixer)" },
  { href: "/reports", label: "Reports", icon: NotebookPen, accent: "var(--m-aiq)" },
  { href: "/settings", label: "Settings", icon: Settings, accent: "var(--m-settings)" },
] as const;
