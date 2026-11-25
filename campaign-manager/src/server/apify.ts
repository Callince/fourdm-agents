import "server-only";
import { serviceKey } from "./llm";

/**
 * The Apify token an agent may use right now, or null with the reason. Checked before every run so a
 * pipeline never silently drops to the weaker browser path: a missing token, a rejected token and an
 * account with no usage headroom are three different problems and the work log says which.
 */
export async function usableApify(tenantId: string, log: (m: string) => void): Promise<{ token: string | null; problem: string | null }> {
  const token = await serviceKey(tenantId, "apify").catch(() => null);
  if (!token) {
    const problem = "No Apify token is saved for this workspace (Settings → Keys).";
    log(`${problem} Ad libraries and hard-to-read sites fall back to headless Chrome (partial coverage).`);
    return { token: null, problem };
  }
  const h = { authorization: `Bearer ${token}` };
  try {
    const me = await fetch("https://api.apify.com/v2/users/me", { headers: h, signal: AbortSignal.timeout(15000) });
    if (me.status === 401 || me.status === 403) {
      const problem = `Apify rejected the saved token (HTTP ${me.status}; it ends ${token.slice(-4)}). It was regenerated, deleted or belongs to another account — save the current one in Settings → Keys.`;
      log(`${problem} Falling back to headless Chrome.`);
      return { token: null, problem };
    }
    const lim = await fetch("https://api.apify.com/v2/users/me/limits", { headers: h, signal: AbortSignal.timeout(15000) });
    const j = (await lim.json().catch(() => ({}))) as { data?: { limits?: { maxMonthlyUsageUsd?: number }; current?: { monthlyUsageUsd?: number } } };
    const max = j.data?.limits?.maxMonthlyUsageUsd, used = j.data?.current?.monthlyUsageUsd;
    if (typeof max === "number" && typeof used === "number") {
      if (max - used < 0.5) {
        const problem = `The Apify account has no usage left this cycle ($${used.toFixed(2)} of $${max} used). Raise the limit or wait for the cycle to reset.`;
        log(`${problem} Falling back to headless Chrome.`);
        return { token: null, problem };
      }
      log(`Apify token accepted — $${(max - used).toFixed(2)} of this cycle's $${max} usage limit is left`);
    } else log("Apify token accepted");
  } catch (e) {
    // Could not reach Apify to check: let the run try — the actor call reports its own failure.
    log(`Could not check the Apify account (${(e as Error).name}) — trying the actors anyway`);
  }
  return { token, problem: null };
}
