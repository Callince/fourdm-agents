import { redirect } from "next/navigation";
import { getAuth } from "@/server/auth";
import { AppShell } from "@/components/shell/app-shell";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const auth = await getAuth();
  if (!auth) redirect("/api/auth/auto");
  return (
    <AppShell auth={{ user: { name: auth.name, email: auth.email, role: auth.role }, tenants: auth.tenants, tenantId: auth.tenantId }}>
      {children}
    </AppShell>
  );
}
