import { authed } from "@/server/http";
import { listCampaigns } from "@/server/campaigns";

/** A workspace with no brand yet simply has no campaigns — the brief form is how the first brand is created. */
export const GET = authed(async ({ auth }) => ({ campaigns: auth.tenantId ? await listCampaigns(auth.tenantId) : [] }));
