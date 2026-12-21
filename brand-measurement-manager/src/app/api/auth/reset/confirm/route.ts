import { z } from "zod";
import { ApiError, bad, body, clientIp, forbidden, publicRoute } from "@/server/http";
import { createSession, gatewayMode, loginOk } from "@/server/auth";
import { confirmReset, RESET_FILE } from "@/server/reset";

const Input = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email"),
  code: z.string().trim().min(6, "Enter the reset code from the file"),
  password: z.string().min(10, "Use at least 10 characters").max(200),
});

export const POST = publicRoute(async ({ req }) => {
  if (gatewayMode()) throw forbidden("Sign in through the Apps Dashboard");
  const { email, code, password } = await body(req, Input);
  const r = await confirmReset(email, code, password);
  if (!r.ok) {
    if (r.reason === "wrong_code") throw bad("That reset code is not right", "Copy it exactly as it is written in the file.", { code: "This code does not match the one in the file" });
    if (r.reason === "no_user") throw bad("No account uses that email", `The file lists the sign-in emails of this workspace: ${RESET_FILE}`, { email: "No account uses this email — see the list in the file" });
    if (r.reason === "locked") throw new ApiError(429, "too_many_attempts", "Too many wrong codes", "That code is cancelled. Ask for a new one.");
    throw bad(r.reason === "expired" ? "That reset code has expired" : "There is no reset code to use", "Ask for a new code — it is valid for 15 minutes.");
  }
  loginOk(`${email}|${clientIp(req)}`);
  await createSession(r.userId, null);
  return { ok: true };
});
