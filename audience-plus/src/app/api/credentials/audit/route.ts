import { tenantRoute, query } from "@/server/http";
import { tx } from "@/server/db";

export const GET = tenantRoute(async ({ auth, req }) => {
  const scope = query(req).scope;
  const rows = await tx([auth.tenantId], (q) =>
    q.q(
      `select id::text, actor, action, target, detail, created_at from audit_log where tenant_id = $1
         and ($2::text is null or action like $2 || '%') order by created_at desc limit 100`,
      [auth.tenantId, scope === "credentials" ? "credential" : scope === "vault" ? "vault" : null],
    ),
  );
  return { items: rows };
}, { min: "admin" });
