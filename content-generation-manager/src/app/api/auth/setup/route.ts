import { z } from "zod";
import { body, conflict, publicRoute } from "@/server/http";
import { sysOne, sysTx } from "@/server/db";
import { createSession, hashPassword } from "@/server/auth";
import { startDemoSeed } from "@/server/demo";

const Input = z.object({
  agencyName: z.string().trim().min(2, "Agency name is too short").max(80),
  name: z.string().trim().min(2, "Enter your name").max(80),
  email: z.string().trim().toLowerCase().email("Enter a valid email"),
  password: z.string().min(10, "Use at least 10 characters").max(200),
  loadDemo: z.boolean().default(true),
});

/** First-run only: creates the agency and its first Agency Admin. */
export const POST = publicRoute(async ({ req }) => {
  const input = await body(req, Input);
  const existing = await sysOne<{ n: number }>(`select count(*)::int n from users`);
  if ((existing?.n ?? 0) > 0) throw conflict("This Content Generation Manager workspace is already set up", "Sign in instead, or ask your agency admin for an invite.");
  const user = await sysTx(async (q) => {
    const a = await q.one<{ id: string }>(`insert into agencies (name) values ($1) returning id`, [input.agencyName]);
    return q.one<{ id: string; agency_id: string }>(
      `insert into users (agency_id, email, name, password_hash, role) values ($1,$2,$3,$4,'agency_admin') returning id, agency_id`,
      [a!.id, input.email, input.name, hashPassword(input.password)],
    );
  });
  await createSession(user!.id, null);
  if (input.loadDemo) startDemoSeed(user!.agency_id);
  return { ok: true, demo: input.loadDemo };
});
