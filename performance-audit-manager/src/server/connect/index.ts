import "server-only";
import { latestCampaign } from "../campaigns";
import { tx } from "../db";
import { serviceKey } from "../llm";
import { CATALOG, PROVIDER_KEYS, REQUIRED_KEYS, catalogItem, type CatalogItem, type ConnState } from "./catalog";
import { credentialStatus } from "./creds";
import { redirectUri } from "./oauth";
import { anonymisedShare, isDemoTenant, listConnections, storedCounts, type Connection } from "./store";
import { isNameless, windsorAccountNames } from "./windsor";

/**
 * Connect accounts (slice A, stage S2) — public surface.
 *
 *   pullAll(tenantId, {days?})  → {ok, rows:{ads, reach, search_terms, keywords, impression_share, totals, ga4, pages, events, paths, gsc, social, posts}, messages[]}
 *   pullFirstParty(tenantId)    → same shape; GA4 today + 2 days (hourly) and the latest Search Console days
 *   connectionSummary(tenantId) → [{key, label, route, status, accounts[]}]
 *   seedDemo (./demo), loadLeadSheet (./leads)
 *
 * See pull.ts and ads.ts for the rules (only ready connections, only selected accounts, a window replaced per
 * chunk, a failed chunk retried and then owed, a full pull resumable — and the demo brand is a no-op) and
 * verify.ts for what "ready" means.
 */
export { pullAll, pullFirstParty, type PullResult } from "./pull";
export { verifyConnection } from "./verify";
export { CATALOG, REQUIRED_KEYS, catalogItem } from "./catalog";
export { anonymisedShare } from "./store";
export { seedDemo } from "./demo";
export { loadLeadSheet } from "./leads";

export async function connectionSummary(tenantId: string): Promise<{ key: string; label: string; route: string; status: string; accounts: { id: string; name: string }[]; limits?: string[] }[]> {
  const conns = await listConnections(tenantId);
  return conns
    .filter((c) => catalogItem(c.key))
    .map((c) => ({ key: c.key, label: catalogItem(c.key)!.label, route: c.route, status: c.status, accounts: (c.accounts ?? []).map((a) => ({ id: a.id, name: a.name })), ...(c.check_result?.limits?.length ? { limits: c.check_result.limits } : {}) }));
}

const gb = globalThis as unknown as { __pamNameFill?: Map<string, Promise<void>> };
const fills = (gb.__pamNameFill ??= new Map<string, Promise<void>>());

/** Connections saved before names were resolved hold an id as its own name. Look the names up (Windsor route) and store them. */
export function backfillAccountNames(tenantId: string): Promise<void> {
  const running = fills.get(tenantId);
  if (running) return running;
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

/** Everything the /connect page needs in one read. Contains no secret. */
export async function overview(tenantId: string, origin?: string) {
  // Give the name lookup a moment so the page opens with names; it carries on in the background if slower.
  await Promise.race([backfillAccountNames(tenantId), new Promise((r) => setTimeout(r, 6000))]);
  const [conns, credentials, demo, stored, campaign, anon] = await Promise.all([
    listConnections(tenantId), credentialStatus(tenantId), isDemoTenant(tenantId), storedCounts(tenantId), latestCampaign(tenantId).catch(() => null), anonymisedShare(tenantId).catch(() => null),
  ]);
  const by = new Map(conns.map((c) => [c.key, c]));
  const inScope = new Set<string>(campaign?.platforms ?? []);
  const items: OverviewItem[] = CATALOG.map((item) => {
    const c = by.get(item.key) ?? null;
    // A check that never finished (the server restarted mid-check) must not look like it is still running.
    if (c && c.status === "checking" && Date.now() - new Date(c.updated_at).getTime() > STALE_CHECK_MS) c.status = "pending";
    // A paid platform the brief leaves out of scope is still shown, and said to be out of scope.
    const applies = !(item.feeds === "ads" && item.platform && inScope.size > 0 && !inScope.has(item.platform) && item.need !== "required");
    const appliesNote = applies ? null : `${item.label} is not among the platforms in this audit's brief, so it is not needed.`;
    return { ...item, connection: c, state: stateOf(c), applies, appliesNote };
  });
  const usable = (i: OverviewItem) => i.state === "ready" || i.state === "limited";
  const required = items.filter((i) => i.group === "required");
  const firstParty = items.filter((i) => i.kind === "account" || i.kind === "upload");
  const paid = items.filter((i) => i.feeds === "ads");
  return {
    demo,
    providersOff: process.env.PAM_PROVIDERS === "off",
    credentials,
    redirect: { google: redirectUri("google", origin) },
    items,
    readiness: {
      required: REQUIRED_KEYS.length,
      requiredReady: required.filter(usable).length,
      limited: items.filter((i) => i.state === "limited").length,
      failed: items.filter((i) => i.state === "failed").length,
      firstPartyReady: firstParty.filter(usable).length,
      anyReady: items.some(usable),
      // The audit can start once one paid platform has data (S2's first hard gate); everything else missing is listed with its cost.
      paidReady: paid.filter(usable).length,
      missing: items.filter((i) => i.applies && i.need !== "optional" && !usable(i)).map((i) => ({ key: i.key, label: i.label, need: i.need, impact: i.impact })),
    },
    stored,
    anonymised: anon,
    campaign: campaign ? { id: campaign.id, brand: campaign.brand, brand_url: campaign.brand_url, depth: campaign.depth, start_date: campaign.start_date, end_date: campaign.end_date, platforms: campaign.platforms, competitors: campaign.competitors.length, is_demo: campaign.is_demo } : null,
    providerKeys: PROVIDER_KEYS,
  };
}
export type Overview = Awaited<ReturnType<typeof overview>>;
