import { z } from "zod";
import { body, notFound, query, tenantRoute } from "@/server/http";
import { audit } from "@/server/audit";
import { guard } from "@/server/connect/api";
import { addWindsorAccount, removeWindsorAccount, testWindsorAccount, windsorAccountList } from "@/server/connect/creds";

/** The Windsor.ai accounts added besides the main key (labels and masked hints only — never a key). */
export const GET = tenantRoute(async ({ auth }) => ({ accounts: await windsorAccountList(auth.tenantId) }));

/** Add a Windsor.ai account: its key is checked with Windsor first and only then sealed in the vault. */
export const POST = tenantRoute(async ({ auth, req }) => {
  const { label, value } = await body(req, z.object({ label: z.string().trim().max(60).default(""), value: z.string().trim().min(8).max(400) }));
  const r = await guard(() => addWindsorAccount(auth.tenantId, label, value));
  await audit(null, auth, auth.tenantId, "credential.save", "windsor_account");
  return { ...r, accounts: await windsorAccountList(auth.tenantId) };
}, { min: "admin" });

/** Check an added account's key again (?id=). */
export const PUT = tenantRoute(async ({ auth, req }) => {
  const id = query(req).id ?? "";
  return { test: await guard(() => testWindsorAccount(auth.tenantId, id)) };
}, { min: "admin" });

/** Remove an added account (?id=) — from the brand it was added on. */
export const DELETE = tenantRoute(async ({ auth, req }) => {
  const id = query(req).id ?? "";
  if (!(await removeWindsorAccount(auth.tenantId, id))) throw notFound("Windsor.ai account on this brand");
  await audit(null, auth, auth.tenantId, "credential.delete", "windsor_account");
  return { ok: true, accounts: await windsorAccountList(auth.tenantId) };
}, { min: "admin" });
