import { tenantRoute } from "@/server/http";
import { overview } from "@/server/connect";

/** Everything the Connect accounts page shows: catalog, the brand's connections, credential status, readiness. */
export const GET = tenantRoute(async ({ auth, req }) => overview(auth.tenantId, req.nextUrl.origin));
