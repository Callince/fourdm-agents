import { tenantRoute, upstream } from "@/server/http";
import { openRouterCatalog } from "@/server/llm";

export const GET = tenantRoute(async () => {
  try {
    return { models: (await openRouterCatalog()).filter((m) => !m.id.endsWith(":batch") && !m.id.endsWith(":free")) };
  } catch (e) {
    throw upstream("Couldn't load the OpenRouter model list", (e as Error).message);
  }
}, { workspace: true });
