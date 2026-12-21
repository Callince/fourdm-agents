import { z } from "zod";
import { ApiError, body, clientIp, forbidden, publicRoute } from "@/server/http";
import { sys, sysOne } from "@/server/db";
import { createSession, gatewayMode, loginFailed, loginOk, loginThrottle, verifyPassword } from "@/server/auth";

const Input = z.object({ email: z.string().trim().toLowerCase().email("Enter a valid email"), password: z.string().min(1, "Enter your password") });

export const POST = publicRoute(async ({ req }) => {
  if (gatewayMode()) throw forbidden("Sign in through the Apps Dashboard");
  const { email, password } = await body(req, Input);
  const key = `${email}|${clientIp(req)}`;
  const wait = loginThrottle(key);
  if (wait) throw new ApiError(429, "too_many_attempts", "Too many sign-in attempts", `Wait ${wait} minute${wait > 1 ? "s" : ""} and try again.`);
  const u = await sysOne<{ id: string; password_hash: string; role: string }>(`select id, password_hash, role from users where email = $1`, [email]);
  if (!u || !verifyPassword(password, u.password_hash)) {
    loginFailed(key);
    throw new ApiError(401, "invalid_credentials", "That email and password don't match", "Check the email and the password for typos. If you cannot remember the password, use “Forgot your password? Reset it” below.");
  }
  loginOk(key);
  if (u.role === "client_user") throw new ApiError(401, "client_account", "This is a client login", "Sign in at /portal, the client portal.");
  await sys(`update users set last_login_at = now() where id = $1`, [u.id]);
  await createSession(u.id, null);
  return { ok: true };
});
