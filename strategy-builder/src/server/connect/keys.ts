import "server-only";
import crypto from "node:crypto";
import { sys, tx } from "../db";
import { cleanKey, serviceKey } from "../llm";
import { getCredential, putCredential } from "../vault";
import { workspaceTenant } from "../tenants";
import { KeyError } from "../settings";
import { testWindsorKey } from "./windsor";

/**
 * Windsor.ai accounts — an agency often has several Windsor.ai logins (one per team, or per group of clients), each
 * with its own GA4 properties, Search Console sites, ad accounts and pages attached.
 *
 *   "main"     the key on Settings (vault kind "windsor", workspace-wide, then the shared store and env — as before)
 *   "<8 hex>"  every further account added on the First-party data page: vault kind "windsor:<id>" on the workspace's
 *              own key holder, its name in `meta.label`. Listed workspace-wide, like every other key.
 *
 * A selected property / ad account / page remembers which Windsor.ai account reached it (`via`); none means "main"
 * (selections saved before there could be more than one). A key is never returned to the page — only its name.
 */

export const MAIN = "main";
export type WindsorAccount = { id: string; label: string; main: boolean; added_at: string | null };
export type KeyedAccount = WindsorAccount & { key: string };

const KIND = "windsor:";

type Row = { tenant_id: string; kind: string; meta: { label?: string } | null; created_at: string };
async function extraRows(tenantId: string): Promise<Row[]> {
  return sys<Row>(
    `select c.tenant_id, c.kind, c.meta, c.created_at from credentials c join tenants t on t.id = c.tenant_id
      where c.kind like 'windsor:%' and t.agency_id = (select agency_id from tenants where id = $1) order by c.created_at`, [tenantId]).catch(() => []);
}

/** Every Windsor.ai account this client can use, with its key (server-side only). The same key is listed once. */
export async function windsorKeyring(tenantId: string): Promise<KeyedAccount[]> {
  const out: KeyedAccount[] = [];
  const main = await serviceKey(tenantId, "windsor").catch(() => null);
  if (main) out.push({ id: MAIN, label: "Main account (the key in Settings)", main: true, added_at: null, key: main });
  for (const r of await extraRows(tenantId)) {
    const c = await tx([r.tenant_id], (q) => getCredential(q, r.tenant_id, r.kind)).catch(() => null);
    const key = cleanKey("windsor", c?.secret?.api_key);
    if (!key || out.some((o) => o.key === key)) continue;
    out.push({ id: r.kind.slice(KIND.length), label: String(r.meta?.label ?? "").trim() || "Windsor.ai account", main: false, added_at: r.created_at, key });
  }
  return out;
}

/** The same list for the page: names only. */
export async function windsorAccountList(tenantId: string): Promise<WindsorAccount[]> {
  return (await windsorKeyring(tenantId)).map(({ id, label, main, added_at }) => ({ id, label, main, added_at }));
}

/** Add a further Windsor.ai account. A key Windsor rejects, or one already added, is refused; nothing secret is returned. */
export async function addWindsorAccount(agencyId: string, tenantId: string, label: string, raw: string): Promise<{ account: WindsorAccount; test: { ok: boolean; message: string } }> {
  const key = cleanKey("windsor", raw);
  if (!key) throw new KeyError("That doesn't contain a key", "Paste the Windsor.ai API key itself (in Windsor.ai: Account → API key).");
  const name = label.trim().slice(0, 80);
  if (!name) throw new KeyError("Give this Windsor.ai account a name", "For example the login it belongs to, or the clients it holds.");
  const ring = await windsorKeyring(tenantId);
  const same = ring.find((a) => a.key === key);
  if (same) throw new KeyError(`That key is already added, as “${same.label}”`);
  if (ring.some((a) => a.label.toLowerCase() === name.toLowerCase())) throw new KeyError(`A Windsor.ai account is already named “${name}”`, "Pick another name so the two can be told apart.");
  let test = { ok: false, message: "Not checked — data-tool calls are switched off on this server (SB_PROVIDERS=off)." };
  if (process.env.SB_PROVIDERS !== "off") {
    test = await testWindsorKey(key);
    if (!test.ok && /rejected/i.test(test.message)) throw new KeyError("Windsor.ai rejected this API key", "Copy it again from Windsor.ai → Account → API key.");
  }
  const id = crypto.randomBytes(4).toString("hex");
  const ws = await workspaceTenant(agencyId);
  await tx([ws], (q) => putCredential(q, ws, `${KIND}${id}`, { api_key: key }, { label: name }));
  return { account: { id, label: name, main: false, added_at: new Date().toISOString() }, test };
}

/** Check one Windsor.ai account's key still authenticates. */
export async function testWindsorAccount(tenantId: string, id: string): Promise<{ ok: boolean; message: string }> {
  const a = (await windsorKeyring(tenantId)).find((x) => x.id === id);
  if (!a) return { ok: false, message: "That Windsor.ai account is not added." };
  if (process.env.SB_PROVIDERS === "off") return { ok: false, message: "Not checked — data-tool calls are switched off on this server (SB_PROVIDERS=off)." };
  return testWindsorKey(a.key);
}

/** Remove an added Windsor.ai account (the main one is managed in Settings). Returns its name, or null when there was none. */
export async function removeWindsorAccount(tenantId: string, id: string): Promise<string | null> {
  if (id === MAIN) throw new KeyError("The main Windsor.ai account is the key in Settings", "Remove or replace it there.");
  const r = (await extraRows(tenantId)).find((x) => x.kind === `${KIND}${id}`);
  if (!r) return null;
  await tx([r.tenant_id], (q) => q.q(`delete from credentials where tenant_id = $1 and kind = $2`, [r.tenant_id, r.kind]));
  return String(r.meta?.label ?? "Windsor.ai account");
}
