import { authed, forbidden } from "@/server/http";
import { demoSeedStatus, startDemoSeed } from "@/server/demo-jobs";

export const GET = authed(async ({ auth }) => demoSeedStatus(auth.agencyId));
export const POST = authed(async ({ auth }) => {
  if (auth.role !== "agency_admin") throw forbidden("Only an agency admin can add the demo brand");
  return startDemoSeed(auth.agencyId);
});
