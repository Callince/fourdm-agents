import { z } from "zod";
import { body, notFound, query, tenantRoute } from "@/server/http";
import { activeCampaign } from "@/server/campaigns";
import { setItemStatus } from "@/server/plan";

const Schema = z.object({ status: z.enum(["todo", "doing", "done", "dropped"]) });

/** Status only: the app records what a person has done. It changes nothing on the website. */
export const PATCH = tenantRoute<{ id: string }>(async ({ auth, req, params }) => {
  const c = await activeCampaign(auth.tenantId, query(req).c);
  if (!/^[0-9a-f-]{36}$/i.test(params.id)) throw notFound("Work item");
  const { status } = await body(req, Schema);
  const item = await setItemStatus(auth.tenantId, c.id, params.id, status);
  if (!item) throw notFound("Work item");
  return item;
}, { min: "analyst" });
