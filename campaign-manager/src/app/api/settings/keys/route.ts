import { z } from "zod";
import { bad, body, tenantRoute } from "@/server/http";
import { tx } from "@/server/db";
import { putCredential } from "@/server/vault";
import { audit } from "@/server/audit";
import { KEY_KINDS, testKey } from "@/server/settings";
import { cleanKey } from "@/server/llm";

const Kind = z.enum(["openrouter", "anthropic", "windsor", "apify"]);

/** Save a key for this brand (sealed in the vault), then check it authenticates. A blank value just re-tests. */
export const PUT = tenantRoute(async ({ auth, req }) => {
  const { kind, value } = await body(req, z.object({ kind: Kind, value: z.string().trim().max(4000).default("") }));
  if (value) {
    const def = KEY_KINDS.find((k) => k.kind === kind)!;
    const clean = cleanKey(kind, value);
    if (!clean) throw bad("That doesn't contain a key", "Paste the key itself.");
    await tx([auth.tenantId], async (q) => {
      await putCredential(q, auth.tenantId, kind, { [def.field]: clean });
      await audit(q, auth, auth.tenantId, "credential.save", kind);
    });
  }
  return { ok: true, test: await testKey(auth.tenantId, kind) };
}, { min: "admin" });

export const DELETE = tenantRoute(async ({ auth, req }) => {
  const kind = Kind.parse(req.nextUrl.searchParams.get("kind"));
  await tx([auth.tenantId], async (q) => {
    await q.q(`delete from credentials where tenant_id = $1 and kind = $2`, [auth.tenantId, kind]);
    await audit(q, auth, auth.tenantId, "credential.delete", kind);
  });
  return { ok: true };
}, { min: "admin" });
