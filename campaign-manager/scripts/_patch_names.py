"""One-off patch: Facebook Page / Instagram ids are shown with their real names.

Measured 2026-11-14: Windsor's account list for `facebook_organic` returns ids with NO name
(name: null), while a data call that includes a page metric returns `account_name`
("Komaki Electric Scooter" for 100112918110587). So names are resolved with one small data call."""
import io

def edit(path, pairs):
    s = io.open(path, encoding="utf-8").read()
    for a, b in pairs:
        assert a in s, "anchor not found in %s: %s" % (path, a[:70])
        s = s.replace(a, b, 1)
    io.open(path, "w", encoding="utf-8").write(s)

NAMES = r'''
// ───────────── Account names ─────────────
// Measured 2026-11-14: for `facebook_organic` the workspace account list carries ids with no name
// (name: null), but a data call that includes a page metric returns `account_name`. Names are looked
// up once per id with one small scoped call and remembered for the life of the process.
const NAME_METRIC: Record<string, string[]> = { facebook_organic: ["page_fans"], instagram: ["reach"] };
const gn = globalThis as unknown as { __pcmAcctNames?: Map<string, string> };
const nameCache = (gn.__pcmAcctNames ??= new Map<string, string>());
export const isNameless = (a: { id: string; name?: string | null }) => !a.name || !String(a.name).trim() || String(a.name).trim() === String(a.id).trim() || /^(none|null|undefined)$/i.test(String(a.name).trim());

/** id → real name for the ids that have none. Never throws; an id that cannot be named is simply absent. */
export async function windsorAccountNames(key: string, connector: string, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const todo: string[] = [];
  for (const id of new Set(ids.map((i) => String(i).trim()).filter(Boolean))) {
    const hit = nameCache.get(`${connector}|${id}`);
    if (hit) out.set(id, hit);
    else todo.push(id);
  }
  for (let i = 0; i < todo.length; i += 15) {
    const chunk = todo.slice(i, i + 15);
    for (const preset of ["last_7d", "last_30d"]) {
      const left = chunk.filter((id) => !out.has(id));
      if (!left.length) break;
      const r = await windsorGet(key, connector, ["account_id", "account_name", "date", ...(NAME_METRIC[connector] ?? [])], { preset, accounts: left, timeoutMs: 60_000 }).catch(() => null);
      if (!r?.ok) break;
      for (const row of r.rows) {
        const id = String(row.account_id ?? "").trim();
        const name = String(row.account_name ?? "").trim();
        const want = left.find((x) => normAccount(x) === normAccount(id));
        if (want && name && name !== id && !/^(none|null)$/i.test(name)) {
          out.set(want, name);
          nameCache.set(`${connector}|${want}`, name);
        }
      }
    }
  }
  return out;
}

/** Fill in the names the account list left out. */
async function withNames(key: string, connector: string, accounts: WAccount[]): Promise<WAccount[]> {
  const missing = accounts.filter(isNameless);
  if (!missing.length) return accounts;
  const names = await windsorAccountNames(key, connector, missing.map((a) => a.id));
  return accounts.map((a) => (isNameless(a) && names.get(a.id) ? { ...a, name: names.get(a.id)! } : a));
}

export type WListing ='''

edit("src/server/connect/windsor.ts", [
    ("\nexport type WListing =", NAMES),
    ("if (probe.configured?.length) return { connector, connected: true, accounts: probe.configured.map((a) => ({ ...a, connector })), connectUrl: probe.connectUrl ?? connectUrl };",
     "if (probe.configured?.length) return { connector, connected: true, accounts: await withNames(key, connector, probe.configured.map((a) => ({ ...a, connector }))), connectUrl: probe.connectUrl ?? connectUrl };"),
    ("  return { connector, connected: true, accounts: [...by.values()], connectUrl };",
     "  return { connector, connected: true, accounts: await withNames(key, connector, [...by.values()]), connectUrl };"),
])

BACKFILL = r'''
const gb = globalThis as unknown as { __pcmNameFill?: Map<string, Promise<void>> };
const fills = (gb.__pcmNameFill ??= new Map<string, Promise<void>>());

/**
 * Connections saved before names were resolved hold a Page id as its own name. Look the names up
 * (Windsor route) and store them, so every screen and every agent sees the brand's page by name.
 */
export function backfillAccountNames(tenantId: string): Promise<void> {
  const running = fills.get(tenantId);
  if (running) return running;
  const job = (async () => {
    const conns = await listConnections(tenantId);
    const todo = conns.filter((c) => c.route === "windsor" && (c.accounts ?? []).some(isNameless));
    if (!todo.length) return;
    const key = await serviceKey(tenantId, "windsor");
    if (!key) return;
    for (const c of todo) {
      const item = catalogItem(c.key);
      const groups = new Map<string, string[]>();
      for (const a of c.accounts.filter(isNameless)) {
        const connector = a.connector ?? item?.windsor[0];
        if (connector) groups.set(connector, [...(groups.get(connector) ?? []), a.id]);
      }
      const named = new Map<string, string>();
      for (const [connector, ids] of groups) for (const [id, name] of await windsorAccountNames(key, connector, ids)) named.set(`${connector}|${id}`, name);
      if (!named.size) continue;
      const next = c.accounts.map((a) => {
        const n = named.get(`${a.connector ?? item?.windsor[0]}|${a.id}`);
        return n && isNameless(a) ? { ...a, name: n } : a;
      });
      // Names only — the route, the selection and the check result are untouched.
      await tx([tenantId], (q) => q.q(`update connections set accounts = $3 where tenant_id = $1 and key = $2`, [tenantId, c.key, JSON.stringify(next)]));
    }
  })()
    .catch((e) => console.error("[connect] name backfill:", (e as Error).message))
    .finally(() => fills.delete(tenantId));
  fills.set(tenantId, job);
  return job;
}

const STALE_CHECK_MS = 5 * 60_000;'''

edit("src/server/connect/index.ts", [
    ("\nconst STALE_CHECK_MS = 5 * 60_000;", BACKFILL),
    ("export async function overview(tenantId: string, origin?: string) {\n",
     "export async function overview(tenantId: string, origin?: string) {\n  // Give the name lookup a moment so the page opens with names; it carries on in the background if slower.\n  await Promise.race([backfillAccountNames(tenantId), new Promise((r) => setTimeout(r, 6000))]);\n"),
])
s = io.open("src/server/connect/index.ts", encoding="utf-8").read()
head = 'import { tx } from "../db";\nimport { serviceKey } from "../llm";\nimport { isNameless, windsorAccountNames } from "./windsor";\n'
for line in ['import { tx } from "../db";\n', 'import { serviceKey } from "../llm";\n']:
    if line in s:
        head = head.replace(line, "")
i = s.index("import ")
s = s[:i] + head + s[i:]
io.open("src/server/connect/index.ts", "w", encoding="utf-8").write(s)
print("patched")
