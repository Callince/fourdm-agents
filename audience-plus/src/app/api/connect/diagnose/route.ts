import { z } from "zod";
import { bad, query, tenantRoute } from "@/server/http";
import { diagnose } from "@/server/connect/diagnose";

/**
 * GET /api/connect/diagnose?platform=google|meta — the OAuth doctor.
 * Runs every check, reports each one individually, and never throws: a platform being down
 * or a half-built setup is a normal result here, not an error response.
 */
const Query = z.object({ platform: z.enum(["google", "meta"]) });

export const GET = tenantRoute(
  async ({ req, auth }) => {
    const p = Query.safeParse(query(req));
    if (!p.success) throw bad("Pass platform=google or platform=meta", "Those are the two OAuth connections the doctor knows about.");
    const origin = req.headers.get("origin") || req.nextUrl.origin;
    return diagnose(p.data.platform, { tenantId: auth.tenantId, agencyId: auth.agencyId ?? null, origin });
  },
  { min: "admin" },
);
