import { tx } from "../db";
import { isNameless, windsorAccountNames } from "./windsor";
import "server-only";
import { CATALOG, REQUIRED_KEYS, catalogItem, type CatalogItem } from "./catalog";
import { MAIN_WINDSOR, credentialStatus, windsorKeys } from "./creds";
import { redirectUri } from "./oauth";
import { isDemoTenant, listConnections, storedCounts, type Connection } from "./store";

/**
 * Connect accounts (slice S3) — public surface.
 *
 *   pullAll(tenantId, {days?})  → {ok, rows:{ads,ga4,gsc}, messages[]}
 *   pullFirstParty(tenantId)    → same shape; GA4 hourly (last 3 days incl. today) + Search Console
 *   connectionSummary(tenantId) → [{key,label,route,status,accounts[]}]
 *
 * See pull.ts for the rules (only ready connections, only selected accounts, window replaced
 * per chunk, demo brand is a no-op) and for the GA4 grain note.
 */
export { pullAll, pullFirstParty, type PullResult } from "./pull";
export { verifyConnection } from "./verify";
export { CATALOG, REQUIRED_KEYS, catalogItem } from "./catalog";

export async function connectionSummary(tenantId: string): Promise<{ key: string; label: string; route: string; status: string; accounts: { id: string; name: string }[] }[]> {
  const conns = await listConnections(tenantId);
  return conns.map((c) => ({ key: c.key, label: catalogItem(c.key)?.label ?? c.key, route: c.route, status: c.status, accounts: (c.accounts ?? []).map((a) => ({ id: a.id, name: a.name })) }));
}

const gb = globalThis as unknown as { __pcmNameFill?: Map<string, Promise<void>> };
const fills = (gb.__pcmNameFill ??= new Map<string, Promise<void>>());

/**
 * Connections saved before names were resolved hold a Page id as its own name. Look the names up
 * (Windsor route) and store them, so every screen and every agent sees the brand's page by name.
 */
export function backfillAccountNames(tenantId: string): Promise<void> {
  const running = fills.get(tenantId);
  if (running) return running;
  const job = (async () => {
    const conns = await listConnections(tenantId);
    const todo = conns.filter((c) => c.route === "windsor" && (c.accounts ?? []).some(isNameless));
    if (!todo.length) return;
    const keys = await windsorKeys(tenantId);
    if (!keys.length) return;
    for (const c of todo) {
      const item = catalogItem(c.key);
      // Each name is asked of the Windsor.ai account the page was picked from.
      const groups = new Map<string, { key: string; connector: string; ids: string[] }>();
      for (const a of c.accounts.filter(isNameless)) {
        const connector = a.connector ?? item?.windsor[0];
        const via = a.windsor ?? MAIN_WINDSOR;
        const key = keys.find((k) => k.id === via)?.key;
        if (!connector || !key) continue;
        const g = groups.get(`${via}|${connector}`) ?? groups.set(`${via}|${connector}`, { key, connector, ids: [] }).get(`${via}|${connector}`)!;
        g.ids.push(a.id);
      }
      const named = new Map<string, string>();
      for (const { key, connector, ids } of groups.values()) for (const [id, name] of await windsorAccountNames(key, connector, ids)) named.set(`${connector}|${id}`, name);
      if (!named.size) continue;
      const next = c.accounts.map((a) => {
        const n = named.get(`${a.connector ?? item?.windsor[0]}|${a.id}`);
        return n && isNameless(a) ? { ...a, name: n } : a;
      });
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

export type OverviewItem = CatalogItem & { connection: Connection | null };

/** Everything the /connect page needs in one read. Contains no secret. */
export async function overview(tenantId: string, origin?: string) {
  // Give the name lookup a moment so the page opens with names; it carries on in the background if slower.
  await Promise.race([backfillAccountNames(tenantId), new Promise((r) => setTimeout(r, 6000))]);
  const [conns, credentials, demo, stored] = await Promise.all([listConnections(tenantId), credentialStatus(tenantId), isDemoTenant(tenantId), storedCounts(tenantId)]);
  const by = new Map(conns.map((c) => [c.key, c]));
  const items: OverviewItem[] = CATALOG.map((item) => {
    const c = by.get(item.key) ?? null;
    // A check that never finished (the server restarted mid-check) must not look like it is still running.
    if (c && c.status === "checking" && Date.now() - new Date(c.updated_at).getTime() > STALE_CHECK_MS) c.status = "pending";
    return { ...item, connection: c };
  });
  const ready = items.filter((i) => i.connection?.status === "ready");
  const requiredReady = ready.filter((i) => i.group === "required");
  return {
    demo,
    credentials,
    redirect: { google: redirectUri("google", origin), meta: redirectUri("meta", origin) },
    items,
    readiness: {
      required: REQUIRED_KEYS.length,
      requiredReady: requiredReady.length,
      optionalReady: ready.length - requiredReady.length,
      anyReady: ready.length > 0,
      missing: items.filter((i) => i.group === "required" && i.connection?.status !== "ready").map((i) => ({ key: i.key, label: i.label, impact: IMPACT[i.key] ?? "" })),
    },
    stored,
  };
}
export type Overview = Awaited<ReturnType<typeof overview>>;

/** What the builder goes without when a required source is missing — said plainly on the page. */
const IMPACT: Record<string, string> = {
  meta_ads: "No past Meta campaign data — the past-campaign analysis and benchmarks will rest on uploads and market estimates only.",
  meta_pages: "No organic Facebook / Instagram numbers — the brand analysis will not cover organic social.",
  ga4: "No website analytics — the live first-party funnel and audience buckets cannot be built.",
  gsc: "No search demand data — organic queries and landing pages will be missing from the brand analysis.",
};
