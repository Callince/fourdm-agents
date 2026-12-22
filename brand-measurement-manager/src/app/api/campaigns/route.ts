import { clientCampaign } from "@/server/portal";
import { authed } from "@/server/http";
import { listCampaigns } from "@/server/campaigns";

/** A workspace with no brand yet simply has no campaigns — the brief form is how the first brand is created. */
export const GET = authed(async ({ auth }) => {
  const list = auth.tenantId ? await listCampaigns(auth.tenantId) : [];
  return { campaigns: auth.role === "client_user" ? list.map(clientCampaign) : list };
});
