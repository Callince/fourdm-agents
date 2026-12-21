import { authed } from "@/server/http";
import { guard } from "@/server/fixer";
import { credits } from "@/server/fixer/credits";

export const maxDuration = 60;

/** Key status and remaining credit for every paid service the app calls. Read-only; spends nothing. */
export const GET = authed(async ({ auth, req }) => {
  guard(auth, req);
  return { credits: await credits(auth.tenantId), at: new Date().toISOString() };
});
