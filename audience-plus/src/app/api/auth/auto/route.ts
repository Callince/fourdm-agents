// No sign-in on this local install: open the app as the agency admin (the first one set up).
// The login page sends you here; logging out just signs you straight back in.
import { redirect } from "next/navigation";
import { sysOne } from "@/server/db";
import { createSession, getAuth } from "@/server/auth";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const want = new URL(req.url).searchParams.get("next") || "/overview";
  const next = want.startsWith("/") && !want.startsWith("//") ? want : "/overview"; // same-site paths only
  if (!(await getAuth())) {
    const u = await sysOne<{ id: string }>(`select id from users order by (role = 'agency_admin') desc, created_at limit 1`);
    if (!u) redirect("/login"); // first run: the setup form creates the agency and its admin
    await createSession(u.id, null);
  }
  redirect(next);
}
