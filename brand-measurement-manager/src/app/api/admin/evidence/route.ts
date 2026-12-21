import { evidenceSummary } from "@fourdm/core/evidence";
import { authed, forbidden } from "@/server/http";

// The evidence register (DigitalWorkFactory): how many reported numbers this agency's brands have in the one register.
// Counts only; agency admins only.
const APP = "brand-measurement";

export const GET = authed(async ({ auth }) => {
  if (auth.role !== "agency_admin") throw forbidden("Only an agency admin can see the evidence register");
  return { app: APP, ...(await evidenceSummary({ app: APP, appAgencyId: auth.agencyId })) };
});
