import { tenantRoute } from "@/server/http";
import { overview } from "@/server/sentiment/jobs";

/** Tiny payload for the Overview card. */
export const GET = tenantRoute(async ({ auth }) => overview(auth.tenantId));
