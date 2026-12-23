import "server-only";
import { sysOne } from "../db";
import { providerKey, serviceKey } from "../llm";

/**
 * The only file of the Code Fixer that differs between applications: what this app is called, how its
 * service is restarted and checked, and which provider keys it holds.
 */
export const APP = {
  name: "Performance Audit Manager",
  /** launchd label of the always-on service. */
  label: "com.fourdm.performance-audit-manager",
  port: Number(process.env.PORT ?? 5100),
  /** A path that answers 200 without a session when the app is healthy. */
  health: "/api/auth/state",
  /** One paragraph the developer agent is given about the product. */
  about:
    "A brand performance-audit app: audit brief → connect accounts (Windsor.ai for Meta Ads, Google Ads, GA4, Search Console, organic social; a lead sheet) → a FIXED pipeline of eleven stages, each ending in a gate " +
    "(S0 brief & brand understanding, S1 platform rule base, S2 first-party ingest with reconciliation, S3 competitor procurement into a shared cache, S4 normalise & features, S5 measurement indices, S6 campaign forensics, " +
    "S7 audience & funnel, S8 competitor modelling with measured accuracy, S9 strategy & next campaign, S10 report & QA) → campaign forensics, audience, competitors, the next-campaign plan, .docx/.pptx/.xlsx exports, a live dashboard and an ask-the-data console. " +
    "Every number is computed in Python or SQL and registered in the `cells` table; models only reason over those figures. A cost governor caps one run at $2.50. Read CONTRACT.md before changing anything.",
  /** Scratch-database test command pattern the agent may run. */
  testHint: "PAM_DATA_DIR=<a new scratch dir> PAM_LLM=off PAM_PROVIDERS=off PAM_SCHEDULER=off node --conditions=react-server --import tsx scripts/<name>-test.mts",
} as const;

export type ProviderKey = { id: "anthropic" | "openrouter" | "apify" | "windsor" | "dataforseo"; label: string; key: string | null; billing: string; keys: string; used: string };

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
    { id: "anthropic", label: "Anthropic (Claude)", key: await k(() => providerKey(t!, "anthropic")), billing: "https://console.anthropic.com/settings/billing", keys: "https://console.anthropic.com/settings/keys", used: "The developer agent on this page, and every audit step that reads first-party data (those never leave Anthropic)" },
    { id: "openrouter", label: "OpenRouter", key: await k(() => providerKey(t!, "openrouter")), billing: "https://openrouter.ai/settings/credits", keys: "https://openrouter.ai/keys", used: "Public scraped data only: competitor tagging, creative vision and the cross-model verifier" },
    { id: "dataforseo", label: "DataForSEO", key: await k(() => serviceKey(t!, "dataforseo")), billing: "https://app.dataforseo.com/billing", keys: "https://app.dataforseo.com/api-access", used: "Competitor and brand search presence" },
    { id: "apify", label: "Apify", key: await k(() => serviceKey(t!, "apify")), billing: "https://console.apify.com/billing", keys: "https://console.apify.com/account/integrations", used: "Competitor ads from the Meta Ad Library and the Google Ads Transparency Center" },
    { id: "windsor", label: "Windsor.ai", key: await k(() => serviceKey(t!, "windsor")), billing: "https://onboard.windsor.ai/app/billing", keys: "https://onboard.windsor.ai/app/api-key", used: "Every first-party account: Meta Ads, Google Ads, GA4, Search Console, organic social" },
  ];
}
