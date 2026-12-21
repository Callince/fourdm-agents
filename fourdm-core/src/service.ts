import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { corePool } from "./brand-record";

/**
 * Service access (Phase 1): how the factory calls an app on a person's behalf.
 *
 * The factory sends three headers: the service token, the email of the signed-in person it is acting for, and the
 * Brand Record id of the brand the request is about. The app then acts as that person's own account in the app —
 * so their role there still decides what is allowed — on that one brand, for that one request. Nothing is kept in
 * a session, so requests for different brands cannot disturb one another.
 *
 * The token is one random value in ~/.config/fourdm/dwf-service.token (owner-only). It never leaves this Mac and
 * is never written to a log.
 *
 *   DWF_SERVICE=off           no app accepts the token
 *   DWF_SERVICE_TOKEN_FILE    another place for the token (tests)
 */

export const SERVICE_HEADERS = { token: "x-dwf-service-token", user: "x-dwf-user", brand: "x-dwf-brand", tenant: "x-dwf-tenant" } as const;
export const serviceTokenFile = () => process.env.DWF_SERVICE_TOKEN_FILE || path.join(os.homedir(), ".config", "fourdm", "dwf-service.token");
export const serviceEnabled = () => (process.env.DWF_SERVICE ?? "").toLowerCase() !== "off";

let cached: { file: string; mtimeMs: number; token: string } | null = null;
/** The token, or null when there is none. `create` makes one (the factory does this once; the apps only read). */
export function serviceToken(create = false): string | null {
  const file = serviceTokenFile();
  try {
    const st = fs.statSync(file);
    if (cached && cached.file === file && cached.mtimeMs === st.mtimeMs) return cached.token;
    const token = fs.readFileSync(file, "utf8").trim();
    if (token.length < 32) return null;
    cached = { file, mtimeMs: st.mtimeMs, token };
    return token;
  } catch {
    if (!create) return null;
    const token = crypto.randomBytes(48).toString("base64url");
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, token + "\n", { mode: 0o600, flag: "wx" });
    return serviceToken(false);
  }
}

/** Is this the service token? Compared in constant time; always false when service access is off or no token exists. */
export function isServiceToken(given: string | null | undefined): boolean {
  if (!given || !serviceEnabled()) return false;
  const want = serviceToken();
  if (!want) return false;
  const a = crypto.createHash("sha256").update(given).digest(), b = crypto.createHash("sha256").update(want).digest();
  return crypto.timingSafeEqual(a, b);
}

/** The app's own id for a brand in the Brand Record, or null when the brand is not in that app. */
export async function appTenantFor(app: string, brandId: string): Promise<string | null> {
  if (!/^[0-9a-f-]{36}$/i.test(brandId)) return null;
  const r = await (await corePool()).query(`select app_tenant_id from core.brand_links where app = $1 and brand_id = $2::uuid order by linked_at limit 1`, [app, brandId]);
  return (r.rows[0]?.app_tenant_id as string | undefined) ?? null;
}

/** The headers the factory sends to an app. */
export function serviceHeaders(actorEmail: string, brandId?: string | null, appTenantId?: string | null): Record<string, string> {
  const token = serviceToken(true);
  if (!token) throw new Error("The service token could not be read or created");
  return { [SERVICE_HEADERS.token]: token, [SERVICE_HEADERS.user]: actorEmail, ...(brandId ? { [SERVICE_HEADERS.brand]: brandId } : {}), ...(appTenantId ? { [SERVICE_HEADERS.tenant]: appTenantId } : {}) };
}
