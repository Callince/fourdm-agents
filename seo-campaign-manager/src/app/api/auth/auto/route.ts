// No sign-in: the app opens as the agency admin. On the very first visit it creates the agency, that admin
// and the demo brand itself (this used to be the setup form). Locally the app listens on 127.0.0.1 only;
// deployed, the Apps Dashboard's Google sign-in decides who gets this far.
import crypto from "node:crypto";
import { redirect } from "next/navigation";
import { sysOne, sysTx } from "@/server/db";
import { createSession, getAuth, hashPassword } from "@/server/auth";
import { startDemoSeed } from "@/server/demo";

export const dynamic = "force-dynamic";

const FIRST = `select id, agency_id from users order by (role = 'agency_admin') desc, created_at limit 1`;

export async function GET(req: Request) {
  const want = new URL(req.url).searchParams.get("next") || "/overview";
  const next = want.startsWith("/") && !want.startsWith("//") ? want : "/overview"; // same-site paths only
  if (!(await getAuth())) {
    let u = await sysOne<{ id: string; agency_id: string }>(FIRST);
    if (!u) {
      let created = false;
      u = await sysTx(async (q) => {
        const again = await q.one<{ id: string; agency_id: string }>(FIRST); // another tab may have just set it up
        if (again) return again;
        const a = await q.one<{ id: string }>(`insert into agencies (name) values ('4D Digital') returning id`);
        created = true;
        // password_hash is required by the schema; a random one nobody knows, since there is no sign-in form.
        return q.one<{ id: string; agency_id: string }>(
          `insert into users (agency_id, email, name, password_hash, role) values ($1,'admin@scm.local','Admin',$2,'agency_admin') returning id, agency_id`,
          [a!.id, hashPassword(crypto.randomBytes(32).toString("base64url"))],
        );
      });
      if (created) startDemoSeed(u!.agency_id);
    }
    await createSession(u!.id, null);
  }
  redirect(next);
}
