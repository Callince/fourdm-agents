import { MousePointerClick, LayoutDashboard, Users, Target, Megaphone, Sparkles, Settings, Route, Trophy, CalendarHeart, MessageSquareHeart, PlugZap, FlaskConical, ShieldCheck } from "lucide-react";

export const NAV = [
  { href: "/overview", label: "Overview", icon: LayoutDashboard, accent: "var(--m-overview)" },
  { href: "/insights", label: "Insights", icon: FlaskConical, accent: "var(--m-research)", flagship: true },
  { href: "/search-to-sale", label: "Search-to-Sale", icon: Route, accent: "var(--m-research)", flagship: true },
  { href: "/audience", label: "Audience", icon: Users, accent: "var(--m-audience)" },
  { href: "/experience", label: "Experience", icon: MousePointerClick, accent: "var(--m-audience)" },
  { href: "/leads", label: "Leads", icon: Target, accent: "var(--m-leads)" },
  { href: "/campaigns", label: "Campaigns", icon: Megaphone, accent: "var(--m-campaigns)" },
  { href: "/festivals", label: "Festival timing", icon: CalendarHeart, accent: "var(--m-campaigns)" },
  { href: "/sentiment", label: "Sentiment → Demand", icon: MessageSquareHeart, accent: "var(--m-audience)" },
  { href: "/research", label: "Deep Research", icon: Sparkles, accent: "var(--m-research)" },
  { href: "/benchmarks", label: "Benchmarks", icon: Trophy, accent: "var(--m-overview)" },
  { href: "/compliance", label: "Privacy & compliance", icon: ShieldCheck, accent: "var(--m-settings)" },
  { href: "/connections", label: "Connections", icon: PlugZap, accent: "var(--m-settings)" },
  { href: "/settings", label: "Settings", icon: Settings, accent: "var(--m-settings)" },
] as const;
