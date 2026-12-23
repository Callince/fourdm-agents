import { z } from "zod";
import { body, tenantRoute } from "@/server/http";
import { SOURCES } from "@/server/connect/catalog";
import { listSourceAccounts } from "@/server/connect";

/** The accounts attached in Windsor.ai for one source — for the picker; nothing is pulled. */
export const POST = tenantRoute(async ({ auth, req }) => {
  const { key } = await body(req, z.object({ key: z.enum(SOURCES.map((s) => s.key) as [string, ...string[]]) }));
  return listSourceAccounts(auth.tenantId, key);
}, { min: "analyst" });
