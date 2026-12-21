import { authed, body, forbidden, notFound, query } from "@/server/http";
import { ClientInput, deleteClient, listClients, saveClient } from "@/server/portal";

// Client logins for the client portal (/portal). Agency admins only.
const adminsOnly = (role: string) => { if (role !== "agency_admin") throw forbidden("Only an agency admin can manage clients"); };

export const GET = authed(async ({ auth }) => {
  adminsOnly(auth.role);
  return { clients: await listClients(auth.agencyId), brands: auth.tenants.map((t) => ({ id: t.id, name: t.name, isDemo: t.isDemo })) };
});

/** Add a client (no id) or edit one (id). Their brands become exactly brandIds; a new password signs them out. */
export const POST = authed(async ({ req, auth }) => {
  adminsOnly(auth.role);
  return saveClient(auth.agencyId, await body(req, ClientInput));
});

export const DELETE = authed(async ({ req, auth }) => {
  adminsOnly(auth.role);
  if (!(await deleteClient(auth.agencyId, query(req).id ?? ""))) throw notFound("Client");
  return { ok: true };
});
