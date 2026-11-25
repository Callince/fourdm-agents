import { tenantRoute } from "@/server/http";
import { refreshSegment } from "@/server/segments/service";

export const POST = tenantRoute<{ id: string }>(async ({ auth, params }) => refreshSegment(auth.tenantId, params.id), { min: "analyst" });
