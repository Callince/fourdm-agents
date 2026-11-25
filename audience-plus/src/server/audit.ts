import "server-only";
import type { Q } from "./db";
import { sys } from "./db";
import type { Auth } from "./auth";

/** Append-only audit trail (§10, §11): every credential access and config change. */
export async function audit(q: Q | null, a: Pick<Auth, "userId" | "email"> | null, tenantId: string | null, action: string, target?: string, detail: Record<string, unknown> = {}, ip?: string) {
  const args = [tenantId, a?.userId ?? null, a?.email ?? "system", action, target ?? null, JSON.stringify(detail), ip ?? null];
  const sql = `insert into audit_log (tenant_id, user_id, actor, action, target, detail, ip) values ($1,$2,$3,$4,$5,$6,$7)`;
  if (q && tenantId) await q.q(sql, args);
  else await sys(sql, args);
}
