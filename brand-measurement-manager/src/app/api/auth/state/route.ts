import { publicRoute } from "@/server/http";
import { sysOne } from "@/server/db";
import { gatewayPerson, getAuth } from "@/server/auth";

export const GET = publicRoute(async () => {
  const n = await sysOne<{ n: number }>(`select count(*)::int n from users`);
  const auth = await getAuth();
  // Signed in to the Apps Dashboard but not here: no brand is allotted to them yet.
  const gateway = await gatewayPerson();
  return { needsSetup: (n?.n ?? 0) === 0, signedIn: !!auth, gatewayEmail: gateway?.email ?? null };
});
