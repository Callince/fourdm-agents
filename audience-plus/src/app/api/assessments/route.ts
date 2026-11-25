import { tenantRoute } from "@/server/http";
import { catalog } from "@/server/assessments/registry";

/** The assessment catalog (§5): key, name, the question it answers, category, method, model task. */
export const GET = tenantRoute(async () => ({ items: catalog() }));
