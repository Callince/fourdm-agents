import { z } from "zod";
import { publicRoute, body, notFound, conflict } from "@/server/http";
import { sysOne, sysTx } from "@/server/db";
import { createSession, hashPassword, sha256 } from "@/server/auth";

async function find(token: string) {
  const inv = await sysOne<{ id: string; agency_id: string; email: string; role: string; tenant_role: string; tenant_ids: string[]; agency: string }>(
    `select i.id, i.agency_id, i.email, i.role, i.tenant_role, i.tenant_ids, a.name agency from invites i join agencies a on a.id = i.agency_id
      where i.token_hash = $1 and i.accepted_at is null and i.created_at > now() - interval '7 days'`,
    [sha256(token)],
  );
  if (!inv) throw notFound("Invite (it may have expired or already been used)");
  return inv;
}

export const GET = publicRoute<{ token: string }>(async ({ params }) => {
  const i = await find(params.token);
  return { email: i.email, agency: i.agency, role: i.role };
});

export const POST = publicRoute<{ token: string }>(async ({ req, params }) => {
  const i = await find(params.token);
  const input = await body(req, z.object({ name: z.string().trim().min(2, "Enter your name").max(80), password: z.string().min(10, "Use at least 10 characters").max(200) }));
  if (await sysOne(`select 1 from users where email = $1`, [i.email])) throw conflict("An account with this email already exists", "Sign in instead.");
  const userId = await sysTx(async (q) => {
    const u = await q.one<{ id: string }>(`insert into users (agency_id, email, name, password_hash, role) values ($1,$2,$3,$4,$5) returning id`, [i.agency_id, i.email, input.name, hashPassword(input.password), i.role]);
    for (const t of i.tenant_ids) await q.q(`insert into user_tenants (user_id, tenant_id, role) values ($1,$2,$3) on conflict do nothing`, [u!.id, t, i.tenant_role]);
    await q.q(`update invites set accepted_at = now() where id = $1`, [i.id]);
    return u!.id;
  });
  await createSession(userId, i.tenant_ids[0] ?? null);
  return { ok: true };
});
