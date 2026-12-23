import { z } from "zod";
import { body, tenantRoute, unprocessable } from "@/server/http";
import { audit } from "@/server/audit";
import { KeyError, forgetKey, saveKey, testKey } from "@/server/settings";

const Kind = z.enum(["openrouter", "anthropic", "dataforseo", "apify", "windsor"]);

/** Save a key for this brand (sealed in the vault), then check it authenticates. A blank value just re-tests. */
export const PUT = tenantRoute(async ({ auth, req }) => {
  const { kind, value, login } = await body(req, z.object({ kind: Kind, value: z.string().trim().max(4000).default(""), login: z.string().trim().max(200).optional() }));
  if (value) {
    try {
      await saveKey(auth.tenantId, kind, value, login);
    } catch (e) {
      if (e instanceof KeyError) throw unprocessable(e.message, e.hint);
      throw e;
    }
    await audit(null, auth, auth.tenantId, "credential.save", kind);
  }
  return { ok: true, test: await testKey(auth.tenantId, kind) };
}, { min: "admin", workspace: true });

/** Forget this brand's own copy of the key. */
export const DELETE = tenantRoute(async ({ auth, req }) => {
  const kind = Kind.parse(req.nextUrl.searchParams.get("kind"));
  await forgetKey(auth.tenantId, kind);
  await audit(null, auth, auth.tenantId, "credential.delete", kind);
  return { ok: true };
}, { min: "admin", workspace: true });
