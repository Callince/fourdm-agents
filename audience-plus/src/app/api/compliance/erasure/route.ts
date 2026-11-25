import { z } from "zod";
import { tenantRoute, body } from "@/server/http";
import { tx } from "@/server/db";
import { audit } from "@/server/audit";
import { eraseSubject } from "@/server/compliance";

const Input = z.object({ type: z.enum(["phone", "email", "anon_id"]), value: z.string().trim().min(3, "Enter the identifier").max(200) });

export const POST = tenantRoute(async ({ req, auth }) => {
  const input = await body(req, Input);
  const r = await eraseSubject(auth.tenantId, input, auth.userId);
  await tx([auth.tenantId], (q) => audit(q, auth, auth.tenantId, "compliance.erasure", input.type, { counts: r.counts, matched: r.matched }));
  return r;
}, { min: "admin" });
