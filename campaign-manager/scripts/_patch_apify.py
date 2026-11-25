"""One-off patch: workspace-wide keys + Apify pre-flight in every pipeline. Run from the project root."""
import re


def patch(p, pairs):
    s = open(p).read()
    for a, b in pairs:
        assert s.count(a) == 1, (p, a[:80], s.count(a))
        s = s.replace(a, b)
    open(p, "w").write(s)


def add_import(p, line):
    s = open(p).read()
    if line in s:
        return
    m = re.search(r"^import .*serviceKey.*$", s, re.M)
    assert m, p
    open(p, "w").write(s.replace(m.group(0), m.group(0) + "\n" + line, 1))


patch("src/server/llm.ts", [
    ('import { tx } from "./db";', 'import { sys, tx } from "./db";'),
    ('''/** Key lookup order: brand vault → shared ~/.config/fourdm/connectors.json → environment. */
export async function providerKey(tenantId: string, provider: Provider): Promise<string | null> {
  const cred = await tx([tenantId], (q) => getCredential(q, tenantId, provider)).catch(() => null);
  if (cred?.secret?.api_key) return cleanKey(provider, cred.secret.api_key) || null;''', '''/**
 * Keys belong to the workspace, not to one brand: a key saved while working on any brand serves every
 * brand of the same agency. The brand's own key wins when it has one; otherwise the most recently saved
 * key of that kind in the workspace is used.
 */
export async function workspaceCredential(tenantId: string, kind: string): Promise<{ secret: Record<string, string>; brand: string; own: boolean } | null> {
  const has = (s: unknown) => !!s && typeof s === "object" && Object.values(s as Record<string, unknown>).some((v) => typeof v === "string" && v.trim());
  const own = await tx([tenantId], (q) => getCredential(q, tenantId, kind)).catch(() => null);
  if (has(own?.secret)) return { secret: own!.secret as Record<string, string>, brand: "", own: true };
  const others = await sys<{ id: string; name: string }>(
    `select t.id, t.name from credentials c join tenants t on t.id = c.tenant_id
      where c.kind = $2 and t.id <> $1 and t.agency_id = (select agency_id from tenants where id = $1) order by c.updated_at desc`, [tenantId, kind]).catch(() => []);
  for (const o of others) {
    const c = await tx([o.id], (q) => getCredential(q, o.id, kind)).catch(() => null);
    if (has(c?.secret)) return { secret: c!.secret as Record<string, string>, brand: o.name, own: false };
  }
  return null;
}

/** Key lookup order: brand vault → another brand of the same workspace → shared ~/.config/fourdm/connectors.json → environment. */
export async function providerKey(tenantId: string, provider: Provider): Promise<string | null> {
  const cred = await workspaceCredential(tenantId, provider);
  if (cred?.secret?.api_key) return cleanKey(provider, cred.secret.api_key) || null;'''),
    ('''  const cred = await tx([tenantId], (q) => getCredential(q, tenantId, kind)).catch(() => null);
  const own = cred?.secret?.api_token ?? cred?.secret?.api_key;''', '''  const cred = await workspaceCredential(tenantId, kind);
  const own = cred?.secret?.api_token ?? cred?.secret?.api_key;'''),
])

patch("src/server/settings.ts", [
    ('cleanKey, providerKey, resolveRoute, serviceKey, type TaskKey }', 'cleanKey, providerKey, resolveRoute, serviceKey, workspaceCredential, type TaskKey }'),
    ('''    const own = await tx([tenantId], (q) => getCredential(q, tenantId, k.kind)).catch(() => null);
    const v = cleanKey(k.kind, own?.secret?.[k.field]);''', '''    const cred = await workspaceCredential(tenantId, k.kind);
    const own = cred?.own ? cred : null;
    const v = cleanKey(k.kind, own?.secret?.[k.field]);
    const ws = !own && cred ? cleanKey(k.kind, cred.secret[k.field] ?? cred.secret.api_key ?? cred.secret.api_token) : "";
    if (ws) return { kind: k.kind, label: k.label, used: k.used, docs: k.docs, placeholder: k.placeholder, configured: true, source: "workspace" as const, from: cred!.brand, hint: `••••${ws.slice(-4)}` };'''),
    ('configured: !!(v || sh), source: v ? "brand" : sh ? "shared" : null,', 'configured: !!(v || sh), from: "", source: v ? ("brand" as const) : sh ? ("shared" as const) : null,'),
])

patch("src/app/(app)/settings/page.tsx", [
    ('source: "brand" | "shared" | null; hint: string | null };', 'source: "brand" | "workspace" | "shared" | null; from?: string; hint: string | null };'),
    ('{k.source === "brand" ? "Saved for this brand" : "Using the shared workspace key"} {k.hint}',
     '{k.source === "brand" ? "Saved for this brand" : k.source === "workspace" ? `Using the workspace key (saved while on ${k.from})` : "Using the shared workspace key"} {k.hint}'),
])

patch("src/server/agents/competitors/index.ts", [
    ('''    const token = c.is_demo ? null : await serviceKey(ctx.tenantId, "apify").catch(() => null);
    if (!c.is_demo) ctx.log(token ? "Apify token found — ad libraries will be read through Apify actors" : "No Apify token — ad libraries will be tried in headless Chrome (partial coverage)");''',
     '''    const ap = c.is_demo ? { token: null, problem: null } : await usableApify(ctx.tenantId, ctx.log);
    const token = ap.token;
    apifyProblem = ap.problem;
    if (token) ctx.log("Ad libraries will be read through Apify actors (Meta Ad Library, Google Ads Transparency Center)");'''),
    ('''  // ── 1. scan ──
  let scan: Rec;''', '''  // ── 1. scan ──
  let scan: Rec;
  let apifyProblem: string | null = null;'''),
    ('''  const gaps = strs(coverage.gaps, 30, 400);''',
     '''  // Say exactly why Apify was not used (missing, rejected, no credit) rather than a generic "add a token".
  const gaps = [...(apifyProblem ? [`Apify was not used: ${apifyProblem}`] : []), ...strs(coverage.gaps, 30, 400)];'''),
])
add_import("src/server/agents/competitors/index.ts", 'import { usableApify } from "../../apify";')

patch("src/server/agents/brand/index.ts", [
    ('''    const token = c.is_demo ? null : await serviceKey(ctx.tenantId, "apify").catch(() => null);''',
     '''    // Apify is the last resort for a site the own crawler and headless Chrome cannot read — checked up front so the log says if it is unavailable.
    const token = c.is_demo ? null : (await usableApify(ctx.tenantId, ctx.log)).token;'''),
])
add_import("src/server/agents/brand/index.ts", 'import { usableApify } from "../../apify";')

patch("src/server/aiq/ask.ts", [
    ('import { ensureIndex, search, type Hit } from "./index";', 'import { ensureIndex, search, type Hit } from "./index";\nimport { usableApify } from "../apify";'),
    ('"aiq_scrape", { urls: [s.url], label: s.label, max_pages: 5, budget_s: 45 }',
     '"aiq_scrape", { urls: [s.url], label: s.label, max_pages: 5, budget_s: 45, apify_token: c.is_demo ? null : (await usableApify(tenantId, log)).token }'),
])

patch("python/pcm/aiq/__init__.py", [
    ('label=inp.get("label") or "site", selenium=True, selenium_pages=3)', 'label=inp.get("label") or "site", selenium=True, selenium_pages=3, apify_token=inp.get("apify_token") or None)'),
])
print("patched")
