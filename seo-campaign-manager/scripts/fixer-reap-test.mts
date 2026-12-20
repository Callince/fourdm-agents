// Code Fixer after a restart: work is "waiting for review" only when files really changed. A session left in review
// with nothing changed (or with its restore point gone after a redeploy) made the Code Fixer refuse all new work.
//   bash scripts/fixer-test.sh scripts/fixer-reap-test.mts
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), "fixer-reap-"))); // the fixer's ROOT is the working folder
const store = await import("../src/server/fixer/store");
const { snapshot } = await import("../src/server/fixer/git");
const { reapInterrupted } = await import("../src/server/fixer/claude");
const g = globalThis as unknown as { __fixerBoot?: boolean };
const make = (status: "working" | "review", snap: string | null) =>
  store.patchSession(store.createSession({ title: status, kind: "feature", request: "x", errorId: null, by: "test", model: "claude-opus-5-5", status }).id, { snapshot: snap })!.id;
const settle = async (id: string, from: string) => {
  for (let i = 0; i < 100 && store.getSession(id)!.status === from; i++) await new Promise((r) => setTimeout(r, 50));
  return store.getSession(id)!;
};

fs.writeFileSync("a.txt", "one");
const base = await snapshot("start");

// 1. nothing changed since the restore point: freed
const idle = make("working", base);
const stale = make("review", base);
const gone = make("review", "0".repeat(40));
reapInterrupted();
for (const id of [idle, stale, gone]) assert.equal((await settle(id, "review")).status, "stopped", store.getSession(id)!.title);
assert.equal(store.getSession(gone)!.snapshot, null);

// 2. a file changed before the restart: still waiting for review, with the change listed
g.__fixerBoot = false;
const edited = make("working", base);
fs.writeFileSync("a.txt", "two");
reapInterrupted();
for (let i = 0; i < 200 && !store.getSession(edited)!.changed.length; i++) await new Promise((r) => setTimeout(r, 50));
const e = store.getSession(edited)!;
assert.equal(e.status, "review");
assert.deepEqual(e.changed.map((c) => c.path), ["a.txt"]);

// 3. discarding work whose restore point went with a rebuild: discarded, not an error
const { discard } = await import("../src/server/fixer/index");
const lost = make("review", "1".repeat(40));
assert.equal((await discard(lost)).status, "discarded");

console.log("fixer reap OK");
