import { z } from "zod";
import { tenantRoute, body, bad } from "@/server/http";
import { audit } from "@/server/audit";
import { serviceKey } from "@/server/llm";
import { IgError, chooseAccount, chosenAccount, igAccounts } from "@/server/connect/instagram";
import { clearProviderStatusCache } from "@/server/providers";
import { verifyConnection } from "@/server/connect/verify";

const fail = (e: unknown) => (e instanceof IgError ? bad(e.message, e.hint) : e);

/** The Instagram accounts the saved token can read, and the one chosen for this brand. Lists only. */
export const GET = tenantRoute(async ({ auth }) => {
  const token = await serviceKey(auth.tenantId, "instagram");
  if (!token) return { accounts: [], selected: "" };
  try {
    const accounts = await igAccounts(token);
    const chosen = await chosenAccount(auth.tenantId);
    return { accounts, selected: accounts.some((a) => a.id === chosen) ? chosen : accounts[0]?.id ?? "" };
  } catch (e) { throw fail(e); }
}, { min: "analyst" });

/** Choose the account this brand reads. The next data pull reads it; rows already stored stay. */
export const PUT = tenantRoute(async ({ auth, req }) => {
  const { id } = await body(req, z.object({ id: z.string().min(1).max(60) }));
  try {
    const r = await chooseAccount(auth.tenantId, id);
    clearProviderStatusCache();
    await verifyConnection(auth.tenantId, "instagram");
    await audit(null, auth, auth.tenantId, "connect.instagram.account", id);
    return r;
  } catch (e) { throw fail(e); }
}, { min: "analyst" });
