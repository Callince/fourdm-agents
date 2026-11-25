// Password reset: the code file, wrong code, wrong email, success, one use only, old sessions signed out.
//   SCM_DATA_DIR=$(mktemp -d) SCM_LLM=off SCM_PROVIDERS=off SCM_AUTO_PULL=off SCM_SCHEDULER=off node --conditions=react-server --import tsx scripts/reset-test.mts
import assert from "node:assert/strict";
import fs from "node:fs";
import { sys, sysOne } from "@/server/db";
import { hashPassword, verifyPassword } from "@/server/auth";
import { confirmReset, requestReset, RESET_FILE } from "@/server/reset";

const a = (await sysOne<{ id: string }>(`insert into agencies (name) values ('Test agency') returning id`))!;
const u = (await sysOne<{ id: string }>(`insert into users (agency_id, email, name, password_hash, role) values ($1,'owner@agency.test','Owner',$2,'agency_admin') returning id`, [a.id, hashPassword("the-old-password")]))!;
await sys(`insert into sessions (token_hash, user_id, expires_at) values ('abc', $1, now() + interval '1 day')`, [u.id]);
const NEW = "a-brand-new-password";

assert.deepEqual(await confirmReset("owner@agency.test", "AAAAA-AAAAA", NEW), { ok: false, reason: "no_code" });
const r = await requestReset();
assert.equal(r.file, RESET_FILE);
const text = fs.readFileSync(RESET_FILE, "utf8");
assert.equal(fs.statSync(RESET_FILE).mode & 0o777, 0o600, "only the account running the app can read the file");
const code = text.match(/Reset code:\s+([A-Z0-9]{5}-[A-Z0-9]{5})/)![1];
assert.ok(text.includes("owner@agency.test"), "the file lists the sign-in emails");
console.log("  ✓ asking for a reset writes a private file with a one-time code and the workspace's sign-in emails");

assert.deepEqual(await confirmReset("owner@agency.test", "ZZZZZ-ZZZZZ", NEW), { ok: false, reason: "wrong_code" });
assert.deepEqual(await confirmReset("someone@else.test", code, NEW), { ok: false, reason: "no_user" });
const still = (await sysOne<{ password_hash: string }>(`select password_hash from users where id = $1`, [u.id]))!;
assert.ok(verifyPassword("the-old-password", still.password_hash), "nothing changes on a wrong code or a wrong email");
console.log("  ✓ a wrong code or an unknown email changes nothing");

const ok = await confirmReset("owner@agency.test", code.toLowerCase().replace("-", " "), NEW);
assert.deepEqual(ok, { ok: true, userId: u.id });
const now = (await sysOne<{ password_hash: string }>(`select password_hash from users where id = $1`, [u.id]))!;
assert.ok(verifyPassword(NEW, now.password_hash) && !verifyPassword("the-old-password", now.password_hash));
assert.equal((await sysOne<{ n: number }>(`select count(*)::int n from sessions where user_id = $1`, [u.id]))!.n, 0, "older sessions are signed out");
assert.ok(!fs.existsSync(RESET_FILE), "the file is removed once used");
assert.deepEqual(await confirmReset("owner@agency.test", code, "yet-another-password"), { ok: false, reason: "no_code" });
console.log("  ✓ the right code sets the new password, signs older sessions out, and works once");

await requestReset();
for (let i = 0; i < 4; i++) assert.equal((await confirmReset("owner@agency.test", "QQQQQ-QQQQQ", NEW) as { reason: string }).reason, "wrong_code");
assert.equal((await confirmReset("owner@agency.test", "QQQQQ-QQQQQ", NEW) as { reason: string }).reason, "locked");
assert.equal((await confirmReset("owner@agency.test", "QQQQQ-QQQQQ", NEW) as { reason: string }).reason, "no_code");
for (let i = 0; i < 4; i++) await requestReset();
await assert.rejects(requestReset(), /too_many/);
console.log("  ✓ five wrong codes cancel the code; more than six requests in 15 minutes are refused");
console.log("reset: all checks passed");
process.exit(0);
