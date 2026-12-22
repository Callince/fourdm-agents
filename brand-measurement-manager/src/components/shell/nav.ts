import {
  LayoutDashboard, ClipboardList, PlugZap, Workflow, Settings, Wrench, TerminalSquare, IndianRupee, Filter, MessageSquareQuote, Telescope,
  Route, UsersRound, Shapes, HeartHandshake, TrendingUp, Sparkles, FileBarChart, Contact,
} from "lucide-react";

/**
 * `section` starts a new labelled group in the sidebar; `adminOnly` items show for agency admins only; a client (signed in
 * at /portal) sees only `forClients` items, and the server lets them read only those pages' data (clientMay in server/portal).
 */
export const NAV = [
  { href: "/overview", label: "Overview", icon: LayoutDashboard, accent: "var(--m-overview)", forClients: true },
  { href: "/insights", label: "Insight council", icon: Sparkles, accent: "var(--m-settings)", flagship: true, forClients: true },

  { href: "/performance", label: "Campaigns & spend", icon: IndianRupee, accent: "var(--m-builder)", section: "Performance", forClients: true },
  { href: "/funnel", label: "Funnel fill", icon: Filter, accent: "var(--m-live)", forClients: true },
  { href: "/narratives", label: "Narratives", icon: MessageSquareQuote, accent: "var(--m-brief)", forClients: true },
  { href: "/explorer", label: "Explore any way", icon: Telescope, accent: "var(--m-keywords)", forClients: true },

  { href: "/journeys", label: "Website movement", icon: Route, accent: "var(--m-flow)", section: "Website audience", forClients: true },
  { href: "/audience", label: "Who the audience is", icon: UsersRound, accent: "var(--m-aiq)", forClients: true },
  { href: "/segments", label: "Segments & nurture", icon: Shapes, accent: "var(--m-flow)", forClients: true },
  { href: "/brand", label: "Brand connect", icon: HeartHandshake, accent: "var(--m-overview)", forClients: true },

  { href: "/seo", label: "SEO achievements", icon: TrendingUp, accent: "var(--m-plan)", section: "Organic search", forClients: true },

  { href: "/brief", label: "Measurement brief", icon: ClipboardList, accent: "var(--m-brief)", section: "Set-up & data" },
  { href: "/connect", label: "Connect accounts", icon: PlugZap, accent: "var(--m-connect)" },
  { href: "/builder", label: "Refresh data", icon: Workflow, accent: "var(--m-builder)" },
  { href: "/reports", label: "Reports", icon: FileBarChart, accent: "var(--m-plan)", forClients: true },
  { href: "/ask", label: "Ask the data", icon: TerminalSquare, accent: "var(--m-aiq)" },

  { href: "/fixer", label: "Code Fixer", icon: Wrench, accent: "var(--m-fixer)", section: "Workspace" },
  { href: "/settings", label: "Settings", icon: Settings, accent: "var(--m-settings)" },
  { href: "/clients", label: "Clients", icon: Contact, accent: "var(--m-aiq)", adminOnly: true },
] as const;
