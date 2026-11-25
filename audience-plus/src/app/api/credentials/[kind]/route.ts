import { z } from "zod";
import { tenantRoute, body, notFound, bad } from "@/server/http";
import { tx } from "@/server/db";
import { putCredential, getCredential } from "@/server/vault";
import { audit } from "@/server/audit";
import { testCredential } from "@/server/checks";
import { CRED_BY_KIND } from "@/lib/credentials";

/** Save (then immediately test) a credential. Blank secret fields keep the stored value. */
export const PUT = tenantRoute<{ kind: string }>(async ({ req, auth, params }) => {
  const def = CRED_BY_KIND[params.kind];
  if (!def) throw notFound("Credential type");
  const { values } = await body(req, z.object({ values: z.record(z.string(), z.string().max(4000)) }));
  const existing = await tx([auth.tenantId], (q) => getCredential(q, auth.tenantId, def.kind));
  const secret: Record<string, string> = {};
  const fields: Record<string, string> = {};
  for (const f of def.fields) {
    const v = (values[f.key] ?? "").trim();
    const val = v || existing?.secret?.[f.key] || "";
    if (!val && !f.optional) fields[f.key] = `${f.label} is required`;
    if (val) secret[f.key] = val;
  }
  if (Object.keys(fields).length) throw bad("Some required fields are empty", undefined, fields);
  await tx([auth.tenantId], async (q) => {
    await putCredential(q, auth.tenantId, def.kind, secret, { fields: Object.keys(secret) });
    await audit(q, auth, auth.tenantId, existing ? "credential.update" : "credential.create", def.kind, { fields: Object.keys(secret) });
  });
  const test = await testCredential(auth.tenantId, def.kind); // validate at entry, not at first use
  await tx([auth.tenantId], (q) => audit(q, auth, auth.tenantId, "credential.test", def.kind, { ok: test.ok }));
  return { ok: true, test };
}, { min: "admin" });

export const DELETE = tenantRoute<{ kind: string }>(async ({ auth, params }) => {
  const r = await tx([auth.tenantId], async (q) => {
    const rows = await q.q(`delete from credentials where tenant_id = $1 and kind = $2 returning id`, [auth.tenantId, params.kind]);
    if (rows.length) await audit(q, auth, auth.tenantId, "credential.delete", params.kind);
    return rows.length;
  });
  if (!r) throw notFound("Credential");
  return { ok: true };
}, { min: "admin" });
