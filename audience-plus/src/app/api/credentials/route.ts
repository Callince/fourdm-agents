import { tenantRoute } from "@/server/http";
import { tx } from "@/server/db";
import { CREDENTIAL_KINDS } from "@/lib/credentials";

/** Connection status per kind — never returns secret values. */
export const GET = tenantRoute(async ({ auth }) => {
  const rows = await tx([auth.tenantId], (q) =>
    q.q<{ kind: string; hint: string; status: string; last_tested_at: string | null; last_test_message: string | null; updated_at: string; key_version: number; meta: Record<string, unknown> }>(
      `select kind, hint, status, last_tested_at, last_test_message, updated_at, key_version, meta from credentials where tenant_id = $1`, [auth.tenantId]),
  );
  const keyv = await tx([auth.tenantId], (q) => q.one<{ version: number; created_at: string }>(`select version, created_at from vault_keys where tenant_id = $1 and active order by version desc limit 1`, [auth.tenantId]));
  const by = new Map(rows.map((r) => [r.kind, r]));
  return {
    kinds: CREDENTIAL_KINDS.map((k) => ({ ...k, saved: by.get(k.kind) ?? null })),
    vault: { keyVersion: keyv?.version ?? null, rotatedAt: keyv?.created_at ?? null, kek: process.env.AUDIENCE_KMS_KEY ? "KMS (env)" : "Local key file" },
  };
}, { min: "admin" });
