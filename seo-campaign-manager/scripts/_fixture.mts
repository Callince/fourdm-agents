// Test fixture: an agency, an admin user, the demo brand and its campaign brief — in whatever
// database SCM_DATA_DIR points at. ALWAYS run tests against a scratch dir, never ./data:
//   SCM_DATA_DIR=$(mktemp -d) SCM_LLM=off node --conditions=react-server --import tsx scripts/<your>-test.mts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sys, sysOne } from "@/server/db";
import { createDemoCampaign } from "@/server/demo";

// Every test imports this file, so this is the one guard that cannot be skipped: a test never makes a model call
// unless it is asked to in so many words. (A mistyped environment once let a test run reach the live model.)
if (process.env.SCM_LLM !== "off" && process.env.SCM_ALLOW_LIVE_MODEL !== "1") throw new Error("Tests must run with SCM_LLM=off (set SCM_ALLOW_LIVE_MODEL=1 only when a live model run is intended and approved).");
if (!process.env.SCM_DATA_DIR) throw new Error("Set SCM_DATA_DIR to a scratch directory (e.g. $(mktemp -d)). Never test against ./data.");

// A scratch database is 100–400 MB. Tests that never cleaned up once filled the disk (17 GB in a day), so the scratch
// directory is removed when the test process ends — but only when it really is a throwaway directory under the
// system temp folder, never a path someone pointed at on purpose.
{
  const dir = path.resolve(process.env.SCM_DATA_DIR!);
  const tmp = fs.realpathSync(os.tmpdir());
  const real = fs.existsSync(dir) ? fs.realpathSync(dir) : dir;
  if (real.startsWith(tmp + path.sep) && /^tmp\.[A-Za-z0-9]{6,}$/.test(path.basename(real)) && process.env.SCM_KEEP_DATA !== "1")
    process.on("exit", () => { try { fs.rmSync(real, { recursive: true, force: true }); } catch {} });
}

export async function fixture() {
  let a = await sysOne<{ id: string }>(`select id from agencies limit 1`);
  if (!a) {
    a = (await sysOne<{ id: string }>(`insert into agencies (name) values ('Test Agency') returning id`))!;
    await sys(`insert into users (agency_id, email, name, password_hash, role) values ($1,'test@example.com','Tester','x','agency_admin')`, [a.id]);
  }
  const { tenantId, campaignId } = await createDemoCampaign(a.id);
  return { agencyId: a.id, tenantId, campaignId };
}
