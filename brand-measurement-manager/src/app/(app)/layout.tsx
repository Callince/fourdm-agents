import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { gatewayPerson, getAuth } from "@/server/auth";
import { PORTAL_COOKIE } from "@/server/portal";
import { AppShell } from "@/components/shell/app-shell";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const auth = await getAuth();
  // A client whose session ended goes back to the client sign-in, not the agency's. Someone the dashboard names is staff.
  if (!auth) redirect(!(await gatewayPerson()) && (await cookies()).has(PORTAL_COOKIE) ? "/portal" : "/login");
  return (
    <AppShell auth={{ user: { name: auth.name, email: auth.email, role: auth.role }, tenants: auth.tenants, tenantId: auth.tenantId }}>
      {children}
    </AppShell>
  );
}
