import { publicRoute } from "@/server/http";
import { requireClient } from "@/server/portal";

/** The signed-in client and the brands ticked for them. */
export const GET = publicRoute(async () => {
  const c = await requireClient();
  return { client: { name: c.name, email: c.email }, brands: c.brands };
});
