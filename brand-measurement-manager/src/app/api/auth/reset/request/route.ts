import { ApiError, forbidden, publicRoute } from "@/server/http";
import { gatewayMode } from "@/server/auth";
import { requestReset } from "@/server/reset";

/** Writes a one-time reset code to a file on the machine the app runs on. Says where; never returns the code. */
export const POST = publicRoute(async () => {
  if (gatewayMode()) throw forbidden("Sign in through the Apps Dashboard");
  try {
    const r = await requestReset();
    return { ok: true, file: r.file, minutes: r.minutes };
  } catch (e) {
    if ((e as Error).message === "too_many") throw new ApiError(429, "too_many_attempts", "Too many reset requests", "Wait 15 minutes and try again.");
    throw e;
  }
});
