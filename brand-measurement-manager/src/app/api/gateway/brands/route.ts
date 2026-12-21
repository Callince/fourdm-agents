import { z } from "zod";
import { authed, body, conflict, forbidden, notFound } from "@/server/http";
import { allotBrand, allotments, gatewayMode, type Auth } from "@/server/auth";

// The Apps Dashboard's Admin page reads and sets here which brands each person may open. The dashboard calls as the
// signed-in admin, with the same headers its gateway sends.
function adminsOnly(auth: Auth) {
  if (!gatewayMode() || auth.role !== "agency_admin") throw forbidden("Brands are allotted by admins, in the Apps Dashboard's Admin page");
}

export const GET = authed(async ({ auth }) => {
  adminsOnly(auth);
  const people = await allotments(auth.agencyId);
  return {
    brands: auth.tenants.map((t) => ({ id: t.id, name: t.name, isDemo: t.isDemo })),
    // admin: an agency admin here (e.g. whoever ran first-run setup), who sees every brand whatever is ticked.
    people: people.map((p) => ({ email: p.email, admin: p.role === "agency_admin", brandIds: p.brand_ids })),
  };
});

const Input = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email"),
  name: z.string().trim().max(80).optional(),
  brandId: z.string().uuid(),
  allowed: z.boolean(),
});

export const POST = authed(async ({ req, auth }) => {
  adminsOnly(auth);
  const b = await body(req, Input);
  if (!auth.tenantIds.includes(b.brandId)) throw notFound("Brand");
  if (!(await allotBrand(auth.agencyId, b)))
    throw conflict("That email is a client login", "Client logins and their brands are managed on Brand Measurement Manager's Clients page.");
  return { ok: true };
});
