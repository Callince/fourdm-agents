import { tenantRoute } from "@/server/http";
import { ANTHROPIC_MODELS, TASKS, openRouterCatalog, providerKey, resolveRoute, type TaskKey } from "@/server/llm";

/** Model picker data for per-job overrides: OpenRouter catalog, Anthropic list, key status, current defaults. */
export const GET = tenantRoute(async ({ auth }) => {
  const [openrouter, anthropic] = await Promise.all([providerKey(auth.tenantId, "openrouter"), providerKey(auth.tenantId, "anthropic")]);
  let catalog: Awaited<ReturnType<typeof openRouterCatalog>> = [];
  let catalogError: string | null = null;
  try {
    catalog = await openRouterCatalog();
  } catch (e) {
    catalogError = (e as Error).message;
  }
  const defaults = Object.fromEntries(
    await Promise.all((Object.keys(TASKS) as TaskKey[]).map(async (k) => [k, { ...(await resolveRoute(auth.tenantId, k)), locked: TASKS[k].lockedProvider ?? null, label: TASKS[k].label }] as const)),
  );
  return { keys: { openrouter: !!openrouter, anthropic: !!anthropic }, anthropic: ANTHROPIC_MODELS, openrouter: catalog, catalogError, defaults };
});
