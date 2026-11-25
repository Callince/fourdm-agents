import { tenantRoute, upstream } from "@/server/http";
import { openRouterCatalog } from "@/server/llm";

export const GET = tenantRoute(async () => {
  try {
    return { models: await openRouterCatalog() };
  } catch (e) {
    throw upstream("Couldn't load the OpenRouter model list", (e as Error).message);
  }
});
