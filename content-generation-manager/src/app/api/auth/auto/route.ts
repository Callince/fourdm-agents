// No sign-in in this app: the Apps Dashboard's Google sign-in is the only one. Open it as the agency admin.
// The login page sends you here; logging out just signs you straight back in.
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { sysOne, sysTx } from "@/server/db";
import { createSession, getAuth } from "@/server/auth";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const want = new URL(req.url).searchParams.get("next") || "/overview";
  const next = want.startsWith("/") && !want.startsWith("//") ? want : "/overview"; // same-site paths only
  if (!(await getAuth())) {
    let u = await sysOne<{ id: string }>(`select id from users order by (role = 'agency_admin') desc, created_at limit 1`);
    // First run: make the workspace instead of asking for one. Its admin is whoever the dashboard signed in (it sends
    // their email in x-forwarded-user), or a local admin on this PC. Password '!' never matches, so nobody signs in by password.
    // ponytail: two first visits at the same moment can make two agencies; a unique index if that ever happens.
    if (!u) {
      const email = ((await headers()).get("x-forwarded-user") || "admin@localhost").trim().toLowerCase();
      u = await sysTx(async (q) => {
        const a = await q.one<{ id: string }>(`insert into agencies (name) values ($1) returning id`, ["Agency"]);
        return q.one<{ id: string }>(
          `insert into users (agency_id, email, name, password_hash, role) values ($1,$2,$3,'!','agency_admin') returning id`,
          [a!.id, email, email.split("@")[0]],
        );
      });
    }
    await createSession(u!.id, null);
  }
  redirect(next);
}
