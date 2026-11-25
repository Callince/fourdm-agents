import "server-only";
import { sysOne } from "../db";
import { providerKey, serviceKey } from "../llm";

/**
 * The only file of the Code Fixer that differs between applications: what this app is called, how its
 * service is restarted and checked, and which provider keys it holds.
 */
export const APP = {
  name: "Performance Campaign Manager",
  /** launchd label of the always-on service. */
  label: "com.fourdm.campaign-manager",
  port: Number(process.env.PORT ?? 5050),
  /** A path that answers 200 without a session when the app is healthy. */
  health: "/api/auth/state",
  /** One paragraph the developer agent is given about the product. */
  about:
    "An agentic paid-media planning app: campaign brief → connect accounts (Windsor.ai, direct, OAuth) → a pipeline of agents (brand, past campaigns, objective, competitors, budget, platform algorithms, cost benchmarks, campaign architect, first-party funnel) → media plan, audience flow, live funnel, AIQ and lead classification.",
  /** Scratch-database test command pattern the agent may run. */
  testHint: "PCM_DATA_DIR=<a new scratch dir> PCM_LLM=off PCM_SCHEDULER=off node --conditions=react-server --import tsx scripts/<name>-test.mts",
} as const;

export type ProviderKey = { id: "anthropic" | "openrouter" | "apify" | "windsor" | "dataforseo" | "ahrefs"; label: string; key: string | null; billing: string; keys: string; used: string };

/** How a Windsor.ai key is checked, in the apps that connect to Windsor (null in the ones that do not). */
export const testWindsor: ((key: string) => Promise<{ ok: boolean; message: string }>) | null = async (key) => (await import("../connect/windsor")).testWindsorKey(key);

const anyTenant = async (tenantId: string | null) => tenantId ?? (await sysOne<{ id: string }>(`select id from tenants order by is_demo, created_at limit 1`))?.id ?? null;

/** The Anthropic key the developer agent runs on (brand vault → workspace → shared store → environment). */
export async function anthropicKey(tenantId: string | null): Promise<string | null> {
  const t = await anyTenant(tenantId);
  return t ? providerKey(t, "anthropic") : process.env.ANTHROPIC_API_KEY ?? null;
}

/** Every paid service this app calls, with the key it would use. Keys never leave the server. */
export async function providerKeys(tenantId: string | null): Promise<ProviderKey[]> {
  const t = await anyTenant(tenantId);
  const k = async <T,>(fn: () => Promise<T | null>) => (t ? fn().catch(() => null) : null);
  return [
    { id: "anthropic", label: "Anthropic (Claude)", key: await k(() => providerKey(t!, "anthropic")), billing: "https://console.anthropic.com/settings/billing", keys: "https://console.anthropic.com/settings/keys", used: "The developer agent on this page, plus past-campaign analysis, objective assessment, the campaign architect and reports" },
    { id: "openrouter", label: "OpenRouter", key: await k(() => providerKey(t!, "openrouter")), billing: "https://openrouter.ai/settings/credits", keys: "https://openrouter.ai/keys", used: "Brief documents, brand, competitors, budget, platform algorithms, cost benchmarks, live funnel" },
    { id: "apify", label: "Apify", key: await k(() => serviceKey(t!, "apify")), billing: "https://console.apify.com/billing", keys: "https://console.apify.com/account/integrations", used: "Competitor ad libraries and hard-to-crawl sites" },
    { id: "windsor", label: "Windsor.ai", key: await k(() => serviceKey(t!, "windsor")), billing: "https://onboard.windsor.ai/app/billing", keys: "https://onboard.windsor.ai/app/api-key", used: "Meta, Google Ads, GA4 and Search Console data" },
  ];
}
