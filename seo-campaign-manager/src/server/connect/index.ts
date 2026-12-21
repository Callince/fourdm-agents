import "server-only";
import { geoOf } from "../geo";
import { latestCampaign } from "../campaigns";
import { tx } from "../db";
import { serviceKey } from "../llm";
import { CATALOG, PROVIDER_KEYS, REQUIRED_KEYS, catalogItem, type CatalogItem, type ConnState } from "./catalog";
import { credentialStatus } from "./creds";
import { redirectUri } from "./oauth";
import { connectStats, isDemoTenant, listConnections, type Connection } from "./store";
import { isNameless, windsorAccountNames } from "./windsor";

/**
 * Connect accounts (slice S1) — public surface.
 *
 *   pullAll(tenantId, {days?})  → {ok, rows:{ga4, gsc, pages, paths, events}, messages[]}
 *   pullFirstParty(tenantId)    → same shape; GA4 today + 2 days (hourly) and the latest Search Console days
 *   connectionSummary(tenantId) → [{key, label, route, status, accounts[]}]
 *   anonymisedShare(tenantId, from?, to?) → {share, query_clicks, page_clicks, from, to}
 *
 * See pull.ts for the rules (only ready connections, only selected accounts, window replaced per
 * chunk, every row a day — with country / device / city for the last 120 days only — and the demo
 * brand is a no-op) and verify.ts for what "ready" means.
 */
export { pullAll, pullFirstParty, type PullResult } from "./pull";
export { verifyConnection } from "./verify";
export { CATALOG, REQUIRED_KEYS, catalogItem } from "./catalog";
export { anonymisedShare } from "./store";

export async function connectionSummary(tenantId: string): Promise<{ key: string; label: string; route: string; status: string; accounts: { id: string; name: string }[]; limits?: string[] }[]> {
  const conns = await listConnections(tenantId);
  return conns
    .filter((c) => catalogItem(c.key))
    .map((c) => ({ key: c.key, label: catalogItem(c.key)!.label, route: c.route, status: c.status, accounts: (c.accounts ?? []).map((a) => ({ id: a.id, name: a.name })), ...(c.check_result?.limits?.length ? { limits: c.check_result.limits } : {}) }));
}

const gb = globalThis as unknown as { __scmNameFill?: Map<string, Promise<void>> };
const fills = (gb.__scmNameFill ??= new Map<string, Promise<void>>());

/** Connections saved before names were resolved hold an id as its own name. Look the names up (Windsor route) and store them. */
const tried = (gb as { __scmNameTried?: Map<string, number> }).__scmNameTried ??= new Map<string, number>();
const RETRY_NAMES_MS = 60 * 60_000;

export function backfillAccountNames(tenantId: string): Promise<void> {
  const running = fills.get(tenantId);
  if (running) return running;
  // Names Windsor could not give us an hour ago won't appear now: don't make every page visit wait on the lookup
  // again (it cost ~5 s a visit). New connections get their names when they are saved.
  if (Date.now() - (tried.get(tenantId) ?? 0) < RETRY_NAMES_MS) return Promise.resolve();
  tried.set(tenantId, Date.now());
  const job = (async () => {
    const conns = await listConnections(tenantId);
    const todo = conns.filter((c) => c.route === "windsor" && catalogItem(c.key)?.kind === "account" && (c.accounts ?? []).some(isNameless));
    if (!todo.length) return;
    const key = await serviceKey(tenantId, "windsor");
    if (!key) return;
    for (const c of todo) {
      const connector = catalogItem(c.key)?.windsor[0];
      if (!connector) continue;
      const named = await windsorAccountNames(key, connector, c.accounts.filter(isNameless).map((a) => a.id));
      if (!named.size) continue;
      const next = c.accounts.map((a) => (isNameless(a) && named.get(a.id) ? { ...a, name: named.get(a.id)! } : a));
      // Names only — the route, the selection and the check result are untouched.
      await tx([tenantId], (q) => q.q(`update connections set accounts = $3 where tenant_id = $1 and key = $2`, [tenantId, c.key, JSON.stringify(next)]));
    }
  })()
    .catch((e) => console.error("[connect] name backfill:", (e as Error).message))
    .finally(() => fills.delete(tenantId));
  fills.set(tenantId, job);
  return job;
}

const STALE_CHECK_MS = 5 * 60_000;

/** The three states a connection is shown in (plus the transitional ones). */
export function stateOf(c: Connection | null): ConnState {
  if (!c) return "none";
  if (c.status === "checking" || c.status === "pending") return c.status;
  if (c.status === "error") return "failed";
  return c.check_result?.limits?.length ? "limited" : "ready";
}

export type OverviewItem = CatalogItem & { connection: Connection | null; state: ConnState; applies: boolean; appliesNote: string | null };

/** What the build goes without when a required source is missing — said plainly on the page. */
const IMPACT: Record<string, string> = {
  gsc: "No Search Console data — queries, positions, clicks, the keyword status board and the click-through curve cannot be built from the brand's own numbers.",
  ga4: "No GA4 data — organic sessions, engagement, conversions, the sales link and audience flow will be empty.",
  dataforseo: "No DataForSEO — no search volumes, difficulty, competitor rankings, SERP features or AI-engine checks; the build runs on Search Console, GA4 and its own crawl only.",
  ahrefs: "No Ahrefs — backlink and authority figures come from DataForSEO alone, so there is no second source to compare with.",
  apify: "No Apify — competitor sites, maps listings and AI answer engines that need a browser are not read.",
};

/** Everything the /connect page needs in one read. Contains no secret. */
export async function overview(tenantId: string, origin?: string) {
  // Give the name lookup a moment so the page opens with names; it carries on in the background if slower.
  await Promise.race([backfillAccountNames(tenantId), new Promise((r) => setTimeout(r, 6000))]);
  const [conns, credentials, demo, stats, campaign] = await Promise.all([
    listConnections(tenantId), credentialStatus(tenantId), isDemoTenant(tenantId), connectStats(tenantId), latestCampaign(tenantId).catch(() => null),
  ]);
  const { stored, anonymised: anon } = stats; // remembered per brand; recomputed only after new data is stored
  const by = new Map(conns.map((c) => [c.key, c]));
  const geo = campaign ? geoOf(campaign) : null;
  const engines = new Set<string>((geo?.engines ?? []).map((e) => e.engine));
  const scope = new Set<string>(campaign?.scope ?? []);
  const items: OverviewItem[] = CATALOG.map((item) => {
    const c = by.get(item.key) ?? null;
    // A check that never finished (the server restarted mid-check) must not look like it is still running.
    if (c && c.status === "checking" && Date.now() - new Date(c.updated_at).getTime() > STALE_CHECK_MS) c.status = "pending";
    const applies = (!item.engines || item.engines.some((e) => engines.has(e))) && (!item.scope || scope.has(item.scope));
    const appliesNote = item.engines && !applies ? `Not needed for this brief: its geography (${campaign?.geography || "not set"}) does not include a market where ${item.engines.join(" / ")} is a main search engine.`
      : item.scope && !applies ? "Location SEO is not in this brief's scope, so this is not needed." : null;
    return { ...item, connection: c, state: stateOf(c), applies, appliesNote };
  });
  const usable = (i: OverviewItem) => i.state === "ready" || i.state === "limited";
  const required = items.filter((i) => i.group === "required");
  const firstParty = required.filter((i) => i.kind === "account");
  return {
    demo,
    providersOff: process.env.SCM_PROVIDERS === "off",
    credentials,
    redirect: { google: redirectUri("google", origin) },
    items,
    readiness: {
      required: REQUIRED_KEYS.length,
      requiredReady: required.filter(usable).length,
      limited: items.filter((i) => i.state === "limited").length,
      failed: items.filter((i) => i.state === "failed" && i.kind !== "auto").length, // an automatic source not found is "Not used"
      firstPartyReady: firstParty.filter(usable).length,
      anyReady: items.some(usable),
      missing: required.filter((i) => !usable(i)).map((i) => ({ key: i.key, label: i.label, impact: IMPACT[i.key] ?? "" })),
    },
    stored,
    anonymised: anon,
    campaign: campaign ? { id: campaign.id, brand: campaign.brand, brand_url: campaign.brand_url, depth: campaign.depth, tracked_keywords: campaign.tracked_keywords } : null,
    providerKeys: PROVIDER_KEYS,
  };
}
export type Overview = Awaited<ReturnType<typeof overview>>;
