import "server-only";
import { sysOne } from "../db";
import { providerKey, serviceKey } from "../llm";
import { testWindsorKey } from "../connect/windsor";

/**
 * The only file of the Code Fixer that differs between applications: what this app is called, how its
 * service is restarted and checked, and which provider keys it holds.
 */
export const APP = {
  name: "Strategy Builder",
  /** launchd label of the always-on service. */
  label: "com.fourdm.strategy-builder",
  port: Number(process.env.PORT ?? 5080),
  /** A path that answers 200 without a session when the app is healthy. */
  health: "/api/auth/state",
  /** One paragraph the developer agent is given about the product. */
  about:
    "An agentic strategy-building app: a brief for one brand or a group of up to five → a pipeline of 16 agents (brand understanding, brand audit, algorithm intelligence, competitive track & audit, category tracker, then strategy builders for brand, technical, SEO, social media, content, narrative, PR, design, creative ideas and brand-winner strategies) → one overall strategy, exported as Word, PowerPoint and Excel.",
  /** Scratch-database test command pattern the agent may run. */
  testHint: "SB_DATA_DIR=<a new scratch dir> SB_LLM=off SB_PROVIDERS=off SB_SCHEDULER=off node --conditions=react-server --import tsx scripts/<name>-test.mts",
} as const;

export type ProviderKey = { id: "anthropic" | "openrouter" | "apify" | "windsor" | "dataforseo" | "ahrefs"; label: string; key: string | null; billing: string; keys: string; used: string };

/** Windsor.ai reads the brand's own accounts (First-party data page); its key check is the free account probe. */
export const testWindsor: ((key: string) => Promise<{ ok: boolean; message: string }>) | null = testWindsorKey;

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
    { id: "anthropic", label: "Anthropic (Claude)", key: await k(() => providerKey(t!, "anthropic")), billing: "https://console.anthropic.com/settings/billing", keys: "https://console.anthropic.com/settings/keys", used: "The developer agent on this page, plus every builder agent whose model is set to Claude" },
    { id: "openrouter", label: "OpenRouter", key: await k(() => providerKey(t!, "openrouter")), billing: "https://openrouter.ai/settings/credits", keys: "https://openrouter.ai/keys", used: "Every builder agent whose model is set to an OpenRouter model" },
    { id: "dataforseo", label: "DataForSEO", key: await k(() => serviceKey(t!, "dataforseo")), billing: "https://app.dataforseo.com/billing", keys: "https://app.dataforseo.com/api-access", used: "Search demand, rankings and competitor visibility for the audit and competitor agents" },
    { id: "ahrefs", label: "Ahrefs", key: await k(() => serviceKey(t!, "ahrefs")), billing: "https://app.ahrefs.com/account/limits-and-usage", keys: "https://app.ahrefs.com/account/api-keys", used: "Link profiles and authority, when Ahrefs is switched on" },
    { id: "windsor", label: "Windsor.ai", key: await k(() => serviceKey(t!, "windsor")), billing: "https://onboard.windsor.ai", keys: "https://onboard.windsor.ai", used: "Pulling the brand's own GA4, Search Console and ad accounts before each build, and its own social accounts" },
    { id: "apify", label: "Apify", key: await k(() => serviceKey(t!, "apify")), billing: "https://console.apify.com/billing", keys: "https://console.apify.com/account/integrations", used: "Reading brand and competitor sites and social profiles" },
  ];
}
