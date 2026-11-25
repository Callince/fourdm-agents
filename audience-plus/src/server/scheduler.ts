import "server-only";
import { sys } from "./db";
import { allTenantIds, runRollup } from "./rollup";
import { runRetention } from "./compliance";

/**
 * In-process scheduler (single-node). Minute: SLA sweeps. Hourly: incremental rollups,
 * hourly segment refresh + syncs. Nightly (≈02:30 IST): rollup, nightly segments/syncs,
 * retention purge, lead-model upkeep. Module jobs are loaded lazily; a failing module
 * never stops the others.
 */

type Kind = "minute" | "hourly" | "nightly";
const g = globalThis as unknown as { __apSched?: { started: boolean; last: Record<string, number>; log: { at: string; job: string; ok: boolean; msg?: string }[] } };
const state = (g.__apSched ??= { started: false, last: {}, log: [] });

function record(job: string, ok: boolean, msg?: string) {
  state.log.unshift({ at: new Date().toISOString(), job, ok, msg });
  state.log.length = Math.min(state.log.length, 200);
  if (!ok) console.error(`[scheduler] ${job}: ${msg}`);
}

type ModuleKey = "leads" | "segments" | "s2s" | "benchmarks" | "outcomes" | "sentiment" | "behaviour";
const MODULES: Record<ModuleKey, () => Promise<{ tick?: (tenantId: string, kind: Kind) => Promise<unknown> }>> = {
  leads: () => import("./leads/jobs"),
  segments: () => import("./segments/jobs"),
  s2s: () => import("./s2s/jobs"),
  benchmarks: () => import("./benchmarks/jobs"),
  outcomes: () => import("./outcomes/jobs") as never,
  sentiment: () => import("./sentiment/jobs"),
  behaviour: () => import("./behaviour/jobs"),
};

async function moduleTick(path: ModuleKey, tenantId: string, kind: Kind) {
  try {
    const m = await MODULES[path]();
    if (typeof m.tick === "function") await m.tick(tenantId, kind);
  } catch (e) {
    const msg = (e as Error).message;
    if (!/Cannot find module/.test(msg)) record(`${path}.${kind}`, false, msg);
  }
}

async function alert(tenantId: string, kind: string, title: string, detail: string, key: string) {
  await sys(
    `insert into alerts (tenant_id, kind, severity, title, detail, dedupe_key) values ($1,$2,'warning',$3,$4,$5)
     on conflict (tenant_id, dedupe_key) where resolved_at is null do nothing`,
    [tenantId, kind, title, detail, key],
  ).catch(() => {});
}

/** Ad data upkeep: nightly Windsor performance pull; hourly Customer Match status checks for the Windsor fallback. */
async function adsTick(tenantId: string, kind: Kind) {
  try {
    const { adsSettings } = await import("./oauth");
    const ads = await adsSettings(tenantId);
    const { windsorKey, pullAdPerformance } = await import("./windsor");
    const key = await windsorKey(tenantId);
    if (!key) return;
    const hasAdAccounts = !!(ads.windsor?.google_ads?.length || ads.windsor?.facebook?.length);
    if (hasAdAccounts && (kind === "nightly" || (await stale(tenantId, "ad_performance")))) {
      const r = await pullAdPerformance(tenantId);
      if (!r.ok) await alert(tenantId, "windsor_pull", "Windsor.ai ad data pull had errors", r.messages.join(" · "), `windsor:${new Date().toISOString().slice(0, 10)}`);
    }
    if (ads.google?.source === "windsor" && ads.google.windsorAccount) {
      const { checkPendingWindsorUploads } = await import("./adsync/windsor-google");
      await checkPendingWindsorUploads(tenantId, key, ads.google.windsorAccount);
    }
  } catch (e) {
    record(`ads.${kind}`, false, (e as Error).message);
  }
}

/**
 * Data-freshness catch-up.
 *
 * THE BUG THIS FIXES: `startScheduler` marks the nightly slot as "recently run" at boot so it waits
 * for its 02:30 window. On any box that restarts more often than once a day — a dev machine, or a
 * service under a watchdog — the nightly pull therefore NEVER fires. That is precisely why
 * ad_performance sat empty for months while a valid Windsor key and selected accounts were in place.
 *
 * So freshness is no longer trusted to the nightly slot: the hourly tick pulls whenever what we hold
 * is older than STALE_HOURS, or absent entirely.
 */
const STALE_HOURS = 20;

async function stale(tenantId: string, table: "ad_performance" | "site_daily"): Promise<boolean> {
  const r = await sys<{ age_h: number | null }>(
    `select extract(epoch from (now() - max(pulled_at))) / 3600 age_h from ${table} where tenant_id = $1`,
    [tenantId],
  ).catch(() => null);
  const age = r?.[0]?.age_h ?? null;
  return age === null || age > STALE_HOURS; // null = nothing has ever been pulled
}

/** GA4 + Search Console through Windsor — the brand's own site data, with no tag on their site. */
async function firstPartyTick(tenantId: string, kind: Kind) {
  try {
    const { adsSettings } = await import("./oauth");
    const sel = (await adsSettings(tenantId)).windsor ?? {};
    if (!(sel.googleanalytics4?.length || sel.searchconsole?.length)) return;
    if (kind !== "nightly" && !(await stale(tenantId, "site_daily"))) return;
    const { pullFirstParty } = await import("./firstparty/pull");
    const r = await pullFirstParty(tenantId);
    if (!r.ok) await alert(tenantId, "firstparty_pull", "First-party data pull had errors", r.messages.join(" · "), `firstparty:${new Date().toISOString().slice(0, 10)}`);
  } catch (e) {
    record(`firstparty.${kind}`, false, (e as Error).message);
  }
}

/** Recompute the insight scenarios. Nightly only: it spawns Python and is not cheap. */
async function insightsTick(tenantId: string, kind: Kind) {
  if (kind !== "nightly") return;
  try {
    const n = await sys<{ n: number }>(`select count(*)::int n from leads where tenant_id = $1`, [tenantId]).catch(() => null);
    if (!n?.[0]?.n) return; // nothing to analyse yet
    const { computeInsights } = await import("./firstparty/insights");
    const r = await computeInsights(tenantId);
    if (!r.ok) record("insights.nightly", false, r.error);
  } catch (e) {
    record(`insights.${kind}`, false, (e as Error).message);
  }
}

export async function runKind(kind: Kind) {
  const tenants = await allTenantIds();
  for (const t of tenants) {
    if (kind !== "minute") {
      try {
        await runRollup(t, kind === "nightly" ? "nightly" : "hourly");
      } catch (e) {
        record(`rollup.${kind}`, false, (e as Error).message);
        await alert(t, "rollup_failed", "Rollup engine failed", (e as Error).message, `rollup:${new Date().toISOString().slice(0, 13)}`);
      }
    }
    await moduleTick("leads", t, kind);
    if (kind !== "minute") {
      for (const m of ["segments", "s2s", "sentiment", "behaviour"] as ModuleKey[]) await moduleTick(m, t, kind);
    }
    if (kind === "nightly") for (const m of ["benchmarks", "outcomes"] as ModuleKey[]) await moduleTick(m, t, kind);
    if (kind !== "minute") {
      await adsTick(t, kind);
      await firstPartyTick(t, kind);
      await insightsTick(t, kind);
    }
    if (kind === "nightly") {
      try {
        await runRetention(t);
      } catch (e) {
        record("retention", false, (e as Error).message);
      }
    }
  }
  if (kind === "nightly") {
    // Anonymised category pools are rebuilt once, after every tenant has contributed.
    try {
      const { recomputeAggregates } = await import("./benchmarks/jobs");
      await recomputeAggregates();
    } catch (e) {
      record("benchmarks.aggregate", false, (e as Error).message);
    }
  }
  record(`tick.${kind}`, true, `${tenants.length} tenant(s)`);
}

export function schedulerStatus() {
  return { started: state.started, last: state.last, log: state.log.slice(0, 30) };
}

export function startScheduler() {
  if (state.started || process.env.AUDIENCE_SCHEDULER === "off") return;
  state.started = true;
  const busy = new Set<Kind>();
  const fire = (k: Kind) => {
    if (busy.has(k)) return;
    busy.add(k);
    state.last[k] = Date.now();
    runKind(k)
      .catch((e) => record(`tick.${k}`, false, (e as Error).message))
      .finally(() => busy.delete(k));
  };
  setInterval(() => {
    const now = new Date();
    fire("minute");
    if (now.getUTCMinutes() === 5 || Date.now() - (state.last.hourly ?? 0) > 65 * 60000) fire("hourly");
    // 21:00 UTC = 02:30 IST
    if ((now.getUTCHours() === 21 && now.getUTCMinutes() === 0) || Date.now() - (state.last.nightly ?? 0) > 25 * 3600000) fire("nightly");
  }, 60_000).unref?.();
  // Warm-up: catch up rollups shortly after boot, and mark nightly as recently run so it waits for its slot.
  state.last.nightly = Date.now();
  setTimeout(() => fire("hourly"), 20_000).unref?.();
}
