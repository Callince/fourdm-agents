// Keys are workspace-wide; Apify pre-flight says exactly why it cannot be used. Scratch DB.
//   PCM_DATA_DIR=<scratch> PCM_LLM=off node --conditions=react-server --import tsx scripts/keys-test.mts
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fixture } from "./_fixture.mts";
import { sysOne, tx } from "@/server/db";
import { putCredential } from "@/server/vault";
import { providerKey, serviceKey } from "@/server/llm";
import { keyStatus } from "@/server/settings";
import { usableApify } from "@/server/apify";

let n = 0;
const ok = (m: string) => { n++; console.log("  ✓", m); };
const f = await fixture();
const mk = async (agency: string, name: string) => (await sysOne<{ id: string }>(`insert into tenants (agency_id, name, slug) values ($1,$2,$3) returning id`, [agency, name, name.toLowerCase().replace(/\W+/g, "-") + "-" + Date.now()]))!.id;
const brandB = await mk(f.agencyId, "Brand B");
const other = (await sysOne<{ id: string }>(`insert into agencies (name) values ('Other Agency') returning id`))!.id;
const outsider = await mk(other, "Outsider");

// What this machine's shared store would answer on its own (may be set on a developer machine).
let shared: Record<string, unknown> = {};
try { shared = JSON.parse(fs.readFileSync(path.join(os.homedir(), ".config/fourdm/connectors.json"), "utf8")); } catch {}
const sharedApify = typeof shared.apify_token === "string" && shared.apify_token.trim() ? shared.apify_token.trim() : null;

const A = "apify_api_" + "Ab3".repeat(12), A2 = "apify_api_" + "Zz9".repeat(12);
assert.equal(await serviceKey(brandB, "apify"), sharedApify, "nothing saved yet");
const logs: string[] = [];
if (!sharedApify) {
  const none = await usableApify(brandB, (m) => logs.push(m));
  assert.equal(none.token, null);
  assert.match(none.problem!, /No Apify token is saved/);
}
await tx([f.tenantId], (q) => putCredential(q, f.tenantId, "apify", { api_token: A }));
await tx([f.tenantId], (q) => putCredential(q, f.tenantId, "anthropic", { api_key: "sk-ant-api03-" + "x".repeat(40) }));
assert.equal(await serviceKey(f.tenantId, "apify"), A);
assert.equal(await serviceKey(brandB, "apify"), A, "a key saved on one brand serves the other brands of the workspace");
assert.equal(await providerKey(brandB, "anthropic"), "sk-ant-api03-" + "x".repeat(40));
assert.equal(await serviceKey(outsider, "apify"), sharedApify, "never across workspaces");
ok("a key saved on one brand is used by every brand in the same workspace, and by no other workspace");

const st = (await keyStatus(brandB)).find((k) => k.kind === "apify")!;
assert.equal(st.source, "workspace");
assert.equal(st.from, "Voltra Motors");
assert.equal(st.hint, "••••" + A.slice(-4));
ok(`settings show where the key comes from: "${st.source}" key saved while on ${st.from}`);

await tx([brandB], (q) => putCredential(q, brandB, "apify", { api_token: A2 }));
assert.equal(await serviceKey(brandB, "apify"), A2, "the brand's own key wins");
assert.equal((await keyStatus(brandB)).find((k) => k.kind === "apify")!.source, "brand");
ok("a brand's own key takes priority over the workspace key");

// Pre-flight against the real Apify API with a token that cannot exist: rejected, with the reason.
const bad = await usableApify(brandB, (m) => logs.push(m));
assert.equal(bad.token, null);
assert.match(bad.problem!, /Apify rejected the saved token \(HTTP 401; it ends Zz9Z\)|Zz9/);
assert.ok(logs.some((l) => /Falling back to headless Chrome/.test(l)));
ok("pre-flight: a token Apify rejects is reported as rejected (not as missing) and the run falls back");

console.log(`\nKEYS OK — ${n} checks`);
process.exit(0);
