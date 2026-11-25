import "server-only";
import { collect } from "./collect";
import { recompute } from "./run";

/** In-process background collection (single node), then a recompute so the page reflects new visibility. */
const g = globalThis as unknown as { __apS2SCollect?: Map<string, number> };
const running = (g.__apS2SCollect ??= new Map());

export function collectionState(tenantId: string) {
  const at = running.get(tenantId);
  return at ? { startedAt: new Date(at).toISOString() } : null;
}

export function startCollection(tenantId: string) {
  if (running.has(tenantId)) return false;
  running.set(tenantId, Date.now());
  setTimeout(() => {
    collect(tenantId, { kind: "manual" })
      .then(() => recompute(tenantId))
      .catch((e) => console.error("[s2s] collection failed", tenantId, (e as Error).message))
      .finally(() => running.delete(tenantId));
  }, 0);
  return true;
}
