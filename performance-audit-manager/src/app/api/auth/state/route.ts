import { publicRoute } from "@/server/http";
import { sysOne } from "@/server/db";
import { getAuth } from "@/server/auth";

export const GET = publicRoute(async () => {
  const n = await sysOne<{ n: number }>(`select count(*)::int n from users`);
  const auth = await getAuth();
  return { needsSetup: (n?.n ?? 0) === 0, signedIn: !!auth };
});
