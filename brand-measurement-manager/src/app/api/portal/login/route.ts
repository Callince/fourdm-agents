import { z } from "zod";
import { ApiError, body, clientIp, publicRoute } from "@/server/http";
import { loginFailed, loginOk, loginThrottle } from "@/server/auth";
import { portalSignIn, setPortalCookie } from "@/server/portal";

const Input = z.object({ email: z.string().trim().toLowerCase().email("Enter a valid email"), password: z.string().min(1, "Enter your password").max(200, "That password is too long") });

/** Client portal sign-in: client accounts only, with the same attempt limit as the app's own sign-in. */
export const POST = publicRoute(async ({ req }) => {
  const { email, password } = await body(req, Input);
  const key = `portal|${email}|${clientIp(req)}`;
  const wait = loginThrottle(key);
  if (wait) throw new ApiError(429, "too_many_attempts", "Too many sign-in attempts", `Wait ${wait} minute${wait > 1 ? "s" : ""} and try again.`);
  const token = await portalSignIn(email, password);
  if (!token) {
    loginFailed(key);
    throw new ApiError(401, "invalid_credentials", "That email and password don't match", "Check both for typos. If you have forgotten the password, ask your agency contact to set a new one.");
  }
  loginOk(key);
  await setPortalCookie(token);
  return { ok: true };
});
