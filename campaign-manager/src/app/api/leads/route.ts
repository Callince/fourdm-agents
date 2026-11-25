import { tenantRoute } from "@/server/http";
import { overview } from "@/server/leads";

/** Everything the Lead classification page lists: datasets, models (light), scored batches. */
export const GET = tenantRoute(async ({ auth }) => overview(auth.tenantId));
