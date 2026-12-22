import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { gatewayPerson } from "@/server/auth";
import { PORTAL_COOKIE } from "@/server/portal";

// A client sent here (their session ended mid-page) belongs at the client sign-in. /portal clears the cookie of an
// ended session, so nobody is bounced twice. Someone the dashboard names is staff, whatever client cookie they hold.
export default async function LoginLayout({ children }: { children: React.ReactNode }) {
  if (!(await gatewayPerson()) && (await cookies()).has(PORTAL_COOKIE)) redirect("/portal");
  return children;
}
