import { LayoutDashboard, ClipboardList, PlugZap, Workflow, ListChecks, Activity, Settings, KeyRound, Wrench, NotebookPen } from "lucide-react";

export const NAV = [
  { href: "/overview", label: "Overview", icon: LayoutDashboard, accent: "var(--m-overview)" },
  { href: "/brief", label: "1 · Campaign brief", icon: ClipboardList, accent: "var(--m-brief)" },
  { href: "/connect", label: "2 · Connect accounts", icon: PlugZap, accent: "var(--m-connect)" },
  { href: "/builder", label: "3 · Campaign builder", icon: Workflow, accent: "var(--m-builder)", flagship: true },
  { href: "/keywords", label: "Keyword board", icon: KeyRound, accent: "var(--m-keywords)" },
  { href: "/plan", label: "Work plan & reports", icon: ListChecks, accent: "var(--m-plan)" },
  { href: "/reports", label: "Custom reports", icon: NotebookPen, accent: "var(--m-aiq)" },
  { href: "/live", label: "Live dashboard", icon: Activity, accent: "var(--m-live)" },
  { href: "/fixer", label: "Code Fixer", icon: Wrench, accent: "var(--m-fixer)" },
  { href: "/settings", label: "Settings", icon: Settings, accent: "var(--m-settings)" },
] as const;
