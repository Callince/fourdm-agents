import type { AgentKey } from "../types";

/** The output keys CONTRACT.md requires of each agent (the three common keys — actions, evidence, coverage — are added by the auditor). */
export const REQUIRED: Record<AgentKey, string[]> = {
  brand: ["summary", "category", "products", "audiences", "universe", "leaders", "what_works", "headroom", "site", "sources"],
  past: ["has_data", "sources", "window", "totals", "monthly", "yoy", "brand_split", "clusters", "keywords", "pages", "landing", "favourites", "flows", "sessions", "ctr_curve", "anonymised_share", "update_overlay", "final_table", "learnings", "continue", "drop"],
  objective: ["objective", "primary", "kpis", "feasibility", "secondary", "guardrails"],
  competitors: ["competitors", "sov", "keyword_gap", "cluster_ownership", "what_worked", "final_table", "learnings"],
  algorithms: ["engines", "directives", "changelog", "last_checked"],
  keywords: ["portfolio", "mix", "clusters", "excluded", "tracked", "model"],
  analyser: ["windows", "tolerance", "by_cluster"],
  backlinks: ["brand", "competitors", "category_patterns", "intersect", "targets", "velocity", "plan"],
  ai: ["engines", "prompts", "overviews", "sov_by_cluster", "trusted_sources", "readiness", "referrals", "strategy", "targets_by_month"],
  local: ["locations", "scorecard", "category_avg", "missing_pages", "grid", "plan"],
  sales: ["has_conversions", "value_basis", "table", "quadrants", "assisted", "by_device", "by_location", "limits"],
  onpage: ["inventory", "pages", "gaps", "metadata", "alt", "briefs", "calendar"],
  technical: ["score", "areas", "issues", "wins", "schema", "js", "cwv", "platform", "vs_competitors", "crawl"],
  architecture: ["depth", "deep_targets", "orphans", "authority", "cannibalisation", "hubs", "internal_links", "redirects"],
  serp: ["keywords", "feature_counts", "winnable"],
  eeat: ["scorecard", "site_signals", "brand_serp", "entity", "reviews", "plan"],
  media: ["surfaces", "image", "video", "discover", "news", "plan"],
  international: ["in_scope", "markets", "structure", "hreflang", "plan"],
  forecast: ["models", "monthly", "kpis", "ranked_actions", "gap_to_objective", "assumptions"],
  architect: ["workstreams", "months", "capacity", "measurement", "risks", "items"],
  tracking: ["as_of", "schedule", "funnel", "status_board", "alerts", "live"],
  auditor: ["reports", "cross_checks", "totals"],
};
